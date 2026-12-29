import type { CommandId, InteractionId } from "./ids";

export type InteractionKind = "confirm" | "select" | "input" | "editor" | "approval" | "ask" | "form";

interface InteractionBase {
  interactionId: InteractionId;
  commandId: CommandId;
  title: string;
}

export interface InteractionOption {
  id: string;
  label: string;
  description?: string;
  icon?: string;
}

export interface InteractionSearch {
  placeholder?: string;
  debounceMs: number;
}

export interface InteractionSearchPage {
  options: InteractionOption[];
  more: boolean;
  /** The source failed, but the typed query resolved to direct choices. */
  searchFailed?: true;
}

export type RemoteInteractionRequest =
  | (InteractionBase & {
      kind: "confirm";
      message: string;
      destructive?: boolean;
    })
  | (InteractionBase & {
      kind: "select";
      options: InteractionOption[];
      search?: InteractionSearch;
      multiple?: boolean;
      initialIndex?: number;
      selectionMarker?: "radio" | "checkbox";
      checkedIndices?: readonly number[];
      markableCount?: number;
    })
  | (InteractionBase & {
      kind: "input";
      placeholder?: string;
      secret?: boolean;
      riskAcknowledgement?: boolean;
    })
  | (InteractionBase & {
      kind: "editor";
      content?: string;
      language?: string;
      promptStyle?: boolean;
    })
  | (InteractionBase & {
      kind: "approval";
      approvalType: string;
      details: unknown;
      /** Label of the "approve for this session" choice, when the Runtime offers it. */
      session?: string;
      /** Remembered-approval choices of an `always-ask-cached` prompt, in display order. */
      grants?: ApprovalGrantChoice[];
    })
  | (InteractionBase & {
      kind: "ask";
      acceptImages?: boolean;
      questions: RemoteAskQuestion[];
    })
  | (InteractionBase & {
      kind: "form";
      declinable?: boolean;
      summary: string;
      fieldCount: number;
      sectionCount: number;
      /** Native form inactivity duration. The Renderer owns its one resettable countdown. */
      timeoutMs?: number;
    });

/**
 * One remembered-approval choice. Submitting `{ grant: scope, always }`
 * remembers it for this session (`always: false`) or across sessions.
 */
export type ApprovalGrantChoice = {
  scope: "folder" | "target";
  label: string;
  alwaysLabel: string;
};

/**
 * Submit value of an approval interaction: `true`/`"once"` approve this call,
 * `"session"` and grants only when offered. Cancel denies.
 * The persistent text-tool-calls permission accepts only "allow-for-model", never a generic approval.
 */
export type ApprovalAnswerValue = true | "once" | "session" | "allow-for-model" | { grant: ApprovalGrantChoice["scope"]; always: boolean };

export type RemoteAskOption = {
  id: string;
  label: string;
  description?: string;
  preview?: string;
};

export type RemoteAskQuestion = {
  id: string;
  question: string;
  header?: string;
  options: RemoteAskOption[];
  multiple?: boolean;
  recommended?: number;
};

export interface RemoteInteractionResponse {
  kind: "interaction.respond";
  interactionId: InteractionId;
  commandId: CommandId;
  /** Captured GUI lease; omitted only by legacy Runtime/TUI callers. */
  leaseGeneration?: number;
  decision: "submit" | "cancel";
  value?: unknown;
}

/**
 * Full recoverable pending interaction carried by the snapshot. The request
 * is the same shape the Bridge carries; the Host redacts and length-limits
 * before mapping to the Client contract. At most one pending Interaction
 * exists in a snapshot; a second request must fail closed.
 */
export interface StudioPendingInteraction {
  readonly request: RemoteInteractionRequest;
  readonly owner: "gui" | "tui";
  readonly leaseGeneration: number;
}

export interface RemoteInteractionRequiredEvent {
  kind: "interaction.required";
  request: RemoteInteractionRequest;
  owner: "gui" | "tui";
  leaseGeneration: number;
}

export interface StudioInteractionResolvedEvent {
  kind: "interaction.resolved";
  interactionId: InteractionId;
  commandId: CommandId;
  leaseGeneration: number;
  outcome: "submitted" | "cancelled" | "aborted" | "expired";
  /** Present when an extension settled an open tool approval via ApprovalBroker. */
  resolutionSource?: "extension";
  toolCallId?: string;
  parentToolCallId?: string;
  toolName?: string;
  approved?: boolean;
}
