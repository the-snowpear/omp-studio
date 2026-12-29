import { homedir } from "node:os";
import {
	isExecutionMessageRole,
	isReplyWriteCall,
	replyWriteState,
	projectUserMessageBlocks,
} from "../generated/contracts/transcript-projection";
import { sessionExecutionText } from "../generated/contracts/conversation";
import { ConversationToolStream, type ToolSnapshot } from "./conversation-tool-stream";
import { ConversationArgsPreview, pendingWriteArgs } from "./conversation-args-preview";
import {
	toolOwnerKey,
	projectToolResultCore,
	isMcpSource,
	projectedOutputGap,
} from "../generated/contracts/transcript-projection";
import { DeferredProjectionStore, type ProjectionScope, type DurableProjection } from "./deferred-projection-store";
import { fitTranscriptFrame, transcriptEncodedBytes, toolUpdateFrames } from "../generated/contracts/transcript-budget";
import { turnLatencyFromMessage, type ToolProjection } from "../generated/contracts/conversation";
import { compactionMetadata } from "./conversation-metadata";
import { completedCompactionMethod, getCompactionPresentation } from "../../session/compaction/presentation";
import { findCompactMode } from "../../session/compaction/registry";
import {
	IDLE_COMPACTION_MARKER_MESSAGE_TYPE,
	isIdleCompactionMarkerInfo,
	type IdleCompactionMarkerInfo,
} from "../../session/compaction/labels";
import { streamingAskPreview } from "./form-presentation";
import { buildWireReferenceResolver } from "../../atoms/session-refs";
import type { ModelMention } from "../../session/model-mention-syntax";
import { projectBodyAtoms } from "./session-transcript-service";
import { asyncJobId, asyncJobState, isSettledJobFrame } from "../../session/transcript/tool-execution";
import { runtimeMediaOptions, projectToolMedia } from "./conversation-media";
import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import type { AssistantMessage, AssistantMessageEvent, ToolCall } from "@oh-my-pi/pi-ai";
import { logger } from "@oh-my-pi/pi-utils";
import { errorMessage } from "@oh-my-pi/pi-utils/type-guards";
import { getStreamingPartialJson } from "@oh-my-pi/pi-ai/utils/block-symbols";
import { decodeStreamedToolArgs, streamingStringKeysForTool } from "../../modes/controllers/tool-args-reveal";
import type { StudioAgentSessionEvent as AgentSessionEvent } from "./conversation-entry-identity";
import {
	CONVERSATION_LIMITS,
	type ConversationContentBlock,
	type ConversationMessageError,
	type ConversationMessageItem,
	type ConversationRole,
	type ConversationRuntimeEvent,
	type ConversationToolProgress,
	type JsonValue,
	type StreamingToolArgsPreview,
} from "../conversation-protocol";
import {
	projectAdvisorContent,
	publicToolCallId,
	sanitizePublicText,
	sanitizeToolArguments,
	shortenHomePath,
	truncateUtf8,
	utf8ByteLength,
} from "./conversation-sanitizer";
import {
	isHarnessInjectedUserMessage,
	messageOrigin,
	projectRequestUsage,
	publicConversationRole,
} from "../generated/contracts/transcript-projection";
import { observeNestedToolCalls } from "../../extensibility/extensions/wrapper";

export const CONVERSATION_LIVE_COALESCE_INTERVAL_MS = 16;
export const CONVERSATION_LIVE_COALESCE_CHAR_THRESHOLD = 64;
/**
 * Unsent tool-output characters that force a flush ahead of the coalesce timer.
 * Larger than the text-delta threshold on purpose: tool output is the bulk
 * producer (build logs, test runs), so the buffer earns its keep by batching,
 * while this bound still keeps one event well under `TEXT_BLOCK_MAX_BYTES`.
 */
export const CONVERSATION_LIVE_TOOL_FLUSH_CHARS = 4 * 1024;
export const CONVERSATION_LIVE_STATE_LIMIT = 256;
const ARGS_PREVIEW_INTERVAL_MS = 150;

export interface ConversationLiveClock {
	nowMs(): number;
	nowIso(): string;
	setTimer(callback: () => void, delayMs: number): unknown;
	clearTimer(timer: unknown): void;
}

export interface ConversationLiveBindTarget {
	readonly messages?: readonly AgentMessage[];
	readonly modelMentions?: readonly ModelMention[];
	subscribe(listener: (event: AgentSessionEvent) => void): () => void;
}

export interface ConversationLiveProjectorOptions {
	projections?: DeferredProjectionStore;
	agentId?: string;
	parentSessionId?: string;
	persistedLeaf?: () => string | null;
	settleProjection?: (scope: ProjectionScope) => Promise<DurableProjection>;
	/** Completed-message boundary only; never invoked for token deltas. */
	branchNav?: (itemId: string, message: AgentMessage) => ConversationMessageItem["branchNav"];
	restoreModelMentions?: (text: string) => string;
	sessionId: string;
	runtimeEpoch: number;
	reserveMessageId: (input: { role: "user" | "assistant" | "system"; createdAt: string }) => string;
	reserveCustomMessageId?: (input: { customType: string; timestamp: number | undefined }) => string;
	/** Non-message entries (compaction). Must not consume the message-id FIFO. */
	allocateEntryId?: () => string;
	reserveCompactionId?: () => string;
	releaseCompactionId?: (id: string) => void;
	captionStep?: (
		event: Extract<AgentSessionEvent, { type: "turn_end" }>,
		messageId: string,
	) => Promise<string | undefined>;
	persistedCompactionMethod?: (entryId: string) => string | undefined;
	lookupPersistedCompactionId?: (input: { summary: string }) => string | undefined;
	clock?: ConversationLiveClock;
	coalesceIntervalMs?: number;
	coalesceCharThreshold?: number;
	toolFlushCharThreshold?: number;
	onDiagnostic?: (message: string) => void;
}

type LiveListener = (event: ConversationRuntimeEvent) => void;

type PendingDelta = {
	sessionId: string;
	turnId: string;
	messageId: string;
	blockId: string;
	blockType: "text" | "thinking";
	titles?: true;
	delta: string;
};

type ToolFlow = {
	key: string;
	messageId: string;
	turnId: string;
	toolCallId: string;
	toolName: string;
	executionId?: string;
	jobId?: string;
	publicArgs?: JsonValue;
	argumentsVerbatim?: true;
	projection: ToolProjection;
	presentation?: "reply";
	background: boolean;
	stream: ConversationToolStream;
};

const PROGRESS_MESSAGE_MAX_CHARS = 1024;

/** MCP `notifications/progress` carried on a tool update (`MCPToolDetails.progress`). */
function mcpProgressOf(details: unknown): ConversationToolProgress | undefined {
	if (!details || typeof details !== "object") return undefined;
	const raw = (details as { progress?: unknown }).progress;
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const { progress, total, message } = raw as { progress?: unknown; total?: unknown; message?: unknown };
	if (typeof progress !== "number" || !Number.isFinite(progress)) return undefined;
	const result: ConversationToolProgress = { progress };
	if (typeof total === "number" && Number.isFinite(total) && total > 0) result.total = total;
	if (typeof message === "string" && message.trim().length > 0) {
		result.message = sanitizePublicText(message.trim(), PROGRESS_MESSAGE_MAX_CHARS * 4).text.slice(
			0,
			PROGRESS_MESSAGE_MAX_CHARS,
		);
	}
	return result;
}

type OpenMessage = {
	messageId: string;
	turnId: string;
	role: ConversationRole;
	createdAt: string;
	parentId: string | null;
	blocks: Map<
		string,
		{ blockType: "text" | "thinking"; titles?: true; text: string; bytes: number; truncated: boolean }
	>;
	toolCalls: Map<string, Extract<ConversationContentBlock, { type: "toolCall" }>>;
	rawReplyArgs: Map<string, string>;
	completed: boolean;
};

function defaultClock(): ConversationLiveClock {
	return {
		nowMs: () => Date.now(),
		nowIso: () => new Date().toISOString(),
		setTimer: (callback, delayMs) => setTimeout(callback, delayMs),
		clearTimer: timer => {
			clearTimeout(timer as never);
		},
	};
}

function isAssistant(message: AgentMessage): message is AssistantMessage {
	return message.role === "assistant";
}

/**
 * `http-inspector` appends `raw-http-request=<absolute path>` to provider errors
 * so the raw body can be inspected on the Runtime host. That line is a local
 * debugging pointer and `shortenHomePath` only rewrites a *leading* home prefix,
 * so drop it rather than ship an absolute path to the operator surface.
 */
function withoutRawHttpPointer(message: string): string {
	return message
		.split("\n")
		.filter(line => !line.startsWith("raw-http-request"))
		.join("\n")
		.trim();
}

function boundedLabel(value: unknown): string | undefined {
	if (typeof value !== "string" || value.length === 0) return undefined;
	return value.length > CONVERSATION_LIMITS.ITEM_ID_MAX_CHARS ? undefined : value;
}

/**
 * A provider-error turn carries no content, so without this the operator sees a
 * turn that simply produced nothing. Mirrors what the TUI shows for the same
 * `stopReason`.
 */
function messageErrorOf(message: AgentMessage): ConversationMessageError | undefined {
	if (!isAssistant(message) || message.stopReason !== "error") return undefined;
	const text = withoutRawHttpPointer(message.errorMessage ?? "");
	const sanitized = sanitizePublicText(
		text.length > 0 ? text : "Provider request failed",
		CONVERSATION_LIMITS.NOTICE_MESSAGE_MAX_CHARS,
	);
	const error: ConversationMessageError = {
		message: sanitized.text,
		...(message.errorFromAgentLoop ? { source: "agentLoop" as const } : {}),
	};
	if (typeof message.errorStatus === "number" && Number.isSafeInteger(message.errorStatus)) {
		error.status = message.errorStatus;
	}
	const timeline = message.refusalTimeline;
	if (timeline) {
		const known = /^(?:message_(?:start|delta|stop)|content_block_(?:start|delta|stop)|ping|comment|unnamed|error)$/u;
		const events = timeline.events;
		const names = events.slice(0, 64).map(row => (known.test(row.event) ? row.event : "unknown"));
		if (events.length > names.length) names.push("…");
		error.refusalDump = {
			eventSequence: names,
			durationMs: message.duration ?? events.at(-1)?.elapsedMs ?? 0,
			inputTokens: message.usage.input,
			outputTokens: message.usage.output,
			...(message.refusalDumpPath ? { dumpPath: message.refusalDumpPath } : {}),
		};
	}
	const provider = boundedLabel(message.provider);
	if (provider !== undefined) error.provider = provider;
	const model = boundedLabel(message.model);
	if (model !== undefined) error.model = model;
	return error;
}

function createdAtOf(message: AgentMessage, fallbackIso: string): string {
	if ("timestamp" in message && typeof message.timestamp === "number" && Number.isFinite(message.timestamp)) {
		return new Date(message.timestamp).toISOString();
	}
	return fallbackIso;
}

function nativeToolPayload(value: unknown): Record<string, unknown> {
	if (value instanceof Error) return { content: value.message, isError: true };
	if (value && typeof value === "object") return value as Record<string, unknown>;
	return value == null ? {} : { content: String(value) };
}

/** Live dispatch, ordered by the owning assistant message, independent of the
 * currently open foreground turn. */
export class ConversationLiveProjector {
	readonly #options: ConversationLiveProjectorOptions;
	readonly projections: DeferredProjectionStore;
	readonly #clock: ConversationLiveClock;
	readonly #listeners = new Set<LiveListener>();
	readonly #pending = new Map<string, PendingDelta>();
	#captionTarget?: {
		timestamp: number;
		event: Extract<ConversationRuntimeEvent, { kind: "conversation.message.completed" }>;
	};
	#lastFailure?: Extract<ConversationRuntimeEvent, { kind: "conversation.message.completed" }>;
	readonly #toolPending = new Set<string>();
	readonly #argsPreviews = new Map<string, ConversationArgsPreview>();
	readonly #flows = new Map<string, ToolFlow>();
	readonly #executionOwners = new Map<string, string>();
	readonly #openMessages = new Map<string, OpenMessage>();
	readonly #completedMessageIds = new Set<string>();
	readonly #completedToolIds = new Set<string>();
	readonly #retainedToolResults = new Map<
		string,
		{ readonly result: Extract<ConversationContentBlock, { type: "toolResult" }>; readonly bytes: number }
	>();
	#retainedToolResultBytes = 0;
	readonly #toolOwners = new Map<string, string>();
	#sessionId: string;
	#runtimeEpoch: number;
	#generation = 0;
	#turnSeq = 0;
	#turnId: string | undefined;
	#continuationPending = false;
	#turnAborted = false;
	#turnCompleted = false;
	#lastItemId: string | null = null;
	#lastAssistantId: string | undefined;
	#openAssistantId: string | undefined;
	#compactionMarker?: IdleCompactionMarkerInfo;
	#openCompactionId: string | undefined;
	#unsubscribe: (() => void) | undefined;
	#unsubscribeNested: (() => void) | undefined;
	#coalesceTimer: unknown;
	#coalesceDue = Infinity;
	#disposed = false;

	constructor(options: ConversationLiveProjectorOptions) {
		this.#options = options;
		this.projections = options.projections ?? new DeferredProjectionStore();
		this.#clock = options.clock ?? defaultClock();
		this.#sessionId = options.sessionId;
		this.#runtimeEpoch = options.runtimeEpoch;
		this.#unsubscribeNested = observeNestedToolCalls(event => {
			if (
				this.#disposed ||
				event.sessionId !== this.#sessionId ||
				!this.#toolOwners.has(publicToolCallId(event.parentToolCallId, "").id)
			)
				return;
			if (event.phase === "start")
				this.#onToolStart({
					type: "tool_execution_start",
					toolCallId: event.toolCallId,
					parentToolCallId: event.parentToolCallId,
					toolName: event.toolName,
					args: event.args,
					argumentsVerbatim: event.argumentsVerbatim,
				});
			else
				this.#onToolEnd({
					type: "tool_execution_end",
					toolCallId: event.toolCallId,
					toolName: event.toolName,
					result: event.result,
					isError: event.isError,
				});
		});
	}

	get sessionId(): string {
		return this.#sessionId;
	}

	getDiagnostics(): Readonly<Record<string, number>> {
		let blockBytes = 0;
		for (const message of this.#openMessages.values())
			for (const block of message.blocks.values()) blockBytes += block.bytes;
		return {
			messages: this.#openMessages.size,
			tools: this.#flows.size,
			pending: this.#pending.size + this.#toolPending.size,
			blockBytes,
			listeners: this.#listeners.size,
		};
	}

	get runtimeEpoch(): number {
		return this.#runtimeEpoch;
	}

	onEvent(listener: LiveListener): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	#target: ConversationLiveBindTarget | undefined;
	bind(target: ConversationLiveBindTarget): void {
		this.#target = target;
		this.#unsubscribe?.();
		this.#unsubscribe = target.subscribe(event => this.project(event));
	}

	rebind(target: ConversationLiveBindTarget | undefined, identity: { sessionId: string; runtimeEpoch: number }): void {
		this.#unsubscribe?.();
		this.#unsubscribe = undefined;
		this.#clearLiveState();
		this.#sessionId = identity.sessionId;
		this.#runtimeEpoch = identity.runtimeEpoch;
		this.#generation += 1;
		this.#target = undefined;
		if (target !== undefined) this.bind(target);
	}

	resetBranch(leafId: string | null): void {
		this.#clearLiveState();
		this.#generation++;
		this.#lastItemId = leafId;
	}

	flush(): void {
		this.#flushPending(true);
	}

	toolResult(sessionId: string, toolCallId: string, itemId?: string, jobId?: string) {
		if (this.#disposed || sessionId !== this.#sessionId) return;
		let match: Extract<ConversationContentBlock, { type: "toolResult" }> | undefined;
		for (const [key, { result }] of this.#retainedToolResults) {
			if (
				result.toolCallId !== toolCallId ||
				(itemId && result.messageId !== itemId) ||
				(jobId && asyncJobId(result.data) !== jobId)
			)
				continue;
			if (match) return;
			match = { ...result, ...this.#flows.get(key)?.stream.preview() };
		}
		return match;
	}
	dispose(): void {
		this.#unsubscribeNested?.();
		this.#unsubscribeNested = undefined;
		this.#unsubscribe?.();
		this.#unsubscribe = undefined;
		this.#clearCoalesceTimer();
		this.#pending.clear();
		this.#toolPending.clear();
		this.#clearLiveState();
		this.#listeners.clear();
		this.#disposed = true;
	}

	project(event: AgentSessionEvent): void {
		if (this.#disposed) return;
		try {
			this.#project(event);
		} catch (error) {
			this.#diagnostic(error instanceof Error ? error.message : "conversation live projector failed");
		}
	}

	#project(event: AgentSessionEvent): void {
		switch (event.type) {
			case "agent_start":
				this.#onAgentStart();
				return;
			case "agent_pause":
				this.#clearArgsPreviews();
				this.#flushPending();
				this.#continuationPending = true;
				this.#openAssistantId = undefined;
				break;
			case "agent_end":
				this.#onAgentEnd();
				return;
			case "message_start":
				if (event.message.role === "user" || event.message.role === "assistant") this.#lastFailure = undefined;
				this.#onMessageStart(event.message, event.studioEntryId);
				return;
			case "message_update":
				this.#onMessageUpdate(event.message, event.assistantMessageEvent);
				return;
			case "message_end":
				if (event.message.role === "toolResult") this.#confirmPending();
				else this.#onMessageEnd(event.message, event.studioEntryId);
				return;
			case "turn_end": {
				this.#clearArgsPreviews();
				const target = this.#captionTarget;
				this.#captionTarget = undefined;
				if (
					!target ||
					event.message.role !== "assistant" ||
					target.timestamp !== event.message.timestamp ||
					!event.toolResults.length ||
					!this.#options.captionStep
				)
					return;
				const generation = this.#generation;
				void this.#options
					.captionStep(event, target.event.messageId)
					.then(summary => {
						if (summary && !this.#disposed && this.#generation === generation)
							this.#emit({
								...target.event,
								item: { ...target.event.item, stepSummary: sanitizePublicText(summary, 1024).text },
							});
					})
					.catch(() => {});
				return;
			}
			case "tool_execution_start":
				this.#onToolStart(event);
				return;
			case "tool_execution_update":
				this.#onToolUpdate(event);
				return;
			case "tool_execution_end":
				this.#onToolEnd(event);
				return;
			case "manual_compaction_start":
			case "auto_compaction_start":
				this.#onCompactionStart(event);
				return;
			case "manual_compaction_end":
			case "auto_compaction_end":
				this.#onCompactionEnd(event);
				return;
			case "auto_retry_start":
				this.#clearArgsPreviews();
				this.#emitNotice("warning", `Retry ${event.attempt}/${event.maxAttempts}`, "retry");
				return;
			case "auto_retry_end":
				this.#emitNotice(
					event.success ? "info" : "warning",
					event.success ? "Retry recovered" : "Retry cancelled",
					"retry-end",
				);
				// retry-end is an activity-control notice, hidden by the Renderer.
				// Keep terminal provider failures separate so their cause stays visible.
				if (!event.success && event.finalError && event.finalError !== "Retry cancelled") {
					const message = sanitizePublicText(
						withoutRawHttpPointer(event.finalError),
						CONVERSATION_LIMITS.NOTICE_MESSAGE_MAX_CHARS,
					).text;
					const failure = this.#lastFailure;
					if (failure?.error) {
						if (failure.error.message !== message || event.skippedFallbackModels?.length) {
							this.#emit({
								...failure,
								error: {
									...failure.error,
									message,
									...(event.skippedFallbackModels?.length
										? { skippedFallbackModels: event.skippedFallbackModels.slice(0, 64) }
										: {}),
								},
							});
						}
					} else this.#emitNotice("error", message, "retry-error");
				}
				return;
			case "notice":
				this.#emitNotice(event.level, event.message, event.source);
				return;
			default:
				return;
		}
	}

	#onAgentStart(): void {
		if (this.#continuationPending && this.#turnId !== undefined) {
			// Unexpected-stop recovery starts another AgentSession run, but it is
			// still the same logical Studio turn. Keep its identity and only allow
			// the next assistant message to open under that existing turn.
			this.#continuationPending = false;
			this.#openAssistantId = undefined;
			return;
		}
		this.#clearTerminalTurnState();
		this.#turnSeq += 1;
		this.#turnId = `turn-${this.#turnSeq}`;
		this.#turnAborted = false;
		this.#turnCompleted = false;
		this.#lastAssistantId = undefined;
		this.#openAssistantId = undefined;
	}

	#onAgentEnd(aborted = this.#turnAborted): void {
		if (this.#turnCompleted) return;
		this.#clearArgsPreviews();
		this.#confirmPending();
		this.#flushPending(true);
		const turnId = this.#ensureTurnId();
		this.#continuationPending = false;
		this.#turnAborted = aborted;
		if (aborted) {
			this.#emit({ kind: "conversation.turn.aborted", sessionId: this.#sessionId, turnId });
		} else {
			this.#emit({ kind: "conversation.turn.completed", sessionId: this.#sessionId, turnId });
		}
		this.#turnCompleted = true;
		this.#openAssistantId = undefined;
		this.#clearTerminalTurnState();
	}

	#onMessageStart(message: AgentMessage, entryId?: string): void {
		if (
			message.role === "custom" &&
			message.customType === IDLE_COMPACTION_MARKER_MESSAGE_TYPE &&
			isIdleCompactionMarkerInfo(message.details)
		) {
			if (this.#openCompactionId !== undefined) this.#compactionMarker = message.details;
			else {
				const id =
					entryId ??
					this.#options.reserveCustomMessageId?.({
						customType: message.customType,
						timestamp: message.timestamp,
					}) ??
					crypto.randomUUID();
				this.#emit({
					kind: "conversation.compaction.completed",
					sessionId: this.#sessionId,
					aborted: false,
					item: {
						kind: "compaction",
						itemId: id,
						parentId: this.#lastItemId,
						createdAt: createdAtOf(message, this.#clock.nowIso()),
						summary: sanitizePublicText(typeof message.content === "string" ? message.content : "", 2048).text,
						...compactionMetadata(message.details.method, message.details.trigger === "cold-resume"),
					},
				});
				this.#lastItemId = id;
			}
			return;
		}
		if (isHarnessInjectedUserMessage(message)) return;
		const role = publicConversationRole(message.role, message);
		if (role === undefined) {
			this.#diagnostic(`ignored session message role ${message.role}`);
			return;
		}
		// The native session can preserve a visible advisor card after a user interrupt.
		if (this.#turnAborted && role !== "advisor") return;
		const turnId = this.#ensureTurnId();
		const createdAt = createdAtOf(message, this.#clock.nowIso());
		let messageId = entryId;
		if (messageId === undefined) {
			if (message.role === "custom" || message.role === "hookMessage") {
				const rawTimestamp =
					"timestamp" in message && typeof message.timestamp === "number" && Number.isFinite(message.timestamp)
						? message.timestamp
						: undefined;
				messageId =
					this.#options.reserveCustomMessageId?.({
						customType: message.customType,
						timestamp: rawTimestamp,
					}) ??
					this.#options.allocateEntryId?.() ??
					crypto.randomUUID();
			} else if (role === "user" || role === "assistant" || role === "system") {
				messageId = this.#options.reserveMessageId({ role, createdAt });
			} else return;
		}
		const open: OpenMessage = {
			messageId,
			turnId,
			role,
			createdAt,
			parentId: this.#lastItemId,
			blocks: new Map(),
			toolCalls: new Map(),
			rawReplyArgs: new Map(),
			completed: false,
		};
		this.#rememberBoundedMap(this.#openMessages, messageId, open);
		if (role === "assistant") this.#openAssistantId = messageId;
		this.#emit({
			kind: "conversation.message.started",
			sessionId: this.#sessionId,
			turnId,
			messageId,
			role,
			createdAt,
		});
	}

	#onMessageUpdate(message: AgentMessage, stream: AssistantMessageEvent): void {
		if (!isAssistant(message)) return;
		if (this.#turnAborted) return;
		const open = this.#openAssistant();
		if (open === undefined || open.completed || this.#completedMessageIds.has(open.messageId)) return;
		if (stream.type === "error") {
			this.#clearArgsPreviews(open);
			return;
		}
		if (
			stream.type === "text_delta" ||
			stream.type === "thinking_delta" ||
			stream.type === "text_end" ||
			stream.type === "thinking_end"
		) {
			const blockType = stream.type === "text_delta" || stream.type === "text_end" ? "text" : "thinking";
			const block = stream.partial.content[stream.contentIndex];
			if (blockType === "thinking" && block?.type !== "thinking") return;
			const titles = blockType === "thinking" && block?.type === "thinking" && block.titles === true;
			if (stream.type === "text_delta" || stream.type === "thinking_delta") {
				this.#appendDelta(open, stream.contentIndex, blockType, stream.delta, titles);
				return;
			}
			const final = stream.content;
			const text =
				typeof final === "string"
					? final
					: block?.type === "text"
						? block.text
						: block?.type === "thinking"
							? block.thinking
							: "";
			const blockId = this.#blockId(open.messageId, stream.contentIndex, blockType);
			const sanitized = sanitizePublicText(text, CONVERSATION_LIMITS.TEXT_BLOCK_MAX_BYTES);
			const buffered = open.blocks.get(blockId);
			if ((buffered?.text ?? "") !== sanitized.text || !!buffered?.titles !== titles) {
				this.#pending.delete(`${open.messageId}:${blockId}`);
				open.blocks.set(blockId, {
					blockType,
					...(titles && { titles: true }),
					text: sanitized.text,
					bytes: utf8ByteLength(sanitized.text),
					truncated: sanitized.truncated,
				});
				this.#emit({
					kind: "conversation.message.delta",
					sessionId: this.#sessionId,
					turnId: open.turnId,
					messageId: open.messageId,
					blockId,
					blockType,
					...(titles && { titles: true }),
					delta: sanitized.text,
					updateMode: "replace",
				} as ConversationRuntimeEvent);
			} else this.#flushPendingKey(`${open.messageId}:${blockId}`);
			return;
		}
		if (stream.type === "text_start" || stream.type === "thinking_start") {
			const blockType = stream.type === "text_start" ? "text" : "thinking";
			this.#blockId(open.messageId, stream.contentIndex, blockType);
			return;
		}
		if (stream.type === "toolcall_start" || stream.type === "toolcall_delta") {
			const call = message.content[stream.contentIndex];
			if (call?.type !== "toolCall") return;
			const id = publicToolCallId(call.id, "").id;
			if (!id) return;
			const key = toolOwnerKey(open.messageId, id);
			const delta = stream.type === "toolcall_delta" ? stream.delta : "";
			const active = this.#argsPreviews.get(key);
			if (active && (active.name !== call.name || call.namespace)) this.#finishArgsPreview(key);
			if (call.name === "ask") {
				const raw = getStreamingPartialJson(call) ?? (open.rawReplyArgs.get(key) ?? "") + delta;
				if (raw.length <= 128 * 1024) {
					this.#rememberBoundedMap(open.rawReplyArgs, key, raw);
					const args = decodeStreamedToolArgs(raw, {
						rawInput: false,
						fullArgs: call.arguments,
						streamingStringKeys: ["html"],
					});
					this.#queueAsk(open, call, args.html, true);
				}
				return;
			}
			if (call.namespace || !["write", "edit", "eval", "bash"].includes(call.name)) return;
			this.#streamArgs(open, call, id, key, delta);
			return;
		}
		if (stream.type === "toolcall_end") {
			const key = toolOwnerKey(open.messageId, publicToolCallId(stream.toolCall.id, "").id);
			this.#finishArgsPreview(key);
			open.rawReplyArgs.delete(key);
			if (stream.toolCall.name === "ask")
				this.#queueAsk(open, stream.toolCall, stream.toolCall.arguments.html, false);
			this.#publishReplyWrite(open, stream.toolCall);
			this.#recordToolCall(open, stream.toolCall);
			this.#emitToolStarted({
				messageId: open.messageId,
				turnId: open.turnId,
				toolCallId: stream.toolCall.id,
				toolName: stream.toolCall.name,
				args: stream.toolCall.arguments,
			});
		}
	}

	#streamArgs(open: OpenMessage, call: ToolCall, id: string, key: string, delta: string): void {
		let preview = this.#argsPreviews.get(key);
		if (call.name === "write") {
			// Worker messages omit provider-local symbols. Retain the undecided
			// prefix until the decoded path can exclude a formal reply.
			const prior = open.rawReplyArgs.get(key) ?? "";
			const reply = replyWriteState(call.name, call.arguments);
			const confirmedReply = reply === true;
			if (confirmedReply || (!preview && reply === undefined)) {
				const raw = getStreamingPartialJson(call) ?? prior + delta;
				const { __partialJson: _partial, ...args } = decodeStreamedToolArgs(raw, {
					rawInput: false,
					fullArgs: call.arguments,
					streamingStringKeys: streamingStringKeysForTool(call.name, false),
				});
				if (confirmedReply || replyWriteState(call.name, args) !== false) {
					this.#finishArgsPreview(key);
					this.#rememberBoundedMap(open.rawReplyArgs, key, pendingWriteArgs(raw));
					this.#publishReplyWrite(open, { ...call, arguments: args });
					return;
				}
			}
			delta = prior + delta;
			open.rawReplyArgs.delete(key);
		}
		if (!preview) {
			if (this.#flows.has(key) || this.#completedToolIds.has(key)) return;
			if (this.#argsPreviews.size >= CONVERSATION_LIVE_STATE_LIMIT) return;
			preview = new ConversationArgsPreview(open.messageId, open.turnId, id, call.name);
			this.#argsPreviews.set(key, preview);
		}
		preview.append(call, delta);
		if (preview.timer === undefined) this.#publishArgsPreview(key, preview);
	}

	#publishArgsPreview(key: string, preview: ConversationArgsPreview): void {
		if (this.#argsPreviews.get(key) !== preview) return;
		preview.timer = undefined;
		const delay = preview.lastSent + ARGS_PREVIEW_INTERVAL_MS - this.#clock.nowMs();
		if (delay > 0) {
			preview.timer = this.#clock.setTimer(() => this.#publishArgsPreview(key, preview), delay);
			return;
		}
		const argsPreview = preview.read();
		if (!argsPreview) return;
		const { messageId, turnId, toolCallId, name } = preview;
		if (!this.#previewFlow(key, messageId, turnId, toolCallId, name)) return;
		preview.lastSent = this.#clock.nowMs();
		this.#emitArgsPreview(preview, argsPreview);
	}

	#finishArgsPreview(key: string, notify = true): void {
		const preview = this.#argsPreviews.get(key);
		if (!preview) return;
		this.#argsPreviews.delete(key);
		if (preview.timer !== undefined) this.#clock.clearTimer(preview.timer);
		if (notify && preview.lastSent !== -Infinity) this.#emitArgsPreview(preview, null);
	}

	// This independent metadata stream never enters the execution output cursor.
	#emitArgsPreview(preview: ConversationArgsPreview, argsPreview: StreamingToolArgsPreview | null): void {
		const { messageId, turnId, toolCallId } = preview;
		this.#emit({
			kind: "conversation.tool.updated",
			sessionId: this.#sessionId,
			messageId,
			turnId,
			toolCallId,
			updateMode: "append",
			argsPreview,
		});
	}

	#clearArgsPreviews(open?: OpenMessage, notify = true): void {
		for (const [key, preview] of this.#argsPreviews) {
			if (!open || preview.messageId === open.messageId) this.#finishArgsPreview(key, notify);
		}
		if (open) open.rawReplyArgs.clear();
		else for (const message of this.#openMessages.values()) message.rawReplyArgs.clear();
	}

	#previewFlow(key: string, messageId: string, turnId: string, toolCallId: string, toolName: string) {
		if (!this.#flows.has(key)) this.#emitToolStarted({ messageId, turnId, toolCallId, toolName, args: {} });
		return this.#flows.get(key);
	}

	#queueAsk(open: OpenMessage, call: ToolCall, html: unknown, partial: boolean): void {
		if (typeof html !== "string" || !html) return;
		const id = publicToolCallId(call.id, "").id;
		if (!id) return;
		const flow = this.#previewFlow(toolOwnerKey(open.messageId, id), open.messageId, open.turnId, id, call.name);
		if (!flow) return;
		this.#queueTool(flow, { askPreview: streamingAskPreview(html.slice(0, 64 * 1024), partial) });
	}

	#publishReplyWrite(open: OpenMessage, call: ToolCall): void {
		if (!isReplyWriteCall(call.name, call.arguments)) return;
		const id = publicToolCallId(call.id, "").id;
		if (!id) return;
		const content = typeof call.arguments.content === "string" ? call.arguments.content : "";
		const key = toolOwnerKey(open.messageId, id);
		if (this.#flows.get(key)?.stream.text === content) return;
		this.#recordToolCall(open, call);
		if (!this.#flows.has(key))
			this.#emitToolStarted({
				messageId: open.messageId,
				turnId: open.turnId,
				toolCallId: id,
				toolName: call.name,
				args: call.arguments,
			});
		const flow = this.#flows.get(key);
		if (!flow) return;
		const output = sanitizePublicText(content, CONVERSATION_LIMITS.TEXT_BLOCK_MAX_BYTES);
		this.#queueTool(flow, { presentation: "reply", output: output.text, truncated: output.truncated });
	}

	#onMessageEnd(message: AgentMessage, entryId?: string): void {
		if (message.role === "custom" && message.customType === IDLE_COMPACTION_MARKER_MESSAGE_TYPE) return;
		if (isHarnessInjectedUserMessage(message)) return;
		const role = publicConversationRole(message.role, message);
		if (role === undefined) {
			this.#diagnostic(`ignored session message role ${message.role}`);
			return;
		}
		let open =
			(entryId ? this.#openMessages.get(entryId) : undefined) ??
			(role === "assistant"
				? this.#openAssistant()
				: [...this.#openMessages.values()].find(item => item.role === role && !item.completed));
		if (open === undefined) {
			const alreadyCompleted = [...this.#openMessages.values()].some(
				item => item.role === role && item.completed && item.turnId === this.#turnId,
			);
			if (alreadyCompleted || (this.#turnAborted && role !== "advisor")) return;
			this.#onMessageStart(message, entryId);
			open =
				role === "assistant"
					? this.#openAssistant()
					: [...this.#openMessages.values()].find(item => item.role === role && !item.completed);
		}
		if (open === undefined) return;
		this.#clearArgsPreviews(open);
		this.#completeMessage(open, message, messageErrorOf(message));
		if (isAssistant(message) && message.stopReason === "aborted") this.#turnAborted = true;
		if (this.#openAssistantId === open.messageId) this.#openAssistantId = undefined;
	}

	#onToolStart(event: Extract<AgentSessionEvent, { type: "tool_execution_start" }>): void {
		if (this.#turnAborted) return;
		const turnId = this.#ensureTurnId();
		const publicId = publicToolCallId(event.toolCallId, "").id;
		const messageId =
			event.messageId ??
			(event.executionId && this.#executionOwners.get(event.executionId)) ??
			(event.parentToolCallId && this.#toolOwners.get(publicToolCallId(event.parentToolCallId, "").id)) ??
			this.#openAssistantId ??
			this.#toolOwners.get(publicId) ??
			this.#lastAssistantId;
		if (!messageId) {
			this.#diagnostic("dropped tool start with no owning assistant message");
			return;
		}
		const key = toolOwnerKey(messageId, publicId);
		this.#finishArgsPreview(key);
		this.#openMessages.get(messageId)?.rawReplyArgs.delete(key);
		if (!this.#emitToolStarted({ ...event, messageId, turnId })) return;
		if (event.argumentsVerbatim) {
			const full = sanitizeToolArguments(event.args, { complete: true, argumentsVerbatim: true });
			if (full.argumentsVerbatim) {
				this.projections.proveArguments(this.#scope(), messageId, publicId, JSON.stringify(full.arguments));
				this.#confirmPending();
			}
		}
		const open = this.#openMessages.get(messageId);
		if (open && !open.completed)
			this.#recordToolCall(open, {
				type: "toolCall",
				id: event.toolCallId,
				name: event.toolName,
				executionId: event.executionId,
				arguments: event.args ?? {},
			});
	}

	#toolFor(event: { toolCallId: string; executionId?: string; messageId?: string }, jobId?: string) {
		const id = publicToolCallId(event.toolCallId, "").id;
		const owner = event.messageId ?? (event.executionId && this.#executionOwners.get(event.executionId));
		if (owner) {
			const flow = this.#flows.get(toolOwnerKey(owner, id));
			if (
				flow &&
				(!event.executionId || !flow.executionId || event.executionId === flow.executionId) &&
				(!jobId || !flow.jobId || flow.jobId === jobId)
			)
				return flow;
			return;
		}
		if (event.executionId) return;
		// Without an execution identity a unique native job can disambiguate
		// a delayed update. A reused call id alone cannot.
		let active: ToolFlow | undefined;
		let matched: ToolFlow | undefined;
		let candidates = 0;
		for (const flow of this.#flows.values()) {
			if (flow.toolCallId !== id) continue;
			if (jobId && flow.jobId === jobId) {
				if (matched) return;
				matched = flow;
			} else if (!jobId || !flow.jobId) {
				active = flow;
				candidates++;
			}
		}
		return matched ?? (candidates === 1 ? active : undefined);
	}

	#queueTool(flow: ToolFlow, snapshot: ToolSnapshot) {
		const unsent = flow.stream.queue(snapshot);
		this.#toolPending.add(flow.key);
		if (unsent >= (this.#options.toolFlushCharThreshold ?? CONVERSATION_LIVE_TOOL_FLUSH_CHARS) || snapshot.progress) {
			this.#flushPendingTool(flow.key);
		} else this.#scheduleCoalesce();
	}

	#onToolUpdate(event: Extract<AgentSessionEvent, { type: "tool_execution_update" }>): void {
		const partial = nativeToolPayload(event.partialResult);
		const jobId = asyncJobId(partial.details);
		const flow = this.#toolFor(event, jobId);
		if (!flow || (this.#turnAborted && !flow.background)) return;
		this.#finishArgsPreview(flow.key);
		if (jobId) flow.jobId = jobId;
		if (isSettledJobFrame(partial.details)) {
			// A job may finish before execute() has returned its running receipt.
			this.#onToolEnd({
				type: "tool_execution_end",
				toolCallId: event.toolCallId,
				toolName: event.toolName,
				messageId: flow.messageId,
				result: event.partialResult,
				isError: asyncJobState(partial.details) === "failed" || partial.isError === true,
			});
			return;
		}
		const content = partial.content ?? partial.output ?? partial.message;
		const projection = projectToolMedia(content, partial.details, true, event.toolName);
		if (projection.toolProjection !== "native-v1") flow.projection = projection.toolProjection;
		const progress = mcpProgressOf(projection.data);
		const legacy = nativeToolPayload(projection.data).replies;
		const replies = Array.isArray(legacy) ? legacy.filter((value): value is string => typeof value === "string") : [];
		const { output, images, workTape } = projection;
		if (output === undefined && !progress && !replies.length && !images && !workTape) return;
		const reply =
			flow.presentation === "reply" && output !== undefined
				? truncateUtf8(output, CONVERSATION_LIMITS.TEXT_BLOCK_MAX_BYTES)
				: undefined;
		this.#queueTool(flow, {
			...workTape,
			progress,
			images,
			presentation: flow.presentation,
			toolProjection: flow.projection,
			...(replies.length && { replies }),
			output: reply?.text ?? output,
			outputGap: flow.presentation === "reply" ? undefined : projectedOutputGap(projection.data),
			truncated: reply?.truncated || projection.truncated,
		});
	}

	#onToolEnd(event: Extract<AgentSessionEvent, { type: "tool_execution_end" }>): void {
		const raw = nativeToolPayload(event.result);
		const jobId = asyncJobId(raw.details);
		let flow = this.#toolFor(event, jobId);
		if (!flow && !jobId && !event.executionId && this.#openAssistantId) {
			// Legacy emitters sometimes only report the end inside the open message.
			const messageId = event.messageId ?? this.#openAssistantId;
			const toolCallId = publicToolCallId(event.toolCallId, "").id;
			const key = toolOwnerKey(messageId, toolCallId);
			if (!toolCallId || this.#completedToolIds.has(key) || this.#flows.has(key)) return;
			flow = {
				key,
				messageId,
				turnId: this.#ensureTurnId(),
				toolCallId,
				toolName: event.toolName,
				projection: "native-v1",
				background: false,
				stream: new ConversationToolStream(),
			};
		}
		if (!flow) return;
		if (jobId) flow.jobId = jobId;
		const { key, messageId, turnId, toolCallId, toolName } = flow;
		this.#finishArgsPreview(key);
		this.#flushPendingDeltas();
		this.#flushPendingTool(key, true);
		const background = asyncJobState(raw.details) === "running" && !event.isError;
		const result = projectToolResultCore(
			{
				...raw,
				toolName,
				toolCallId: event.toolCallId,
				isError: event.isError === true || raw.isError === true,
			},
			toolCallId,
			{ ...runtimeMediaOptions, args: flow.publicArgs },
		);
		result.messageId = messageId;
		if (flow.projection !== "native-v1" && result.toolProjection === "native-v1") {
			result.toolProjection = "mcp-summary";
			delete result.output;
			delete result.data;
		}
		if (background || flow.background || jobId) {
			const retained = this.#retainedToolResults.get(key);
			if (retained) {
				this.#retainedToolResultBytes -= retained.bytes;
				this.#retainedToolResults.delete(key);
			}
			const preview =
				!background && result.output === undefined && result.toolProjection !== "mcp-summary"
					? flow.stream.preview()
					: {};
			const snapshot = { ...result, ...preview };
			const entryBytes = transcriptEncodedBytes(snapshot);
			this.#retainedToolResults.set(key, { result: snapshot, bytes: entryBytes });
			this.#retainedToolResultBytes += entryBytes;
			while (this.#retainedToolResults.size > 32 || this.#retainedToolResultBytes > 4 * 1024 * 1024) {
				const oldest = this.#retainedToolResults.keys().next().value;
				if (!oldest) break;
				this.#retainedToolResultBytes -= this.#retainedToolResults.get(oldest)!.bytes;
				this.#retainedToolResults.delete(oldest);
			}
		}
		if (background) flow.background = true;
		else {
			this.#flows.delete(key);
			this.#rememberCompletedTool(key);
			if (this.#toolOwners.get(toolCallId) === messageId) this.#toolOwners.delete(toolCallId);
		}
		this.#emit({
			kind: "conversation.tool.completed",
			sessionId: this.#sessionId,
			messageId,
			turnId,
			toolCallId,
			...(jobId && { jobId }),
			result,
			completedAt: this.#clock.nowIso(),
		});
	}

	#onCompactionStart(
		event: Extract<AgentSessionEvent, { type: "auto_compaction_start" | "manual_compaction_start" }>,
	): void {
		const manual = event.type === "manual_compaction_start";
		const background = manual && event.mode && findCompactMode(event.mode)?.background;
		// Foreground manual compaction aborts with the agent listener detached. Record
		// that boundary even for replay, where completion replaces the start event.
		if (manual && !background && this.#turnId !== undefined) this.#onAgentEnd(true);
		this.#releaseOpenCompaction();
		this.#openCompactionId = event.studioEntryId ?? this.#reserveCompactionId();
		this.#emit({
			kind: "conversation.compaction.started",
			sessionId: this.#sessionId,
			source: manual ? "manual" : "auto",
			...(background && { background: true as const }),
			action: manual
				? (event.mode ?? "compact")
				: (event.studioCompaction?.method ?? getCompactionPresentation(event)?.method ?? event.action),
		});
	}

	#onCompactionEnd(
		event: Extract<AgentSessionEvent, { type: "auto_compaction_end" | "manual_compaction_end" }>,
	): void {
		this.#flushPending();
		const marker = this.#compactionMarker;
		this.#compactionMarker = undefined;
		const aborted = event.aborted === true;
		if (aborted || event.skipped || event.result === undefined || event.result.summary.length === 0) {
			this.#releaseOpenCompaction();
			this.#emit({
				kind: "conversation.compaction.completed",
				sessionId: this.#sessionId,
				aborted,
			});
			return;
		}
		const result = event.result;
		const summary = sanitizePublicText(result.summary, CONVERSATION_LIMITS.COMPACTION_SUMMARY_MAX_BYTES);
		const itemId =
			this.#openCompactionId ??
			event.studioEntryId ??
			this.#options.lookupPersistedCompactionId?.({ summary: result.summary }) ??
			this.#reserveCompactionId();
		this.#openCompactionId = undefined;
		const facts = event.studioCompaction ?? getCompactionPresentation(event);
		const method = facts
			? facts.method
			: completedCompactionMethod(
					result,
					this.#options.persistedCompactionMethod?.(itemId) ?? ("action" in event ? event.action : undefined),
				);
		const trigger = marker?.trigger ?? facts?.trigger;
		const completed: Extract<ConversationRuntimeEvent, { kind: "conversation.compaction.completed" }> = {
			kind: "conversation.compaction.completed",
			sessionId: this.#sessionId,
			aborted: false,
			item: {
				kind: "compaction",
				...compactionMetadata(
					marker?.method ?? method,
					trigger === undefined ? undefined : trigger === "cold-resume",
				),
				itemId,
				parentId: this.#lastItemId,
				createdAt: this.#clock.nowIso(),
				summary: summary.text.length > 0 ? summary.text : "compacted",
			},
		};
		if (result.shortSummary !== undefined && completed.item !== undefined) {
			completed.item.shortSummary = sanitizePublicText(
				result.shortSummary,
				CONVERSATION_LIMITS.COMPACTION_SUMMARY_MAX_BYTES,
			).text;
		}
		this.#lastItemId = itemId;
		this.#emit(completed);
	}

	#reserveCompactionId(): string {
		return (
			this.#options.reserveCompactionId?.() ??
			this.#options.allocateEntryId?.() ??
			this.#options.reserveMessageId({
				role: "system",
				createdAt: this.#clock.nowIso(),
			})
		);
	}

	#releaseOpenCompaction(): void {
		this.#compactionMarker = undefined;
		if (this.#openCompactionId === undefined) return;
		this.#options.releaseCompactionId?.(this.#openCompactionId);
		this.#openCompactionId = undefined;
	}

	#emitNotice(level: "info" | "warning" | "error", message: string, source?: string): void {
		const sanitized = sanitizePublicText(message, CONVERSATION_LIMITS.NOTICE_MESSAGE_MAX_CHARS);
		if (sanitized.text.length === 0) return;
		const notice: Extract<ConversationRuntimeEvent, { kind: "conversation.notice" }> = {
			kind: "conversation.notice",
			sessionId: this.#sessionId,
			level,
			message: sanitized.text,
		};
		if (source !== undefined && source.length > 0) {
			const cleanSource = sanitizePublicText(source, CONVERSATION_LIMITS.ITEM_ID_MAX_CHARS).text;
			if (cleanSource.length > 0) notice.source = cleanSource;
		}
		this.#emit(notice);
	}

	#appendDelta(
		open: OpenMessage,
		contentIndex: number,
		blockType: "text" | "thinking",
		delta: string,
		titles: boolean,
	): void {
		if (delta.length === 0) return;
		const blockId = this.#blockId(open.messageId, contentIndex, blockType);
		const existing = open.blocks.get(blockId) ?? { blockType, text: "", bytes: 0, truncated: false };
		if (titles) existing.titles = true;
		if (existing.truncated) return;
		const remaining = CONVERSATION_LIMITS.TEXT_BLOCK_MAX_BYTES - existing.bytes;
		const accepted = sanitizePublicText(delta, remaining, "");
		existing.text += accepted.text;
		existing.bytes += utf8ByteLength(accepted.text);
		existing.truncated = accepted.truncated;
		open.blocks.set(blockId, existing);
		if (accepted.text.length === 0) return;
		const pendingKey = `${open.messageId}:${blockId}`;
		const pending = this.#pending.get(pendingKey);
		if (pending !== undefined) pending.delta += accepted.text;
		else {
			this.#pending.set(pendingKey, {
				sessionId: this.#sessionId,
				turnId: open.turnId,
				messageId: open.messageId,
				blockId,
				blockType,
				...(existing.titles && { titles: true }),
				delta: accepted.text,
			});
		}
		const threshold = this.#options.coalesceCharThreshold ?? CONVERSATION_LIVE_COALESCE_CHAR_THRESHOLD;
		const buffered = this.#pending.get(pendingKey);
		if (buffered !== undefined && buffered.delta.length >= threshold) this.#flushPendingKey(pendingKey);
		else this.#scheduleCoalesce();
	}

	#contentFromLiveBuffers(open: OpenMessage): ConversationContentBlock[] {
		const content: ConversationContentBlock[] = [];
		for (const block of open.blocks.values()) {
			const sanitized = sanitizePublicText(block.text, CONVERSATION_LIMITS.TEXT_BLOCK_MAX_BYTES);
			if (sanitized.text.length === 0 && !sanitized.truncated) continue;
			const item: ConversationContentBlock = {
				type: block.blockType,
				text: sanitized.text,
				...(block.titles && { titles: true as const }),
			};
			if (block.truncated || sanitized.truncated) {
				item.truncated = true;
				item.omissions = { [block.blockType]: { state: "unavailable", reason: "source_missing" } };
			}
			content.push(item);
		}
		for (const toolCall of open.toolCalls.values()) content.push(toolCall);
		return content;
	}

	#contentFromMessage(open: OpenMessage, message: AgentMessage): ConversationContentBlock[] {
		if (open.role === "advisor" && (message.role === "custom" || message.role === "hookMessage")) {
			return projectAdvisorContent(message.details, message.content);
		}
		if (message.role === "user" || message.role === "custom" || message.role === "hookMessage") {
			return projectUserMessageBlocks(message.content, {
				homeDir: homedir(),
				restoreModelMentions: this.#options.restoreModelMentions,
			});
		}
		if (isExecutionMessageRole(message.role))
			return [
				{
					type: "text",
					text: shortenHomePath(sessionExecutionText(message as unknown as Record<string, unknown>)),
				},
			];
		if (!isAssistant(message) || !Array.isArray(message.content)) return this.#contentFromLiveBuffers(open);
		const content: ConversationContentBlock[] = [];
		for (const block of message.content) {
			if (block.type === "text" || block.type === "thinking") {
				const text = shortenHomePath(block.type === "text" ? block.text : block.thinking);
				if (text)
					content.push({
						type: block.type,
						text,
						...(block.type === "thinking" && block.titles === true && { titles: true as const }),
					});
				continue;
			}
			if (block.type === "toolCall") {
				this.#recordToolCall(open, block, true);
				const recorded = open.toolCalls.get(publicToolCallId(block.id, "").id);
				if (recorded !== undefined) content.push(recorded);
			}
		}
		return content;
	}

	#recordToolCall(open: OpenMessage, toolCall: ToolCall, complete = false): void {
		const publicId = publicToolCallId(toolCall.id, "");
		if (publicId.id.length === 0) return;
		const key = toolOwnerKey(open.messageId, publicId.id);
		if (toolCall.executionId) this.#rememberBoundedMap(this.#executionOwners, toolCall.executionId, open.messageId);
		const args = sanitizeToolArguments(toolCall.arguments, { complete });
		const toolName = sanitizePublicText(toolCall.name, CONVERSATION_LIMITS.TOOL_NAME_MAX_CHARS).text;
		if (toolName.length === 0) return;
		const block: Extract<ConversationContentBlock, { type: "toolCall" }> = {
			type: "toolCall",
			toolCallId: publicId.id,
			toolProjection: isMcpSource(toolName, undefined) ? "mcp-v1" : "native-v1",
			toolName,
		};
		if (args.arguments !== undefined) block.arguments = args.arguments;
		const flow = this.#flows.get(key);
		if (
			flow?.argumentsVerbatim &&
			!args.truncated &&
			!args.sanitization &&
			Bun.deepEquals(flow.publicArgs, args.arguments, true)
		)
			block.argumentsVerbatim = true;
		if (args.omission) block.omissions = { arguments: args.omission };
		if (args.sanitization) block.sanitizations = { arguments: args.sanitization };
		if (isReplyWriteCall(toolCall.name, toolCall.arguments)) block.presentation = "reply";
		if (args.truncated || publicId.truncated) block.truncated = true;
		open.toolCalls.set(publicId.id, block);
		this.#rememberBoundedMap(this.#toolOwners, publicId.id, open.messageId);
		if (open.role === "assistant") this.#lastAssistantId = open.messageId;
	}

	#emitToolStarted(input: {
		messageId: string;
		turnId: string;
		toolCallId: string;
		parentToolCallId?: string;
		executionId?: string;
		argumentsVerbatim?: true;
		toolName: string;
		args: unknown;
	}): boolean {
		this.#flushPending();
		const publicId = publicToolCallId(input.toolCallId, "");
		if (publicId.id.length === 0) {
			this.#diagnostic("dropped tool start with empty toolCallId");
			return false;
		}
		const key = toolOwnerKey(input.messageId, publicId.id);
		this.#completedToolIds.delete(key);
		if (input.executionId) this.#rememberBoundedMap(this.#executionOwners, input.executionId, input.messageId);
		const toolName = sanitizePublicText(input.toolName, CONVERSATION_LIMITS.TOOL_NAME_MAX_CHARS).text;
		if (toolName.length === 0) {
			this.#diagnostic("dropped tool start with empty tool name");
			return false;
		}
		const args = sanitizeToolArguments(input.args, { argumentsVerbatim: input.argumentsVerbatim });
		const projection = isMcpSource(toolName, undefined) ? "mcp-v1" : "native-v1";
		const started: Extract<ConversationRuntimeEvent, { kind: "conversation.tool.started" }> = {
			kind: "conversation.tool.started",
			sessionId: this.#sessionId,
			turnId: input.turnId,
			messageId: input.messageId,
			toolCallId: publicId.id,
			...(input.parentToolCallId ? { parentToolCallId: publicToolCallId(input.parentToolCallId, "").id } : {}),
			toolName,
			startedAt: this.#clock.nowIso(),
		};
		if (args.arguments !== undefined) started.arguments = args.arguments;
		if (args.truncated) started.truncated = true;
		if (args.argumentsVerbatim) started.argumentsVerbatim = true;
		started.toolProjection = projection;
		if (isReplyWriteCall(input.toolName, input.args)) started.presentation = "reply";
		const prior = this.#flows.get(key);
		this.#rememberBoundedMap(this.#flows, key, {
			key,
			messageId: input.messageId,
			turnId: input.turnId,
			toolCallId: publicId.id,
			toolName,
			executionId: input.executionId ?? prior?.executionId,
			jobId: prior?.jobId,
			background: prior?.background ?? false,
			projection,
			presentation: started.presentation,
			publicArgs: args.arguments,
			argumentsVerbatim: args.argumentsVerbatim,
			stream: prior?.stream ?? new ConversationToolStream(),
		});
		this.#rememberBoundedMap(this.#toolOwners, publicId.id, input.messageId);
		this.#lastAssistantId = input.messageId;
		this.#emit(started);
		return true;
	}

	#completeMessage(open: OpenMessage, message?: AgentMessage, error?: ConversationMessageError): void {
		this.#flushPending();
		if (open.completed || this.#completedMessageIds.has(open.messageId)) return;
		open.completed = true;
		const content =
			message !== undefined ? this.#contentFromMessage(open, message) : this.#contentFromLiveBuffers(open);
		const resolver = buildWireReferenceResolver(
			this.#target?.messages ?? (message ? [message] : []),
			this.#target?.modelMentions,
		);
		const authored = message?.role === "user" ? message.richText : undefined;
		const bodyAtoms = projectBodyAtoms(
			content.flatMap(block => (block.type === "text" ? [block.text] : [])).join("\n"),
			this.#sessionId,
			resolver,
			authored,
		);
		const item: ConversationMessageItem = {
			...bodyAtoms,
			...(message?.role === "user" &&
				message.submissionSessionId === this.#sessionId &&
				message.clientSubmissionId && { clientSubmissionId: message.clientSubmissionId }),
			kind: "message",
			itemId: open.messageId,
			parentId: open.parentId,
			createdAt: open.createdAt,
			role: open.role,
			content,
			...(message?.role === "assistant"
				? { turnLatency: turnLatencyFromMessage(message), requestUsage: projectRequestUsage(message) }
				: {}),
			...(message && "excludeFromContext" in message && message.excludeFromContext
				? { excludeFromContext: true }
				: {}),
			...messageOrigin(message),
		};
		if (message && (open.role === "user" || open.role === "assistant")) {
			const branchNav = this.#options.branchNav?.(open.messageId, message);
			if (branchNav) item.branchNav = branchNav;
		}
		this.#lastItemId = open.messageId;
		if (open.role === "assistant") this.#lastAssistantId = open.messageId;
		open.blocks.clear();
		open.toolCalls.clear();
		this.#rememberCompletedMessage(open);
		const completed: Extract<ConversationRuntimeEvent, { kind: "conversation.message.completed" }> = {
			kind: "conversation.message.completed",
			sessionId: this.#sessionId,
			turnId: open.turnId,
			messageId: open.messageId,
			item,
			...(error === undefined ? {} : { error }),
		};
		if (
			this.#options.captionStep &&
			message?.role === "assistant" &&
			!error &&
			message.stopReason !== "aborted" &&
			message.content.some(block => block.type === "toolCall")
		)
			this.#captionTarget = { timestamp: message.timestamp, event: completed };
		if (error) this.#lastFailure = completed;
		this.#emit(completed);
	}

	#rememberCompletedMessage(open: OpenMessage): void {
		this.#completedMessageIds.delete(open.messageId);
		this.#completedMessageIds.add(open.messageId);
		while (this.#completedMessageIds.size > CONVERSATION_LIVE_STATE_LIMIT) {
			const oldest = this.#completedMessageIds.values().next().value as string | undefined;
			if (oldest === undefined) break;
			this.#completedMessageIds.delete(oldest);
			const stale = this.#openMessages.get(oldest);
			if (stale?.completed) this.#openMessages.delete(oldest);
		}
	}

	#rememberCompletedTool(toolCallId: string): void {
		this.#completedToolIds.delete(toolCallId);
		this.#completedToolIds.add(toolCallId);
		while (this.#completedToolIds.size > CONVERSATION_LIVE_STATE_LIMIT) {
			const oldest = this.#completedToolIds.values().next().value as string | undefined;
			if (oldest === undefined) break;
			this.#completedToolIds.delete(oldest);
		}
	}

	#rememberBoundedMap<K, V>(map: Map<K, V>, key: K, value: V): void {
		map.delete(key);
		map.set(key, value);
		while (map.size > CONVERSATION_LIVE_STATE_LIMIT) {
			const oldest = map.keys().next().value as K | undefined;
			if (oldest === undefined) break;
			map.delete(oldest);
		}
	}

	#clearTerminalTurnState(): void {
		this.#clearArgsPreviews();
		this.#clearCoalesceTimer();
		if (this.#turnId !== undefined) {
			for (const [messageId, message] of this.#openMessages) {
				if (message.turnId === this.#turnId && !message.completed) this.#openMessages.delete(messageId);
			}
		}
		this.#pending.clear();
		for (const [key, flow] of this.#flows) {
			if (flow.background) continue;
			this.#flows.delete(key);
			this.#toolPending.delete(key);
		}
		for (const [id, owner] of this.#toolOwners) {
			if (!this.#flows.has(toolOwnerKey(owner, id))) this.#toolOwners.delete(id);
		}
	}

	#blockId(messageId: string, contentIndex: number, blockType: "text" | "thinking"): string {
		return `${messageId}:${blockType}:${contentIndex}`;
	}

	#openAssistant(): OpenMessage | undefined {
		if (this.#openAssistantId === undefined) return undefined;
		return this.#openMessages.get(this.#openAssistantId);
	}

	#ensureTurnId(): string {
		if (this.#turnId !== undefined) return this.#turnId;
		this.#onAgentStart();
		return this.#turnId ?? "turn-1";
	}

	#scheduleCoalesce(delay = this.#options.coalesceIntervalMs ?? CONVERSATION_LIVE_COALESCE_INTERVAL_MS): void {
		const due = this.#clock.nowMs() + delay;
		if (this.#coalesceTimer !== undefined && this.#coalesceDue <= due) return;
		this.#clearCoalesceTimer();
		this.#coalesceDue = due;
		const generation = this.#generation;
		this.#coalesceTimer = this.#clock.setTimer(() => {
			this.#coalesceTimer = undefined;
			if (this.#disposed || generation !== this.#generation) return;
			this.#flushPending();
		}, delay);
	}

	#clearCoalesceTimer(): void {
		if (this.#coalesceTimer === undefined) return;
		this.#clock.clearTimer(this.#coalesceTimer);
		this.#coalesceTimer = undefined;
	}

	#flushPending(force = false): void {
		this.#clearCoalesceTimer();
		this.#flushPendingDeltas();
		for (const key of this.#toolPending) this.#flushPendingTool(key, force);
	}

	#flushPendingDeltas(): void {
		for (const key of this.#pending.keys()) this.#flushPendingKey(key);
	}

	#flushPendingTool(key: string, force = false): void {
		const flow = this.#flows.get(key);
		if (!flow || (this.#turnAborted && !flow.background)) {
			this.#toolPending.delete(key);
			return;
		}
		const { toolCallId, messageId, turnId, jobId } = flow;
		const delay = flow.stream.flush(this.#clock.nowMs(), force, update =>
			this.#emit({
				...update,
				kind: "conversation.tool.updated",
				sessionId: this.#sessionId,
				toolCallId,
				messageId,
				turnId,
				...(jobId && { jobId }),
				toolProjection: flow.projection,
				...(flow.presentation && { presentation: flow.presentation }),
			}),
		);
		if (delay !== undefined) this.#scheduleCoalesce(delay);
		else this.#toolPending.delete(key);
	}

	#flushPendingKey(key: string): void {
		const pending = this.#pending.get(key);
		if (pending === undefined) return;
		this.#pending.delete(key);
		if (this.#completedMessageIds.has(pending.messageId) || this.#turnAborted) return;
		let remaining = pending.delta;
		const max = CONVERSATION_LIMITS.DELTA_MAX_BYTES;
		while (remaining.length > 0) {
			const chunk = utf8ByteLength(remaining) <= max ? remaining : sanitizePublicText(remaining, max).text;
			if (chunk.length === 0) break;
			this.#emit({ kind: "conversation.message.delta", ...pending, delta: chunk });
			if (chunk === remaining) break;
			remaining = remaining.slice(chunk.length);
		}
	}

	#scope(): ProjectionScope {
		return {
			sessionId: this.#sessionId,
			runtimeEpoch: this.#runtimeEpoch,
			...(this.#options.agentId && {
				agentId: this.#options.agentId,
				parentSessionId: this.#options.parentSessionId,
			}),
		};
	}

	#retain(original: ConversationMessageItem, shown: ConversationMessageItem) {
		const scope = this.#scope();
		if (!this.projections.retain(scope, original, shown, this.#options.persistedLeaf?.() ?? null)) return;
		this.#confirmPending();
	}

	#confirmPending() {
		if (!this.#options.settleProjection) return;
		const scope = this.#scope();
		const confirm = this.projections.capture(scope);
		if (!confirm) return;
		const generation = this.#generation;
		// AgentSession queues persistence after notifying live subscribers.
		setImmediate(async () => {
			if (this.#disposed || generation !== this.#generation) return;
			try {
				const durable = await this.#options.settleProjection!(scope);
				if (!this.#disposed && generation === this.#generation) confirm(durable);
			} catch {
				// No confirmation: keep the public projection pinned or on its private spill file.
				this.#diagnostic("Transcript persistence not confirmed");
			}
		});
	}

	#emit(event: ConversationRuntimeEvent): void {
		if (this.#disposed) return;
		if (event.kind === "conversation.message.completed") {
			const original = event.item;
			if (event.error && transcriptEncodedBytes(event.error) > 128 * 1024)
				event.error = { message: event.error.message };
			const fitted = fitTranscriptFrame(
				[original],
				items => ({ ...event, item: items[0] as ConversationMessageItem }),
				this.projections.authority(this.#scope()),
			);
			if (!fitted) throw new Error("Message identity exceeds the frame budget");
			this.#retain(original, fitted.item);
			// Caption and provider retry callbacks retain this same event object.
			event.item = fitted.item;
		} else if (event.kind === "conversation.tool.completed") {
			const original: ConversationMessageItem = {
				kind: "message",
				itemId: event.messageId!,
				parentId: null,
				createdAt: event.completedAt,
				role: "assistant",
				content: [event.result],
			};
			const fitted = fitTranscriptFrame(
				[original],
				items => ({
					...event,
					result: (items[0] as ConversationMessageItem).content[0] as typeof event.result,
				}),
				this.projections.authority(this.#scope()),
			);
			if (!fitted) throw new Error("Tool identity exceeds the frame budget");
			this.#retain(original, { ...original, content: [fitted.result] });
			event.result = fitted.result;
		} else if (
			event.kind === "conversation.message.delta" &&
			event.delta.length > CONVERSATION_LIMITS.DELTA_MAX_BYTES
		) {
			// An obfuscation correction replaces only the first part; subsequent parts append.
			let rest = event.delta,
				first = true;
			while (rest) {
				const part = truncateUtf8(rest, CONVERSATION_LIMITS.DELTA_MAX_BYTES).text;
				this.#deliver({ ...event, delta: part, updateMode: first ? event.updateMode : "append" });
				first = false;
				rest = rest.slice(part.length);
			}
			return;
		} else if (event.kind === "conversation.tool.updated") {
			for (const chunk of toolUpdateFrames(event)) this.#deliver(chunk);
			return;
		} else if (event.kind === "conversation.compaction.completed" && event.item) {
			const compact = fitTranscriptFrame(
				[event.item],
				items => ({ ...event, item: items[0] as typeof event.item }),
				this.projections.authority(this.#scope()),
			);
			if (compact) event.item = compact.item;
		}
		this.#deliver(event);
	}

	#deliver(event: ConversationRuntimeEvent): void {
		if (this.#disposed) return;
		for (const listener of [...this.#listeners]) {
			try {
				listener(event);
			} catch (error) {
				this.#diagnostic(error instanceof Error ? error.message : "conversation live listener failed");
				logger.warn("Conversation live projector listener threw", {
					error: errorMessage(error),
				});
			}
		}
	}

	#clearLiveState(): void {
		this.#clearArgsPreviews(undefined, false);
		this.projections.clear(this.#scope());
		this.#captionTarget = undefined;
		this.#lastFailure = undefined;
		this.#clearCoalesceTimer();
		this.#pending.clear();
		this.#toolPending.clear();
		this.#openMessages.clear();
		this.#completedMessageIds.clear();
		this.#completedToolIds.clear();
		this.#flows.clear();
		this.#executionOwners.clear();
		this.#retainedToolResults.clear();
		this.#retainedToolResultBytes = 0;
		this.#toolOwners.clear();
		this.#turnId = undefined;
		this.#continuationPending = false;
		this.#turnAborted = false;
		this.#turnCompleted = false;
		this.#lastItemId = null;
		this.#lastAssistantId = undefined;
		this.#openAssistantId = undefined;
		this.#releaseOpenCompaction();
	}

	#diagnostic(message: string): void {
		this.#options.onDiagnostic?.(message);
		logger.warn("Conversation live projector", { message });
	}
}
