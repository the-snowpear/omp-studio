import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { CanvasProjectStore, StudioHostError, WorkspaceRegistry, type CanvasProjectPorts } from "../src/index.js";
import type { CanvasDocument } from "@omp-studio/studio-protocol";

test("paid submission survives lost receipts, two views, restart, and a conflicting layout save", async t => {
  const { store, ports, directory } = await fixture(t);
  const project = await store.create({ name: "Paid canvas" });
  await store.ensureSession(project.projectId);
  const initial = (await store.read(project.projectId)).document;
  const doc: CanvasDocument = { ...initial, nodes: [{ id: "g", kind: "gen.image", x: 0, y: 0, params: { prompt: "Landscape" } }] };
  await store.save(project.projectId, doc, 0);
  const started = deferred(), finish = deferred();
  const submitted: string[] = [];
  ports.startMedia = async (_project, id) => {
    submitted.push(id); started.resolve(); await finish.promise;
    throw new Error("Receipt lost after provider accepted");
  };
  const request = { type: "image" as const, prompt: "Landscape" };
  const one = await store.start(project.projectId, "g", 1, request);
  await started.promise;
  const two = await store.start(project.projectId, "g", 1, request);
  assert.equal(one.run.jobId, two.run.jobId);
  assert.equal(submitted.length, 1);
  // A layout written with no run must not erase the Host-owned reservation.
  await store.save(project.projectId, { ...doc, revision: 1 }, 1);
  await assert.rejects(store.save(project.projectId, doc, 1), { code: "STATE_VERSION_CONFLICT" });
  assert.equal((await store.read(project.projectId)).document.nodes[0]?.run?.jobId, one.run.jobId);
  finish.resolve();
  await new Promise(resolve => setTimeout(resolve, 10));
  const reopened = new CanvasProjectStore(directory, ports);
  ports.startMedia = async (_project, id) => {
    submitted.push(id);
    return { id, sessionId: "canvas-1", type: "image", state: "running", createdAt: 1, updatedAt: 1, canResume: false, outputCount: 0 };
  };
  assert.equal((await reopened.start(project.projectId, "g", 0, request)).run.jobId, one.run.jobId);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(new Set(submitted), new Set([one.run.jobId]));
  assert.equal((await reopened.runs(project.projectId))[0]?.run.state, "running");
});

test("failed reservation writes and stale unsaved layouts never call the paid service", async t => {
  const { store, ports, directory } = await fixture(t);
  const project = await store.create({ name: "No disk" });
  await store.ensureSession(project.projectId);
  const { document } = await store.read(project.projectId);
  await store.save(project.projectId, { ...document, nodes: [{ id: "g", kind: "gen.image", x: 0, y: 0 }] }, 0);
  let calls = 0;
  ports.startMedia = async () => { calls++; throw Error("Must not run"); };
  const request = { type: "image" as const, prompt: "Landscape" };
  await assert.rejects(store.start(project.projectId, "g", 0, request), { code: "STATE_VERSION_CONFLICT" });
  await mkdir(join(directory, project.projectId, "runs.json"));
  await assert.rejects(store.start(project.projectId, "g", 1, request));
  assert.equal(calls, 0);
});

test("a stale second view cannot submit again after the first view saves results and releases its reservation", async t => {
  const { store, ports } = await fixture(t);
  const project = await store.create({ name: "Shared completed job" });
  await store.ensureSession(project.projectId);
  const { document } = await store.read(project.projectId);
  await store.save(project.projectId, { ...document, nodes: [{ id: "g", kind: "gen.image", x: 0, y: 0 }] }, 0);
  let starts = 0;
  const accepted = deferred();
  ports.startMedia = async (_project, id) => {
    starts++; accepted.resolve();
    return { id, sessionId: "canvas-1", type: "image", state: "completed", createdAt: 1, updatedAt: 2, canResume: false, outputCount: 1 };
  };
  const request = { type: "image" as const, prompt: "Landscape" };
  const binding = await store.start(project.projectId, "g", 1, request);
  await accepted.promise;
  const loaded = (await store.read(project.projectId)).document;
  await store.save(project.projectId, { ...loaded, nodes: loaded.nodes.map(node => ({ ...node,
    run: { ...binding.run, state: "completed", canResume: false, collected: ["asset:output"] } })) }, loaded.revision);
  await store.releaseRun(project.projectId, binding.run.jobId);
  await assert.rejects(store.start(project.projectId, "g", 1, request), { code: "STATE_VERSION_CONFLICT" });
  assert.equal(starts, 1);
});

test("a definitively rejected submission is saved for the canvas and can be released without a Runtime job", async t => {
  const { store, ports } = await fixture(t);
  const project = await store.create({ name: "Rejected input" });
  await store.ensureSession(project.projectId);
  const { document } = await store.read(project.projectId);
  await store.save(project.projectId, { ...document, nodes: [{ id: "g", kind: "gen.image", x: 0, y: 0 }] }, 0);
  ports.startMedia = async () => { throw new StudioHostError("INVALID_ARGUMENT", "Input no longer exists"); };
  const binding = await store.start(project.projectId, "g", 1, { type: "image", prompt: "Landscape" });
  let rows = await store.runs(project.projectId);
  for (let i = 0; i < 20 && rows[0]?.run.state === "submitting"; i++) {
    await new Promise(resolve => setTimeout(resolve, 5)); rows = await store.runs(project.projectId);
  }
  assert.equal(rows[0]?.run.state, "failed");
  assert.equal(rows[0]?.run.error, "Input no longer exists");
  const loaded = (await store.read(project.projectId)).document;
  await store.save(project.projectId, loaded, loaded.revision);
  await store.releaseRun(project.projectId, binding.run.jobId);
  assert.deepEqual(await store.runs(project.projectId), []);
});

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

test("canvas documents persist compare nodes, imageA/imageB wires, and custom sizes while rejecting non-positive dimensions", async t => {
  const { store } = await fixture(t);
  const project = await store.create({ name: "Compare & Resize" });
  const { document } = await store.read(project.projectId);
  const valid: CanvasDocument = {
    ...document,
    nodes: [
      { id: "a", kind: "image", artifactId: "art-a", x: 0, y: 0, w: 320, h: 240 },
      { id: "b", kind: "image", artifactId: "art-b", x: 0, y: 300, w: 320, h: 240 },
      { id: "cmp", kind: "compare", x: 420, y: 80, w: 520, h: 440, params: { mode: "curtain-x", split: 45, hoverFollow: true } },
    ],
    edges: [
      { id: "ea", source: "a", target: "cmp", targetPort: "imageA" },
      { id: "eb", source: "b", target: "cmp", targetPort: "imageB" },
    ],
  };
  const saved = await store.save(project.projectId, valid, 0);
  assert.equal(saved.revision, 1);
  const reloaded = (await store.read(project.projectId)).document;
  assert.deepEqual(reloaded.nodes, valid.nodes);
  assert.deepEqual(reloaded.edges, valid.edges);

  await assert.rejects(
    store.save(project.projectId, { ...reloaded, nodes: [{ id: "bad", kind: "text", x: 0, y: 0, w: 0 }] }, 1),
  );
  await assert.rejects(
    store.save(project.projectId, { ...reloaded, nodes: [{ id: "bad", kind: "text", x: 0, y: 0, h: -20 }] }, 1),
  );
});
