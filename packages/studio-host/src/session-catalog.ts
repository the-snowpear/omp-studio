import { open, readdir, lstat } from "node:fs/promises";
import { createReadStream, type Dirent } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { SessionKind } from "@omp-studio/studio-protocol";

import { MAX_SESSION_HEADER_BYTES, readSessionHeaderPrefix, SESSION_HEADER_PREFIX_BYTES } from "./session-header-prefix.js";
import { sameWorkspacePath, workspacePathKey } from "./workspace-path.js";

const STUDIO_SESSION_ORIGIN = "studio-host";
export const SESSION_PINS_FILENAME = "session-pins.json";
export const DEFAULT_MAX_SESSION_BYTES = 512 * 1024 * 1024;

/** Optional pin metadata must never be able to make history discovery unbounded. */
export const SESSION_PINS_MAX_BYTES = 64 * 1024;
export const SESSION_PINS_MAX_ENTRIES = 1_024;
export const SESSION_PIN_ID_MAX_CHARS = 256;

export type CatalogSessionOrigin = "studio" | "cli" | "unknown";

export interface SessionCatalogBranch {
  branchId: string;
  sessionId?: string;
  leafId?: string;
  parentBranchId?: string;
  depth: number;
  firstPrompt: string;
  lastActiveAt: string;
  isActive: boolean;
}

export interface SessionCatalogEntry {
  parentSessionId?: string;
  rootSessionId?: string;
  forkPointId?: string;
  /** Visible path in the parent containing the fork point, when unambiguous. */
  originLeafId?: string;
  branchCount?: number;
  branches?: readonly SessionCatalogBranch[];
  sessionId: string;
  readonly sessionKind?: SessionKind;
  /** Present for a lookup across registered workspaces. */
  workspaceId?: string;
  origin: CatalogSessionOrigin;
  /** True when the entry comes from the OMP cold-archive tree (`.jsonl.gz`). */
  archived: boolean;
  /** True when OMP's global session pin set contains this session id. */
  pinned: boolean;
  waitingForApproval?: boolean;
  /** True when the active branch's tail assistant message stopped with an API error. */
  lastTurnError?: boolean;
  /** Session this one was forked from. Continuation copies are the same conversation and carry none. */
  forkedFromSessionId?: string;
  title?: string;
  createdAt?: string;
  modifiedAt: string;
  lastActivityAt?: string;
  sizeBytes: number;
}

export type SessionCatalogDiagnosticCode =
  | "ROOT_UNAVAILABLE"
  | "SYMLINK_SKIPPED"
  | "OVERSIZE_SKIPPED"
  | "CORRUPT_SKIPPED"
  | "DUPLICATE_SESSION_ID";

export interface SessionCatalogDiagnostic {
  code: SessionCatalogDiagnosticCode;
  count: number;
}

export interface SessionCatalogResult {
  sessions: SessionCatalogEntry[];
  diagnostics: SessionCatalogDiagnostic[];
}

export interface SessionCatalogOptions {
  /** OMP's sessions root or one project-specific session directory. */
  sessionsRoot?: string;
  /** Agent root containing `session-pins.json`; defaults beside `sessionsRoot`. */
  agentDir?: string;
  /** Cold-archive root scanned for `.jsonl.gz`; defaults to the omp gc layout. */
  archiveRoot?: string;
  /**
   * When set, only sessions whose header `cwd` resolves to this workspace are
   * returned. The comparison is internal — `cwd` is never copied onto entries.
   */
  allowedCwd?: string;
  /** Include sessions with no conversation messages when sweeping a workspace. */
  includeEmptySessions?: boolean;
  /** Match header IDs across registered workspaces in one catalog scan. Batches are exact. */
  locate?: ({ readonly sessionId: string; readonly allowPrefix?: boolean } | { readonly sessionIds: readonly string[] }) & {
    readonly workspaces: readonly { workspaceId: string; canonicalPath: string }[];
  };
  /** Includes ordinary/unmarked OMP CLI sessions and unknown future origins. */
  includeCliSessions?: boolean;
  maxSessionBytes?: number;
  prefixBytes?: number;
}

export interface ParsedSessionHeader {
  parentFile?: string;
  branchOf?: string;
  forkPointId?: string;
  id: string;
  sessionKind?: SessionKind;
  /** Runtime metadata alone is not a conversation; at least one message must exist. */
  hasConversationMessage: boolean;
  hasTitleSlot?: true;
  timestamp?: string;
  title?: string;
  studioOrigin?: string;
  cwd?: string;
  forkedFromSessionId?: string;
}

type ParsedHeader = ParsedSessionHeader;

export function defaultOmpSessionsRoot(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(defaultOmpAgentDir(environment), "sessions");
}

/** OMP's agent root, shared by sessions and the global session pin file. */
export function defaultOmpAgentDir(environment: NodeJS.ProcessEnv = process.env): string {
  const agentDirectory = environment.OMP_AGENT_DIR;
  return resolve(agentDirectory === undefined || agentDirectory.length === 0 ? join(homedir(), ".omp", "agent") : agentDirectory);
}

/** Mirrors `omp gc`: the cold archive is a sibling of the sessions root. */
export function defaultOmpArchiveRoot(sessionsRoot: string): string {
  return join(dirname(sessionsRoot), "archive", "sessions");
}

/**
 * Read-only OMP conversation discovery. It reads only a bounded prefix, never
 * returns filesystem paths, and does not modify/migrate OMP's session tree.
 */
export async function scanSessionCatalog(options: SessionCatalogOptions = {}): Promise<SessionCatalogResult> {
  const root = resolve(options.sessionsRoot ?? defaultOmpSessionsRoot());
  const agentDir = resolve(options.agentDir ?? (options.sessionsRoot === undefined ? defaultOmpAgentDir() : dirname(root)));
  const archiveRoot = resolve(options.archiveRoot ?? defaultOmpArchiveRoot(root));
  const includeCliSessions = options.includeCliSessions ?? false;
  const allowedCwd = options.allowedCwd;
  const lookup = options.locate;
  const requestedIds = lookup && new Set("sessionIds" in lookup ? lookup.sessionIds : [lookup.sessionId]);
  const idPrefix = lookup && "sessionId" in lookup && lookup.allowPrefix ? lookup.sessionId.toLowerCase() : undefined;
  const workspaceIds = lookup && new Map(lookup.workspaces.map(workspace =>
    [workspacePathKey(workspace.canonicalPath), workspace.workspaceId],
  ));
  if (workspaceIds?.size === 0 || requestedIds?.size === 0) return { sessions: [], diagnostics: [] };
  const maxSessionBytes = options.maxSessionBytes ?? DEFAULT_MAX_SESSION_BYTES;
  const prefixBytes = options.prefixBytes ?? SESSION_HEADER_PREFIX_BYTES;
  if (!Number.isSafeInteger(maxSessionBytes) || maxSessionBytes <= 0) throw new TypeError("maxSessionBytes must be positive");
  if (!Number.isSafeInteger(prefixBytes) || prefixBytes <= 0) throw new TypeError("prefixBytes must be positive");
  const pinnedSessionIds = await loadPinnedSessionIds(agentDir);

  const counts = new Map<SessionCatalogDiagnosticCode, number>();
  const note = (code: SessionCatalogDiagnosticCode): void => {
    counts.set(code, (counts.get(code) ?? 0) + 1);
  };
  const files = await listCandidateFiles(root, note);
  const archivedFiles = await listArchivedCandidateFiles(archiveRoot);
  const byId = new Map<string, SessionCatalogEntry>();

  // Headers are read concurrently and merged in file order afterwards, so the
  // duplicate-id winner stays the same as a sequential scan.
  const consider = async (file: string, archived: boolean): Promise<ConsideredFile> => {
    let metadata: Awaited<ReturnType<typeof lstat>>;
    try {
      metadata = await lstat(file);
    } catch {
      return { note: "CORRUPT_SKIPPED" };
    }
    if (metadata.isSymbolicLink()) return { note: "SYMLINK_SKIPPED" };
    if (!metadata.isFile()) return {};
    if (metadata.size > maxSessionBytes) return { note: "OVERSIZE_SKIPPED" };
    const header = await cachedSessionHeader(file, metadata, archived ? prefixBytes : Math.min(prefixBytes, metadata.size), maxSessionBytes);
    if (header === undefined) return { note: "CORRUPT_SKIPPED" };
    // Lists and partial-prefix lookups hide never-sent sessions. Exact IDs
    // (including batches) may still target provisional rows for resume, archive
    // and delete; full IDs in prefix mode retain case-insensitive matching.
    const exactIdMatch = requestedIds?.has(header.id) || (idPrefix !== undefined && header.id.toLowerCase() === idPrefix);
    if (requestedIds && !exactIdMatch && !(idPrefix && header.id.toLowerCase().startsWith(idPrefix))) return {};
    if (!header.hasConversationMessage && options.includeEmptySessions !== true && !exactIdMatch) return {};
    const workspaceId = header.cwd === undefined ? undefined : workspaceIds?.get(workspacePathKey(header.cwd));
    if (lookup && workspaceId === undefined) return {};
    if (allowedCwd !== undefined && (header.cwd === undefined || !sameWorkspaceCwd(header.cwd, allowedCwd))) {
      return {};
    }
    const origin = classifyOrigin(header.studioOrigin);
    if (origin !== "studio" && !includeCliSessions) return {};
    // Reference lookups only need the header; exact/batch catalog reads and
    // history lists still carry their normal activity timestamp and badges.
    let activity: Awaited<ReturnType<typeof readSessionActivity>> | undefined;
    if (idPrefix === undefined && !archived) {
      try { activity = await readSessionActivity(file, metadata, header.forkPointId); }
      catch { return { note: "CORRUPT_SKIPPED" }; }
    }
    const title = sanitizeTitle(header.title);
    const createdAt = normalizeTimestamp(header.timestamp);
    return {
      workspace: header.cwd ? workspacePathKey(header.cwd) : "",
      nodes: activity?.nodes,
      file: archived ? join(root, relative(archiveRoot, file)) : file, parentFile: header.parentFile, branchOf: header.branchOf, forkPointId: header.forkPointId, firstPrompt: activity?.firstPrompt,
      entry: {
        sessionId: header.id,
        ...(header.sessionKind === undefined ? {} : { sessionKind: header.sessionKind }),
        ...(activity?.branches?.length && { branchCount: activity.branches.length - 1, branches: activity.branches }),
        ...(workspaceId === undefined ? {} : { workspaceId }),
        origin,
        archived,
        pinned: pinnedSessionIds.has(header.id),
        ...(activity?.waiting && { waitingForApproval: true }),
        ...(activity?.lastTurnError && { lastTurnError: true }),
        ...(header.forkedFromSessionId === undefined ? {} : { forkedFromSessionId: header.forkedFromSessionId }),
        modifiedAt: metadata.mtime.toISOString(),
        ...(activity?.lastActivityAt && { lastActivityAt: activity.lastActivityAt }),
        sizeBytes: metadata.size,
        ...(title === undefined ? {} : { title }),
        ...(createdAt === undefined ? {} : { createdAt }),
      },
    };
  };

  const considered = await mapConcurrent(
    [...files.map((file) => ({ file, archived: false })), ...archivedFiles.map((file) => ({ file, archived: true }))],
    SCAN_CONCURRENCY,
    ({ file, archived }) => consider(file, archived),
  );
  for (const result of considered) {
    if (result.note !== undefined) note(result.note);
    const entry = result.entry;
    if (entry === undefined) continue;
    const key = entry.workspaceId === undefined ? entry.sessionId : JSON.stringify([entry.workspaceId, entry.sessionId]);
    const existing = byId.get(key);
    if (existing !== undefined) {
      note("DUPLICATE_SESSION_ID");
      if (existing.modifiedAt >= entry.modifiedAt) continue;
    }
    byId.set(key, entry);
  }

  attachLineage(considered, new Set(byId.values()));
  return {
    sessions: [...byId.values()].sort((left, right) =>
      (right.lastActivityAt ?? right.modifiedAt).localeCompare(left.lastActivityAt ?? left.modifiedAt) || left.sessionId.localeCompare(right.sessionId),
    ),
    diagnostics: [...counts.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([code, count]) => ({ code, count })),
  };
}

/** Resolve only parent references found by this scan. Header paths stay private and are never opened. */
function attachLineage(rows: ConsideredFile[], visible: Set<SessionCatalogEntry>): void {
  const entries = rows.filter((row): row is ConsideredFile & { entry: SessionCatalogEntry } => !!row.entry && visible.has(row.entry));
  // Session ids may be reused in copied workspaces. Never join across roots.
  const groups = new Map<string, typeof entries>();
  for (const row of entries) {
    const key = row.workspace ?? "";
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  for (const group of groups.values()) attachWorkspaceLineage(group);
}

function attachWorkspaceLineage(entries: Array<ConsideredFile & { entry: SessionCatalogEntry }>): void {
  const byId = new Map(entries.map(row => [row.entry.sessionId, row]));
  const byFile = new Map(entries.flatMap(row => row.file ? [[workspacePathKey(row.file.replace(/\.gz$/u, "")), row] as const] : []));
  const parentOf = new Map<string, string>();
  for (const row of entries) {
    const parent = (row.branchOf && byId.get(row.branchOf)) ||
      (row.parentFile && (byId.get(row.parentFile) ?? byFile.get(workspacePathKey(row.parentFile))));
    if (!parent || parent === row || row.entry.workspaceId !== parent.entry.workspaceId) continue;
    parentOf.set(row.entry.sessionId, parent.entry.sessionId);
    if (row.forkPointId && parent.nodes && parent.entry.branches?.length) {
      const owners = parent.pathOwners ??= indexPathOwners(parent.nodes, parent.entry.branches);
      const origin = owners.get(row.forkPointId);
      if (origin) row.entry.originLeafId = origin;
    }
  }
  const families = new Map<string, Array<{ row: typeof entries[number]; depth: number }>>();
  for (const row of entries) {
    let root = row.entry.sessionId;
    const ancestors = new Set<string>();
    while (parentOf.has(root) && !ancestors.has(root)) {
      ancestors.add(root);
      root = parentOf.get(root)!;
    }
    if (ancestors.has(root)) continue;
    const family = families.get(root) ?? [];
    family.push({ row, depth: ancestors.size });
    families.set(root, family);
  }
  for (const [root, family] of families) {
    if (family.length < 2) continue;
    family.sort((a, b) => a.depth - b.depth || a.row.entry.modifiedAt.localeCompare(b.row.entry.modifiedAt));
    const branches: SessionCatalogBranch[] = [];
    for (const { row, depth } of family) {
      const entry = row.entry;
      const parent = parentOf.get(entry.sessionId);
      entry.rootSessionId = root;
      if (parent) entry.parentSessionId = parent;
      if (row.forkPointId) entry.forkPointId = row.forkPointId;
      // Keep the current leaf too. The sidebar needs the complete set of local
      // paths even when the root also carries the History page's family list.
      const active = entry.branches?.find(branch => branch.isActive);
      branches.push({ branchId: entry.sessionId, sessionId: entry.sessionId, ...(parent && { parentBranchId: parent }),
        depth, firstPrompt: active ? active.firstPrompt : row.firstPrompt || entry.title || "",
        lastActiveAt: active?.lastActiveAt || entry.lastActivityAt || entry.modifiedAt,
        ...(active?.leafId && { leafId: active.leafId }), isActive: !!active });
      for (const branch of entry.branches ?? []) {
        if (!branch.isActive) branches.push({ ...branch, sessionId: entry.sessionId, parentBranchId: entry.sessionId, depth: depth + 1 });
      }
    }
    const first = byId.get(root)!.entry;
    first.branches = branches;
    for (const { row } of family) row.entry.branchCount = branches.length - 1;
  }
}

/** Propagate each visible leaf towards its root once. A shared prefix has no
 * unique owner. Metadata after a reply (e.g. a tool result) follows that reply. */
export function indexPathOwners(nodes: ReadonlyMap<string, ApprovalNode>, branches: readonly SessionCatalogBranch[]): Map<string, string | null> {
  const owners = new Map<string, string | null>();
  for (const branch of branches) {
    if (!branch.leafId) continue;
    for (let id: string | null = branch.leafId; id; id = nodes.get(id)?.parentId ?? null) {
      const previous = owners.get(id);
      if (previous === null || previous === branch.leafId) break;
      owners.set(id, previous === undefined ? branch.leafId : null);
    }
  }
  for (const [id, node] of nodes) {
    if (!node.visible && !owners.has(id) && node.parentId) owners.set(id, owners.get(node.parentId) ?? null);
  }
  return owners;
}

interface ConsideredFile {
  workspace?: string | undefined;
  nodes?: ReadonlyMap<string, ApprovalNode> | undefined;
  pathOwners?: Map<string, string | null>;
  file?: string | undefined;
  parentFile?: string | undefined;
  branchOf?: string | undefined;
  forkPointId?: string | undefined;
  firstPrompt?: string | undefined;
  entry?: SessionCatalogEntry;
  note?: SessionCatalogDiagnosticCode;
}

/** Sidebar projects each scan the same global tree; a bounded pool keeps one scan fast without flooding the FS. */
const SCAN_CONCURRENCY = 24;
const HEADER_CACHE_MAX = 8_192;
const UNTITLED_ACTIVE_WINDOW_MS = 15_000;
const EMPTY_HEADER_RECHECK_MS = 2_000;

interface CachedHeader {
  readonly mtimeMs: number;
  readonly ctimeMs: number;
  readonly size: number;
  readonly checkedAtMs: number;
  readonly header: ParsedHeader | undefined;
}

/**
 * Parsed headers survive across scans (one per sidebar project, plus refreshes)
 * and are reused while the file's mtime and size are unchanged. Workspace
 * filtering happens after this, so the cache is workspace-independent.
 */
const headerCache = new Map<string, CachedHeader>();

async function cachedSessionHeader(
  file: string,
  metadata: { readonly mtimeMs: number; readonly ctimeMs: number; readonly size: number },
  byteLimit: number,
  maxSessionBytes: number,
): Promise<ParsedHeader | undefined> {
  const key = `${byteLimit}:${maxSessionBytes}:${file}`;
  const hit = headerCache.get(key);
  const nowMs = Date.now();
  // The first title overwrites a fixed slot. Two writes can have the same
  // NTFS ctime even when a restored mtime makes the conversation look old.
  // Treat that slot as active briefly without reopening old slotless logs.
  const activeAt = hit?.header?.hasTitleSlot && hit.header.hasConversationMessage
    ? Math.max(metadata.ctimeMs, metadata.mtimeMs) : metadata.mtimeMs;
  const hitHasTitle = sanitizeTitle(hit?.header?.title) !== undefined;
  if (
    hit !== undefined &&
    hit.mtimeMs === metadata.mtimeMs &&
    hit.ctimeMs === metadata.ctimeMs &&
    hit.size === metadata.size &&
    (file.endsWith(".jsonl.gz") || hit.header === undefined || hitHasTitle ||
      nowMs - activeAt > UNTITLED_ACTIVE_WINDOW_MS ||
      (!hit.header.hasConversationMessage && nowMs - hit.checkedAtMs < EMPTY_HEADER_RECHECK_MS))
  ) {
    return hit.header;
  }
  let header: ParsedHeader | undefined;
  try {
    header = await readSessionHeader(file, byteLimit, maxSessionBytes);
  } catch {
    // The file vanished or became unreadable between lstat and open.
    return undefined;
  }
  if (headerCache.size >= HEADER_CACHE_MAX) headerCache.clear();
  headerCache.set(key, { mtimeMs: metadata.mtimeMs, ctimeMs: metadata.ctimeMs, size: metadata.size, checkedAtMs: nowMs, header });
  return header;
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

/**
 * Read OMP's global session pin set. Missing, malformed, or unreadable pin
 * files are intentionally treated as an empty set so history discovery never
 * becomes unavailable because of optional metadata.
 */
export async function loadPinnedSessionIds(agentDir: string): Promise<ReadonlySet<string>> {
  const pinPath = join(agentDir, SESSION_PINS_FILENAME);
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    const link = await lstat(pinPath);
    if (!link.isFile() || link.size > SESSION_PINS_MAX_BYTES) return new Set();

    // Read through one handle after checking its size, and reject growth while
    // reading. This keeps a racing/oversized file from reintroducing an
    // unbounded read through readFile().
    handle = await open(pinPath, "r");
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size > SESSION_PINS_MAX_BYTES) return new Set();
    const bytes = Buffer.alloc(metadata.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) return new Set();
      offset += bytesRead;
    }
    const { bytesRead: extraBytes } = await handle.read(Buffer.alloc(1), 0, 1, metadata.size);
    if (extraBytes !== 0) return new Set();

    const parsed: unknown = JSON.parse(bytes.toString("utf8"));
    if (!Array.isArray(parsed) || parsed.length > SESSION_PINS_MAX_ENTRIES) return new Set();
    if (
      parsed.some(
        (value) =>
          typeof value !== "string" ||
          value.length === 0 ||
          value.length > SESSION_PIN_ID_MAX_CHARS,
      )
    ) {
      return new Set();
    }
    return new Set(parsed);
  } catch {
    return new Set();
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function sameWorkspaceCwd(left: string, right: string): boolean {
  return sameWorkspacePath(left, right);
}

export function classifyOrigin(value: string | undefined): CatalogSessionOrigin {
  if (value === STUDIO_SESSION_ORIGIN) return "studio";
  if (value === undefined) return "cli";
  return "unknown";
}

export async function listCandidateFiles(
  root: string,
  note: (code: SessionCatalogDiagnosticCode) => void = () => {},
): Promise<string[]> {
  let entries: Dirent<string>[];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    note("ROOT_UNAVAILABLE");
    return [];
  }
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      note("SYMLINK_SKIPPED");
      continue;
    }
    const candidate = join(root, entry.name);
    if (entry.isFile() && entry.name.endsWith(".jsonl")) {
      files.push(candidate);
      continue;
    }
    if (!entry.isDirectory()) continue;
    let children: Dirent<string>[];
    try {
      children = await readdir(candidate, { withFileTypes: true });
    } catch {
      note("CORRUPT_SKIPPED");
      continue;
    }
    for (const child of children) {
      if (child.isSymbolicLink()) {
        note("SYMLINK_SKIPPED");
      } else if (child.isFile() && child.name.endsWith(".jsonl")) {
        files.push(join(candidate, child.name));
      }
    }
  }
  return files.sort();
}

export async function listArchivedCandidateFiles(root: string): Promise<string[]> {
  // The cold-archive tree may simply not exist yet; that is not a diagnostic.
  let entries: Dirent<string>[];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const candidate = join(root, entry.name);
    if (entry.isFile() && entry.name.endsWith(".jsonl.gz")) {
      files.push(candidate);
      continue;
    }
    if (!entry.isDirectory()) continue;
    let children: Dirent<string>[];
    try {
      children = await readdir(candidate, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const child of children) {
      if (!child.isSymbolicLink() && child.isFile() && child.name.endsWith(".jsonl.gz")) {
        files.push(join(candidate, child.name));
      }
    }
  }
  return files.sort();
}

export async function readSessionHeader(
  file: string,
  byteLimit: number,
  maxSessionBytes: number,
): Promise<ParsedHeader | undefined> {
  const text = await readSessionHeaderPrefix(file, byteLimit, maxSessionBytes);
  const header = parseCatalogPrefix(text);
  // A complete Chat header can fill the prefix and push the first message out
  // of view. Only retry a full prefix that would otherwise look like an empty chat.
  const longLimit = Math.min(MAX_SESSION_HEADER_BYTES, maxSessionBytes);
  if (header?.sessionKind === "chat" && !header.hasConversationMessage &&
      byteLimit === SESSION_HEADER_PREFIX_BYTES && byteLimit < longLimit && Buffer.byteLength(text) >= byteLimit) {
    return parseCatalogPrefix(await readSessionHeaderPrefix(file, longLimit, maxSessionBytes));
  }
  return header;
}

export function parseCatalogPrefix(text: string): ParsedHeader | undefined {
  let titleSlot: string | undefined;
  let headerTitle: string | undefined;
  let latestTitleChange: string | undefined;
  let header: Omit<ParsedHeader, "hasConversationMessage" | "title"> | undefined;
  let hasConversationMessage = false;
  const buildParsedHeader = (): ParsedHeader | undefined => {
    if (header === undefined) return undefined;
    const resolvedTitle =
      sanitizeTitle(titleSlot) ??
      sanitizeTitle(latestTitleChange) ??
      sanitizeTitle(headerTitle);
    return {
      ...header,
      hasConversationMessage,
      ...(titleSlot !== undefined && { hasTitleSlot: true }),
      ...(resolvedTitle === undefined ? {} : { title: resolvedTitle }),
    };
  };
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      // A large first message may extend beyond the bounded prefix. Its
      // discriminator is still complete at the start of OMP's JSONL record.
      if (
        /^\{\s*"type"\s*:\s*"message"\s*[,}]/u.test(line) ||
        (/^\{\s*"type"\s*:\s*"custom_message"\s*[,}]/u.test(line) && /"display"\s*:\s*true\b/u.test(line))
      ) {
        hasConversationMessage = true;
        if (header !== undefined && sanitizeTitle(titleSlot) !== undefined) return buildParsedHeader();
      }
      continue;
    }
    if (
      isRecord(value) &&
      (value.type === "message" || (value.type === "custom_message" && value.display === true))
    ) {
      hasConversationMessage = true;
      // Only short-circuit when the fixed-width title slot already carries the
      // current title; otherwise finish scanning the in-memory prefix for a
      // trailing `title` slot or `title_change` record.
      if (header !== undefined && sanitizeTitle(titleSlot) !== undefined) return buildParsedHeader();
      continue;
    }
    if (isRecord(value) && value.type === "title" && typeof value.title === "string") {
      titleSlot = value.title;
      if (header !== undefined && hasConversationMessage && sanitizeTitle(titleSlot) !== undefined) {
        return buildParsedHeader();
      }
      continue;
    }
    if (isRecord(value) && value.type === "title_change" && typeof value.title === "string") {
      latestTitleChange = value.title;
      continue;
    }
    if (!isRecord(value) || value.type !== "session" || typeof value.id !== "string" || value.id.length === 0) continue;
    headerTitle = typeof value.title === "string" ? value.title : undefined;
    const fork = value.continuationOf === undefined && (value.forkTrigger !== "linked" || isRecord(value.forkBaseline));
    const forkedFrom = fork ? sessionIdFromReference(value.parentSession) : undefined;
    header = {
      id: value.id,
      ...(fork && typeof value.parentSession === "string" && { parentFile: value.parentSession }),
      ...(fork && typeof value.branchOf === "string" && { branchOf: value.branchOf }),
      ...(fork && typeof value.forkedAt === "string" && { forkPointId: value.forkedAt }),
      ...(value.studioSessionKind === "chat" ? { sessionKind: "chat" } : {}),
      ...(typeof value.timestamp === "string" ? { timestamp: value.timestamp } : {}),
      ...(typeof value.studioOrigin === "string" ? { studioOrigin: value.studioOrigin } : {}),
      ...(typeof value.cwd === "string" && value.cwd.length > 0 ? { cwd: value.cwd } : {}),
      ...(forkedFrom === undefined || forkedFrom === value.id ? {} : { forkedFromSessionId: forkedFrom }),
    };
    if (hasConversationMessage && sanitizeTitle(titleSlot) !== undefined) return buildParsedHeader();
  }
  return buildParsedHeader();
}

export interface ApprovalNode {
  visible?: boolean;
  prompt?: string;
  at?: string;
  parentId: string | null;
  request?: { toolCallId: string; parentToolCallId?: string };
  resolved?: string;
  result?: string;
  /** Tail outcome for `type === "message"` entries along the active branch. */
  messageOutcome?: "error" | "other";
}

export interface IncrementalActivityState {
  passedForkPoint: boolean;
  branches?: SessionCatalogBranch[];
  firstPrompt?: string;
  bytes: number;
  size: number;
  mtimeMs: number;
  ino: string;
  nodes: Map<string, ApprovalNode>;
  leaf: string | null;
  lastSelfSelected: string | null;
  waiting: boolean;
  lastTurnError: boolean;
  lastActivityAt?: string;
}

interface ApprovalScan {
  passedForkPoint: boolean;
  branches?: SessionCatalogBranch[];
  firstPrompt?: string;
  bytes: number;
  size: number;
  mtime: number;
  ino: number;
  nodes: Map<string, ApprovalNode>;
  leaf: string | null;
  lastSelfSelected: string | null;
  waiting: boolean;
  lastTurnError: boolean;
  lastActivityAt?: string;
}
const approvalCache = new Map<string, ApprovalScan>();

export function branchWaitingForApproval(nodes: ReadonlyMap<string, ApprovalNode>, leaf: string | null): boolean {
  const resolved = new Set<string>();
  const results = new Set<string>();
  const seen = new Set<string>();
  for (let id = leaf; id !== null && !seen.has(id);) {
    seen.add(id);
    const row = nodes.get(id);
    if (!row) break;
    if (row.resolved) resolved.add(row.resolved);
    if (row.result) results.add(row.result);
    if (row.request && !resolved.has(row.request.toolCallId) && !results.has(row.request.toolCallId) &&
        (!row.request.parentToolCallId || !results.has(row.request.parentToolCallId))) return true;
    id = row.parentId;
  }
  return false;
}

export function branchLastTurnError(nodes: ReadonlyMap<string, ApprovalNode>, leaf: string | null): boolean {
  const seen = new Set<string>();
  for (let id = leaf; id !== null && !seen.has(id);) {
    seen.add(id);
    const row = nodes.get(id);
    if (!row) break;
    if (row.messageOutcome !== undefined) return row.messageOutcome === "error";
    id = row.parentId;
  }
  return false;
}

export function scanBranches(nodes: ReadonlyMap<string, ApprovalNode>, activeLeafId: string | null): SessionCatalogBranch[] {
  const nearest = new Map<string, string | null>();
  const ends = new Set<string>();
  const visibleParent = new Map<string, string | null>();
  const children = new Map<string, number>();
  for (const [id, row] of nodes) {
    const parent = row.parentId && (nearest.get(row.parentId) ?? null);
    nearest.set(id, row.visible ? id : parent);
    if (!row.visible) continue;
    visibleParent.set(id, parent);
    ends.add(id);
    if (parent) {
      ends.delete(parent);
      children.set(parent, (children.get(parent) ?? 0) + 1);
    }
  }
  const active = activeLeafId && nearest.get(activeLeafId);
  if (active) ends.add(active);
  if (ends.size < 2) return [];
  return [...ends].map(leafId => {
    let firstPrompt = "";
    const seen = new Set<string>();
    for (let id: string | null = leafId; id && !seen.has(id); ) {
      seen.add(id);
      const row = nodes.get(id)!;
      if (row.prompt) firstPrompt = row.prompt;
      const parent: string | null = visibleParent.get(id) ?? null;
      if (parent && (children.get(parent) ?? 0) > 1) break;
      id = parent;
    }
    return { branchId: leafId, leafId, depth: 1, firstPrompt, lastActiveAt: nodes.get(leafId)!.at ?? "", isActive: leafId === active };
  });
}

/** Read appended approval records once; polling a growing transcript must not replay its whole body. */
async function readSessionActivity(file: string, { size, mtimeMs: mtime, ino }: { size: number; mtimeMs: number; ino: number }, forkPointId?: string): Promise<Pick<ApprovalScan, "waiting" | "lastTurnError" | "lastActivityAt" | "branches" | "firstPrompt" | "nodes">> {
  // A rewind atomically replaces the journal. Usage and cursor records can make it larger than before.
  const prior = approvalCache.get(file);
  const cached = prior?.ino === ino ? prior : undefined;
  if (cached?.size === size && cached.mtime === mtime) return cached;
  const append = cached !== undefined && size > cached.size;
  const nodes = new Map(append ? cached.nodes : []);
  let leaf = append ? cached.leaf : null;
  let lastSelfSelected = append ? cached.lastSelfSelected : null;
  let bytes = append ? cached.bytes : 0;
  let lastActivityAt = append ? cached.lastActivityAt : undefined;
  let firstPrompt = append ? cached.firstPrompt : undefined;
  let passedForkPoint = append ? cached.passedForkPoint : forkPointId === undefined;
  if (size === 0) return { waiting: false, lastTurnError: false, nodes };
  const input = createReadStream(file, { start: bytes, end: size - 1 });
  let parts: Buffer[] = [];
  let partBytes = 0;
  try {
    for await (const chunk of input) {
      const buffer = chunk as Buffer;
      let start = 0;
      for (let end = buffer.indexOf(10); end >= 0; end = buffer.indexOf(10, start)) {
        const tail = buffer.subarray(start, end);
        const line = (parts.length ? Buffer.concat([...parts, tail], partBytes + tail.length) : tail).toString("utf8");
        bytes += partBytes + tail.length + 1;
        parts = []; partBytes = 0;
        start = end + 1;
        let row: unknown;
        try { row = JSON.parse(line); } catch { continue; }
        if (!isRecord(row)) continue;
        if (row.type === "message" || (row.type === "custom_message" && row.display === true)) {
          const time = normalizeTimestamp(typeof row.timestamp === "string" ? row.timestamp : undefined);
          if (time && (!lastActivityAt || time > lastActivityAt)) lastActivityAt = time;
        }
        if (row.type === "session" || row.type === "title" || typeof row.id !== "string") continue;
        const node: ApprovalNode = { parentId: typeof row.parentId === "string" ? row.parentId : null };
        if (row.type === "custom" && isRecord(row.data) && typeof row.data.toolCallId === "string") {
          if (row.customType === "tool_approval_requested") node.request = { toolCallId: row.data.toolCallId, ...(typeof row.data.parentToolCallId === "string" ? { parentToolCallId: row.data.parentToolCallId } : {}) };
          else if (row.customType === "tool_approval_resolved") node.resolved = row.data.toolCallId;
        } else if (row.type === "message" && isRecord(row.message)) {
          node.messageOutcome = row.message.role === "assistant" && row.message.stopReason === "error" ? "error" : "other";
          if (row.message.role === "toolResult" && typeof row.message.toolCallId === "string") {
            node.result = row.message.toolCallId;
          }
        }
        if (isRecord(row.message) && (row.message.role === "user" || row.message.role === "assistant")) {
          // Recovery can continue from the failed reply's parent after compaction.
          // A discarded, empty attempt is still an outcome, not a second conversation.
          const { role, stopReason, content } = row.message;
          const discarded = role === "assistant" && (stopReason === "error" || stopReason === "aborted");
          node.visible = !discarded || (typeof content === "string" ? !!content.trim() :
            Array.isArray(content) && content.some(part => isRecord(part) && (
              part.type === "toolCall" || part.type === "image" ||
              (part.type === "text" && typeof part.text === "string" && !!part.text.trim()) ||
              (part.type === "thinking" && typeof part.thinking === "string" && !!part.thinking.trim())
            )));
          const time = normalizeTimestamp(typeof row.timestamp === "string" ? row.timestamp : undefined);
          if (time) node.at = time;
          if (role === "user") {
            const text = typeof content === "string" ? content : Array.isArray(content)
              ? content.find(part => isRecord(part) && part.type === "text" && typeof part.text === "string" && part.text.trim())?.text
              : undefined;
            const prompt = typeof text === "string" ? sanitizeTitle(text.trimStart()) : undefined;
            if (prompt) { node.prompt = prompt; if (passedForkPoint) firstPrompt ??= prompt; }
          }
        }
        if (row.id === forkPointId) passedForkPoint = true;
        nodes.set(row.id, node);
        leaf = row.activeLeafId === null ? null : typeof row.activeLeafId === "string" ? row.activeLeafId : row.id;
        if (leaf === row.id) lastSelfSelected = row.id;
      }
      if (start < buffer.length) { const remaining = buffer.subarray(start); parts.push(remaining); partBytes += remaining.length; }
    }
  } finally { input.destroy(); }
  if (leaf !== null && !nodes.has(leaf)) leaf = lastSelfSelected;
  const waiting = branchWaitingForApproval(nodes, leaf);
  const lastTurnError = branchLastTurnError(nodes, leaf);
  if (approvalCache.size >= HEADER_CACHE_MAX) approvalCache.clear();
  const branches = scanBranches(nodes, leaf);
  const scan = { passedForkPoint, ...(branches.length && { branches }), ...(firstPrompt && { firstPrompt }), bytes, size, mtime, ino, nodes, leaf, lastSelfSelected, waiting, lastTurnError, ...(lastActivityAt && { lastActivityAt }) };
  approvalCache.set(file, scan);
  return scan;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * OMP writes `parentSession` as either the parent's id (CLI forks) or its
 * `<timestamp>_<id>.jsonl` file (Studio forks). Only the id leaves the Host.
 */
function sessionIdFromReference(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.slice(Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\")) + 1).replace(/\.jsonl(?:\.gz)?$/u, "");
  const id = name.slice(name.lastIndexOf("_") + 1);
  return /^[A-Za-z0-9-]{1,128}$/u.test(id) ? id : undefined;
}

/**
 * Incremental activity scanner parameterized by external cache state and lossless
 * string `ino` (NTFS 64-bit inodes exceed `Number.MAX_SAFE_INTEGER`).
 */
export async function scanSessionActivityIncremental(
  file: string,
  stat: { readonly size: number; readonly mtimeMs: number; readonly ino: string },
  prior: IncrementalActivityState | undefined,
  forkPointId?: string,
): Promise<IncrementalActivityState> {
  const { size, mtimeMs, ino } = stat;
  const cached = prior !== undefined && prior.ino === ino ? prior : undefined;
  if (cached !== undefined && cached.size === size && cached.mtimeMs === mtimeMs) return cached;
  const append = cached !== undefined && size > cached.size;
  const nodes = new Map(append ? cached.nodes : []);
  let leaf = append ? cached.leaf : null;
  let lastSelfSelected = append ? cached.lastSelfSelected : null;
  let bytes = append ? cached.bytes : 0;
  let lastActivityAt = append ? cached.lastActivityAt : undefined;
  let firstPrompt = append ? cached.firstPrompt : undefined;
  let passedForkPoint = append ? cached.passedForkPoint : forkPointId === undefined;
  if (size === 0) {
    return {
      passedForkPoint,
      bytes: 0,
      size: 0,
      mtimeMs,
      ino,
      nodes,
      leaf: null,
      lastSelfSelected: null,
      waiting: false,
      lastTurnError: false,
    };
  }
  const input = createReadStream(file, { start: bytes, end: size - 1 });
  let parts: Buffer[] = [];
  let partBytes = 0;
  try {
    for await (const chunk of input) {
      const buffer = chunk as Buffer;
      let start = 0;
      for (let end = buffer.indexOf(10); end >= 0; end = buffer.indexOf(10, start)) {
        const tail = buffer.subarray(start, end);
        const line = (parts.length ? Buffer.concat([...parts, tail], partBytes + tail.length) : tail).toString("utf8");
        bytes += partBytes + tail.length + 1;
        parts = [];
        partBytes = 0;
        start = end + 1;
        let row: unknown;
        try { row = JSON.parse(line); } catch { continue; }
        if (!isRecord(row)) continue;
        if (row.type === "message" || (row.type === "custom_message" && row.display === true)) {
          const time = normalizeTimestamp(typeof row.timestamp === "string" ? row.timestamp : undefined);
          if (time && (!lastActivityAt || time > lastActivityAt)) lastActivityAt = time;
        }
        if (row.type === "session" || row.type === "title" || typeof row.id !== "string") continue;
        const node: ApprovalNode = { parentId: typeof row.parentId === "string" ? row.parentId : null };
        if (row.type === "custom" && isRecord(row.data) && typeof row.data.toolCallId === "string") {
          if (row.customType === "tool_approval_requested") {
            node.request = {
              toolCallId: row.data.toolCallId,
              ...(typeof row.data.parentToolCallId === "string" ? { parentToolCallId: row.data.parentToolCallId } : {}),
            };
          } else if (row.customType === "tool_approval_resolved") {
            node.resolved = row.data.toolCallId;
          }
        } else if (row.type === "message" && isRecord(row.message)) {
          node.messageOutcome = row.message.role === "assistant" && row.message.stopReason === "error" ? "error" : "other";
          if (row.message.role === "toolResult" && typeof row.message.toolCallId === "string") {
            node.result = row.message.toolCallId;
          }
        }
        if (isRecord(row.message) && (row.message.role === "user" || row.message.role === "assistant")) {
          const { role, stopReason, content } = row.message;
          const discarded = role === "assistant" && (stopReason === "error" || stopReason === "aborted");
          node.visible = !discarded || (typeof content === "string" ? !!content.trim() :
            Array.isArray(content) && content.some(part => isRecord(part) && (
              part.type === "toolCall" || part.type === "image" ||
              (part.type === "text" && typeof part.text === "string" && !!part.text.trim()) ||
              (part.type === "thinking" && typeof part.thinking === "string" && !!part.thinking.trim())
            )));
          const time = normalizeTimestamp(typeof row.timestamp === "string" ? row.timestamp : undefined);
          if (time) node.at = time;
          if (role === "user") {
            const text = typeof content === "string" ? content : Array.isArray(content)
              ? content.find(part => isRecord(part) && part.type === "text" && typeof part.text === "string" && part.text.trim())?.text
              : undefined;
            const prompt = typeof text === "string" ? sanitizeTitle(text.trimStart()) : undefined;
            if (prompt) {
              node.prompt = prompt;
              if (passedForkPoint) firstPrompt ??= prompt;
            }
          }
        }
        if (row.id === forkPointId) passedForkPoint = true;
        nodes.set(row.id, node);
        leaf = row.activeLeafId === null ? null : typeof row.activeLeafId === "string" ? row.activeLeafId : row.id;
        if (leaf === row.id) lastSelfSelected = row.id;
      }
      if (start < buffer.length) {
        const remaining = buffer.subarray(start);
        parts.push(remaining);
        partBytes += remaining.length;
      }
    }
  } finally {
    input.destroy();
  }
  if (leaf !== null && !nodes.has(leaf)) leaf = lastSelfSelected;
  const waiting = branchWaitingForApproval(nodes, leaf);
  const lastTurnError = branchLastTurnError(nodes, leaf);
  const branches = scanBranches(nodes, leaf);
  return {
    passedForkPoint,
    ...(branches.length ? { branches } : {}),
    ...(firstPrompt ? { firstPrompt } : {}),
    bytes,
    size,
    mtimeMs,
    ino,
    nodes,
    leaf,
    lastSelfSelected,
    waiting,
    lastTurnError,
    ...(lastActivityAt ? { lastActivityAt } : {}),
  };
}

export function sanitizeTitle(value: string | undefined): string | undefined {
  const title = value?.split(/\r?\n/u)[0]?.replace(/[\x00-\x1f\x7f]/gu, "").trim();
  return title === undefined || title.length === 0 ? undefined : title.slice(0, 240);
}

export function normalizeTimestamp(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}
