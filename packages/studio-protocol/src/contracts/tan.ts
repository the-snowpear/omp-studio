import type { StudioAgentUsage } from "./agents-jobs.js";
import type { AgentId, JobId } from "./ids.js";

export type TanStatus = "running" | "completed" | "parked" | "aborted" | "failed";

export interface TanFollowUpEntry {
  readonly id: string;
  readonly prompt: string;
  readonly reply?: string;
  readonly status: "running" | "completed" | "failed";
  readonly startedAt: string;
  readonly completedAt?: string;
  readonly usage?: StudioAgentUsage;
  readonly error?: string;
}

export interface TanSessionView {
  readonly tanId: string;
  readonly name: string;
  readonly agentId: AgentId;
  readonly jobId?: JobId;
  readonly parentMessageId?: string;
  readonly status: TanStatus;
  readonly work: string;
  readonly activity?: string;
  readonly report?: string;
  readonly startedAt: string;
  readonly completedAt?: string;
  readonly durationMs?: number;
  readonly usage?: StudioAgentUsage;
  readonly followUps: readonly TanFollowUpEntry[];
  readonly canFollowUp: boolean;
  readonly error?: string;
}
