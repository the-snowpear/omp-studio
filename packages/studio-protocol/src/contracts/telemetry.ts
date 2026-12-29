import type { SessionId } from "./ids.js";
import type { AccountUsageUnit } from "./accounts.js";

export interface ReportedCredits {
  readonly reported: number;
  readonly unreportedCalls: number;
}

export interface SessionCopilotCredits extends ReportedCredits {
  readonly unit: Extract<AccountUsageUnit, "credits">;
  readonly subagents?: ReportedCredits;
  readonly retries?: ReportedCredits;
}

export interface GenerationSpeedSample {
  /** Milliseconds from the request start; no samples are synthesized during TTFT or tool execution. */
  readonly atMs: number;
  readonly tps: number;
}

export interface GenerationSpeedRequest {
  readonly id: string;
  readonly startedAt: number;
  readonly completedAt?: number;
  /** Final reported output only; zero while the request is in flight or failed without final usage. */
  readonly outputTokens: number;
  readonly ttftMs?: number;
  /** Measured request duration minus TTFT, never wall time substituted for unknown TTFT. */
  readonly generationMs?: number;
  readonly samples?: readonly GenerationSpeedSample[];
}

export interface GenerationSpeedTool {
  readonly id: string;
  readonly tool: string;
  readonly startedAt: number;
  readonly completedAt?: number;
}

export interface GenerationSpeedTurn {
  readonly id: string;
  readonly startedAt: number;
  readonly completedAt?: number;
  /** Sum of final reported output from completed requests, excluding in-flight estimates. */
  readonly outputTokens: number;
  readonly inputTokens?: number;
  readonly totalTokens?: number;
  /** Absent if any completed request contributing output has unknown generation time. */
  readonly generationMs?: number;
  /** TTFT of the first request in this user turn. */
  readonly ttftMs?: number;
  readonly requestCount: number;
  readonly toolCallCount: number;
}

export interface GenerationSpeedTrace extends GenerationSpeedTurn {
  readonly requests: readonly GenerationSpeedRequest[];
  readonly tools: readonly GenerationSpeedTool[];
  readonly phase: "waiting" | "generating" | "tool" | "idle";
  readonly sampleSource?: "local-tokenizer";
  /** Some samples or earlier request/tool details were omitted to bound the trace. */
  readonly samplesTruncated?: boolean;
}

export interface GenerationSpeedTelemetry {
  readonly turns: readonly GenerationSpeedTurn[];
  readonly latestTurn?: GenerationSpeedTrace;
  readonly historyTruncated?: boolean;
}

/** Provider-side requests in one response, never token counts or tool arguments. */
export interface ServerToolUsage { readonly webSearch?: number; readonly webFetch?: number }

export interface ContextUsageFacts {
  /** A server anchor can have a locally counted tail. No live anchor means an estimate. */
  readonly contextTokensSource?: "server" | "estimate";
  readonly serverContextTokens?: number;
  readonly toolSchemasInContext?: boolean;
}

/** Sanitized Runtime telemetry for the active session; no message bodies or tool arguments. */
export interface SessionTelemetrySnapshot {
  readonly offTranscript?: ReadonlyArray<{ kind: "title" | "jobCaption" | "judge" | "cacheWarming"; requests: number; tokens: number }>;
  readonly decisionModels?: ReadonlyArray<{ purpose: string; provider: string; model: string; requests: number; tokens: number }>;
  readonly treeCost?: number;
  readonly copilotCredits?: SessionCopilotCredits;
  readonly budget?: { warnCost: number | null; maxCost: number | null; limitReached: boolean };
  readonly editRejections?: Record<string, number>;
  readonly advisorCost?: number;
  readonly generationTps?: number;
  readonly generationSpeed?: GenerationSpeedTelemetry;
  readonly requestedModel?: string;
  readonly servedModel?: string;
  readonly sessionId: SessionId;
  readonly capturedAt: string;
  readonly tokens: {
    readonly input: number;
    readonly output: number;
    readonly reasoning: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
    readonly total: number;
    /** Runtime-native cost value; currency is intentionally not inferred. */
    readonly cost: number;
  };
  /** Usage from the latest completed assistant response, if available. */
  readonly lastCompletedTurn?: {
    readonly input: number;
    readonly output: number;
    readonly reasoning: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
    readonly total: number;
    readonly cost: number;
    readonly completedAt: string;
    /** Occupancy reported for that response only; it may no longer be the active anchor. */
    readonly contextTokens?: number;
    readonly contextTokensSource?: "server" | "estimate";
    readonly server?: ServerToolUsage;
    /** Provider request wall time in milliseconds; absent when unmeasured. */
    readonly durationMs?: number;
    /** Output tokens per second over `durationMs`; absent when underivable. */
    readonly tps?: number;
  };
  readonly context: ContextUsageFacts & {
    readonly contextWindow: number;
    readonly instructionFilesTokens?: number;
    readonly usedTokens: number;
    readonly percent: number;
    readonly anchored: boolean;
    readonly systemPromptTokens: number;
    readonly systemContextTokens: number;
    readonly systemToolsTokens: number;
    readonly skillsTokens: number;
    readonly messagesTokens: number;
  } | null;
  readonly unavailableReason?: SessionTelemetryUnavailableReason;
}

export type SessionTelemetryUnavailableReason =
  | "runtime_not_ready"
  | "model_context_unknown"
  | "probe_dynamic_context_disabled";

/** Where a `session.telemetry.read` result came from. */
export type SessionTelemetrySource = "live" | "persisted" | "archive-recomputed";

/** How to interpret the numbers of a `session.telemetry.read` result. */
export type SessionTelemetrySemantics =
  | "current-live"
  | "last-observed"
  | "current-environment-recomputed";

/** Result of the read-only `session.telemetry.read` client query. */
export interface SessionTelemetryReadResult {
  readonly sessionId: SessionId;
  readonly source: SessionTelemetrySource;
  readonly semantics: SessionTelemetrySemantics;
  readonly telemetry: SessionTelemetrySnapshot;
}

export type SessionTelemetryEvent = {
  readonly kind: "session.telemetry.changed";
  readonly sessionId: SessionId;
  readonly telemetry: SessionTelemetrySnapshot;
};
