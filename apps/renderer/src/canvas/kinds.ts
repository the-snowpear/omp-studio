import type { CanvasGenKind, CanvasNodeKind, CanvasPort } from "@omp-studio/studio-protocol";
import type { IconName } from "../icons";
import { inputs } from "./ports";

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
};

export const GEN_KINDS: readonly CanvasGenKind[] = ["gen.image", "gen.video", "gen.speech", "gen.transcribe"];

/** Which node kinds a port takes. Mirrors ports.ts; only a hint for the UI. */
export const ACCEPTS: Record<CanvasPort, readonly CanvasNodeKind[]> = {
  prompt: ["text"],
  text: ["text"],
  inputs: ["image"],
  firstFrame: ["image"],
  lastFrame: ["image"],
  references: ["image", "video", "audio"],
  audio: ["audio"],
  result: [],
};

export const isGen = (kind: CanvasNodeKind): kind is CanvasGenKind => kind.startsWith("gen.");

/** The first port of `target` that takes a `source` node, if any. */
export function portFor(target: CanvasNodeKind, source: CanvasNodeKind): CanvasPort | undefined {
  return isGen(target) ? inputs[target].find((port) => ACCEPTS[port].includes(source)) : undefined;
}

/** Generators a node of this kind can feed, in palette order. */
export function consumers(source: CanvasNodeKind): CanvasGenKind[] {
  return GEN_KINDS.filter((kind) => portFor(kind, source));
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
