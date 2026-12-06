import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { test } from "node:test";
import type { SessionBinding, ThreadId } from "@omp-studio/studio-protocol";
import { createWorkspaceMoveService, StudioHostError, ThreadBindingStore, WorkspaceRegistry } from "../src/index.js";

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
    await assert.rejects(move(workspaceId, destination), error => error instanceof StudioHostError && error.code === "INVALID_ARGUMENT");
  }
  await assert.rejects(move(workspaceId, target), error => error instanceof StudioHostError && error.code === "COMMAND_BLOCKED" && /same filesystem/i.test(error.message));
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

test("workspace move retains actionable errors for unavailable sources and profile protection", async t => {
  const root = await mkdtemp(join(tmpdir(), "studio-workspace-move-errors-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "before");
  const target = join(root, "after");
  await mkdir(source);
  const registry = new WorkspaceRegistry(join(source, "profile", "workspaces.json"));
  const project = await registry.upsertByPath(source);
  const move = createWorkspaceMoveService({ registry, coordinate: async () => assert.fail("unsafe move must not stop residents") });
  await assert.rejects(move("missing", target), error => error instanceof StudioHostError && error.code === "INVALID_ARGUMENT");
  await assert.rejects(move(project.workspaceId, target), error => error instanceof StudioHostError && error.code === "COMMAND_BLOCKED" && /Studio profile/.test(error.message));
  await rm(source, { recursive: true });
  await assert.rejects(move(project.workspaceId, target), error => error instanceof StudioHostError && error.code === "CAPABILITY_UNAVAILABLE");
});

test("workspace move uses the real source path through an aliased ancestor", async t => {
  const root = await mkdtemp(join(tmpdir(), "studio-workspace-move-alias-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const actual = join(root, "actual");
  const alias = join(root, "alias");
  await mkdir(join(actual, "before", "child"), { recursive: true });
  await symlink(actual, alias, process.platform === "win32" ? "junction" : "dir");
  const registry = new WorkspaceRegistry(join(root, "profile", "workspaces.json"));
  const project = await registry.upsertByPath(join(alias, "before"));
  const child = await registry.upsertByPath(join(alias, "before", "child"), undefined, undefined, false);
  const source = await realpath(join(alias, "before"));
  const target = join(await realpath(root), "after");
  const move = createWorkspaceMoveService({ registry, coordinate: async (paths, publish) => {
    assert.equal(paths.source, source);
    await publish(next => rename(next.source, next.destination));
  } });
  await move(project.workspaceId, target);
  assert.equal(registry.get(project.workspaceId)?.canonicalPath, target);
  assert.equal(registry.get(child.workspaceId)?.canonicalPath, join(target, "child"));
});

test("moving restored projects clears root and child unavailability without clearing other records", async t => {
  const root = await mkdtemp(join(tmpdir(), "studio-workspace-move-restored-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "before");
  const target = join(root, "after");
  const other = join(root, "other");
  await mkdir(join(source, "child"), { recursive: true });
  await mkdir(other);
  const registry = new WorkspaceRegistry(join(root, "profile", "workspaces.json"));
  const project = await registry.upsertByPath(source);
  const child = await registry.upsertByPath(join(source, "child"), undefined, undefined, false);
  const unrelated = await registry.upsertByPath(other, undefined, undefined, false);
  const parked = join(root, "parked");
  await rename(source, parked);
  await rm(other, { recursive: true });
  await registry.refreshAvailability();
  await rename(parked, source);
  for (const entry of [project, child, unrelated]) assert.equal(registry.get(entry.workspaceId)?.unavailable, true);
  const move = createWorkspaceMoveService({ registry, coordinate: async (_paths, publish) => {
    await publish(paths => rename(paths.source, paths.destination));
  } });
  await move(project.workspaceId, target);
  assert.equal(registry.get(project.workspaceId)?.unavailable, undefined);
  assert.equal(registry.get(child.workspaceId)?.unavailable, undefined);
  assert.equal(registry.get(unrelated.workspaceId)?.unavailable, true);
});
