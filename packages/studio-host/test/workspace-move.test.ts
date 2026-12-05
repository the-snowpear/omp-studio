import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { test } from "node:test";
import type { SessionBinding, ThreadId } from "@omp-studio/studio-protocol";
import { createWorkspaceMoveService, ThreadBindingStore, WorkspaceRegistry } from "../src/index.js";

test("workspace move validates destinations before stopping residents and invoking the native path", async t => {
  const root = await mkdtemp(join(tmpdir(), "studio-workspace-move-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "before");
  const target = join(root, "after");
  await mkdir(source);
  const registry = new WorkspaceRegistry(join(root, "profile", "workspaces.json"));
  const { workspaceId } = await registry.upsertByPath(source);
  let coordinated = 0;
  const move = createWorkspaceMoveService({ registry, device: async path => dirname(path) === root ? 1 : 2,
    coordinate: async () => { coordinated++; } });
  for (const destination of ["relative", root + sep + ".." + sep + "out", target + "\0", source, join(source, "child"), join(target, "missing", "child"), root]) {
    await assert.rejects(move(workspaceId, destination));
  }
  await assert.rejects(move(workspaceId, target), /same filesystem/i);
  assert.equal(coordinated, 0);
  assert.equal(registry.get(workspaceId)?.canonicalPath, source);
});

test("native rollback keeps the old registry and a successful move retains workspace, thread and pin identities", async t => {
  const root = await mkdtemp(join(tmpdir(), "studio-workspace-move-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "before");
  const target = join(root, "after");
  await mkdir(join(source, "nested"), { recursive: true });
  const registry = new WorkspaceRegistry(join(root, "profile", "workspaces.json"));
  const project = await registry.upsertByPath(source);
  const nested = await registry.upsertByPath(join(source, "nested"), undefined, "Nested display name", false);
  const bindings = new ThreadBindingStore(join(root, "profile", "bindings.json"));
  const threadId = "thread" as ThreadId;
  await bindings.bind({ threadId, workspaceId: project.workspaceId, ompSessionId: "session" } as SessionBinding, "executable");
  const pins = join(root, "profile", "session-pins.json");
  await writeFile(pins, JSON.stringify(["session"]));
  const steps: string[] = [];
  let blocked = true;
  const move = createWorkspaceMoveService({ registry, coordinate: async (_paths, publish) => {
    steps.push("workers stopped");
    await publish(async paths => {
      steps.push("native move");
      await rename(paths.source, paths.destination);
      if (blocked) {
        await rename(paths.destination, paths.source);
        throw new Error("native rollback");
      }
      assert.equal(registry.get(project.workspaceId)?.canonicalPath, source);
    });
    steps.push("history invalidated");
  } });
  await assert.rejects(move(project.workspaceId, target), /native rollback/);
  const reloaded = new WorkspaceRegistry(registry.path);
  await reloaded.load();
  assert.equal(reloaded.get(project.workspaceId)?.canonicalPath, source);
  blocked = false;
  await move(project.workspaceId, target);
  await reloaded.load();
  assert.equal(reloaded.activeWorkspaceId, project.workspaceId);
  assert.equal(reloaded.get(project.workspaceId)?.canonicalPath, target);
  assert.equal(reloaded.get(nested.workspaceId)?.canonicalPath, join(target, "nested"));
  assert.equal(reloaded.get(nested.workspaceId)?.name, "Nested display name");
  assert.equal(bindings.get(threadId)?.binding.workspaceId, project.workspaceId);
  assert.deepEqual(JSON.parse(await readFile(pins, "utf8")), ["session"]);
  assert.deepEqual(steps, ["workers stopped", "native move", "workers stopped", "native move", "history invalidated"]);
});
