import { createHash, randomBytes } from "node:crypto";
import { watch, type FSWatcher } from "node:fs";
import { lstat, mkdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import type {
  ClientError,
  CommandRequestId,
  GitBranchListReadModel,
  GitBranchRecord,
  GitCommitChangesReadModel,
  GitCommitDiffReadModel,
  GitDiffReadModel,
  GitExecuteInput,
  GitFileChange,
  GitFileState,
  GitLogListReadModel,
  GitOperation,
  GitOperationResult,
  GitRemoteListReadModel,
  GitRemoteRecord,
  GitRepositoryId,
  GitRepositoryReadModel,
  GitToolchainReadModel,
  GitWorktreeId,
  GitWorktreeListReadModel,
  GitWorktreeRecord,
  OperationProgress,
  WorkspaceId,
} from "@omp-studio/client-contract";
import type { HostGitService } from "@omp-studio/host-client-api";
import type { StoredWorkspace, WorkspaceRegistry } from "@omp-studio/studio-host";

import { GitWriteQueue, HostProcessError, HostProcessRunner } from "./git-process.js";
import { LOG_PRETTY_FORMAT, parseLogRecords, parseNameStatus, sanitizeLogText } from "./git-log.js";
import { cloneIntoDirectory } from "./git-clone-into.js"; // [fork-seam] fork 自有，见 doc/fork-seams.md

const DIFF_LIMIT = 2 * 1024 * 1024;
const READ_TIMEOUT = 60_000;
const WRITE_TIMEOUT = 60_000;
const NETWORK_TIMEOUT = 120_000;
// `git diff` requires a committish; unborn repositories diff against the empty tree.
const EMPTY_TREE_OID = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const UNTRACKED_STAT_FILE_LIMIT = 200;
const UNTRACKED_STAT_SIZE_LIMIT = 1024 * 1024;
const IDENTITY_CACHE_LIMIT = 16;
// External-change watcher: coalesce bursts, and stay quiet while our own
// commands (which already emit reason:"command" events) touch .git.
const EXTERNAL_DEBOUNCE_MS = 400;
const EXTERNAL_SUPPRESS_AFTER_COMMAND_MS = 2_000;
// `git switch` blocked by local changes: the ClientError message is this
// marker line followed by one repository-relative path per line, so the
// Renderer can offer a commit prompt instead of a raw stderr dump.
const SWITCH_BLOCKED_HEADER = "Local changes would be overwritten by checkout";
const SWITCH_BLOCKED_FILE_LIMIT = 500;

interface RepositoryIdentity {
  readonly cwd: string;
  readonly topLevel: string;
  readonly workspacePrefix: string;
  readonly commonDir: string;
  readonly gitDir: string;
  readonly repositoryId: GitRepositoryId;
  readonly worktreeId: GitWorktreeId;
}

/** [fork-seam] fork 自有：一次操作落在哪个仓库。`repositoryPath` 缺省就是工作区根目录那个仓库，见 doc/fork-seams.md「上游接缝（多仓库）」。 */
type RepositoryScope = { readonly workspaceId: WorkspaceId; readonly repositoryPath?: string };

/** Per-workspace external-change watch state. Working-tree edits are not covered. */
interface RepositoryWatchEntry {
  readonly gitDir: string;
  readonly commonDir: string;
  readonly handles: Set<FSWatcher>;
  timer: NodeJS.Timeout | undefined;
}

interface GitPreferencesFile {
  readonly version: 1;
  readonly worktreeRoots: Readonly<Record<string, string>>;
}

interface GitServiceOptions {
  readonly registry: WorkspaceRegistry;
  readonly pickDirectory: () => Promise<string | undefined>;
  readonly preferencesPath: string;
  readonly runner?: HostProcessRunner;
  readonly queue?: GitWriteQueue;
}

function clientError(code: ClientError["code"], message: string): ClientError {
  return { code, message };
}

function opaqueId(prefix: string, value: string): string {
  return `${prefix}_${createHash("sha256").update(value).digest("hex").slice(0, 24)}`;
}

function trimLine(value: string): string {
  return value.replace(/[\r\n]+$/u, "");
}

function normalizeRelativePath(value: string): string {
  const normalized = value.replaceAll("\\", "/").replace(/^\.\//u, "");
  if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:\//u.test(normalized)) {
    throw clientError("INVALID_ARGUMENT", "Git path must be repository-relative");
  }
  const parts = normalized.split("/");
  if (parts.some((part) => part.length === 0 || part === "." || part === "..")) {
    throw clientError("INVALID_ARGUMENT", "Git path escapes the repository");
  }
  return parts.join("/");
}

/** File operations accept filenames, not Git wildcard or magic expressions. */
function literalPathspec(path: string): string {
  return `:(literal)${path}`;
}

function workspacePrefix(workspace: string, topLevel: string): string {
  const prefix = relative(topLevel, workspace);
  return prefix ? normalizeRelativePath(prefix) : "";
}

function assertRef(value: string): string {
  if (!value || value.startsWith("-") || /[\0\r\n]/u.test(value)) {
    throw clientError("INVALID_ARGUMENT", "Invalid Git ref");
  }
  return value;
}

/** Remote URLs are positional git args: refuse option-looking or `ext::` values. */
function assertRemoteUrl(value: string): string {
  if (!value || value.startsWith("-") || /^ext::/iu.test(value) || /[\0\r\n]/u.test(value)) {
    throw clientError("INVALID_ARGUMENT", "Invalid Git remote URL");
  }
  return value;
}

/**
 * Extract the conflicting paths from a `git switch` refusal, or undefined when
 * the failure is something else. Git prints the file list with tab-indented
 * lines between an "would be overwritten by checkout" header and the "Please
 * commit your changes ..." footer.
 */
function switchBlockedFiles(stderr: string): string[] | undefined {
  if (!/would be overwritten by checkout/iu.test(stderr)) return undefined;
  const files: string[] = [];
  let collecting = false;
  for (const line of stderr.split(/\r?\n/u)) {
    if (collecting) {
      const file = line.startsWith("\t") || line.startsWith("  ") ? line.trim() : "";
      if (file) {
        if (files.length < SWITCH_BLOCKED_FILE_LIMIT) files.push(file);
        continue;
      }
      collecting = false;
      continue;
    }
    if (/error:.*would be overwritten by checkout/iu.test(line)) collecting = true;
  }
  // Header matched but nothing parsed: fall back to the raw error rather than
  // opening a commit prompt with an empty file list.
  return files.length > 0 ? files : undefined;
}

/** Line count of a non-binary buffer without UTF-8 string/array allocation. */
function countBufferLines(buffer: Buffer): number | undefined {
  if (buffer.includes(0)) return undefined;
  if (buffer.length === 0) return 0;
  let newlines = 0;
  let pos = -1;
  while ((pos = buffer.indexOf(10, pos + 1)) !== -1) newlines += 1;
  return buffer[buffer.length - 1] === 10 ? newlines : newlines + 1;
}

/** Line count of an untracked text file inside the worktree, or undefined. */
async function countUntrackedLines(identity: RepositoryIdentity, path: string): Promise<number | undefined> {
  const target = resolve(identity.topLevel, ...path.split("/"));
  const escaped = relative(identity.topLevel, target);
  if (escaped === ".." || escaped.startsWith(`..${sep}`)) return undefined;
  try {
    const stat = await lstat(target);
    if (!stat.isFile() || stat.size > UNTRACKED_STAT_SIZE_LIMIT) return undefined;
    if (stat.size === 0) return 0;
    return countBufferLines(await readFile(target));
  } catch {
    return undefined;
  }
}

function sanitizeDirectoryName(value: string): string {
  const slug = value.trim().replace(/[^A-Za-z0-9._-]+/gu, "-").replace(/^-+|-+$/gu, "");
  if (!slug || slug === "." || slug === "..") throw clientError("INVALID_ARGUMENT", "Invalid directory name");
  return slug.slice(0, 120);
}

function resolveGitPath(cwd: string, raw: string): string {
  const value = trimLine(raw);
  return isAbsolute(value) ? resolve(value) : resolve(cwd, value);
}

async function canonicalPath(path: string): Promise<string> {
  try { return await realpath(path); } catch { return resolve(path); }
}

function displayError(error: unknown, cwd?: string): ClientError {
  if (error !== null && typeof error === "object" && "code" in error && "message" in error) {
    const shaped = error as ClientError;
    if (typeof shaped.code === "string" && typeof shaped.message === "string") return shaped;
  }
  const raw = error instanceof Error ? error.message : "Git operation failed";
  if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT" || /spawn git ENOENT/iu.test(raw)) {
    return clientError("CAPABILITY_UNAVAILABLE", "Git is not installed or is not available on PATH");
  }
  if (error instanceof HostProcessError && error.kind === "unavailable") {
    return clientError("CAPABILITY_UNAVAILABLE", error.message);
  }
  if (error instanceof HostProcessError && error.kind === "cancelled") {
    return clientError("UNAVAILABLE", "Operation cancelled");
  }
  if (error instanceof HostProcessError && error.kind === "timeout") {
    return clientError("UNAVAILABLE", "Git operation timed out");
  }
  const withoutCwd = cwd === undefined ? raw : raw.replaceAll(cwd, "[workspace]").replaceAll(cwd.replaceAll("\\", "/"), "[workspace]");
  const redacted = withoutCwd
    .replace(/https?:\/\/[^\s/@]+@/giu, "https://[redacted]@")
    .replace(/\b(?:gh[opusr]_|github_pat_)[A-Za-z0-9_]+\b/gu, "[redacted]")
    .replace(/\b[A-Za-z]:[\\/][^\s'"<>]+/gu, "[path]")
    .replace(/(?:\/Users|\/home|\/mnt|\/tmp|\/var|\/private|\/Volumes)\/[^\s'"<>]+/gu, "[path]");
  if (/authentication failed|could not read username|permission denied \(publickey\)|not logged/iu.test(redacted)) {
    return clientError("CAPABILITY_UNAVAILABLE", "Git authentication is required; sign in with the system credential manager or GitHub CLI");
  }
  if (/not a git repository/iu.test(redacted)) return clientError("INVALID_ARGUMENT", "The selected workspace is not a Git repository");
  if (/conflict|would be overwritten|local changes|index\.lock/iu.test(redacted)) return clientError("INVALID_ARGUMENT", redacted.slice(-2_000));
  return clientError("INTERNAL_ERROR", redacted.slice(-2_000));
}

function stateFor(code: string): GitFileState {
  switch (code) {
    case ".": return "unmodified";
    case "M": return "modified";
    case "A": return "added";
    case "D": return "deleted";
    case "R": return "renamed";
    case "C": return "copied";
    case "U": return "conflicted";
    case "?": return "untracked";
    default: return "modified";
  }
}

function splitStatusFields(record: string, fixed: number): { fields: string[]; path: string } {
  const fields: string[] = [];
  let rest = record;
  for (let index = 0; index < fixed; index += 1) {
    const boundary = rest.indexOf(" ");
    if (boundary < 0) return { fields, path: "" };
    fields.push(rest.slice(0, boundary));
    rest = rest.slice(boundary + 1);
  }
  return { fields, path: rest };
}

function parseStatus(stdout: string): {
  branch?: string;
  headOid?: string;
  detached: boolean;
  unborn: boolean;
  upstream?: string;
  ahead: number;
  behind: number;
  stashCount: number;
  changes: GitFileChange[];
} {
  const records = stdout.split("\0");
  let branch: string | undefined;
  let headOid: string | undefined;
  let detached = false;
  let unborn = false;
  let upstream: string | undefined;
  let ahead = 0;
  let behind = 0;
  let stashCount = 0;
  const changes: GitFileChange[] = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]!;
    if (!record) continue;
    if (record.startsWith("# branch.oid ")) {
      const oid = record.slice(13);
      unborn = oid === "(initial)";
      if (!unborn) headOid = oid;
      continue;
    }
    if (record.startsWith("# branch.head ")) {
      const value = record.slice(14);
      detached = value === "(detached)";
      if (!detached) branch = value;
      continue;
    }
    if (record.startsWith("# branch.upstream ")) { upstream = record.slice(18); continue; }
    if (record.startsWith("# branch.ab ")) {
      const match = /^# branch\.ab \+(\d+) -(\d+)$/u.exec(record);
      if (match) { ahead = Number(match[1]); behind = Number(match[2]); }
      continue;
    }
    if (record.startsWith("# stash ")) { stashCount = Number(record.slice(8)) || 0; continue; }
    if (record.startsWith("? ")) {
      changes.push({ path: normalizeRelativePath(record.slice(2)), index: "unmodified", worktree: "untracked", conflicted: false });
      continue;
    }
    if (record.startsWith("1 ")) {
      const parsed = splitStatusFields(record, 8);
      const xy = parsed.fields[1] ?? "..";
      changes.push({ path: normalizeRelativePath(parsed.path), index: stateFor(xy[0] ?? "."), worktree: stateFor(xy[1] ?? "."), conflicted: xy.includes("U") });
      continue;
    }
    if (record.startsWith("2 ")) {
      const parsed = splitStatusFields(record, 9);
      const xy = parsed.fields[1] ?? "..";
      const originalPath = records[index + 1];
      if (originalPath !== undefined) index += 1;
      changes.push({
        path: normalizeRelativePath(parsed.path),
        ...(originalPath ? { originalPath: normalizeRelativePath(originalPath) } : {}),
        index: stateFor(xy[0] ?? "."),
        worktree: stateFor(xy[1] ?? "."),
        conflicted: xy.includes("U"),
      });
      continue;
    }
    if (record.startsWith("u ")) {
      const parsed = splitStatusFields(record, 10);
      changes.push({ path: normalizeRelativePath(parsed.path), index: "conflicted", worktree: "conflicted", conflicted: true });
    }
  }
  return {
    ...(branch === undefined ? {} : { branch }),
    ...(headOid === undefined ? {} : { headOid }),
    detached,
    unborn,
    ...(upstream === undefined ? {} : { upstream }),
    ahead,
    behind,
    stashCount,
    changes,
  };
}

function safeRemoteUrl(raw: string): { display: string; host?: string; repository?: string } {
  const value = trimLine(raw);
  const scp = /^(?:[^@\s]+@)?([^:\s]+):(.+)$/u.exec(value);
  if (scp && !value.includes("://") && !/^[A-Za-z]:/u.test(value)) {
    const path = scp[2]!.replace(/\.git$/u, "");
    return { display: `ssh://${scp[1]}/${path}`, ...(scp[1] === undefined ? {} : { host: scp[1] }), repository: path };
  }
  try {
    const url = new URL(value);
    if (!url.hostname || (url.protocol !== "https:" && url.protocol !== "http:" && url.protocol !== "ssh:" && url.protocol !== "git:")) {
      return { display: "[local repository]" };
    }
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    const repository = url.pathname.replace(/^\//u, "").replace(/\.git$/u, "");
    return { display: url.toString().replace(/\/$/u, ""), host: url.hostname, repository };
  } catch {
    return { display: "[local repository]" };
  }
}

class GitPreferencesStore {
  #loaded = false;
  #roots: Record<string, string> = {};
  constructor(readonly path: string) {}

  async get(repositoryId: GitRepositoryId): Promise<string | undefined> {
    await this.#load();
    return this.#roots[repositoryId];
  }

  async set(repositoryId: GitRepositoryId, root: string): Promise<void> {
    await this.#load();
    this.#roots[repositoryId] = root;
    await mkdir(dirname(this.path), { recursive: true });
    const temporary = `${this.path}.${randomBytes(6).toString("hex")}.tmp`;
    const value: GitPreferencesFile = { version: 1, worktreeRoots: this.#roots };
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    await rename(temporary, this.path);
  }

  async #load(): Promise<void> {
    if (this.#loaded) return;
    this.#loaded = true;
    try {
      const parsed = JSON.parse(await readFile(this.path, "utf8")) as Partial<GitPreferencesFile>;
      if (parsed.version === 1 && parsed.worktreeRoots !== null && typeof parsed.worktreeRoots === "object") {
        this.#roots = Object.fromEntries(Object.entries(parsed.worktreeRoots).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

export class DesktopGitService implements HostGitService {
  readonly #repositoryReads = new Map<WorkspaceId, Promise<GitRepositoryReadModel>>();
  readonly #summaryReads = new Map<WorkspaceId, Promise<import("@omp-studio/client-contract").QueryResult<"git.repository.summary">>>();
  readonly #identities = new Map<WorkspaceId, { cwd: string; expires: number; read: Promise<RepositoryIdentity> }>();
  readonly #statuses = new Map<WorkspaceId, Promise<{ identity: RepositoryIdentity; stdout: string; parsed: ReturnType<typeof parseStatus> }>>();
  readonly #runner: HostProcessRunner;
  readonly #queue: GitWriteQueue;
  readonly #preferences: GitPreferencesStore;
  readonly #externalListeners = new Set<(change: { workspaceId: WorkspaceId }) => void>();
  readonly #repoWatches = new Map<WorkspaceId, RepositoryWatchEntry>();
  readonly #externalSuppressUntil = new Map<WorkspaceId, number>();

  constructor(readonly options: GitServiceOptions) {
    this.#runner = options.runner ?? new HostProcessRunner();
    this.#queue = options.queue ?? new GitWriteQueue();
    this.#preferences = new GitPreferencesStore(options.preferencesPath);
  }

  onProgress(listener: (progress: OperationProgress) => void): () => void {
    return this.#runner.onProgress((progress) => { if (progress.domain === "git") listener(progress); });
  }
  cancelAll(): void { this.#runner.cancelAll(); }

  onExternalRepositoryChange(listener: (change: { workspaceId: WorkspaceId }) => void): () => void {
    this.#externalListeners.add(listener);
    return () => { this.#externalListeners.delete(listener); };
  }

  dispose(): void {
    this.#identities.clear(); this.#statuses.clear(); this.#repositoryReads.clear(); this.#summaryReads.clear();
    for (const workspaceId of this.#repoWatches.keys()) this.#releaseRepositoryWatch(workspaceId);
    this.#externalSuppressUntil.clear();
  }

  #releaseRepositoryWatch(workspaceId: WorkspaceId): void {
    const entry = this.#repoWatches.get(workspaceId);
    if (entry !== undefined) {
      if (entry.timer !== undefined) clearTimeout(entry.timer);
      for (const handle of entry.handles) handle.close();
      this.#repoWatches.delete(workspaceId);
    }
    this.#externalSuppressUntil.delete(workspaceId);
  }

  /**
   * Detect repository mutations that did not go through `execute` (the agent
   * or an external tool ran git): watch the per-worktree HEAD plus the shared
   * refs so branch switches, commits and fetches surface as external change
   * notifications. Working-tree edits are deliberately not watched — the
   * agent edits files constantly and each notification makes the Renderer
   * re-read the whole repository status.
   */
  #watchRepository(workspaceId: WorkspaceId, identity: RepositoryIdentity): void {
    const existing = this.#repoWatches.get(workspaceId);
    if (existing !== undefined && existing.gitDir === identity.gitDir && existing.commonDir === identity.commonDir) return;
    if (existing !== undefined) this.#releaseRepositoryWatch(workspaceId);
    const entry: RepositoryWatchEntry = {
      gitDir: identity.gitDir,
      commonDir: identity.commonDir,
      handles: new Set(),
      timer: undefined,
    };
    const targets: Array<{ path: string; recursive: boolean }> = [
      { path: join(identity.gitDir, "HEAD"), recursive: false },
      { path: join(identity.commonDir, "packed-refs"), recursive: false },
      { path: join(identity.commonDir, "refs"), recursive: true },
    ];
    if (identity.gitDir !== identity.commonDir) targets.push({ path: join(identity.commonDir, "HEAD"), recursive: false });
    for (const target of targets) {
      const attach = (recursive: boolean): FSWatcher | undefined => {
        try {
          const handle = watch(target.path, { persistent: false, ...(recursive ? { recursive: true } : {}) }, () => this.#scheduleExternal(workspaceId));
          entry.handles.add(handle);
          handle.on("error", () => {
            handle.close();
            entry.handles.delete(handle);
          });
          return handle;
        } catch {
          return undefined;
        }
      };
      // Recursive watching is not available everywhere (older Linux); degrade
      // to a flat watch of the refs directory instead of failing outright.
      if (target.recursive && attach(true) === undefined) attach(false);
      else if (!target.recursive) attach(false);
    }
    this.#repoWatches.set(workspaceId, entry);
  }

  #scheduleExternal(workspaceId: WorkspaceId): void {
    const entry = this.#repoWatches.get(workspaceId);
    if (entry === undefined) return;
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      if ((this.#externalSuppressUntil.get(workspaceId) ?? 0) > Date.now()) return;
      for (const listener of this.#externalListeners) listener({ workspaceId });
    }, EXTERNAL_DEBOUNCE_MS);
  }

  async toolchain(): Promise<GitToolchainReadModel> {
    const probe = async (command: string) => {
      try {
        const result = await this.#runner.run({ command, args: ["--version"], readOnly: true, timeoutMs: 8_000 });
        const version = trimLine(result.stdout).split(/\r?\n/u)[0];
        return { available: true, ...(version === undefined ? {} : { version }) } as const;
      } catch (error) {
        return { available: false, unavailableReason: error instanceof Error ? error.message.slice(0, 240) : `${command} is unavailable` } as const;
      }
    };
    return { git: await probe("git"), githubCli: await probe("gh") };
  }

  #workspace(workspaceId: WorkspaceId): StoredWorkspace {
    const workspace = this.options.registry.get(workspaceId);
    if (workspace === undefined || workspace.managed === "chat") throw clientError("INVALID_ARGUMENT", "Unknown workspace id");
    return workspace;
  }

  async #git(cwd: string, args: ReadonlyArray<string>, options: { requestId?: CommandRequestId; stdin?: string; timeoutMs?: number; outputLimit?: number; readOnly?: boolean; phase?: string } = {}) {
    try {
      return await this.#runner.run({ command: "git", args, cwd, ...options, domain: "git" });
    } catch (error) {
      throw displayError(error, cwd);
    }
  }

  async #identity(workspaceId: WorkspaceId): Promise<RepositoryIdentity> {
    const cwd = this.#workspace(workspaceId).canonicalPath;
    const cached = this.#identities.get(workspaceId);
    if (cached?.cwd === cwd && cached.expires > Date.now()) {
      this.#identities.delete(workspaceId); this.#identities.set(workspaceId, cached);
      return cached.read;
    }
    const entry = { cwd, expires: Date.now() + 120_000, read: this.#readIdentity(workspaceId) };
    entry.read = entry.read.then(identity => {
      // An evicted or disposed read may finish later; it no longer owns native watchers.
      if (this.#identities.get(workspaceId) === entry) this.#watchRepository(workspaceId, identity);
      return identity;
    });
    void entry.read.catch(() => { entry.expires = Date.now() + 2000; });
    this.#identities.delete(workspaceId); this.#identities.set(workspaceId, entry);
    while (this.#identities.size > IDENTITY_CACHE_LIMIT) {
      const oldest = this.#identities.keys().next().value!;
      this.#identities.delete(oldest); this.#releaseRepositoryWatch(oldest);
    }
    return entry.read;
  }

  async #readIdentity(workspaceId: WorkspaceId): Promise<RepositoryIdentity> {
    const workspace = this.#workspace(workspaceId);
    const cwd = workspace.canonicalPath;
    const [top, common, gitDir] = await Promise.all([
      this.#git(cwd, ["rev-parse", "--show-toplevel"], { readOnly: true }),
      this.#git(cwd, ["rev-parse", "--git-common-dir"], { readOnly: true }),
      this.#git(cwd, ["rev-parse", "--git-dir"], { readOnly: true }),
    ]);
    const [topLevel, commonDir, resolvedGitDir, realWorkspace] = await Promise.all([
      canonicalPath(resolveGitPath(cwd, top.stdout)),
      canonicalPath(resolveGitPath(cwd, common.stdout)),
      canonicalPath(resolveGitPath(cwd, gitDir.stdout)),
      canonicalPath(cwd),
    ]);
    const identity: RepositoryIdentity = {
      // Status and commit paths are repository-relative even for a subdirectory workspace.
      cwd: topLevel,
      topLevel,
      workspacePrefix: workspacePrefix(realWorkspace, topLevel),
      commonDir,
      gitDir: resolvedGitDir,
      repositoryId: opaqueId("repo", commonDir) as GitRepositoryId,
      worktreeId: opaqueId("wt", topLevel) as GitWorktreeId,
    };
    return identity;
  }

  /** [fork-seam] fork 自有：工作区里别的仓库的身份。写操作和仓库读模型带 `repositoryPath` 时用它：现算，不进 `#identity` 的缓存，也不挂上游的磁盘监视；路径先经 `#assertRepositoryPath`。 */
  async #repositoryIdentity(workspaceId: WorkspaceId, repositoryPath: string): Promise<RepositoryIdentity> {
    const workspace = this.#workspace(workspaceId);
    const cwd = await this.#assertRepositoryPath(workspace.canonicalPath, repositoryPath);
    // [fork-seam] fork 自有：点名了的目录不是 Git 仓库，是调用方的错，不按「工作区不是仓库」那条路走。
    const probe = (args: string[]) => this.#git(cwd, args, { readOnly: true }).catch((): never => { throw clientError("INVALID_ARGUMENT", "repositoryPath must name a Git repository"); });
    const [top, common, gitDir] = await Promise.all([
      probe(["rev-parse", "--show-toplevel"]),
      probe(["rev-parse", "--path-format=absolute", "--git-common-dir"]),
      probe(["rev-parse", "--git-dir"]),
    ]);
    const [topLevel, commonDir, resolvedGitDir, realWorkspace] = await Promise.all([
      canonicalPath(resolveGitPath(cwd, top.stdout)),
      canonicalPath(resolveGitPath(cwd, common.stdout)),
      canonicalPath(resolveGitPath(cwd, gitDir.stdout)),
      canonicalPath(workspace.canonicalPath),
    ]);
    // 状态和提交的路径都是相对仓库顶层的。工作区根目录自己就在这个仓库的子目录里时（打开的是仓库的子目录），
    // 读模型带 workspacePrefix，和按工作区读的时候一样；仓库在工作区里面的子目录里时路径就相对它自己的顶层，不带。
    const within = relative(topLevel, realWorkspace).replaceAll("\\", "/");
    const enclosed = within !== ".." && !within.startsWith("../");
    return {
      cwd: topLevel,
      topLevel,
      workspacePrefix: enclosed ? workspacePrefix(realWorkspace, topLevel) : "",
      commonDir,
      gitDir: resolvedGitDir,
      repositoryId: opaqueId("repo", commonDir) as GitRepositoryId,
      worktreeId: opaqueId("wt", topLevel) as GitWorktreeId,
    };
  }

  /**
   * [fork-seam] fork 自有：`repositoryPath` 的校验只在这里。它必须是绝对路径、真实存在的仓库，并且是下面两种之一：
   * 在工作区根目录之内；或者是「公共目录在根目录内的仓库」登记的链接 worktree（拿 `git worktree list --porcelain` 核对，不接受任意路径）。
   * 返回规范化之后的路径。
   */
  async #assertRepositoryPath(workspaceRoot: string, repositoryPath: string): Promise<string> {
    if (!isAbsolute(repositoryPath) || repositoryPath.includes("\0")) throw clientError("INVALID_ARGUMENT", "repositoryPath must be an absolute path");
    const root = await canonicalPath(workspaceRoot);
    let target: string;
    try { target = await realpath(repositoryPath); } catch { throw clientError("INVALID_ARGUMENT", "repositoryPath does not exist"); }
    const sameOrInside = (base: string, path: string): boolean => {
      const rel = relative(base, path);
      return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
    };
    if (sameOrInside(root, target)) return target;
    let commonDir: string;
    try {
      commonDir = await canonicalPath(resolveGitPath(target, (await this.#git(target, ["rev-parse", "--path-format=absolute", "--git-common-dir"], { readOnly: true })).stdout));
    } catch {
      throw clientError("INVALID_ARGUMENT", "repositoryPath must name a Git repository inside the workspace, or a linked worktree of one");
    }
    if (!sameOrInside(root, commonDir)) throw clientError("INVALID_ARGUMENT", "repositoryPath is outside the workspace");
    const listed = await this.#git(target, ["worktree", "list", "--porcelain", "-z"], { readOnly: true });
    const roots = await Promise.all(listed.stdout.split("\0").filter(entry => entry.startsWith("worktree ")).map(entry => canonicalPath(entry.slice("worktree ".length).trim())));
    if (!roots.some(path => sameOrInside(target, path) && sameOrInside(path, target))) {
      throw clientError("INVALID_ARGUMENT", "repositoryPath is outside the workspace and is not a linked worktree of a repository in it");
    }
    return target;
  }

  async repository(input: { readonly workspaceId: WorkspaceId; readonly repositoryPath?: string }): Promise<GitRepositoryReadModel> {
    // [fork-seam] fork 自有：读工作区里别的仓库时不走按工作区号共享的缓存，见 doc/fork-seams.md「上游接缝（多仓库）」
    if (input.repositoryPath !== undefined) return this.#readRepository(input, false);
    const existing = this.#repositoryReads.get(input.workspaceId);
    if (existing) return existing;
    const read = this.#readRepository(input, true).finally(() => { if (this.#repositoryReads.get(input.workspaceId) === read) this.#repositoryReads.delete(input.workspaceId); });
    this.#repositoryReads.set(input.workspaceId, read);
    return read;
  }

  async summary(input: { readonly workspaceId: WorkspaceId }): Promise<import("@omp-studio/client-contract").QueryResult<"git.repository.summary">> {
    const existing = this.#summaryReads.get(input.workspaceId);
    if (existing) return existing;
    const read = this.#readSummary(input).finally(() => { if (this.#summaryReads.get(input.workspaceId) === read) this.#summaryReads.delete(input.workspaceId); });
    this.#summaryReads.set(input.workspaceId, read); return read;
  }

  async #readSummary(input: { readonly workspaceId: WorkspaceId }): Promise<import("@omp-studio/client-contract").QueryResult<"git.repository.summary">> {
    const workspace = this.#workspace(input.workspaceId);
    try {
      const { identity, parsed } = await this.#status(input.workspaceId, true);
      const prefix = identity.workspacePrefix;
      return { workspaceId: input.workspaceId, isRepository: true, repositoryId: identity.repositoryId,
        ...(prefix ? { workspacePrefix: prefix } : {}),
        ...(parsed.branch === undefined ? {} : { branch: parsed.branch }), ...(parsed.headOid === undefined ? {} : { headOid: parsed.headOid }),
        detached: parsed.detached, ahead: parsed.ahead, behind: parsed.behind, changedFiles: parsed.changes.length, sampledAt: new Date().toISOString() };
    } catch (error) {
      const mapped = displayError(error, workspace.canonicalPath);
      return { workspaceId: input.workspaceId, isRepository: false, detached: false, ahead: 0, behind: 0, changedFiles: 0, sampledAt: new Date().toISOString(), unavailableReason: mapped.message };
    }
  }

  #status(workspaceId: WorkspaceId, share: boolean, repositoryPath?: string) {
    // [fork-seam] fork 自有：别的仓库的读不走共享缓存，身份也现算
    const shared = share && repositoryPath === undefined;
    const existing = shared ? this.#statuses.get(workspaceId) : undefined;
    if (existing) return existing;
    const read = (repositoryPath === undefined ? this.#identity(workspaceId) : this.#repositoryIdentity(workspaceId, repositoryPath)).then(async identity => {
      const result = await this.#git(identity.cwd, ["status", "--porcelain=v2", "--branch", "--show-stash", "--untracked-files=all", "-z"], { readOnly: true, timeoutMs: READ_TIMEOUT, outputLimit: 16 * 1024 * 1024 });
      return { identity, stdout: result.stdout, parsed: parseStatus(result.stdout) };
    }).finally(() => { if (this.#statuses.get(workspaceId) === read) this.#statuses.delete(workspaceId); });
    if (shared) this.#statuses.set(workspaceId, read);
    return read;
  }

  async #readRepository(input: RepositoryScope, share = false): Promise<GitRepositoryReadModel> {
    const workspace = this.#workspace(input.workspaceId);
    try {
      const { identity, parsed, stdout } = await this.#status(input.workspaceId, share, input.repositoryPath);
      const operation = await this.#operation(identity);
      const revision = await this.#repositoryRevision(identity, stdout, parsed.changes, operation);
      const stats = await this.#uncommittedStats(identity, parsed.changes, parsed.unborn).catch(() => undefined);
      const prefix = identity.workspacePrefix;
      return {
        workspaceId: input.workspaceId,
        isRepository: true,
        repositoryId: identity.repositoryId,
        worktreeId: identity.worktreeId,
        ...(prefix ? { workspacePrefix: prefix } : {}),
        ...(parsed.branch === undefined ? {} : { branch: parsed.branch }),
        ...(parsed.headOid === undefined ? {} : { headOid: parsed.headOid }),
        detached: parsed.detached,
        unborn: parsed.unborn,
        ...(parsed.upstream === undefined ? {} : { upstream: parsed.upstream }),
        ahead: parsed.ahead,
        behind: parsed.behind,
        stashCount: parsed.stashCount,
        ...(operation === undefined ? {} : { operation }),
        changes: parsed.changes,
        ...(stats === undefined ? {} : stats),
        revision,
      };
    } catch (error) {
      const mapped = displayError(error, workspace.canonicalPath);
      // [fork-seam] fork 自有：点名了仓库目录却读不出来（路径不合法、出了允许的范围、不是仓库），照实拒绝，不说成「不是仓库」。
      if (input.repositoryPath !== undefined && mapped.code === "INVALID_ARGUMENT") throw mapped;
      if (mapped.code === "INVALID_ARGUMENT" || mapped.code === "CAPABILITY_UNAVAILABLE" || mapped.code === "UNAVAILABLE") {
        return { workspaceId: input.workspaceId, isRepository: false, detached: false, unborn: false, ahead: 0, behind: 0, stashCount: 0, changes: [], unavailableReason: mapped.message };
      }
      throw mapped;
    }
  }

  /**
   * Aggregated uncommitted line totals: tracked changes diffed against HEAD
   * (or the empty tree while unborn) plus untracked text files counted as
   * insertions. Untracked counting is bounded by file size and count; files
   * outside those bounds are skipped rather than read.
   */
  async #uncommittedStats(
    identity: RepositoryIdentity,
    changes: ReadonlyArray<GitFileChange>,
    unborn: boolean,
  ): Promise<{ insertions: number; deletions: number }> {
    let insertions = 0;
    let deletions = 0;
    const result = await this.#git(identity.cwd, ["diff", "--numstat", "--no-color", ...(unborn ? ["--cached", EMPTY_TREE_OID] : ["HEAD"])], { readOnly: true, timeoutMs: READ_TIMEOUT });
    for (const line of result.stdout.split(/\r?\n/u)) {
      if (!line) continue;
      const [added, removed] = line.split("\t");
      // Binary entries report "-"; anything unparseable is skipped.
      if (added !== "-" && removed !== "-") {
        insertions += Number(added) || 0;
        deletions += Number(removed) || 0;
      }
    }
    const untracked = changes.filter((change) => change.worktree === "untracked").slice(0, UNTRACKED_STAT_FILE_LIMIT);
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(8, untracked.length) }, async () => {
      while (cursor < untracked.length) {
        const change = untracked[cursor++]!;
        const lines = await countUntrackedLines(identity, change.path);
        if (lines !== undefined) insertions += lines;
      }
    }));
    return { insertions, deletions };
  }

  /**
   * Blocked-switch message lines: `path\tinsertions\tdeletions` per file using
   * the same semantics as the uncommitted totals (diff vs HEAD; untracked files
   * count every line as an insertion). Binary or unreadable files degrade to a
   * plain path line so the Renderer can show them without numbers.
   */
  async #blockedFileLines(identity: RepositoryIdentity, files: ReadonlyArray<string>): Promise<string[]> {
    const stats = new Map<string, { insertions: number; deletions: number }>();
    for (const line of (await this.#git(identity.cwd, ["diff", "--numstat", "--no-color", "HEAD"], { readOnly: true, timeoutMs: READ_TIMEOUT })).stdout.split(/\r?\n/u)) {
      if (!line) continue;
      const [added, removed, ...rest] = line.split("\t");
      const path = rest.join("\t");
      // Binary entries report "-"; anything unparseable is skipped.
      if (path && added !== "-" && removed !== "-") stats.set(path, { insertions: Number(added) || 0, deletions: Number(removed) || 0 });
    }
    const lines: string[] = [];
    for (const file of files) {
      const tracked = stats.get(file);
      if (tracked !== undefined) {
        lines.push(`${file}\t${tracked.insertions}\t${tracked.deletions}`);
        continue;
      }
      const untracked = await countUntrackedLines(identity, file);
      lines.push(untracked === undefined ? file : `${file}\t${untracked}\t0`);
    }
    return lines;
  }

  async #operation(identity: RepositoryIdentity): Promise<GitRepositoryReadModel["operation"] | undefined> {
    const exists = async (path: string) => { try { await lstat(path); return true; } catch { return false; } };
    if (await exists(join(identity.gitDir, "MERGE_HEAD"))) return "merge";
    if (await exists(join(identity.commonDir, "rebase-merge")) || await exists(join(identity.commonDir, "rebase-apply"))) return "rebase";
    if (await exists(join(identity.gitDir, "CHERRY_PICK_HEAD"))) return "cherry-pick";
    if (await exists(join(identity.gitDir, "REVERT_HEAD"))) return "revert";
    return undefined;
  }

  async #repositoryRevision(
    identity: RepositoryIdentity,
    status: string,
    changes: ReadonlyArray<GitFileChange>,
    operation: GitRepositoryReadModel["operation"] | undefined,
  ): Promise<string> {
    const hash = createHash("sha256").update(status).update(`\0operation:${operation ?? "none"}`);
    const paths = [...new Set(changes.flatMap((change) => [change.path, ...(change.originalPath === undefined ? [] : [change.originalPath])]))].sort();
    const fragments = new Array<string | undefined>(paths.length);
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(16, paths.length) }, async () => {
      while (cursor < paths.length) {
        const index = cursor++;
        const path = paths[index]!;
        const target = resolve(identity.topLevel, ...path.split("/"));
        const escaped = relative(identity.topLevel, target);
        if (escaped === ".." || escaped.startsWith(`..${sep}`)) continue;
        try {
          const stat = await lstat(target, { bigint: true });
          fragments[index] = `\0${path}\0${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.mode}`;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") fragments[index] = `\0${path}\0missing`;
          else throw error;
        }
      }
    }));
    for (const fragment of fragments) {
      if (fragment !== undefined) hash.update(fragment);
    }
    try {
      const index = await lstat(join(identity.gitDir, "index"), { bigint: true });
      hash.update(`\0index:${index.size}:${index.mtimeNs}:${index.ctimeNs}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return `rev_${hash.digest("hex").slice(0, 24)}`;
  }

  async diff(input: { readonly workspaceId: WorkspaceId; readonly path: string; readonly target: "working" | "staged" }): Promise<GitDiffReadModel> {
    const identity = await this.#identity(input.workspaceId);
    const path = normalizeRelativePath(input.path);
    const args = ["diff", "--no-ext-diff", "--no-color", "--unified=3", ...(input.target === "staged" ? ["--cached"] : []), "--", literalPathspec(path)];
    const result = await this.#git(identity.cwd, args, { readOnly: true, outputLimit: DIFF_LIMIT + 1 });
    const patch = result.stdout.slice(0, DIFF_LIMIT);
    return { workspaceId: input.workspaceId, path, target: input.target, patch, binary: /Binary files|GIT binary patch/u.test(patch), truncated: result.stdout.length > DIFF_LIMIT, revision: opaqueId("rev", result.stdout) };
  }

  async branches(input: { readonly workspaceId: WorkspaceId }): Promise<GitBranchListReadModel> {
    const identity = await this.#identity(input.workspaceId);
    const worktrees = await this.worktrees(input);
    const worktreeByBranch = new Map(worktrees.worktrees.filter((entry) => entry.branch !== undefined).map((entry) => [entry.branch!, entry.worktreeId]));
    const format = "%(refname)%00%(refname:short)%00%(objectname)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(HEAD)";
    const result = await this.#git(identity.cwd, ["for-each-ref", `--format=${format}`, "refs/heads", "refs/remotes"], { readOnly: true });
    const branches: GitBranchRecord[] = [];
    for (const line of result.stdout.split(/\r?\n/u)) {
      if (!line) continue;
      const [full = "", name = "", headOid = "", upstream = "", track = "", head = ""] = line.split("\0");
      if (!name || full.endsWith("/HEAD")) continue;
      const ahead = /ahead (\d+)/u.exec(track)?.[1];
      const behind = /behind (\d+)/u.exec(track)?.[1];
      branches.push({
        name,
        remote: full.startsWith("refs/remotes/"),
        current: head === "*",
        headOid,
        ...(upstream ? { upstream } : {}),
        ahead: ahead === undefined ? 0 : Number(ahead),
        behind: behind === undefined ? 0 : Number(behind),
        ...(worktreeByBranch.get(name) === undefined ? {} : { checkedOutWorktreeId: worktreeByBranch.get(name)! }),
      });
    }
    return { workspaceId: input.workspaceId, branches };
  }

  async #worktreeEntries(identity: RepositoryIdentity): Promise<Array<GitWorktreeRecord & { internalPath: string }>> {
    const result = await this.#git(identity.cwd, ["worktree", "list", "--porcelain", "-z"], { readOnly: true });
    const records = result.stdout.split("\0");
    const parsedEntries: Array<Record<string, string | true>> = [];
    let current: Record<string, string | true> = {};
    const collectEntry = () => {
      if (typeof current.worktree === "string") parsedEntries.push(current);
      current = {};
    };
    for (const record of records) {
      if (!record) { collectEntry(); continue; }
      const boundary = record.indexOf(" ");
      const key = boundary < 0 ? record : record.slice(0, boundary);
      const value = boundary < 0 ? true : record.slice(boundary + 1);
      if (key === "worktree" && current.worktree !== undefined) collectEntry();
      current[key] = value;
    }
    collectEntry();
    const workspaces = this.options.registry.list().filter(entry => !entry.managed);
    return await Promise.all(parsedEntries.map(async (entry) => {
      const rawPath = entry.worktree as string;
      let canonical = resolve(rawPath);
      try { canonical = await realpath(canonical); } catch { /* keep normalized path for prunable entries */ }
      const branchValue = typeof entry.branch === "string" ? entry.branch.replace(/^refs\/heads\//u, "") : undefined;
      const worktreeId = opaqueId("wt", canonical) as GitWorktreeId;
      const workspace = workspaces.find((item) => (process.platform === "win32" ? item.canonicalPath.toLowerCase() === canonical.toLowerCase() : item.canonicalPath === canonical));
      return {
        worktreeId,
        name: basename(canonical),
        ...(branchValue === undefined ? {} : { branch: branchValue }),
        ...(typeof entry.HEAD === "string" ? { headOid: entry.HEAD } : {}),
        current: worktreeId === identity.worktreeId,
        detached: entry.detached === true,
        bare: entry.bare === true,
        locked: entry.locked !== undefined,
        ...(typeof entry.locked === "string" ? { lockReason: entry.locked } : {}),
        prunable: entry.prunable !== undefined,
        ...(workspace === undefined ? {} : { workspaceId: workspace.workspaceId as WorkspaceId }),
        internalPath: canonical,
      };
    }));
  }

  async worktrees(input: { readonly workspaceId: WorkspaceId }): Promise<GitWorktreeListReadModel> {
    const identity = await this.#identity(input.workspaceId);
    const entries = await this.#worktreeEntries(identity);
    const root = await this.#preferences.get(identity.repositoryId);
    return { workspaceId: input.workspaceId, rootConfigured: root !== undefined, worktrees: entries.map(({ internalPath: _internalPath, ...entry }) => entry) };
  }

  async remotes(input: { readonly workspaceId: WorkspaceId }): Promise<GitRemoteListReadModel> {
    const identity = await this.#identity(input.workspaceId);
    const names = (await this.#git(identity.cwd, ["remote"], { readOnly: true })).stdout.split(/\r?\n/u).filter(Boolean);
    const remotes: GitRemoteRecord[] = [];
    for (const name of names) {
      const fetch = safeRemoteUrl((await this.#git(identity.cwd, ["remote", "get-url", "--", name], { readOnly: true })).stdout);
      const push = safeRemoteUrl((await this.#git(identity.cwd, ["remote", "get-url", "--push", "--", name], { readOnly: true })).stdout);
      remotes.push({ name, fetchUrl: fetch.display, pushUrl: push.display, ...(fetch.host === undefined ? {} : { host: fetch.host }), ...(fetch.repository === undefined ? {} : { repository: fetch.repository }) });
    }
    return { workspaceId: input.workspaceId, remotes };
  }

  async log(input: { readonly workspaceId: WorkspaceId; readonly limit?: number; readonly skip?: number }): Promise<GitLogListReadModel> {
    const empty = (repository?: GitRepositoryReadModel): GitLogListReadModel => ({
      workspaceId: input.workspaceId,
      commits: [],
      truncated: false,
      ahead: repository?.ahead ?? 0,
      behind: repository?.behind ?? 0,
      ...(repository?.headOid === undefined ? {} : { headOid: repository.headOid }),
      ...(repository?.upstream === undefined ? {} : { upstream: repository.upstream }),
    });
    const repository = await this.repository(input);
    if (!repository.isRepository || repository.unborn) return empty(repository);
    const identity = await this.#identity(input.workspaceId);
    const limit = Math.min(200, Math.max(1, input.limit ?? 80));
    const skip = Math.max(0, input.skip ?? 0);
    const refs = ["HEAD", ...(repository.upstream === undefined ? [] : [assertRef(repository.upstream)])];
    let stdout: string;
    try {
      stdout = (await this.#git(identity.cwd, [
        "log",
        "--topo-order",
        "--decorate=short",
        `--pretty=format:${LOG_PRETTY_FORMAT}`,
        `--max-count=${limit + 1}`,
        `--skip=${skip}`,
        ...refs,
      ], { readOnly: true, timeoutMs: READ_TIMEOUT, outputLimit: 4 * 1024 * 1024 })).stdout;
    } catch (error) {
      const mapped = displayError(error, identity.cwd);
      if (mapped.code === "INVALID_ARGUMENT") return empty(repository);
      throw mapped;
    }
    const outgoing = new Set<string>();
    const incoming = new Set<string>();
    let mergeBaseOid: string | undefined;
    if (repository.upstream !== undefined) {
      try {
        mergeBaseOid = trimLine((await this.#git(identity.cwd, ["merge-base", "HEAD", assertRef(repository.upstream)], { readOnly: true })).stdout);
        const listed = async (range: string) => {
          const listedOut = await this.#git(identity.cwd, ["rev-list", range], { readOnly: true, outputLimit: 2 * 1024 * 1024 });
          return listedOut.stdout.split(/\r?\n/u).filter(Boolean);
        };
        for (const oid of await listed(`${mergeBaseOid}..HEAD`)) outgoing.add(oid);
        for (const oid of await listed(`${mergeBaseOid}..${assertRef(repository.upstream)}`)) incoming.add(oid);
      } catch {
        mergeBaseOid = undefined;
      }
    }
    const parsed = parseLogRecords(stdout, {
      ...(repository.headOid === undefined ? {} : { headOid: repository.headOid }),
      outgoing,
      incoming,
    });
    const truncated = parsed.length > limit;
    const commits = truncated ? parsed.slice(0, limit) : parsed;
    const cursor = commits.at(-1)?.oid;
    return {
      workspaceId: input.workspaceId,
      commits,
      truncated,
      ...(cursor === undefined ? {} : { cursor }),
      ...(repository.headOid === undefined ? {} : { headOid: repository.headOid }),
      ...(repository.upstream === undefined ? {} : { upstream: repository.upstream }),
      ...(mergeBaseOid === undefined ? {} : { mergeBaseOid }),
      ahead: repository.ahead,
      behind: repository.behind,
    };
  }

  async commitChanges(input: { readonly workspaceId: WorkspaceId; readonly oid: string }): Promise<GitCommitChangesReadModel> {
    const identity = await this.#identity(input.workspaceId);
    const oid = assertRef(input.oid);
    const subject = sanitizeLogText((await this.#git(identity.cwd, ["log", "-1", "--format=%s", oid], { readOnly: true })).stdout, 200, "(no subject)");
    const listed = await this.#git(identity.cwd, ["show", "--name-status", "--pretty=format:", "--first-parent", "--find-renames", oid], { readOnly: true, outputLimit: 2 * 1024 * 1024 });
    return { workspaceId: input.workspaceId, oid, subject, files: parseNameStatus(listed.stdout) };
  }

  async commitDiff(input: { readonly workspaceId: WorkspaceId; readonly oid: string; readonly path: string }): Promise<GitCommitDiffReadModel> {
    const identity = await this.#identity(input.workspaceId);
    const oid = assertRef(input.oid);
    const path = normalizeRelativePath(input.path);
    const result = await this.#git(identity.cwd, ["show", "--no-ext-diff", "--no-color", "--unified=3", "--format=", "--first-parent", oid, "--", literalPathspec(path)], { readOnly: true, outputLimit: DIFF_LIMIT + 1 });
    const patch = result.stdout.slice(0, DIFF_LIMIT);
    return { workspaceId: input.workspaceId, oid, path, patch, binary: /Binary files|GIT binary patch/u.test(patch), truncated: result.stdout.length > DIFF_LIMIT };
  }

  async #assertRevision(scope: RepositoryScope, expected: string): Promise<void> {
    const current = await this.#readRepository(scope);
    if (current.revision !== expected) throw clientError("STATE_VERSION_CONFLICT", "Repository state changed; review the operation again");
  }

  async execute(input: GitExecuteInput, requestId: CommandRequestId): Promise<GitOperationResult> {
    if (input.workspaceId) { this.#identities.delete(input.workspaceId); this.#repositoryReads.delete(input.workspaceId); this.#summaryReads.delete(input.workspaceId); this.#statuses.delete(input.workspaceId); }
    const operation = input.operation;
    if (operation.kind === "cancel") {
      const cancelled = this.#runner.cancel(operation.requestId);
      return { operation: operation.kind, message: cancelled ? "Operation cancelled" : "Operation is no longer running" };
    }
    this.#runner.track(requestId);
    if (input.workspaceId !== undefined) this.#externalSuppressUntil.set(input.workspaceId, Number.POSITIVE_INFINITY);
    try {
      if (operation.kind === "clone") return await this.#clone(operation, requestId);
      if (input.workspaceId === undefined) throw clientError("INVALID_ARGUMENT", "workspaceId is required for this Git operation");
      if (operation.kind === "cloneInto") return await cloneIntoDirectory(operation, input.workspaceId, requestId, { registry: this.options.registry, git: this.#git.bind(this), assertRemoteUrl, assertRef, sanitizeDirectoryName, normalizeRelativePath }); // [fork-seam] fork 自有：实现与校验都在 git-clone-into.ts，见 doc/fork-seams.md
      if (operation.kind === "init") {
        const workspace = this.#workspace(input.workspaceId);
        await this.#git(workspace.canonicalPath, ["init"], { requestId, timeoutMs: WRITE_TIMEOUT, phase: "initializing" });
        return { operation: operation.kind, message: "Repository initialized", repository: await this.#readRepository({ workspaceId: input.workspaceId }), workspaceId: input.workspaceId };
      }
      // [fork-seam] fork 自有：带 repositoryPath 的操作落在工作区里的另一个仓库，身份现算，不进 #identity 的缓存，见 doc/fork-seams.md「上游接缝（多仓库）」
      const identity = input.repositoryPath === undefined ? await this.#identity(input.workspaceId) : await this.#repositoryIdentity(input.workspaceId, input.repositoryPath);
      return await this.#queue.run(identity.commonDir, async () => {
        this.#runner.assertNotCancelled(requestId);
        return await this.#executeQueued(identity, { workspaceId: input.workspaceId!, ...(input.repositoryPath === undefined ? {} : { repositoryPath: input.repositoryPath }) }, operation, requestId);
      });
    } finally {
      this.#runner.untrack(requestId);
      if (input.workspaceId) { this.#repositoryReads.delete(input.workspaceId); this.#summaryReads.delete(input.workspaceId); this.#statuses.delete(input.workspaceId); }
      if (input.workspaceId !== undefined) this.#externalSuppressUntil.set(input.workspaceId, Date.now() + EXTERNAL_SUPPRESS_AFTER_COMMAND_MS);
    }
  }

  async #clone(operation: Extract<GitOperation, { kind: "clone" }>, requestId: CommandRequestId): Promise<GitOperationResult> {
    const parent = await this.options.pickDirectory();
    if (parent === undefined) throw clientError("UNAVAILABLE", "Clone destination selection was cancelled");
    const guessed = operation.directoryName ?? operation.url.replace(/[\\/]$/u, "").split(/[\\/:]/u).pop()?.replace(/\.git$/u, "") ?? "repository";
    const name = sanitizeDirectoryName(guessed);
    const target = resolve(parent, name);
    const escaped = relative(parent, target);
    if (escaped === ".." || escaped.startsWith(`..${sep}`)) throw clientError("INVALID_ARGUMENT", "Clone destination escapes the selected directory");
    try {
      await this.#runner.run({ command: "git", args: ["clone", "--", assertRemoteUrl(operation.url), target], cwd: parent, requestId, domain: "git", phase: "cloning", timeoutMs: NETWORK_TIMEOUT, outputLimit: 16 * 1024 * 1024 });
    } catch (error) {
      throw displayError(error, parent);
    }
    const stored = await this.options.registry.upsertByPath(target);
    const workspaceId = stored.workspaceId as WorkspaceId;
    return { operation: operation.kind, message: "Repository cloned", createdWorkspaceId: workspaceId, workspaceId, repository: await this.#readRepository({ workspaceId }) };
  }

  async #executeQueued(identity: RepositoryIdentity, scope: RepositoryScope, operation: GitOperation, requestId: CommandRequestId): Promise<GitOperationResult> {
    const workspaceId = scope.workspaceId;
    let args: string[] = [];
    let stdin: string | undefined;
    let timeoutMs = WRITE_TIMEOUT;
    let createdWorkspaceId: WorkspaceId | undefined;
    switch (operation.kind) {
      case "stage": args = ["add", "--", ...operation.paths.map(path => literalPathspec(normalizeRelativePath(path)))]; break;
      case "unstage": {
        const paths = operation.paths.map(normalizeRelativePath);
        const current = await this.#readRepository(scope);
        args = current.unborn
          ? ["rm", "--cached", "-r", "--ignore-unmatch", "--", ...paths.map(literalPathspec)]
          : ["restore", "--staged", "--", ...paths.map(literalPathspec)];
        break;
      }
      case "discard": {
        const current = await this.#readRepository(scope);
        if (current.revision !== operation.expectedRevision) throw clientError("STATE_VERSION_CONFLICT", "Repository state changed; review the operation again");
        const paths = operation.paths.map(normalizeRelativePath);
        const untrackedPaths = new Set(current.changes.filter((change) => change.worktree === "untracked").map((change) => change.path));
        const untracked = paths.filter((path) => untrackedPaths.has(path));
        const tracked = paths.filter((path) => !untrackedPaths.has(path));
        if (tracked.length > 0) await this.#git(identity.cwd, ["restore", "--worktree", "--", ...tracked.map(literalPathspec)], { requestId, timeoutMs, phase: operation.kind });
        if (untracked.length > 0) await this.#git(identity.cwd, ["clean", "-f", "--", ...untracked.map(literalPathspec)], { requestId, timeoutMs, phase: operation.kind });
        return { operation: operation.kind, message: `${operation.kind} completed`, workspaceId, repository: await this.#readRepository(scope) };
      }
      case "commit": {
        if (operation.paths !== undefined && operation.amend === true) throw clientError("INVALID_ARGUMENT", "Cannot combine amend with a path-limited commit");
        args = ["commit", "-F", "-", ...(operation.amend ? ["--amend"] : []), ...(operation.sign ? ["--gpg-sign"] : []), ...(operation.paths === undefined ? [] : ["--only", "--", ...operation.paths.map(path => literalPathspec(normalizeRelativePath(path)))])];
        stdin = operation.message;
        break;
      }
      case "branch.create": args = operation.checkout ? ["switch", "-c", assertRef(operation.name), ...(operation.startPoint ? [assertRef(operation.startPoint)] : [])] : ["branch", assertRef(operation.name), ...(operation.startPoint ? [assertRef(operation.startPoint)] : [])]; break;
      case "branch.switch": {
        const name = assertRef(operation.name);
        try {
          await this.#runner.run({ command: "git", args: ["switch", name], cwd: identity.cwd, requestId, domain: "git", phase: operation.kind, timeoutMs });
        } catch (error) {
          const blocked = error instanceof HostProcessError ? switchBlockedFiles(error.stderr) : undefined;
          if (blocked === undefined) throw displayError(error, identity.cwd);
          let lines = blocked;
          try {
            lines = await this.#blockedFileLines(identity, blocked);
          } catch {
            // Stats are decorative; the modal works with path-only lines too.
          }
          throw clientError("INVALID_ARGUMENT", [SWITCH_BLOCKED_HEADER, ...lines].join("\n"));
        }
        return { operation: operation.kind, message: "branch.switch completed", workspaceId, repository: await this.#readRepository(scope) };
      }
      case "branch.rename": args = ["branch", "-m", ...(operation.oldName ? [assertRef(operation.oldName)] : []), assertRef(operation.newName)]; break;
      case "branch.delete": if (operation.force) { if (!operation.expectedRevision) throw clientError("INVALID_ARGUMENT", "Force delete requires a reviewed repository revision"); await this.#assertRevision(scope, operation.expectedRevision); } args = ["branch", operation.force ? "-D" : "-d", assertRef(operation.name)]; break;
      case "worktree.pickRoot": {
        const root = await this.options.pickDirectory();
        if (root === undefined) throw clientError("UNAVAILABLE", "Worktree root selection was cancelled");
        const canonical = await canonicalPath(root);
        const inside = relative(identity.topLevel, canonical);
        if (!inside.startsWith("..") && !isAbsolute(inside)) throw clientError("INVALID_ARGUMENT", "Worktree root must be outside the current worktree");
        await this.#preferences.set(identity.repositoryId, canonical);
        return { operation: operation.kind, message: "Worktree root saved", workspaceId, repository: await this.#readRepository(scope) };
      }
      case "worktree.create": {
        const root = await this.#preferences.get(identity.repositoryId);
        if (root === undefined) throw clientError("INVALID_ARGUMENT", "Choose a Worktree root directory first");
        const name = sanitizeDirectoryName(operation.directoryName ?? operation.branch);
        const target = resolve(root, name);
        const escaped = relative(root, target);
        if (escaped === ".." || escaped.startsWith(`..${sep}`)) throw clientError("INVALID_ARGUMENT", "Worktree destination escapes the configured root");
        args = ["worktree", "add", ...(operation.createBranch ? ["-b", assertRef(operation.branch)] : []), target, ...(operation.createBranch ? (operation.startPoint ? [assertRef(operation.startPoint)] : []) : [assertRef(operation.branch)])];
        await this.#git(identity.cwd, args, { requestId, timeoutMs: WRITE_TIMEOUT, phase: "creating-worktree" });
        const stored = await this.options.registry.upsertByPath(target);
        createdWorkspaceId = stored.workspaceId as WorkspaceId;
        return { operation: operation.kind, message: "Worktree created", workspaceId, createdWorkspaceId, repository: await this.#readRepository(scope) };
      }
      case "worktree.lock": { const target = await this.#resolveWorktree(identity, operation.worktreeId); args = ["worktree", "lock", ...(operation.reason ? ["--reason", operation.reason] : []), target]; break; }
      case "worktree.unlock": { const target = await this.#resolveWorktree(identity, operation.worktreeId); args = ["worktree", "unlock", target]; break; }
      case "worktree.remove": { if (operation.force) { if (!operation.expectedRevision) throw clientError("INVALID_ARGUMENT", "Force removal requires a reviewed repository revision"); await this.#assertRevision(scope, operation.expectedRevision); } const target = await this.#resolveWorktree(identity, operation.worktreeId); args = ["worktree", "remove", ...(operation.force ? ["--force"] : []), target]; break; }
      case "worktree.prune": args = ["worktree", "prune", ...(operation.dryRun ? ["--dry-run"] : [])]; break;
      case "remote.add": args = ["remote", "add", assertRef(operation.name), assertRemoteUrl(operation.url)]; break;
      case "remote.setUrl": args = ["remote", "set-url", ...(operation.push ? ["--push"] : []), assertRef(operation.name), assertRemoteUrl(operation.url)]; break;
      case "remote.remove": args = ["remote", "remove", assertRef(operation.name)]; break;
      case "fetch": args = ["fetch", ...(operation.prune ? ["--prune"] : []), ...(operation.remote ? [assertRef(operation.remote)] : [])]; timeoutMs = NETWORK_TIMEOUT; break;
      case "pull": args = ["pull", operation.strategy === "ff-only" ? "--ff-only" : operation.strategy === "rebase" ? "--rebase" : "--no-rebase", ...(operation.remote ? [assertRef(operation.remote)] : []), ...(operation.branch ? [assertRef(operation.branch)] : [])]; timeoutMs = NETWORK_TIMEOUT; break;
      case "push": {
        if (operation.forceWithLease && !operation.expectedRemoteOid) throw clientError("INVALID_ARGUMENT", "Force-with-lease requires the reviewed remote commit id");
        args = ["push", ...(operation.setUpstream ? ["--set-upstream"] : []), ...(operation.forceWithLease ? [`--force-with-lease=${assertRef(operation.branch ?? "HEAD")}:${assertRef(operation.expectedRemoteOid!)}`] : []), ...(operation.remote ? [assertRef(operation.remote)] : []), ...(operation.branch ? [assertRef(operation.branch)] : [])];
        timeoutMs = NETWORK_TIMEOUT;
        break;
      }
      case "stash.push": args = ["stash", "push", ...(operation.includeUntracked ? ["--include-untracked"] : []), ...(operation.message ? ["-m", operation.message] : [])]; break;
      case "stash.apply": args = ["stash", operation.pop ? "pop" : "apply", ...(operation.stash ? [assertRef(operation.stash)] : [])]; break;
      case "stash.drop": await this.#assertRevision(scope, operation.expectedRevision); args = ["stash", "drop", assertRef(operation.stash)]; break;
      case "tag.create": args = ["tag", ...(operation.message ? ["-a", "-F", "-"] : []), assertRef(operation.name), ...(operation.target ? [assertRef(operation.target)] : [])]; stdin = operation.message; break;
      case "tag.delete": args = ["tag", "-d", assertRef(operation.name)]; break;
      case "merge": args = ["merge", ...(operation.noFastForward ? ["--no-ff"] : []), assertRef(operation.ref)]; break;
      case "rebase": args = ["rebase", assertRef(operation.ref)]; break;
      case "cherry-pick": args = ["cherry-pick", assertRef(operation.ref)]; break;
      case "revert": args = ["revert", "--no-edit", assertRef(operation.ref)]; break;
      case "checkout": args = ["switch", "--detach", assertRef(operation.ref)]; break;
      case "reset": await this.#assertRevision(scope, operation.expectedRevision); args = ["reset", `--${operation.mode}`, assertRef(operation.ref)]; break;
      case "continue": args = [operation.operation, "--continue"]; break;
      case "abort": args = [operation.operation, "--abort"]; break;
      case "init":
      case "clone":
      case "cancel": throw clientError("INVALID_ARGUMENT", "Operation is not valid in this context");
    }
    await this.#git(identity.cwd, args, { requestId, ...(stdin === undefined ? {} : { stdin }), timeoutMs, phase: operation.kind });
    return { operation: operation.kind, message: `${operation.kind} completed`, workspaceId, ...(createdWorkspaceId === undefined ? {} : { createdWorkspaceId }), repository: await this.#readRepository(scope) };
  }

  async #resolveWorktree(identity: RepositoryIdentity, worktreeId: GitWorktreeId): Promise<string> {
    const entry = (await this.#worktreeEntries(identity)).find((item) => item.worktreeId === worktreeId);
    if (entry === undefined) throw clientError("INVALID_ARGUMENT", "Unknown Worktree id");
    return entry.internalPath;
  }
}

export function createDesktopGitService(options: GitServiceOptions): DesktopGitService {
  return new DesktopGitService(options);
}
