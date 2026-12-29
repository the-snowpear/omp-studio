import type { StudioAgentSnapshot, StudioJobAgentLink, StudioJobSnapshot } from "./agents-jobs";
import type { ApprovalMode } from "./commands";
import type { DeferredContentRef } from "./conversation.js";
import type { ChatSystemPromptConfig, SessionKind } from "./session-kind";
import type {
  AgentId,
  CommandId,
  Generation,
  InteractionId,
  JobId,
  RuntimeEpoch,
  RuntimeId,
  SessionId,
  StateVersion,
} from "./ids";
import type { StudioPendingInteraction } from "./interactions";
import type { ModelPresetEdits } from "./session-options";
import type { SessionTelemetrySnapshot } from "./telemetry";
import type {
  StudioCompactionSpeculation,
  StudioRuntimeSettingsSnapshot,
  StudioRuntimeSettingsActivation,
} from "./runtime-settings";

export interface PlanState {
  status: "off" | "active" | "paused" | "review";
  planReference?: string;
  /** Present while a proposal is recoverable. Refinement and execution retire it. */
  reviewHidden?: boolean;
  /** A live review can differ from the submitted transcript after an edit. */
  bodyRef?: DeferredContentRef & { readonly reviewId: string };
  bodyTruncated?: true;
  title?: string;
  body?: string;
}

export interface GoalState {
  status: "off" | "active" | "paused" | "complete";
  objective?: string;
  tokenBudget?: number;
  tokensUsed?: number;
}

export interface VibeState {
  enabled: boolean;
  workerAgentIds: AgentId[];
}

export interface LoopCondition {
  command: string;
  until: boolean;
}

export interface LoopState {
  status: "waiting" | "running" | "paused";
  prompt?: string;
  iterations?: number;
  condition?: LoopCondition;
  evaluatingCondition?: boolean;
}

export interface RetryState {
  attempt: number;
  maxAttempts: number;
  nextRetryAt: number;
  reason: "usage-limit" | "retry";
}

export interface FastState {
  /** User-facing toggle (`/fast on`). */
  enabled: boolean;
  /** Whether the active model currently realizes priority/fast. */
  active?: boolean;
  /** Whether turning Fast on changes requests. Older runtimes omit this. */
  supported?: boolean;
}

export interface PrewalkState {
  status: "off" | "armed" | "active";
  target?: string;
}

/**
 * Session thinking selectors the Runtime accepts and reports. `auto` is a
 * session-only mode (per-turn classification) and is never a `provider/model`
 * suffix; `inherit` is excluded because it resolves back to the provider
 * default instead of expressing an operator selection.
 */
export const SESSION_THINKING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "persistent",
] as const;

export type SessionThinkingLevel = (typeof SESSION_THINKING_LEVELS)[number];

export const SESSION_THINKING_SELECTORS = [...SESSION_THINKING_LEVELS, "auto"] as const;

export type SessionThinkingSelector = (typeof SESSION_THINKING_SELECTORS)[number];

/** Active model of the shared session. Never carries provider credentials. */
export interface SessionModelState {
  /** Canonical `provider/id` selector. */
  selector: string;
  provider: string;
  id: string;
  /** Effective level for the next request; absent when reasoning is disabled. */
  thinking?: SessionThinkingLevel;
  /** What the operator selected: a concrete level or `auto`. */
  configuredThinking?: SessionThinkingSelector;
  /** Selected native tier, refreshed even when only a :speed suffix changes. */
  speed?: "normal" | "fast" | "ultrafast" | "slow";
  preferredSpeed?: "ultrafast" | "fast";
}

export interface PauseState {
  unsettledTurns?: number;
  unfinishedJobs?: number;
  paused: boolean;
  pauseEpoch?: number;
  pausedAt?: string;
}

/** Source of the Runtime's persisted session title. */
export type SessionTitleSource = "user" | "auto";

export interface LiveState {
  status: "off" | "connecting" | "active" | "stopping" | "failed";
  deviceId?: string;
}

/** Upstream `RuntimeIdentity`: the omp build that wrote session entries. */
export interface SessionBuildIdentity {
  version: string;
  /** Source checkout commit; absent for installed builds. */
  commit?: string;
  branch?: string;
  /** Hash of the checkout's uncommitted diff; `unknown` when unread. */
  diff?: string;
  /** `OMP_BUILD_LABEL`. */
  label?: string;
}

export interface SessionBuildProvenance {
  current: SessionBuildIdentity;
  /** File order, consecutive repeats collapsed; `null` = entries written without a stamp. */
  history: Array<SessionBuildIdentity | null>;
}

/** Deferred until the next user turn. Its id only cancels this branch and model's preview. */
export interface PendingCompaction {
  readonly id: string;
  readonly method: string;
  readonly reason: "expired" | "refresh-missed" | "idle-timeout" | "model-switch";
  readonly contextTokens: number;
  readonly thresholdTokens: number;
  readonly targetTokens?: number;
}

export interface SessionEnabledCapabilities {
  readonly pendingCompaction?: PendingCompaction;
  /** Present only while an authored user prompt is still waiting for its first output. */
  readonly withdrawablePromptId?: string;
  readonly unsavedPreset?: ModelPresetEdits;
  readonly steeringTarget?: "steer" | "aside";
  readonly usageItems?: readonly string[];
  readonly browser?: { readonly active: boolean; readonly pageCount?: number; readonly mode?: "managed" | "relay" };
  readonly computer?: { readonly active: boolean; readonly observing?: boolean };
  readonly integrations?: readonly {
    readonly name: string;
    readonly label?: string;
    readonly status: "connected" | "connecting" | "disconnected" | "error";
  }[];
}

export interface RequestStallTimelineEntry {
  readonly at: number;
  readonly kind: string;
  readonly detail?: string;
}

export interface RequestStallState {
  readonly requestId?: string;
  readonly agentId?: string;
  readonly phase: "waiting-response" | "retrying" | "waiting-first-event" | "silent";
  readonly stalledSince: number;
  readonly silentMs: number;
  readonly keepaliveCount: number;
  readonly eventCount: number;
  readonly eventsPerSecond?: number;
  readonly retry?: {
    readonly attempt: number;
    /** A provider may retry without declaring an attempt limit. */
    readonly maxAttempts?: number;
    readonly nextRetryAt: number;
    readonly status?: number;
    readonly message?: string;
  };
  readonly timeline?: readonly RequestStallTimelineEntry[];
}

export interface OperatorStateSnapshot {
  readonly sessionCapabilities?: SessionEnabledCapabilities;
  readonly requestStall?: RequestStallState;
  continuationOf?: string;
  resumedFromSessionId?: string;
  runtimeId: RuntimeId;
  runtimeEpoch: RuntimeEpoch;
  stateVersion: StateVersion;
  sessionId: SessionId;
  readonly sessionKind?: SessionKind;
  readonly chatSystemPrompt?: ChatSystemPromptConfig;
  /** Runtime stays connected while the main AgentSession Worker sleeps/revives. */
  workerResidency?: "active" | "sleeping" | "recycling" | "reviving" | "dormant" | "failed";
  workerGeneration?: number;
  /** Native OMP SessionManager title; absent while the session is untitled. */
  sessionTitle?: string;
  /** Native source metadata when known; legacy titled sessions may omit it. */
  sessionTitleSource?: SessionTitleSource;
  isStreaming: boolean;
  isCompacting: boolean;
  compactionMode?: "normal" | "handoff";
  hintCompression?: { skills: number; mcp: number };
  activeMode: "normal" | "plan" | "goal" | "vibe" | "precise";
  /** Effective tool approval mode of the Runtime (override layer first). */
  approvalMode: ApprovalMode;
  plan?: PlanState;
  todoPlan?: StudioAgentSnapshot["todoPlan"];
  goal?: GoalState;
  vibe?: VibeState;
  loop?: LoopState;
  retry?: RetryState;
  /** Increments as native model discovery lands. Absent on legacy runtimes. */
  modelCatalogRevision?: number;
  /** Active session model; absent before the first model resolves. */
  model?: SessionModelState;
  /**
   * Session-scoped Task subagent model override; absent while the subagent
   * inherits the session model.
   */
  taskModel?: SessionModelState;
  fast?: FastState;
  prewalk?: PrewalkState;
  pause?: PauseState;
  live?: LiveState;
  pendingMessages: number;
  /** Pending native /schedule prompts, including while the session is idle. */
  scheduledPromptsCount?: number;
  /** Earliest pending scheduled prompt, as epoch milliseconds. */
  nextScheduledAt?: number;
  pendingInteraction?: StudioPendingInteraction;
  activeCommandIds: CommandId[];
  agentsRevision: number;
  jobsRevision: number;
  agents: StudioAgentSnapshot[];
  jobs: StudioJobSnapshot[];
  /** Lineage of the agents that own `jobs`, for nesting subagent jobs under their spawner. */
  jobAgents?: StudioJobAgentLink[];
  /**
   * The last run ended non-terminally and only a background-job result can
   * resume it: the turn is waiting on background jobs, not finished.
   */
  awaitingAsyncWork?: boolean;
  /** Native interactive consoles currently waiting for keyboard input. */
  ptyInputWaits?: Array<{
    /** The observing session, which may own a descendant's job. */
    sessionId: string;
    sourceSessionId?: string;
    ownerAgentId?: string;
    jobId?: string;
    jobGeneration?: number;
    toolCallId: string;
    command: string;
    pid?: number;
    waiting: boolean;
    notify: boolean;
  }>;
  /** Unresolved tool approval records persisted by the session. */
  waitingForApproval?: boolean;
  /**
   * How the last turn on the active branch ended, read from the tail assistant
   * message's `stopReason`. `interrupted` means it stopped without a final
   * report — an operator abort, a provider error, or a process exit that load
   * recovery closed — so `core.continue` can resume it. Absent before any turn
   * has run, and on Runtime versions that predate the field.
   */
  lastTurnOutcome?: "completed" | "interrupted";
  /** True when the last turn on the active branch stopped due to an API/provider error (`stopReason === "error"`). */
  lastTurnError?: boolean;
  /** omp builds that wrote this session, ending with the running one. */
  runtimeIdentity?: SessionBuildProvenance;
  telemetry?: SessionTelemetrySnapshot;
  /** Optional on older Runtime versions; present when the settings seam is available. */
  runtimeSettings?: StudioRuntimeSettingsSnapshot;
  runtimeSettingsActivation?: StudioRuntimeSettingsActivation;
  /** Optional Runtime compaction speculation state. */
  compactionSpeculation?: StudioCompactionSpeculation;
}

export interface RuntimeControlLease {
  holder: "gui" | "tui" | "system";
  generation: Generation;
  acquiredAt: string;
  expiresAt?: string;
  commandId?: CommandId;
  interactionId?: InteractionId;
}

export interface CommandLedgerEntry {
  commandId: CommandId;
  requestId: string;
  runtimeId: RuntimeId;
  runtimeEpoch: RuntimeEpoch;
  operationKind: string;
  requestedAt: string;
  status:
    | "requested"
    | "accepted"
    | "interaction_required"
    | "completed"
    | "failed"
    | "rejected"
    | "outcome_unknown";
  terminalAt?: string;
  stateVersionBefore?: StateVersion;
  stateVersionAfter?: StateVersion;
  errorCode?: string;
  /**
   * Runtime's own failure text for this command, kept beside `errorCode`.
   *
   * The ledger mirror is the only path some failures take to the client (the
   * facade-driven path returns the receipt directly), and a code alone cannot
   * say *which* argument the Runtime rejected — `INVALID_ARGUMENT` covers both
   * "Model is not available: x/y" and "Unsupported thinking level: z". Host
   * ledger entries never leave the Host process except as the message of a
   * `CommandReceipt`, so this carries no more than the direct path already does.
   */
  errorMessage?: string;
}

/** Force import/use of opaque job id in downstream projections without paths. */
export interface JobSelection {
  jobId: JobId;
}
