import { expect, it, vi } from "vitest";
import type { CanvasDocument, CanvasProject, MediaDetail, MediaJob } from "@omp-studio/studio-protocol";
import { CanvasBuffer } from "./document";
import { reconcileJob } from "./useCanvasJobs";

const document: CanvasDocument = {
  schemaVersion: 1,
  revision: 0,
  viewport: { x: 0, y: 0, zoom: 1 },
  nodes: [{ id: "g", kind: "gen.video", x: 0, y: 0, run: { jobId: "j", state: "waiting", startedAt: 1 } }],
  edges: [],
};
const job: MediaJob = {
  id: "j",
  sessionId: "s",
  type: "video",
  state: "completed",
  createdAt: 1,
  updatedAt: 2,
  canResume: false,
  outputCount: 1,
};
const detail: MediaDetail = {
  job,
  request: { type: "video", model: "test" },
  outputs: [
    {
      artifactId: "library-result",
      name: "clip.mp4",
      kind: "video",
      mimeType: "video/mp4",
      bytes: 3,
      sha256: "hash",
    },
  ],
};
const project: CanvasProject = {
  name: "Board",
  projectId: "p",
  workspaceId: "w",
  nodeCount: 1,
  createdAt: "",
  updatedAt: "",
};
it("promotes outputs, durably saves their nodes and only then closes a completed job", async () => {
  let persisted = document,
    failed = true;
  const calls: string[] = [];
  const buffer = new CanvasBuffer(
    document,
    "p",
    {
      read: async () => ({ project, document: persisted }),
      save: async (_id: string, doc: CanvasDocument, revision: number) => {
        calls.push("save");
        if (failed) throw Error("Disk full");
        persisted = doc;
        return { project, revision: revision + 1 };
      },
    },
    vi.fn(),
    vi.fn(),
  );
  const media = {
    read: async () => {
      calls.push("read");
      return detail;
    },
    close: async () => {
      calls.push("close");
      expect(persisted.edges[0]?.targetPort).toBe("result");
    },
  };
  buffer.patch("g", { x: 180 });
  await expect(reconcileJob(buffer, media, "g", job, () => true)).rejects.toThrow("Disk full");
  expect(calls).toEqual(["read", "save"]);
  failed = false;
  await reconcileJob(buffer, media, "g", job, () => true);
  expect(calls).toEqual(["read", "save", "read", "save", "close"]);
  expect(persisted.nodes.map((n) => n.artifactId)).toEqual([undefined, "library-result"]);
  buffer.undo();
  expect(buffer.get().nodes[0]).toMatchObject({ x: 0, run: { state: "completed" } });
  expect(buffer.get().nodes[1]?.artifactId).toBe("library-result");
  await buffer.flush();
});
it("retains a resumable interrupted video and exposes the resume action after reopening", async () => {
  let persisted = document;
  const buffer = new CanvasBuffer(
    document,
    "p",
    {
      read: async () => ({ project, document: persisted }),
      save: async (_id: string, doc: CanvasDocument) => {
        persisted = doc;
        return { project, revision: 1 };
      },
    },
    vi.fn(),
    vi.fn(),
  );
  const interrupted = { ...job, state: "interrupted" as const, canResume: true };
  const media = {
    read: async () => ({ ...detail, job: interrupted, outputs: [] }),
    close: vi.fn(),
  };
  await reconcileJob(buffer, media, "g", interrupted, () => true);
  expect(persisted.nodes[0]?.run).toMatchObject({ state: "interrupted", canResume: true });
  expect(media.close).not.toHaveBeenCalled();
});
