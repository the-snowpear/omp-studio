import type { WorkspaceId, WorkspaceListReadModel } from "@omp-studio/client-contract";
import type { RemoteInventory, RemoteTargetKind } from "../../../desktop/src/remote/shared";
import { buildRemoteHostBadge, type RemoteHostBadgeInfo } from "./remoteHostBadge";

export interface UnifiedProjectItem {
  readonly key: string;
  readonly targetId: string | null;
  readonly targetKind: RemoteTargetKind | "local";
  readonly workspaceId: WorkspaceId;
  readonly name: string;
  readonly root: string;
  readonly lastOpenedAt?: string;
  readonly active: boolean;
  readonly unavailable?: boolean;
  /** True for local workspaces and connected remote workspaces confirmed by live catalog. */
  readonly live: boolean;
  readonly badge?: RemoteHostBadgeInfo;
}

export function unifiedProjectKey(targetId: string | null, workspaceId: string): string {
  return `${targetId ?? "local"}:${workspaceId}`;
}

export interface BuildUnifiedProjectsInput {
  readonly activeTargetId: string | null;
  readonly activeWorkspaceId?: string | undefined;
  readonly localWorkspaces?: WorkspaceListReadModel | undefined;
  readonly targetCatalogs: ReadonlyMap<string | null, WorkspaceListReadModel>;
  readonly inventory: RemoteInventory;
  readonly zh: boolean;
}

/**
 * Merges local workspaces with live & bookmarked SSH/WSL remote workspaces into
 * one stably sorted list for the sidebar, topbar switcher, and composer switcher.
 */
export function buildUnifiedProjects({
  activeTargetId,
  activeWorkspaceId,
  localWorkspaces,
  targetCatalogs,
  inventory,
  zh,
}: BuildUnifiedProjectsInput): readonly UnifiedProjectItem[] {
  const items: UnifiedProjectItem[] = [];
  const seen = new Set<string>();

  const localModel = localWorkspaces ?? targetCatalogs.get(null);
  if (localModel) {
    for (const workspace of localModel.workspaces) {
      const id = workspace.workspaceId;
      const key = unifiedProjectKey(null, String(id));
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({
        key,
        targetId: null,
        targetKind: "local",
        workspaceId: id,
        name: workspace.name,
        root: workspace.root ?? "",
        lastOpenedAt: workspace.lastOpenedAt,
        active: activeTargetId === null && (activeWorkspaceId ? String(id) === activeWorkspaceId : workspace.active),
        ...(workspace.unavailable ? { unavailable: true } : {}),
        live: true,
      });
    }
  }

  for (const profile of inventory.profiles) {
    const status = inventory.statuses.find((entry) => entry.id === profile.id);
    const badge = buildRemoteHostBadge(profile, status, zh);
    const targetKind: RemoteTargetKind = profile.kind === "wsl" ? "wsl" : "ssh";
    const connected = status?.state === "connected";
    const liveModel = connected ? targetCatalogs.get(profile.id) : undefined;

    const liveById = new Map(liveModel?.workspaces.map(workspace => [String(workspace.workspaceId), workspace]));
    for (const workspace of profile.workspaces ?? liveModel?.workspaces ?? []) {
      const id = workspace.workspaceId as WorkspaceId;
      const key = unifiedProjectKey(profile.id, id);
      if (seen.has(key)) continue;
      seen.add(key);
      const live = liveById.get(id);
      items.push({
        key,
        targetId: profile.id,
        targetKind,
        workspaceId: id,
        name: workspace.name,
        root: workspace.root ?? "",
        ...(workspace.lastOpenedAt ? { lastOpenedAt: workspace.lastOpenedAt } : {}),
        active: activeTargetId === profile.id && (activeWorkspaceId ? id === activeWorkspaceId : Boolean(live?.active)),
        ...(live?.unavailable ? { unavailable: true } : {}),
        live: Boolean(live),
        badge,
      });
    }
  }

  // Stable sort by display name (matching sidebarProjectOrder), then target, then id.
  return items.sort(
    (left, right) =>
      left.name.localeCompare(right.name)
      || (left.targetId ?? "").localeCompare(right.targetId ?? "")
      || String(left.workspaceId).localeCompare(String(right.workspaceId)),
  );
}
