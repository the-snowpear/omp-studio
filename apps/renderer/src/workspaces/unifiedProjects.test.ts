import { describe, expect, it } from "vitest";
import type { WorkspaceId, WorkspaceListReadModel } from "@omp-studio/client-contract";
import type { RemoteConnectionProfile, RemoteInventory } from "../../../desktop/src/remote/shared";
import { buildUnifiedProjects } from "./unifiedProjects";

describe("unifiedProjects", () => {
  it("merges local, connected remote, and offline bookmarked remote projects in stable name order", () => {
    const localModel: WorkspaceListReadModel = {
      activeWorkspaceId: "local-1" as WorkspaceId,
      workspaces: [
        { workspaceId: "local-1" as WorkspaceId, name: "zeta-local", root: "D:/zeta", lastOpenedAt: "2026-12-10T00:00:00Z", active: true },
      ],
    };
    const liveSshModel: WorkspaceListReadModel = {
      activeWorkspaceId: "ssh-ws-1" as WorkspaceId,
      workspaces: [
        { workspaceId: "ssh-ws-1" as WorkspaceId, name: "alpha-api", root: "/srv/alpha", lastOpenedAt: "2026-12-10T01:00:00Z", active: true },
      ],
    };
    const offlineProfile: RemoteConnectionProfile = {
      id: "ssh-offline",
      name: "gpu-server",
      host: "gpu.internal",
      user: "ml",
      platform: "linux",
      workspaces: [
        { workspaceId: "gpu-ws-1", name: "middle-train", root: "/data/train" },
      ],
    };
    const inventory: RemoteInventory = {
      profiles: [
        { id: "ssh-live", name: "prod-01", host: "10.0.0.1", user: "dev", platform: "linux" },
        offlineProfile,
      ],
      statuses: [
        { id: "ssh-live", state: "connected", platform: "linux" },
        { id: "ssh-offline", state: "disconnected" },
      ],
      activeId: null,
    };

    const items = buildUnifiedProjects({
      activeTargetId: null,
      activeWorkspaceId: "local-1",
      localWorkspaces: localModel,
      targetCatalogs: new Map([[null, localModel], ["ssh-live", liveSshModel]]),
      inventory,
      zh: true,
    });

    expect(items.map((item) => item.name)).toEqual(["alpha-api", "middle-train", "zeta-local"]);
    expect(items[0]).toMatchObject({ targetId: "ssh-live", targetKind: "ssh", live: true });
    expect(items[0]!.badge?.tone).toBe("connected");
    expect(items[1]).toMatchObject({ targetId: "ssh-offline", targetKind: "ssh", live: false });
    expect(items[1]!.badge?.tone).toBe("offline");
    expect(items[2]).toMatchObject({ targetId: null, targetKind: "local", active: true, live: true });
  });

  it("honors Desktop bookmark removals even when a connected catalog still lists the old project", () => {
    const workspaceId = "old" as WorkspaceId;
    const items = buildUnifiedProjects({
      activeTargetId: null,
      inventory: {
        profiles: [{ id: "gpu", host: "gpu", name: "GPU", workspaces: [] }],
        statuses: [{ id: "gpu", state: "connected" }],
      },
      targetCatalogs: new Map([["gpu", { workspaces: [{
        workspaceId, name: "Removed", root: "/old", lastOpenedAt: "2026-12-10T00:00:00Z", active: true,
      }] }]]),
      zh: false,
    });
    expect(items).toEqual([]);
  });
});
