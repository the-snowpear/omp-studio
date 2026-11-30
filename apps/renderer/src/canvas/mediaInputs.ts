import type { MediaModelChoice, MediaRequest } from "@omp-studio/studio-protocol";
import { normalizeAudio, uploadMediaBlob } from "../media/audio";
import { artifactUrl } from "../media/artifactUrl";

/** Local STT needs normalized WAV. The default role is resolved only by Runtime,
 * so its input follows the same normalization limits as Studio audio capture. */
export async function prepareCanvasRequest(
  request: MediaRequest,
  scope: { workspaceId: string; sessionId: string },
  models: readonly MediaModelChoice[],
  options: { signal?: AbortSignal; zh?: boolean } = {},
): Promise<MediaRequest> {
  if (
    request.type !== "transcription" ||
    (request.model && !models.find((model) => model.selector === request.model)?.local)
  )
    return request;

  const { signal, zh = false } = options;
  signal?.throwIfAborted();
  let source: Blob;
  try {
    const response = await fetch(artifactUrl(request.audioArtifact), { signal: signal ?? null });
    if (!response.ok) throw new Error(String(response.status));
    source = await response.blob();
  } catch (cause) {
    signal?.throwIfAborted();
    throw new Error(
      zh
        ? "无法读取转写音频素材，请确认文件仍在产物库中。"
        : "Unable to read the transcription audio artifact. Check that it is still in the library.",
      { cause },
    );
  }
  const wav = await normalizeAudio(source, signal);
  const artifact = await uploadMediaBlob(wav, "canvas-transcription.wav", scope, signal);
  return { ...request, audioArtifact: artifact.artifactId };
}
