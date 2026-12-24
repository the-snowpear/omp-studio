import type { CanvasDocument, CanvasGenKind, CanvasNodeKind, CanvasPort } from "@omp-studio/studio-protocol";

export type CanvasInputKind = CanvasGenKind | "compare";

export const inputs: Record<CanvasInputKind, readonly CanvasPort[]> = {
  "gen.image": ["prompt", "inputs"],
  "gen.video": ["prompt", "firstFrame", "lastFrame", "references"],
  "gen.speech": ["text"],
  "gen.transcribe": ["audio"],
  compare: ["imageA", "imageB"],
};
export const ACCEPTS: Record<CanvasPort, readonly CanvasNodeKind[]> = {
  prompt: ["text"],
  text: ["text"],
  inputs: ["image"],
  firstFrame: ["image"],
  lastFrame: ["image"],
  references: ["image", "video", "audio"],
  audio: ["audio"],
  imageA: ["image"],
  imageB: ["image"],
  result: [],
};
export function connectionError(doc: CanvasDocument, source: string, target: string, port: CanvasPort | null) {
  const from = doc.nodes.find((n) => n.id === source),
    to = doc.nodes.find((n) => n.id === target);
  if (
    !port ||
    !from ||
    !to ||
    !inputs[to.kind as CanvasInputKind]?.includes(port) ||
    !ACCEPTS[port]?.includes(from.kind)
  )
    return "canvas.portType";
  const existing = doc.edges.filter((e) => e.target === target);
  const same = existing.filter((e) => e.targetPort === port);
  if (
    same.some((e) => e.source === source) ||
    (["audio", "firstFrame", "lastFrame", "imageA", "imageB"].includes(port) && same.length) ||
    (port === "inputs" && same.length >= 8) ||
    (["references", "firstFrame", "lastFrame"].includes(port) &&
      existing.filter((e) => ["references", "firstFrame", "lastFrame"].includes(e.targetPort)).length >= 8)
  )
    return "canvas.portLimit";
  const next = [target],
    seen = new Set<string>();
  while (next.length) {
    const id = next.pop()!;
    if (id === source) return "canvas.cycle";
    if (seen.has(id)) continue;
    seen.add(id);
    for (const e of doc.edges) if (e.source === id) next.push(e.target);
  }
  return undefined;
}
