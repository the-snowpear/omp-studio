import { createHash, randomUUID } from "node:crypto";
import { watch, type FSWatcher } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { SessionKind } from "@omp-studio/studio-protocol";
import { StudioHostError } from "./command-arbiter.js";
import { SESSION_HEADER_PREFIX_BYTES } from "./session-header-prefix.js";
import {
  DEFAULT_MAX_SESSION_BYTES,
  SESSION_PINS_FILENAME,
  classifyOrigin,
  defaultOmpAgentDir,
  defaultOmpArchiveRoot,
  defaultOmpSessionsRoot,
  indexPathOwners,
  listArchivedCandidateFiles,
  listCandidateFiles,
  loadPinnedSessionIds,
  normalizeTimestamp,
  readSessionHeader,
  sanitizeTitle,
  scanSessionActivityIncremental,
  type CatalogSessionOrigin,
  type IncrementalActivityState,
  type SessionCatalogBranch,
} from "./session-catalog.js";
import {
  SessionCatalogCache,
  catalogCacheFilePath,
  type CachedSessionMetaRow,
  type CatalogCacheBatch,
  type CatalogCacheDiagnostic,
  type SessionCatalogCacheMode,
} from "./session-catalog-cache.js";
import { workspacePathKey } from "./workspace-path.js";

const SCAN_CONCURRENCY = 24;
const UNTITLED_ACTIVE_WINDOW_MS = 15_000;
const EMPTY_HEADER_RECHECK_MS = 2_000;
const DEFAULT_DEBOUNCE_MS = 50;
const DEFAULT_RECONCILE_INTERVAL_MS = 60_000;
const MAX_WATCHED_DIRS = 64;
const MAX_SNAPSHOTS = 16;
const SNAPSHOT_TTL_MS = 30_000;
const MAX_CHANGE_SESSION_IDS = 32;
const DETAILS_CACHE_MAX_BYTES = 8 * 1024 * 1024;
const NODES_CACHE_MAX_BYTES = 16 * 1024 * 1024;
const NODES_CACHE_MAX_ENTRIES = 128;
const DEFAULT_INDEX_LIMIT = 800;
const DEFAULT_INDEX_MAX_BYTES = 256 * 1024;
const DEFAULT_DETAILS_MAX_BYTES = 256 * 1024;
const DEFAULT_ENVELOPE_OVERHEAD_BYTES = 1_024;
const DEFAULT_FACADE_ENTRY_OVERHEAD_BYTES = 96;
const INDEX_TITLE_MAX_CHARS = 120;

export type CatalogChangeReason =
  | "created"
  | "updated"
  | "title"
  | "archived"
  | "unarchived"
  | "deleted"
  | "pinned"
  | "moved"
  | "branches"
  | "external";

export interface CatalogChangeEvent {
  readonly globalRevision: number;
  readonly workspaceId?: string;
  readonly workspaceRevision?: number;
  readonly detailsRevision?: number;
  readonly sessionIds?: readonly string[];
  readonly reason: CatalogChangeReason;
}

export interface CatalogMutationHint {
  readonly workspaceId?: string;
  readonly cwd?: string;
  readonly sessionId?: string;
  readonly file?: string;
  readonly reason?: CatalogChangeReason;
}

export interface CatalogDirectoryEntry {
  readonly sessionId: string;
  readonly sessionKind?: SessionKind;
  readonly title?: string;
  readonly status: "active" | "archived";
  readonly pinned: boolean;
  readonly startedAt: string;
  readonly lastActiveAt: string;
  readonly waitingForApproval?: boolean;
  readonly lastTurnError?: boolean;
  readonly parentSessionId?: string;
  readonly rootSessionId?: string;
  readonly forkedFromSessionId?: string;
  readonly forkPointId?: string;
  readonly originLeafId?: string;
  readonly localBranchCount: number;
}

export interface CatalogDirectoryIndexQuery {
  readonly workspaceId: string;
  readonly cwd: string;
  readonly status?: "active" | "archived";
  readonly snapshotId?: string;
  readonly cursor?: string;
  readonly limit?: number;
  readonly maxEncodedBytes?: number;
  readonly includeSessionIds?: readonly string[];
  readonly excludeSessionIds?: ReadonlySet<string>;
  readonly extraPerEntryBytes?: number;
}

export interface CatalogDirectoryIndexResult {
  readonly snapshotId?: string;
  readonly workspaceRevision: number;
  readonly detailsRevision: number;
  readonly entries: readonly CatalogDirectoryEntry[];
  readonly extraEntries: readonly CatalogDirectoryEntry[];
  readonly totalSessions: number;
  readonly nextCursor?: string;
}

export interface CatalogDirectoryDetailsQuery {
  readonly workspaceId: string;
  readonly cwd: string;
  readonly sessionIds: readonly string[];
  readonly branchCursor?: string;
  readonly maxEncodedBytes?: number;
}

export interface CatalogDirectoryDetailRow {
  readonly sessionId: string;
  readonly branches: readonly SessionCatalogBranch[];
  readonly nextBranchCursor?: string;
  readonly truncatedBranches?: boolean;
}

export interface CatalogDirectoryDetailsResult {
  readonly detailsRevision: number;
  readonly rows: readonly CatalogDirectoryDetailRow[];
}

export interface SessionCatalogIndexOptions {
  readonly sessionsRoot?: string;
  readonly agentDir?: string;
  readonly archiveRoot?: string;
  readonly cacheDirectory?: string;
  readonly cacheDbPath?: string;
  readonly hasExclusiveAuthorityLock?: boolean;
  readonly cacheBusyTimeoutMs?: number;
  readonly cacheLockRetryBackoffMs?: number;
  readonly sqliteModuleSpecifier?: string;
  readonly includeCliSessions?: boolean;
  readonly maxSessionBytes?: number;
  readonly prefixBytes?: number;
  readonly watch?: boolean;
  readonly debounceMs?: number;
  readonly reconcileIntervalMs?: number;
  readonly resolveWorkspaceId?: (workspaceKey: string) => string | undefined;
  readonly onDiagnostic?: (diagnostic: CatalogCacheDiagnostic) => void;
  readonly now?: () => number;
}

export interface SessionCatalogIndexStats {
  readonly totalFiles: number;
  readonly workspaceCount: number;
  readonly snapshotCount: number;
  readonly detailsCacheBytes: number;
  readonly nodesCacheBytes: number;
  readonly nodesCacheCount: number;
  readonly cacheMode: SessionCatalogCacheMode;
  readonly cacheRebuiltCount: number;
  readonly warmReconcileCount: number;
  readonly warmReconcileOpenedFiles: number;
}

interface IndexedFileRecord {
  readonly file: string;
  readonly archived: boolean;
  readonly mtimeMs: number;
  readonly ctimeMs: number;
  readonly size: number;
  readonly ino: string;
  readonly checkedAtMs: number;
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
  originLeafId?: string;
  readonly firstPrompt?: string;
  readonly localBranchCount: number;
  readonly detailsHash: string;
  /** Logical file path under sessionsRoot (with `.gz` stripped) for parentFile matching. */
  readonly logicalFileKey: string;
}

interface WorkspaceBucket {
  readonly workspaceKey: string;
  workspaceRevision: number;
  detailsRevision: number;
  activeEntries: readonly CatalogDirectoryEntry[];
  archivedEntries: readonly CatalogDirectoryEntry[];
  bySessionId: Map<string, IndexedFileRecord>;
  metaHashes: Map<string, string>;
  detailsHashes: Map<string, string>;
}

interface DirectorySnapshot {
  readonly snapshotId: string;
  readonly workspaceKey: string;
  readonly status: "active" | "archived";
  readonly workspaceRevision: number;
  readonly detailsRevision: number;
  readonly entries: readonly CatalogDirectoryEntry[];
  readonly expiresAt: number;
}

interface DetailsCacheEntry {
  readonly branches: readonly SessionCatalogBranch[];
  readonly detailsHash: string;
  readonly bytes: number;
}

interface NodesCacheEntry {
  readonly scan: IncrementalActivityState;
  readonly bytes: number;
}

function sanitizeIndexTitle(value: string | undefined): string | undefined {
  const sanitized = sanitizeTitle(value);
  if (sanitized === undefined) return undefined;
  if (sanitized.length <= INDEX_TITLE_MAX_CHARS) return sanitized;
  return `${sanitized.slice(0, INDEX_TITLE_MAX_CHARS).trimEnd()}…`;
}

function computeDetailsHash(branches: readonly SessionCatalogBranch[]): string {
  if (branches.length === 0) return "";
  return createHash("sha256").update(JSON.stringify(branches)).digest("hex").slice(0, 16);
}

function computeEntryMetaHash(entry: CatalogDirectoryEntry): string {
  return JSON.stringify([
    entry.sessionId,
    entry.sessionKind ?? "",
    entry.title ?? "",
    entry.status,
    entry.pinned ? 1 : 0,
    entry.startedAt,
    entry.lastActiveAt,
    entry.waitingForApproval ? 1 : 0,
    entry.lastTurnError ? 1 : 0,
    entry.parentSessionId ?? "",
    entry.rootSessionId ?? "",
    entry.forkedFromSessionId ?? "",
    entry.forkPointId ?? "",
    entry.originLeafId ?? "",
    entry.localBranchCount,
  ]);
}

function estimateBranchesBytes(branches: readonly SessionCatalogBranch[]): number {
  let bytes = 32;
  for (const branch of branches) {
    bytes += 128 + Buffer.byteLength(branch.firstPrompt, "utf8") + Buffer.byteLength(branch.branchId, "utf8");
  }
  return bytes;
}

function estimateNodesBytes(scan: IncrementalActivityState): number {
  let bytes = 256;
  for (const node of scan.nodes.values()) {
    bytes += 144 + (node.prompt ? node.prompt.length * 2 : 0);
  }
  return bytes;
}

function fileLogicalKey(file: string, archived: boolean, sessionsRoot: string, archiveRoot: string): string {
  const logical = archived ? join(sessionsRoot, relative(archiveRoot, file)).replace(/\.gz$/u, "") : file;
  return workspacePathKey(logical);
}

function toMetaRow(record: IndexedFileRecord): CachedSessionMetaRow {
  return {
    file: record.file,
    archived: record.archived,
    mtimeMs: record.mtimeMs,
    ctimeMs: record.ctimeMs,
    size: record.size,
    ino: record.ino,
    hasConversationMessage: record.hasConversationMessage,
    hasTitleSlot: record.hasTitleSlot,
    workspaceKey: record.workspaceKey,
    sessionId: record.sessionId,
    ...(record.sessionKind === undefined ? {} : { sessionKind: record.sessionKind }),
    origin: record.origin,
    ...(record.title === undefined ? {} : { title: record.title }),
    ...(record.createdAt === undefined ? {} : { createdAt: record.createdAt }),
    modifiedAt: record.modifiedAt,
    ...(record.lastActivityAt === undefined ? {} : { lastActivityAt: record.lastActivityAt }),
    waitingForApproval: record.waitingForApproval,
    lastTurnError: record.lastTurnError,
    ...(record.forkedFromSessionId === undefined ? {} : { forkedFromSessionId: record.forkedFromSessionId }),
    ...(record.parentFile === undefined ? {} : { parentFile: record.parentFile }),
    ...(record.branchOf === undefined ? {} : { branchOf: record.branchOf }),
    ...(record.forkPointId === undefined ? {} : { forkPointId: record.forkPointId }),
    ...(record.originLeafId === undefined ? {} : { originLeafId: record.originLeafId }),
    ...(record.firstPrompt === undefined ? {} : { firstPrompt: record.firstPrompt }),
    localBranchCount: record.localBranchCount,
    detailsHash: record.detailsHash,
  };
}

async function mapConcurrent<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function pickReason(previous: CatalogChangeReason | undefined, next: CatalogChangeReason): CatalogChangeReason {
  if (previous === undefined || previous === "external") return next;
  if (next === "external") return previous;
  if (next === "deleted" || next === "archived" || next === "unarchived" || next === "moved") return next;
  return previous;
}

/**
 * Single-Host singleton directory index:
 * - Two-phase warm boot over rebuildable Worker SQLite cache (serve cached
 *   metadata immediately, then async disk lstat reconcile with 0 jumps if unchanged).
 * - Unified deduplicated dirty queue (`fs.watch` + `notifyMutated` + reconcile).
 * - Dual semantic hashes (`metaHash` -> `workspaceRevision`, `detailsHash` -> `detailsRevision`).
 * - Bounded immutable snapshots (`MAX_SNAPSHOTS = 16`, `TTL = 30s`) + 256 KiB byte budget.
 * - Bounded details LRU (`<= 8 MiB`) and active node-tree LRU (`<= 16 MiB` & `<= 128` sessions).
 */
export class SessionCatalogIndex {
  readonly #sessionsRoot: string;
  readonly #agentDir: string;
  readonly #archiveRoot: string;
  readonly #includeCliSessions: boolean;
  readonly #maxSessionBytes: number;
  readonly #prefixBytes: number;
  readonly #watchEnabled: boolean;
  readonly #debounceMs: number;
  readonly #reconcileIntervalMs: number;
  readonly #resolveWorkspaceId: ((workspaceKey: string) => string | undefined) | undefined;
  readonly #now: () => number;
  readonly #cache: SessionCatalogCache;

  readonly #byFile = new Map<string, IndexedFileRecord>();
  readonly #filesBySessionId = new Map<string, Set<string>>();
  readonly #buckets = new Map<string, WorkspaceBucket>();
  readonly #observedWorkspaceIds = new Map<string, string>();
  readonly #snapshots = new Map<string, DirectorySnapshot>();
  readonly #detailsLru = new Map<string, DetailsCacheEntry>();
  readonly #nodesLru = new Map<string, NodesCacheEntry>();
  readonly #listeners = new Set<(change: CatalogChangeEvent) => void>();
  readonly #watchers = new Map<string, FSWatcher>();

  #detailsCacheBytes = 0;
  #nodesCacheBytes = 0;
  #pinnedSessionIds: ReadonlySet<string> = new Set();
  #globalRevision = 0;
  #lastRebuiltCount = 0;
  #warmReconcileCount = 0;
  #warmReconcileOpenedFiles = 0;
  #watcherCapped = false;

  #started: Promise<void> | undefined;
  #warmReconcile: Promise<void> | undefined;
  #pendingCacheWrite: Promise<void> = Promise.resolve();

  // Unified deduplicated dirty queue.
  readonly #dirtyFiles = new Set<string>();
  readonly #dirtyDirs = new Set<string>();
  readonly #dirtyReasons = new Map<string, CatalogChangeReason>();
  #dirtyPins = false;
  #dirtyAll = false;
  #flushTimer: ReturnType<typeof setTimeout> | undefined;
  #reconcileTimer: ReturnType<typeof setInterval> | undefined;
  #flushing: Promise<void> | undefined;
  #flushAgain = false;
  #disposed = false;

  constructor(options: SessionCatalogIndexOptions = {}) {
    this.#sessionsRoot = resolve(options.sessionsRoot ?? defaultOmpSessionsRoot());
    this.#agentDir = resolve(
      options.agentDir ?? (options.sessionsRoot === undefined ? defaultOmpAgentDir() : dirname(this.#sessionsRoot)),
    );
    this.#archiveRoot = resolve(options.archiveRoot ?? defaultOmpArchiveRoot(this.#sessionsRoot));
    this.#includeCliSessions = options.includeCliSessions ?? true;
    this.#maxSessionBytes = options.maxSessionBytes ?? DEFAULT_MAX_SESSION_BYTES;
    this.#prefixBytes = options.prefixBytes ?? SESSION_HEADER_PREFIX_BYTES;
    this.#watchEnabled = options.watch ?? true;
    this.#debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.#reconcileIntervalMs = options.reconcileIntervalMs ?? DEFAULT_RECONCILE_INTERVAL_MS;
    this.#resolveWorkspaceId = options.resolveWorkspaceId;
    this.#now = options.now ?? (() => Date.now());
    const dbPath = options.cacheDbPath
      ?? (options.cacheDirectory ? catalogCacheFilePath(options.cacheDirectory, this.#agentDir) : undefined);
    this.#cache = new SessionCatalogCache({
      ...(dbPath === undefined ? {} : { dbPath }),
      ...(options.hasExclusiveAuthorityLock === undefined ? {} : { hasExclusiveAuthorityLock: options.hasExclusiveAuthorityLock }),
      ...(options.cacheBusyTimeoutMs === undefined ? {} : { busyTimeoutMs: options.cacheBusyTimeoutMs }),
      ...(options.cacheLockRetryBackoffMs === undefined ? {} : { lockRetryBackoffMs: options.cacheLockRetryBackoffMs }),
      ...(options.sqliteModuleSpecifier === undefined ? {} : { sqliteModuleSpecifier: options.sqliteModuleSpecifier }),
      ...(options.onDiagnostic === undefined ? {} : { onDiagnostic: options.onDiagnostic }),
    });
  }

  get cacheMode(): SessionCatalogCacheMode {
    return this.#cache.mode;
  }

  get cacheRebuiltCount(): number {
    return this.#cache.rebuiltCount;
  }

  stats(): SessionCatalogIndexStats {
    return {
      totalFiles: this.#byFile.size,
      workspaceCount: this.#buckets.size,
      snapshotCount: this.#snapshots.size,
      detailsCacheBytes: this.#detailsCacheBytes,
      nodesCacheBytes: this.#nodesCacheBytes,
      nodesCacheCount: this.#nodesLru.size,
      cacheMode: this.#cache.mode,
      cacheRebuiltCount: this.#cache.rebuiltCount,
      warmReconcileCount: this.#warmReconcileCount,
      warmReconcileOpenedFiles: this.#warmReconcileOpenedFiles,
    };
  }

  onChanged(listener: (change: CatalogChangeEvent) => void): () => void {
    if (this.#disposed) return () => {};
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  async ensureStarted(): Promise<void> {
    if (this.#disposed) return;
    this.#started ??= this.#start();
    await this.#started;
  }

  async whenWarmReconciled(): Promise<void> {
    await this.ensureStarted();
    await this.#warmReconcile;
    await this.flush();
    await this.#pendingCacheWrite;
  }

  notifyMutated(hint: CatalogMutationHint = {}): void {
    if (this.#disposed) return;
    const reason = hint.reason ?? "updated";
    const wsKey = hint.cwd ? workspacePathKey(hint.cwd) : undefined;
    if (wsKey) {
      this.#dirtyReasons.set(wsKey, pickReason(this.#dirtyReasons.get(wsKey), reason));
    } else {
      this.#dirtyReasons.set("*", pickReason(this.#dirtyReasons.get("*"), reason));
    }
    if (reason === "pinned") {
      this.#dirtyPins = true;
    }
    if (hint.file) {
      this.#dirtyFiles.add(resolve(hint.file));
    } else if (hint.sessionId) {
      const known = this.#filesBySessionId.get(hint.sessionId);
      if (known && known.size > 0) {
        for (const file of known) this.#dirtyFiles.add(file);
        if (reason === "archived" || reason === "unarchived" || reason === "deleted" || reason === "moved") {
          // File may have moved between sessionsRoot and archiveRoot.
          this.#dirtyDirs.add(this.#sessionsRoot);
          this.#dirtyDirs.add(this.#archiveRoot);
        }
      } else {
        // Brand-new or previously unseen session: re-list directories to locate it.
        this.#dirtyDirs.add(this.#sessionsRoot);
        if (reason === "archived" || reason === "unarchived" || reason === "deleted") {
          this.#dirtyDirs.add(this.#archiveRoot);
        }
      }
    } else {
      this.#dirtyAll = true;
      if (reason === "deleted" || reason === "archived" || reason === "unarchived" || reason === "moved") {
        this.#dirtyPins = true;
      }
    }
    this.#scheduleFlush();
  }

  async flush(): Promise<void> {
    if (this.#disposed) return;
    await this.ensureStarted();
    if (this.#flushTimer !== undefined) {
      clearTimeout(this.#flushTimer);
      this.#flushTimer = undefined;
    }
    while (this.#flushing || this.#hasDirtyWork()) {
      if (this.#flushing) {
        await this.#flushing;
      } else {
        await this.#runFlushLoop();
      }
    }
    await this.#pendingCacheWrite;
  }

  async queryDirectoryIndex(query: CatalogDirectoryIndexQuery): Promise<CatalogDirectoryIndexResult> {
    await this.ensureStarted();
    const workspaceKey = workspacePathKey(query.cwd);
    this.#observedWorkspaceIds.set(workspaceKey, query.workspaceId);
    const status = query.status ?? "active";
    const limit = Math.max(1, query.limit ?? DEFAULT_INDEX_LIMIT);
    const maxEncodedBytes = Math.max(2_048, query.maxEncodedBytes ?? DEFAULT_INDEX_MAX_BYTES);
    const perEntryOverhead = query.extraPerEntryBytes ?? DEFAULT_FACADE_ENTRY_OVERHEAD_BYTES;
    this.#pruneSnapshots();

    if (query.snapshotId !== undefined) {
      const snapshot = this.#snapshots.get(query.snapshotId);
      if (!snapshot || snapshot.workspaceKey !== workspaceKey || snapshot.status !== status) {
        throw new StudioHostError("CURSOR_STALE", "Directory snapshot expired or does not match workspace");
      }
      const offset = parseOffsetCursor(query.cursor, snapshot.entries.length);
      const { slice, nextOffset } = sliceByByteBudget(
        snapshot.entries,
        offset,
        limit,
        maxEncodedBytes,
        DEFAULT_ENVELOPE_OVERHEAD_BYTES,
        perEntryOverhead,
      );
      if (nextOffset >= snapshot.entries.length) {
        this.#snapshots.delete(snapshot.snapshotId);
        return {
          workspaceRevision: snapshot.workspaceRevision,
          detailsRevision: snapshot.detailsRevision,
          entries: slice,
          extraEntries: [],
          totalSessions: snapshot.entries.length,
        };
      }
      return {
        snapshotId: snapshot.snapshotId,
        workspaceRevision: snapshot.workspaceRevision,
        detailsRevision: snapshot.detailsRevision,
        entries: slice,
        extraEntries: [],
        totalSessions: snapshot.entries.length,
        nextCursor: String(nextOffset),
      };
    }

    const bucket = this.#buckets.get(workspaceKey);
    const workspaceRevision = bucket?.workspaceRevision ?? 0;
    const detailsRevision = bucket?.detailsRevision ?? 0;
    const rawEntries = bucket ? (status === "archived" ? bucket.archivedEntries : bucket.activeEntries) : [];
    const excluded = query.excludeSessionIds;
    const entries = excluded && excluded.size > 0
      ? rawEntries.filter((entry) => !excluded.has(entry.sessionId))
      : rawEntries;

    // Reserve budget for requested `includeSessionIds` extraEntries on chunk 1.
    const byId = new Map<string, CatalogDirectoryEntry>();
    if (query.includeSessionIds && query.includeSessionIds.length > 0) {
      for (const entry of entries) byId.set(entry.sessionId, entry);
    }

    const collectExtras = (primary: readonly CatalogDirectoryEntry[]): {
      readonly extras: CatalogDirectoryEntry[];
      readonly extraBytes: number;
    } => {
      if (!query.includeSessionIds || query.includeSessionIds.length === 0 || entries.length <= primary.length) {
        return { extras: [], extraBytes: 0 };
      }
      const includedIds = new Set(primary.map((entry) => entry.sessionId));
      const addedExtra = new Set<string>();
      const extras: CatalogDirectoryEntry[] = [];
      let extraBytes = 0;
      const pushWithAncestors = (sessionId: string): void => {
        const visited = new Set<string>();
        let current: string | undefined = sessionId;
        while (current && !visited.has(current)) {
          visited.add(current);
          const entry = byId.get(current);
          if (!entry) break;
          if (!includedIds.has(entry.sessionId) && !addedExtra.has(entry.sessionId)) {
            addedExtra.add(entry.sessionId);
            extras.push(entry);
            extraBytes += Buffer.byteLength(JSON.stringify(entry), "utf8") + perEntryOverhead + 2;
          }
          current = entry.parentSessionId ?? entry.forkedFromSessionId;
        }
      };
      for (const id of query.includeSessionIds) {
        pushWithAncestors(id);
      }
      return { extras, extraBytes };
    };

    let { slice, nextOffset, usedBytes } = sliceByByteBudget(
      entries,
      0,
      limit,
      maxEncodedBytes,
      DEFAULT_ENVELOPE_OVERHEAD_BYTES,
      perEntryOverhead,
    );
    let { extras: extraEntries, extraBytes } = collectExtras(slice);
    if (extraBytes > 0 && usedBytes + extraBytes > maxEncodedBytes && slice.length > 1) {
      const reducedBudget = Math.max(DEFAULT_ENVELOPE_OVERHEAD_BYTES + 1_024, maxEncodedBytes - extraBytes);
      ({ slice, nextOffset } = sliceByByteBudget(
        entries,
        0,
        limit,
        reducedBudget,
        DEFAULT_ENVELOPE_OVERHEAD_BYTES,
        perEntryOverhead,
      ));
      ({ extras: extraEntries } = collectExtras(slice));
    }

    if (nextOffset < entries.length) {
      const snapshotId = randomUUID();
      this.#registerSnapshot({
        snapshotId,
        workspaceKey,
        status,
        workspaceRevision,
        detailsRevision,
        entries,
        expiresAt: this.#now() + SNAPSHOT_TTL_MS,
      });
      return {
        snapshotId,
        workspaceRevision,
        detailsRevision,
        entries: slice,
        extraEntries,
        totalSessions: entries.length,
        nextCursor: String(nextOffset),
      };
    }

    return {
      workspaceRevision,
      detailsRevision,
      entries: slice,
      extraEntries,
      totalSessions: entries.length,
    };
  }

  async queryDirectoryDetails(query: CatalogDirectoryDetailsQuery): Promise<CatalogDirectoryDetailsResult> {
    await this.ensureStarted();
    const workspaceKey = workspacePathKey(query.cwd);
    this.#observedWorkspaceIds.set(workspaceKey, query.workspaceId);
    const bucket = this.#buckets.get(workspaceKey);
    const detailsRevision = bucket?.detailsRevision ?? 0;
    const maxEncodedBytes = Math.max(1_024, Math.min(query.maxEncodedBytes ?? DEFAULT_DETAILS_MAX_BYTES, DEFAULT_DETAILS_MAX_BYTES));

    if (!bucket || query.sessionIds.length === 0) {
      return { detailsRevision, rows: [] };
    }

    // Collect files needing details lookup.
    const uniqueIds = [...new Set(query.sessionIds)];
    const records: IndexedFileRecord[] = [];
    for (const id of uniqueIds) {
      const record = bucket.bySessionId.get(id);
      if (record) records.push(record);
    }

    // 1) Check in-memory details LRU, collect misses for SQLite batch read.
    const resolvedBranches = new Map<string, readonly SessionCatalogBranch[]>();
    const sqliteMissFiles: IndexedFileRecord[] = [];
    for (const record of records) {
      if (record.localBranchCount === 0 || record.archived) {
        resolvedBranches.set(record.sessionId, []);
        continue;
      }
      const hit = this.#getDetailsCache(record.file);
      if (hit && hit.detailsHash === record.detailsHash) {
        resolvedBranches.set(record.sessionId, hit.branches);
      } else {
        sqliteMissFiles.push(record);
      }
    }

    // 2) Batch read from SQLite details table.
    const jsonlMissFiles: IndexedFileRecord[] = [];
    if (sqliteMissFiles.length > 0) {
      const dbRows = await this.#cache.readDetails(sqliteMissFiles.map((rec) => rec.file));
      const dbByFile = new Map((dbRows ?? []).map((row) => [row.file, row]));
      for (const record of sqliteMissFiles) {
        const dbHit = dbByFile.get(record.file);
        if (dbHit && dbHit.detailsHash === record.detailsHash) {
          this.#setDetailsCache(record.file, dbHit.branches, dbHit.detailsHash);
          resolvedBranches.set(record.sessionId, dbHit.branches);
        } else {
          jsonlMissFiles.push(record);
        }
      }
    }

    // 3) Transparent fallback to JSONL if evicted or absent from SQLite.
    if (jsonlMissFiles.length > 0) {
      const batchUpserts: CatalogCacheBatch["upserts"][number][] = [];
      for (const record of jsonlMissFiles) {
        try {
          const stat = await lstat(record.file, { bigint: true });
          if (!stat.isFile()) {
            resolvedBranches.set(record.sessionId, []);
            continue;
          }
          const ino = stat.ino.toString();
          const size = Number(stat.size);
          const mtimeMs = Number(stat.mtimeNs) / 1_000_000;
          const prior = this.#getNodesCache(record.file);
          const scan = await scanSessionActivityIncremental(record.file, { size, mtimeMs, ino }, prior, record.forkPointId);
          this.#setNodesCache(record.file, scan);
          const branches = scan.branches ?? [];
          const detailsHash = computeDetailsHash(branches);
          this.#setDetailsCache(record.file, branches, detailsHash);
          resolvedBranches.set(record.sessionId, branches);
          batchUpserts.push({
            meta: toMetaRow(record),
            details: { file: record.file, detailsHash, branches },
          });
        } catch {
          resolvedBranches.set(record.sessionId, []);
        }
      }
      if (batchUpserts.length > 0) {
        this.#enqueueCacheWrite({ upserts: batchUpserts, deletes: [] });
      }
    }

    // Assemble rows within byte budget (supports branchCursor when querying 1 session).
    const rows: CatalogDirectoryDetailRow[] = [];
    let usedBytes = 256;
    const singleSessionOffset = query.branchCursor !== undefined && uniqueIds.length === 1
      ? parseBranchOffsetCursor(query.branchCursor)
      : 0;

    for (const record of records) {
      const allBranches = resolvedBranches.get(record.sessionId) ?? [];
      const startIndex = uniqueIds.length === 1 ? Math.min(singleSessionOffset, allBranches.length) : 0;
      const picked: SessionCatalogBranch[] = [];
      usedBytes += 96 + Buffer.byteLength(record.sessionId, "utf8");
      let nextIndex = startIndex;
      while (nextIndex < allBranches.length) {
        const branch = allBranches[nextIndex]!;
        const branchBytes = Buffer.byteLength(JSON.stringify(branch), "utf8") + 2;
        if (picked.length > 0 && usedBytes + branchBytes > maxEncodedBytes) break;
        picked.push(branch);
        usedBytes += branchBytes;
        nextIndex += 1;
      }
      const truncated = nextIndex < allBranches.length;
      rows.push({
        sessionId: record.sessionId,
        branches: picked,
        ...(truncated ? { nextBranchCursor: String(nextIndex), truncatedBranches: true } : {}),
      });
    }

    return { detailsRevision, rows };
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    if (this.#flushTimer !== undefined) {
      clearTimeout(this.#flushTimer);
      this.#flushTimer = undefined;
    }
    if (this.#reconcileTimer !== undefined) {
      clearInterval(this.#reconcileTimer);
      this.#reconcileTimer = undefined;
    }
    for (const watcher of this.#watchers.values()) {
      try { watcher.close(); } catch {}
    }
    this.#watchers.clear();
    this.#snapshots.clear();
    this.#listeners.clear();
    this.#dirtyFiles.clear();
    this.#dirtyDirs.clear();
    this.#dirtyReasons.clear();
    await this.#flushing?.catch(() => undefined);
    await this.#warmReconcile?.catch(() => undefined);
    await this.#pendingCacheWrite.catch(() => undefined);
    await this.#cache.close();
  }

  async #start(): Promise<void> {
    this.#pinnedSessionIds = await loadPinnedSessionIds(this.#agentDir);
    const cachedRows = await this.#cache.loadMeta();
    this.#lastRebuiltCount = this.#cache.rebuiltCount;
    if (this.#disposed) return;

    if (cachedRows && cachedRows.length > 0) {
      // Phase A (warm boot): immediately hydrate lightweight index from SQLite
      // with zero JSONL opens so the first directory query responds in ~55ms.
      const nowMs = this.#now();
      const affectedWorkspaces = new Set<string>();
      for (const row of cachedRows) {
        if (this.#includeCliSessions === false && row.origin !== "studio") continue;
        const record: IndexedFileRecord = {
          ...row,
          checkedAtMs: nowMs,
          logicalFileKey: fileLogicalKey(row.file, row.archived, this.#sessionsRoot, this.#archiveRoot),
        };
        this.#putFileRecord(record);
        if (record.workspaceKey) affectedWorkspaces.add(record.workspaceKey);
      }
      this.#rebuildWorkspaces(affectedWorkspaces, { emit: false, updateOrigins: false });
      this.#installWatchers();
      // Phase B (async background reconcile): lstat diff against disk; emit
      // one coalesced change only if disk actually differs from cached meta.
      this.#warmReconcile = this.#runWarmReconcile().catch(() => undefined);
      return;
    }

    // Cold boot (no cache or freshly rebuilt corrupt cache): scan disk once.
    await this.#coldScanAll();
    this.#installWatchers();
  }

  async #coldScanAll(): Promise<void> {
    const [activeFiles, archivedFiles] = await Promise.all([
      listCandidateFiles(this.#sessionsRoot),
      listArchivedCandidateFiles(this.#archiveRoot),
    ]);
    if (this.#disposed) return;
    const candidates = [
      ...activeFiles.map((file) => ({ file, archived: false })),
      ...archivedFiles.map((file) => ({ file, archived: true })),
    ];
    const upserts: CatalogCacheBatch["upserts"][number][] = [];
    const affectedWorkspaces = new Set<string>();
    const scanned = await mapConcurrent(candidates, SCAN_CONCURRENCY, ({ file, archived }) =>
      this.#scanFile(file, archived),
    );
    if (this.#disposed) return;
    for (const outcome of scanned) {
      if (!outcome) continue;
      this.#putFileRecord(outcome.record);
      if (outcome.record.workspaceKey) affectedWorkspaces.add(outcome.record.workspaceKey);
      upserts.push({
        meta: toMetaRow(outcome.record),
        ...(outcome.details ? { details: outcome.details } : {}),
      });
    }
    const originUpdates = this.#rebuildWorkspaces(affectedWorkspaces, { emit: false, updateOrigins: true });
    if (originUpdates.length > 0) {
      const originByFile = new Map(originUpdates.map((item) => [item.file, item.originLeafId]));
      for (const item of upserts) {
        if (originByFile.has(item.meta.file)) {
          const originLeafId = originByFile.get(item.meta.file);
          (item as { meta: CachedSessionMetaRow }).meta = {
            ...item.meta,
            ...(originLeafId === undefined ? {} : { originLeafId }),
          };
        }
      }
    }
    if (upserts.length > 0) {
      this.#enqueueCacheWrite({ upserts, deletes: [] });
    }
  }

  async #runWarmReconcile(): Promise<void> {
    if (this.#disposed) return;
    const [activeFiles, archivedFiles] = await Promise.all([
      listCandidateFiles(this.#sessionsRoot),
      listArchivedCandidateFiles(this.#archiveRoot),
    ]);
    if (this.#disposed) return;
    this.#warmReconcileCount += 1;
    const diskMap = new Map<string, boolean>();
    for (const file of activeFiles) diskMap.set(file, false);
    for (const file of archivedFiles) diskMap.set(file, true);

    const removedFiles: string[] = [];
    for (const file of this.#byFile.keys()) {
      if (!diskMap.has(file)) removedFiles.push(file);
    }

    const nowMs = this.#now();
    const entries = [...diskMap.entries()];
    const needsScan = await mapConcurrent(entries, SCAN_CONCURRENCY, async ([file, archived]) => {
      const existing = this.#byFile.get(file);
      let stat;
      try {
        stat = await lstat(file, { bigint: true });
      } catch {
        return existing ? { file, archived, removed: true } : undefined;
      }
      if (stat.isSymbolicLink() || !stat.isFile()) {
        return existing ? { file, archived, removed: true } : undefined;
      }
      const size = Number(stat.size);
      if (size > this.#maxSessionBytes) {
        return existing ? { file, archived, removed: true } : undefined;
      }
      const mtimeMs = Number(stat.mtimeNs) / 1_000_000;
      const ctimeMs = Number(stat.ctimeNs) / 1_000_000;
      const ino = stat.ino.toString();
      if (existing && !this.#needsRescan(existing, { size, mtimeMs, ctimeMs, ino }, nowMs)) {
        return undefined;
      }
      return { file, archived, removed: false };
    });

    if (this.#disposed) return;
    let dirtyCount = 0;
    for (const file of removedFiles) {
      this.#dirtyFiles.add(file);
      dirtyCount += 1;
    }
    for (const item of needsScan) {
      if (!item) continue;
      this.#dirtyFiles.add(item.file);
      if (!item.removed) this.#warmReconcileOpenedFiles += 1;
      dirtyCount += 1;
    }
    if (dirtyCount > 0) {
      this.#dirtyReasons.set("*", pickReason(this.#dirtyReasons.get("*"), "external"));
      await this.#runFlushLoop();
    }
  }

  #needsRescan(
    existing: IndexedFileRecord,
    stat: { readonly size: number; readonly mtimeMs: number; readonly ctimeMs: number; readonly ino: string },
    nowMs: number,
  ): boolean {
    if (
      existing.size !== stat.size ||
      existing.mtimeMs !== stat.mtimeMs ||
      existing.ctimeMs !== stat.ctimeMs ||
      existing.ino !== stat.ino
    ) {
      return true;
    }
    if (existing.archived) return false;
    // Preserve 136206ab ctime + hasTitleSlot guard: the first title overwrites
    // a fixed-width slot and can leave size (and occasionally NTFS ctime/mtime)
    // unchanged briefly while the session is active.
    if (existing.title === undefined) {
      const activeAt = existing.hasTitleSlot && existing.hasConversationMessage
        ? Math.max(stat.ctimeMs, stat.mtimeMs)
        : stat.mtimeMs;
      if (nowMs - activeAt <= UNTITLED_ACTIVE_WINDOW_MS) {
        if (!existing.hasConversationMessage && nowMs - existing.checkedAtMs < EMPTY_HEADER_RECHECK_MS) {
          return false;
        }
        return true;
      }
    }
    return false;
  }

  async #scanFile(
    file: string,
    archived: boolean,
  ): Promise<{ readonly record: IndexedFileRecord; readonly details?: { readonly file: string; readonly detailsHash: string; readonly branches: readonly SessionCatalogBranch[] } } | undefined> {
    let stat;
    try {
      stat = await lstat(file, { bigint: true });
    } catch {
      return undefined;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) return undefined;
    const size = Number(stat.size);
    if (size > this.#maxSessionBytes) return undefined;
    const mtimeMs = Number(stat.mtimeNs) / 1_000_000;
    const ctimeMs = Number(stat.ctimeNs) / 1_000_000;
    const ino = stat.ino.toString();
    const nowMs = this.#now();

    const header = await readSessionHeader(
      file,
      archived ? this.#prefixBytes : Math.min(this.#prefixBytes, size),
      this.#maxSessionBytes,
      archived ? undefined : size,
    ).catch(() => undefined);
    if (header === undefined) return undefined;

    const origin = classifyOrigin(header.studioOrigin);
    if (origin !== "studio" && !this.#includeCliSessions) return undefined;

    let activity: IncrementalActivityState | undefined;
    if (!archived && header.hasConversationMessage) {
      try {
        const prior = this.#getNodesCache(file);
        activity = await scanSessionActivityIncremental(file, { size, mtimeMs, ino }, prior, header.forkPointId);
        this.#setNodesCache(file, activity);
      } catch {
        return undefined;
      }
    }

    const branches = activity?.branches ?? [];
    const localBranchCount = branches.length > 1 ? branches.length : 0;
    const detailsHash = computeDetailsHash(branches);
    if (branches.length > 0) {
      this.#setDetailsCache(file, branches, detailsHash);
    } else {
      this.#deleteDetailsCache(file);
    }

    const title = sanitizeIndexTitle(header.title);
    const createdAt = normalizeTimestamp(header.timestamp);
    const workspaceKey = header.cwd ? workspacePathKey(header.cwd) : "";
    const previous = this.#byFile.get(file);

    const record: IndexedFileRecord = {
      file,
      archived,
      mtimeMs,
      ctimeMs,
      size,
      ino,
      checkedAtMs: nowMs,
      // Only complete records can disprove an optimistic prefix match.
      hasConversationMessage: activity && activity.bytes === size ? activity.hasConversationMessage : header.hasConversationMessage,
      hasTitleSlot: header.hasTitleSlot === true,
      workspaceKey,
      sessionId: header.id,
      ...(header.sessionKind === undefined ? {} : { sessionKind: header.sessionKind }),
      origin,
      ...(title === undefined ? {} : { title }),
      ...(createdAt === undefined ? {} : { createdAt }),
      modifiedAt: stat.mtime.toISOString(),
      ...(activity?.lastActivityAt === undefined ? {} : { lastActivityAt: activity.lastActivityAt }),
      waitingForApproval: activity?.waiting === true,
      lastTurnError: activity?.lastTurnError === true,
      ...(header.forkedFromSessionId === undefined ? {} : { forkedFromSessionId: header.forkedFromSessionId }),
      ...(header.parentFile === undefined ? {} : { parentFile: header.parentFile }),
      ...(header.branchOf === undefined ? {} : { branchOf: header.branchOf }),
      ...(header.forkPointId === undefined ? {} : { forkPointId: header.forkPointId }),
      ...(previous?.originLeafId === undefined ? {} : { originLeafId: previous.originLeafId }),
      ...(activity?.firstPrompt === undefined ? {} : { firstPrompt: activity.firstPrompt }),
      localBranchCount,
      detailsHash,
      logicalFileKey: fileLogicalKey(file, archived, this.#sessionsRoot, this.#archiveRoot),
    };
    return {
      record,
      ...(branches.length > 0 ? { details: { file, detailsHash, branches } } : {}),
    };
  }

  #hasDirtyWork(): boolean {
    return this.#dirtyAll || this.#dirtyPins || this.#dirtyFiles.size > 0 || this.#dirtyDirs.size > 0;
  }

  #scheduleFlush(): void {
    if (this.#disposed) return;
    if (this.#flushing) {
      this.#flushAgain = true;
      return;
    }
    if (this.#flushTimer !== undefined) return;
    this.#flushTimer = setTimeout(() => {
      this.#flushTimer = undefined;
      void this.#runFlushLoop();
    }, this.#debounceMs);
    this.#flushTimer.unref();
  }

  async #runFlushLoop(): Promise<void> {
    if (this.#disposed) return;
    if (this.#flushing) {
      this.#flushAgain = true;
      return this.#flushing;
    }
    const run = (async () => {
      do {
        this.#flushAgain = false;
        await this.#flushOnce();
      } while (!this.#disposed && (this.#flushAgain || this.#hasDirtyWork()));
    })().finally(() => {
      if (this.#flushing === run) this.#flushing = undefined;
    });
    this.#flushing = run;
    await run;
  }

  async #flushOnce(): Promise<void> {
    if (this.#disposed || !this.#hasDirtyWork()) return;
    await this.ensureStarted();

    const dirtyAll = this.#dirtyAll;
    const dirtyPins = this.#dirtyPins;
    const dirtyFiles = new Set(this.#dirtyFiles);
    const dirtyDirs = new Set(this.#dirtyDirs);
    const dirtyReasons = new Map(this.#dirtyReasons);
    this.#dirtyAll = false;
    this.#dirtyPins = false;
    this.#dirtyFiles.clear();
    this.#dirtyDirs.clear();
    this.#dirtyReasons.clear();

    const affectedWorkspaces = new Set<string>();
    const upserts: CatalogCacheBatch["upserts"][number][] = [];
    const deletes: string[] = [];

    if (dirtyPins) {
      const nextPins = await loadPinnedSessionIds(this.#agentDir);
      const changedPinIds = new Set<string>();
      for (const id of nextPins) if (!this.#pinnedSessionIds.has(id)) changedPinIds.add(id);
      for (const id of this.#pinnedSessionIds) if (!nextPins.has(id)) changedPinIds.add(id);
      this.#pinnedSessionIds = nextPins;
      for (const id of changedPinIds) {
        const files = this.#filesBySessionId.get(id);
        if (!files) continue;
        for (const file of files) {
          const rec = this.#byFile.get(file);
          if (rec?.workspaceKey) {
            affectedWorkspaces.add(rec.workspaceKey);
            dirtyReasons.set(rec.workspaceKey, pickReason(dirtyReasons.get(rec.workspaceKey), "pinned"));
          }
        }
      }
    }

    if (dirtyAll) {
      dirtyDirs.add(this.#sessionsRoot);
      dirtyDirs.add(this.#archiveRoot);
    }

    // Re-list dirty directories to discover added/removed files and new subdirs.
    if (dirtyDirs.size > 0) {
      const diskFiles = new Map<string, boolean>();
      const checkRootActive = dirtyDirs.has(this.#sessionsRoot);
      const checkRootArchive = dirtyDirs.has(this.#archiveRoot);
      if (checkRootActive) {
        const active = await listCandidateFiles(this.#sessionsRoot);
        for (const file of active) diskFiles.set(file, false);
        for (const [file, rec] of this.#byFile) {
          if (!rec.archived && !diskFiles.has(file)) dirtyFiles.add(file);
        }
        for (const file of active) {
          const existing = this.#byFile.get(file);
          if (!existing || dirtyAll) dirtyFiles.add(file);
        }
        this.#refreshSubdirWatchers(this.#sessionsRoot, false);
      }
      if (checkRootArchive) {
        const archived = await listArchivedCandidateFiles(this.#archiveRoot);
        for (const file of archived) diskFiles.set(file, true);
        for (const [file, rec] of this.#byFile) {
          if (rec.archived && !diskFiles.has(file)) dirtyFiles.add(file);
        }
        for (const file of archived) {
          const existing = this.#byFile.get(file);
          if (!existing || dirtyAll) dirtyFiles.add(file);
        }
        this.#refreshSubdirWatchers(this.#archiveRoot, true);
      }
      for (const dir of dirtyDirs) {
        if (dir === this.#sessionsRoot || dir === this.#archiveRoot) continue;
        const isArchiveDir = isInsideDir(dir, this.#archiveRoot);
        const suffix = isArchiveDir ? ".jsonl.gz" : ".jsonl";
        const listed = new Set<string>();
        try {
          const entries = await readdir(dir, { withFileTypes: true });
          for (const entry of entries) {
            if (!entry.isSymbolicLink() && entry.isFile() && entry.name.endsWith(suffix)) {
              const full = join(dir, entry.name);
              listed.add(full);
              dirtyFiles.add(full);
            }
          }
        } catch {
          // Directory disappeared; existing entries under it will be pruned below.
        }
        for (const file of this.#byFile.keys()) {
          if (dirname(file) === dir && !listed.has(file)) dirtyFiles.add(file);
        }
      }
    }

    if (dirtyFiles.size > 0) {
      const nowMs = this.#now();
      const fileList = [...dirtyFiles];
      const outcomes = await mapConcurrent(fileList, SCAN_CONCURRENCY, async (file) => {
        const archived = file.endsWith(".jsonl.gz") || isInsideDir(file, this.#archiveRoot);
        const existing = this.#byFile.get(file);
        let stat;
        try {
          stat = await lstat(file, { bigint: true });
        } catch {
          return { kind: "deleted" as const, file, existing };
        }
        if (stat.isSymbolicLink() || !stat.isFile() || Number(stat.size) > this.#maxSessionBytes) {
          return { kind: "deleted" as const, file, existing };
        }
        const mtimeMs = Number(stat.mtimeNs) / 1_000_000;
        const ctimeMs = Number(stat.ctimeNs) / 1_000_000;
        const size = Number(stat.size);
        const ino = stat.ino.toString();
        if (existing && !this.#needsRescan(existing, { size, mtimeMs, ctimeMs, ino }, nowMs)) {
          return { kind: "unchanged" as const, file };
        }
        const scanned = await this.#scanFile(file, archived);
        if (!scanned) {
          return { kind: "deleted" as const, file, existing };
        }
        return { kind: "updated" as const, file, existing, scanned };
      });

      if (this.#disposed) return;

      for (const outcome of outcomes) {
        if (outcome.kind === "unchanged") continue;
        if (outcome.kind === "deleted") {
          if (outcome.existing) {
            if (outcome.existing.workspaceKey) affectedWorkspaces.add(outcome.existing.workspaceKey);
            this.#deleteFileRecord(outcome.file);
            this.#deleteDetailsCache(outcome.file);
            this.#deleteNodesCache(outcome.file);
            deletes.push(outcome.file);
          }
          continue;
        }
        const { record, details } = outcome.scanned;
        if (outcome.existing && outcome.existing.workspaceKey && outcome.existing.workspaceKey !== record.workspaceKey) {
          affectedWorkspaces.add(outcome.existing.workspaceKey);
        }
        this.#putFileRecord(record);
        if (record.workspaceKey) affectedWorkspaces.add(record.workspaceKey);
        upserts.push({
          meta: toMetaRow(record),
          ...(details ? { details } : {}),
        });
      }
    }

    if (affectedWorkspaces.size > 0) {
      const originUpdates = this.#rebuildWorkspaces(affectedWorkspaces, {
        emit: true,
        reasons: dirtyReasons,
        updateOrigins: true,
      });
      if (originUpdates.length > 0) {
        const originByFile = new Map(originUpdates.map((item) => [item.file, item.originLeafId]));
        const covered = new Set<string>();
        for (const item of upserts) {
          if (originByFile.has(item.meta.file)) {
            covered.add(item.meta.file);
            const originLeafId = originByFile.get(item.meta.file);
            (item as { meta: CachedSessionMetaRow }).meta = {
              ...item.meta,
              ...(originLeafId === undefined ? {} : { originLeafId }),
            };
          }
        }
        const extraOriginUpdates = originUpdates.filter((item) => !covered.has(item.file));
        if (extraOriginUpdates.length > 0) {
          this.#pendingCacheWrite = this.#pendingCacheWrite.then(
            () => this.#cache.updateOriginLeaves(extraOriginUpdates),
            () => this.#cache.updateOriginLeaves(extraOriginUpdates),
          );
        }
      }
    }

    if (upserts.length > 0 || deletes.length > 0) {
      this.#enqueueCacheWrite({ upserts, deletes });
    }
  }

  #enqueueCacheWrite(batch: CatalogCacheBatch): void {
    if (this.#disposed) return;
    this.#pendingCacheWrite = this.#pendingCacheWrite
      .then(async () => {
        if (this.#disposed) return;
        await this.#cache.applyBatch(batch);
        // If a runtime corrupt error triggered an exclusive rebuild, backfill
        // the full in-memory metadata so the fresh SQLite cache stays complete.
        if (this.#cache.rebuiltCount !== this.#lastRebuiltCount && this.#cache.isSqliteActive) {
          this.#lastRebuiltCount = this.#cache.rebuiltCount;
          const allUpserts = [...this.#byFile.values()].map((record) => ({
            meta: toMetaRow(record),
            ...(this.#detailsLru.has(record.file)
              ? {
                  details: {
                    file: record.file,
                    detailsHash: this.#detailsLru.get(record.file)!.detailsHash,
                    branches: this.#detailsLru.get(record.file)!.branches,
                  },
                }
              : {}),
          }));
          if (allUpserts.length > 0) {
            await this.#cache.applyBatch({ upserts: allUpserts, deletes: [] });
          }
        }
      })
      .catch(() => undefined);
  }

  #rebuildWorkspaces(
    workspaceKeys: ReadonlySet<string>,
    options: {
      readonly emit: boolean;
      readonly reasons?: ReadonlyMap<string, CatalogChangeReason>;
      readonly updateOrigins: boolean;
    },
  ): Array<{ readonly file: string; readonly originLeafId?: string }> {
    const originUpdates: Array<{ readonly file: string; readonly originLeafId?: string }> = [];
    for (const workspaceKey of workspaceKeys) {
      if (!workspaceKey) continue;
      const previous = this.#buckets.get(workspaceKey);

      // Collect visible records for this workspace, resolving duplicate sessionIds by newest modifiedAt.
      const winners = new Map<string, IndexedFileRecord>();
      for (const record of this.#byFile.values()) {
        if (record.workspaceKey !== workspaceKey || !record.hasConversationMessage) continue;
        const existing = winners.get(record.sessionId);
        if (existing !== undefined && existing.modifiedAt >= record.modifiedAt) continue;
        winners.set(record.sessionId, record);
      }

      if (winners.size === 0) {
        if (!previous) continue;
        const removedIds = [...previous.bySessionId.keys()];
        previous.workspaceRevision += 1;
        if (previous.detailsHashes.size > 0) previous.detailsRevision += 1;
        previous.activeEntries = [];
        previous.archivedEntries = [];
        previous.bySessionId = new Map();
        previous.metaHashes = new Map();
        previous.detailsHashes = new Map();
        if (options.emit && removedIds.length > 0) {
          this.#emitChange(
            workspaceKey,
            previous.workspaceRevision,
            previous.detailsRevision,
            removedIds,
            options.reasons?.get(workspaceKey) ?? options.reasons?.get("*") ?? "deleted",
          );
        }
        continue;
      }

      // Resolve intra-workspace lineage (never join across workspaces).
      const byFileKey = new Map<string, IndexedFileRecord>();
      for (const record of winners.values()) byFileKey.set(record.logicalFileKey, record);

      const parentOf = new Map<string, string>();
      const pathOwnersCache = new Map<string, Map<string, string | null>>();
      for (const record of winners.values()) {
        const parent = (record.branchOf && winners.get(record.branchOf)) ||
          (record.parentFile && (winners.get(record.parentFile) ?? byFileKey.get(workspacePathKey(record.parentFile))));
        if (!parent || parent === record) continue;
        parentOf.set(record.sessionId, parent.sessionId);
        if (options.updateOrigins && record.forkPointId) {
          const parentNodes = this.#nodesLru.get(parent.file)?.scan.nodes;
          const parentBranches = this.#detailsLru.get(parent.file)?.branches;
          if (parentNodes && parentBranches && parentBranches.length > 0) {
            let owners = pathOwnersCache.get(parent.sessionId);
            if (!owners) {
              owners = indexPathOwners(parentNodes, parentBranches);
              pathOwnersCache.set(parent.sessionId, owners);
            }
            const origin = owners.get(record.forkPointId) ?? undefined;
            if (origin !== record.originLeafId) {
              if (origin === undefined) delete record.originLeafId;
              else record.originLeafId = origin;
              originUpdates.push({ file: record.file, ...(origin === undefined ? {} : { originLeafId: origin }) });
            }
          }
        }
      }

      const rootOf = new Map<string, string>();
      const familyCounts = new Map<string, number>();
      for (const record of winners.values()) {
        let root = record.sessionId;
        const ancestors = new Set<string>();
        while (parentOf.has(root) && !ancestors.has(root)) {
          ancestors.add(root);
          root = parentOf.get(root)!;
        }
        if (ancestors.has(root)) continue;
        rootOf.set(record.sessionId, root);
        familyCounts.set(root, (familyCounts.get(root) ?? 0) + 1);
      }

      const active: CatalogDirectoryEntry[] = [];
      const archived: CatalogDirectoryEntry[] = [];
      const nextMetaHashes = new Map<string, string>();
      const nextDetailsHashes = new Map<string, string>();

      for (const record of winners.values()) {
        const root = rootOf.get(record.sessionId);
        const inFamily = root !== undefined && (familyCounts.get(root) ?? 0) >= 2;
        const parentId = inFamily ? parentOf.get(record.sessionId) : undefined;
        const entry: CatalogDirectoryEntry = Object.freeze({
          sessionId: record.sessionId,
          ...(record.sessionKind === undefined ? {} : { sessionKind: record.sessionKind }),
          ...(record.title === undefined ? {} : { title: record.title }),
          status: record.archived ? "archived" : "active",
          pinned: this.#pinnedSessionIds.has(record.sessionId),
          startedAt: record.createdAt ?? record.modifiedAt,
          lastActiveAt: record.lastActivityAt ?? record.modifiedAt,
          ...(record.waitingForApproval ? { waitingForApproval: true } : {}),
          ...(record.lastTurnError ? { lastTurnError: true } : {}),
          ...(parentId ? { parentSessionId: parentId } : {}),
          ...(inFamily && root ? { rootSessionId: root } : {}),
          ...(record.forkedFromSessionId ? { forkedFromSessionId: record.forkedFromSessionId } : {}),
          ...(inFamily && record.forkPointId ? { forkPointId: record.forkPointId } : {}),
          ...(record.originLeafId ? { originLeafId: record.originLeafId } : {}),
          localBranchCount: record.localBranchCount,
        });
        if (record.archived) archived.push(entry);
        else active.push(entry);
        nextMetaHashes.set(record.sessionId, computeEntryMetaHash(entry));
        nextDetailsHashes.set(record.sessionId, record.detailsHash);
      }

      const sortEntries = (list: CatalogDirectoryEntry[]): readonly CatalogDirectoryEntry[] => {
        list.sort(
          (left, right) =>
            right.lastActiveAt.localeCompare(left.lastActiveAt) || left.sessionId.localeCompare(right.sessionId),
        );
        return Object.freeze(list);
      };

      if (!previous) {
        const bucket: WorkspaceBucket = {
          workspaceKey,
          workspaceRevision: 1,
          detailsRevision: 1,
          activeEntries: sortEntries(active),
          archivedEntries: sortEntries(archived),
          bySessionId: winners,
          metaHashes: nextMetaHashes,
          detailsHashes: nextDetailsHashes,
        };
        this.#buckets.set(workspaceKey, bucket);
        if (options.emit) {
          this.#emitChange(
            workspaceKey,
            bucket.workspaceRevision,
            bucket.detailsRevision,
            [...winners.keys()],
            options.reasons?.get(workspaceKey) ?? options.reasons?.get("*") ?? "created",
          );
        }
        continue;
      }

      // Dual semantic fingerprint diff: emit ONLY if metaHash or detailsHash changed.
      const metaChanged = new Set<string>();
      const detailsChanged = new Set<string>();
      for (const [id, hash] of nextMetaHashes) {
        if (previous.metaHashes.get(id) !== hash) metaChanged.add(id);
      }
      for (const id of previous.metaHashes.keys()) {
        if (!nextMetaHashes.has(id)) metaChanged.add(id);
      }
      for (const [id, hash] of nextDetailsHashes) {
        if (previous.detailsHashes.get(id) !== hash) detailsChanged.add(id);
      }
      for (const id of previous.detailsHashes.keys()) {
        if (!nextDetailsHashes.has(id)) detailsChanged.add(id);
      }

      if (metaChanged.size === 0 && detailsChanged.size === 0) {
        // Semantic no-op: keep exact revisions & immutable arrays untouched.
        previous.bySessionId = winners;
        continue;
      }

      if (metaChanged.size > 0) {
        previous.workspaceRevision += 1;
        previous.activeEntries = sortEntries(active);
        previous.archivedEntries = sortEntries(archived);
      }
      if (detailsChanged.size > 0) {
        previous.detailsRevision += 1;
      }
      previous.bySessionId = winners;
      previous.metaHashes = nextMetaHashes;
      previous.detailsHashes = nextDetailsHashes;

      if (options.emit) {
        const changedIds = new Set<string>([...metaChanged, ...detailsChanged]);
        const fallbackReason: CatalogChangeReason = metaChanged.size === 0 && detailsChanged.size > 0 ? "branches" : "updated";
        const explicit = options.reasons?.get(workspaceKey) ?? options.reasons?.get("*");
        const reason = explicit && explicit !== "external" ? explicit : (metaChanged.size === 0 ? "branches" : explicit ?? fallbackReason);
        this.#emitChange(workspaceKey, previous.workspaceRevision, previous.detailsRevision, [...changedIds], reason);
      }
    }
    return originUpdates;
  }

  #emitChange(
    workspaceKey: string,
    workspaceRevision: number,
    detailsRevision: number,
    changedSessionIds: readonly string[],
    reason: CatalogChangeReason,
  ): void {
    const workspaceId = this.#resolveWorkspaceId?.(workspaceKey) ?? this.#observedWorkspaceIds.get(workspaceKey);
    if (workspaceId === undefined && this.#resolveWorkspaceId !== undefined) {
      // Unregistered CLI/external directory: index stays warm in memory/SQLite
      // without spamming Studio subscribers for unknown projects.
      return;
    }
    this.#globalRevision += 1;
    const event: CatalogChangeEvent = {
      globalRevision: this.#globalRevision,
      ...(workspaceId === undefined ? {} : { workspaceId }),
      workspaceRevision,
      detailsRevision,
      ...(changedSessionIds.length > 0 && changedSessionIds.length <= MAX_CHANGE_SESSION_IDS
        ? { sessionIds: changedSessionIds }
        : {}),
      reason,
    };
    for (const listener of [...this.#listeners]) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber failures so one error never drops catalog pushes.
      }
    }
  }

  #putFileRecord(record: IndexedFileRecord): void {
    const existing = this.#byFile.get(record.file);
    if (existing && existing.sessionId !== record.sessionId) {
      const oldSet = this.#filesBySessionId.get(existing.sessionId);
      oldSet?.delete(record.file);
      if (oldSet && oldSet.size === 0) this.#filesBySessionId.delete(existing.sessionId);
    }
    this.#byFile.set(record.file, record);
    let set = this.#filesBySessionId.get(record.sessionId);
    if (!set) {
      set = new Set();
      this.#filesBySessionId.set(record.sessionId, set);
    }
    set.add(record.file);
  }

  #deleteFileRecord(file: string): void {
    const existing = this.#byFile.get(file);
    if (!existing) return;
    this.#byFile.delete(file);
    const set = this.#filesBySessionId.get(existing.sessionId);
    set?.delete(file);
    if (set && set.size === 0) this.#filesBySessionId.delete(existing.sessionId);
  }

  #getDetailsCache(file: string): DetailsCacheEntry | undefined {
    const hit = this.#detailsLru.get(file);
    if (!hit) return undefined;
    this.#detailsLru.delete(file);
    this.#detailsLru.set(file, hit);
    return hit;
  }

  #setDetailsCache(file: string, branches: readonly SessionCatalogBranch[], detailsHash: string): void {
    const previous = this.#detailsLru.get(file);
    if (previous) {
      this.#detailsCacheBytes -= previous.bytes;
      this.#detailsLru.delete(file);
    }
    const bytes = estimateBranchesBytes(branches);
    if (bytes > DETAILS_CACHE_MAX_BYTES) return;
    this.#detailsLru.set(file, { branches, detailsHash, bytes });
    this.#detailsCacheBytes += bytes;
    while (this.#detailsCacheBytes > DETAILS_CACHE_MAX_BYTES && this.#detailsLru.size > 0) {
      const oldest = this.#detailsLru.entries().next().value as [string, DetailsCacheEntry] | undefined;
      if (!oldest) break;
      this.#detailsLru.delete(oldest[0]);
      this.#detailsCacheBytes -= oldest[1].bytes;
    }
  }

  #deleteDetailsCache(file: string): void {
    const previous = this.#detailsLru.get(file);
    if (!previous) return;
    this.#detailsLru.delete(file);
    this.#detailsCacheBytes -= previous.bytes;
  }

  #getNodesCache(file: string): IncrementalActivityState | undefined {
    const hit = this.#nodesLru.get(file);
    if (!hit) return undefined;
    this.#nodesLru.delete(file);
    this.#nodesLru.set(file, hit);
    return hit.scan;
  }

  #setNodesCache(file: string, scan: IncrementalActivityState): void {
    const previous = this.#nodesLru.get(file);
    if (previous) {
      this.#nodesCacheBytes -= previous.bytes;
      this.#nodesLru.delete(file);
    }
    const bytes = estimateNodesBytes(scan);
    if (bytes > NODES_CACHE_MAX_BYTES) return;
    this.#nodesLru.set(file, { scan, bytes });
    this.#nodesCacheBytes += bytes;
    while (
      (this.#nodesCacheBytes > NODES_CACHE_MAX_BYTES || this.#nodesLru.size > NODES_CACHE_MAX_ENTRIES) &&
      this.#nodesLru.size > 0
    ) {
      const oldest = this.#nodesLru.entries().next().value as [string, NodesCacheEntry] | undefined;
      if (!oldest) break;
      this.#nodesLru.delete(oldest[0]);
      this.#nodesCacheBytes -= oldest[1].bytes;
    }
  }

  #deleteNodesCache(file: string): void {
    const previous = this.#nodesLru.get(file);
    if (!previous) return;
    this.#nodesLru.delete(file);
    this.#nodesCacheBytes -= previous.bytes;
  }

  #registerSnapshot(snapshot: DirectorySnapshot): void {
    this.#pruneSnapshots();
    while (this.#snapshots.size >= MAX_SNAPSHOTS) {
      const oldest = this.#snapshots.keys().next().value as string | undefined;
      if (!oldest) break;
      this.#snapshots.delete(oldest);
    }
    this.#snapshots.set(snapshot.snapshotId, snapshot);
  }

  #pruneSnapshots(): void {
    const now = this.#now();
    for (const [id, snapshot] of this.#snapshots) {
      if (snapshot.expiresAt <= now) this.#snapshots.delete(id);
    }
  }

  #installWatchers(): void {
    if (!this.#watchEnabled || this.#disposed) return;
    this.#watchDirectory(this.#agentDir, "pins");
    this.#watchDirectory(this.#sessionsRoot, "sessions-root");
    this.#watchDirectory(this.#archiveRoot, "archive-root");
    this.#refreshSubdirWatchers(this.#sessionsRoot, false);
    this.#refreshSubdirWatchers(this.#archiveRoot, true);
  }

  #refreshSubdirWatchers(root: string, archived: boolean): void {
    if (!this.#watchEnabled || this.#disposed) return;
    void readdir(root, { withFileTypes: true })
      .then((entries) => {
        if (this.#disposed) return;
        const dirs = entries
          .filter((entry) => !entry.isSymbolicLink() && entry.isDirectory())
          .map((entry) => join(root, entry.name));
        if (dirs.length > MAX_WATCHED_DIRS) {
          this.#watcherCapped = true;
          this.#ensureSafetyReconcileTimer();
        }
        for (const dir of dirs.slice(0, MAX_WATCHED_DIRS)) {
          this.#watchDirectory(dir, archived ? "archive-sub" : "sessions-sub");
        }
      })
      .catch(() => undefined);
  }

  #watchDirectory(dir: string, kind: "pins" | "sessions-root" | "archive-root" | "sessions-sub" | "archive-sub"): void {
    if (this.#disposed || this.#watchers.has(dir)) return;
    if (kind !== "pins" && kind !== "sessions-root" && kind !== "archive-root" && this.#watchers.size >= MAX_WATCHED_DIRS + 3) {
      this.#watcherCapped = true;
      this.#ensureSafetyReconcileTimer();
      return;
    }
    try {
      const watcher = watch(dir, { persistent: false }, (eventType, filename) => {
        if (this.#disposed) return;
        const name = typeof filename === "string" ? filename : filename ? String(filename) : undefined;
        if (kind === "pins") {
          if (!name || basename(name) === SESSION_PINS_FILENAME) {
            this.#dirtyPins = true;
            this.#dirtyReasons.set("*", pickReason(this.#dirtyReasons.get("*"), "pinned"));
            this.#scheduleFlush();
          }
          return;
        }
        if (kind === "sessions-root" || kind === "archive-root") {
          const suffix = kind === "archive-root" ? ".jsonl.gz" : ".jsonl";
          if (name && name.endsWith(suffix)) {
            this.#dirtyFiles.add(join(dir, name));
          } else {
            this.#dirtyDirs.add(dir);
          }
          this.#dirtyReasons.set("*", pickReason(this.#dirtyReasons.get("*"), "external"));
          this.#scheduleFlush();
          return;
        }
        const suffix = kind === "archive-sub" ? ".jsonl.gz" : ".jsonl";
        if (name && name.endsWith(suffix) && eventType !== "rename") {
          this.#dirtyFiles.add(join(dir, name));
        } else if (name && name.endsWith(suffix)) {
          this.#dirtyFiles.add(join(dir, name));
          this.#dirtyDirs.add(dir);
        } else {
          this.#dirtyDirs.add(dir);
        }
        this.#dirtyReasons.set("*", pickReason(this.#dirtyReasons.get("*"), "external"));
        this.#scheduleFlush();
      });
      watcher.on("error", () => {
        try { watcher.close(); } catch {}
        this.#watchers.delete(dir);
      });
      this.#watchers.set(dir, watcher);
    } catch {
      // Missing optional directory (e.g. archiveRoot before first archive) is normal.
    }
  }

  #ensureSafetyReconcileTimer(): void {
    if (!this.#watcherCapped || this.#reconcileTimer !== undefined || this.#disposed) return;
    this.#reconcileTimer = setInterval(() => {
      if (this.#disposed) return;
      this.#dirtyAll = true;
      this.#dirtyPins = true;
      this.#scheduleFlush();
    }, this.#reconcileIntervalMs);
    this.#reconcileTimer.unref();
  }
}

function isInsideDir(candidate: string, parent: string): boolean {
  const rel = relative(parent, candidate);
  return rel.length === 0 || (!rel.startsWith("..") && rel !== candidate);
}

function parseOffsetCursor(cursor: string | undefined, maxLength: number): number {
  if (cursor === undefined) return 0;
  if (!/^\d+$/u.test(cursor)) {
    throw new StudioHostError("INVALID_ARGUMENT", "Invalid directory cursor");
  }
  const value = Number(cursor);
  if (!Number.isSafeInteger(value) || value < 0 || value > maxLength) {
    throw new StudioHostError("INVALID_ARGUMENT", "Directory cursor out of bounds");
  }
  return value;
}

function parseBranchOffsetCursor(cursor: string): number {
  if (!/^\d+$/u.test(cursor)) {
    throw new StudioHostError("INVALID_ARGUMENT", "Invalid branch cursor");
  }
  const value = Number(cursor);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new StudioHostError("INVALID_ARGUMENT", "Branch cursor out of bounds");
  }
  return value;
}

function sliceByByteBudget(
  entries: readonly CatalogDirectoryEntry[],
  offset: number,
  limit: number,
  maxEncodedBytes: number,
  envelopeBytes: number,
  perEntryOverhead: number,
): { readonly slice: CatalogDirectoryEntry[]; readonly nextOffset: number; readonly usedBytes: number } {
  const slice: CatalogDirectoryEntry[] = [];
  let bytes = envelopeBytes;
  let index = offset;
  const end = Math.min(entries.length, offset + limit);
  while (index < end) {
    const entry = entries[index]!;
    const entryBytes = Buffer.byteLength(JSON.stringify(entry), "utf8") + perEntryOverhead + 2;
    if (slice.length > 0 && bytes + entryBytes > maxEncodedBytes) break;
    slice.push(entry);
    bytes += entryBytes;
    index += 1;
  }
  return { slice, nextOffset: index, usedBytes: bytes };
}
