import type { WorkTapeDetails } from "./generated/contracts/work-tape";
import type {
	StreamingAskPreview,
	TurnLatencyMeta,
	SkippedFallbackModel,
	RefusalDumpSummary,
} from "./generated/contracts/conversation";
export class StudioConversationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "StudioConversationError";
	}
}

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | readonly JsonValue[] | { readonly [key: string]: JsonValue };
export type ConversationRole = "user" | "assistant" | "system" | "extension" | "advisor";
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

export type ConversationContentBlock =
	| { type: "text"; text: string; truncated?: boolean; advisor?: string; severity?: "nit" | "concern" | "blocker" }
	| { type: "thinking"; text: string; truncated?: boolean }
	| {
			type: "toolCall";
			presentation?: "reply";
			toolCallId: string;
			toolName: string;
			arguments?: JsonValue;
			truncated?: boolean;
	  }
	| {
			type: "toolResult";
			toolCallId: string;
			toolName?: string;
			output?: string;
			data?: JsonValue;
			isError: boolean;
			truncated?: boolean;
	  };

export type ConversationMessageItem = {
	kind: "message";
	itemId: string;
	parentId: string | null;
	createdAt: string;
	role: ConversationRole;
	content: readonly ConversationContentBlock[];
	excludeFromContext?: boolean;
	asyncNotify?: boolean;
	stepSummary?: string;
	turnLatency?: TurnLatencyMeta;
	branchNav?: { readonly index: number; readonly total: number; readonly siblingLeaves: readonly string[] };
};

export type ConversationCompactionItem = {
	kind: "compaction";
	itemId: string;
	parentId: string | null;
	createdAt: string;
	summary: string;
	method?: "spotlight" | "shake" | "normal" | "handoff" | "idle";
	nativeMethod?: string;
	cold?: boolean;
	shortSummary?: string;
	warning?: string;
};

export type ConversationResetBoundaryItem = {
	kind: "resetBoundary";
	itemId: string;
	parentId: string | null;
	createdAt: string;
};

export type ConversationItem = ConversationMessageItem | ConversationCompactionItem | ConversationResetBoundaryItem;

/**
 * Why an assistant turn produced nothing. `provider`/`model` matter as much as
 * the text: a gateway that advertises a model through discovery but refuses to
 * serve it is only diagnosable from the pair that was actually requested.
 */
export type ConversationMessageError = {
	message: string;
	skippedFallbackModels?: readonly SkippedFallbackModel[];
	refusalDump?: RefusalDumpSummary;
	source?: "provider" | "agentLoop";
	/** Provider HTTP status when the failure came from a request. */
	status?: number;
	provider?: string;
	model?: string;
};

export interface ConversationTranscriptPage {
	runtimeEpoch: number;
	sessionId: string;
	branchLeafId: string | null;
	items: readonly ConversationItem[];
	olderCursor?: string;
	headCursor: string;
	hasMoreBefore: boolean;
	rootBranchNav?: { readonly total: number; readonly latestLeafId: string };
}

export const SESSION_TRANSCRIPT_READ_KIND = "session.transcript.read" as const;
export const SESSION_TRANSCRIPT_READ_CAPABILITY = "session.history" as const;
export const SESSION_TRANSCRIPT_READ_CONCURRENCY = "read-concurrent" as const;
export const CONVERSATION_CURSOR_SCHEMA_VERSION = 1 as const;
export const CONVERSATION_CURSOR_DIRECTION = "older" as const;
export const CONVERSATION_CURSOR_NAMESPACE = "session.transcript.v1" as const;
export const CONVERSATION_BRANCH_SUMMARY_MAPPING = "ignore" as const;
export const CONVERSATION_PUBLIC_ITEM_KINDS = ["message", "compaction", "resetBoundary"] as const;
export const CONVERSATION_IGNORED_SESSION_ENTRY_TYPES = [
	"branch_summary",
	"custom",
	"label",
	"model_change",
	"service_tier_change",
] as const;
export const CONVERSATION_MESSAGE_DELTA_INCREMENTS_STATE_VERSION = false as const;
export const CONVERSATION_REDACT_KEY_PATTERN =
	/token|secret|password|api[_-]?key|authorization|cookie|providerpayload/iu;

/** Usage totals that contain `token` but are not credentials. */
const CONVERSATION_USAGE_TOKEN_KEYS =
	/^(tokens|tokensBefore|contextTokens|inputTokens|outputTokens|totalTokens|tokenUsage|tokensPerSecond)$/iu;

/** Whether a JSON key must be replaced with `[redacted]` on the public conversation surface. */
export function conversationRedactKey(key: string): boolean {
	if (CONVERSATION_USAGE_TOKEN_KEYS.test(key)) return false;
	return CONVERSATION_REDACT_KEY_PATTERN.test(key);
}

/** Runtime dispatcher allow-list. session.history is advertised only after the reader exists. */
export const STUDIO_CONVERSATION_DISPATCH_ALLOW_LIST = [SESSION_TRANSCRIPT_READ_KIND] as const;

export const CONVERSATION_LIMITS = {
	TRANSCRIPT_LIMIT_MIN: 1,
	TRANSCRIPT_LIMIT_MAX: 100,
	TRANSCRIPT_LIMIT_DEFAULT: 50,
	TEXT_BLOCK_MAX_BYTES: 256 * 1024,
	JSON_VALUE_MAX_BYTES: 256 * 1024,
	JSON_VALUE_MAX_DEPTH: 12,
	PAGE_MAX_BYTES: 768 * 1024,
	CURSOR_MAX_CHARS: 1024,
	ITEM_ID_MAX_CHARS: 256,
	TOOL_NAME_MAX_CHARS: 256,
	NOTICE_MESSAGE_MAX_CHARS: 16 * 1024,
	DELTA_MAX_BYTES: 32 * 1024,
	COMPACTION_SUMMARY_MAX_BYTES: 256 * 1024,
} as const;

export type ConversationRuntimeEvent =
	| {
			kind: "conversation.message.started";
			sessionId: string;
			turnId: string;
			messageId: string;
			role: ConversationRole;
			createdAt: string;
	  }
	| {
			kind: "conversation.message.delta";
			sessionId: string;
			turnId: string;
			messageId: string;
			blockId: string;
			blockType: "text" | "thinking";
			delta: string;
	  }
	| {
			kind: "conversation.message.completed";
			sessionId: string;
			turnId: string;
			messageId: string;
			item: ConversationMessageItem;
			/**
			 * Present when the assistant message ended with `stopReason: "error"`.
			 * The persisted item carries no error field. Studio latches the last
			 * live payload until that session's next assistant return succeeds.
			 */
			error?: ConversationMessageError;
	  }
	| {
			kind: "conversation.tool.started";
			parentToolCallId?: string;
			presentation?: "reply";
			sessionId: string;
			turnId: string;
			messageId: string;
			toolCallId: string;
			toolName: string;
			arguments?: JsonValue;
			startedAt: string;
	  }
	| (WorkTapeDetails & {
			kind: "conversation.tool.updated";
			askPreview?: StreamingAskPreview;
			images?: readonly ConversationToolImage[];
			presentation?: "reply";
			replies?: readonly string[];
			sessionId: string;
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
			sessionId: string;
			turnId: string;
			toolCallId: string;
			result: Extract<ConversationContentBlock, { type: "toolResult" }>;
			completedAt: string;
	  }
	| { kind: "conversation.turn.completed"; sessionId: string; turnId: string }
	| { kind: "conversation.turn.aborted"; sessionId: string; turnId: string }
	| { kind: "conversation.compaction.started"; sessionId: string; action: string }
	| {
			kind: "conversation.compaction.completed";
			sessionId: string;
			item?: ConversationCompactionItem;
			aborted: boolean;
	  }
	| {
			kind: "conversation.notice";
			sessionId: string;
			level: "info" | "warning" | "error";
			message: string;
			source?: string;
	  };

const utf8Bytes = (text: string): number => new TextEncoder().encode(text).byteLength;

function record(value: unknown): Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		throw new StudioConversationError("Invalid conversation object");
	}
	return value as Record<string, unknown>;
}

function nonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value.length > 0;
}

export function parseOpaqueConversationCursor(value: unknown): string {
	if (!nonEmptyString(value) || value.length > CONVERSATION_LIMITS.CURSOR_MAX_CHARS) {
		throw new StudioConversationError("Invalid conversation cursor");
	}
	return value;
}

export function parseSessionTranscriptReadLimit(value: unknown): number {
	if (
		!Number.isSafeInteger(value) ||
		(value as number) < CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_MIN ||
		(value as number) > CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_MAX
	) {
		throw new StudioConversationError("Invalid transcript limit");
	}
	return value as number;
}

/** Check only page routing/cursors and wire budgets, not the Runtime's projected items. */
export function parseConversationTranscriptPage(value: unknown): ConversationTranscriptPage {
	const input = record(value);
	if (!Number.isSafeInteger(input.runtimeEpoch) || (input.runtimeEpoch as number) <= 0) {
		throw new StudioConversationError("Invalid runtime epoch");
	}
	if (!nonEmptyString(input.sessionId)) throw new StudioConversationError("Invalid session id");
	if (!Array.isArray(input.items) || input.items.length > CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_MAX) {
		throw new StudioConversationError("Invalid transcript items");
	}
	parseOpaqueConversationCursor(input.headCursor);
	if (input.olderCursor !== undefined) parseOpaqueConversationCursor(input.olderCursor);
	if (utf8Bytes(JSON.stringify(input)) > CONVERSATION_LIMITS.PAGE_MAX_BYTES) {
		throw new StudioConversationError("Transcript page too large");
	}
	return input as unknown as ConversationTranscriptPage;
}
