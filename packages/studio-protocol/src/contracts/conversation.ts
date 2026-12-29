import type { WorkTapeDetails } from "./work-tape.js";
import type { AgentId, OpaqueCursor, RuntimeEpoch, SessionId } from "./ids.js";

/**
 * Strict JSON value. Classes, functions, symbols, `undefined`, `NaN`,
 * `Infinity`, cyclic graphs, and objects with a non-null/non-Object prototype
 * are not representable and must be rejected at the trust boundary.
 */
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | readonly JsonValue[] | { readonly [key: string]: JsonValue };

export type ConversationRole = "user" | "assistant" | "system" | "extension" | "advisor";

/** Structural mirror of pi-wire RichText; no Runtime dependency in public contracts. */
export type RichTextAtom =
  | { readonly type: "secret"; readonly id: string; readonly n?: number; readonly ephemeral?: boolean; readonly ref?: string }
  | (({ readonly type: "image" } | { readonly type: "video" }) & { readonly n: number; readonly ref?: number; readonly dims?: { readonly w: number; readonly h: number }; readonly blob?: string; readonly link?: string })
  | { readonly type: "audio"; readonly n: number; readonly ref?: number; readonly duration?: number; readonly waveform?: readonly number[]; readonly link?: string }
  | { readonly type: "paste"; readonly n: number; readonly ref?: number; readonly content: RichText; readonly wrapped?: boolean }
  | { readonly type: "model"; readonly selector: string; readonly agent?: string; readonly name: string }
  | { readonly type: "skill"; readonly name: string; readonly path?: string }
  | { readonly type: "mention"; readonly url: string; readonly category: string; readonly label: string; readonly fallbackLabel?: string; readonly agent?: string };
export type RichTextPart = string | { readonly type: "md"; readonly data: string } | RichTextAtom;
export type RichText = RichTextPart | readonly RichText[];
export interface ConversationAtomReference {
  readonly token: string;
  readonly sessionId: string;
  readonly atom: RichTextAtom;
}
export type ConversationAtomReferences = Readonly<Record<string, ConversationAtomReference>>;

export const CONTENT_PARTS = ["text", "thinking", "arguments", "output", "data"] as const;
export type ContentPart = typeof CONTENT_PARTS[number];
export type UnavailableReason = "binary_image" | "source_missing" | "evicted" | "unsupported";

/** A first-party projection assertion, independent of the variable-sized payload. */
export type ToolProjection = "native-v1" | "mcp-v1" | "mcp-summary";
export interface FieldSanitizationNote {
  readonly hasRedactions?: true;
  readonly mediaStripped?: true;
  readonly unsupportedStripped?: true;
}
export interface ToolOutputGap {
  readonly mode: "tail" | "head-tail";
  readonly elidedHeadBytes?: number;
  readonly elidedMiddleBytes?: number;
}
export interface ToolChangeSummary {
  readonly state: "confirmed" | "preview" | "empty" | "incomplete";
  readonly files: readonly {
    readonly path: string;
    readonly op: "create" | "update" | "delete" | "move";
    readonly sourcePath?: string;
    readonly add?: number;
    readonly del?: number;
    readonly replacements?: number;
    readonly partial?: true;
  }[];
  readonly omittedFiles?: number;
}
export interface ToolMediaSummary {
  readonly inlineCount: number;
  readonly omittedCount: number;
  readonly totalCount: number;
  readonly frameRefTotal: number;
  readonly frameRefsOmitted?: number;
}

export interface DeferredContentRef {
  readonly toolProjection?: ToolProjection;
  readonly ref: string;
  readonly version: string;
  readonly totalBytes: number;
  readonly part: ContentPart;
  readonly source: "runtime" | "archive";
}

export type ContentOmission =
  | { readonly state: "deferred"; readonly ref: DeferredContentRef }
  | { readonly state: "unavailable"; readonly reason: UnavailableReason; readonly ref?: never }
  | { readonly state: "redacted"; readonly ref?: never };
export type ContentOmissions = Partial<Record<ContentPart, ContentOmission>>;

/** Structural continuation of one public item, independent of the history cursor. */
export interface TranscriptContentCursor {
  readonly itemId: string;
  readonly blockIndex: number;
  readonly version: string;
}

export interface ContentLocation {
  readonly itemId: string;
  readonly blockIndex?: number;
  readonly toolCallId?: string;
  readonly part: ContentPart;
}

export const READ_BLOCK_MIN_ENCODED_BYTES = 16 * 1024;
export const READ_BLOCK_DEFAULT_ENCODED_BYTES = 384 * 1024;
export const READ_BLOCK_MAX_ENCODED_BYTES = 512 * 1024;

export interface SessionTranscriptReadBlockBase {
  readonly sessionId: SessionId;
  readonly agentId?: AgentId;
  readonly childSessionId?: SessionId;
  /** UTF-8 byte offset in the public projection, never in its JSON envelope. */
  readonly offset?: number;
  readonly maxEncodedBytes?: number;
}
export interface SessionTranscriptReadBlockByRef extends SessionTranscriptReadBlockBase {
  readonly ref: string;
  readonly version: string;
  readonly relocate?: never;
}
export interface SessionTranscriptReadBlockByRelocate extends SessionTranscriptReadBlockBase {
  readonly relocate: ContentLocation & { readonly previousVersion?: string };
  readonly ref?: never;
  readonly version?: never;
}
export type SessionTranscriptReadBlockInput = SessionTranscriptReadBlockByRef | SessionTranscriptReadBlockByRelocate;
export interface SessionTranscriptReadBlockResult extends DeferredContentRef {
  readonly argumentsVerbatim?: true;
  readonly text: string;
  readonly offset: number;
  readonly nextOffset?: number;
  readonly truncated: boolean;
  readonly restartedFromZero?: true;
}

export type ConversationContentBlock = {
  omissions?: ContentOmissions;
  sanitizations?: Partial<Record<ContentPart, FieldSanitizationNote>>;
} & (
  | { type: "text"; text: string; richText?: readonly RichTextPart[]; atomReferences?: ConversationAtomReferences; truncated?: boolean; advisor?: string; severity?: "nit" | "concern" | "blocker" }
  /** Only provider-authored status lines are flagged; a summary is never a title. */
  | { type: "thinking"; text: string; titles?: true; truncated?: boolean }
  | {
      type: "toolCall";
      parentToolCallId?: string;
      argumentsVerbatim?: true;
      toolProjection?: ToolProjection;
      presentation?: "reply";
      toolCallId: string;
      toolName: string;
      arguments?: JsonValue;
      truncated?: boolean;
    }
  | {
      type: "toolResult";
      messageId?: string;
      toolProjection?: ToolProjection;
      changesSummary?: ToolChangeSummary;
      mediaSummary?: ToolMediaSummary;
      outputGap?: ToolOutputGap;
      toolCallId: string;
      toolName?: string;
      output?: string;
      data?: JsonValue;
      isError: boolean;
      truncated?: boolean;
    }
);

/** One-based index; each sibling resolves to its latest active content leaf. */
export interface ConversationBranchNav {
  readonly index: number;
  readonly total: number;
  readonly siblingLeaves: readonly string[];
}

export interface ConversationRootBranchNav {
  readonly total: number;
  readonly latestLeafId: string;
}

/** Counts exclude cache reads from billed input. No prompt or provider payload is retained. */
export interface RequestUsage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cost?: number;
  readonly completedAt?: number;
  readonly final: boolean;
}

export interface TurnLatencyMeta {
  readonly requestId?: string;
  readonly ttftMs?: number;
  readonly totalMs?: number;
  readonly retryCount?: number;
  readonly maxSilenceMs?: number;
  readonly hadSlowResponse?: boolean;
}

/** Read the timings persisted by OMP. Older session formats can omit any of them. */
export function turnLatencyFromMessage(message: {
  requestId?: unknown; ttft?: unknown; duration?: unknown; longestSilenceMs?: unknown; providerRetries?: unknown;
}): TurnLatencyMeta | undefined {
  const requestId = typeof message.requestId === "string" ? message.requestId : undefined;
  const ttftMs = typeof message.ttft === "number" ? message.ttft : undefined;
  const totalMs = typeof message.duration === "number" ? message.duration : undefined;
  const maxSilenceMs = typeof message.longestSilenceMs === "number" ? message.longestSilenceMs : undefined;
  const retryCount = Array.isArray(message.providerRetries) ? message.providerRetries.length : undefined;
  if (!requestId && ttftMs === undefined && totalMs === undefined && maxSilenceMs === undefined && !retryCount) return undefined;
  return {
    ...(requestId === undefined ? {} : { requestId }),
    ...(ttftMs === undefined ? {} : { ttftMs }),
    ...(totalMs === undefined ? {} : { totalMs }),
    ...(maxSilenceMs === undefined ? {} : { maxSilenceMs }),
    ...(retryCount === undefined ? {} : { retryCount }),
    hadSlowResponse: (ttftMs ?? 0) >= 60_000 || (maxSilenceMs ?? 0) >= 60_000 || Boolean(retryCount),
  };
}

export interface SkippedFallbackModel {
  readonly model: string;
  readonly reason: string;
  readonly contextWindow?: number;
}

export interface RefusalDumpSummary {
  readonly eventSequence: readonly string[];
  readonly durationMs: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly dumpPath?: string;
}

/** A public, display-only tail of an argument still being generated. */
export interface StreamingToolArgsPreview {
  readonly key: string;
  readonly text: string;
  readonly targetPath?: string;
  readonly truncated?: boolean;
}

export interface StreamingAskPreview {
  readonly title?: string;
  readonly partial: boolean;
  readonly questions: ReadonlyArray<{
    readonly id: string;
    readonly prompt: string;
    readonly options?: readonly string[];
    readonly svgFigures?: readonly string[];
  }>;
}

/** A provider's duration report for one Live media leg. Equivalents are estimates, not charges. */
export interface LiveCallUsage {
  seconds: number;
  final: boolean;
  usdBudgetEquivalent?: number;
  paidCreditsEquivalent?: number;
}
export type LiveNotice =
  | { kind: "speech"; speaker: "user" | "assistant" }
  | { kind: "usage"; usage: LiveCallUsage };

export type ConversationMessageItem = {
  /** Durable, source-session scoped identity of the submitted user row (turn.submit v3). */
  clientSubmissionId?: string;
  kind: "message";
  itemId: string;
  parentId: string | null;
  createdAt: string;
  role: ConversationRole;
  content: readonly ConversationContentBlock[];
  contentCursor?: TranscriptContentCursor;
  richText?: readonly RichTextPart[];
  atomReferences?: ConversationAtomReferences;
  excludeFromContext?: boolean;
  asyncNotify?: boolean;
  /** Native prompt time in ms. Null excludes agent-attributed prompts. Missing on older projections. */
  turnStartedAt?: number | null;
  /** A request routed into this session by a side conversation. */
  forwardedBy?: "btw" | "live";
  liveNotice?: LiveNotice;
  stepSummary?: string;
  requestUsage?: RequestUsage;
  turnLatency?: TurnLatencyMeta;
  /** Present only when this content node has two or more sibling branches. */
  branchNav?: ConversationBranchNav;
};

export type ConversationCompactionItem = {
  kind: "compaction";
  itemId: string;
  parentId: string | null;
  createdAt: string;
  summary: string;
  method?: "spotlight" | "shake" | "normal" | "handoff" | "idle";
  cold?: boolean;
  /** Exact upstream method when the grouped method is normal. */
  nativeMethod?: string;
  shortSummary?: string;
  warning?: string;
};

export type ConversationResetBoundaryItem = {
  kind: "resetBoundary";
  itemId: string;
  parentId: string | null;
  createdAt: string;
};

/**
 * Why an assistant turn produced nothing, carried on the live completion event
 * only. `provider`/`model` matter as much as the text: a gateway that advertises
 * a model through discovery but refuses to serve it is only diagnosable from the
 * pair that was actually requested.
 */
export type ConversationMessageError = {
  message: string;
  source?: "provider" | "agentLoop";
  skippedFallbackModels?: readonly SkippedFallbackModel[];
  refusalDump?: RefusalDumpSummary;
  /** Provider HTTP status when the failure came from a request. */
  status?: number;
  provider?: string;
  model?: string;
};

/**
 * Persistent public transcript items. These are the only kinds Host/Renderer
 * may render from `session.transcript.read`.
 *
 * First-version mapping of OMP session entries (Commit B reader):
 * - `message` → `message`
 * - `compaction` → `compaction` (summary/shortSummary/warning only; never
 *   `preserveData`, `details`, or provider payloads)
 * - `reset_boundary` → `resetBoundary`
 * - `branch_summary` → **ignored** (`CONVERSATION_BRANCH_SUMMARY_MAPPING`)
 * - displayed advisor `custom_message` → `advisor` message, with one text block per note
 * - other displayed extension messages → `extension` message
 * - native harness traffic and dedicated job records → ignored
 * - `custom` and other entry types → ignored
 *
 * Absolute session file paths, `providerPayload`, secrets, and unfiltered
 * custom data must never appear on this type.
 */
export type ConversationItem =
  | ConversationMessageItem
  | ConversationCompactionItem
  | ConversationResetBoundaryItem;

/**
 * Page of the current active branch, oldest-to-newest.
 *
 * - Omit `cursor` on the operation to read the latest page.
 * - `olderCursor` is the only cursor used to read an older page.
 * - `headCursor` is always present, including on an empty branch, so gap
 *   detection and reload share one cursor namespace.
 * - Sibling entries from other branches must not appear in `items`.
 */
export interface ConversationTranscriptPage {
  runtimeEpoch: RuntimeEpoch;
  sessionId: SessionId;
  branchLeafId: string | null;
  /** Active branch is empty, but historic content branches remain reachable. */
  rootBranchNav?: ConversationRootBranchNav;
  items: readonly ConversationItem[];
  olderCursor?: OpaqueCursor;
  headCursor: OpaqueCursor;
  hasMoreBefore: boolean;
}

/** A live conversation surface selected by the product client. */
export type ConversationTarget =
  | { readonly kind: "session"; readonly sessionId: SessionId }
  | { readonly kind: "agent"; readonly parentSessionId: SessionId; readonly agentId: AgentId };

/**
 * Resolved target identity returned by `conversation.open`.
 *
 * Child Runtime events carry their own session id but the legacy Runtime
 * projector does not carry the Agent Hub id. Returning both identities makes
 * the association explicit and lets a subscribe-before-open client reconcile
 * already-buffered child events without guessing from text or ordering.
 */
export type ConversationResolvedTarget =
  | { readonly kind: "session"; readonly sessionId: SessionId; readonly conversationSessionId: SessionId }
  | {
      readonly kind: "agent";
      readonly parentSessionId: SessionId;
      readonly agentId: AgentId;
      readonly conversationSessionId: SessionId;
    };

export interface ConversationStreamEvent {
  /** Monotonic only within `target.conversationSessionId` and this Runtime epoch. */
  readonly streamSeq: number;
  /** Original Runtime Bridge sequence; it is global and may be sparse per target. */
  readonly eventSeq: number;
  readonly stateVersion: number;
  readonly occurredAt: string;
  readonly update: ConversationRuntimeEvent;
}

export type ConversationLiveReplay =
  | {
      readonly status: "complete";
      /** All buffered live events at or below this target-level sequence are represented. */
      readonly watermark: number;
      readonly events: readonly ConversationStreamEvent[];
    }
  | {
      readonly status: "resyncRequired";
      readonly watermark: number;
      readonly events: readonly [];
      readonly reason: string;
    };

export interface ConversationOpenResult {
  readonly target: ConversationResolvedTarget;
  readonly page: ConversationTranscriptPage;
  /** Bounded recovery state captured atomically after `page` was read. */
  readonly live: ConversationLiveReplay;
}

/**
 * `session.transcript.read` is gated by the existing capability `session.history`.
 * The operation exists in the contract now; Runtime hello must not advertise
 * `session.history` as implemented until the transcript reader is wired
 * (plan 02 Commit B).
 */
export const SESSION_TRANSCRIPT_READ_KIND = "session.transcript.read" as const;
export const SESSION_TRANSCRIPT_READ_CAPABILITY = "session.history" as const;
export const SESSION_TRANSCRIPT_READ_CONCURRENCY = "read-concurrent" as const;

export type SessionTranscriptRead = {
  kind: typeof SESSION_TRANSCRIPT_READ_KIND;
  contentCursor?: TranscriptContentCursor;
  cursor?: OpaqueCursor;
  limit?: number;
};

/**
 * Opaque conversation cursor (wire type: `OpaqueCursor` string).
 *
 * Runtime encodes a signed payload in a **separate namespace** from
 * `agent.transcript.read` cursors. The payload binds:
 * - schema version (`CONVERSATION_CURSOR_SCHEMA_VERSION`)
 * - session identity
 * - runtime epoch (generation equivalent)
 * - active branch leaf id
 * - page boundary entry id
 * - direction (`older` only in v1)
 *
 * Must not encode file paths, tokens, or raw branch bytes. Host and Renderer
 * treat the string as opaque and must not parse it.
 *
 * Tampered / malformed / wrong-namespace cursor → `INVALID_ARGUMENT`.
 * Well-formed cursor for a different session, branch leaf, or epoch → `CURSOR_STALE`.
 */
export const CONVERSATION_CURSOR_SCHEMA_VERSION = 1 as const;
export const CONVERSATION_CURSOR_DIRECTION = "older" as const;
export const CONVERSATION_CURSOR_NAMESPACE = "session.transcript.v1" as const;

/**
 * Frozen size and safety limits. Projectors and tests must import these
 * rather than scattering magic numbers. The live text window and JSON caps
 * bound partial updates. Completed messages and pages use transcript-budget.
 */
export const CONVERSATION_LIMITS = {
  TRANSCRIPT_LIMIT_MIN: 1,
  TRANSCRIPT_LIMIT_MAX: 100,
  TRANSCRIPT_LIMIT_DEFAULT: 50,
  TEXT_BLOCK_MAX_BYTES: 256 * 1024,
  JSON_VALUE_MAX_BYTES: 256 * 1024,
  JSON_VALUE_MAX_DEPTH: 12,
  /** Must remain below `DEFAULT_MAX_CONTROL_FRAME_BYTES` (1 MiB). */
  PAGE_MAX_BYTES: 768 * 1024,
  CURSOR_MAX_CHARS: 1024,
  ITEM_ID_MAX_CHARS: 256,
  TOOL_NAME_MAX_CHARS: 256,
  NOTICE_MESSAGE_MAX_CHARS: 16 * 1024,
  DELTA_MAX_BYTES: 32 * 1024,
  COMPACTION_SUMMARY_MAX_BYTES: 256 * 1024,
  LIVE_REPLAY_MAX_EVENTS: 512,
  LIVE_REPLAY_MAX_BYTES: 2 * 1024 * 1024,
} as const;

/**
 * First-version `branch_summary` handling: skip the entry. Do not map it to
 * `compaction`. A later contract revision may introduce a dedicated public
 * kind; until then Host/Renderer must not invent one.
 */
export const CONVERSATION_BRANCH_SUMMARY_MAPPING = "ignore" as const;

export const CONVERSATION_PUBLIC_ITEM_KINDS = ["message", "compaction", "resetBoundary"] as const;
export const CONVERSATION_IGNORED_SESSION_ENTRY_TYPES = [
  "branch_summary",
  "custom",
  "label",
  "model_change",
  "service_tier_change",
] as const;

/**
 * Frozen: a pure `conversation.message.delta` must increment `eventSeq` but
 * must **not** increment envelope `stateVersion`. `stateVersion` advances when
 * persisted conversation authority changes (message/tool/turn/compaction
 * completed or aborted) or operator snapshot fields change.
 */
export const CONVERSATION_MESSAGE_DELTA_INCREMENTS_STATE_VERSION = false as const;

export {
  CONVERSATION_REDACT_KEY_PATTERN, CONVERSATION_USAGE_TOKEN_KEYS, isNumericUsageValue, conversationRedactKey,
} from "./transcript-projection.js";

/**
 * Live conversation events. Time source freeze:
 *
 * - `StudioEventEnvelope.occurredAt` is the **only** event-emission timestamp.
 *   Inner payloads must not include `occurredAt`.
 * - `createdAt` / `startedAt` / `completedAt` on inner payloads are domain
 *   timestamps of the message or tool call, not emission time.
 * - Envelope also carries `runtimeEpoch`, `eventSeq`, and `stateVersion`.
 *   Inner payloads must not repeat those fields.
 *
 * Identity freeze:
 *
 * - `messageId` is the persistent SessionEntry id. Runtime must know this id
 *   before emitting `conversation.message.started`.
 * - `conversation.message.completed.item.itemId` **must equal** `messageId`.
 * - There is no `replacesLiveId`. Downstream must not correlate by text.
 */
/** MCP `notifications/progress`: `progress` of an optional `total`, with an optional phase message. */
export interface ConversationToolImage {
	readonly type: "image";
	readonly mimeType: string;
	readonly data: string;
	readonly width?: number;
	readonly height?: number;
}

export interface ConversationToolProgress {
  progress: number;
  total?: number;
  message?: string;
}

export type ConversationRuntimeEvent =
  | {
      kind: "conversation.message.started";
      sessionId: SessionId;
      turnId: string;
      messageId: string;
      role: ConversationRole;
      createdAt: string;
    }
  | {
      kind: "conversation.message.delta";
      sessionId: SessionId;
      turnId: string;
      messageId: string;
      blockId: string;
      blockType: "text" | "thinking";
      /** Native thinking block contains one provider-written status title per line. */
      titles?: true;
      /** Omitted means append; terminal obfuscation may correct earlier text. */
      updateMode?: "append" | "replace";
      delta: string;
    }
  | {
      kind: "conversation.message.completed";
      sessionId: SessionId;
      turnId: string;
      messageId: string;
      item: ConversationMessageItem;
      /**
       * Present when the assistant message ended with a provider error. The
       * persisted item has no error field; the client latches the last live
       * payload until that session's next assistant message starts streaming,
       * or a later one completes without an error.
       */
      error?: ConversationMessageError;
    }
  | {
      kind: "conversation.tool.started";
      argumentsVerbatim?: true;
      toolProjection?: ToolProjection;
      truncated?: boolean;
      parentToolCallId?: string;
      presentation?: "reply";
      sessionId: SessionId;
      turnId: string;
      messageId: string;
      toolCallId: string;
      toolName: string;
      arguments?: JsonValue;
      startedAt: string;
    }
  | (WorkTapeDetails & {
      kind: "conversation.tool.updated";
      messageId?: string;
      jobId?: string;
      outputGap?: ToolOutputGap;
      metadataTruncated?: true;
      toolProjection?: ToolProjection;
      workTapeCleared?: readonly ("eval" | "program" | "changes")[];
      askPreview?: StreamingAskPreview;
      /** A missing field preserves the preview. null ends it explicitly. */
      argsPreview?: StreamingToolArgsPreview | null;
      images?: readonly ConversationToolImage[];
      presentation?: "reply";
      replies?: readonly string[];
      sessionId: SessionId;
      turnId: string;
      toolCallId: string;
      updateMode: "append" | "replace";
      output?: string;
      truncated?: boolean;
      /** Latest MCP progress notification of the call. */
      progress?: ConversationToolProgress;
    })
  | {
      kind: "conversation.tool.completed";
      messageId?: string;
      jobId?: string;
      sessionId: SessionId;
      turnId: string;
      toolCallId: string;
      result: Extract<ConversationContentBlock, { type: "toolResult" }>;
      completedAt: string;
    }
  | {
      kind: "conversation.turn.completed";
      sessionId: SessionId;
      turnId: string;
    }
  | {
      kind: "conversation.turn.aborted";
      sessionId: SessionId;
      turnId: string;
    }
  | {
      kind: "conversation.compaction.started";
      sessionId: SessionId;
      /** Requested or resolved method for display; not a lifecycle discriminator. */
      action: string;
      /** Absent on older bridges, where only `compact` unambiguously meant manual. */
      source?: "manual" | "auto";
      /** A background manual mode does not interrupt the foreground turn. */
      background?: true;
    }
  | {
      kind: "conversation.compaction.completed";
      sessionId: SessionId;
      item?: ConversationCompactionItem;
      aborted: boolean;
    }
  | {
      kind: "conversation.notice";
      sessionId: SessionId;
      level: "info" | "warning" | "error";
      message: string;
      source?: string;
    };

/** Project user-run cells as literal code and output in both live and archived transcripts. */
export function sessionExecutionText(message: Record<string, unknown>): string {
  const bash = message.role === "bashExecution";
  const source = String((bash ? message.command : message.code) ?? "");
  const output = String(message.output ?? "");
  const marker = (bash ? "!" : "$").repeat(message.excludeFromContext === true ? 2 : 1);
  const code = typeof message.exitCode === "number" ? ` [${message.exitCode}]` : "";
  // Output may contain Markdown fences. Never interpret its contents as links or markup.
  let width = 3;
  for (const match of (source + output).matchAll(/`{3,}/gu)) width = Math.max(width, match[0].length + 1);
  const fence = "`".repeat(width);
  return `${bash ? "Bash" : "Python"}${code}\n\n${fence}text\n${marker} ${source}\n${output}\n${fence}`;
}
