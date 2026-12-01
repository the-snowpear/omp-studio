import assert from "node:assert/strict";
import { test } from "node:test";
import type { CanvasProject, MediaJob, StudioRequest } from "@omp-studio/studio-protocol";
import type { DesktopRuntimeSession } from "../src/host-composition.js";
import type { RuntimeMediaFiles } from "../src/runtime-media-files.js";
import { startCanvasMedia } from "../src/canvas-media.js";

const project = { projectId: "p", workspaceId: "w", sessionId: "s" } as CanvasProject;
const job: MediaJob = { id: "submission", sessionId: "s", type: "image", state: "running", createdAt: 1, updatedAt: 1, canResume: false, outputCount: 0 };
test("a lost start receipt retains staged inputs and recovers the accepted task without restaging or resubmitting", async () => {
  let accepted = false, starts = 0, staged = 0, released = 0;
  const session = {
    hello: () => ({}), mediaDirectory: () => "private",
    capabilityManifest: () => ({ capabilities: [{ id: "media.startOnce", grade: "stable" }] }),
    controller: { publication: () => ({ snapshot: { sessionId: "s", runtimeEpoch: 1 } }),
      invoke: async ({ operation }: StudioRequest) => {
        if (operation.kind === "media.list") return { status: "completed", result: { jobs: accepted ? [job] : [] } };
        assert.equal(operation.kind, "media.startOnce"); starts++; accepted = true;
        throw Error("Receipt lost");
      },
    },
  } as unknown as DesktopRuntimeSession;
  const files = { stage: async () => { staged++; return { artifactId: "input", transferId: "transfer", bytes: 1 }; },
    releaseInputs: async () => { released++; } } as unknown as RuntimeMediaFiles;
  const request = { type: "image" as const, prompt: "Landscape", inputArtifacts: ["input"] };
  await assert.rejects(startCanvasMedia(session, files, project, job.id, request), /Receipt lost/);
  assert.deepEqual(await startCanvasMedia(session, files, project, job.id, request), job);
  assert.equal(starts, 1); assert.equal(staged, 1); assert.equal(released, 0);
});

test("an older Runtime is rejected before staging inputs or sending a paid command", async () => {
  let invoked = false;
  const session = { hello: () => ({}), mediaDirectory: () => "private", capabilityManifest: () => ({ capabilities: [] }),
    controller: { publication: () => ({ snapshot: { sessionId: "s", runtimeEpoch: 1 } }), invoke: async () => { invoked = true; } },
  } as unknown as DesktopRuntimeSession;
  await assert.rejects(startCanvasMedia(session, {} as RuntimeMediaFiles, project, "submission", { type: "image", prompt: "Landscape" }), { code: "CAPABILITY_UNAVAILABLE" });
  assert.equal(invoked, false);
});
