import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CanvasMedia } from "./useCanvasSession";
import type { CanvasDocument, CanvasProject, MediaDetail, MediaJob } from "@omp-studio/studio-protocol";
import { CanvasBuffer } from "./document";
import { reconcileJob, resumable, useCanvasJobs } from "./useCanvasJobs";

afterEach(cleanup);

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
it.each(["interrupted", "paused", "failed"] as const)("retains a resumable %s video after reopening", async (state) => {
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
  const interrupted = { ...job, state, canResume: true };
  const media = {
    read: async () => ({ ...detail, job: interrupted, outputs: [] }),
    close: vi.fn(),
  };
  await reconcileJob(buffer, media, "g", interrupted, () => true);
  expect(persisted.nodes[0]?.run).toMatchObject({ state, canResume: true });
  expect(resumable(persisted.nodes[0]?.run)).toBe(true);
  expect(media.close).not.toHaveBeenCalled();
});

it.each([
  { type: "image" as const, text: "I cannot generate that image.", textTruncated: false, lengths: [29] },
  { type: "transcription" as const, text: "a".repeat(60000), textTruncated: true, lengths: [20000, 20000, 20000] },
])("preserves $type result text and marks any bounded excerpt before closing", async ({ type, text, textTruncated, lengths }) => {
  let persisted = document;
  const buffer = new CanvasBuffer(document, "p", {
    read: async () => ({ project, document: persisted }),
    save: async (_id, doc, revision) => { persisted = doc; return { project, revision: revision + 1 }; },
  }, vi.fn(), vi.fn());
  const output = { ...detail.outputs[0]!, kind: "transcript" as const, artifactId: "full-transcript" };
  const media = {
    read: async () => ({ ...detail, job: { ...job, type }, text, textTruncated, outputs: type === "image" ? [] : [output] }),
    close: vi.fn(async () => {
      const results = persisted.nodes.slice(1);
      expect(results.map((n) => n.text?.length)).toEqual(type === "image" ? [text.length] : lengths);
      if (textTruncated) expect(results.every((n) => n.textTruncated && n.artifactId === "full-transcript")).toBe(true);
      else expect(results[0]?.text).toBe(text);
    }),
  };
  await reconcileJob(buffer, media, "g", { ...job, type }, () => true);
  expect(media.close).toHaveBeenCalledOnce();
});

it.each([false, true])("wakes an idle monitor for an accepted job (handle save fails: %s)", async (saveFails) => {
  const initial: CanvasDocument = { ...document, nodes: [{ id: "g", kind: "gen.video", x: 0, y: 0 }] };
  let persisted = initial, fail = saveFails;
  const buffer = new CanvasBuffer(initial, "p", {
    read: async () => ({ project, document: persisted }),
    save: async (_id, doc, revision) => {
      if (fail) throw Error("Disk full");
      persisted = doc;
      return { project, revision: revision + 1 };
    },
  }, vi.fn(), vi.fn());
  const media: CanvasMedia = {
    sessionId: "s", models: vi.fn(async () => []),
    list: vi.fn(async () => [job]), read: vi.fn(async () => detail),
    start: vi.fn(), resume: vi.fn(), cancel: vi.fn(), close: vi.fn(async () => {}),
  };
  const problem = vi.fn();
  const hook = renderHook(() => useCanvasJobs(buffer, media, false, problem));
  await waitFor(() => expect(media.list).toHaveBeenCalledTimes(1));
  await act(async () => { buffer.patch("g", { run: { jobId: "j", state: "queued", startedAt: 1 } }, false); });
  if (saveFails) {
    await waitFor(() => expect(problem).toHaveBeenCalled());
    expect(media.read).toHaveBeenCalled();
    expect(media.close).not.toHaveBeenCalled();
    fail = false;
    act(() => hook.result.current.current());
  }
  await waitFor(() => expect(media.close).toHaveBeenCalledOnce());
  expect(persisted.nodes.some((n) => n.artifactId === "library-result")).toBe(true);
  hook.unmount();
  await buffer.flush();
});
