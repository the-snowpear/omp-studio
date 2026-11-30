import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CanvasProjectStore, WorkspaceRegistry } from "../src/index.js";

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
    removeWorkspace: (id) => registry.remove(id),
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
