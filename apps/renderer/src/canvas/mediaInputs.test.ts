import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ArtifactRecord, MediaModelChoice, MediaRequest } from "@omp-studio/studio-protocol";
import { normalizeAudio, uploadMediaBlob } from "../media/audio";
import { artifactUrl } from "../media/artifactUrl";
import { prepareCanvasRequest } from "./mediaInputs";

vi.mock("../media/audio", () => ({ normalizeAudio: vi.fn(), uploadMediaBlob: vi.fn() }));

const scope = { workspaceId: "canvas-workspace", sessionId: "canvas-session" };
const models: readonly MediaModelChoice[] = [
  { selector: "local/stt", name: "Local STT", kind: "transcription", api: "local-inference", local: true, parameters: ["audioArtifact"] },
  { selector: "cloud/stt", name: "Cloud STT", kind: "transcription", api: "openai-transcriptions", local: false, parameters: ["audioArtifact"] },
];
const source = new Blob(["original MP3 bytes"], { type: "audio/mpeg" });
const wav = new Blob(["normalized WAV bytes"], { type: "audio/wav" });
const saved: ArtifactRecord = {
  artifactId: "normalized-audio",
  kind: "audio",
  name: "canvas-transcription.wav",
  mimeType: "audio/wav",
  bytes: wav.size,
  sha256: "hash",
  createdAt: "2026-11-30T00:00:00.000Z",
  ...scope,
};
const fetchAudio = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", fetchAudio);
  fetchAudio.mockResolvedValue({ ok: true, blob: async () => source } as Response);
  vi.mocked(normalizeAudio).mockResolvedValue(wav);
  vi.mocked(uploadMediaBlob).mockResolvedValue(saved);
});
afterEach(() => vi.unstubAllGlobals());

it.each([undefined, "local/stt"])("normalizes default/local transcription (%s) without replacing the source artifact", async (model) => {
  const request = Object.freeze({
    type: "transcription" as const,
    audioArtifact: "original-audio",
    ...(model ? { model } : {}),
    language: "zh",
    timestamps: "word" as const,
  });
  const signal = new AbortController().signal;
  const result = await prepareCanvasRequest(request, scope, models, { signal });

  expect(result).toEqual({ ...request, audioArtifact: saved.artifactId });
  expect(result).not.toBe(request);
  expect(request.audioArtifact).toBe("original-audio");
  expect(fetchAudio).toHaveBeenCalledExactlyOnceWith(artifactUrl("original-audio"), { signal });
  expect(normalizeAudio).toHaveBeenCalledExactlyOnceWith(source, signal);
  expect(uploadMediaBlob).toHaveBeenCalledExactlyOnceWith(wav, "canvas-transcription.wav", scope, signal);
});

const unchanged: MediaRequest[] = [
  { type: "image", prompt: "A landscape" },
  { type: "video", model: "cloud/video", prompt: "A landscape" },
  { type: "speech", text: "Hello", format: "wav" },
  { type: "transcription", model: "cloud/stt", audioArtifact: "original-audio" },
];
it.each(unchanged)("preserves $type requests for $model without reading or uploading media", async (request) => {
  expect(await prepareCanvasRequest(request, scope, models)).toBe(request);
  expect(fetchAudio).not.toHaveBeenCalled();
  expect(normalizeAudio).not.toHaveBeenCalled();
  expect(uploadMediaBlob).not.toHaveBeenCalled();
});

it.each([false, true])("reports unavailable audio in the requested language (zh=%s)", async (zh) => {
  fetchAudio.mockResolvedValue({ ok: false, status: 404 } as Response);
  await expect(
    prepareCanvasRequest({ type: "transcription", audioArtifact: "missing" }, scope, models, { zh }),
  ).rejects.toThrow(zh ? "无法读取转写音频素材" : "Unable to read the transcription audio artifact");
  expect(normalizeAudio).not.toHaveBeenCalled();
  expect(uploadMediaBlob).not.toHaveBeenCalled();
});

it("reports a fetch failure without starting conversion or uploading a replacement", async () => {
  fetchAudio.mockRejectedValue(new TypeError("Failed to fetch"));
  await expect(
    prepareCanvasRequest({ type: "transcription", audioArtifact: "original-audio" }, scope, models),
  ).rejects.toThrow("Unable to read the transcription audio artifact");
  expect(normalizeAudio).not.toHaveBeenCalled();
  expect(uploadMediaBlob).not.toHaveBeenCalled();
});

it("uses the existing normalization limits and does not upload after conversion fails", async () => {
  const cause = new Error("Audio import supports files up to 25 MiB and 10 minutes");
  vi.mocked(normalizeAudio).mockRejectedValue(cause);
  await expect(
    prepareCanvasRequest({ type: "transcription", audioArtifact: "original-audio" }, scope, models),
  ).rejects.toBe(cause);
  expect(uploadMediaBlob).not.toHaveBeenCalled();
});

it("preserves cancellation instead of reporting a missing artifact", async () => {
  const controller = new AbortController();
  fetchAudio.mockImplementation(async () => {
    controller.abort();
    throw controller.signal.reason;
  });
  await expect(
    prepareCanvasRequest({ type: "transcription", audioArtifact: "original-audio" }, scope, models, { signal: controller.signal }),
  ).rejects.toBe(controller.signal.reason);
  expect(normalizeAudio).not.toHaveBeenCalled();
  expect(uploadMediaBlob).not.toHaveBeenCalled();
});
