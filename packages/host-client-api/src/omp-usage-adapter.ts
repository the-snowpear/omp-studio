/**
 * Homepage token-usage adapter.
 *
 * Snapshot reads only touch the local database. Turn completion and idle
 * maintenance share one throttled sync. The dashboard is explicitly requested.
 */

import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { managedLaunches } from "@omp-studio/studio-host";
import { access, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

import type { ConfigWriteResult, StatsDashboardReadModel, TokenUsageReadModel } from "@omp-studio/client-contract";

import { hostText } from "./locale.js";
import { getStatsDbPath } from "./omp-discovery/paths.js";
import { sanitizeDisplayText } from "./read-models.js";
import type { HostUsageService } from "./services.js";
import { localDate, readUsageDbRows } from "./usage-db.js";

const OTHER_MODEL_ID = "其他";
const TOP_MODEL_COUNT = 5;
const DECISION_APIS = new Set([
  "typesafe", "openrouter-decisions", "workers-ai-systemone", "openai-decisions",
  "google-decisions", "liquid-systemone", "nace-systemone",
]);
const MODEL_ID_MAX = 64;
const SYNC_THROTTLE_MS = 30_000;
const SYNC_TIMEOUT_MS = 60_000;

const DASHBOARD_URL = "http://127.0.0.1:3847/";
const DASHBOARD_PROBE_MS = 800;
/**
 * Deep link the statistics page embeds. The native client routes on the URL
 * hash and defaults to `24h`, which shows an empty page for anyone who has not
 * run OMP today; `all` is the range that always has data in this profile.
 */
const DASHBOARD_EMBED_URL = `${DASHBOARD_URL}#/overview?range=all`;
/** A cold dashboard parses session tails before it can answer, so poll past that. */
const DASHBOARD_START_TIMEOUT_MS = 20_000;
const DASHBOARD_POLL_MS = 250;

const openOk = (): ConfigWriteResult => ({
  applied: true,
  runtimeEffect: "immediate",
  message: hostText("正在打开 OMP Stats 仪表盘。", "Opening the OMP Stats dashboard."),
});

const openedOk = (): ConfigWriteResult => ({
  applied: true,
  runtimeEffect: "immediate",
  message: hostText("已在浏览器打开 OMP Stats 仪表盘。", "Opened the OMP Stats dashboard in your browser."),
});

export interface OmpUsageAdapterOptions {
  readonly home?: string;
  readonly statsDbPath?: string;
  readonly locateOmp?: () => Promise<string | undefined>;
  readonly exec?: (exe: string, args: string[]) => Promise<{ stdout: string; stderr: string; code: number }>;
  readonly spawnDashboard?: (exe: string, options?: { readonly open?: boolean }) => void | Promise<void>;
  readonly openUrl?: (url: string) => Promise<void>;
  readonly probeDashboard?: () => Promise<boolean>;
  readonly now?: () => number;
  readonly syncThrottleMs?: number;
  /** Injectable sleep so the startup poll runs instantly under test. */
  readonly delay?: (ms: number) => Promise<void>;
  /** How long a cold dashboard may take to answer before reporting unavailable. */
  readonly dashboardStartTimeoutMs?: number;
}

interface ModelDayRow {
  readonly date: string;
  readonly model: string;
  readonly tokens: number;
}

interface HourRow {
  readonly hour: number;
  readonly model: string;
  readonly tokens: number;
}

function emptyModel(generatedAt: string, reason?: string): TokenUsageReadModel {
  return {
    generatedAt,
    days: [],
    models: [],
    byModel: [],
    hours: [],
    ...(reason === undefined ? {} : { unavailableReason: reason }),
  };
}

function isoNow(nowMs: number): string {
  return new Date(nowMs).toISOString();
}

function labelModel(raw: string): string {
  return sanitizeDisplayText(raw, MODEL_ID_MAX) ?? "unknown";
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function usageDbKey(dbPath: string, nowMs: number): Promise<string | undefined> {
  const [db, wal] = await Promise.all([
    stat(dbPath).catch(() => undefined),
    stat(`${dbPath}-wal`).catch(() => undefined),
  ]);
  if (db === undefined) return undefined;
  // WAL commits need not change stats.db until a checkpoint. The local date
  // also matters: the hourly series rolls over even when neither file changes.
  return [db.ino, db.mtimeMs, db.size, wal?.ino, wal?.mtimeMs, wal?.size, localDate(nowMs)].join("\0");
}

export async function defaultLocateOmp(): Promise<string | undefined> {
  const exeName = process.platform === "win32" ? "omp.exe" : "omp";
  const extraDirs = [join(homedir(), ".omp", "bin"), join(homedir(), ".local", "bin")];
  const dirs = [...(process.env.PATH ?? "").split(delimiter), ...extraDirs];
  for (const dir of dirs) {
    if (!dir) continue;
    const candidate = join(dir, exeName);
    if (await fileExists(candidate)) return candidate;
  }
  const whereBin =
    process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "where.exe") : "which";
  try {
    const locate = await managedLaunches.reserve("statistics");
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = locate(whereBin, [exeName], { timeout: 8_000, windowsHide: true },
        (error, text) => error ? reject(error) : resolve(text));
      child.stdin?.end();
    });
    const first = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    if (first && (await fileExists(first))) return first;
  } catch {
    /* PATH walk already failed */
  }
  return undefined;
}

/**
 * Start the native dashboard server.
 *
 * `open` decides whether `omp stats` may also launch the default browser. The
 * statistics page frames this dashboard, so an embedded start must not hand
 * the same panel to Edge/Chrome; the explicit 「在浏览器打开」 fallback still
 * must. The switch is an env var rather than a flag because an older Runtime
 * rejects unknown flags outright and would never start the server.
 */
async function defaultSpawnDashboard(exe: string, options?: { readonly open?: boolean }): Promise<void> {
  const create = await managedLaunches.reserve("statistics");
  const child = create(exe, ["stats"], {
    stdio: "ignore",
    windowsHide: true,
    ...(options?.open === true ? {} : { env: { ...process.env, OMP_STATS_NO_OPEN: "1" } }),
    // On Windows, `detached: true` allocates a new console window.
    ...(process.platform === "win32" ? {} : { detached: true }),
  });
  await once(child, "spawn");
  child.unref();
}

async function defaultProbeDashboard(): Promise<boolean> {
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), DASHBOARD_PROBE_MS);
    const response = await fetch("http://127.0.0.1:3847/api/stats/models", {
      method: "GET",
      signal: ac.signal,
    });
    clearTimeout(timer);
    return response.ok && response.headers.get("x-omp-stats-dashboard") !== null;
  } catch {
    return false;
  }
}

function collapseModels(rows: ReadonlyArray<ModelDayRow>, yearStartDate: string): {
  models: string[];
  byModel: ModelDayRow[];
} {
  const yearTotals = new Map<string, number>();
  for (const row of rows) {
    if (row.date < yearStartDate) continue;
    yearTotals.set(row.model, (yearTotals.get(row.model) ?? 0) + row.tokens);
  }
  const ranked = [...yearTotals.entries()].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]));
  const kept = new Set(ranked.slice(0, TOP_MODEL_COUNT).map(([id]) => id));
  const models = ranked.slice(0, TOP_MODEL_COUNT).map(([id]) => id);
  if (ranked.length > TOP_MODEL_COUNT) models.push(OTHER_MODEL_ID);

  const merged = new Map<string, number>();
  for (const row of rows) {
    const model = kept.has(row.model) ? row.model : OTHER_MODEL_ID;
    const key = `${row.date}\0${model}`;
    merged.set(key, (merged.get(key) ?? 0) + row.tokens);
  }
  const byModel: ModelDayRow[] = [];
  for (const [key, tokens] of merged) {
    const split = key.indexOf("\0");
    byModel.push({ date: key.slice(0, split), model: key.slice(split + 1), tokens });
  }
  byModel.sort((left, right) => left.date.localeCompare(right.date) || left.model.localeCompare(right.model));
  return { models, byModel };
}

function collapseHours(rows: ReadonlyArray<HourRow>, kept: ReadonlySet<string>, includeOther: boolean): HourRow[] {
  const merged = new Map<string, number>();
  for (const row of rows) {
    const model = kept.has(row.model) ? row.model : includeOther ? OTHER_MODEL_ID : row.model;
    if (!kept.has(row.model) && !includeOther) continue;
    const key = `${row.hour}\0${model}`;
    merged.set(key, (merged.get(key) ?? 0) + row.tokens);
  }
  const hours: HourRow[] = [];
  for (const [key, tokens] of merged) {
    const split = key.indexOf("\0");
    hours.push({ hour: Number(key.slice(0, split)), model: key.slice(split + 1), tokens });
  }
  hours.sort((left, right) => left.hour - right.hour || left.model.localeCompare(right.model));
  return hours;
}

async function readUsageDb(dbPath: string, nowMs: number): Promise<TokenUsageReadModel | undefined> {
  const rows = await readUsageDbRows(dbPath, nowMs).catch(() => undefined);
  if (!rows) return undefined;
  const yearStartDate = `${new Date(nowMs).getFullYear()}-01-01`;

  const byDateTotal = new Map<string, number>();
  const modelDays: ModelDayRow[] = [];
  const hourRows: HourRow[] = [];
  const dayModelAcc = new Map<string, number>();

  for (const { date, hour, model: rawModel, tokens: rawTokens } of rows.byHour) {
    const tokens = typeof rawTokens === "number" ? rawTokens : Number(rawTokens);
    if (!date || !Number.isFinite(tokens) || tokens <= 0) continue;
    const model = labelModel(typeof rawModel === "string" ? rawModel : "");
    byDateTotal.set(date, (byDateTotal.get(date) ?? 0) + tokens);
    const key = `${date}\0${model}`;
    dayModelAcc.set(key, (dayModelAcc.get(key) ?? 0) + tokens);
    if (hour !== null) hourRows.push({ hour, model, tokens });
  }

  for (const [key, tokens] of dayModelAcc) {
    const split = key.indexOf("\0");
    modelDays.push({ date: key.slice(0, split), model: key.slice(split + 1), tokens });
  }

  const collapsed = collapseModels(modelDays, yearStartDate);
  const kept = new Set(collapsed.models.filter((id) => id !== OTHER_MODEL_ID));
  const hours = collapseHours(hourRows, kept, collapsed.models.includes(OTHER_MODEL_ID));

  const days = [...byDateTotal.entries()]
    .sort((left, right) => left[0].localeCompare(right[0]))
    .map(([date, totalTokens]) => ({ date, totalTokens }));

  const totals = new Map<string, NonNullable<TokenUsageReadModel["offTranscript"]>[number]>();
  const decisions: NonNullable<TokenUsageReadModel["decisionModels"]>[number][] = [];
  for (const row of rows.sideChannels) {
    const purpose = String(row.purpose);
    const base = purpose.split(":")[0]!;
    const kind = ["title", "title-fork", "title-drift"].includes(base) ? "title"
      : ["job-caption", "job-widget", "task-completion-probe"].includes(base) ? "jobCaption"
      : ["judge", "judge_batch"].includes(base) ? "judge"
      : base === "cache-warm" ? "cacheWarming" : undefined;
    const requests = Number(row.requests), tokens = Number(row.tokens);
    if (kind) {
      const previous = totals.get(kind);
      totals.set(kind, { kind, requests: requests + (previous?.requests ?? 0), tokens: tokens + (previous?.tokens ?? 0) });
    }
    if (typeof row.api === "string" && DECISION_APIS.has(row.api)) {
      decisions.push({ purpose: labelModel(purpose), provider: labelModel(String(row.provider)), model: labelModel(String(row.model)), requests, tokens });
    }
  }
  return {
    generatedAt: isoNow(nowMs),
    offTranscript: [...totals.values()],
    decisionModels: decisions.sort((a, b) => b.tokens - a.tokens).slice(0, 32),
    days,
    models: collapsed.models.map((id) => ({ id })),
    byModel: collapsed.byModel,
    hours,
  };
}

export function createOmpUsageService(options: OmpUsageAdapterOptions = {}): HostUsageService & { sync(): Promise<void> } {
  const home = options.home ?? homedir();
  const statsDbPath = options.statsDbPath ?? getStatsDbPath(home);
  const locateOmp = options.locateOmp ?? defaultLocateOmp;
  const lifetime = new AbortController();
  let synchronizing: ChildProcess | undefined;
  const exec =
    options.exec ??
    (async (exe: string, args: string[]) => {
      const create = await managedLaunches.reserve("statistics", lifetime.signal);
      const child = create(exe, args, { windowsHide: true, timeout: SYNC_TIMEOUT_MS, stdio: "ignore" });
      synchronizing = child;
      try {
        const [code] = await once(child, "close");
        return { stdout: "", stderr: "", code: code ?? 1 };
      } finally { synchronizing = undefined; }
    });
  const spawnDashboard = options.spawnDashboard ?? defaultSpawnDashboard;
  const openUrl = options.openUrl;
  const probeDashboard = options.probeDashboard ?? defaultProbeDashboard;
  const now = options.now ?? Date.now;
  const throttleMs = options.syncThrottleMs ?? SYNC_THROTTLE_MS;
  const delay = options.delay ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const startTimeoutMs = options.dashboardStartTimeoutMs ?? DASHBOARD_START_TIMEOUT_MS;
  /** Resolved once a dashboard answered; later calls skip the startup poll. */
  let dashboardUrl: string | undefined;
  let dashboardStarting: Promise<DashboardStart> | undefined;

  type DashboardStart = { readonly url: string } | { readonly reason: string };

  /**
   * Resolve a dashboard endpoint, starting one when nothing answers. A page
   * mount and the homepage card can ask at the same time, so concurrent callers
   * share one spawn instead of racing two servers onto the same port.
   */
  async function ensureDashboard(): Promise<DashboardStart> {
    // Always probe before answering: a panel that died after we first reached it
    // must not keep reporting "running" from a cached URL.
    if (await probeDashboard()) {
      dashboardUrl = DASHBOARD_EMBED_URL;
      return { url: dashboardUrl };
    }
    dashboardUrl = undefined;
    if (dashboardStarting !== undefined) return dashboardStarting;
    dashboardStarting ??= (async (): Promise<DashboardStart> => {
      try {
        const exe = await locateOmp();
        if (exe === undefined) {
          return { reason: hostText("未找到 OMP Runtime，无法启动本机统计面板。", "OMP Runtime not found; cannot launch the local stats dashboard.") };
        }
        await spawnDashboard(exe);
        const deadline = now() + startTimeoutMs;
        // The clock is the primary budget, but a stalled or non-advancing clock
        // must never spin this loop forever: bound the attempts as well.
        const maxPolls = Math.max(1, Math.ceil(startTimeoutMs / DASHBOARD_POLL_MS) + 4);
        for (let poll = 0; poll < maxPolls && now() < deadline; poll += 1) {
          await delay(DASHBOARD_POLL_MS);
          if (await probeDashboard()) return { url: DASHBOARD_EMBED_URL };
        }
        return { reason: hostText("本机统计面板未在预期时间内就绪，可稍后重试或在浏览器打开。", "The local stats dashboard did not become ready in time; retry shortly or open it in your browser.") };
      } catch {
        // A rejected locator or spawn must not leave the shared promise stuck.
        return { reason: hostText("启动本机统计面板失败。", "Failed to start the local stats dashboard.") };
      }
    })();
    const result = await dashboardStarting;
    dashboardStarting = undefined;
    if ("url" in result) dashboardUrl = result.url;
    return result;
  }

  let nextSyncAt = 0;
  let lastSyncedAt: string | undefined;
  let failures = 0;
  let inflight: Promise<void> | undefined;
  let syncError: "missing" | "failed" | undefined;
  let cached: { readonly key: string; readonly model: TokenUsageReadModel } | undefined;
  let reading: { readonly key: string; readonly result: Promise<TokenUsageReadModel | undefined> } | undefined;

  async function sync(): Promise<void> {
    if (inflight) return inflight;
    if (lifetime.signal.aborted || now() < nextSyncAt) return;
    inflight = (async () => {
      try {
        const exe = await locateOmp();
        if (!exe) syncError = "missing";
        else if ((await exec(exe, ["stats", "--summary"])).code !== 0) syncError = "failed";
        else {
          syncError = undefined;
          lastSyncedAt = isoNow(now());
        }
      } catch {
        syncError = "failed";
      }
    })().finally(() => {
      failures = syncError ? Math.min(5, failures + 1) : 0;
      nextSyncAt = now() + throttleMs * 2 ** failures;
      inflight = undefined;
    });
    return inflight;
  }

  async function readCachedUsage(key: string | undefined, nowMs: number): Promise<TokenUsageReadModel | undefined> {
    if (key === undefined || cached?.key === key) return cached?.model;
    if (reading?.key === key) return reading.result;
    const previous = reading?.result;
    const pending = { key, result: previous
      ? previous.then(() => readUsageDb(statsDbPath, nowMs))
      : readUsageDb(statsDbPath, nowMs) };
    reading = pending;
    try {
      const model = await pending.result;
      if (model !== undefined && reading === pending) cached = { key, model };
      return model;
    } finally {
      if (reading === pending) reading = undefined;
    }
  }

  return {
    sync,
    async dispose() {
      lifetime.abort();
      synchronizing?.kill("SIGKILL");
      await inflight;
    },
    async get(): Promise<TokenUsageReadModel> {
      const nowMs = now();
      const key = await usageDbKey(statsDbPath, nowMs);
      const model = await readCachedUsage(key, nowMs) ?? cached?.model;
      if (model?.days.length) return lastSyncedAt ? { ...model, lastSyncedAt } : model;
      const unavailableReason = syncError === "missing"
        ? hostText("未找到 omp。安装 OMP 或将其加入 PATH 后即可同步用量。", "omp was not found. Install OMP or add it to PATH to sync usage.")
        : syncError === "failed"
          ? hostText("用量同步失败，将稍后重试。", "Usage sync failed. Studio will retry later.")
          : key !== undefined && !model
            ? hostText("无法读取用量库。", "Unable to read the usage database.")
            : hostText("尚未同步到用量数据。可点击「打开 OMP Stats」生成统计库。", "No usage data synced yet. Click Open OMP Stats to build the stats database.");
      return { ...(model ?? emptyModel(isoNow(nowMs))), unavailableReason, ...(lastSyncedAt && { lastSyncedAt }) };
    },

    async dashboard(input): Promise<StatsDashboardReadModel> {
      if (input?.probeOnly) {
        return await probeDashboard() ? { available: true, url: DASHBOARD_EMBED_URL } : { available: false };
      }
      const result = await ensureDashboard();
      return "url" in result ? { available: true, url: result.url } : { available: false, reason: result.reason };
    },

    async openDashboard(): Promise<ConfigWriteResult> {
      const exe = await locateOmp();
      if (exe === undefined) {
        throw { code: "UNAVAILABLE", message: hostText("未找到 omp。安装 OMP 或将其加入 PATH 后再打开 Stats。", "omp was not found. Install OMP or add it to PATH before opening Stats.") };
      }
      try {
        const live = await probeDashboard();
        if (live && openUrl !== undefined) {
          await openUrl(DASHBOARD_URL);
          return openedOk();
        }
        // An explicit request to see the panel in a browser keeps `omp stats`
        // opening one; only the embedded start suppresses it.
        await spawnDashboard(exe, { open: true });
      } catch (error) {
        const message = error instanceof Error ? error.message : hostText("打开 OMP Stats 失败", "Failed to open OMP Stats");
        throw { code: "UNAVAILABLE", message };
      }
      return openOk();
    },
  };
}
