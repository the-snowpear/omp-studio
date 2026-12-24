import type { CanvasEdge, CanvasGenKind, CanvasNodeKind, CanvasPort } from "@omp-studio/studio-protocol";
import type { IconName } from "../icons";
import { ACCEPTS, inputs, type CanvasInputKind } from "./ports";
export { ACCEPTS, type CanvasInputKind } from "./ports";

/** One row per node kind: what it is called, how it is drawn, and its hue. The
 *  hue is a CSS colour expression; nodes, ports, wires and the add palette all
 *  read the same one, so a wire is visibly "the image going into the prompt". */
export const KIND: Record<
  CanvasNodeKind,
  { label: string; hint: string; icon: IconName; hue: string; gen: boolean }
> = {
  text: { label: "text", hint: "hintText", icon: "type", hue: "var(--tint-orange)", gen: false },
  image: { label: "image", hint: "hintImage", icon: "image", hue: "var(--tint-cyan)", gen: false },
  video: { label: "video", hint: "hintVideo", icon: "play", hue: "var(--tint-pink)", gen: false },
  audio: { label: "audio", hint: "hintAudio", icon: "pulse", hue: "var(--tint-teal)", gen: false },
  "gen.image": { label: "genImage", hint: "hintGenImage", icon: "gen-image", hue: "var(--accent)", gen: true },
  "gen.video": { label: "genVideo", hint: "hintGenVideo", icon: "gen-video", hue: "var(--tint-rose)", gen: true },
  "gen.speech": { label: "speech", hint: "hintSpeech", icon: "speaker", hue: "var(--tint-green)", gen: true },
  "gen.transcribe": { label: "transcribe", hint: "hintTranscribe", icon: "transcribe", hue: "var(--tint-blue)", gen: true },
  compare: { label: "compare", hint: "hintCompare", icon: "columns", hue: "var(--tint-indigo)", gen: false },
};

export const GEN_KINDS: readonly CanvasGenKind[] = ["gen.image", "gen.video", "gen.speech", "gen.transcribe"];
export const INPUT_KINDS: readonly CanvasInputKind[] = [...GEN_KINDS, "compare"];

export const isGen = (kind: CanvasNodeKind): kind is CanvasGenKind => kind.startsWith("gen.");
export const isCompare = (kind: CanvasNodeKind): kind is "compare" => kind === "compare";
export const hasInputs = (kind: CanvasNodeKind): kind is CanvasInputKind => isGen(kind) || kind === "compare";

/** The first port of `target` that takes a `source` node, if any. For a compare
 *  card with existing edges, prefers whichever A/B slot is still open. */
export function portFor(
  target: CanvasNodeKind,
  source: CanvasNodeKind,
  occupiedPorts?: ReadonlySet<CanvasPort>,
): CanvasPort | undefined {
  if (!hasInputs(target)) return undefined;
  const matching = inputs[target].filter((port) => ACCEPTS[port].includes(source));
  if (occupiedPorts?.size) {
    const free = matching.find((port) => !occupiedPorts.has(port));
    if (free) return free;
  }
  return matching[0];
}

export function openCompareSlot(edges: readonly CanvasEdge[], compareNodeId: string): "imageA" | "imageB" | undefined {
  const taken = new Set(edges.filter((e) => e.target === compareNodeId).map((e) => e.targetPort));
  if (!taken.has("imageA")) return "imageA";
  if (!taken.has("imageB")) return "imageB";
  return undefined;
}

/** Nodes with inputs that a node of this kind can feed, in palette order. */
export function consumers(source: CanvasNodeKind): CanvasInputKind[] {
  return INPUT_KINDS.filter((kind) => portFor(kind, source));
}

/** Node kinds that can fill this port, for a wire pulled backwards out of it. */
export function producers(port: CanvasPort): CanvasNodeKind[] {
  return [...ACCEPTS[port]];
}

/** A small, stable pseudo-waveform for an audio card: the same file always
 *  draws the same bars, without decoding the audio. */
export function waveform(seed: string, bars = 36): number[] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  const out: number[] = [];
  for (let i = 0; i < bars; i++) {
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    const noise = ((h >>> 0) % 1000) / 1000;
    const envelope = Math.sin((Math.PI * (i + 0.5)) / bars) * 0.55 + 0.35;
    out.push(Math.max(0.12, Math.min(1, envelope * (0.55 + noise * 0.75))));
  }
  return out;
}
