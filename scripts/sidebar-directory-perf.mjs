/**
 * OMP Studio — 左侧对话列表架构升级性能基准与专项压测脚本（Phase 0 / Phase 4 共用）
 *
 * 覆盖：
 *   1. 现状 I/O 基线（scanSessionCatalog 冷/热、15 项目并发风暴、单次发送 0/2/8s 9 次盲刷四项拆分）
 *   2. DTO 编码与 120ms RTT 分块线速基线（短英文 vs 120 汉字、256 KiB 有界不可变快照 vs 旧 history.list）
 *   3. 纯内存索引 vs node:sqlite 可重建缓存对照（无缓存冷建 / SQLite 暖库冷启动 / 内存热读 / 单文件增量 / 内存与盘占）
 *   4. 三项专项压测：
 *      (a) 外部 CLI 持续追加 JSONL 并发读取 5,000 条目录（验证零 CURSOR_STALE 饥饿 & 零未捕获锁冲突）
 *      (b) Host 异常强杀 (SIGKILL) SQLite WAL 恢复与 JSONL 对账 + SQLITE_BUSY 不删库降级 + 确认损坏重建
 *      (c) 目录索引持续更新期间 control 车道审批/取消/停止响应延迟（对比主线程 vs Worker SQLite）
 *   5. 真 Chromium 渲染、样式重算、布局与 LoAF (>50ms) 实测（500 / 2,000 / 5,000 行，含 A/B 因素拆解）
 *
 * 用法：
 *   node scripts/sidebar-directory-perf.mjs
 *   node scripts/sidebar-directory-perf.mjs --scales 500,2000,5000 --report outputs/sidebar-directory-perf.json
 *   node scripts/sidebar-directory-perf.mjs --skip-browser
 *   node scripts/sidebar-directory-perf.mjs --browser-only --baseline-ref 41920301 --report outputs/sidebar-directory-perf-control.json
 *   node scripts/sidebar-directory-perf.mjs --phase4 --report outputs/sidebar-directory-perf-phase4.json
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { createReadStream, existsSync, readFileSync, writeFileSync } from "node:fs";
import { appendFile, lstat, mkdir, open, readdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createNetServer, connect as connectNet } from "node:net";
import { cpus, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(SCRIPT_PATH), "..");

const DIRECTORY_INDEX_MAX_ENCODED_BYTES = 256 * 1024;
const PROJECT_COUNT = 15;
const DEEP_FORK_DEPTH = 8;
const GIANT_BRANCH_COUNT = 100;
const RTT_MS = 120;

// ---------------------------------------------------------------------------
// Stats & formatting helpers
// ---------------------------------------------------------------------------

function summarize(samples) {
  if (!samples.length) return { n: 0, p50: 0, p95: 0, p99: 0, max: 0, mean: 0 };
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1))];
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const round = (v) => Number(v.toFixed(2));
  return {
    n: sorted.length,
    p50: round(at(0.5)),
    p95: round(at(0.95)),
    p99: round(at(0.99)),
    max: round(sorted[sorted.length - 1]),
    mean: round(sum / sorted.length),
  };
}

function mb(bytes) {
  return Number((bytes / (1024 * 1024)).toFixed(2));
}

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

async function rmWithRetry(dir) {
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      await rm(dir, { recursive: true, force: true });
      return;
    } catch {
      await delay(60 * (attempt + 1));
    }
  }
}

function parseArgs(argv) {
  const opts = {
    scales: [500, 2000, 5000],
    phase4: argv.includes("--phase4"),
    report: join(ROOT, "outputs", argv.includes("--phase4") ? "sidebar-directory-perf-phase4.json" : "sidebar-directory-perf-phase0.json"),
    skipBrowser: false,
    browserOnly: false,
    internalWorker: null,
    workerPayload: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--scales" && argv[i + 1]) {
      opts.scales = argv[++i].split(",").map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0);
    } else if (arg === "--report" && argv[i + 1]) {
      opts.report = resolve(ROOT, argv[++i]);
    } else if (arg === "--baseline-ref" && argv[i + 1]) {
      opts.baselineRef = argv[++i];
      assert.match(opts.baselineRef, /^[\da-f]{7,40}$/i, "Supply a Git commit for the legacy sidebar stylesheet");
    } else if (arg === "--skip-browser") {
      opts.skipBrowser = true;
    } else if (arg === "--browser-only") {
      opts.browserOnly = true;
    } else if (arg === "--internal-worker" && argv[i + 1]) {
      opts.internalWorker = argv[++i];
    } else if (arg === "--payload" && argv[i + 1]) {
      opts.workerPayload = JSON.parse(argv[++i]);
    }
  }
  return opts;
}

// ---------------------------------------------------------------------------
// Synthetic OMP JSONL Corpus Generator (matches real session-catalog.ts schema)
// ---------------------------------------------------------------------------

const ZH_TITLE_BASE =
  "优化左侧对话列表虚拟滚动与跨主机目录索引一致性栅栏及分叉树连线性能基准验证方案设计审查讨论记录并同步验证高延迟远程连接与长中文标题分页边界";

function makeTitle(index) {
  if (index % 5 === 0) {
    return `Session #${index} refactor directory store & virtual scroll`;
  }
  const tag = `[会话${String(index).padStart(4, "0")}] `;
  const needed = Math.max(20, 120 - tag.length);
  return (tag + ZH_TITLE_BASE.slice(0, needed)).slice(0, 120);
}

function buildStandardSessionLines({
  id,
  cwd,
  title,
  createdAt,
  lastActiveAt,
  parentSession,
  forkedAt,
  turns = 4,
  waitingForApproval = false,
  lastTurnError = false,
  localBranches = 1,
}) {
  const lines = [];
  const header = {
    type: "session",
    id,
    timestamp: createdAt,
    cwd,
    studioOrigin: "studio-host",
    ...(parentSession ? { parentSession } : {}),
    ...(forkedAt ? { forkedAt } : {}),
  };
  lines.push(JSON.stringify(header));
  lines.push(JSON.stringify({ type: "title", title }));

  const baseMs = Date.parse(createdAt);
  const endMs = Date.parse(lastActiveAt);
  const stepMs = Math.max(1000, Math.floor((endMs - baseMs) / Math.max(1, turns * 2 + localBranches)));

  const rootUserId = `u-${id}-0`;
  const rootAssistantId = `a-${id}-0`;
  lines.push(JSON.stringify({
    type: "message",
    id: rootUserId,
    parentId: null,
    timestamp: new Date(baseMs + stepMs).toISOString(),
    message: { role: "user", content: `请检查工作区 ${cwd} 下的目录索引与分页边界问题（编号 ${id}）。` },
  }));
  lines.push(JSON.stringify({
    type: "message",
    id: rootAssistantId,
    parentId: rootUserId,
    timestamp: new Date(baseMs + stepMs * 2).toISOString(),
    message: {
      role: "assistant",
      stopReason: "stop",
      content: [{ type: "text", text: `已完成初步排查，正在分析 ${title.slice(0, 48)} 的调用链与性能热点。` }],
    },
  }));

  let prevId = rootAssistantId;
  if (localBranches > 1) {
    // Create `localBranches` distinct sibling branches off rootAssistantId
    for (let b = 0; b < localBranches; b++) {
      const bu = `bu-${id}-${b}`;
      const ba = `ba-${id}-${b}`;
      const tsU = new Date(baseMs + stepMs * (2 + b) + 100).toISOString();
      const tsA = new Date(baseMs + stepMs * (2 + b) + 500).toISOString();
      lines.push(JSON.stringify({
        type: "message",
        id: bu,
        parentId: rootAssistantId,
        timestamp: tsU,
        message: { role: "user", content: `分支方案 #${b + 1}：尝试使用不同的虚拟列表 overscan 与快照缓存策略` },
      }));
      lines.push(JSON.stringify({
        type: "message",
        id: ba,
        parentId: bu,
        timestamp: tsA,
        message: {
          role: "assistant",
          stopReason: b === localBranches - 1 && lastTurnError ? "error" : "stop",
          content: [{ type: "text", text: `分支 #${b + 1} 的分析结果已记录。` }],
        },
      }));
      prevId = ba;
    }
  } else {
    for (let t = 1; t < turns; t++) {
      const uid = `u-${id}-${t}`;
      const aid = `a-${id}-${t}`;
      const tsU = new Date(Math.min(endMs - 1000, baseMs + stepMs * (t * 2 + 1))).toISOString();
      const tsA = t === turns - 1 ? lastActiveAt : new Date(Math.min(endMs - 500, baseMs + stepMs * (t * 2 + 2))).toISOString();
      lines.push(JSON.stringify({
        type: "message",
        id: uid,
        parentId: prevId,
        timestamp: tsU,
        message: { role: "user", content: `第 ${t + 1} 轮追问：补充分析 ${id} 的内存预算与并发边界条件。` },
      }));
      lines.push(JSON.stringify({
        type: "message",
        id: aid,
        parentId: uid,
        timestamp: tsA,
        message: {
          role: "assistant",
          stopReason: t === turns - 1 && lastTurnError ? "error" : "stop",
          content: [{ type: "text", text: `第 ${t + 1} 轮回复：已验证元数据体积、增量更新与锁降级边界。` }],
        },
      }));
      prevId = aid;
    }
  }

  if (waitingForApproval) {
    lines.push(JSON.stringify({
      type: "custom",
      id: `appr-${id}`,
      parentId: prevId,
      customType: "tool_approval_requested",
      timestamp: lastActiveAt,
      data: { toolCallId: `tc-${id}` },
    }));
  }

  return { text: lines.join("\n") + "\n", leafId: prevId, rootAssistantId };
}

async function generateCorpus(baseDir, count, dense = false) {
  const agentDir = join(baseDir, `agent-${count}`);
  const sessionsRoot = join(agentDir, "sessions");
  const archiveRoot = join(agentDir, "archive", "sessions");
  await mkdir(sessionsRoot, { recursive: true });
  await mkdir(archiveRoot, { recursive: true });

  const workspaces = Array.from({ length: PROJECT_COUNT }, (_, idx) => ({
    workspaceId: `ws-${String(idx + 1).padStart(2, "0")}`,
    name: `project-${String(idx + 1).padStart(2, "0")}`,
    cwd: join(baseDir, "workspaces", `project-${String(idx + 1).padStart(2, "0")}`),
    subDir: join(sessionsRoot, `project-${String(idx + 1).padStart(2, "0")}`),
  }));
  await Promise.all(workspaces.map((ws) => mkdir(ws.subDir, { recursive: true })));

  const pinnedIds = [];
  const manifest = [];
  const now = Date.parse("2026-12-16T04:00:00.000Z");

  // Project 0 gets:
  //   - 4 deep fork chains of depth 8 (32 sessions)
  //   - 1 giant 100-local-branch root + 20 forked child sessions (21 sessions)
  // Remaining sessions are distributed evenly across all 15 workspaces.
  let seq = 0;

  const writeJobs = [];
  const queueSession = (ws, opts) => {
    if (dense) {
      ws = workspaces[0];
      opts = { ...opts, title: ZH_TITLE_BASE.repeat(2).slice(0, 120) };
    }
    const file = join(ws.subDir, `${opts.fileStamp}_${opts.id}.jsonl`);
    const built = buildStandardSessionLines({ ...opts, cwd: ws.cwd });
    if (opts.pinned) pinnedIds.push(opts.id);
    manifest.push({
      id: opts.id,
      leafId: built.leafId,
      workspaceId: ws.workspaceId,
      cwd: ws.cwd,
      file,
      title: opts.title,
      lastActiveAt: opts.lastActiveAt,
      localBranches: opts.localBranches ?? 1,
      parentSession: opts.parentSession,
    });
    writeJobs.push(() => writeFile(file, built.text, "utf8"));
    return { file, ...built };
  };

  // 1) Deep fork chains (4 chains x depth 8 = 32 sessions in ws-01)
  for (let c = 0; c < 4 && seq < count; c++) {
    let parentFile;
    let forkPointId;
    for (let d = 0; d < DEEP_FORK_DEPTH && seq < count; d++) {
      const idx = seq++;
      const id = `sess-deep-${c}-${d}-${String(idx).padStart(5, "0")}`;
      const tsBase = now - (count - idx) * 60_000;
      const createdAt = new Date(tsBase - 300_000).toISOString();
      const lastActiveAt = new Date(tsBase).toISOString();
      const res = queueSession(workspaces[0], {
        id,
        fileStamp: `2026-12-16T00-00-${String(idx % 60).padStart(2, "0")}`,
        title: makeTitle(idx),
        createdAt,
        lastActiveAt,
        parentSession: parentFile,
        forkedAt: forkPointId,
        turns: 4,
        pinned: d === 0 && c === 0,
      });
      parentFile = res.file;
      forkPointId = res.rootAssistantId;
    }
  }

  // 2) Giant 100-branch family root + 20 forked children in ws-01
  if (seq < count) {
    const rootIdx = seq++;
    const rootId = `sess-giant-root-${String(rootIdx).padStart(5, "0")}`;
    const tsBase = now - 10_000;
    const giantRoot = queueSession(workspaces[0], {
      id: rootId,
      fileStamp: "2026-12-16T03-59-50",
      title: `[百分支超大家族] ${makeTitle(rootIdx)}`.slice(0, 120),
      createdAt: new Date(tsBase - 3_600_000).toISOString(),
      lastActiveAt: new Date(tsBase).toISOString(),
      localBranches: GIANT_BRANCH_COUNT,
      pinned: true,
    });
    for (let k = 0; k < 20 && seq < count; k++) {
      const idx = seq++;
      const id = `sess-giant-child-${k}-${String(idx).padStart(5, "0")}`;
      const childTs = now - (k + 1) * 30_000;
      queueSession(workspaces[0], {
        id,
        fileStamp: `2026-12-16T03-${String(k).padStart(2, "0")}-00`,
        title: makeTitle(idx),
        createdAt: new Date(childTs - 120_000).toISOString(),
        lastActiveAt: new Date(childTs).toISOString(),
        parentSession: giantRoot.file,
        forkedAt: `ba-${rootId}-${k % GIANT_BRANCH_COUNT}`,
        turns: 3,
      });
    }
  }

  // 3) Fill remaining sessions across all 15 projects (with occasional 2-3 branch sessions)
  while (seq < count) {
    const idx = seq++;
    const ws = workspaces[idx % PROJECT_COUNT];
    const id = `sess-${ws.workspaceId}-${String(idx).padStart(5, "0")}`;
    const tsBase = now - (count - idx) * 45_000;
    const createdAt = new Date(tsBase - 240_000).toISOString();
    const lastActiveAt = new Date(tsBase).toISOString();
    queueSession(ws, {
      id,
      fileStamp: `2026-12-${String(1 + (idx % 15)).padStart(2, "0")}T12-00-00`,
      title: makeTitle(idx),
      createdAt,
      lastActiveAt,
      turns: 4 + (idx % 4),
      localBranches: idx % 25 === 0 ? 4 : 1,
      waitingForApproval: idx % 37 === 0,
      lastTurnError: idx % 23 === 0,
      pinned: idx % 40 === 0 && pinnedIds.length < 64,
    });
  }

  // Write files with bounded concurrency
  const concurrency = 48;
  let cursor = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (cursor < writeJobs.length) {
        const job = writeJobs[cursor++];
        await job();
      }
    }),
  );

  await writeFile(join(agentDir, "session-pins.json"), JSON.stringify(pinnedIds), "utf8");
  return { agentDir, sessionsRoot, archiveRoot, workspaces, pinnedIds, manifest };
}

// ---------------------------------------------------------------------------
// Fast single-file parser (prototype matching session-catalog.ts semantics)
// ---------------------------------------------------------------------------

function normalizeTimestamp(value) {
  if (typeof value !== "string") return undefined;
  const t = Date.parse(value);
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
}

function sanitizeTitle(value) {
  if (typeof value !== "string") return undefined;
  const s = value.split(/\r?\n/u)[0]?.replace(/[\x00-\x1f\x7f]/gu, "").trim();
  return s && s.length > 0 ? s.slice(0, 120) : undefined;
}

function sessionIdFromRef(value) {
  if (typeof value !== "string") return undefined;
  const name = value.slice(Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\")) + 1).replace(/\.jsonl(?:\.gz)?$/u, "");
  const id = name.slice(name.lastIndexOf("_") + 1);
  return /^[A-Za-z0-9-]{1,128}$/u.test(id) ? id : undefined;
}

async function parseSessionFileFull(file, stat) {
  const raw = await readFile(file, "utf8");
  const lines = raw.split(/\r?\n/u);
  let sessionId;
  let cwd;
  let studioOrigin;
  let sessionKind;
  let createdAt;
  let titleSlot;
  let latestTitleChange;
  let headerTitle;
  let parentFile;
  let forkedFromSessionId;
  let forkPointId;
  let hasConversationMessage = false;
  let lastActivityAt;

  const nodes = new Map();
  let leaf = null;
  let lastSelfSelected = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (!row || typeof row !== "object") continue;
    if (row.type === "session" && typeof row.id === "string" && row.id.length > 0) {
      sessionId = row.id;
      if (typeof row.cwd === "string" && row.cwd.length > 0) cwd = row.cwd;
      if (typeof row.studioOrigin === "string") studioOrigin = row.studioOrigin;
      if (row.studioSessionKind === "chat") sessionKind = "chat";
      createdAt = normalizeTimestamp(row.timestamp);
      if (typeof row.title === "string") headerTitle = row.title;
      const fork = row.continuationOf === undefined && (row.forkTrigger !== "linked" || (row.forkBaseline && typeof row.forkBaseline === "object"));
      if (fork) {
        if (typeof row.parentSession === "string") {
          parentFile = row.parentSession;
          const ref = sessionIdFromRef(row.parentSession);
          if (ref && ref !== row.id) forkedFromSessionId = ref;
        }
        if (typeof row.forkedAt === "string") forkPointId = row.forkedAt;
      }
      continue;
    }
    if (row.type === "title" && typeof row.title === "string") {
      titleSlot = row.title;
      continue;
    }
    if (row.type === "title_change" && typeof row.title === "string") {
      latestTitleChange = row.title;
      continue;
    }
    if (row.type === "message" || (row.type === "custom_message" && row.display === true)) {
      hasConversationMessage = true;
      const ts = normalizeTimestamp(row.timestamp);
      if (ts && (!lastActivityAt || ts > lastActivityAt)) lastActivityAt = ts;
    }
    if (typeof row.id !== "string") continue;
    const node = { parentId: typeof row.parentId === "string" ? row.parentId : null };
    if (row.type === "custom" && row.data && typeof row.data.toolCallId === "string") {
      if (row.customType === "tool_approval_requested") node.request = row.data.toolCallId;
      else if (row.customType === "tool_approval_resolved") node.resolved = row.data.toolCallId;
    } else if (row.type === "message" && row.message && typeof row.message === "object") {
      node.messageOutcome = row.message.role === "assistant" && row.message.stopReason === "error" ? "error" : "other";
      if (row.message.role === "toolResult" && typeof row.message.toolCallId === "string") node.result = row.message.toolCallId;
      if (row.message.role === "user" || row.message.role === "assistant") {
        node.visible = true;
        node.at = normalizeTimestamp(row.timestamp);
        if (row.message.role === "user") {
          const text = typeof row.message.content === "string" ? row.message.content : "";
          const p = sanitizeTitle(text);
          if (p) node.prompt = p;
        }
      }
    }
    nodes.set(row.id, node);
    leaf = row.activeLeafId === null ? null : typeof row.activeLeafId === "string" ? row.activeLeafId : row.id;
    if (leaf === row.id) lastSelfSelected = row.id;
  }

  if (!sessionId || !hasConversationMessage) return null;
  if (leaf !== null && !nodes.has(leaf)) leaf = lastSelfSelected;

  // Approval waiting & lastTurnError along active branch
  const resolved = new Set();
  const results = new Set();
  let waitingForApproval = false;
  let lastTurnError = false;
  let seenOutcome = false;
  const seen = new Set();
  for (let id = leaf; id !== null && !seen.has(id); ) {
    seen.add(id);
    const n = nodes.get(id);
    if (!n) break;
    if (n.resolved) resolved.add(n.resolved);
    if (n.result) results.add(n.result);
    if (n.request && !resolved.has(n.request) && !results.has(n.request)) waitingForApproval = true;
    if (!seenOutcome && n.messageOutcome !== undefined) {
      lastTurnError = n.messageOutcome === "error";
      seenOutcome = true;
    }
    id = n.parentId;
  }

  // Local branches
  const nearest = new Map();
  const ends = new Set();
  const visibleParent = new Map();
  const childCount = new Map();
  for (const [id, n] of nodes) {
    const p = n.parentId ? (nearest.get(n.parentId) ?? null) : null;
    nearest.set(id, n.visible ? id : p);
    if (!n.visible) continue;
    visibleParent.set(id, p);
    ends.add(id);
    if (p) {
      ends.delete(p);
      childCount.set(p, (childCount.get(p) ?? 0) + 1);
    }
  }
  const active = leaf ? nearest.get(leaf) : null;
  if (active) ends.add(active);
  const branches = ends.size < 2 ? [] : [...ends].map((leafId) => {
    let firstPrompt = "";
    const s = new Set();
    for (let id = leafId; id && !s.has(id); ) {
      s.add(id);
      const n = nodes.get(id);
      if (n?.prompt) firstPrompt = n.prompt;
      const vp = visibleParent.get(id) ?? null;
      if (vp && (childCount.get(vp) ?? 0) > 1) break;
      id = vp;
    }
    return {
      branchId: leafId,
      leafId,
      depth: 1,
      firstPrompt,
      lastActiveAt: nodes.get(leafId)?.at ?? lastActivityAt ?? stat.mtime.toISOString(),
      isActive: leafId === active,
    };
  });

  const title = sanitizeTitle(titleSlot) ?? sanitizeTitle(latestTitleChange) ?? sanitizeTitle(headerTitle);
  const modifiedAt = stat.mtime.toISOString();
  const meta = {
    file,
    mtimeMs: Math.trunc(Number(stat.mtimeMs)),
    ctimeMs: Math.trunc(Number(stat.ctimeMs)),
    size: Number(stat.size),
    ino: String(stat.ino ?? 0),
    sessionId,
    cwd: cwd ?? "",
    sessionKind: sessionKind ?? null,
    origin: studioOrigin === "studio-host" ? "studio" : "cli",
    title: title ?? null,
    startedAt: createdAt ?? modifiedAt,
    lastActiveAt: lastActivityAt ?? modifiedAt,
    waitingForApproval: waitingForApproval ? 1 : 0,
    lastTurnError: lastTurnError ? 1 : 0,
    forkedFromSessionId: forkedFromSessionId ?? null,
    parentFile: parentFile ?? null,
    forkPointId: forkPointId ?? null,
    localBranchCount: Math.max(0, branches.length - 1),
    hasTitleSlot: titleSlot !== undefined ? 1 : 0,
  };
  const detailsJson = branches.length > 0 ? JSON.stringify(branches) : null;
  const detailsHash = detailsJson ? createHash("sha1").update(detailsJson).digest("hex") : "";
  return { meta, branches, detailsJson, detailsHash };
}

async function listJsonlFiles(sessionsRoot) {
  const entries = await readdir(sessionsRoot, { withFileTypes: true });
  const files = [];
  for (const e of entries) {
    if (e.isSymbolicLink()) continue;
    const p = join(sessionsRoot, e.name);
    if (e.isFile() && e.name.endsWith(".jsonl")) {
      files.push(p);
    } else if (e.isDirectory()) {
      const children = await readdir(p, { withFileTypes: true });
      for (const c of children) {
        if (!c.isSymbolicLink() && c.isFile() && c.name.endsWith(".jsonl")) {
          files.push(join(p, c.name));
        }
      }
    }
  }
  return files.sort();
}

async function statAll(files, concurrency = 32) {
  const out = new Array(files.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, files.length) }, async () => {
      while (i < files.length) {
        const idx = i++;
        const file = files[idx];
        try {
          const st = await lstat(file, { bigint: true });
          if (st.isFile() && !st.isSymbolicLink()) out[idx] = { file, stat: st };
        } catch {
          // vanished
        }
      }
    }),
  );
  return out.filter(Boolean);
}

// ---------------------------------------------------------------------------
// SQLite Worker (reusable prototype matching usage-db.ts worker_threads pattern)
// ---------------------------------------------------------------------------

const SQLITE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS cache_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions_meta (
  file TEXT PRIMARY KEY,
  mtime_ms INTEGER NOT NULL,
  ctime_ms INTEGER NOT NULL,
  size INTEGER NOT NULL,
  ino TEXT NOT NULL,
  session_id TEXT NOT NULL,
  cwd TEXT NOT NULL,
  session_kind TEXT,
  origin TEXT NOT NULL,
  title TEXT,
  started_at TEXT NOT NULL,
  last_active_at TEXT NOT NULL,
  waiting_for_approval INTEGER NOT NULL,
  last_turn_error INTEGER NOT NULL,
  forked_from_session_id TEXT,
  parent_file TEXT,
  fork_point_id TEXT,
  local_branch_count INTEGER NOT NULL,
  has_title_slot INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_meta_cwd ON sessions_meta(cwd);
CREATE TABLE IF NOT EXISTS sessions_details (
  file TEXT PRIMARY KEY,
  details_hash TEXT NOT NULL,
  branches_json TEXT NOT NULL
);
`;

function openCatalogDb(dbPath, busyTimeoutMs = 500) {
  // Dynamic require/import handled by caller
  throw new Error("use createSqliteWorker or import('node:sqlite')");
}

const SQLITE_WORKER_SOURCE = `
import { parentPort } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = ${JSON.stringify(SQLITE_SCHEMA_SQL)};
let db = null;
let stmts = null;

function initDb(dbPath, busyTimeoutMs = 500) {
  if (db) { try { db.close(); } catch {} db = null; stmts = null; }
  db = new DatabaseSync(dbPath);
  db.exec("PRAGMA busy_timeout = " + Math.max(0, Number(busyTimeoutMs) | 0) + ";");
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA synchronous = NORMAL;");
  db.exec("PRAGMA temp_store = MEMORY;");
  const check = db.prepare("PRAGMA quick_check").get();
  if (!check || check.quick_check !== "ok") {
    throw new Error("SQLITE_CORRUPT: quick_check failed");
  }
  db.exec(SCHEMA);
  db.prepare("INSERT OR REPLACE INTO cache_meta(key, value) VALUES ('schema_version', '1')").run();
  stmts = {
    loadAllMeta: db.prepare("SELECT * FROM sessions_meta"),
    getDetails: db.prepare("SELECT file, details_hash, branches_json FROM sessions_details WHERE file = ?"),
    upsertMeta: db.prepare(\`
      INSERT OR REPLACE INTO sessions_meta (
        file, mtime_ms, ctime_ms, size, ino, session_id, cwd, session_kind, origin,
        title, started_at, last_active_at, waiting_for_approval, last_turn_error,
        forked_from_session_id, parent_file, fork_point_id, local_branch_count, has_title_slot
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    \`),
    upsertDetails: db.prepare("INSERT OR REPLACE INTO sessions_details (file, details_hash, branches_json) VALUES (?, ?, ?)"),
    deleteMeta: db.prepare("DELETE FROM sessions_meta WHERE file = ?"),
    deleteDetails: db.prepare("DELETE FROM sessions_details WHERE file = ?"),
  };
  return { ok: true };
}

function applyBatch({ upserts = [], deletes = [] }) {
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const file of deletes) {
      stmts.deleteMeta.run(file);
      stmts.deleteDetails.run(file);
    }
    for (const item of upserts) {
      const m = item.meta;
      stmts.upsertMeta.run(
        m.file, m.mtimeMs, m.ctimeMs, m.size, m.ino, m.sessionId, m.cwd, m.sessionKind, m.origin,
        m.title, m.startedAt, m.lastActiveAt, m.waitingForApproval, m.lastTurnError,
        m.forkedFromSessionId, m.parentFile, m.forkPointId, m.localBranchCount, m.hasTitleSlot
      );
      if (item.detailsJson) {
        stmts.upsertDetails.run(m.file, item.detailsHash, item.detailsJson);
      } else {
        stmts.deleteDetails.run(m.file);
      }
    }
    db.exec("COMMIT");
    return { count: upserts.length, deleted: deletes.length };
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch {}
    throw err;
  }
}

parentPort.on("message", ({ id, op, payload }) => {
  try {
    let result;
    if (op === "open") {
      result = initDb(payload.dbPath, payload.busyTimeoutMs);
    } else if (op === "loadAllMeta") {
      result = stmts.loadAllMeta.all();
    } else if (op === "applyBatch") {
      result = applyBatch(payload);
    } else if (op === "getDetails") {
      result = payload.files.map((f) => stmts.getDetails.get(f)).filter(Boolean);
    } else if (op === "close") {
      if (db) { try { db.close(); } catch {} db = null; stmts = null; }
      result = { closed: true };
    } else {
      throw new Error("Unknown op: " + op);
    }
    parentPort.postMessage({ id, ok: true, result });
  } catch (err) {
    parentPort.postMessage({
      id,
      ok: false,
      error: {
        message: err?.message ?? String(err),
        code: err?.code,
        errcode: err?.errcode,
        errstr: err?.errstr,
      },
    });
  }
});
`;

const SQLITE_WORKER_URL = new URL(`data:text/javascript,${encodeURIComponent(SQLITE_WORKER_SOURCE)}`);

class SqliteCacheClient {
  constructor() {
    this.worker = new Worker(SQLITE_WORKER_URL, { name: "bench-catalog-sqlite" });
    this.nextId = 1;
    this.pending = new Map();
    this.worker.on("message", (msg) => {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.ok) p.resolve(msg.result);
      else p.reject(Object.assign(new Error(msg.error.message), msg.error));
    });
    this.worker.on("error", (err) => {
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
    });
  }
  call(op, payload = {}) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, op, payload });
    });
  }
  async close() {
    try { await this.call("close"); } catch {}
    await this.worker.terminate();
  }
}

// Direct in-thread SQLite wrapper (for fair Worker vs In-Thread comparison)
async function openDirectSqlite(dbPath, busyTimeoutMs = 500) {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA synchronous = NORMAL;");
  db.exec("PRAGMA temp_store = MEMORY;");
  db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
  const check = db.prepare("PRAGMA quick_check").get();
  if (!check || check.quick_check !== "ok") {
    db.close();
    throw new Error("SQLITE_CORRUPT: quick_check failed");
  }
  db.exec(SQLITE_SCHEMA_SQL);
  const stmts = {
    loadAllMeta: db.prepare("SELECT * FROM sessions_meta"),
    getDetails: db.prepare("SELECT file, details_hash, branches_json FROM sessions_details WHERE file = ?"),
    upsertMeta: db.prepare(`
      INSERT OR REPLACE INTO sessions_meta (
        file, mtime_ms, ctime_ms, size, ino, session_id, cwd, session_kind, origin,
        title, started_at, last_active_at, waiting_for_approval, last_turn_error,
        forked_from_session_id, parent_file, fork_point_id, local_branch_count, has_title_slot
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    upsertDetails: db.prepare("INSERT OR REPLACE INTO sessions_details (file, details_hash, branches_json) VALUES (?, ?, ?)"),
    deleteMeta: db.prepare("DELETE FROM sessions_meta WHERE file = ?"),
    deleteDetails: db.prepare("DELETE FROM sessions_details WHERE file = ?"),
  };
  return {
    db,
    loadAllMeta: () => stmts.loadAllMeta.all(),
    getDetails: (files) => files.map((f) => stmts.getDetails.get(f)).filter(Boolean),
    applyBatch: ({ upserts = [], deletes = [] }) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const file of deletes) {
          stmts.deleteMeta.run(file);
          stmts.deleteDetails.run(file);
        }
        for (const item of upserts) {
          const m = item.meta;
          stmts.upsertMeta.run(
            m.file, m.mtimeMs, m.ctimeMs, m.size, m.ino, m.sessionId, m.cwd, m.sessionKind, m.origin,
            m.title, m.startedAt, m.lastActiveAt, m.waitingForApproval, m.lastTurnError,
            m.forkedFromSessionId, m.parentFile, m.forkPointId, m.localBranchCount, m.hasTitleSlot,
          );
          if (item.detailsJson) stmts.upsertDetails.run(m.file, item.detailsHash, item.detailsJson);
          else stmts.deleteDetails.run(m.file);
        }
        db.exec("COMMIT");
      } catch (err) {
        try { db.exec("ROLLBACK"); } catch {}
        throw err;
      }
    },
    close: () => db.close(),
  };
}

// ---------------------------------------------------------------------------
// Prototype Directory Index Builder & Chunked Snapshot Paginator
// ---------------------------------------------------------------------------

function metaRowFromDb(r) {
  return {
    file: r.file,
    mtimeMs: r.mtime_ms,
    ctimeMs: r.ctime_ms,
    size: r.size,
    ino: r.ino,
    sessionId: r.session_id,
    cwd: r.cwd,
    sessionKind: r.session_kind,
    origin: r.origin,
    title: r.title,
    startedAt: r.started_at,
    lastActiveAt: r.last_active_at,
    waitingForApproval: r.waiting_for_approval,
    lastTurnError: r.last_turn_error,
    forkedFromSessionId: r.forked_from_session_id,
    parentFile: r.parent_file,
    forkPointId: r.fork_point_id,
    localBranchCount: r.local_branch_count,
    hasTitleSlot: r.has_title_slot,
  };
}

function toDirectoryIndexEntry(meta, pinnedSet, historyIdFor, threadIdFor) {
  return {
    historyId: historyIdFor(meta.sessionId),
    threadId: threadIdFor(meta.sessionId),
    sessionId: meta.sessionId,
    ...(meta.sessionKind ? { sessionKind: meta.sessionKind } : {}),
    ...(meta.title ? { title: meta.title } : {}),
    status: "active",
    pinned: pinnedSet.has(meta.sessionId),
    startedAt: meta.startedAt,
    lastActiveAt: meta.lastActiveAt,
    ...(meta.waitingForApproval ? { waitingForApproval: true } : {}),
    ...(meta.lastTurnError ? { lastTurnError: true } : {}),
    ...(meta.forkedFromSessionId ? { forkedFromSessionId: meta.forkedFromSessionId } : {}),
    ...(meta.forkPointId ? { forkPointId: meta.forkPointId } : {}),
    localBranchCount: meta.localBranchCount,
  };
}

function sliceByByteBudget(entries, startIndex, maxBytes = DIRECTORY_INDEX_MAX_ENCODED_BYTES, softLimit = 800) {
  const chunk = [];
  let bytes = 256; // envelope overhead
  const endLimit = Math.min(entries.length, startIndex + softLimit);
  for (let i = startIndex; i < endLimit; i++) {
    const item = entries[i];
    const encodedLen = Buffer.byteLength(JSON.stringify(item), "utf8") + 1;
    if (chunk.length > 0 && bytes + encodedLen > maxBytes) {
      return { entries: chunk, nextIndex: i, bytes };
    }
    chunk.push(item);
    bytes += encodedLen;
  }
  return { entries: chunk, nextIndex: endLimit < entries.length ? endLimit : null, bytes };
}

// ---------------------------------------------------------------------------
// Internal child-process workers (for clean cold starts & crash/lock tests)
// ---------------------------------------------------------------------------

async function runInternalWorker(mode, payload) {
  if (mode === "cold-scan") {
    const { scanSessionCatalog } = await import(pathToFileURL(join(ROOT, "packages/studio-host/dist/src/session-catalog.js")).href);
    const { sessionsRoot, agentDir, archiveRoot, workspaces } = payload;

    // 1. Cold single-workspace scan (fresh V8 + empty caches)
    const t0 = performance.now();
    const single = await scanSessionCatalog({
      sessionsRoot,
      agentDir,
      archiveRoot,
      allowedCwd: workspaces[0].cwd,
      includeCliSessions: true,
    });
    const singleMs = performance.now() - t0;

    // 2. Cold 15-project storm (in a SECOND sub-mode or here? Wait — single already warmed headerCache!
    //    So we run cold15 in its own fresh process below.)
    const mem = process.memoryUsage();
    process.stdout.write(JSON.stringify({
      singleMs: Number(singleMs.toFixed(2)),
      sessionsFound: single.sessions.length,
      rssMb: mb(mem.rss),
      heapUsedMb: mb(mem.heapUsed),
    }));
    return;
  }

  if (mode === "cold-15-projects") {
    const { scanSessionCatalog } = await import(pathToFileURL(join(ROOT, "packages/studio-host/dist/src/session-catalog.js")).href);
    const { sessionsRoot, agentDir, archiveRoot, workspaces } = payload;

    // Cold round: 15 concurrent allowedCwd scans
    const coldTimes = [];
    const tCold0 = performance.now();
    await Promise.all(
      workspaces.map(async (ws) => {
        const s0 = performance.now();
        await scanSessionCatalog({
          sessionsRoot,
          agentDir,
          archiveRoot,
          allowedCwd: ws.cwd,
          includeCliSessions: true,
        });
        coldTimes.push(performance.now() - s0);
      }),
    );
    const coldTotalMs = performance.now() - tCold0;

    // Warm round: headerCache & approvalCache populated, still 15 x global readdir+lstat
    const warmTimes = [];
    const tWarm0 = performance.now();
    await Promise.all(
      workspaces.map(async (ws) => {
        const s0 = performance.now();
        await scanSessionCatalog({
          sessionsRoot,
          agentDir,
          archiveRoot,
          allowedCwd: ws.cwd,
          includeCliSessions: true,
        });
        warmTimes.push(performance.now() - s0);
      }),
    );
    const warmTotalMs = performance.now() - tWarm0;

    // Simulate single-send [0, 2000, 8000] 9x history.list burst on ws[0] after 1 file append
    const targetFile = payload.sampleFile;
    await appendFile(
      targetFile,
      JSON.stringify({
        type: "message",
        id: `send-burst-${Date.now()}`,
        parentId: null,
        timestamp: new Date().toISOString(),
        message: { role: "user", content: "测试单次发送后的 9 次轮询刷新开销" },
      }) + "\n",
      "utf8",
    );
    const burstTimes = [];
    const tBurst0 = performance.now();
    for (let k = 0; k < 9; k++) {
      const b0 = performance.now();
      await scanSessionCatalog({
        sessionsRoot,
        agentDir,
        archiveRoot,
        allowedCwd: workspaces[0].cwd,
        includeCliSessions: true,
      });
      burstTimes.push(performance.now() - b0);
    }
    const burstTotalMs = performance.now() - tBurst0;
    const mem = process.memoryUsage();
    process.stdout.write(JSON.stringify({
      coldTotalMs: Number(coldTotalMs.toFixed(2)),
      coldPerProject: summarize(coldTimes),
      warmTotalMs: Number(warmTotalMs.toFixed(2)),
      warmPerProject: summarize(warmTimes),
      singleSend9xTotalMs: Number(burstTotalMs.toFixed(2)),
      singleSend9xPerCall: summarize(burstTimes),
      rssMb: mb(mem.rss),
      heapUsedMb: mb(mem.heapUsed),
    }));
    return;
  }

  if (mode === "cold-memory-index") {
    const { sessionsRoot } = payload;
    const t0 = performance.now();
    const files = await listJsonlFiles(sessionsRoot);
    const statted = await statAll(files, 32);
    const byFile = new Map();
    const detailsByFile = new Map();
    let idx = 0;
    await Promise.all(
      Array.from({ length: 24 }, async () => {
        while (idx < statted.length) {
          const item = statted[idx++];
          const parsed = await parseSessionFileFull(item.file, item.stat);
          if (parsed) {
            byFile.set(item.file, parsed.meta);
            if (parsed.detailsJson) detailsByFile.set(item.file, parsed.branches);
          }
        }
      }),
    );
    const buildMs = performance.now() - t0;
    const mem = process.memoryUsage();
    process.stdout.write(JSON.stringify({
      buildMs: Number(buildMs.toFixed(2)),
      count: byFile.size,
      rssMb: mb(mem.rss),
      heapUsedMb: mb(mem.heapUsed),
    }));
    return;
  }

  if (mode === "cold-sqlite-restart") {
    const { sessionsRoot, dbPath, useWorker } = payload;
    const t0 = performance.now();
    const client = useWorker ? new SqliteCacheClient() : await openDirectSqlite(dbPath, 500);
    try {
      if (useWorker) await client.call("open", { dbPath, busyTimeoutMs: 500 });
      const tLoad0 = performance.now();
      const rows = useWorker ? await client.call("loadAllMeta") : client.loadAllMeta();
      const loadMetaMs = performance.now() - tLoad0;

      const byFile = new Map();
      for (const r of rows) {
        const meta = metaRowFromDb(r);
        byFile.set(meta.file, meta);
      }

      const tReconcile0 = performance.now();
      const files = await listJsonlFiles(sessionsRoot);
      const statted = await statAll(files, 32);
      const seenFiles = new Set();
      const dirty = [];
      for (const { file, stat } of statted) {
        seenFiles.add(file);
        const existing = byFile.get(file);
        if (
          !existing ||
          existing.mtimeMs !== Math.trunc(Number(stat.mtimeMs)) ||
          existing.ctimeMs !== Math.trunc(Number(stat.ctimeMs)) ||
          existing.size !== Number(stat.size) ||
          existing.ino !== String(stat.ino ?? 0)
        ) {
          dirty.push({ file, stat });
        }
      }
      const deleted = [];
      for (const file of byFile.keys()) {
        if (!seenFiles.has(file)) {
          deleted.push(file);
          byFile.delete(file);
        }
      }

      const upserts = [];
      let i = 0;
      await Promise.all(
        Array.from({ length: 24 }, async () => {
          while (i < dirty.length) {
            const item = dirty[i++];
            const parsed = await parseSessionFileFull(item.file, item.stat);
            if (parsed) {
              byFile.set(item.file, parsed.meta);
              upserts.push(parsed);
            }
          }
        }),
      );
      if (upserts.length > 0 || deleted.length > 0) {
        if (useWorker) await client.call("applyBatch", { upserts, deletes: deleted });
        else client.applyBatch({ upserts, deletes: deleted });
      }
      const reconcileMs = performance.now() - tReconcile0;
      const totalMs = performance.now() - t0;
      const mem = process.memoryUsage();
      process.stdout.write(JSON.stringify({
        totalMs: Number(totalMs.toFixed(2)),
        loadMetaMs: Number(loadMetaMs.toFixed(2)),
        reconcileMs: Number(reconcileMs.toFixed(2)),
        totalEntries: byFile.size,
        filesOpened: dirty.length,
        filesDeleted: deleted.length,
        rssMb: mb(mem.rss),
        heapUsedMb: mb(mem.heapUsed),
      }));
    } finally {
      await client.close();
    }
    return;
  }

  if (mode === "cli-writer") {
    const { activeFiles, newDir, cwd, durationMs } = payload;
    const endAt = Date.now() + durationMs;
    let appends = 0;
    let created = 0;
    while (Date.now() < endAt) {
      const target = activeFiles[appends % activeFiles.length];
      const msgId = `cli-${appends}-${Date.now()}`;
      const line = JSON.stringify({
        type: "message",
        id: msgId,
        parentId: null,
        timestamp: new Date().toISOString(),
        message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: `外部 CLI 持续追加写入 #${appends}` }] },
      }) + "\n";
      await appendFile(target, line, "utf8");
      appends++;

      if (appends % 25 === 0) {
        created++;
        const id = `cli-new-${created}-${randomUUID().slice(0, 8)}`;
        const nowIso = new Date().toISOString();
        const built = buildStandardSessionLines({
          id,
          cwd,
          title: `[CLI新增会话${created}] 外部并发写入目录对账验证会话`,
          createdAt: nowIso,
          lastActiveAt: nowIso,
          turns: 2,
        });
        await writeFile(join(newDir, `2026-12-16T04-10-${String(created % 60).padStart(2, "0")}_${id}.jsonl`), built.text, "utf8");
      }
      await delay(4);
    }
    process.stdout.write(JSON.stringify({ appends, created }));
    return;
  }

  if (mode === "kill-victim") {
    const { dbPath, targetFiles, deleteFiles, newDir, cwd } = payload;
    const direct = await openDirectSqlite(dbPath, 500);
    let txCount = 0;
    // Rapidly mutate JSONL files + write WAL transactions until parent sends SIGKILL
    for (let round = 0; round < 500; round++) {
      const file = targetFiles[round % targetFiles.length];
      const ts = new Date(Date.now() + round * 1000).toISOString();
      await appendFile(
        file,
        JSON.stringify({
          type: "message",
          id: `victim-${round}`,
          parentId: null,
          timestamp: ts,
          message: { role: "user", content: `强杀压测写入第 ${round} 轮` },
        }) + "\n",
        "utf8",
      );
      const st = await lstat(file, { bigint: true });
      const parsed = await parseSessionFileFull(file, st);
      const deletes = [];
      if (round === 15 && deleteFiles.length > 0) {
        for (const df of deleteFiles) {
          try { await unlink(df); deletes.push(df); } catch {}
        }
      }
      if (round === 20) {
        const id = "victim-created-session";
        const built = buildStandardSessionLines({
          id,
          cwd,
          title: "强杀前新建的 JSONL 会话必须被对账发现",
          createdAt: ts,
          lastActiveAt: ts,
          turns: 2,
        });
        const newFile = join(newDir, `2026-12-16T04-20-00_${id}.jsonl`);
        await writeFile(newFile, built.text, "utf8");
        // Intentionally do NOT commit this new file to SQLite before kill so recovery must find it!
      }
      if (parsed) {
        direct.applyBatch({ upserts: [parsed], deletes });
        txCount++;
      }
      if (txCount === 25) {
        process.stdout.write("READY\n");
      }
      await delay(5);
    }
    direct.close();
    return;
  }

  if (mode === "lock-holder") {
    const { dbPath, holdMs } = payload;
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(dbPath);
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("BEGIN EXCLUSIVE;");
    db.prepare("INSERT OR REPLACE INTO cache_meta(key, value) VALUES ('lock_test', 'held')").run();
    process.stdout.write("LOCKED\n");
    await Promise.race([
      delay(holdMs),
      new Promise((resolve) => {
        process.stdin.resume();
        process.stdin.once("data", resolve);
        process.stdin.once("end", resolve);
      }),
    ]);
    try { db.exec("ROLLBACK;"); } catch {}
    db.close();
    return;
  }

  throw new Error(`Unknown internal worker mode: ${mode}`);
}

function waitExit(child) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }
  return new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
}

function runWorkerSync(mode, payload) {
  const out = execFileSync(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", SCRIPT_PATH, "--internal-worker", mode, "--payload", JSON.stringify(payload)],
    {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  return JSON.parse(out.trim());
}

// ---------------------------------------------------------------------------
// Benchmark 1: Current baseline I/O & 15-project storm
// ---------------------------------------------------------------------------

async function benchCurrentBaseline(corpora) {
  const results = {};
  for (const scale of Object.keys(corpora)) {
    const c = corpora[scale];
    const singleCold = runWorkerSync("cold-scan", {
      sessionsRoot: c.sessionsRoot,
      agentDir: c.agentDir,
      archiveRoot: c.archiveRoot,
      workspaces: c.workspaces,
    });
    const storm = runWorkerSync("cold-15-projects", {
      sessionsRoot: c.sessionsRoot,
      agentDir: c.agentDir,
      archiveRoot: c.archiveRoot,
      workspaces: c.workspaces,
      sampleFile: c.manifest[0].file,
    });
    results[scale] = {
      singleWorkspaceCold: singleCold,
      fifteenProjectsColdTotalMs: storm.coldTotalMs,
      fifteenProjectsColdPerProject: storm.coldPerProject,
      fifteenProjectsWarmTotalMs: storm.warmTotalMs,
      fifteenProjectsWarmPerProject: storm.warmPerProject,
      singleSendLegacy9x: {
        totalMs: storm.singleSend9xTotalMs,
        perCall: storm.singleSend9xPerCall,
        logicalQueries: 9,
        ipcRoundTrips: 9,
        diskFileStats: 9 * Number(scale),
        diskFileReads: 1, // 1 dirty file re-parsed, 9 * N lstat + 9 * 16 readdir!
        semanticPushEvents: 0,
      },
      processRssMb: storm.rssMb,
      processHeapMb: storm.heapUsedMb,
    };
  }
  return results;
}

// ---------------------------------------------------------------------------
// Benchmark 2: DTO Byte Budget & 120ms RTT Wire Framing
// ---------------------------------------------------------------------------

function createRttPipePair(rttMs) {
  const half = Math.max(0, Math.floor(rttMs / 2));
  const aToB = new PassThrough();
  const bToA = new PassThrough();
  const aOut = new PassThrough();
  const bOut = new PassThrough();

  const wireDelay = (src, dst) => {
    src.on("data", (chunk) => {
      if (half === 0) {
        dst.write(chunk);
      } else {
        const copy = Buffer.from(chunk);
        setTimeout(() => {
          if (!dst.destroyed) dst.write(copy);
        }, half);
      }
    });
    src.on("end", () => setTimeout(() => { if (!dst.destroyed) dst.end(); }, half));
  };
  wireDelay(aOut, aToB);
  wireDelay(bOut, bToA);

  return {
    clientInput: bToA,
    clientOutput: aOut,
    serverInput: aToB,
    serverOutput: bOut,
  };
}

async function benchIpcAndRtt(corpora) {
  const { historyIdFor, threadIdFor } = await import(pathToFileURL(join(ROOT, "packages/host-client-api/dist/src/read-models.js")).href);
  const { RemotePeer } = await import(pathToFileURL(join(ROOT, "apps/desktop/dist/src/remote/wire.js")).href);

  // Exact DTO byte measurements
  const shortEn = toDirectoryIndexEntry({
    sessionId: "sess-en-00001",
    title: "Fix bug",
    startedAt: "2026-12-16T00:00:00.000Z",
    lastActiveAt: "2026-12-16T03:59:59.000Z",
    waitingForApproval: 0,
    lastTurnError: 0,
    localBranchCount: 0,
  }, new Set(), historyIdFor, threadIdFor);
  const longZh = toDirectoryIndexEntry({
    sessionId: "sess-zh-00001",
    title: makeTitle(1),
    startedAt: "2026-12-16T00:00:00.000Z",
    lastActiveAt: "2026-12-16T03:59:59.000Z",
    waitingForApproval: 1,
    lastTurnError: 0,
    forkedFromSessionId: "sess-zh-00000",
    forkPointId: "a-sess-zh-00000-0",
    localBranchCount: 3,
  }, new Set(["sess-zh-00001"]), historyIdFor, threadIdFor);

  const shortEnBytes = Buffer.byteLength(JSON.stringify(shortEn), "utf8");
  const longZhBytes = Buffer.byteLength(JSON.stringify(longZh), "utf8");

  // Measure giant 100-branch legacy entry bloat
  const giantLegacyEntry = {
    ...longZh,
    environmentId: "env-local",
    messageCount: 202,
    branchCount: GIANT_BRANCH_COUNT - 1,
    branches: Array.from({ length: GIANT_BRANCH_COUNT }, (_, b) => ({
      branchId: `ba-giant-${b}`,
      leafId: `ba-giant-${b}`,
      depth: 1,
      firstPrompt: `分支方案 #${b + 1}：尝试使用不同的虚拟列表 overscan 与快照缓存策略并记录性能对比数据`,
      lastActiveAt: "2026-12-16T03:59:50.000Z",
      isActive: b === 0,
    })),
  };
  const giantLegacyBytes = Buffer.byteLength(JSON.stringify(giantLegacyEntry), "utf8");

  // Build synthetic entries per scale for wire transfer over 120ms RTT
  const pipe = createRttPipePair(RTT_MS);
  const client = new RemotePeer(pipe.clientInput, pipe.clientOutput, 30_000);
  const server = new RemotePeer(pipe.serverInput, pipe.serverOutput, 30_000);

  const snapshots = new Map();
  const entryBanks = new Map();
  for (const [scale, corpus] of Object.entries(corpora)) {
    const pinnedSet = new Set(corpus.pinnedIds);
    entryBanks.set(
      scale,
      corpus.manifest.map((m) => toDirectoryIndexEntry({
        sessionId: m.id,
        title: m.title,
        startedAt: m.lastActiveAt,
        lastActiveAt: m.lastActiveAt,
        waitingForApproval: 0,
        lastTurnError: 0,
        localBranchCount: Math.max(0, m.localBranches - 1),
      }, pinnedSet, historyIdFor, threadIdFor)),
    );
  }

  server.handle(async (method, input) => {
    if (method === "hello") return { ok: true };
    if (method === "query" && input?.queryName === "history.directoryIndex") {
      const { scale, snapshotId, cursor } = input.input;
      let snap;
      if (snapshotId && snapshots.has(snapshotId)) {
        snap = snapshots.get(snapshotId);
      } else {
        const entries = entryBanks.get(String(scale));
        const sid = randomUUID();
        snap = { snapshotId: sid, entries };
        snapshots.set(sid, snap);
      }
      const startIndex = cursor ? Number(cursor) : 0;
      const sliced = sliceByByteBudget(snap.entries, startIndex, DIRECTORY_INDEX_MAX_ENCODED_BYTES, 800);
      if (sliced.nextIndex === null) snapshots.delete(snap.snapshotId);
      return {
        ok: true,
        queryName: "history.directoryIndex",
        result: {
          workspaceId: "ws-01",
          authorityId: "auth-bench",
          authorityEpoch: 1,
          ...(sliced.nextIndex !== null ? { snapshotId: snap.snapshotId } : {}),
          workspaceRevision: 1,
          detailsRevision: 1,
          entries: sliced.entries,
          extraEntries: [],
          totalSessions: snap.entries.length,
          ...(sliced.nextIndex !== null ? { nextCursor: String(sliced.nextIndex) } : {}),
        },
      };
    }
    if (method === "query" && input?.queryName === "history.list") {
      const { scale } = input.input;
      const entries = entryBanks.get(String(scale)).slice(0, 200);
      return { ok: true, queryName: "history.list", result: { entries, total: entryBanks.get(String(scale)).length } };
    }
    return { ok: true };
  });

  await client.request("hello", { protocolVersion: 3 });

  const rttScales = {};
  for (const scale of Object.keys(corpora)) {
    // 3 iterations per scale to report P50/P95/Max
    const chunkedDurations = [];
    let chunksPerRun = 0;
    let totalWireBytes = 0;

    for (let iter = 0; iter < 3; iter++) {
      const t0 = performance.now();
      let cursor;
      let snapshotId;
      let chunks = 0;
      let bytes = 0;
      let received = 0;
      for (;;) {
        const res = await client.request("query", {
          queryName: "history.directoryIndex",
          input: { scale, ...(snapshotId ? { snapshotId } : {}), ...(cursor ? { cursor } : {}) },
        });
        chunks++;
        bytes += Buffer.byteLength(JSON.stringify(res.result), "utf8");
        received += res.result.entries.length;
        if (!res.result.nextCursor) break;
        snapshotId = res.result.snapshotId;
        cursor = res.result.nextCursor;
      }
      assert.equal(received, Number(scale));
      chunkedDurations.push(performance.now() - t0);
      chunksPerRun = chunks;
      totalWireBytes = bytes;
    }

    // Compare 15 concurrent workspace legacy history.list requests (capped at 200/proj)
    const legacy15Times = [];
    for (let iter = 0; iter < 3; iter++) {
      const t0 = performance.now();
      await Promise.all(
        Array.from({ length: PROJECT_COUNT }, () =>
          client.request("query", { queryName: "history.list", input: { scale } }),
        ),
      );
      legacy15Times.push(performance.now() - t0);
    }

    rttScales[scale] = {
      chunkedDirectoryIndex: {
        chunks: chunksPerRun,
        totalEncodedBytes: totalWireBytes,
        totalEncodedKb: Number((totalWireBytes / 1024).toFixed(1)),
        latencyMs: summarize(chunkedDurations),
      },
      legacy15ProjectsHistoryListMs: summarize(legacy15Times),
    };
  }

  client.close();
  server.close();

  return {
    rttMs: RTT_MS,
    dtoBytes: {
      shortEnTitleEntryBytes: shortEnBytes,
      shortEnFitPer256KiB: Math.floor((DIRECTORY_INDEX_MAX_ENCODED_BYTES - 256) / (shortEnBytes + 1)),
      longZh120TitleEntryBytes: longZhBytes,
      longZh120FitPer256KiB: Math.floor((DIRECTORY_INDEX_MAX_ENCODED_BYTES - 256) / (longZhBytes + 1)),
      giant100BranchLegacyEntryBytes: giantLegacyBytes,
      giant100BranchIndexEntryBytes: longZhBytes,
      giant100BranchReductionFactor: Number((giantLegacyBytes / longZhBytes).toFixed(1)),
    },
    scales: rttScales,
  };
}

// ---------------------------------------------------------------------------
// Benchmark 3: Pure-Memory Index vs node:sqlite Rebuildable Cache
// ---------------------------------------------------------------------------

async function benchMemoryVsSqlite(corpora, workDir) {
  const { historyIdFor, threadIdFor } = await import(pathToFileURL(join(ROOT, "packages/host-client-api/dist/src/read-models.js")).href);
  const results = {};

  for (const [scale, corpus] of Object.entries(corpora)) {
    const dbPath = join(workDir, `catalog-bench-${scale}.sqlite`);

    // 1. Pure-Memory cold build (fresh child process)
    const memCold = runWorkerSync("cold-memory-index", { sessionsRoot: corpus.sessionsRoot });

    // 2. Build SQLite cache from scratch (first run: JSONL scan + batch SQLite WAL commit)
    const tFirst0 = performance.now();
    const files = await listJsonlFiles(corpus.sessionsRoot);
    const statted = await statAll(files, 32);
    const parsedAll = [];
    const memMap = new Map();
    const detailsMap = new Map();
    let idx = 0;
    await Promise.all(
      Array.from({ length: 24 }, async () => {
        while (idx < statted.length) {
          const item = statted[idx++];
          const parsed = await parseSessionFileFull(item.file, item.stat);
          if (parsed) {
            parsedAll.push(parsed);
            memMap.set(item.file, parsed.meta);
            if (parsed.detailsJson) detailsMap.set(item.file, parsed.branches);
          }
        }
      }),
    );
    const scanOnlyMs = performance.now() - tFirst0;

    const workerClient = new SqliteCacheClient();
    await workerClient.call("open", { dbPath, busyTimeoutMs: 500 });
    const tCommit0 = performance.now();
    await workerClient.call("applyBatch", { upserts: parsedAll, deletes: [] });
    const sqliteCommitMs = performance.now() - tCommit0;
    const firstColdWithSqliteMs = performance.now() - tFirst0;

    // Measure on-demand details lookup (including giant 100-branch session)
    const giantFile = corpus.manifest.find((m) => m.localBranches === GIANT_BRANCH_COUNT)?.file ?? corpus.manifest[0].file;
    const detailLookupSamples = [];
    for (let k = 0; k < 30; k++) {
      const d0 = performance.now();
      const rows = await workerClient.call("getDetails", { files: [giantFile] });
      assert.equal(rows.length, 1);
      JSON.parse(rows[0].branches_json);
      detailLookupSamples.push(performance.now() - d0);
    }

    // Measure hot memory read (queryDirectoryIndex slicing all entries in ws-01 & all)
    const pinnedSet = new Set(corpus.pinnedIds);
    const hotReadAllSamples = [];
    const hotReadWs01Samples = [];
    const ws01Cwd = corpus.workspaces[0].cwd;
    for (let k = 0; k < 30; k++) {
      const r0 = performance.now();
      const allEntries = [];
      for (const meta of memMap.values()) {
        allEntries.push(toDirectoryIndexEntry(meta, pinnedSet, historyIdFor, threadIdFor));
      }
      hotReadAllSamples.push(performance.now() - r0);

      const r1 = performance.now();
      const wsEntries = [];
      for (const meta of memMap.values()) {
        if (meta.cwd === ws01Cwd) wsEntries.push(toDirectoryIndexEntry(meta, pinnedSet, historyIdFor, threadIdFor));
      }
      hotReadWs01Samples.push(performance.now() - r1);
    }

    // Measure single-file incremental update: Pure Memory vs Worker SQLite
    const sampleFile = corpus.manifest[corpus.manifest.length - 1].file;
    const memIncSamples = [];
    const sqliteIncSamples = [];
    for (let k = 0; k < 30; k++) {
      await appendFile(
        sampleFile,
        JSON.stringify({
          type: "message",
          id: `inc-${scale}-${k}`,
          parentId: null,
          timestamp: new Date().toISOString(),
          message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: `增量更新测试 #${k}` }] },
        }) + "\n",
        "utf8",
      );
      const st = await lstat(sampleFile, { bigint: true });
      const m0 = performance.now();
      const parsed = await parseSessionFileFull(sampleFile, st);
      memMap.set(sampleFile, parsed.meta);
      memIncSamples.push(performance.now() - m0);

      const s0 = performance.now();
      await workerClient.call("applyBatch", { upserts: [parsed], deletes: [] });
      sqliteIncSamples.push(performance.now() - s0);
    }

    await workerClient.close();
    const dbSizeMb = mb((await lstat(dbPath)).size);

    // 3. Restart cold start with warm SQLite cache (0% changed — fresh child process!)
    const sqliteWarmRestart0 = runWorkerSync("cold-sqlite-restart", {
      sessionsRoot: corpus.sessionsRoot,
      dbPath,
      useWorker: true,
    });
    const sqliteWarmRestartDirect0 = runWorkerSync("cold-sqlite-restart", {
      sessionsRoot: corpus.sessionsRoot,
      dbPath,
      useWorker: false,
    });

    // 4. Restart cold start with 1% files modified since last run
    const dirtyCount = Math.max(5, Math.floor(Number(scale) * 0.01));
    for (let k = 0; k < dirtyCount; k++) {
      const f = corpus.manifest[k].file;
      await appendFile(
        f,
        JSON.stringify({
          type: "message",
          id: `offline-delta-${k}`,
          parentId: null,
          timestamp: new Date().toISOString(),
          message: { role: "user", content: "离线期间外部修改" },
        }) + "\n",
        "utf8",
      );
    }
    const sqliteWarmRestart1Pct = runWorkerSync("cold-sqlite-restart", {
      sessionsRoot: corpus.sessionsRoot,
      dbPath,
      useWorker: true,
    });

    results[scale] = {
      pureMemory: {
        coldBuildMs: memCold.buildMs,
        restartColdMs: memCold.buildMs,
        rssMb: memCold.rssMb,
        heapUsedMb: memCold.heapUsedMb,
        hotReadWs01Ms: summarize(hotReadWs01Samples),
        hotReadAllMs: summarize(hotReadAllSamples),
        singleFileIncrementalMs: summarize(memIncSamples),
      },
      sqliteCache: {
        firstColdTotalMs: Number(firstColdWithSqliteMs.toFixed(2)),
        firstColdScanMs: Number(scanOnlyMs.toFixed(2)),
        firstColdCommitMs: Number(sqliteCommitMs.toFixed(2)),
        restartWarm0PctWorker: sqliteWarmRestart0,
        restartWarm0PctDirect: sqliteWarmRestartDirect0,
        restartWarm1PctWorker: sqliteWarmRestart1Pct,
        speedupVsPureMemoryRestart0Pct: Number((memCold.buildMs / Math.max(0.1, sqliteWarmRestart0.totalMs)).toFixed(2)),
        speedupVsPureMemoryRestart1Pct: Number((memCold.buildMs / Math.max(0.1, sqliteWarmRestart1Pct.totalMs)).toFixed(2)),
        singleFileSqliteUpsertMs: summarize(sqliteIncSamples),
        onDemandGiant100BranchDetailsMs: summarize(detailLookupSamples),
        dbSizeMb,
      },
    };
  }
  return results;
}

// ---------------------------------------------------------------------------
// Benchmark 4: 3 Mandatory Specialized Stress Tests
// ---------------------------------------------------------------------------

async function runStressTests(corpus5k, corpus2k, workDir) {
  const { historyIdFor, threadIdFor } = await import(pathToFileURL(join(ROOT, "packages/host-client-api/dist/src/read-models.js")).href);
  const { RemotePeer } = await import(pathToFileURL(join(ROOT, "apps/desktop/dist/src/remote/wire.js")).href);

  // =========================================================================
  // Stress Test 1: External CLI continuous JSONL append + concurrent 5,000-row reads
  // =========================================================================
  console.log("    [stress 1] starting CLI concurrent append + 5k read...");
  const stress1Dir = join(workDir, "stress1");
  await mkdir(stress1Dir, { recursive: true });
  const stress1Db = join(stress1Dir, "stress1.sqlite");
  const stress1Client = new SqliteCacheClient();
  await stress1Client.call("open", { dbPath: stress1Db, busyTimeoutMs: 1000 });

  // Seed initial 5k snapshot
  const initialFiles = await listJsonlFiles(corpus5k.sessionsRoot);
  const initialStatted = await statAll(initialFiles, 32);
  const indexMap = new Map();
  const initialUpserts = [];
  let sIdx = 0;
  await Promise.all(
    Array.from({ length: 24 }, async () => {
      while (sIdx < initialStatted.length) {
        const item = initialStatted[sIdx++];
        const parsed = await parseSessionFileFull(item.file, item.stat);
        if (parsed) {
          indexMap.set(item.file, parsed.meta);
          initialUpserts.push(parsed);
        }
      }
    }),
  );
  await stress1Client.call("applyBatch", { upserts: initialUpserts, deletes: [] });

  const pinned5k = new Set(corpus5k.pinnedIds);
  const activeFiles = corpus5k.manifest.slice(0, 20).map((m) => m.file);
  const newDir = corpus5k.workspaces[0].subDir;
  let workspaceRevision = 1;
  let currentEntriesSnapshot = [...indexMap.values()].map((m) => toDirectoryIndexEntry(m, pinned5k, historyIdFor, threadIdFor));
  const boundedSnapshots = new Map(); // max 16, TTL 30s

  // Launch external CLI writer subprocess
  const cliProc = spawn(
    process.execPath,
    [
      "--disable-warning=ExperimentalWarning",
      SCRIPT_PATH,
      "--internal-worker",
      "cli-writer",
      "--payload",
      JSON.stringify({ activeFiles, newDir, cwd: corpus5k.workspaces[0].cwd, durationMs: 2500 }),
    ],
    { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] },
  );
  let cliOut = "";
  cliProc.stdout.on("data", (d) => { cliOut += d.toString("utf8"); });
  let cliDone = false;
  const cliExitPromise = new Promise((resolve, reject) => {
    cliProc.once("exit", (code) => {
      cliDone = true;
      if (code === 0) resolve(JSON.parse(cliOut.trim()));
      else reject(new Error(`cli-writer exited ${code}`));
    });
  });

  // Concurrent Host dirty-queue indexer (50ms debounce loop)
  let indexerBatches = 0;
  let indexerUpserted = 0;
  let sqliteBusyErrors = 0;
  let unhandledErrors = 0;
  const indexerLoop = (async () => {
    while (!cliDone) {
      await delay(50);
      try {
        // Check activeFiles + newDir for mutations (simulating fs.watch dirty queue)
        const dirChildren = (await readdir(newDir)).filter((f) => f.endsWith(".jsonl")).map((f) => join(newDir, f));
        const candidates = [...new Set([...activeFiles, ...dirChildren])];
        const upserts = [];
        for (const f of candidates) {
          let st;
          try { st = await lstat(f, { bigint: true }); } catch { continue; }
          const prev = indexMap.get(f);
          if (!prev || prev.size !== Number(st.size) || prev.mtimeMs !== Math.trunc(Number(st.mtimeMs))) {
            const parsed = await parseSessionFileFull(f, st);
            if (parsed) {
              indexMap.set(f, parsed.meta);
              upserts.push(parsed);
            }
          }
        }
        if (upserts.length > 0) {
          await stress1Client.call("applyBatch", { upserts, deletes: [] });
          workspaceRevision++;
          currentEntriesSnapshot = [...indexMap.values()].map((m) => toDirectoryIndexEntry(m, pinned5k, historyIdFor, threadIdFor));
          indexerBatches++;
          indexerUpserted += upserts.length;
        }
      } catch (err) {
        if (/BUSY|LOCKED/i.test(err?.message ?? "")) sqliteBusyErrors++;
        else unhandledErrors++;
      }
    }
  })();

  // Concurrent 5,000-row multi-chunk readers using bounded immutable snapshotId
  const fullSnapshotReadMs = [];
  const chunkReadMs = [];
  const detailsReadMs = [];
  let cursorStaleCount = 0;
  let completedFullReads = 0;
  const giant5kFile = corpus5k.manifest.find((m) => m.localBranches === GIANT_BRANCH_COUNT)?.file ?? activeFiles[0];

  const readerLoop = (async () => {
    while (!cliDone) {
      const tFull0 = performance.now();
      const sid = randomUUID();
      const snap = { entries: currentEntriesSnapshot, rev: workspaceRevision, createdAt: Date.now() };
      boundedSnapshots.set(sid, snap);
      if (boundedSnapshots.size > 16) {
        const oldestKey = boundedSnapshots.keys().next().value;
        boundedSnapshots.delete(oldestKey);
      }
      let cursor = 0;
      let totalRead = 0;
      for (;;) {
        const tChunk0 = performance.now();
        const held = boundedSnapshots.get(sid);
        if (!held) {
          cursorStaleCount++;
          break;
        }
        const sliced = sliceByByteBudget(held.entries, cursor, DIRECTORY_INDEX_MAX_ENCODED_BYTES, 800);
        // Yield briefly between chunks to simulate network RTT & allow indexer writes to interleave!
        await delay(5);
        totalRead += sliced.entries.length;
        chunkReadMs.push(performance.now() - tChunk0);
        if (sliced.nextIndex === null) {
          boundedSnapshots.delete(sid);
          completedFullReads++;
          fullSnapshotReadMs.push(performance.now() - tFull0);
          break;
        }
        cursor = sliced.nextIndex;
      }
      // Also execute an on-demand SQLite details read concurrently
      const td0 = performance.now();
      try {
        await stress1Client.call("getDetails", { files: [giant5kFile] });
      } catch (err) {
        if (/BUSY|LOCKED/i.test(err?.message ?? "")) sqliteBusyErrors++;
        else unhandledErrors++;
      }
      detailsReadMs.push(performance.now() - td0);
    }
  })();

  const cliStats = await cliExitPromise;
  await Promise.all([indexerLoop, readerLoop]);

  // Final post-quiesce reconciliation check
  const finalFiles = await listJsonlFiles(corpus5k.sessionsRoot);
  const finalStatted = await statAll(finalFiles, 32);
  const finalUpserts = [];
  for (const { file, stat } of finalStatted) {
    const prev = indexMap.get(file);
    if (!prev || prev.size !== Number(stat.size) || prev.mtimeMs !== Math.trunc(Number(stat.mtimeMs))) {
      const parsed = await parseSessionFileFull(file, stat);
      if (parsed) {
        indexMap.set(file, parsed.meta);
        finalUpserts.push(parsed);
      }
    }
  }
  if (finalUpserts.length > 0) await stress1Client.call("applyBatch", { upserts: finalUpserts, deletes: [] });
  const dbRowsAfter = await stress1Client.call("loadAllMeta");
  await stress1Client.close();

  const stress1 = {
    cliAppends: cliStats.appends,
    cliNewFiles: cliStats.created,
    indexerBatches,
    indexerUpserted,
    finalWorkspaceRevision: workspaceRevision,
    completedFull5kReads: completedFullReads,
    cursorStaleStarvationCount: cursorStaleCount,
    sqliteBusyErrors,
    unhandledErrors,
    chunkReadMs: summarize(chunkReadMs),
    full5kSnapshotReadMs: summarize(fullSnapshotReadMs),
    concurrentDetailsReadMs: summarize(detailsReadMs),
    postQuiesceParityOk: dbRowsAfter.length === finalStatted.length && indexMap.size === finalStatted.length,
    finalSessionCount: dbRowsAfter.length,
  };

  console.log("    [stress 1] done.");
  // =========================================================================
  // Stress Test 2: Host Hard-Kill (SIGKILL) Recovery + Lock Conflict + Corruption
  // =========================================================================
  console.log("    [stress 2a] starting SIGKILL recovery...");
  const stress2Dir = join(workDir, "stress2");
  await mkdir(stress2Dir, { recursive: true });
  const stress2Db = join(stress2Dir, "stress2.sqlite");

  // Seed 2k corpus into stress2Db
  const s2Files = await listJsonlFiles(corpus2k.sessionsRoot);
  const s2Statted = await statAll(s2Files, 32);
  const s2Upserts = [];
  for (const { file, stat } of s2Statted) {
    const parsed = await parseSessionFileFull(file, stat);
    if (parsed) s2Upserts.push(parsed);
  }
  const s2Seed = await openDirectSqlite(stress2Db, 500);
  s2Seed.applyBatch({ upserts: s2Upserts, deletes: [] });
  s2Seed.close();

  // 2a) Spawn victim writing rapid WAL transactions + disk JSONL mutations, then SIGKILL mid-flight!
  const targetFiles = corpus2k.manifest.slice(0, 30).map((m) => m.file);
  const deleteFiles = corpus2k.manifest.slice(30, 33).map((m) => m.file);
  const victim = spawn(
    process.execPath,
    [
      "--disable-warning=ExperimentalWarning",
      SCRIPT_PATH,
      "--internal-worker",
      "kill-victim",
      "--payload",
      JSON.stringify({
        dbPath: stress2Db,
        targetFiles,
        deleteFiles,
        newDir: corpus2k.workspaces[1].subDir,
        cwd: corpus2k.workspaces[1].cwd,
      }),
    ],
    { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] },
  );
  const victimExited = waitExit(victim);

  await new Promise((resolve, reject) => {
    let buf = "";
    victim.stdout.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      if (buf.includes("READY")) resolve();
    });
    victim.once("exit", (code) => reject(new Error(`victim exited early with ${code}`)));
  });
  // Give it a short window to be actively mid-burst, then hard kill!
  await delay(40);
  victim.kill("SIGKILL");
  await victimExited;
  await delay(100);

  // Reopen in fresh process & reconcile against disk JSONL
  const recovery = runWorkerSync("cold-sqlite-restart", {
    sessionsRoot: corpus2k.sessionsRoot,
    dbPath: stress2Db,
    useWorker: true,
  });

  // Ground-truth full scan verification after SIGKILL recovery
  const gtFiles = await listJsonlFiles(corpus2k.sessionsRoot);
  const gtStatted = await statAll(gtFiles, 32);
  const gtMap = new Map();
  for (const { file, stat } of gtStatted) {
    const parsed = await parseSessionFileFull(file, stat);
    if (parsed) gtMap.set(file, parsed.meta);
  }
  const verifyDb = await openDirectSqlite(stress2Db, 500);
  const recoveredRows = verifyDb.loadAllMeta().map(metaRowFromDb);
  verifyDb.close();
  let mismatches = 0;
  if (recoveredRows.length !== gtMap.size) mismatches += Math.abs(recoveredRows.length - gtMap.size);
  for (const r of recoveredRows) {
    const gt = gtMap.get(r.file);
    if (!gt || gt.sessionId !== r.sessionId || gt.title !== r.title || gt.lastActiveAt !== r.lastActiveAt || gt.size !== r.size) {
      mismatches++;
    }
  }

  // 2b) Lock conflict (SQLITE_BUSY) must NEVER delete DB file — degrade to memory safely
  console.log("    [stress 2b] starting SQLITE_BUSY lock conflict check...");
  const preLockHash = sha256File(stress2Db);
  const locker = spawn(
    process.execPath,
    [
      "--disable-warning=ExperimentalWarning",
      SCRIPT_PATH,
      "--internal-worker",
      "lock-holder",
      "--payload",
      JSON.stringify({ dbPath: stress2Db, holdMs: 8000 }),
    ],
    { cwd: ROOT, stdio: ["pipe", "pipe", "pipe"] },
  );
  const lockerExited = waitExit(locker);
  await new Promise((resolve, reject) => {
    let buf = "";
    locker.stdout.on("data", (d) => {
      buf += d.toString("utf8");
      if (buf.includes("LOCKED")) resolve();
    });
    locker.once("exit", (code) => reject(new Error(`lock-holder exited early ${code}`)));
  });

  let lockErrorCode = "";
  let degradedToMemory = false;
  const contendedClient = new SqliteCacheClient();
  try {
    await contendedClient.call("open", { dbPath: stress2Db, busyTimeoutMs: 50 });
    await contendedClient.call("applyBatch", { upserts: [s2Upserts[0]], deletes: [] });
  } catch (err) {
    lockErrorCode = err?.errstr || err?.code || err?.message || "locked";
    if (/BUSY|LOCKED|database is locked/i.test(err?.message ?? "")) {
      degradedToMemory = true;
    }
  } finally {
    await contendedClient.close();
  }
  locker.stdin.end("RELEASE\n");
  await lockerExited;
  const dbStillExistsAfterLock = existsSync(stress2Db);
  const dbUntouchedAfterLock = dbStillExistsAfterLock && sha256File(stress2Db) === preLockHash;

  // 2c) Confirmed corruption (overwrite header bytes) -> under exclusive AuthorityLock, rebuild cleanly
  console.log("    [stress 2c] starting corrupt header rebuild check...");
  const fh = await open(stress2Db, "r+");
  await fh.write(Buffer.alloc(128, 0xde), 0, 128, 0);
  await fh.close();

  let detectedCorruption = false;
  let corruptRebuildMs = 0;
  let rebuiltCount = 0;
  const corruptClient = new SqliteCacheClient();
  try {
    await corruptClient.call("open", { dbPath: stress2Db, busyTimeoutMs: 100 });
  } catch (err) {
    if (/not a database|malformed|CORRUPT/i.test(err?.message ?? "")) {
      detectedCorruption = true;
    }
  } finally {
    await corruptClient.close();
  }
  if (detectedCorruption) {
    const tRebuild0 = performance.now();
    // Simulate holding exclusive AuthorityLock before unlinking corrupt DB + WAL/SHM
    const lockFile = join(stress2Dir, "authority.lock");
    const lockHandle = await open(lockFile, "wx");
    try {
      for (const p of [stress2Db, `${stress2Db}-wal`, `${stress2Db}-shm`]) {
        await unlink(p).catch(() => {});
      }
      const rebuilt = runWorkerSync("cold-sqlite-restart", {
        sessionsRoot: corpus2k.sessionsRoot,
        dbPath: stress2Db,
        useWorker: true,
      });
      corruptRebuildMs = Number((performance.now() - tRebuild0).toFixed(2));
      rebuiltCount = rebuilt.totalEntries;
    } finally {
      await lockHandle.close();
      await unlink(lockFile).catch(() => {});
    }
  }

  const stress2 = {
    sigkillWalRecovery: {
      recoveryTotalMs: recovery.totalMs,
      loadMetaMs: recovery.loadMetaMs,
      reconcileMs: recovery.reconcileMs,
      reconciledDirtyFiles: recovery.filesOpened,
      reconciledDeletedFiles: recovery.filesDeleted,
      groundTruthSessions: gtMap.size,
      recoveredSessions: recoveredRows.length,
      mismatches,
      parity100Pct: mismatches === 0 && recoveredRows.length === gtMap.size,
    },
    lockConflictSafety: {
      lockErrorDetected: degradedToMemory,
      errorSample: lockErrorCode,
      dbPreservedWithoutDeletion: dbStillExistsAfterLock,
      dbChecksumUnchanged: dbUntouchedAfterLock,
    },
    corruptHeaderRebuild: {
      detectedCorruption,
      rebuildUnderAuthorityLockMs: corruptRebuildMs,
      rebuiltSessions: rebuiltCount,
      matchesGroundTruth: rebuiltCount === gtMap.size,
    },
  };

async function createTransportPair(rttMs) {
  if (rttMs === 0) {
    // Use real loopback TCP socket so WireFlow interacts with genuine OS I/O poll phase
    // instead of synchronous PassThrough + setImmediate timer starvation.
    let serverSocket;
    const srv = createNetServer((sock) => {
      sock.setNoDelay(true);
      serverSocket = sock;
    });
    await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const { port } = srv.address();
    const clientSocket = connectNet({ host: "127.0.0.1", port });
    clientSocket.setNoDelay(true);
    await new Promise((resolve) => clientSocket.once("connect", resolve));
    while (!serverSocket) await delay(1);
    return {
      clientInput: clientSocket,
      clientOutput: clientSocket,
      serverInput: serverSocket,
      serverOutput: serverSocket,
      cleanup: () => {
        clientSocket.destroy();
        serverSocket.destroy();
        srv.close();
      },
    };
  }
  const pipe = createRttPipePair(rttMs);
  return {
    ...pipe,
    cleanup: () => {},
  };
}

  // =========================================================================
  // Stress Test 3: Control Lane Latency (Approval / Cancel / Stop) under Continuous Directory Updates
  // =========================================================================
  const runControlStress = async ({ rttMs, sqliteMode }) => {
    const transport = await createTransportPair(rttMs);
    const client = new RemotePeer(transport.clientInput, transport.clientOutput, 30_000);
    const server = new RemotePeer(transport.serverInput, transport.serverOutput, 30_000);

    const dbPath = join(workDir, `stress3-${rttMs}-${sqliteMode}.sqlite`);
    const sqlite = sqliteMode === "worker" ? new SqliteCacheClient() : await openDirectSqlite(dbPath, 500);
    if (sqliteMode === "worker") await sqlite.call("open", { dbPath, busyTimeoutMs: 500 });

    // Prebuild a 256 KiB chunk payload for normal-lane saturation
    const entries5k = corpus5k.manifest.slice(0, 400).map((m) =>
      toDirectoryIndexEntry({
        sessionId: m.id,
        title: m.title,
        startedAt: m.lastActiveAt,
        lastActiveAt: m.lastActiveAt,
        waitingForApproval: 0,
        lastTurnError: 0,
        localBranchCount: 0,
      }, pinned5k, historyIdFor, threadIdFor),
    );
    const batchUpserts = s2Upserts.slice(0, 40);

    server.handle(async (method, input) => {
      if (method === "hello") return { ok: true };
      if (method === "command") {
        // Control-lane operations: core.abort, interaction.respond, conversation.outbox.control
        return { ok: true, commandName: input.commandName, handledAt: Date.now() };
      }
      if (method === "query" && input?.queryName === "history.directoryIndex") {
        return {
          ok: true,
          queryName: "history.directoryIndex",
          result: { workspaceId: "ws-01", entries: entries5k, totalSessions: 5000, workspaceRevision: 2 },
        };
      }
      return { ok: true };
    });

    await client.request("hello", { protocolVersion: 3 });

    // Measure idle control baseline
    const controlCommands = ["core.abort", "interaction.respond", "conversation.outbox.control"];
    const idleSamples = [];
    for (let i = 0; i < 15; i++) {
      const t0 = performance.now();
      await client.request("command", { commandName: controlCommands[i % controlCommands.length], input: { id: i } });
      idleSamples.push(performance.now() - t0);
    }

    // Start continuous background load:
    //  1) 3 concurrent normal-lane 256 KiB directoryIndex queries + history.changed pushes
    //  2) Continuous SQLite WAL batch commits (40 rows/batch every 15ms)
    let running = true;
    let normalCompleted = 0;
    let sqliteCommits = 0;
    const eld = monitorEventLoopDelay({ resolution: 1 });
    eld.enable();

    const normalFlood = Promise.all(
      Array.from({ length: 3 }, async () => {
        while (running) {
          try {
            await client.request("query", { queryName: "history.directoryIndex", input: { workspaceId: "ws-01" } });
            normalCompleted++;
            server.publish({
              kind: "history.changed",
              change: { globalRevision: normalCompleted, workspaceId: "ws-01", workspaceRevision: normalCompleted, reason: "updated" },
            });
            await delay(2);
          } catch {
            break;
          }
        }
      }),
    );

    const sqliteFlood = (async () => {
      while (running) {
        try {
          if (sqliteMode === "worker") {
            await sqlite.call("applyBatch", { upserts: batchUpserts, deletes: [] });
          } else {
            sqlite.applyBatch({ upserts: batchUpserts, deletes: [] });
          }
          sqliteCommits++;
        } catch {
          break;
        }
        await delay(15);
      }
    })();

    // Wait briefly so normal + SQLite traffic is saturated
    await delay(80);

    const loadedSamples = [];
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now();
      await client.request("command", {
        commandName: controlCommands[i % controlCommands.length],
        input: { id: `load-${i}` },
      });
      loadedSamples.push(performance.now() - t0);
      await delay(15);
    }

    running = false;
    eld.disable();
    await Promise.allSettled([normalFlood, sqliteFlood]);
    client.close();
    server.close();
    transport.cleanup();
    await sqlite.close();

    return {
      rttMs,
      sqliteMode,
      normalChunksTransferred: normalCompleted,
      sqliteBatchesCommitted: sqliteCommits,
      idleControlMs: summarize(idleSamples),
      loadedControlMs: summarize(loadedSamples),
      hostEventLoopDelayMs: {
        p50: Number((eld.percentile(50) / 1e6).toFixed(2)),
        p95: Number((eld.percentile(95) / 1e6).toFixed(2)),
        max: Number((eld.max / 1e6).toFixed(2)),
      },
    };
  };

  console.log("    [stress 3] starting control lane latency checks...");
  const stress3 = {
    localIpcWorkerSqlite: await runControlStress({ rttMs: 0, sqliteMode: "worker" }),
    localIpcInThreadSqlite: await runControlStress({ rttMs: 0, sqliteMode: "in-thread" }),
    ssh120msWorkerSqlite: await runControlStress({ rttMs: RTT_MS, sqliteMode: "worker" }),
    ssh120msInThreadSqlite: await runControlStress({ rttMs: RTT_MS, sqliteMode: "in-thread" }),
  };
  console.log("    [stress 3] done.");

  return { stress1, stress2, stress3 };
}

// ---------------------------------------------------------------------------
// Benchmark 5: Real Chromium Render, Style/Layout & LoAF (>50ms) Baseline
// ---------------------------------------------------------------------------

function findBrowserExecutable() {
  if (process.env.PERF_BROWSER_EXECUTABLE && existsSync(process.env.PERF_BROWSER_EXECUTABLE)) {
    return process.env.PERF_BROWSER_EXECUTABLE;
  }
  const candidates = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

class SimpleCdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", () => resolve());
      this.ws.addEventListener("error", (err) => reject(err));
    });
    this.ws.addEventListener("message", (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else p.resolve(msg.result);
      }
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() {
    try { this.ws.close(); } catch {}
  }
}

function buildRenderHarnessHtml(production = false) {
  return `<!doctype html>
<html lang="zh" data-theme="dark" data-light="off">
<head>
<meta charset="utf-8" />
<link rel="stylesheet" href="/styles/tokens.css" />
${production ? '<link rel="stylesheet" href="/styles/base.css" /><link rel="stylesheet" href="/styles/components.css" />' : ""}
<link rel="stylesheet" href="/styles/sidebar.css" />
${production ? '<link rel="stylesheet" href="/directory-bench.css" />' : ""}
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: var(--bg); color: var(--text); font-family: var(--font-ui); }
  .sidebar { width: 280px; height: 760px; }
  .sb-scroll { flex: 1; min-height: 0; overflow-y: auto; position: relative; }
  /* A/B mode overrides */
  body[data-ab="no-has"] .fork-kids > .fork-family::before,
  body[data-ab="no-has"] .fork-family > .thread-row::after { transition: none; }
  /* Flat virtualized mode zero-reflow & delegated wire highlight */
  .v-viewport { position: relative; width: 100%; }
  .v-row { position: absolute; top: 0; left: 0; right: 0; height: 28px; contain: layout style; }
  .v-row .thread-row { height: 28px; position: relative; }
  .v-row .t-meta { max-width: none !important; margin-left: 0 !important; transition: opacity var(--dur-fast) var(--ease-out) !important; }
  .v-row .thread-row:hover .t-meta { opacity: 0 !important; max-width: none !important; margin-left: 0 !important; }
  .v-row .wire { position: absolute; top: 0; bottom: 0; width: 1px; background: var(--fork-line); pointer-events: none; }
  .v-row[data-wire-hot="1"] .wire { background: var(--fork-line-hot); }
  body[data-ab="no-reflow"] .thread-row[data-trailing-hover="reveal"]:hover .t-meta {
    max-width: 80px !important;
    margin-left: 0 !important;
    opacity: 0 !important;
  }
</style>
</head>
<body>
<aside class="sidebar">
  <div id="projectList" class="sb-scroll sb-directory"></div>
</aside>
<script>
const ZH_TITLE = ${JSON.stringify(ZH_TITLE_BASE)};
function makeRowTitle(i) {
  return "[会话" + String(i).padStart(4, "0") + "] " + ZH_TITLE.slice(0, 88);
}

// Observe Long Animation Frames (LoAF > 50ms)
let loafEntries = [];
let loafSupported = false;
try {
  if (PerformanceObserver.supportedEntryTypes && PerformanceObserver.supportedEntryTypes.includes("long-animation-frame")) {
    loafSupported = true;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        loafEntries.push({ duration: e.duration, blockingDuration: e.blockingDuration });
      }
    }).observe({ type: "long-animation-frame", buffered: false });
  }
} catch {}

function resetLoaf() { loafEntries = []; }
function readLoaf() {
  const over50 = loafEntries.filter((e) => e.duration > 50);
  const maxDur = loafEntries.reduce((m, e) => Math.max(m, e.duration), 0);
  const maxBlocking = loafEntries.reduce((m, e) => Math.max(m, e.blockingDuration || 0), 0);
  return { supported: loafSupported, countOver50Ms: over50.length, totalEntries: loafEntries.length, maxDurationMs: Number(maxDur.toFixed(2)), maxBlockingMs: Number(maxBlocking.toFixed(2)) };
}

function makeThreadRowHtml(id, title, isActive) {
  return '<div class="thread-row" data-row-id="' + id + '" data-trailing-hover="reveal">'
    + '<button type="button" class="thread' + (isActive ? ' active' : '') + '">'
    + '<span class="t-gutter"><span class="t-node"></span></span>'
    + '<span class="t-title"><span class="t-scroll">' + title + '</span></span>'
    + '<span class="t-meta">3m</span>'
    + '</button>'
    + '<span class="t-actions"><button type="button" class="icon-btn">⋯</button><button type="button" class="icon-btn">⌧</button></span>'
    + '</div>';
}

// Build nested .fork-family DOM matching current AppSidebar + ForkTreeRow
function mountLegacyDom(totalRows, abMode) {
  document.body.dataset.ab = abMode || "baseline";
  // If abMode === "no-has", disable :has(~ ...) rules in sidebar.css dynamically for clean A/B isolation
  for (const sheet of document.styleSheets) {
    try {
      if (!sheet.href || !sheet.href.includes("sidebar.css")) continue;
      for (const rule of sheet.cssRules) {
        if (rule.selectorText && rule.selectorText.includes(":has(") && rule.selectorText.includes(".fork-")) {
          if (!rule.__origMedia) rule.__origMedia = rule.selectorText;
          if (abMode === "no-has") {
            if (!rule.selectorText.startsWith(".never-match-ab ")) rule.selectorText = ".never-match-ab " + rule.__origMedia;
          } else {
            rule.selectorText = rule.__origMedia;
          }
        }
      }
    } catch {}
  }

  const host = document.getElementById("projectList");
  host.scrollTop = 0;
  const t0 = performance.now();
  const perProject = Math.max(1, Math.floor(totalRows / 15));
  let html = "";
  let idx = 0;
  for (let p = 0; p < 15 && idx < totalRows; p++) {
    html += '<div class="project"><div class="project-head-row"><div class="project-head"><span class="p-name">project-' + String(p + 1).padStart(2, "0") + '</span></div></div><div class="project-body" data-open="true"><div class="project-body-inner">';
    const projTarget = p === 14 ? totalRows : Math.min(totalRows, idx + perProject);
    while (idx < projTarget) {
      // Every 12th item create a nested fork family (depth up to 8 for project 0, depth 3 elsewhere)
      if (idx % 12 === 0 && projTarget - idx >= 4) {
        const depth = p === 0 ? Math.min(8, projTarget - idx) : Math.min(4, projTarget - idx);
        let openTags = 0;
        for (let d = 0; d < depth; d++) {
          const id = "r-" + idx;
          html += '<div class="fork-family">' + makeThreadRowHtml(id, makeRowTitle(idx), idx === 2);
          idx++;
          if (d < depth - 1) {
            html += '<div class="fork-kids">';
            openTags++;
          }
        }
        for (let d = depth - 1; d >= 0; d--) {
          html += '</div>'; // close .fork-family
          if (d > 0) html += '</div>'; // close .fork-kids
        }
      } else {
        const id = "r-" + idx;
        html += makeThreadRowHtml(id, makeRowTitle(idx), idx === 0);
        idx++;
      }
    }
    html += '</div></div></div>';
  }
  host.innerHTML = html;
  // Force synchronous layout to include full initial style+layout cost
  void host.offsetHeight;
  const mountMs = performance.now() - t0;
  return { mountMs: Number(mountMs.toFixed(2)), rowCount: idx, scrollHeight: host.scrollHeight };
}

// Virtualized flat window (~40 mounted rows, fixed 28px height, delegated data-wire-hot)
let virtState = null;
function mountVirtualizedDom(totalRows) {
  document.body.dataset.ab = "virtualized";
  const host = document.getElementById("projectList");
  host.scrollTop = 0;
  const ROW_H = 28;
  const OVERSCAN = 6;
  const t0 = performance.now();
  const rows = Array.from({ length: totalRows }, (_, i) => ({
    id: "v-" + i,
    title: makeRowTitle(i),
    depth: i % 12 < 4 ? i % 4 : 0,
    wireKey: "fam-" + Math.floor(i / 12),
  }));
  host.innerHTML = '<div class="v-viewport" style="height:' + (totalRows * ROW_H) + 'px"></div>';
  const viewport = host.firstElementChild;
  const mounted = new Map();
  const makeRowEl = (i) => {
    const r = rows[i];
    const el = document.createElement("div");
    el.className = "v-row";
    el.dataset.wireKey = r.wireKey;
    el.style.transform = "translateY(" + (i * ROW_H) + "px)";
    let wires = "";
    for (let d = 0; d < r.depth; d++) {
      wires += '<span class="wire" style="left:' + (14 + d * 15) + 'px"></span>';
    }
    el.innerHTML = wires
      + '<div class="thread-row" style="padding-left:' + (r.depth * 15) + 'px" data-trailing-hover="reveal">'
      + '<button type="button" class="thread"><span class="t-gutter"></span><span class="t-title"><span class="t-scroll">' + r.title + '</span></span><span class="t-meta">3m</span></button>'
      + '<span class="t-actions"><button type="button" class="icon-btn">⋯</button><button type="button" class="icon-btn">⌧</button></span>'
      + '</div>';
    return el;
  };
  const renderWindow = () => {
    const top = host.scrollTop;
    const start = Math.max(0, Math.floor(top / ROW_H) - OVERSCAN);
    const visible = Math.ceil(host.clientHeight / ROW_H) + OVERSCAN * 2;
    const end = Math.min(totalRows, start + visible);
    for (const [idx, el] of mounted) {
      if (idx < start || idx >= end) {
        el.remove();
        mounted.delete(idx);
      }
    }
    const frag = document.createDocumentFragment();
    for (let i = start; i < end; i++) {
      if (!mounted.has(i)) {
        const el = makeRowEl(i);
        mounted.set(i, el);
        frag.appendChild(el);
      }
    }
    if (frag.childNodes.length > 0) viewport.appendChild(frag);
  };
  let hotKey = null;
  host.onpointerover = (ev) => {
    const el = ev.target && ev.target.closest ? ev.target.closest(".v-row") : null;
    const key = el ? el.dataset.wireKey : null;
    if (key === hotKey) return;
    hotKey = key;
    for (const node of viewport.children) {
      if (key && node.dataset.wireKey === key) node.dataset.wireHot = "1";
      else delete node.dataset.wireHot;
    }
  };
  host.onscroll = renderWindow;
  renderWindow();
  void host.offsetHeight;
  const mountMs = performance.now() - t0;
  virtState = { rows, renderWindow };
  return { mountMs: Number(mountMs.toFixed(2)), rowCount: totalRows, mountedDomRows: viewport.children.length, scrollHeight: host.scrollHeight };
}

async function runScrollSweep(frames = 60) {
  const host = document.getElementById("projectList");
  host.scrollTop = 0;
  // Let any prior mount LoAF callbacks flush cleanly before resetting counters
  for (let w = 0; w < 3; w++) await new Promise((r) => requestAnimationFrame(r));
  resetLoaf();
  const maxScroll = Math.max(0, host.scrollHeight - host.clientHeight);
  const step = Math.max(120, Math.floor(maxScroll / frames));
  const intervals = [];
  let prev = performance.now();
  for (let i = 0; i < frames; i++) {
    await new Promise((r) => requestAnimationFrame(r));
    const now = performance.now();
    if (i > 0) intervals.push(now - prev);
    prev = now;
    host.scrollTop = (host.scrollTop + step) % Math.max(1, maxScroll);
  }
  await new Promise((r) => requestAnimationFrame(r));
  await new Promise((r) => requestAnimationFrame(r));
  return { intervals, loaf: readLoaf() };
}

function getVisibleRowCenters(limit = 36) {
  const host = document.getElementById("projectList");
  host.scrollTop = 0;
  if (document.body.dataset.ab === "virtualized" && virtState) virtState.renderWindow();
  const rows = host.querySelectorAll(".thread-row");
  const pts = [];
  for (const r of rows) {
    const rect = r.getBoundingClientRect();
    if (rect.height > 0 && rect.top >= 0 && rect.bottom <= 760) {
      pts.push({ x: Math.round(rect.left + rect.width * 0.5), y: Math.round(rect.top + rect.height * 0.5) });
      if (pts.length >= limit) break;
    }
  }
  return pts;
}

function countLiveDom() {
  return document.querySelectorAll("*").length;
}

function countHoverMatched() {
  return document.querySelectorAll(".thread-row:hover").length;
}

let hoverFrame, hoverFrames;
function startHover() {
  resetLoaf();
  hoverFrames = [];
  let last;
  function sample() {
    const now = performance.now();
    if (last !== undefined) hoverFrames.push(now - last);
    last = now;
    hoverFrame = requestAnimationFrame(sample);
  }
  hoverFrame = requestAnimationFrame(sample);
}
function finishHover() {
  cancelAnimationFrame(hoverFrame);
  return { intervals: hoverFrames, loaf: readLoaf() };
}
window.__bench = { mountLegacyDom, mountVirtualizedDom, runScrollSweep, getVisibleRowCenters, startHover, finishHover, countLiveDom, countHoverMatched };
</script>
${production ? '<script src="/directory-bench.js"></script>' : ""}
</body>
</html>`;
}

async function benchChromiumRender(scales, production, baselineRef) {
  const exe = findBrowserExecutable();
  if (!exe) {
    return { skipped: true, reason: "No Chrome/Edge executable found" };
  }

  // Start local HTTP server serving real tokens.css / motion.css / light.css / sidebar.css
  const stylesDir = join(ROOT, "apps/renderer/src/styles");
  // Reproduce the legacy selectors from Git without switching worktrees.
  const oldSidebar = baselineRef && execFileSync("git", ["show", `${baselineRef}:apps/renderer/src/styles/sidebar.css`], { cwd: ROOT });
  const harnessHtml = buildRenderHarnessHtml(!!production);
  const server = createServer((req, res) => {
    if (oldSidebar && req.url === "/styles/sidebar.css") {
      res.writeHead(200, { "content-type": "text/css; charset=utf-8" });
      res.end(oldSidebar);
      return;
    }
    if (production && req.url === "/directory-bench.js") {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
      res.end(production.js);
      return;
    }
    if (production && req.url === "/directory-bench.css") {
      res.writeHead(200, { "content-type": "text/css; charset=utf-8" });
      res.end(production.css);
      return;
    }
    if (req.url === "/" || req.url === "/index.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(harnessHtml);
      return;
    }
    if (req.url?.startsWith("/styles/")) {
      const name = req.url.slice("/styles/".length).replace(/[^a-zA-Z0-9._-]/g, "");
      const filePath = join(stylesDir, name);
      if (existsSync(filePath)) {
        res.writeHead(200, { "content-type": "text/css; charset=utf-8" });
        res.end(readFileSync(filePath, "utf8"));
        return;
      }
    }
    res.writeHead(404);
    res.end("not found");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const pageUrl = `http://127.0.0.1:${port}/`;

  const userDataDir = join(tmpdir(), `omp-sidebar-cdp-${randomUUID()}`);
  await mkdir(userDataDir, { recursive: true });

  const chrome = spawn(
    exe,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-lcd-text",
      "--force-device-scale-factor=1",
      "--window-size=400,820",
      `--user-data-dir=${userDataDir}`,
      pageUrl,
    ],
    { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
  );

  const chromeExited = waitExit(chrome);
  let cdpPort = null;
  const waitCdp = new Promise((resolve, reject) => {
    let stderr = "";
    const timer = setTimeout(() => reject(new Error(`Chrome CDP startup timed out. stderr: ${stderr.slice(-400)}`)), 15_000);
    chrome.stderr.on("data", (d) => {
      stderr += d.toString("utf8");
      const m = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) {
        clearTimeout(timer);
        cdpPort = Number(m[1]);
        resolve(cdpPort);
      }
    });
    chrome.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}). stderr: ${stderr.slice(-400)}`));
    });
  });

  let cdp;
  try {
    await waitCdp;
    // Find page target
    let targetWs = null;
    for (let attempt = 0; attempt < 20; attempt++) {
      const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
      const pageTarget = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (pageTarget) {
        targetWs = pageTarget.webSocketDebuggerUrl;
        break;
      }
      await delay(100);
    }
    if (!targetWs) throw new Error("No Chrome page target found");

    cdp = new SimpleCdpClient(targetWs);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Performance.enable");
    await cdp.send("HeapProfiler.enable");
    await cdp.send("Page.bringToFront");
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 400, height: 800, deviceScaleFactor: 1, mobile: false });

    const evalJs = async (expression) => {
      const res = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
      return res.result.value;
    };

    // Wait for __bench ready
    for (let i = 0; i < 120; i++) {
      const ready = await evalJs(production ? "Boolean(window.__bench?.mountDirectory)" : "Boolean(window.__bench)");
      if (ready) break;
      await delay(50);
    }

    const getPerfMetrics = async () => {
      const { metrics } = await cdp.send("Performance.getMetrics");
      return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
    };

    const runOneProfile = async (label, mountExpr) => {
      const mounted = await evalJs(mountExpr);
      await delay(80);
      await cdp.send("HeapProfiler.collectGarbage");
      const dom = await cdp.send("Memory.getDOMCounters");
      const liveDomElements = await evalJs("window.__bench.countLiveDom()");

      // 1) Fast scroll sweep (60 frames)
      const sBefore = await getPerfMetrics();
      const scrollRes = await evalJs("window.__bench.runScrollSweep(60)");
      const sAfter = await getPerfMetrics();
      const scrollFrames = Math.max(1, scrollRes.intervals.length);

      // 2) Real CDP mouse hover sweep across visible fork-family rows
      //    Wait 2 rAFs + read layout per move so Blink runs real :hover style recalc & transition frames
      if (production) await evalJs("window.__bench.returnToTop()");
      const pts = await evalJs("window.__bench.getVisibleRowCenters(24)");
      await evalJs("window.__bench.startHover()");
      const hBefore = await getPerfMetrics();
      const hoverIntervals = [];
      let hoverMatchedSteps = 0;
      for (let pass = 0; pass < 2; pass++) {
        for (const pt of pts) {
          const t0 = performance.now();
          await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x, y: pt.y, pointerType: "mouse" });
          const matched = await evalJs(
            "new Promise((r) => requestAnimationFrame(() => { void document.getElementById('projectList').offsetHeight; requestAnimationFrame(() => r(window.__bench.countHoverMatched())); }))",
          );
          if (matched > 0) hoverMatchedSteps++;
          hoverIntervals.push(performance.now() - t0);
        }
      }
      const hAfter = await getPerfMetrics();
      const hover = await evalJs("window.__bench.finishHover()");
      const hoverSteps = Math.max(1, hoverIntervals.length);

      return {
        label,
        mountMs: mounted.mountMs,
        domNodes: dom.nodes,
        liveDomElements,
        mountedDomRows: mounted.mountedDomRows ?? mounted.rowCount,
        ...(production && { checks: await evalJs("window.__bench.checkDirectory()") }),
        scroll: {
          frameIntervalMs: summarize(scrollRes.intervals),
          layoutMsPerFrame: Number((((sAfter.LayoutDuration - sBefore.LayoutDuration) * 1000) / scrollFrames).toFixed(3)),
          styleMsPerFrame: Number((((sAfter.RecalcStyleDuration - sBefore.RecalcStyleDuration) * 1000) / scrollFrames).toFixed(3)),
          scriptMsPerFrame: Number((((sAfter.ScriptDuration - sBefore.ScriptDuration) * 1000) / scrollFrames).toFixed(3)),
          loaf: scrollRes.loaf,
        },
        hoverSweep: {
          hoverMatchedSteps,
          totalSteps: hoverSteps,
          stepMs: summarize(hoverIntervals),
          frameIntervalMs: summarize(hover.intervals),
          layoutMsTotal: Number(((hAfter.LayoutDuration - hBefore.LayoutDuration) * 1000).toFixed(2)),
          styleMsTotal: Number(((hAfter.RecalcStyleDuration - hBefore.RecalcStyleDuration) * 1000).toFixed(2)),
          scriptMsTotal: Number(((hAfter.ScriptDuration - hBefore.ScriptDuration) * 1000).toFixed(2)),
          layoutMsPerHover: Number((((hAfter.LayoutDuration - hBefore.LayoutDuration) * 1000) / hoverSteps).toFixed(3)),
          styleMsPerHover: Number((((hAfter.RecalcStyleDuration - hBefore.RecalcStyleDuration) * 1000) / hoverSteps).toFixed(3)),
          loaf: hover.loaf,
        },
      };
    };

    if (production) {
      const byScale = {};
      for (const scale of scales) {
        const result = await runOneProfile(`directory-${scale}`, `window.__bench.mountDirectory(${scale})`);
        assert.ok(result.hoverSweep.totalSteps > 0 && result.hoverSweep.hoverMatchedSteps === result.hoverSweep.totalSteps);
        assert.equal(result.checks.heartbeatCommits, 0);
        assert.equal(result.checks.heartbeatUpdates, 0);
        assert.equal(result.checks.titleProjectUpdates, 1);
        assert.equal(result.checks.titleRowCommits, 1);
        assert.equal(result.checks.uncoveredFrames, 0, JSON.stringify(result.checks));
        assert.ok(result.checks.peakMounted <= result.checks.mountBudget, JSON.stringify(result.checks));
        byScale[scale] = result;
        console.log(`  - React ${scale}: max DOM rows=${result.checks.peakMounted}, scroll P95=${result.scroll.frameIntervalMs.p95}ms, hover P95=${result.hoverSweep.frameIntervalMs.p95}ms`);
      }
      await evalJs("window.__bench.release()");
      return { chromium: await evalJs("navigator.userAgent"), byScale };
    }
    const baselineByScale = {};
    for (const scale of scales) {
      baselineByScale[scale] = await runOneProfile(`legacy-${scale}`, `window.__bench.mountLegacyDom(${scale}, "baseline")`);
    }

    // A/B factor isolation at max scale (e.g. 5,000 rows)
    const abScale = scales[scales.length - 1];
    const abSplit = {
      scale: abScale,
      baselineFull: baselineByScale[abScale],
      noHasSelectors: await runOneProfile(`ab-no-has-${abScale}`, `window.__bench.mountLegacyDom(${abScale}, "no-has")`),
      noMaxWidthReflow: await runOneProfile(`ab-no-reflow-${abScale}`, `window.__bench.mountLegacyDom(${abScale}, "no-reflow")`),
      virtualizedFlat: await runOneProfile(`ab-virtualized-${abScale}`, `window.__bench.mountVirtualizedDom(${abScale})`),
    };

    return {
      executable: exe,
      chromium: await evalJs("navigator.userAgent"),
      baselineRef,
      baselineByScale,
      abSplit,
    };
  } finally {
    cdp?.close();
    chrome.kill("SIGKILL");
    await chromeExited.catch(() => {});
    await new Promise((resolve) => server.close(resolve)).catch(() => {});
    await rmWithRetry(userDataDir);
  }
}

// ---------------------------------------------------------------------------
// Main orchestration
// ---------------------------------------------------------------------------

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.internalWorker) {
    await runInternalWorker(opts.internalWorker, opts.workerPayload);
    return;
  }

  const gitHead = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
  const workDir = join(tmpdir(), `omp-sidebar-dir-perf-${randomUUID()}`);
  await mkdir(workDir, { recursive: true });

  console.log(`=== OMP Studio Sidebar Directory Performance (Phase ${opts.phase4 ? 4 : 0}) ===`);
  console.log(`Commit: ${gitHead} | Node: ${process.version} | CPU: ${cpus()[0]?.model} (${cpus().length} cores)`);
  console.log(`Scales: ${opts.scales.join(", ")} sessions | Projects: ${PROJECT_COUNT} | Deep fork: ${DEEP_FORK_DEPTH} | Giant branches: ${GIANT_BRANCH_COUNT} | RTT: ${RTT_MS}ms\n`);

  try {
    if (opts.phase4) {
      const { runProduction } = await import("./sidebar-directory-production.mjs");
      const report = await runProduction(opts, {
        root: ROOT, workDir, gitHead, generateCorpus, createRttPipePair, benchChromiumRender, summarize, rtt: RTT_MS,
      });
      await mkdir(dirname(opts.report), { recursive: true });
      await writeFile(opts.report, JSON.stringify(report, null, 2), "utf8");
      console.log(`Report written to ${opts.report}`);
      return;
    }
    let currentBaseline = null;
    let ipcRtt = null;
    let memoryVsSqlite = null;
    let stress = null;
    if (!opts.browserOnly) {
      console.log("[1/5] Generating realistic OMP JSONL corpora...");
    const corpora = {};
    for (const scale of opts.scales) {
      const t0 = performance.now();
      corpora[scale] = await generateCorpus(workDir, scale);
      console.log(`  - ${scale} sessions generated in ${(performance.now() - t0).toFixed(0)}ms`);
    }

    console.log("\n[2/5] Sampling current baseline I/O (scanSessionCatalog + 15-project storm + 9x send burst)...");
    currentBaseline = await benchCurrentBaseline(corpora);
    for (const scale of opts.scales) {
      const r = currentBaseline[scale];
      console.log(
        `  - ${scale} sessions: single-ws cold=${r.singleWorkspaceCold.singleMs}ms | `
        + `15-proj cold=${r.fifteenProjectsColdTotalMs}ms, warm=${r.fifteenProjectsWarmTotalMs}ms (p95=${r.fifteenProjectsWarmPerProject.p95}ms) | `
        + `9x send burst=${r.singleSendLegacy9x.totalMs}ms | RSS=${r.processRssMb}MB`,
      );
    }

    console.log("\n[3/5] Sampling DTO encoding & 120ms RTT wire framing...");
    ipcRtt = await benchIpcAndRtt(corpora);
    console.log(
      `  - DTO: short-EN=${ipcRtt.dtoBytes.shortEnTitleEntryBytes}B (${ipcRtt.dtoBytes.shortEnFitPer256KiB}/256KiB) | `
      + `long-ZH120=${ipcRtt.dtoBytes.longZh120TitleEntryBytes}B (${ipcRtt.dtoBytes.longZh120FitPer256KiB}/256KiB) | `
      + `100-branch legacy=${ipcRtt.dtoBytes.giant100BranchLegacyEntryBytes}B -> index=${ipcRtt.dtoBytes.giant100BranchIndexEntryBytes}B (${ipcRtt.dtoBytes.giant100BranchReductionFactor}x smaller)`,
    );
    for (const scale of opts.scales) {
      const s = ipcRtt.scales[scale];
      console.log(
        `  - ${scale} @ 120ms RTT: directoryIndex=${s.chunkedDirectoryIndex.chunks} chunks (${s.chunkedDirectoryIndex.totalEncodedKb}KiB) `
        + `p50=${s.chunkedDirectoryIndex.latencyMs.p50}ms max=${s.chunkedDirectoryIndex.latencyMs.max}ms | `
        + `legacy 15-proj p50=${s.legacy15ProjectsHistoryListMs.p50}ms`,
      );
    }

    console.log("\n[4/5] Benchmarking Pure-Memory Index vs node:sqlite Rebuildable Cache...");
    memoryVsSqlite = await benchMemoryVsSqlite(corpora, workDir);
    for (const scale of opts.scales) {
      const m = memoryVsSqlite[scale].pureMemory;
      const q = memoryVsSqlite[scale].sqliteCache;
      console.log(
        `  - ${scale}: PureMem cold/restart=${m.coldBuildMs}ms (RSS=${m.rssMb}MB) vs `
        + `SQLite first=${q.firstColdTotalMs}ms, restart(0%)=${q.restartWarm0PctWorker.totalMs}ms (${q.speedupVsPureMemoryRestart0Pct}x faster, opened=${q.restartWarm0PctWorker.filesOpened}), `
        + `restart(1%)=${q.restartWarm1PctWorker.totalMs}ms (${q.speedupVsPureMemoryRestart1Pct}x faster) | `
        + `inc mem=${m.singleFileIncrementalMs.p95}ms sqlite=${q.singleFileSqliteUpsertMs.p95}ms | db=${q.dbSizeMb}MB`,
      );
    }

    console.log("\n[4b/5] Running 3 Specialized Stress Tests (CLI concurrent / SIGKILL+Lock+Corrupt / Control Lane)...");
    const corpus5k = corpora[5000] ?? corpora[opts.scales[opts.scales.length - 1]];
    const corpus2k = corpora[2000] ?? corpora[opts.scales[Math.max(0, opts.scales.length - 2)]];
    stress = await runStressTests(corpus5k, corpus2k, workDir);
    console.log(
      `  - Stress 1 (CLI append + 5k concurrent read): appends=${stress.stress1.cliAppends}, newFiles=${stress.stress1.cliNewFiles}, `
      + `full5kReads=${stress.stress1.completedFull5kReads}, cursorStale=${stress.stress1.cursorStaleStarvationCount}, `
      + `busy=${stress.stress1.sqliteBusyErrors}, unhandled=${stress.stress1.unhandledErrors}, parity=${stress.stress1.postQuiesceParityOk}`,
    );
    console.log(
      `  - Stress 2 (SIGKILL + Lock + Corrupt): sigkillRecovery=${stress.stress2.sigkillWalRecovery.recoveryTotalMs}ms `
      + `(dirty=${stress.stress2.sigkillWalRecovery.reconciledDirtyFiles}, deleted=${stress.stress2.sigkillWalRecovery.reconciledDeletedFiles}, parity=${stress.stress2.sigkillWalRecovery.parity100Pct}) | `
      + `lockPreservedDB=${stress.stress2.lockConflictSafety.dbPreservedWithoutDeletion} (checksumOK=${stress.stress2.lockConflictSafety.dbChecksumUnchanged}) | `
      + `corruptRebuild=${stress.stress2.corruptHeaderRebuild.rebuildUnderAuthorityLockMs}ms (ok=${stress.stress2.corruptHeaderRebuild.matchesGroundTruth})`,
    );
    console.log(
      `  - Stress 3 (Control lane under load):\n`
      + `      Local 0ms RTT  Worker SQLite:   idle p95=${stress.stress3.localIpcWorkerSqlite.idleControlMs.p95}ms -> load p95=${stress.stress3.localIpcWorkerSqlite.loadedControlMs.p95}ms (max=${stress.stress3.localIpcWorkerSqlite.loadedControlMs.max}ms, ELD max=${stress.stress3.localIpcWorkerSqlite.hostEventLoopDelayMs.max}ms)\n`
      + `      Local 0ms RTT  InThread SQLite: idle p95=${stress.stress3.localIpcInThreadSqlite.idleControlMs.p95}ms -> load p95=${stress.stress3.localIpcInThreadSqlite.loadedControlMs.p95}ms (max=${stress.stress3.localIpcInThreadSqlite.loadedControlMs.max}ms, ELD max=${stress.stress3.localIpcInThreadSqlite.hostEventLoopDelayMs.max}ms)\n`
      + `      SSH 120ms RTT  Worker SQLite:   idle p95=${stress.stress3.ssh120msWorkerSqlite.idleControlMs.p95}ms -> load p95=${stress.stress3.ssh120msWorkerSqlite.loadedControlMs.p95}ms (max=${stress.stress3.ssh120msWorkerSqlite.loadedControlMs.max}ms, ELD max=${stress.stress3.ssh120msWorkerSqlite.hostEventLoopDelayMs.max}ms)\n`
      + `      SSH 120ms RTT  InThread SQLite: idle p95=${stress.stress3.ssh120msInThreadSqlite.idleControlMs.p95}ms -> load p95=${stress.stress3.ssh120msInThreadSqlite.loadedControlMs.p95}ms (max=${stress.stress3.ssh120msInThreadSqlite.loadedControlMs.max}ms, ELD max=${stress.stress3.ssh120msInThreadSqlite.hostEventLoopDelayMs.max}ms)`,
    );
    }

    let chromiumRender = { skipped: true, reason: "--skip-browser specified" };
    if (!opts.skipBrowser) {
      console.log("\n[5/5] Measuring Real Chromium Render, Style/Layout & LoAF (>50ms)...");
      chromiumRender = await benchChromiumRender(opts.scales, undefined, opts.baselineRef);
      if (!chromiumRender.skipped) {
        for (const scale of opts.scales) {
          const b = chromiumRender.baselineByScale[scale];
          console.log(
            `  - Legacy ${scale} rows: mount=${b.mountMs}ms, liveDOM=${b.liveDomElements} (gcNodes=${b.domNodes}) | `
            + `scroll p95=${b.scroll.frameIntervalMs.p95}ms (layout=${b.scroll.layoutMsPerFrame}ms/f, style=${b.scroll.styleMsPerFrame}ms/f, LoAF>50=${b.scroll.loaf.countOver50Ms}, max=${b.scroll.loaf.maxDurationMs}ms) | `
            + `hover(${b.hoverSweep.hoverMatchedSteps}/${b.hoverSweep.totalSteps}) style=${b.hoverSweep.styleMsPerHover}ms/step layout=${b.hoverSweep.layoutMsPerHover}ms/step (LoAF>50=${b.hoverSweep.loaf.countOver50Ms}, max=${b.hoverSweep.loaf.maxDurationMs}ms)`,
          );
        }
        const ab = chromiumRender.abSplit;
        console.log(`  - A/B Factor Split @ ${ab.scale} rows (hover sweep + scroll):`);
        for (const [k, v] of [
          ["baselineFull   ", ab.baselineFull],
          ["noHasSelectors ", ab.noHasSelectors],
          ["noMaxWidthRefl ", ab.noMaxWidthReflow],
          ["virtualizedFlat", ab.virtualizedFlat],
        ]) {
          console.log(
            `      ${k}: mount=${v.mountMs}ms, liveDOM=${v.liveDomElements} (gcNodes=${v.domNodes}) | `
            + `scroll p95=${v.scroll.frameIntervalMs.p95}ms (style=${v.scroll.styleMsPerFrame}ms/f, layout=${v.scroll.layoutMsPerFrame}ms/f) | `
            + `hover(${v.hoverSweep.hoverMatchedSteps}/${v.hoverSweep.totalSteps}) style=${v.hoverSweep.styleMsPerHover}ms/step, layout=${v.hoverSweep.layoutMsPerHover}ms/step, LoAF>50=${v.hoverSweep.loaf.countOver50Ms} (max=${v.hoverSweep.loaf.maxDurationMs}ms)`,
          );
        }
      } else {
        console.log(`  - Skipped: ${chromiumRender.reason}`);
      }
    }

    const report = {
      generatedAt: new Date().toISOString(),
      environment: {
        commit: gitHead,
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        cpuModel: cpus()[0]?.model,
        cpuCores: cpus().length,
      },
      config: {
        scales: opts.scales,
        projectCount: PROJECT_COUNT,
        deepForkDepth: DEEP_FORK_DEPTH,
        giantBranchCount: GIANT_BRANCH_COUNT,
        rttMs: RTT_MS,
        directoryIndexMaxEncodedBytes: DIRECTORY_INDEX_MAX_ENCODED_BYTES,
      },
      currentBaseline,
      ipcRtt,
      memoryVsSqlite,
      stress,
      chromiumRender,
    };

    await mkdir(dirname(opts.report), { recursive: true });
    await writeFile(opts.report, JSON.stringify(report, null, 2), "utf8");
    console.log(`\nReport written to ${opts.report}`);
  } finally {
    await rmWithRetry(workDir);
  }
}

await main();
