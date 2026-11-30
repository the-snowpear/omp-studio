import type {
  CanvasAssetKind,
  CanvasDocument,
  CanvasNode,
  CanvasPort,
  MediaRequest,
} from "@omp-studio/studio-protocol";

export function buildMediaRequest(
  node: CanvasNode,
  doc: CanvasDocument,
): { request: MediaRequest } | { error: string } {
  const sources = new Map(doc.nodes.map((n) => [n.id, n]));
  const upstream = (port: CanvasPort) =>
    doc.edges
      .filter((e) => e.target === node.id && e.targetPort === port)
      .flatMap((e) => sources.get(e.source) ?? []);
  const p = node.params ?? {};
  const text = (port: "prompt" | "text") =>
    [
      ...upstream(port)
        .sort((a, b) => a.y - b.y)
        .map((n) => n.text),
      p[port],
    ]
      .filter((v) => typeof v === "string" && v.trim())
      .join("\n\n")
      .trim();
  const ids = (port: CanvasPort) => upstream(port).flatMap((n) => (n.artifactId ? [n.artifactId] : []));
  const fields = (...keys: string[]) =>
    Object.fromEntries(keys.filter((k) => p[k] !== undefined && p[k] !== "").map((k) => [k, p[k]]));
  const model = node.model ? { model: node.model } : {};
  switch (node.kind) {
    case "gen.image": {
      const prompt = text("prompt"),
        inputArtifacts = ids("inputs");
      return prompt
        ? {
            request: {
              type: "image",
              ...model,
              prompt,
              ...(inputArtifacts.length ? { inputArtifacts } : {}),
              ...fields("aspectRatio", "imageSize", "count"),
            },
          }
        : { error: "canvas.needPrompt" };
    }
    case "gen.video": {
      if (!node.model) return { error: "canvas.needModel" };
      const prompt = text("prompt"),
        firstFrame = ids("firstFrame")[0],
        lastFrame = ids("lastFrame")[0];
      const references = upstream("references").flatMap((n) =>
        n.artifactId ? [{ artifactId: n.artifactId, type: n.kind as CanvasAssetKind }] : [],
      );
      return {
        request: {
          type: "video",
          model: node.model,
          ...(prompt ? { prompt } : {}),
          ...(firstFrame ? { firstFrame } : {}),
          ...(lastFrame ? { lastFrame } : {}),
          ...(references.length ? { references } : {}),
          ...fields("duration", "resolution", "aspectRatio", "generateAudio", "seed"),
        },
      };
    }
    case "gen.speech": {
      const value = text("text");
      return value
        ? {
            request: {
              type: "speech",
              ...model,
              text: value,
              format: (p.format ?? "mp3") as Extract<MediaRequest, { type: "speech" }>["format"],
              ...fields("voice", "speed", "instructions"),
            },
          }
        : { error: "canvas.needPrompt" };
    }
    case "gen.transcribe": {
      const audioArtifact = ids("audio")[0];
      return audioArtifact
        ? { request: { type: "transcription", ...model, audioArtifact, ...fields("language", "timestamps") } }
        : { error: "canvas.needAudio" };
    }
    default:
      return { error: "canvas.portType" };
  }
}
