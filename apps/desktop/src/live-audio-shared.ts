import type { LiveDeviceControl } from "@omp-studio/studio-protocol";
export interface LiveAudioControl { audioId: string; input: LiveDeviceControl }
export const LIVE_AUDIO_CHANNELS = {
  control: "omp-studio:desktop:live-audio-control",
  attach: "omp-studio:desktop:live-audio-attach",
  chunk: "omp-studio:desktop:live-audio-chunk",
  detach: "omp-studio:desktop:live-audio-detach",
} as const;
export interface LiveAudioResult { ok: boolean; message?: string }
export interface LiveAudioAttach { audioId: string; sessionId: string; route?: "host" }
export interface LiveAudioChunk { audioId: string; sequence: number; bytes: ArrayBuffer }
