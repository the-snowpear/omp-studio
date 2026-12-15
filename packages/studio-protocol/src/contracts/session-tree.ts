export interface SessionBranchGraphNode {
  readonly id: string;
  readonly parentId: string | null;
  readonly kind: "user" | "assistant" | "thinking" | "assistantText" | "toolCall" | "ask" | "compaction";
  readonly messageId: string;
  /** Present only for messages outside the current session. Open their owner before rewinding. */
  readonly ownerSessionId?: string;
  readonly blockIndex?: number;
  readonly toolCallId?: string;
  readonly toolName?: string;
  readonly label: string;
  readonly preview: string;
  readonly createdAt: string;
  readonly onActivePath: boolean;
  readonly lane: number;
  readonly branchCount: number;
  readonly forkedSessionIds?: readonly string[];
  readonly hasAskForm?: boolean;
}

export interface SessionBranchGraph {
  readonly sessionId: string;
  readonly activeLeafId: string | null;
  readonly nodes: readonly SessionBranchGraphNode[];
  readonly emptyBranchesFiltered: number;
  readonly supportsFineGrainedRewind: boolean;
}

export interface SessionBranchComparisonEntry {
  readonly id: string;
  readonly role: string;
  readonly kind: string;
  readonly preview: string;
  readonly toolName?: string;
  readonly isError?: boolean;
}

export interface SessionBranchComparison {
  readonly forkPointId: string;
  readonly branches: ReadonlyArray<{
    readonly branchLeafId: string;
    readonly forkedSessionId?: string;
    readonly label: string;
    readonly firstPrompt: string;
    readonly createdAt: string;
    readonly entries: readonly SessionBranchComparisonEntry[];
  }>;
}

export interface SessionRewindTargetOptions {
  readonly granularity?: "turn" | "message" | "thinking" | "assistantText" | "toolCall";
  readonly blockIndex?: number;
  readonly toolCallId?: string;
  readonly stopInFlight?: boolean;
  readonly summarizeBranch?: boolean;
  readonly summaryInstructions?: string;
  readonly reopenAsk?: boolean;
}
