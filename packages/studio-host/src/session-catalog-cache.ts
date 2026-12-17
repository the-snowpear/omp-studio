import { createHash } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Worker } from "node:worker_threads";
import type { SessionKind } from "@omp-studio/studio-protocol";
import type { CatalogSessionOrigin, SessionCatalogBranch } from "./session-catalog.js";

// Rebuild derived prompts, branch leaves and timestamps from before the
// catalog shared the transcript's public role rules, even for unchanged files.
export const SESSION_CATALOG_CACHE_SCHEMA_VERSION = "2";
const DEFAULT_BUSY_TIMEOUT_MS = 500;
const DEFAULT_LOCK_RETRY_BACKOFF_MS = 30_000;
const WORKER_CLOSE_TIMEOUT_MS = 2_000;

export type SessionCatalogCacheMode =
  | "sqlite"
  | "memory"
  | "degraded-locked"
  | "degraded-unavailable"
  | "degraded-corrupt";

export interface CachedSessionMetaRow {
  readonly file: string;
  readonly archived: boolean;
  readonly mtimeMs: number;
  readonly ctimeMs: number;
  readonly size: number;
  /** Lossless decimal string from `lstat(..., { bigint: true }).ino`. */
  readonly ino: string;
  readonly hasConversationMessage: boolean;
  readonly hasTitleSlot: boolean;
  readonly workspaceKey: string;
  readonly sessionId: string;
  readonly sessionKind?: SessionKind;
  readonly origin: CatalogSessionOrigin;
  readonly title?: string;
  readonly createdAt?: string;
  readonly modifiedAt: string;
  readonly lastActivityAt?: string;
  readonly waitingForApproval: boolean;
  readonly lastTurnError: boolean;
  readonly forkedFromSessionId?: string;
  readonly parentFile?: string;
  readonly branchOf?: string;
  readonly forkPointId?: string;
  readonly originLeafId?: string;
  readonly firstPrompt?: string;
  readonly localBranchCount: number;
  readonly detailsHash: string;
}

export interface CachedSessionDetailRow {
  readonly file: string;
  readonly detailsHash: string;
  readonly branches: readonly SessionCatalogBranch[];
}

export interface CatalogCacheBatch {
  readonly upserts: readonly {
    readonly meta: CachedSessionMetaRow;
    readonly details?: CachedSessionDetailRow;
  }[];
  readonly deletes: readonly string[];
}

export interface CatalogCacheDiagnostic {
  readonly level: "info" | "warn";
  readonly event: string;
  readonly detail: string;
}

export interface SessionCatalogCacheOptions {
  /** Full path to the `.sqlite` cache file. Omit for pure-memory mode. */
  readonly dbPath?: string;
  /** True only when the owning Host holds its exclusive AuthorityLock. */
  readonly hasExclusiveAuthorityLock?: boolean;
  readonly busyTimeoutMs?: number;
  readonly lockRetryBackoffMs?: number;
  readonly onDiagnostic?: (diagnostic: CatalogCacheDiagnostic) => void;
  /** Test seam to simulate environments without built-in `node:sqlite`. */
  readonly sqliteModuleSpecifier?: string;
}

export function catalogCacheFilePath(cacheDirectory: string, agentDir: string): string {
  const normalized = process.platform === "win32" ? resolve(agentDir).toLowerCase() : resolve(agentDir);
  const digest = createHash("sha256").update(normalized).digest("hex").slice(0, 12);
  return join(resolve(cacheDirectory), `session-catalog-v1-${digest}.sqlite`);
}

function classifySqliteError(message: string, code?: string): "locked" | "corrupt" | "unavailable" | "other" {
  const combined = `${code ?? ""} ${message}`;
  if (/ERR_MODULE_NOT_FOUND|ERR_UNKNOWN_BUILTIN_MODULE|Cannot find (?:package|module).*sqlite|SQLITE_UNAVAILABLE/iu.test(combined)) {
    return "unavailable";
  }
  if (/SQLITE_BUSY|SQLITE_LOCKED|database is locked|database table is locked|EBUSY/iu.test(combined)) {
    return "locked";
  }
  if (/SQLITE_CORRUPT|SQLITE_NOTADB|file is not a database|malformed|quick_check failed|SCHEMA_MISMATCH/iu.test(combined)) {
    return "corrupt";
  }
  return "other";
}

// Self-contained Worker script (no external relative file dependency) so Desktop,
// Web, and esbuild-bundled single-file Remote/Web Hosts all run identically.
const WORKER_SOURCE = `
import { parentPort, workerData } from "node:worker_threads";

const SCHEMA_VERSION = ${JSON.stringify(SESSION_CATALOG_CACHE_SCHEMA_VERSION)};
const { dbPath, busyTimeoutMs, sqliteModuleSpecifier } = workerData;

let DatabaseSync;
let db;
let stmtLoadMeta;
let stmtUpsertMeta;
let stmtUpsertDetails;
let stmtDeleteMeta;
let stmtDeleteDetails;
let stmtUpdateOrigin;

function ensureSchema() {
  const existing = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'cache_meta'"
  ).get();
  if (existing) {
    const versionRow = db.prepare("SELECT value FROM cache_meta WHERE key = 'schema_version'").get();
    if (!versionRow || String(versionRow.value) !== SCHEMA_VERSION) {
      const error = new Error("SCHEMA_MISMATCH: expected " + SCHEMA_VERSION + ", got " + String(versionRow?.value));
      error.code = "SCHEMA_MISMATCH";
      throw error;
    }
  }
  db.exec(\`
    CREATE TABLE IF NOT EXISTS cache_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions_meta (
      file TEXT PRIMARY KEY,
      archived INTEGER NOT NULL,
      mtime_ms REAL NOT NULL,
      ctime_ms REAL NOT NULL,
      size INTEGER NOT NULL,
      ino TEXT NOT NULL,
      has_conversation_message INTEGER NOT NULL,
      has_title_slot INTEGER NOT NULL,
      workspace_key TEXT NOT NULL,
      session_id TEXT NOT NULL,
      session_kind TEXT,
      origin TEXT NOT NULL,
      title TEXT,
      created_at TEXT,
      modified_at TEXT NOT NULL,
      last_activity_at TEXT,
      waiting_for_approval INTEGER NOT NULL,
      last_turn_error INTEGER NOT NULL,
      forked_from_session_id TEXT,
      parent_file TEXT,
      branch_of TEXT,
      fork_point_id TEXT,
      origin_leaf_id TEXT,
      first_prompt TEXT,
      local_branch_count INTEGER NOT NULL,
      details_hash TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_meta_ws ON sessions_meta(workspace_key, archived);
    CREATE TABLE IF NOT EXISTS sessions_details (
      file TEXT PRIMARY KEY,
      details_hash TEXT NOT NULL,
      branches_json TEXT NOT NULL
    );
  \`);
  db.prepare(
    "INSERT INTO cache_meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run(SCHEMA_VERSION);
  stmtLoadMeta = db.prepare(\`
    SELECT
      file, archived, mtime_ms, ctime_ms, size, ino,
      has_conversation_message, has_title_slot, workspace_key,
      session_id, session_kind, origin, title, created_at, modified_at,
      last_activity_at, waiting_for_approval, last_turn_error,
      forked_from_session_id, parent_file, branch_of, fork_point_id,
      origin_leaf_id, first_prompt, local_branch_count, details_hash
    FROM sessions_meta
  \`);
  stmtUpsertMeta = db.prepare(\`
    INSERT INTO sessions_meta (
      file, archived, mtime_ms, ctime_ms, size, ino,
      has_conversation_message, has_title_slot, workspace_key,
      session_id, session_kind, origin, title, created_at, modified_at,
      last_activity_at, waiting_for_approval, last_turn_error,
      forked_from_session_id, parent_file, branch_of, fork_point_id,
      origin_leaf_id, first_prompt, local_branch_count, details_hash
    ) VALUES (
      ?, ?, ?, ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?, ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?
    )
    ON CONFLICT(file) DO UPDATE SET
      archived = excluded.archived,
      mtime_ms = excluded.mtime_ms,
      ctime_ms = excluded.ctime_ms,
      size = excluded.size,
      ino = excluded.ino,
      has_conversation_message = excluded.has_conversation_message,
      has_title_slot = excluded.has_title_slot,
      workspace_key = excluded.workspace_key,
      session_id = excluded.session_id,
      session_kind = excluded.session_kind,
      origin = excluded.origin,
      title = excluded.title,
      created_at = excluded.created_at,
      modified_at = excluded.modified_at,
      last_activity_at = excluded.last_activity_at,
      waiting_for_approval = excluded.waiting_for_approval,
      last_turn_error = excluded.last_turn_error,
      forked_from_session_id = excluded.forked_from_session_id,
      parent_file = excluded.parent_file,
      branch_of = excluded.branch_of,
      fork_point_id = excluded.fork_point_id,
      origin_leaf_id = excluded.origin_leaf_id,
      first_prompt = excluded.first_prompt,
      local_branch_count = excluded.local_branch_count,
      details_hash = excluded.details_hash
  \`);
  stmtUpsertDetails = db.prepare(\`
    INSERT INTO sessions_details (file, details_hash, branches_json)
    VALUES (?, ?, ?)
    ON CONFLICT(file) DO UPDATE SET
      details_hash = excluded.details_hash,
      branches_json = excluded.branches_json
  \`);
  stmtDeleteMeta = db.prepare("DELETE FROM sessions_meta WHERE file = ?");
  stmtDeleteDetails = db.prepare("DELETE FROM sessions_details WHERE file = ?");
  stmtUpdateOrigin = db.prepare("UPDATE sessions_meta SET origin_leaf_id = ? WHERE file = ?");
}

async function openDatabase() {
  if (!DatabaseSync) {
    try {
      const mod = await import(sqliteModuleSpecifier || "node:sqlite");
      DatabaseSync = mod.DatabaseSync;
    } catch (error) {
      const unavailable = new Error("SQLITE_UNAVAILABLE: " + (error && error.message ? error.message : String(error)));
      unavailable.code = "SQLITE_UNAVAILABLE";
      throw unavailable;
    }
    if (typeof DatabaseSync !== "function") {
      const unavailable = new Error("SQLITE_UNAVAILABLE: DatabaseSync export missing");
      unavailable.code = "SQLITE_UNAVAILABLE";
      throw unavailable;
    }
  }
  db = new DatabaseSync(dbPath);
  try {
    // Busy timeout MUST be configured before switching to WAL mode so external
    // lock holders do not cause an immediate fail before busy_timeout applies.
    db.exec("PRAGMA busy_timeout = " + Math.max(0, Math.trunc(busyTimeoutMs)) + ";");
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA synchronous = NORMAL;");
    db.exec("PRAGMA temp_store = MEMORY;");
    const check = db.prepare("PRAGMA quick_check(1)").get();
    const status = check ? Object.values(check)[0] : undefined;
    if (status !== "ok") {
      const corrupt = new Error("quick_check failed: " + String(status));
      corrupt.code = "SQLITE_CORRUPT";
      throw corrupt;
    }
    ensureSchema();
  } catch (error) {
    try { db.close(); } catch {}
    db = undefined;
    throw error;
  }
}

function loadMeta() {
  const rows = stmtLoadMeta.all();
  return rows.map((row) => ({
    file: row.file,
    archived: row.archived === 1,
    mtimeMs: row.mtime_ms,
    ctimeMs: row.ctime_ms,
    size: row.size,
    ino: String(row.ino),
    hasConversationMessage: row.has_conversation_message === 1,
    hasTitleSlot: row.has_title_slot === 1,
    workspaceKey: row.workspace_key,
    sessionId: row.session_id,
    ...(row.session_kind != null ? { sessionKind: row.session_kind } : {}),
    origin: row.origin,
    ...(row.title != null ? { title: row.title } : {}),
    ...(row.created_at != null ? { createdAt: row.created_at } : {}),
    modifiedAt: row.modified_at,
    ...(row.last_activity_at != null ? { lastActivityAt: row.last_activity_at } : {}),
    waitingForApproval: row.waiting_for_approval === 1,
    lastTurnError: row.last_turn_error === 1,
    ...(row.forked_from_session_id != null ? { forkedFromSessionId: row.forked_from_session_id } : {}),
    ...(row.parent_file != null ? { parentFile: row.parent_file } : {}),
    ...(row.branch_of != null ? { branchOf: row.branch_of } : {}),
    ...(row.fork_point_id != null ? { forkPointId: row.fork_point_id } : {}),
    ...(row.origin_leaf_id != null ? { originLeafId: row.origin_leaf_id } : {}),
    ...(row.first_prompt != null ? { firstPrompt: row.first_prompt } : {}),
    localBranchCount: row.local_branch_count,
    detailsHash: row.details_hash,
  }));
}

function readDetails(files) {
  if (!Array.isArray(files) || files.length === 0) return [];
  const placeholders = files.map(() => "?").join(",");
  const rows = db.prepare(
    "SELECT file, details_hash, branches_json FROM sessions_details WHERE file IN (" + placeholders + ")"
  ).all(...files);
  const out = [];
  for (const row of rows) {
    try {
      const branches = JSON.parse(row.branches_json);
      if (Array.isArray(branches)) {
        out.push({ file: row.file, detailsHash: row.details_hash, branches });
      }
    } catch {}
  }
  return out;
}

function applyBatch(batch) {
  const upserts = batch && Array.isArray(batch.upserts) ? batch.upserts : [];
  const deletes = batch && Array.isArray(batch.deletes) ? batch.deletes : [];
  if (upserts.length === 0 && deletes.length === 0) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const file of deletes) {
      stmtDeleteMeta.run(file);
      stmtDeleteDetails.run(file);
    }
    for (const item of upserts) {
      const m = item.meta;
      stmtUpsertMeta.run(
        m.file,
        m.archived ? 1 : 0,
        m.mtimeMs,
        m.ctimeMs,
        m.size,
        String(m.ino),
        m.hasConversationMessage ? 1 : 0,
        m.hasTitleSlot ? 1 : 0,
        m.workspaceKey,
        m.sessionId,
        m.sessionKind ?? null,
        m.origin,
        m.title ?? null,
        m.createdAt ?? null,
        m.modifiedAt,
        m.lastActivityAt ?? null,
        m.waitingForApproval ? 1 : 0,
        m.lastTurnError ? 1 : 0,
        m.forkedFromSessionId ?? null,
        m.parentFile ?? null,
        m.branchOf ?? null,
        m.forkPointId ?? null,
        m.originLeafId ?? null,
        m.firstPrompt ?? null,
        m.localBranchCount,
        m.detailsHash,
      );
      if (item.details) {
        stmtUpsertDetails.run(
          item.details.file,
          item.details.detailsHash,
          JSON.stringify(item.details.branches),
        );
      }
    }
    db.exec("COMMIT");
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch {}
    throw error;
  }
}

function updateOriginLeaves(updates) {
  if (!Array.isArray(updates) || updates.length === 0) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const entry of updates) {
      stmtUpdateOrigin.run(entry.originLeafId ?? null, entry.file);
    }
    db.exec("COMMIT");
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch {}
    throw error;
  }
}

parentPort.on("message", async (message) => {
  const { id, action, payload } = message;
  try {
    if (action === "open") {
      await openDatabase();
      parentPort.postMessage({ id, ok: true });
      return;
    }
    if (action === "close") {
      if (db) {
        try { db.close(); } catch {}
        db = undefined;
      }
      parentPort.postMessage({ id, ok: true });
      parentPort.close();
      return;
    }
    if (!db) {
      const err = new Error("Catalog cache database is not open");
      err.code = "NOT_OPEN";
      throw err;
    }
    if (action === "loadMeta") {
      parentPort.postMessage({ id, ok: true, result: loadMeta() });
    } else if (action === "readDetails") {
      parentPort.postMessage({ id, ok: true, result: readDetails(payload) });
    } else if (action === "applyBatch") {
      applyBatch(payload);
      parentPort.postMessage({ id, ok: true });
    } else if (action === "updateOriginLeaves") {
      updateOriginLeaves(payload);
      parentPort.postMessage({ id, ok: true });
    } else {
      throw new Error("Unknown cache action: " + String(action));
    }
  } catch (error) {
    parentPort.postMessage({
      id,
      ok: false,
      error: error && error.message ? error.message : String(error),
      code: error && error.code ? String(error.code) : undefined,
    });
  }
});
`;

const WORKER_ENTRY = new URL(`data:text/javascript,${encodeURIComponent(WORKER_SOURCE)}`);

interface PendingRequest {
  resolve(value: unknown): void;
  reject(error: Error & { code?: string }): void;
}

/**
 * Rebuildable `node:sqlite` WAL cache running on a dedicated self-contained
 * Worker thread. JSONL files remain the sole source of truth:
 * - Missing `node:sqlite` -> silent pure-memory fallback.
 * - `SQLITE_BUSY` / `SQLITE_LOCKED` -> NEVER deletes DB files; degrades to
 *   pure-memory mode with backoff retry.
 * - Confirmed corrupt / schema mismatch -> deletes & rebuilds ONLY when
 *   `hasExclusiveAuthorityLock === true` and after all Worker handles close.
 */
export class SessionCatalogCache {
  readonly #dbPath: string | undefined;
  readonly #hasExclusiveAuthorityLock: boolean;
  readonly #busyTimeoutMs: number;
  readonly #lockRetryBackoffMs: number;
  readonly #onDiagnostic: SessionCatalogCacheOptions["onDiagnostic"];
  readonly #sqliteModuleSpecifier: string | undefined;

  #worker: Worker | undefined;
  #pending = new Map<number, PendingRequest>();
  #sequence = 0;
  #mode: SessionCatalogCacheMode;
  #retryAfterMs = 0;
  #rebuiltCount = 0;
  #lastError: string | undefined;
  #opening: Promise<boolean> | undefined;
  #closed = false;

  constructor(options: SessionCatalogCacheOptions = {}) {
    this.#dbPath = options.dbPath;
    this.#hasExclusiveAuthorityLock = options.hasExclusiveAuthorityLock === true;
    this.#busyTimeoutMs = options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS;
    this.#lockRetryBackoffMs = options.lockRetryBackoffMs ?? DEFAULT_LOCK_RETRY_BACKOFF_MS;
    this.#onDiagnostic = options.onDiagnostic;
    this.#sqliteModuleSpecifier = options.sqliteModuleSpecifier;
    this.#mode = this.#dbPath ? "memory" : "memory";
  }

  get mode(): SessionCatalogCacheMode {
    return this.#mode;
  }

  get dbPath(): string | undefined {
    return this.#dbPath;
  }

  get rebuiltCount(): number {
    return this.#rebuiltCount;
  }

  get lastError(): string | undefined {
    return this.#lastError;
  }

  get isSqliteActive(): boolean {
    return this.#mode === "sqlite" && this.#worker !== undefined && !this.#closed;
  }

  async open(): Promise<boolean> {
    if (this.#closed || this.#dbPath === undefined) return false;
    if (this.#mode === "sqlite" && this.#worker !== undefined) return true;
    if (this.#mode === "degraded-unavailable") return false;
    if (this.#mode === "degraded-locked" && Date.now() < this.#retryAfterMs) return false;
    if (this.#opening) return this.#opening;
    const attempt = this.#openInternal().finally(() => {
      if (this.#opening === attempt) this.#opening = undefined;
    });
    this.#opening = attempt;
    return attempt;
  }

  async loadMeta(): Promise<CachedSessionMetaRow[] | undefined> {
    if (!(await this.open())) return undefined;
    try {
      return await this.#send("loadMeta") as CachedSessionMetaRow[];
    } catch (error) {
      return await this.#handleRuntimeError("loadMeta", error, async () => {
        return await this.#send("loadMeta") as CachedSessionMetaRow[];
      });
    }
  }

  async readDetails(files: readonly string[]): Promise<CachedSessionDetailRow[] | undefined> {
    if (files.length === 0) return [];
    if (!(await this.open())) return undefined;
    try {
      return await this.#send("readDetails", [...files]) as CachedSessionDetailRow[];
    } catch (error) {
      return await this.#handleRuntimeError("readDetails", error, async () => {
        return await this.#send("readDetails", [...files]) as CachedSessionDetailRow[];
      });
    }
  }

  async applyBatch(batch: CatalogCacheBatch): Promise<boolean> {
    if (batch.upserts.length === 0 && batch.deletes.length === 0) return this.isSqliteActive;
    if (!(await this.open())) return false;
    try {
      await this.#send("applyBatch", batch);
      return true;
    } catch (error) {
      const recovered = await this.#handleRuntimeError("applyBatch", error, async () => {
        await this.#send("applyBatch", batch);
        return true;
      });
      return recovered === true;
    }
  }

  async updateOriginLeaves(updates: readonly { readonly file: string; readonly originLeafId?: string }[]): Promise<void> {
    if (updates.length === 0) return;
    if (!(await this.open())) return;
    try {
      await this.#send("updateOriginLeaves", [...updates]);
    } catch (error) {
      await this.#handleRuntimeError("updateOriginLeaves", error, async () => {
        await this.#send("updateOriginLeaves", [...updates]);
      });
    }
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    await this.#shutdownWorker();
  }

  async #openInternal(allowRebuild = true): Promise<boolean> {
    if (this.#closed || this.#dbPath === undefined) return false;
    try {
      await mkdir(dirname(this.#dbPath), { recursive: true });
      this.#spawnWorker();
      await this.#send("open");
      this.#mode = "sqlite";
      this.#lastError = undefined;
      this.#retryAfterMs = 0;
      return true;
    } catch (error) {
      await this.#shutdownWorker();
      const message = error instanceof Error ? error.message : String(error);
      const code = (error as { code?: string } | undefined)?.code;
      const kind = classifySqliteError(message, code);
      this.#lastError = message;
      if (kind === "unavailable") {
        this.#mode = "degraded-unavailable";
        this.#diagnose("info", "catalog.cache.unavailable", "node:sqlite unavailable; using pure-memory index");
        return false;
      }
      if (kind === "locked") {
        // Strict safety rule: NEVER delete the database on lock contention.
        this.#mode = "degraded-locked";
        this.#retryAfterMs = Date.now() + this.#lockRetryBackoffMs;
        this.#diagnose("warn", "catalog.cache.locked", `SQLite busy/locked; degraded to memory (${message})`);
        return false;
      }
      if (kind === "corrupt" && allowRebuild && this.#hasExclusiveAuthorityLock) {
        this.#diagnose("warn", "catalog.cache.corrupt_rebuild", `SQLite corrupt/schema mismatch; rebuilding under exclusive AuthorityLock (${message})`);
        await this.#removeCorruptFiles();
        this.#rebuiltCount += 1;
        return await this.#openInternal(false);
      }
      this.#mode = kind === "corrupt" ? "degraded-corrupt" : "memory";
      this.#diagnose("warn", "catalog.cache.degraded", `SQLite cache disabled; falling back to memory (${message})`);
      return false;
    }
  }

  async #handleRuntimeError<T>(
    operation: string,
    error: unknown,
    retryAfterRebuild: () => Promise<T>,
  ): Promise<T | undefined> {
    const message = error instanceof Error ? error.message : String(error);
    const code = (error as { code?: string } | undefined)?.code;
    const kind = classifySqliteError(message, code);
    this.#lastError = message;
    if (kind === "locked") {
      // Never delete DB on lock contention; drop worker handles cleanly and degrade.
      await this.#shutdownWorker();
      this.#mode = "degraded-locked";
      this.#retryAfterMs = Date.now() + this.#lockRetryBackoffMs;
      this.#diagnose("warn", "catalog.cache.locked", `${operation} hit SQLite lock; degraded to memory (${message})`);
      return undefined;
    }
    if (kind === "corrupt" && this.#hasExclusiveAuthorityLock && !this.#closed) {
      await this.#shutdownWorker();
      this.#diagnose("warn", "catalog.cache.corrupt_rebuild", `${operation} detected corrupt cache; rebuilding under exclusive AuthorityLock (${message})`);
      await this.#removeCorruptFiles();
      this.#rebuiltCount += 1;
      const reopened = await this.#openInternal(false);
      if (reopened) {
        try {
          return await retryAfterRebuild();
        } catch {
          await this.#shutdownWorker();
          this.#mode = "degraded-corrupt";
        }
      }
      return undefined;
    }
    await this.#shutdownWorker();
    this.#mode = kind === "unavailable" ? "degraded-unavailable" : kind === "corrupt" ? "degraded-corrupt" : "memory";
    this.#diagnose("warn", "catalog.cache.error", `${operation} failed; falling back to memory (${message})`);
    return undefined;
  }

  async #removeCorruptFiles(): Promise<void> {
    if (!this.#dbPath) return;
    await Promise.allSettled([
      rm(this.#dbPath, { force: true }),
      rm(`${this.#dbPath}-wal`, { force: true }),
      rm(`${this.#dbPath}-shm`, { force: true }),
    ]);
  }

  #spawnWorker(): void {
    if (this.#worker) return;
    const worker = new Worker(WORKER_ENTRY, {
      name: "studio-session-catalog-cache",
      execArgv: [],
      workerData: {
        dbPath: this.#dbPath,
        busyTimeoutMs: this.#busyTimeoutMs,
        ...(this.#sqliteModuleSpecifier === undefined ? {} : { sqliteModuleSpecifier: this.#sqliteModuleSpecifier }),
      },
    });
    worker.unref();
    this.#worker = worker;
    const rejectAll = (error: Error) => {
      if (this.#worker === worker) this.#worker = undefined;
      for (const entry of this.#pending.values()) entry.reject(error);
      this.#pending.clear();
    };
    worker.on("message", (reply: { id: number; ok: boolean; result?: unknown; error?: string; code?: string }) => {
      const pending = this.#pending.get(reply.id);
      this.#pending.delete(reply.id);
      if (this.#pending.size === 0) worker.unref();
      if (!pending) return;
      if (reply.ok) {
        pending.resolve(reply.result);
      } else {
        const err = new Error(reply.error ?? "SQLite worker operation failed") as Error & { code?: string };
        if (reply.code) err.code = reply.code;
        pending.reject(err);
      }
    });
    worker.on("error", (error) => {
      rejectAll(error instanceof Error ? error : new Error(String(error)));
    });
    worker.on("exit", (exitCode) => {
      if (this.#pending.size > 0) {
        rejectAll(new Error(`SQLite cache worker exited unexpectedly (code ${exitCode})`));
      } else if (this.#worker === worker) {
        this.#worker = undefined;
      }
    });
  }

  #send(action: "open" | "loadMeta" | "readDetails" | "applyBatch" | "updateOriginLeaves" | "close", payload?: unknown): Promise<unknown> {
    const worker = this.#worker;
    if (!worker) return Promise.reject(new Error("SQLite cache worker is not running"));
    worker.ref();
    const id = ++this.#sequence;
    return new Promise<unknown>((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      worker.postMessage({ id, action, payload });
    });
  }

  async #shutdownWorker(): Promise<void> {
    const worker = this.#worker;
    if (!worker) return;
    this.#worker = undefined;
    const exited = new Promise<void>((resolve) => {
      worker.once("exit", () => resolve());
    });
    try {
      worker.ref();
      const id = ++this.#sequence;
      const ack = new Promise<void>((resolve) => {
        this.#pending.set(id, { resolve: () => resolve(), reject: () => resolve() });
      });
      worker.postMessage({ id, action: "close" });
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.all([ack, exited]),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, WORKER_CLOSE_TIMEOUT_MS);
          timer.unref();
        }),
      ]);
      clearTimeout(timer);
    } catch {
      // Fall through to hard terminate below.
    } finally {
      for (const entry of this.#pending.values()) entry.reject(new Error("SQLite cache closed"));
      this.#pending.clear();
      await worker.terminate().catch(() => undefined);
    }
  }

  #diagnose(level: "info" | "warn", event: string, detail: string): void {
    try {
      this.#onDiagnostic?.({ level, event, detail });
    } catch {
      // Diagnostics must never break catalog operations.
    }
  }
}
