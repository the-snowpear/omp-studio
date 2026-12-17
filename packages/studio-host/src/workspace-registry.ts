/**
 * Durable Host-owned workspace registry.
 *
 * The registry is the ONLY place workspace paths live. It maps an opaque
 * random `workspaceId` to a canonical absolute directory path, a user-facing
 * display name and the last-opened timestamp, persisted under the profile
 * directory (`workspaces.json`) with the same atomic tmp+rename flush as
 * {@link ThreadBindingStore}. Nothing in the client contract, transport or
 * Renderer ever sees `canonicalPath`: adapters map stored records to
 * path-free read models at this module's boundary.
 */

import { randomBytes } from "node:crypto";
import { copyFile, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { CHAT_WORKSPACE_ID } from "@omp-studio/studio-protocol";
import { canonicalWorkspacePath, relativeWorkspacePath, sameWorkspacePath } from "./workspace-path.js";

export interface WorkspaceMovePaths { readonly source: string; readonly destination: string }

/** Host-internal stored workspace record. Never crosses into a contract shape. */
export interface StoredWorkspace {
  /** Random opaque identity, e.g. randomBytes(16).toString("base64url"). */
  workspaceId: string;
  /** Canonical absolute directory path. Host-only. */
  canonicalPath: string;
  /** User-facing display name; filesystem roots use their full path. */
  name: string;
  /** ISO last-opened timestamp. */
  lastOpenedAt: string;
  /** Current directory availability; recomputed from disk, never persisted. */
  unavailable?: true;
  managed?: "canvas" | "chat";
}

/** Persisted file shape: the active id plus the workspace list. */
interface StoredRegistryFile {
  activeWorkspaceId?: string;
  workspaces: StoredWorkspace[];
}

function defaultWorkspaceName(path: string): string {
  return basename(path) || path;
}

function assertStoredWorkspace(value: unknown): asserts value is StoredWorkspace {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Workspace registry entry must be an object");
  }
  const entry = value as Record<string, unknown>;
  if (entry.managed !== undefined && entry.managed !== "canvas" && entry.managed !== "chat") throw new TypeError("Invalid workspace owner");
  if ((entry.workspaceId === CHAT_WORKSPACE_ID) !== (entry.managed === "chat")) throw new TypeError("Invalid Chat workspace id");
  for (const key of ["workspaceId", "canonicalPath", "name", "lastOpenedAt"]) {
    if (typeof entry[key] !== "string" || (key !== "name" && !entry[key])) {
      throw new TypeError(`Workspace registry ${key} is invalid`);
    }
  }
}

export class WorkspaceRegistry {
  readonly #workspaces = new Map<string, StoredWorkspace>();
  readonly #unavailable = new Set<string>();
  #activeWorkspaceId: string | undefined;
  #writes: Promise<unknown> = Promise.resolve();
  readonly #now: () => number;
  readonly #availabilityTtlMs: number;
  #lastAvailabilityRefreshAt: number | undefined;
  #availabilityRefresh: { readonly forced: boolean; readonly result: Promise<void> } | undefined;

  constructor(readonly path: string, options: { readonly now?: () => number; readonly availabilityTtlMs?: number } = {}) {
    this.#now = options.now ?? Date.now;
    this.#availabilityTtlMs = options.availabilityTtlMs ?? 5_000;
  }

  async load(): Promise<void> {
    let value: unknown;
    try {
      value = JSON.parse(await readFile(this.path, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new TypeError("Workspace registry file must be an object");
    }
    const file = value as Record<string, unknown>;
    if (!Array.isArray(file.workspaces)) {
      throw new TypeError("Workspace registry file must contain a workspaces array");
    }
    this.#workspaces.clear();
    this.#unavailable.clear();
    this.#activeWorkspaceId = undefined;
    let repairedNames = false;
    for (const entry of file.workspaces) {
      assertStoredWorkspace(entry);
      // Older builds persisted basename(root), which is empty on both Windows and POSIX.
      if (!entry.name) {
        entry.name = defaultWorkspaceName(entry.canonicalPath);
        repairedNames = true;
      }
      this.#workspaces.set(entry.workspaceId, entry);
    }
    if (file.activeWorkspaceId !== undefined) {
      if (typeof file.activeWorkspaceId !== "string") {
        throw new TypeError("Workspace registry activeWorkspaceId is invalid");
      }
      this.#activeWorkspaceId = file.activeWorkspaceId;
    }
    await this.#write(() => this.#refreshAvailability(repairedNames));
  }

  /** Workspaces sorted by `lastOpenedAt` descending. */
  list(): StoredWorkspace[] {
    return [...this.#workspaces.values()]
      .sort((left, right) => right.lastOpenedAt.localeCompare(left.lastOpenedAt))
      .map((entry) => this.get(entry.workspaceId)!);
  }

  get(workspaceId: string): StoredWorkspace | undefined {
    const entry = this.#workspaces.get(workspaceId);
    return entry === undefined ? undefined : {
      ...entry,
      ...(this.#unavailable.has(workspaceId) ? { unavailable: true as const } : {}),
    };
  }

  get activeWorkspaceId(): string | undefined {
    return this.#activeWorkspaceId;
  }

  /** A removed/moved project must not remain the startup execution directory. */
  refreshAvailability(options: { readonly force?: boolean } = {}): Promise<void> {
    const current = this.#availabilityRefresh;
    if (current !== undefined && (!options.force || current.forced)) return current.result;
    if (current === undefined && !options.force && this.#lastAvailabilityRefreshAt !== undefined &&
        this.#now() - this.#lastAvailabilityRefreshAt < this.#availabilityTtlMs) return Promise.resolve();
    // Explicit recovery must see changes made during a regular scan. Queue one
    // forced pass after it; further callers share that pass instead of racing it.
    const run = () => this.#write(() => this.#refreshAvailability());
    const result = (current === undefined ? run() : current.result.then(run, run)).finally(() => {
      if (this.#availabilityRefresh?.result === result) this.#availabilityRefresh = undefined;
    });
    this.#availabilityRefresh = { forced: options.force === true, result };
    return result;
  }

  async #refreshAvailability(repairedNames = false): Promise<void> {
    const checks = await Promise.all([...this.#workspaces.values()].map(async entry => {
      try {
        const metadata = await lstat(entry.canonicalPath);
        return { entry, unavailable: !metadata.isDirectory() || metadata.isSymbolicLink() };
      } catch (error) {
        if (["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) return { entry, unavailable: true };
        throw error;
      }
    }));
    for (const { entry, unavailable } of checks) {
      // A concurrent touch/upsert/remove already established newer state.
      if (this.#workspaces.get(entry.workspaceId) !== entry) continue;
      if (unavailable) this.#unavailable.add(entry.workspaceId);
      else this.#unavailable.delete(entry.workspaceId);
    }
    const active = this.#activeWorkspaceId === undefined ? undefined : this.get(this.#activeWorkspaceId);
    const reselect = this.#activeWorkspaceId !== undefined && (!active || active.unavailable || active.managed);
    if (repairedNames || reselect) {
      await this.#saveRecoveryCopy();
      if (reselect) this.#activeWorkspaceId = this.list().find(entry => !entry.unavailable && !entry.managed)?.workspaceId;
      await this.#flush();
    }
    this.#lastAvailabilityRefreshAt = this.#now();
  }

  /** Explicit recovery action: forget records only, preserving projects and sessions. */
  forgetUnavailable(): Promise<void> {
    return this.#write(async () => {
      await this.#refreshAvailability();
      const forgotten = [...this.#unavailable].filter(id => !this.#workspaces.get(id)?.managed);
      if (!forgotten.length) return;
      await this.#saveRecoveryCopy();
      for (const id of forgotten) {
        this.#workspaces.delete(id);
        this.#unavailable.delete(id);
      }
      await this.#flush();
    });
  }

  /**
   * Explicit removal: drop the registry record only, preserving the project
   * directory and its sessions on disk. When the removed record is active,
   * activation moves to the most recent still-available record (or clears).
   */
  remove(workspaceId: string): Promise<void> {
    return this.#write(async () => {
      if (this.#workspaces.get(workspaceId) === undefined) {
        throw new Error(`unknown workspace id: ${workspaceId}`);
      }
      await this.#saveRecoveryCopy();
      this.#workspaces.delete(workspaceId);
      this.#unavailable.delete(workspaceId);
      if (this.#activeWorkspaceId === workspaceId) {
        this.#activeWorkspaceId = undefined;
        await this.#refreshAvailability();
        this.#activeWorkspaceId = this.list().find(entry => !entry.unavailable && !entry.managed)?.workspaceId;
      }
      await this.#flush();
    });
  }

  /**
   * Register (or refresh) a workspace from a real directory. The directory
   * must exist and be a real directory (symlinks rejected). Re-adding the
   * same canonical path (case-insensitive on win32) reuses its id, updates
   * `lastOpenedAt` and makes it active; a new path gets a fresh opaque id.
   */
  upsertByPath(dir: string, nowIso: string = new Date().toISOString(), displayName?: string, activate = true, managed?: StoredWorkspace["managed"]): Promise<StoredWorkspace> {
    return this.#write(async () => {
      let metadata;
      try {
        metadata = await lstat(dir);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          throw new Error(`workspace directory does not exist: ${dir}`);
        }
        throw error;
      }
      if (metadata.isSymbolicLink()) {
        throw new Error(`workspace directory must not be a symbolic link: ${dir}`);
      }
      if (!metadata.isDirectory()) {
        throw new Error(`workspace path is not a directory: ${dir}`);
      }
      const canonicalPath = await canonicalizeDirectory(dir);
      const existing = this.#findByPath(canonicalPath);
      if (existing !== undefined) {
        if (managed !== existing.managed && (managed === "chat" || existing.managed === "chat")) {
          throw new Error("Workspace path is already registered to a different owner");
        }
        if (managed === "chat" && !this.#unavailable.has(existing.workspaceId)) return { ...existing };
        const refreshed: StoredWorkspace = {
          ...existing,
          canonicalPath,
          name: displayName || existing.name,
          lastOpenedAt: nowIso,
        };
        this.#workspaces.set(refreshed.workspaceId, refreshed);
        this.#unavailable.delete(refreshed.workspaceId);
        if (activate && !existing.managed) this.#activeWorkspaceId = refreshed.workspaceId;
        await this.#flush();
        return { ...refreshed };
      }
      const workspaceId = managed === "chat" ? CHAT_WORKSPACE_ID : randomBytes(16).toString("base64url");
      if (this.#workspaces.has(workspaceId)) throw new Error("Workspace id is already registered");
      const created: StoredWorkspace = {
        workspaceId,
        canonicalPath,
        ...(managed ? { managed } : {}),
        name: displayName || defaultWorkspaceName(canonicalPath),
        lastOpenedAt: nowIso,
      };
      this.#workspaces.set(created.workspaceId, created);
      if (activate && !managed) this.#activeWorkspaceId = created.workspaceId;
      await this.#flush();
      return { ...created };
    });
  }

  /**
   * Mark an existing workspace as just-opened (and active). Throws when the
   * id is unknown or the directory no longer exists.
   */
  touch(workspaceId: string, nowIso: string = new Date().toISOString()): Promise<StoredWorkspace> {
    return this.#write(async () => {
      const existing = this.#workspaces.get(workspaceId);
      if (!existing || existing.managed) {
        throw new Error(`unknown workspace id: ${workspaceId}`);
      }
      try {
        const metadata = await lstat(existing.canonicalPath);
        if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
          throw new Error(`workspace directory is no longer a real directory: ${existing.canonicalPath}`);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          throw new Error(`workspace directory no longer exists: ${existing.canonicalPath}`);
        }
        throw error;
      }
      const refreshed: StoredWorkspace = { ...existing, lastOpenedAt: nowIso };
      this.#workspaces.set(refreshed.workspaceId, refreshed);
      this.#unavailable.delete(refreshed.workspaceId);
      this.#activeWorkspaceId = refreshed.workspaceId;
      await this.#flush();
      return { ...refreshed };
    });
  }

  /** Hold registry writes through the native transaction. Threads use workspace IDs and pins use session IDs. */
  move(
    workspaceId: string,
    destination: string,
    prepare: (workspace: StoredWorkspace, destination: string) => Promise<WorkspaceMovePaths>,
    coordinate: (paths: WorkspaceMovePaths, publish: (nativeMove: (paths: WorkspaceMovePaths) => Promise<void>) => Promise<void>) => Promise<void>,
    conflict: () => Error,
  ): Promise<void> {
    return this.#write(async () => {
      const workspace = this.#workspaces.get(workspaceId);
      if (!workspace || workspace.managed) throw conflict();
      const paths = await prepare(workspace, destination);
      const next = new Map(this.#workspaces);
      const movedIds: string[] = [];
      for (const [id, entry] of this.#workspaces) {
        const relative = relativeWorkspacePath(workspace.canonicalPath, entry.canonicalPath);
        if (relative === undefined) {
          if (relativeWorkspacePath(paths.destination, entry.canonicalPath) !== undefined) throw conflict();
          continue;
        }
        if (entry.managed) throw conflict();
        const canonicalPath = join(paths.destination, relative);
        const name = entry.name === defaultWorkspaceName(entry.canonicalPath) ? defaultWorkspaceName(canonicalPath) : entry.name;
        next.set(id, { ...entry, canonicalPath, name });
        movedIds.push(id);
      }
      const temporary = await this.#stage([...next.values()]);
      let nativeCommitted = false;
      try {
        await coordinate(paths, async nativeMove => {
          await nativeMove(paths);
          nativeCommitted = true;
          try {
            await rename(temporary, this.path);
          } catch (error) {
            try {
              await nativeMove({ source: paths.destination, destination: paths.source });
              nativeCommitted = false;
            } catch (rollback) {
              throw new AggregateError([error, rollback], `Workspace registry publication and project rollback failed. Prepared registry: ${temporary}`);
            }
            throw error;
          }
          for (const [id, entry] of next) this.#workspaces.set(id, entry);
          for (const id of movedIds) this.#unavailable.delete(id);
        });
      } finally {
        if (!nativeCommitted) await rm(temporary, { force: true }).catch(() => undefined);
      }
    });
  }

  #write<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.#writes.then(operation, operation);
    this.#writes = run.catch(() => undefined);
    return run;
  }

  /** Path-insensitive lookup: win32 compares case-insensitively. */
  #findByPath(canonicalPath: string): StoredWorkspace | undefined {
    for (const entry of this.#workspaces.values()) {
      if (samePath(entry.canonicalPath, canonicalPath)) return entry;
    }
    return undefined;
  }

  async #stage(workspaces: StoredWorkspace[]): Promise<string> {
    await mkdir(dirname(this.path), { recursive: true });
    const file: StoredRegistryFile = {
      ...(this.#activeWorkspaceId === undefined ? {} : { activeWorkspaceId: this.#activeWorkspaceId }),
      workspaces,
    };
    const temporary = `${this.path}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(temporary, `${JSON.stringify(file, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
    });
    return temporary;
  }

  async #flush(): Promise<void> {
    await rename(await this.#stage(this.list().map(({ unavailable, ...entry }) => entry)), this.path);
  }

  async #saveRecoveryCopy(): Promise<void> {
    await copyFile(this.path, `${this.path}.recovery-${randomBytes(6).toString("hex")}.json`);
  }
}

/** Canonical directory path: `resolve`, then `realpath` on win32 and darwin (best-effort). */
async function canonicalizeDirectory(dir: string): Promise<string> {
  return canonicalWorkspacePath(dir);
}

function samePath(left: string, right: string): boolean {
  if (process.platform === "win32") {
    return left.toLowerCase() === right.toLowerCase();
  }
  return process.platform === "darwin" ? sameWorkspacePath(left, right) : left === right;
}
