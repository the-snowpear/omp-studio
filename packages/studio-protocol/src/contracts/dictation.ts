export type DictationSubmitTrigger = "never" | "release" | "release-complete" | "say-submit";
export type DictationInputMode = "click" | "hold" | "toggle" | "retry";
export type DictationPhase = "prepared" | "preparing" | "ready" | "recording" | "transcribing" | "complete" | "error" | "cancelled";

export interface DictationLocalModel {
  id: string;
  label: string;
  mode: "streaming" | "segmented";
  languageSupport: "supported" | "unsupported" | "unknown";
  downloadSize: string;
}

export interface DictationModelDetails {
  localModels?: readonly DictationLocalModel[];
  transcriptionApi?: "openai-transcriptions" | "xai-stt";
}

export interface DictationConfiguration extends DictationModelDetails {
  protocolVersion: 2;
  configurationId: string;
  /** Native auxiliary-provider policy; offline does not disable network access. */
  providerPolicy?: { mode: "unrestricted" | "active-provider"; activeProvider?: string };
  /** Effective native keybindings; empty lists explicitly disable the action. */
  hotkeys?: { pushToTalk: string[]; toggle: string[] };
  available: boolean;
  enabled: boolean;
  model: string;
  language: string;
  submitTrigger: DictationSubmitTrigger;
  mode: "streaming" | "segmented" | "batch";
  languageSupport: "supported" | "unsupported" | "unknown";
  cloud: boolean;
  credentials: "local" | "configured" | "missing" | "unknown";
  downloadRequired: boolean;
  downloadSize?: string;
  blockedReason?: "desktop-unavailable" | "live-active" | "capture-active" | "disabled" | "model-unavailable" | "provider-restricted" | "language-unsupported" | "credentials-missing";
  message?: string;
  sources: { enabled: string; language: string; submitTrigger: string; model?: string; credentials?: string };
}

export interface DictationChannel {
  protocolVersion: 2;
  audioId: string;
  sessionId: string;
  expiresAt: number;
  configuration: DictationConfiguration;
}

export interface DictationProgress {
  component?: string;
  stage: string;
  percent?: number;
  loaded?: number;
  total?: number;
}

/** Private, ephemeral state. Never put this in a command receipt or the Host ledger. */
export interface DictationCaptureState {
  phase: DictationPhase;
  committedText: string;
  partialText: string;
  submit: boolean;
  notice?: "no-speech";
  message?: string;
  progress?: DictationProgress;
  error?: { code: string; message: string };
}

/** The audio socket accepts PCM frames and high-bit-tagged, length-prefixed JSON controls. */
export type DictationInput =
  | { kind: "start"; mode: DictationInputMode; configurationId: string }
  | { kind: "recording" }
  | { kind: "drain"; requestId: string }
  | { kind: "stop" }
  | { kind: "cancel" }
  | { kind: "snapshot" }
  | { kind: "ping" };

/** Runtime-to-desktop NDJSON after the existing authenticated OK handshake. */
export type DictationEvent =
  | { kind: "state"; audioId: string; sequence: number; state: DictationCaptureState }
  | { kind: "drained"; audioId: string; sequence: number; requestId: string };

export interface DictationState extends DictationModelDetails {
  available: boolean; enabled: boolean; audioId?: string;
  phase: "off" | "prepared" | "starting" | "recording" | "transcribing" | "complete" | "error";
  text: string; model: string; language: string; cloud: boolean; downloadRequired: boolean; downloadSize?: string; error?: string;
}
export type DictationOperation =
  | { kind: "dictation.inspect"; sessionId: string }
  | { kind: "dictation.open"; sessionId: string; configurationId: string }
  | { kind: "dictation.status"; sessionId: string }
  | { kind: "dictation.prepare"; sessionId: string }
  | { kind: "dictation.start"; sessionId: string; audioId: string }
  | { kind: "dictation.stop"; sessionId: string; audioId: string }
  | { kind: "dictation.cancel"; sessionId: string; audioId: string };
export interface DictationResultMap {
  "dictation.inspect": DictationConfiguration;
  "dictation.open": DictationChannel;
  "dictation.status": DictationState; "dictation.prepare": DictationState; "dictation.start": DictationState; "dictation.stop": DictationState; "dictation.cancel": DictationState;
}
export const DICTATION_KINDS = ["dictation.inspect", "dictation.open", "dictation.status", "dictation.prepare", "dictation.start", "dictation.stop", "dictation.cancel"] as const;
export function isDictationKind(kind: string): kind is DictationOperation["kind"] { return (DICTATION_KINDS as readonly string[]).includes(kind); }
