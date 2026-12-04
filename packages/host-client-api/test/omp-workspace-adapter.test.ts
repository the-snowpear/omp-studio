import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { WorkspaceId } from "@omp-studio/client-contract";
import { WorkspaceRegistry } from "@omp-studio/studio-host";

import { createOmpWorkspaceService } from "../src/omp-workspace-adapter.js";

test("workspace lists reuse availability briefly, while recovery and opening still check disk", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "omp-workspace-adapter-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let clock = 0;
  const registry = new WorkspaceRegistry(join(root, "workspaces.json"), { now: () => clock });
  const live = join(root, "live"), returning = join(root, "returning");
  await Promise.all([live, returning].map(dir => mkdir(dir)));
  const fallback = await registry.upsertByPath(live, "2026-08-14T00:00:00.000Z");
  const active = await registry.upsertByPath(returning, "2026-08-14T01:00:00.000Z");
  const activated: string[] = [];
  const service = createOmpWorkspaceService({
    registry,
    pickDirectory: async () => undefined,
    onActivated: async stored => { activated.push(stored.workspaceId); },
  });
  assert.equal((await service.list()).activeWorkspaceId, active.workspaceId);
  await rm(returning, { recursive: true });
  const cached = await service.list();
  assert.equal(cached.activeWorkspaceId, active.workspaceId);
  assert.equal(cached.workspaces.find(entry => entry.workspaceId === active.workspaceId)?.unavailable, undefined);

  clock += 5_000;
  const refreshed = await service.list();
  assert.equal(refreshed.activeWorkspaceId, fallback.workspaceId);
  assert.equal(refreshed.workspaces.find(entry => entry.workspaceId === active.workspaceId)?.unavailable, true);
  assert.deepEqual(activated, [fallback.workspaceId]);

  await mkdir(returning);
  const recovered = await service.forgetUnavailable!();
  assert.equal(recovered.workspaces.length, 2, "recovery must recheck paths before forgetting records");
  assert.equal(recovered.workspaces.find(entry => entry.workspaceId === active.workspaceId)?.unavailable, undefined);
  const workspaceId = active.workspaceId as WorkspaceId;
  assert.equal((await service.open({ workspaceId })).activeWorkspaceId, active.workspaceId);
  await rm(returning, { recursive: true });
  await assert.rejects(() => service.open({ workspaceId }), /no longer exists/);
});
