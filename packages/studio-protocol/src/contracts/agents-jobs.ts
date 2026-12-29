import type { AgentId, Generation, JobId, OpaqueCursor } from "./ids";
import type { RichTextPart, TranscriptContentCursor } from "./conversation";
import type { JobWidgetView } from "./runtime-features";
import type { JobActionsView } from "./job-actions";

import type { ShellProgramStep } from "./shell-view.js";

export type AgentStatus =
  | "starting"
  | "running"
  | "idle"
  | "parked"
  | "reviving"
  | "aborted"
  | "failed"
  | "released";

/** Native prompt groups of one stepped task, not independent per-user-step jobs. */
export interface StudioTaskStepState {
  /** Native task-steps prompts; more than four user steps share prompt groups. */
  prompts: readonly string[];
  /** Leading groups dispatched to the same agent. Sent does not mean completed. */
  sent: number;
  /** Groups that delivered a clean native yield/final result. */
  completed: number;
  /** Unknown is reserved for historical task-steps entries without execution metadata. */
  phase: "running" | "completed" | "interrupted" | "failed" | "budget" | "unknown";
  reason?: string;
}

/** Cumulative per-agent usage totals; mirrors the runtime hub projection. */
export interface StudioAgentUsage {
  generationTps?: number;
  tokens: number;
  requests: number;
  tools: number;
  cost: number;
  durationMs: number;
  durationKind?: string;
  contextTokens?: number;
  contextWindow?: number;
}

export interface SubagentRetryState {
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly nextRetryAt: number;
  readonly errorSummary?: string;
}

export interface ExternalSourceCapabilities {
  readonly canSteer?: boolean;
  readonly canFollowUp?: boolean;
  readonly canKill?: boolean;
  readonly canRevive?: boolean;
  readonly disabledReasons?: Readonly<Record<string, string>>;
}

export interface StudioTodoPlan {
  phases: Array<{ name: string; tasks: Array<{ content: string; status: "pending" | "in_progress" | "completed" | "abandoned" }> }>;
  truncated: boolean;
}

export interface StudioAgentSnapshot {
  /** Current task, independent of the latest activity or assistant response. */
  taskSummary?: string;
  /** Pending native task progress, not a synthetic starting agent. */
  queued?: boolean;
  /** The live handle supports generation-fenced model changes. */
  canSwitchModel?: boolean;
  todoPlan?: StudioTodoPlan;
  /** Shared task input recorded at the subagent's session_init. */
  sharedContext?: string;
  retry?: SubagentRetryState;
  source?: "native" | "extension";
  extensionId?: string;
  extensionName?: string;
  capabilities?: ExternalSourceCapabilities;
  mcpServers?: readonly string[] | "none";
  skillsAllowlist?: readonly string[];
  cacheRetention?: string;
  waitingOn?: string[];
  waiters?: Array<{ waiter: string; since: number; via: string[] }>;
  peer?: boolean;
  agentId: AgentId;
  generation: Generation;
  parentAgentId?: AgentId;
  kind: string;
  displayName: string;
  status: AgentStatus;
  assignment?: string;
  summary?: string;
  startedAt?: string;
  updatedAt: string;
  hasLiveSession: boolean;
  hasTranscript: boolean;
  unreadCount: number;
  activeJobIds: JobId[];
  /** Structured native execution state of this agent's single stepped task. */
  taskSteps?: StudioTaskStepState;
  /** Current stage of the task job running this agent, from its completion probe. */
  stage?: string;
  /** The running task's own completion estimate, 0–100. */
  completionPercent?: number;
  usage?: StudioAgentUsage;
  modelRole?: string;
  resolvedModel?: string;
  /** True when the reported model was selected by retry fallback routing. */
  modelIsFallback?: boolean;
  readOnly?: boolean;
  outputPath?: string;
  patchPath?: string;
  branchName?: string;
  nestedPatchPaths?: string[];
  isolated?: boolean;
  canRevive?: boolean;
  /** The agent definition explicitly disables long-term memory. */
  memoryDisabled?: boolean;
  /** Native task effort ceiling for the agent's current model, when capped. */
  effectiveMaxEffort?: string;
  peerMessagingEnabled?: boolean;
  allowedSlashCommands?: readonly string[];
}

/** Mirror of the native focused-subagent command names; Runtime owns argument checks. */
export const SUBAGENT_SLASH_COMMAND_KINDS = [
  "btw", "copy", "effort", "export", "jobs", "model", "retry", "switch", "usage",
  "advisor", "changelog", "computer", "context", "debug", "dirs", "dump", "extended-context",
  "fast", "memory", "reload", "rename", "sampling", "session", "share", "skillful", "slow",
  "stats", "todo", "tools", "trace", "ultrafast",
] as const;

export interface AgentCommandInvokeResult {
  ok: boolean;
  command: string;
  output?: string;
  message?: string;
  agentInvoked?: boolean;
  snapshot: StudioAgentSnapshot;
}

/** Peer discovery deliberately carries no cwd, session file or artifact path. */
export interface StudioAgentPeerSnapshot {
  id: string;
  agentId?: string;
  displayName: string;
  projectLabel: string;
  workspaceLabel?: string;
  scope: "tree" | "external";
  status: string;
}

export interface AgentPeersResult {
  peers: readonly StudioAgentPeerSnapshot[];
  peerMessagingEnabled: boolean;
}

export type AgentSubcommandsOperation =
  | { kind: "agent.stop"; agentId: string; expectedGeneration: number }
  | { kind: "agent.command.invoke"; agentId: AgentId; expectedGeneration: Generation; command: string; args?: string }
  | { kind: "agent.view.focus"; agentId: AgentId | null };

export interface AgentSubcommandsResultMap {
  "agent.stop": { stopped: true };
  "agent.command.invoke": AgentCommandInvokeResult;
  "agent.view.focus": { changed: boolean };
}

export const AGENT_SUBCOMMAND_KINDS = ["agent.command.invoke", "agent.view.focus", "agent.stop"] as const;

export type JobStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

export interface StudioJobSnapshot {
  latestLine?: string;
  source?: "native" | "extension";
  extensionId?: string;
  extensionName?: string;
  capabilities?: ExternalSourceCapabilities;
  programChain?: readonly ShellProgramStep[];
  activeStep?: ShellProgramStep;
  changedFilesCount?: number;
  caption?: string;
  jobId: JobId;
  generation: Generation;
  ownerAgentId: AgentId;
  agentId?: AgentId;
  type: string;
  label: string;
  status: JobStatus;
  startedAt?: string;
  /** When the run settled; a finished job's duration is frozen at this instant. */
  completedAt?: string;
  summary?: string;
  /** Full command line of a job that spawned a process (the label is cut short). */
  command?: string;
  /** A running task's own completion estimate, 0–100. */
  completionPercent?: number;
  /** Native prompt-group execution state, when this is a stepped task job. */
  taskSteps?: StudioTaskStepState;
  /** Latest native GitHub workflow watch associated with this task/eval job. */
  actions?: JobActionsView;
  /** What the job is doing now: a subagent's stage. */
  stage?: string;
  /** Live widget (the last view seen once the job settled). */
  widget?: JobWidgetView;
}

/** Lineage of a job owner up to the session's root agent (absent `parentId` = child of the root). */
export interface StudioJobAgentLink {
  id: AgentId;
  parentId?: AgentId;
}

export type AgentOperation =
  | { kind: "agent.list"; includeTerminal?: boolean; includePersisted?: boolean }
  | { kind: "agent.get"; agentId: AgentId }
  | {
      kind: "agent.spawn";
      definition: string;
      model?: string[];
      assignment?: string;
      /** Ordered user steps; native grouping and execution stay with the task executor. */
      steps?: string[];
      solutionSpace?: string;
      context?: string;
      async?: boolean;
      isolation?: string;
      effort?: string;
    }
  | {
      kind: "agent.send";
      agentId: AgentId;
      expectedGeneration: Generation;
      text: string;
      mode: "prompt" | "steer" | "followUp";
      richText?: readonly RichTextPart[];
      images?: unknown[];
    }
  | { kind: "agent.kill"; agentId: AgentId; expectedGeneration: Generation }
  | { kind: "agent.revive"; agentId: AgentId; expectedGeneration: Generation }
  | { kind: "agent.release"; agentId: AgentId; expectedGeneration: Generation }
  | { kind: "agent.transcript.read"; agentId: AgentId; cursor?: OpaqueCursor; limit?: number }
  | { kind: "agent.conversation.read"; agentId: AgentId; cursor?: OpaqueCursor; contentCursor?: TranscriptContentCursor; limit?: number }
  | { kind: "agent.subscribe"; level: "progress" | "events" };

export type JobOperation =
  | { kind: "job.list"; ownerAgentId?: AgentId; includeRecent?: boolean }
  | { kind: "job.get"; jobId: JobId }
  | { kind: "job.cancel"; jobId: JobId; expectedGeneration: Generation }
  | { kind: "job.subscribe" };

export interface AgentTranscriptMessage {
  id: string;
  role: "user" | "assistant" | "custom" | "system";
  ts: number;
  text: string;
}

export interface AgentTranscriptPage<TMessage = AgentTranscriptMessage> {
  agentId: AgentId;
  generation: Generation;
  cursor: OpaqueCursor;
  nextCursor?: OpaqueCursor;
  messages: TMessage[];
  eof: boolean;
}
