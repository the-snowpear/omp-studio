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
import { canonicalWorkspacePath, relativeWorkspacePath, sameWorkspacePath } from "./workspace-path.js";

export interface WorkspaceMovePaths { readonly source: string; readonly destination: string }

/** Host-internal stored workspace record. Never crosses into a contract shape. */
export interface StoredWorkspace {
  /** Random opaque identity, e.g. randomBytes(16).toString("base64url"). */
  workspaceId: string;
  /** Canonical absolute directory path. Host-only. */
  canonicalPath: string;
  /** User-facing display name; defaults to the basename of {@link canonicalPath}. */
  name: string;
  /** ISO last-opened timestamp. */
  lastOpenedAt: string;
  /** Current directory availability; recomputed from disk, never persisted. */
  unavailable?: true;
  managed?: "canvas";
}

/** Persisted file shape: the active id plus the workspace list. */
interface StoredRegistryFile {
  activeWorkspaceId?: string;
  workspaces: StoredWorkspace[];
}

function assertStoredWorkspace(value: unknown): asserts value is StoredWorkspace {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Workspace registry entry must be an object");
  }
  const entry = value as Record<string, unknown>;
  if (entry.managed !== undefined && entry.managed !== "canvas") throw new TypeError("Invalid workspace owner");
  for (const key of ["workspaceId", "canonicalPath", "name", "lastOpenedAt"]) {
    if (typeof entry[key] !== "string" || (entry[key] as string).length === 0) {
      throw new TypeError(`Workspace registry ${key} is invalid`);
    }
  }
}

export class WorkspaceRegistry {
  readonly #workspaces = new Map<string, StoredWorkspace>();
  readonly #unavailable = new Set<string>();
  #activeWorkspaceId: string | undefined;
  #writes: Promise<unknown> = Promise.resolve();

  constructor(readonly path: string) {}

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
    for (const entry of file.workspaces) {
      assertStoredWorkspace(entry);
      this.#workspaces.set(entry.workspaceId, structuredClone(entry));
    }
    if (file.activeWorkspaceId !== undefined) {
      if (typeof file.activeWorkspaceId !== "string" || !this.#workspaces.has(file.activeWorkspaceId)) {
        throw new TypeError("Workspace registry activeWorkspaceId is invalid");
      }
      this.#activeWorkspaceId = file.activeWorkspaceId;
    }
    await this.refreshAvailability();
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
      ...structuredClone(entry),
      ...(this.#unavailable.has(workspaceId) ? { unavailable: true as const } : {}),
    };
  }

  get activeWorkspaceId(): string | undefined {
    return this.#activeWorkspaceId;
  }

  /** A removed/moved project must not remain the startup execution directory. */
  refreshAvailability(): Promise<void> {
    return this.#write(() => this.#refreshAvailability());
  }

  async #refreshAvailability(): Promise<void> {
    const unavailable = await Promise.all([...this.#workspaces.values()].map(async entry => {
      try {
        const metadata = await lstat(entry.canonicalPath);
        return !metadata.isDirectory() || metadata.isSymbolicLink() ? entry.workspaceId : undefined;
      } catch (error) {
        if (["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) return entry.workspaceId;
        throw error;
      }
    }));
    this.#unavailable.clear();
    for (const id of unavailable) if (id !== undefined) this.#unavailable.add(id);
    if (this.#activeWorkspaceId !== undefined && (this.#unavailable.has(this.#activeWorkspaceId) || this.get(this.#activeWorkspaceId)?.managed)) {
      await this.#saveRecoveryCopy();
      this.#activeWorkspaceId = this.list().find(entry => !entry.unavailable && !entry.managed)?.workspaceId;
      await this.#flush();
    }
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
  upsertByPath(dir: string, nowIso: string = new Date().toISOString(), displayName?: string, activate = true, managed?: "canvas"): Promise<StoredWorkspace> {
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
        const refreshed: StoredWorkspace = {
          ...existing,
          canonicalPath,
          ...(displayName === undefined ? {} : { name: displayName }),
          lastOpenedAt: nowIso,
        };
        this.#workspaces.set(refreshed.workspaceId, refreshed);
        this.#unavailable.delete(refreshed.workspaceId);
        if (activate && !existing.managed) this.#activeWorkspaceId = refreshed.workspaceId;
        await this.#flush();
        return structuredClone(refreshed);
      }
      const created: StoredWorkspace = {
        workspaceId: randomBytes(16).toString("base64url"),
        canonicalPath,
        ...(managed ? { managed } : {}),
        name: displayName ?? basename(canonicalPath),
        lastOpenedAt: nowIso,
      };
      this.#workspaces.set(created.workspaceId, created);
      if (activate && !managed) this.#activeWorkspaceId = created.workspaceId;
      await this.#flush();
      return structuredClone(created);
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
      return structuredClone(refreshed);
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
        next.set(id, { ...entry, canonicalPath, ...(entry.name === basename(entry.canonicalPath) ? { name: basename(canonicalPath) } : {}) });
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
