import type { LiveCallUsage } from "./conversation.js";

export interface LiveVoiceChoice {
  id: string;
  label: string;
  provider: "codex" | "stencil";
  hostOnly: boolean;
  blocked?: "account" | "offline";
  voices: readonly string[];
}

/** Private desktop audio channel only. No microphone data or credentials enter commands. */
export type LiveDeviceControl =
  | { kind: "start"; model: string; voice: string }
  | { kind: "switch"; model: string }
  | { kind: "mute"; muted: boolean };

export interface LiveAudioState {
  /** Absent on legacy runtimes and custom endpoints. */
  models?: readonly LiveVoiceChoice[];
  model?: string;
  route?: "host" | "webrtc";
  idleStopMinutes?: number;
  agentWorking?: boolean;
  ended?: "idle" | "ended" | "error";
  endedIdleAfterMinutes?: number;
  available: boolean; audioId?: string; attached: boolean; voice: string;
  /** Runtime-provided Codex voice IDs. A custom endpoint may accept other IDs. */
  voices?: readonly string[];
  provider?: "auto" | "codex" | "stencil";
  processing?: { echoCancellation: boolean; noiseSuppression: boolean; autoGain: boolean };
  endpoint?: string;
  apiKeyConfigured?: boolean;
  phase: "off" | "prepared" | "connecting" | "listening" | "speaking" | "working" | "muted" | "error";
  muted: boolean; inputLevel: number; outputLevel: number;
  transcripts: Array<{ role: "user" | "assistant"; turn: number; text: string; final: boolean }>;
  lastUsage?: LiveCallUsage;
  error?: string;
}
export type LiveAudioOperation =
  | { kind: "live.audio.prepare"; sessionId: string; voice?: string; route?: "host" }
  | { kind: "live.audio.start"; sessionId: string; audioId: string }
  | { kind: "live.audio.status"; sessionId: string }
  | { kind: "live.audio.mute"; sessionId: string; audioId: string; muted: boolean }
  | { kind: "live.audio.release"; sessionId: string; audioId: string };
export interface LiveAudioResultMap {
  "live.audio.prepare": LiveAudioState;
  "live.audio.start": LiveAudioState;
  "live.audio.status": LiveAudioState;
  "live.audio.mute": LiveAudioState;
  "live.audio.release": LiveAudioState;
}
export const LIVE_AUDIO_OPERATION_KINDS = ["live.audio.prepare", "live.audio.start", "live.audio.status", "live.audio.mute", "live.audio.release"] as const;
export function isLiveAudioOperationKind(kind: string): kind is LiveAudioOperation["kind"] { return (LIVE_AUDIO_OPERATION_KINDS as readonly string[]).includes(kind); }
