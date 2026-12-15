import type { ArtifactRecord } from "./artifacts.js";
import type { RequestStallTimelineEntry } from "./state.js";

export type ProcessCaptureKind = "profile" | "report" | "memory";
export type ProcessCapture = { kind: ProcessCaptureKind; seconds?: number };
export interface AuthEncryptionDiagnostic {
  mode: "auto" | "on" | "off";
  source: "default" | "environment" | "global";
  keychainAvailable: boolean;
  /** State of the open local store. Omitted when the store is owned elsewhere. */
  sealingNewWrites?: boolean;
}
export interface ProcessDiagnosticsStatus {
  platform: string;
  captures: ProcessCaptureKind[];
  unavailableReason?: "artifact-channel";
  authEncryption: AuthEncryptionDiagnostic;
  predictions?: { source: "native-history"; offered: number; accepted: number };
}
export interface ProcessCaptureResult {
  id: string;
  capturedAt: number;
  kind: ProcessCaptureKind | "perf";
  asset: Pick<ArtifactRecord, "artifactId" | "name" | "mimeType" | "bytes" | "sha256"> & { kind: "export" };
}
export interface LiveRequestRetryRecord {
  readonly attempt: number;
  readonly maxAttempts?: number;
  readonly at: number;
  readonly status?: number;
  readonly delayMs?: number;
  readonly message?: string;
}

export interface LiveRequestDiagnosticsInput {
  readonly sessionId: string;
  readonly agentId?: string;
  readonly mode?: "request" | "raw-sse" | "logs";
  readonly cursor?: number;
}

export interface LiveRequestDiagnostics {
  readonly sessionId: string;
  readonly agentId?: string;
  readonly requestId?: string;
  readonly provider?: string;
  readonly model?: string;
  readonly phase: "idle" | "connecting" | "waiting-first-event" | "streaming" | "retrying" | "completed" | "failed" | "aborted";
  readonly startedAt?: number;
  readonly ttftMs?: number;
  readonly elapsedMs?: number;
  readonly keepaliveCount: number;
  readonly eventCount: number;
  readonly eventsPerSecond?: number;
  readonly responseHeaders?: Readonly<Record<string, string>>;
  readonly retries: readonly LiveRequestRetryRecord[];
  readonly timeline: readonly RequestStallTimelineEntry[];
  readonly rawSseLines?: readonly string[];
  readonly logLines?: readonly string[];
  readonly nextCursor?: number;
  readonly truncated?: boolean;
}

export interface PerfHotspotEntry {
  readonly name: string;
  readonly module?: string;
  readonly selfMs: number;
  readonly totalMs: number;
  /** Fraction of sampled CPU time, from 0 to 1. */
  readonly share: number;
}

export interface PerfStallBucket {
  /** Start of the time bucket, in ISO 8601. */
  readonly bucketAt: string;
  readonly maxLagMs: number;
  readonly p95LagMs: number;
  readonly stallCount: number;
}

export interface PerfSamplingReport {
  readonly enabled: boolean;
  readonly days: number;
  /** Sampling windows in the agent directory, counting each thread's window once. */
  readonly sampleCount: number;
  readonly summary: {
    readonly totalStalls: number;
    readonly maxLagMs: number;
    readonly avgLagMs: number;
  };
  readonly cpuHotspots: readonly PerfHotspotEntry[];
  readonly eventLoopStalls: readonly PerfStallBucket[];
}

export type ProcessDiagnosticsOperation =
  | { kind: "diagnostics.debug.status"; sessionId: string }
  | { kind: "diagnostics.debug.capture"; sessionId: string; capture: ProcessCapture }
  | { kind: "diagnostics.request.abortAndRetry"; sessionId: string; agentId?: string }
  | { kind: "diagnostics.perf.read"; sessionId: string; days?: number }
  | { kind: "diagnostics.perf.export"; sessionId: string; days?: number; anonymize: true };
export interface ProcessDiagnosticsResultMap {
  "diagnostics.debug.status": ProcessDiagnosticsStatus;
  "diagnostics.debug.capture": ProcessCaptureResult;
  "diagnostics.request.abortAndRetry": { retried: true };
  "diagnostics.perf.read": PerfSamplingReport;
  "diagnostics.perf.export": ProcessCaptureResult;
}
export const PROCESS_DIAGNOSTICS_KINDS = [
  "diagnostics.debug.status", "diagnostics.debug.capture", "diagnostics.request.abortAndRetry",
  "diagnostics.perf.read", "diagnostics.perf.export",
] as const;
export const PROCESS_DIAGNOSTICS_READ_KINDS = ["diagnostics.debug.status", "diagnostics.perf.read"] as const;
