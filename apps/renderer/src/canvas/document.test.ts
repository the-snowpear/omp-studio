import { afterEach, expect, it, vi } from "vitest";
import type { CanvasDocument, CanvasNode, CanvasProject } from "@omp-studio/studio-protocol";
import { CanvasBuffer } from "./document";

const project = { projectId: "p" } as CanvasProject;
const note: CanvasNode = { id: "note", kind: "text", x: 0, y: 0, text: "saved" };
const blank: CanvasDocument = { schemaVersion: 1, revision: 0, viewport: { x: 0, y: 0, zoom: 1 }, nodes: [], edges: [] };
const buffers: CanvasBuffer[] = [];

it("recovers another view's saved results even while this view has an unrelated draft", async () => {
  const run = { jobId: "j", state: "running" as const, startedAt: 1 };
  const generator: CanvasNode = { id: "g", kind: "gen.image", x: 300, y: 0, run };
  const result: CanvasNode = { id: "asset:paid", kind: "image", artifactId: "paid", x: 700, y: 0 };
  const edge = { id: "result-edge", source: "g", target: result.id, targetPort: "result" as const };
  const fresh: CanvasDocument = { ...blank, revision: 1, nodes: [note, { ...generator, run: { ...run, state: "completed" } }, result], edges: [edge] };
  const value = new CanvasBuffer({ ...blank, nodes: [note, generator] }, "p", {
    read: async () => ({ project, document: fresh }),
    save: async () => ({ project, revision: 2 }),
  }, vi.fn(), vi.fn());
  buffers.push(value);
  value.patch("note", { text: "Local draft" });
  expect(await value.refreshRun("g", "j")).toBe(true);
  expect(value.get().nodes[0]?.text).toBe("Local draft");
  expect(value.get().nodes.find(node => node.id === "g")?.run?.state).toBe("completed");
  expect(value.get().nodes).toContain(result);
  expect(value.get().edges).toContain(edge);
});
function buffer(nodes: CanvasNode[] = [note]) {
  let persisted: CanvasDocument = { ...blank, nodes };
  const value = new CanvasBuffer(persisted, "p", {
    read: async () => ({ project, document: persisted }),
    save: async (_id, doc, revision) => {
      persisted = { ...doc, revision: revision + 1 };
      return { project, revision: revision + 1 };
    },
  }, vi.fn(), vi.fn());
  buffers.push(value);
  return value;
}
afterEach(async () => { await Promise.all(buffers.splice(0).map((b) => b.flush())); });

it("groups consecutive typing across autosave into one undo", async () => {
  const b = buffer();
  const typing = {};
  b.patch("note", { text: "first" }, true, typing);
  await b.flush();
  b.patch("note", { text: "second" }, true, typing);
  expect(b.get().nodes[0]?.text).toBe("second");
  b.undo();
  expect(b.get().nodes[0]?.text).toBe("saved");
  b.undo(true);
  expect(b.get().nodes[0]?.text).toBe("second");
  b.patch("note", { text: "third" }, true, {});
  b.undo();
  expect(b.get().nodes[0]?.text).toBe("second");
});

it("keeps collected results when typing in the same focus group continues after job completion", () => {
  const generator: CanvasNode = { id: "g", kind: "gen.image", x: 300, y: 0 };
  const result: CanvasNode = { id: "result", kind: "image", artifactId: "paid-output", x: 700, y: 0 };
  const edge = { id: "output", source: "g", target: "result", targetPort: "result" as const };
  const b = buffer([note, generator]);
  const typing = {};
  b.patch("note", { text: "first" }, true, typing);
  b.edit((d) => ({ ...d, nodes: [...d.nodes, result], edges: [...d.edges, edge] }), false);
  b.patch("note", { text: "second" }, true, typing);

  b.undo();
  expect(b.get().nodes[0]?.text).toBe("first");
  b.undo();
  expect(b.get().nodes[0]?.text).toBe("saved");
  expect(b.get().nodes).toContain(result);
  expect(b.get().edges).toContain(edge);
  b.undo(true);
  b.undo(true);
  expect(b.get().nodes[0]?.text).toBe("second");
  expect(b.get().nodes).toContain(result);
  expect(b.get().edges).toContain(edge);
});

it.each([
  { state: "waiting", canResume: true },
  { state: "failed", canResume: true },
] as const)("retains the owner of a $state media job through remove and undo", (run) => {
  const b = buffer([]);
  const generator: CanvasNode = { id: "g", kind: "gen.video", x: 0, y: 0 };
  b.edit((d) => ({ ...d, nodes: [generator] }));
  b.patch("g", { run: { ...run, jobId: "paid", startedAt: 1 } }, false);
  expect(b.edit((d) => ({ ...d, nodes: [] }))).toBe(false);
  expect(b.undo()).toBe(false);
  expect(b.get().nodes[0]?.run?.jobId).toBe("paid");
  b.patch("g", { run: { state: "cancelled", canResume: false, jobId: "paid", startedAt: 1 } }, false);
  expect(b.undo()).toBe(true);
  expect(b.get().nodes).toEqual([]);
});

it("keeps a generator present while its submission has not returned a job handle", () => {
  const b = buffer([{ id: "g", kind: "gen.image", x: 0, y: 0 }]);
  const release = b.tryHold("g")!;
  expect(b.tryHold("g")).toBeUndefined();
  expect(b.edit((d) => ({ ...d, nodes: [] }))).toBe(false);
  release();
  const reacquired = b.tryHold("g")!;
  expect(reacquired).toBeTypeOf("function");
  reacquired();
  expect(b.edit((d) => ({ ...d, nodes: [] }))).toBe(true);
});
