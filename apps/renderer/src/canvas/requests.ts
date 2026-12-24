import type {
  CanvasAssetKind,
  CanvasDocument,
  CanvasEdge,
  CanvasNode,
  CanvasPort,
  MediaRequest,
} from "@omp-studio/studio-protocol";

// CanvasBuffer replaces these arrays on edits; share indexes across all generators.
const nodeIndexes = new WeakMap<CanvasDocument["nodes"], Map<string, CanvasNode>>();
const edgeIndexes = new WeakMap<CanvasDocument["edges"], Map<string, CanvasEdge[]>>();

function nodeIndex(nodes: CanvasDocument["nodes"]): ReadonlyMap<string, CanvasNode> {
  let index = nodeIndexes.get(nodes);
  if (!index) {
    index = new Map(nodes.map((n) => [n.id, n]));
    nodeIndexes.set(nodes, index);
  }
  return index;
}

function edgeIndex(edges: CanvasDocument["edges"]): ReadonlyMap<string, readonly CanvasEdge[]> {
  let index = edgeIndexes.get(edges);
  if (!index) {
    index = new Map<string, CanvasEdge[]>();
    for (const edge of edges) {
      const incoming = index.get(edge.target) ?? [];
      incoming.push(edge);
      index.set(edge.target, incoming);
    }
    edgeIndexes.set(edges, index);
  }
  return index;
}

export function compiledPrompt(node: CanvasNode, doc: CanvasDocument): string {
  const port: "prompt" | "text" = node.kind === "gen.speech" ? "text" : "prompt";
  const sources = nodeIndex(doc.nodes);
  const incoming = edgeIndex(doc.edges).get(node.id) ?? [];
  const upstream = incoming
    .filter((e) => e.targetPort === port)
    .flatMap((e) => sources.get(e.source) ?? [])
    .sort((a, b) => a.y - b.y)
    .map((n) => n.text);
  return [...upstream, node.params?.[port]]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .join("\n\n")
    .trim();
}

export function buildMediaRequest(
  node: CanvasNode,
  doc: CanvasDocument,
): { request: MediaRequest } | { error: string } {
  const sources = nodeIndex(doc.nodes);
  const incoming = edgeIndex(doc.edges).get(node.id) ?? [];
  const upstream = (port: CanvasPort) =>
    incoming.filter((e) => e.targetPort === port).flatMap((e) => sources.get(e.source) ?? []);
  const p = node.params ?? {};
  const text = () => compiledPrompt(node, doc);
  const ids = (port: CanvasPort) => upstream(port).flatMap((n) => (n.artifactId ? [n.artifactId] : []));
  const fields = (...keys: string[]) =>
    Object.fromEntries(keys.filter((k) => p[k] !== undefined && p[k] !== "").map((k) => [k, p[k]]));
  const model = node.model ? { model: node.model } : {};
  switch (node.kind) {
    case "gen.image": {
      const prompt = text(),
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
      const prompt = text(),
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
      const value = text();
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
