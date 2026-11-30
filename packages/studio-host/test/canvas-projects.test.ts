import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { CanvasProjectStore, WorkspaceRegistry, type CanvasProjectPorts } from "../src/index.js";

test("canvas projects keep a private workspace, recover damaged documents and retain the project on incomplete cleanup", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "studio-canvas-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const registry = new WorkspaceRegistry(join(root, "registry.json"));
  const ordinary = join(root, "ordinary");
  await mkdir(ordinary);
  const active = await registry.upsertByPath(ordinary);
  let warnings = 1;
  const cleaned: string[] = [];
  const store = new CanvasProjectStore(join(root, "canvases"), {
    registerWorkspace: async (dir, name) =>
      (await registry.upsertByPath(dir, undefined, name, false, "canvas")).workspaceId,
    removeWorkspace: async (id) => { if (registry.get(id)) await registry.remove(id); },
    workspaceCwd: async (id) => registry.get(id)?.canonicalPath,
    openSession: async () => ({ sessionId: "canvas-session" }),
    deleteSessions: async () => ({ deleted: 0, warnings }),
    deleteArtifacts: async (id) => {
      cleaned.push(id);
    },
  });
  const project = await store.create({ name: "Poster" });
  const id = project.projectId,
    dir = join(root, "canvases", id);
  assert.equal(registry.activeWorkspaceId, active.workspaceId);
  assert.equal(registry.get(project.workspaceId)?.managed, "canvas");
  await registry.remove(active.workspaceId);
  assert.equal(registry.activeWorkspaceId, undefined);
  const { document } = await store.read(id);
  const saved = await store.save(
    id,
    { ...document, nodes: [{ id: "cover", kind: "image", artifactId: "library-image", x: 16, y: 32 }] },
    0,
  );
  assert.equal(saved.project.coverArtifactId, "library-image");
  assert.equal(saved.revision, 1);
  await assert.rejects(store.save(id, document, 0), { code: "STATE_VERSION_CONFLICT" });
  await writeFile(join(dir, "canvas.json"), "{");
  assert.deepEqual((await store.read(id)).document, document);
  assert.ok((await readdir(dir)).some((file) => file.startsWith("canvas.json.corrupt-")));
  await assert.rejects(store.delete(id, true));
  assert.equal((await store.list()).length, 1);
  assert.deepEqual(cleaned, []);
  warnings = 0;
  await store.delete(id, true);
  assert.deepEqual(cleaned, [project.workspaceId]);
  assert.equal(registry.get(project.workspaceId), undefined);
  assert.deepEqual(await store.list(), []);
  await assert.rejects(stat(dir), { code: "ENOENT" });
});

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "studio-canvas-session-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const registry = new WorkspaceRegistry(join(root, "registry.json"));
  let nextSession = 0;
  const ports: CanvasProjectPorts = {
    registerWorkspace: async (dir, name) => (await registry.upsertByPath(dir, undefined, name, false, "canvas")).workspaceId,
    removeWorkspace: async id => { if (registry.get(id)) await registry.remove(id); },
    workspaceCwd: async id => registry.get(id)?.canonicalPath,
    openSession: async (_workspace, bound) => ({ sessionId: bound ?? `canvas-${++nextSession}` }),
    deleteSessions: async () => ({ deleted: 0, warnings: 0 }),
    deleteArtifacts: async () => {},
  };
  const directory = join(root, "canvases");
  const store = new CanvasProjectStore(directory, ports);
  return { root, directory, registry, ports, store };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test("concurrent canvas opens and reopening share the Host-owned session binding", async t => {
  const { store, ports } = await fixture(t);
  const project = await store.create({ name: "Shared" });
  const entered = deferred(), finish = deferred();
  let fresh = 0;
  const bindings: Array<string | undefined> = [];
  ports.openSession = async (_workspace, bound) => {
    bindings.push(bound);
    if (!bound) {
      fresh++;
      entered.resolve();
      await finish.promise;
    }
    return { sessionId: bound ?? "shared-session" };
  };
  const first = store.ensureSession(project.projectId);
  await entered.promise;
  const second = store.ensureSession(project.projectId);
  finish.resolve();
  const opened = await Promise.all([first, second]);
  assert.equal(fresh, 1);
  assert.deepEqual(bindings, [undefined, "shared-session"]);
  assert.deepEqual(opened.map(row => row.sessionId), ["shared-session", "shared-session"]);
  assert.equal((await store.ensureSession(project.projectId)).sessionId, "shared-session");
  assert.equal((await store.read(project.projectId)).project.sessionId, "shared-session");
});

test("canvas deletion waits for session startup before sweeping, and cannot reopen afterward", async t => {
  const { store, ports, registry } = await fixture(t);
  const project = await store.create({ name: "Opening" });
  const entered = deferred(), finish = deferred();
  let resident: string | undefined, starts = 0;
  const removed: string[] = [];
  ports.openSession = async () => {
    starts++;
    entered.resolve();
    await finish.promise;
    resident = "starting-session";
    return { sessionId: resident };
  };
  ports.deleteSessions = async cwd => {
    assert.equal(cwd, registry.get(project.workspaceId)?.canonicalPath);
    if (resident) removed.push(resident);
    resident = undefined;
    return { deleted: removed.length, warnings: 0 };
  };
  const opening = store.ensureSession(project.projectId);
  await entered.promise;
  const deleting = store.delete(project.projectId, false);
  await Promise.resolve();
  assert.deepEqual(removed, []);
  finish.resolve();
  await opening;
  await deleting;
  assert.deepEqual(removed, ["starting-session"]);
  await assert.rejects(store.ensureSession(project.projectId));
  assert.equal(starts, 1);
  assert.equal(registry.get(project.workspaceId), undefined);
});

test("a failed session binding commit releases its newly launched Worker and can retry", async t => {
  const { store, ports, directory } = await fixture(t);
  const project = await store.create({ name: "Commit" });
  const index = join(directory, "projects.json"), backup = join(directory, "saved-index.json");
  let fail = true, released = 0;
  ports.openSession = async (_workspace, bound) => {
    assert.equal(bound, undefined);
    if (fail) {
      await rename(index, backup);
      await mkdir(index);
    }
    return { sessionId: "new-session", rollback: async () => { released++; } };
  };
  await assert.rejects(store.ensureSession(project.projectId));
  assert.equal(released, 1);
  await rm(index, { recursive: true });
  await rename(backup, index);
  assert.equal((await store.read(project.projectId)).project.sessionId, undefined);
  fail = false;
  assert.equal((await store.ensureSession(project.projectId)).sessionId, "new-session");
  assert.equal(released, 1);
});

test("a canvas resume failure preserves its old binding rather than starting fresh", async t => {
  const { store, ports } = await fixture(t);
  const project = await store.create({ name: "Resume" });
  const opened = await store.ensureSession(project.projectId);
  const resumed: Array<string | undefined> = [];
  ports.openSession = async (_workspace, bound) => {
    resumed.push(bound);
    throw new Error("Resume handshake failed");
  };
  await assert.rejects(store.ensureSession(project.projectId), /Resume handshake failed/u);
  assert.deepEqual(resumed, [opened.sessionId]);
  assert.equal((await store.read(project.projectId)).project.sessionId, opened.sessionId);
});

test("canvas cleanup uses the registry cwd when its state directory is an alias", async t => {
  const { root, ports, registry } = await fixture(t);
  const real = join(root, "real"), alias = join(root, "alias");
  await mkdir(real);
  await symlink(real, alias, process.platform === "win32" ? "junction" : "dir");
  const store = new CanvasProjectStore(join(alias, "canvases"), ports);
  const project = await store.create({ name: "Canonical" });
  const expected = registry.get(project.workspaceId)!.canonicalPath;
  let swept: string | undefined;
  ports.deleteSessions = async cwd => { swept = cwd; return { deleted: 0, warnings: 0 }; };
  await store.delete(project.projectId, false);
  assert.equal(swept, expected);
});

for (const afterRemoval of [false, true]) test(`canvas deletion retries after a late workspace cleanup failure (removed=${afterRemoval})`, async t => {
  const { store, ports, directory, registry } = await fixture(t);
  const project = await store.create({ name: "Retry deletion" });
  const remove = ports.removeWorkspace;
  let fail = true;
  ports.removeWorkspace = async id => {
    if (afterRemoval || !fail) await remove(id);
    if (fail) { fail = false; throw new Error("Workspace cleanup failed"); }
  };
  await assert.rejects(store.delete(project.projectId, false), /Workspace cleanup failed/u);
  assert.equal((await store.list()).length, 1);
  await assert.rejects(stat(join(directory, project.projectId)), { code: "ENOENT" });
  // Retrying also works after a Host restart, with no in-memory deletion state.
  const reopened = new CanvasProjectStore(directory, ports);
  await reopened.delete(project.projectId, false);
  assert.deepEqual(await reopened.list(), []);
  assert.equal(registry.get(project.workspaceId), undefined);
});

test("canvas creation rolls back its workspace and directory when the document cannot be written", async t => {
  const { store, ports, registry, directory } = await fixture(t);
  const register = ports.registerWorkspace;
  ports.registerWorkspace = async (work, name) => {
    const id = await register(work, name);
    await mkdir(join(work, "..", "canvas.json"));
    return id;
  };
  await assert.rejects(store.create({ name: "Cannot save" }));
  assert.deepEqual(registry.list(), []);
  assert.deepEqual(await store.list(), []);
  assert.deepEqual(await readdir(directory), []);
});
