/**
 * OMP workspace adapter: thin sanitizing seam over the Host-owned
 * {@link WorkspaceRegistry}.
 *
 * The registry is the only place workspace paths are resolved. This adapter
 * maps stored records to `WorkspaceListReadModel`: `workspaceId / name /
 * lastOpenedAt / active` plus `root` — the canonical folder the operator
 * picked, published for display only (the workbench shows it as the project
 * address). Workspace file/tree operations resolve against the registry;
 * the explicit openPath command registers a user-selected absolute directory.
 *
 * `pickDirectory` is injected (the Desktop composition root supplies the
 * Electron dialog); returning `undefined` means the user cancelled and the
 * adapter throws a code-carrying error the facade maps to a non-completed
 * receipt.
 */

import type { WorkspaceId, WorkspaceListReadModel, WorkspaceRecord } from "@omp-studio/client-contract";
import { isAbsolute } from "node:path";
import type { StoredWorkspace, WorkspaceRegistry } from "@omp-studio/studio-host";

import { sanitizeDisplayText } from "./read-models.js";
import { hostText } from "./locale.js";
import type { HostWorkspaceService } from "./services.js";

/** Thrown when the user cancels the directory picker. */
export class WorkspacePickCancelledError extends Error {
  readonly code = "UNAVAILABLE" as const;

  constructor() {
    super("directory picker cancelled");
    this.name = "WorkspacePickCancelledError";
  }
}

export interface OmpWorkspaceAdapterOptions {
  readonly registry: WorkspaceRegistry;
  /** Open the system directory picker; `undefined` = user cancelled. */
  readonly pickDirectory: () => Promise<string | undefined>;
  /** Desktop binds the active view to the selected workspace. */
  readonly onActivated?: (workspace: StoredWorkspace) => Promise<void>;
  /** Reports whether the active Runtime is bound to this workspace. */
  readonly isRuntimeBound?: (workspaceId: WorkspaceId) => boolean;
  readonly onDeactivated?: () => Promise<void>;
  /**
   * Bulk-delete every session recorded under a working directory, used when a
   * workspace is removed with `deleteSessions`.
   */
  readonly deleteWorkspaceSessions?: (cwd: string) => Promise<{ readonly deleted: number; readonly warnings: number }>;
  readonly moveWorkspace?: (workspaceId: WorkspaceId, destination: string) => Promise<void>;
  readonly now?: () => string;
  readonly chatWorkspaceId?: WorkspaceId;
}

const NAME_MAX = 80;

/** Map a stored record to its public row (`root` is display-only, see the header). */
function toRecord(stored: StoredWorkspace, activeId: string | undefined): WorkspaceRecord {
  const name = sanitizeDisplayText(stored.name, NAME_MAX) ?? "Untitled project";
  return {
    workspaceId: stored.workspaceId as WorkspaceId,
    name,
    root: stored.canonicalPath,
    lastOpenedAt: stored.lastOpenedAt,
    active: stored.workspaceId === activeId,
    ...(stored.unavailable ? { unavailable: true as const } : {}),
  };
}

function toModel(registry: WorkspaceRegistry, chatWorkspaceId?: WorkspaceId): WorkspaceListReadModel {
  const activeId = registry.activeWorkspaceId && !registry.get(registry.activeWorkspaceId)?.managed ? registry.activeWorkspaceId : undefined;
  return {
    workspaces: registry.list().filter(entry => !entry.managed).map((entry) => toRecord(entry, activeId)),
    ...(activeId === undefined ? {} : { activeWorkspaceId: activeId as WorkspaceId }),
    ...(chatWorkspaceId === undefined ? {} : { chatWorkspaceId }),
  };
}

export function createOmpWorkspaceService(options: OmpWorkspaceAdapterOptions): HostWorkspaceService {
  const now = options.now ?? (() => new Date().toISOString());
  const model = () => toModel(options.registry, options.chatWorkspaceId);
  const activate = async (stored: StoredWorkspace): Promise<void> => {
    if (stored.managed) throw new Error(hostText("项目记录已不存在", "Project record no longer exists"));
    if (options.onActivated === undefined) return;
    await options.onActivated(stored);
  };

  let removal: Promise<unknown> = Promise.resolve();
  return {
    ...(options.moveWorkspace ? { async move(input: { readonly workspaceId: WorkspaceId; readonly destination: string }) {
      await options.moveWorkspace!(input.workspaceId, input.destination);
      return model();
    } } : {}),
    async list(): Promise<WorkspaceListReadModel> {
      const previous = options.registry.activeWorkspaceId;
      await options.registry.refreshAvailability();
      const active = options.registry.activeWorkspaceId;
      if (active !== undefined && active !== previous) await activate(options.registry.get(active)!);
      return model();
    },

    async forgetUnavailable(): Promise<WorkspaceListReadModel> {
      const previous = options.registry.activeWorkspaceId;
      await options.registry.forgetUnavailable();
      const active = options.registry.activeWorkspaceId;
      if (active !== undefined && active !== previous) await activate(options.registry.get(active)!);
      return model();
    },

    remove(input): Promise<WorkspaceListReadModel> {
      const pending = removal.then(async () => {
        const stored = options.registry.get(input.workspaceId);
        if (!stored || stored.managed) throw new Error(hostText("项目记录已不存在", "Project record no longer exists"));
        if (input.deleteSessions === true) {
          if (!options.deleteWorkspaceSessions) {
            throw new Error(hostText("此 Host 无法删除项目会话", "Session cleanup is not available on this Host"));
          }
          const { deleted, warnings } = await options.deleteWorkspaceSessions(stored.canonicalPath);
          if (warnings > 0) {
            throw new Error(hostText(
              `已删除 ${deleted} 条会话，${warnings} 条未能完成删除或清理。项目仍在列表中。`,
              `Deleted ${deleted} sessions. Deletion or cleanup was incomplete for ${warnings}. The project is still in the list.`,
            ));
          }
        }
        const previous = options.registry.activeWorkspaceId;
        await options.registry.remove(input.workspaceId);
        const active = options.registry.activeWorkspaceId;
        if (active !== previous) {
          if (active === undefined) await options.onDeactivated?.();
          else await activate(options.registry.get(active)!);
        }
        return model();
      });
      removal = pending.catch(() => undefined);
      return pending;
    },

    async open(input: { readonly workspaceId: WorkspaceId }): Promise<WorkspaceListReadModel> {
      if (options.registry.get(input.workspaceId)?.managed) throw new Error(hostText("项目记录已不存在", "Project record no longer exists"));
      const wasActive = options.registry.activeWorkspaceId === input.workspaceId;
      const stored = await options.registry.touch(input.workspaceId, now());
      // A managed session may be selected while the registry still points to
      // this project. Rebind whenever its Worker is not the active one.
      if (!wasActive || options.isRuntimeBound?.(input.workspaceId) === false) {
        await activate(stored);
      }
      return model();
    },

    async pick(input?: { readonly name?: string }): Promise<WorkspaceListReadModel> {
      const dir = await options.pickDirectory();
      if (dir === undefined) {
        throw new WorkspacePickCancelledError();
      }
      const displayName = input?.name === undefined ? undefined : sanitizeDisplayText(input.name, NAME_MAX);
      const stored = await options.registry.upsertByPath(dir, now(), displayName);
      await activate(stored);
      return model();
    },

    async openPath(input): Promise<WorkspaceListReadModel> {
      if (typeof input.path !== "string" || input.path.includes("\0") || !isAbsolute(input.path)) throw new Error(hostText("项目路径必须是绝对目录路径", "Project path must be an absolute directory path"));
      const stored = await options.registry.upsertByPath(input.path, now());
      await activate(stored);
      return model();
    },
  };
}
