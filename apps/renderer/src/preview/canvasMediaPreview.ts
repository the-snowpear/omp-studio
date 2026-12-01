import type { CanvasMedia } from "../canvas/useCanvasSession";
import type { MediaDetail, MediaJob, MediaRequest } from "@omp-studio/studio-protocol";
import { PREVIEW_MEDIA_MODELS, getPreviewMediaDetails } from "./mediaWorkbenchPreview";
import { promotePreviewOutputs } from "./canvasPreview";
import { runState } from "../canvas/runState";

const sessions = new Map<string, Map<string, MediaDetail>>();
export function previewMediaSession(sessionId: string, zh: boolean): CanvasMedia {
  const jobs = sessions.get(sessionId) ?? new Map<string, MediaDetail>();
  sessions.set(sessionId, jobs);
  function start(request: MediaRequest): MediaJob {
    const time = Date.now(),
      id = crypto.randomUUID();
    const sample = getPreviewMediaDetails(zh).find((d) => d.job.type === request.type);
    const job: MediaJob = {
      id,
      sessionId,
      type: request.type,
      createdAt: time,
      updatedAt: time,
      state: "queued",
      canResume: false,
      outputCount: 0,
    };
    const outputs =
      request.type === "video"
        ? [
            {
              artifactId: "demo-canvas-clip",
              kind: "video" as const,
              name: "landscape.webm",
              mimeType: "video/webm",
              bytes: 0,
              sha256: "",
            },
          ]
        : (sample?.outputs ?? []);
    jobs.set(id, {
      job,
      request,
      outputs: outputs.map((output) => ({ ...output, artifactId: crypto.randomUUID() })),
      ...(request.type === "transcription" ? { text: sample?.text ?? "Studio" } : {}),
    });
    return job;
  }
  function update(id: string) {
    const d = jobs.get(id)!;
    if (d.job.state !== "cancelled") {
      const elapsed = Date.now() - d.job.createdAt;
      d.job = { ...d.job, state: elapsed >= 2000 ? "completed" : elapsed >= 180 ? "running" : "queued" };
    }
    return d;
  }
  const api: CanvasMedia = {
    sessionId,
    models: async () => PREVIEW_MEDIA_MODELS,
    start: async (request) => runState(start(request)),
    list: async () => [...jobs.keys()].map((id) => update(id).job),
    runs: async () => [],
    read: async (id) => {
      const detail = update(id);
      if (detail.job.state === "completed") promotePreviewOutputs(sessionId, detail.outputs);
      return detail;
    },
    close: async (id) => {
      jobs.delete(id);
    },
    resume: async (id) => update(id).job,
    cancel: async (id) => {
      const d = jobs.get(id)!;
      return (d.job = { ...d.job, state: "cancelled" });
    },
  };
  return api;
}
