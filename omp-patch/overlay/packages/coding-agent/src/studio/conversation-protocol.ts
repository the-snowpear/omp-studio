import type { WorkTapeDetails } from "./generated/contracts/work-tape";
import { StudioDomainError } from "./domain-error";
import {
	CONVERSATION_LIMITS,
	CONTENT_PARTS,
	READ_BLOCK_MAX_ENCODED_BYTES,
	READ_BLOCK_MIN_ENCODED_BYTES,
	type ConversationContentBlock,
	type ConversationMessageItem,
	type ConversationItem,
	type ConversationCompactionItem,
	type ConversationRole,
	type ConversationMessageError,
	type ConversationToolProgress,
	type ToolProjection,
	type ToolOutputGap,
	type ConversationToolImage,
	type JsonValue,
	type StreamingAskPreview,
	type StreamingToolArgsPreview,
	type SessionTranscriptReadBlockInput,
	type TranscriptContentCursor,
} from "./generated/contracts/conversation";
export { CONVERSATION_LIMITS };
export type {
	ConversationContentBlock,
	ConversationMessageItem,
	ConversationItem,
	ConversationCompactionItem,
	ConversationRole,
	ConversationMessageError,
	ConversationToolProgress,
	ToolProjection,
	ToolOutputGap,
	ConversationToolImage,
	StreamingToolArgsPreview,
	JsonValue,
	SessionTranscriptReadBlockInput,
	TranscriptContentCursor,
};
export type {
	JsonPrimitive,
	ConversationResetBoundaryItem,
	ContentOmissions,
	FieldSanitizationNote,
	ContentOmission,
	ContentLocation,
	DeferredContentRef,
	SessionTranscriptReadBlockResult,
} from "./generated/contracts/conversation";
export class StudioConversationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "StudioConversationError";
	}
}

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
export {
	CONVERSATION_REDACT_KEY_PATTERN,
	CONVERSATION_USAGE_TOKEN_KEYS,
	isNumericUsageValue,
	conversationRedactKey,
} from "./generated/contracts/transcript-projection";

/** Runtime dispatcher allow-list. session.history is advertised only after the reader exists. */
export const STUDIO_CONVERSATION_DISPATCH_ALLOW_LIST = [
	SESSION_TRANSCRIPT_READ_KIND,
	"session.transcript.readBlock",
] as const;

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
			updateMode?: "append" | "replace";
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
			argumentsVerbatim?: true;
			toolProjection?: ToolProjection;
			truncated?: boolean;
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
			messageId?: string;
			jobId?: string;
			outputGap?: ToolOutputGap;
			metadataTruncated?: true;
			toolProjection?: ToolProjection;
			workTapeCleared?: readonly ("eval" | "program" | "changes")[];
			askPreview?: StreamingAskPreview;
			argsPreview?: StreamingToolArgsPreview | null;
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
			messageId?: string;
			jobId?: string;
			sessionId: string;
			turnId: string;
			toolCallId: string;
			result: Extract<ConversationContentBlock, { type: "toolResult" }>;
			completedAt: string;
	  }
	| { kind: "conversation.turn.completed"; sessionId: string; turnId: string }
	| { kind: "conversation.turn.aborted"; sessionId: string; turnId: string }
	| {
			kind: "conversation.compaction.started";
			sessionId: string;
			/** Method for display, independent of the lifecycle source. */
			action: string;
			source?: "manual" | "auto";
			background?: true;
	  }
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

/** Called by the read dispatcher so bad requests get an INVALID_ARGUMENT receipt
 * without tearing down an otherwise healthy authenticated connection. */
export function parseSessionTranscriptReadBlockInput(value: unknown): SessionTranscriptReadBlockInput {
	const input = value as SessionTranscriptReadBlockInput;
	const id = (text: unknown) => nonEmptyString(text) && text.length <= 512 && !text.includes("\0");
	const invalid = () => new StudioDomainError("INVALID_ARGUMENT", "Invalid transcript block request");
	if (
		!input ||
		!id(input.sessionId) ||
		(input.agentId !== undefined && !id(input.agentId)) ||
		(input.childSessionId !== undefined && (!input.agentId || !id(input.childSessionId))) ||
		(input.offset !== undefined && (!Number.isSafeInteger(input.offset) || input.offset < 0)) ||
		(input.maxEncodedBytes !== undefined &&
			(!Number.isSafeInteger(input.maxEncodedBytes) ||
				input.maxEncodedBytes < READ_BLOCK_MIN_ENCODED_BYTES ||
				input.maxEncodedBytes > READ_BLOCK_MAX_ENCODED_BYTES))
	)
		throw invalid();
	const at = input.relocate;
	if (at !== undefined) {
		if (
			!at ||
			input.ref !== undefined ||
			input.version !== undefined ||
			!id(at.itemId) ||
			!CONTENT_PARTS.includes(at.part) ||
			(at.previousVersion !== undefined && !id(at.previousVersion)) ||
			(at.toolCallId !== undefined && !id(at.toolCallId)) ||
			(at.blockIndex !== undefined && (!Number.isSafeInteger(at.blockIndex) || at.blockIndex < 0)) ||
			(at.blockIndex === undefined && at.toolCallId === undefined)
		)
			throw invalid();
	} else if (!nonEmptyString(input.ref) || input.ref.length > 8192 || !id(input.version)) throw invalid();
	return input;
}

export function parseContentCursor(cursor: TranscriptContentCursor | undefined, older: unknown) {
	if (
		cursor !== undefined &&
		(older !== undefined ||
			!cursor ||
			!nonEmptyString(cursor.itemId) ||
			!nonEmptyString(cursor.version) ||
			!Number.isSafeInteger(cursor.blockIndex) ||
			cursor.blockIndex <= 0)
	) {
		throw new StudioDomainError("INVALID_ARGUMENT", "Invalid transcript content cursor");
	}
	return cursor;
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
