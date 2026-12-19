import type { SessionRewindTargetOptions } from "./session-tree.js";
import type { RuntimeViewOperation } from "./runtime-views.js";
import type { ModelServicesOperation } from "./model-services.js";
import type { SessionOwnerOperation } from "./session-owner";
import type { ContextViewOperation } from "./context-view";
import type { WorkbenchOperation } from "./workbench";
import type { UpgradeOperation } from "./runtime-upgrade";
import type { AgentOperation, JobOperation } from "./agents-jobs";
import type { EvaluationOperation } from "./evaluation";
import type { RichTextPart, SessionTranscriptRead, SessionTranscriptReadBlockInput } from "./conversation";
import type { CommandId, InteractionId, WorkspaceId } from "./ids";
import type { SessionKind } from "./session-kind";
import type { RemoteInteractionResponse } from "./interactions";
import type { LoopCondition, SessionThinkingSelector } from "./state";
import type {
  StudioRuntimeSettingSetOperation,
  StudioRuntimeSettingKey,
} from "./runtime-settings";

export interface LoopLimit {
  turns?: number;
  minutes?: number;
  tokens?: number;
}

export type CoreOperation =
  | { kind: "turn.submit"; clientSubmissionId?: string; sessionId: string; text: string; literal?: true; images?: unknown[]; richText?: readonly import("./conversation").RichTextPart[]; mode?: "plan" | "goal" | "vibe" | "precise"; setGoal?: true; model?: string; thinking?: string; manual?: boolean }
  | { kind: "core.prompt"; clientSubmissionId?: string; text: string; images?: unknown[] }
  | { kind: "core.steer"; clientSubmissionId?: string; text: string; images?: unknown[] }
  | { kind: "core.followUp"; text: string; images?: unknown[] }
  | { kind: "core.abort"; withdraw?: { sessionId: string; promptId: string } }
  | { kind: "runtime.snapshot"; timeTravelCapture?: boolean; replyParts?: true }
  | { kind: "runtime.pause" }
  | { kind: "runtime.resume"; expectedPauseEpoch: number }
  | { kind: "runtime.settings.get"; keys?: readonly StudioRuntimeSettingKey[]; checkHindsight?: boolean }
  | StudioRuntimeSettingSetOperation
  | { kind: "runtime.shutdown"; drain: true };

export type SessionForkMode = "head" | "before-user" | "after-entry";

export interface SessionEditorImage {
  readonly type: "image";
  readonly mimeType: "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/svg+xml";
  readonly data: string;
}

/** One-use reference to bytes staged in the target Runtime session. */
export interface StagedPromptImage {
  readonly type: "stagedImage";
  readonly mimeType: SessionEditorImage["mimeType"];
  readonly uploadId: string;
}

/** Receipt-only editor content; image bytes never enter the public transcript. */
export interface SessionEditorRestore {
  readonly editorText?: string;
  readonly editorRichText?: readonly RichTextPart[];
  readonly editorImages?: readonly SessionEditorImage[];
}

export interface SessionForkResult extends SessionEditorRestore {
  readonly forked: true;
  readonly sourceSessionId: string;
  readonly newSessionId: string;
  readonly mode: SessionForkMode;
  readonly hasMessages: boolean;
  readonly title?: string;
  /** Persisted content retained by the clone, for local thumbnail migration. */
  readonly keptItemIds?: readonly string[];
}

export interface SessionRewindExecuteInput extends SessionRewindTargetOptions {
  readonly targetId: string;
  readonly restoreFiles: boolean;
  readonly selectedPaths?: readonly string[];
  readonly previewToken?: string;
  readonly allowStaleOverwrite?: boolean;
}

export interface SessionRewindUndoInput {
  readonly rewindId: string;
  readonly restoreFiles?: boolean;
}

export interface SessionRewindResult extends SessionEditorRestore {
  readonly rewindId: string;
  readonly previousLeafId: string | null;
  readonly newLeafId: string | null;
  readonly undone?: boolean;
  readonly reopenAsk?: { readonly toolCallId: string; readonly html: string };
  readonly fileRevert?: {
    readonly restoredPaths: readonly string[];
    readonly skippedPaths: readonly string[];
  };
}

export type SessionOperation =
  | { kind: "session.execute"; sessionId: string; language: "bash" | "python"; code: string; excludeFromContext: boolean }
  | { kind: "queue.enqueue"; text: string }
  | { kind: "session.clearContext" }
  | { kind: "session.drop" }
  | { kind: "session.fork"; mode?: SessionForkMode; targetId?: string; targetWorkspaceId?: WorkspaceId; targetSessionKind?: SessionKind; studioTargetCwd?: string }
  | ({ kind: "session.rewind.execute" } & SessionRewindExecuteInput)
  | ({ kind: "session.rewind.undo" } & SessionRewindUndoInput)
  | { kind: "session.handoff"; customInstructions?: string }
  /**
   * Switch the live session model — same semantics as `/model`, so it never
   * rewrites `modelRoles` on disk. `thinking` pins a level alongside the
   * switch; omitted, the target model's own default applies.
   */
  | { kind: "session.model.set"; selector: string; thinking?: SessionThinkingSelector }
  | { kind: "session.thinking.set"; level: SessionThinkingSelector }
  /**
   * Pin the session-scoped Task subagent model (the `task` entry of the
   * runtime-only `task.agentModelOverrides` layer — same semantics as the TUI
   * picker's alt+p Task mode, never written to disk). `null` clears the
   * override so the subagent inherits the session model again.
   */
  | { kind: "session.taskModel.set"; selector: string | null }
  | { kind: "session.tree.get" }
  | {
      kind: "session.tree.navigate";
      targetId: string;
      summarize?: boolean;
      customInstructions?: string;
      reanswer?: unknown;
      exactLeaf?: boolean;
      restoreRoot?: boolean;
    }
  | { kind: "turn.retry" }
  /**
   * Resume the turn that stopped without a final report (operator abort,
   * provider error, or a process exit closed at load). Same hidden `synthetic`
   * continue the TUI's `c` / `.` shortcut sends, so no user message enters the
   * transcript. Refuses while streaming.
   */
  | { kind: "core.continue" }
  | { kind: "session.fast.set"; enabled: boolean }
  | { kind: "session.prewalk.arm"; target?: string }
  | { kind: "session.prewalk.disarm" }
  | { kind: "session.prewalk.restart" }
  | SessionTranscriptRead
  | ({ kind: "session.transcript.readBlock" } & SessionTranscriptReadBlockInput);

export type ModeOperation =
  | { kind: "mode.plan.enter"; initialPrompt?: string }
  | { kind: "mode.plan.exit"; discardDraft?: boolean }
  | { kind: "mode.plan.review.open" }
  | {
      kind: "mode.plan.review.respond";
      /**
       * `execute` clears conversation context, `compact` distills it, `keep`
       * preserves it. `approve` is the keep-context alias.
       */
      decision: "execute" | "compact" | "keep" | "approve" | "refine" | "dismiss";
      feedback?: string;
    }
  | { kind: "mode.plan.review.saveAndQuit"; path: string }
  | { kind: "mode.precise.enter"; initialPrompt?: string }
  | { kind: "mode.vibe.enter"; initialPrompt?: string }
  | { kind: "mode.precise.exit" }
  | { kind: "mode.vibe.exit" }
  | { kind: "goal.create"; objective: string; tokenBudget?: number }
  | { kind: "goal.replace"; objective: string; tokenBudget?: number }
  | { kind: "goal.show" }
  | { kind: "goal.setBudget"; tokenBudget?: number }
  | { kind: "goal.pause" }
  | { kind: "goal.resume" }
  | { kind: "goal.drop" }
  | { kind: "goal.guided.start"; initial?: string }
  | { kind: "loop.enable"; prompt?: string; limit?: LoopLimit; condition?: LoopCondition }
  | { kind: "loop.pause" }
  | { kind: "loop.disable" };

export type CompositeOperation =
  | { kind: "btw.ask"; question: string; working?: true; images?: readonly import("./runtime-upgrade.js").BtwInputImage[]; command?: { name: string; arguments: string } }
  | { kind: "btw.abort"; ephemeralId: string }
  | { kind: "btw.branch"; branchToken: string }
  | { kind: "tan.start"; work: string; name?: string }
  | { kind: "omfg.generate"; complaint: string }
  | { kind: "omfg.amend"; candidateId: string; feedback: string }
  | {
      kind: "omfg.commit";
      candidateId: string;
      scope: "project" | "user";
      overwrite: boolean;
    }
  | { kind: "live.start"; deviceId?: string }
  | { kind: "live.stop" };

export type OperatorOperation =
  | { kind: "operator.manifest.get" }
  | { kind: "operator.invoke"; commandId: string; arguments?: unknown; prompt?: {
      sessionId: string; richText: readonly RichTextPart[]; images?: unknown[]; streamingBehavior: "steer" | "followUp";
    } };

export type ApprovalMode = "always-ask" | "always-ask-cached" | "write" | "yolo";

export type PermissionOperation = {
  kind: "permissions.mode.set";
  mode: ApprovalMode;
  /** Persist to the OMP global configuration; false = runtime-local override. */
  persist: boolean;
};

export type TransferOperation = {
  kind: "tui.transfer";
  commandId: CommandId;
  interactionId?: InteractionId;
};

export type StudioOperation =
  | SessionOwnerOperation
  | ContextViewOperation
  | RuntimeViewOperation
  | ModelServicesOperation
  | WorkbenchOperation
  | UpgradeOperation
  | CoreOperation
  | SessionOperation
  | ModeOperation
  | CompositeOperation
  | OperatorOperation
  | PermissionOperation
  | TransferOperation
  | AgentOperation
  | JobOperation
  | EvaluationOperation
  | RemoteInteractionResponse;

export type CommandConcurrency =
  | "read-concurrent"
  | "queue-compatible"
  | "session-exclusive"
  | "process-exclusive";

export type CommandRisk = "normal" | "sensitive" | "destructive";
export type CommandEffect = "read" | "session" | "workspace" | "process" | "external";
