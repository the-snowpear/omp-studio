import type { WorkTapeDetails } from "../generated/contracts/work-tape";
import { DeferredProjectionStore, type ProjectionScope } from "./deferred-projection-store";
import { fitTranscriptFrame, transcriptEncodedBytes } from "../generated/contracts/transcript-budget";
import {
	turnLatencyFromMessage,
	type ContentLocation,
	type ContentOmission,
} from "../generated/contracts/conversation";
import { compactionMetadata } from "./conversation-metadata";
import {
	IDLE_COMPACTION_MARKER_MESSAGE_TYPE,
	isIdleCompactionMarkerInfo,
	type IdleCompactionMarkerInfo,
} from "../../session/compaction/labels";
import { streamingAskPreview } from "./form-presentation";
import { buildWireReferenceResolver } from "../../atoms/session-refs";
import type { ModelMention } from "../../session/model-mention-syntax";
import { projectBodyAtoms } from "./session-transcript-service";
import { isReplyWrite, toolResultReplies } from "../../session/transcript/reply-write";
import { asyncJobState } from "../../session/transcript/tool-execution";
import { projectToolMedia } from "./conversation-media";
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
	type ConversationToolImage,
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
import { isHarnessInjectedUserMessage, publicConversationRole } from "./conversation-visibility";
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
	settleProjection?: () => Promise<(itemId: string, field?: ContentLocation) => boolean>;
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
	delta: string;
};

/** Buffered tool output: the full text lives in `#toolOutput`, so a pending
 *  entry only records which tool is dirty and whether it hit its cap. */
type PendingToolOutput = {
	workTape?: WorkTapeDetails;
	images?: ConversationToolImage[];
	ask?: { html: string; partial: boolean };
	presentation?: "reply";
	replies?: readonly string[];
	turnId: string;
	truncated: boolean;
	/** Newest MCP progress notification not yet sent. */
	progress?: ConversationToolProgress;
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

type SentToolOutput = {
	images?: ConversationToolImage[];
	replies?: readonly string[];
	text: string;
	truncated: boolean;
};

type OpenMessage = {
	messageId: string;
	turnId: string;
	role: ConversationRole;
	createdAt: string;
	parentId: string | null;
	blocks: Map<string, { blockType: "text" | "thinking"; text: string; bytes: number; truncated: boolean }>;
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

function userText(message: AgentMessage): string {
	if (message.role !== "user" && message.role !== "custom" && message.role !== "hookMessage") return "";
	if (!("content" in message)) return "";
	if (typeof message.content === "string") return message.content;
	if (!Array.isArray(message.content)) return "";
	return message.content.flatMap(block => (block.type === "text" ? [block.text] : [])).join("");
}

function toolText(
	result: unknown,
	partial = false,
): {
	omission?: ContentOmission;
	text: string;
	isError: boolean;
	data?: import("../conversation-protocol").JsonValue;
	images?: ConversationToolImage[];
	workTape?: WorkTapeDetails;
	truncated?: boolean;
} {
	if (result instanceof Error) return { text: result.message, isError: true };
	if (result === null || result === undefined) return { text: "", isError: false };
	if (typeof result === "string") return { text: result, isError: false };
	if (typeof result !== "object") return { text: String(result), isError: false };
	const record = result as Record<string, unknown>;
	const isError = record.isError === true;
	const details = projectToolMedia(record.content, record.details, partial);
	const extra = {
		...(details.omission && { omission: details.omission }),
		...(details.data === undefined ? {} : { data: details.data }),
		...(details.images ? { images: details.images } : {}),
		...(details.workTape ? { workTape: details.workTape } : {}),
	};
	const truncated = details?.truncated === true ? { truncated: true } : {};
	if (Array.isArray(record.content)) {
		const texts: string[] = [];

		for (const block of record.content) {
			if (
				block !== null &&
				typeof block === "object" &&
				(block as { type?: unknown }).type === "text" &&
				typeof (block as { text?: unknown }).text === "string"
			) {
				texts.push((block as { text: string }).text);
			}
		}
		return { text: texts.join("\n"), isError, ...extra, ...truncated };
	}
	if (typeof record.content === "string") return { text: record.content, isError, ...extra, ...truncated };
	if (typeof record.output === "string") return { text: record.output, isError, ...extra, ...truncated };
	if (typeof record.message === "string") return { text: record.message, isError, ...extra, ...truncated };
	return { text: "", isError, ...extra, ...truncated };
}

/**
 * Projects `AgentSession.subscribe()` events into contract live events.
 * Does not wrap StudioEventEnvelope; StateProjector owns eventSeq/stateVersion.
 *
 * Flow control is deliberately synchronous: a parsed event is handed straight to
 * the listeners, so a slow carrier back-pressures the Runtime instead of letting
 * an unbounded queue grow (and instead of a queue that would have to choose
 * which events to drop). The only batching is the coalesce buffer — per text
 * block in `#pending`, per tool in `#toolPending` — which is lossless: the
 * accumulated text lives in `#openMessages` / `#toolOutput` and a flush emits
 * exactly what the client has not been told yet.
 */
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
	readonly #toolPending = new Map<string, PendingToolOutput>();
	readonly #openMessages = new Map<string, OpenMessage>();
	readonly #completedMessageIds = new Set<string>();
	readonly #completedToolIds = new Set<string>();
	readonly #retainedToolResults = new Map<
		string,
		{ readonly result: Extract<ConversationContentBlock, { type: "toolResult" }>; readonly bytes: number }
	>();
	#retainedToolResultBytes = 0;
	readonly #backgroundTools = new Map<string, { turnId: string; toolName: string }>();
	readonly #toolOutput = new Map<string, string>();
	/** Full tool state the client has actually been sent. `append` is decided
	 *  against this, never against `#toolOutput`, so a coalesced run of partials
	 *  can never assume a prefix the client never received. */
	readonly #toolSent = new Map<string, SentToolOutput>();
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
			tools: this.#toolOutput.size,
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
		this.#flushPending();
	}

	toolResult(
		sessionId: string,
		toolCallId: string,
	): Extract<ConversationContentBlock, { type: "toolResult" }> | undefined {
		if (this.#disposed || sessionId !== this.#sessionId) return undefined;
		const retained = this.#retainedToolResults.get(toolCallId);
		if (!retained) return undefined;
		const output = this.#toolOutput.get(toolCallId) ?? retained.result.output;
		return structuredClone({ ...retained.result, ...(output === undefined ? {} : { output }) });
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
				this.#onMessageEnd(event.message, event.studioEntryId);
				return;
			case "turn_end": {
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
				this.#onCompactionStart("compact", event.studioEntryId);
				return;
			case "auto_compaction_start":
				this.#onCompactionStart(event.action, event.studioEntryId);
				return;
			case "manual_compaction_end":
			case "auto_compaction_end":
				this.#onCompactionEnd(event);
				return;
			case "auto_retry_start":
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

	#onAgentEnd(): void {
		this.#flushPending();
		const turnId = this.#ensureTurnId();
		this.#continuationPending = false;
		if (this.#turnAborted) {
			this.#emit({ kind: "conversation.turn.aborted", sessionId: this.#sessionId, turnId });
		} else if (!this.#turnCompleted) {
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
		if (stream.type === "text_delta" || stream.type === "thinking_delta") {
			const blockType = stream.type === "text_delta" ? "text" : "thinking";
			this.#appendDelta(open, stream.contentIndex, blockType, stream.delta);
			return;
		}
		if (stream.type === "text_end" || stream.type === "thinking_end") {
			const blockType = stream.type === "text_end" ? "text" : "thinking";
			const block = message.content[stream.contentIndex];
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
			if ((open.blocks.get(blockId)?.text ?? "") !== sanitized.text) {
				this.#pending.delete(`${open.messageId}:${blockId}`);
				open.blocks.set(blockId, {
					blockType,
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
			if (call?.type === "toolCall" && call.name === "ask") {
				const raw =
					getStreamingPartialJson(call) ??
					(open.rawReplyArgs.get(call.id) ?? "") + (stream.type === "toolcall_delta" ? stream.delta : "");
				if (raw.length <= 128 * 1024) {
					open.rawReplyArgs.set(call.id, raw);
					const args = decodeStreamedToolArgs(raw, {
						rawInput: false,
						fullArgs: call.arguments,
						streamingStringKeys: ["html"],
					});
					this.#queueAsk(open, call, args.html, true);
				}
			}
			if (call?.type === "toolCall" && call.name === "write" && isReplyWrite(call.name, call.arguments) !== false) {
				// Worker events omit provider-local Symbols. Their native deltas rebuild
				// the same buffer, so a lagging provider parse cannot stall out:// prose.
				const raw =
					getStreamingPartialJson(call) ??
					(open.rawReplyArgs.get(call.id) ?? "") + (stream.type === "toolcall_delta" ? stream.delta : "");
				open.rawReplyArgs.set(call.id, raw);
				const { __partialJson: _partial, ...args } = decodeStreamedToolArgs(raw, {
					rawInput: false,
					fullArgs: call.arguments,
					streamingStringKeys: streamingStringKeysForTool(call.name, false),
				});
				this.#publishReplyWrite(open, { ...call, arguments: args });
			}
			return;
		}
		if (stream.type === "toolcall_end") {
			open.rawReplyArgs.delete(stream.toolCall.id);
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

	#queueAsk(open: OpenMessage, call: ToolCall, html: unknown, partial: boolean): void {
		if (typeof html !== "string" || !html) return;
		const id = publicToolCallId(call.id, "").id;
		if (!id) return;
		if (!this.#toolOwners.has(id))
			this.#emitToolStarted({
				messageId: open.messageId,
				turnId: open.turnId,
				toolCallId: id,
				toolName: call.name,
				args: {},
			});
		this.#rememberBoundedMap(this.#toolPending, id, {
			turnId: open.turnId,
			truncated: false,
			ask: { html: html.slice(0, 64 * 1024), partial },
		});
		this.#scheduleCoalesce();
	}

	#publishReplyWrite(open: OpenMessage, call: ToolCall): void {
		if (isReplyWrite(call.name, call.arguments) !== true) return;
		const id = publicToolCallId(call.id, "").id;
		if (!id) return;
		const content = typeof call.arguments.content === "string" ? call.arguments.content : "";
		const first = !open.toolCalls.has(id);
		if (!first && this.#toolOutput.get(id) === content) return;
		this.#recordToolCall(open, call);
		if (first)
			this.#emitToolStarted({
				messageId: open.messageId,
				turnId: open.turnId,
				toolCallId: id,
				toolName: call.name,
				args: call.arguments,
			});
		const output = sanitizePublicText(content, CONVERSATION_LIMITS.TEXT_BLOCK_MAX_BYTES);
		this.#rememberBoundedMap(this.#toolOutput, id, output.text);
		this.#rememberBoundedMap(this.#toolPending, id, {
			turnId: open.turnId,
			truncated: output.truncated,
			presentation: "reply",
		});
		this.#scheduleCoalesce();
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
		open.rawReplyArgs.clear();
		this.#completeMessage(open, message, messageErrorOf(message));
		if (isAssistant(message) && message.stopReason === "aborted") this.#turnAborted = true;
		if (role === "assistant") this.#openAssistantId = undefined;
	}

	#onToolStart(event: Extract<AgentSessionEvent, { type: "tool_execution_start" }>): void {
		if (this.#turnAborted) return;
		const turnId = this.#ensureTurnId();
		const publicId = publicToolCallId(event.toolCallId, "").id;
		const messageId =
			(event.parentToolCallId ? this.#toolOwners.get(publicToolCallId(event.parentToolCallId, "").id) : undefined) ??
			(publicId.length > 0 ? this.#toolOwners.get(publicId) : undefined) ??
			this.#openAssistantId ??
			this.#lastAssistantId;
		if (messageId === undefined) {
			this.#diagnostic("dropped tool start with no owning assistant message");
			return;
		}
		if (
			!this.#emitToolStarted({
				messageId,
				turnId,
				toolCallId: event.toolCallId,
				...(event.parentToolCallId ? { parentToolCallId: event.parentToolCallId } : {}),
				toolName: event.toolName,
				args: event.args,
			})
		) {
			return;
		}
		const open = this.#openMessages.get(messageId);
		if (open !== undefined) {
			this.#recordToolCall(open, {
				type: "toolCall",
				id: event.toolCallId,
				name: event.toolName,
				arguments: (event.args ?? {}) as Record<string, unknown>,
			});
		}
	}

	#onToolUpdate(event: Extract<AgentSessionEvent, { type: "tool_execution_update" }>): void {
		const toolCallId = publicToolCallId(event.toolCallId, "").id;
		if (toolCallId.length === 0 || this.#completedToolIds.has(toolCallId)) return;
		const background = this.#backgroundTools.get(toolCallId);
		if (this.#turnAborted && !background) return;
		const partial = event.partialResult as { details?: unknown; isError?: boolean };
		const jobState = asyncJobState(partial?.details);
		if (background && ["completed", "failed", "cancelled"].includes(jobState ?? "")) {
			this.#onToolEnd({
				type: "tool_execution_end",
				toolCallId: event.toolCallId,
				toolName: event.toolName,
				result: event.partialResult,
				isError: jobState === "failed" || partial?.isError === true,
			});
			return;
		}
		const extracted = toolText(event.partialResult, true);
		const sanitized = sanitizePublicText(extracted.text, CONVERSATION_LIMITS.TEXT_BLOCK_MAX_BYTES);
		const truncated = sanitized.truncated || extracted.truncated === true;
		const progress = mcpProgressOf(partial?.details);
		const nativeReplies = toolResultReplies(extracted.data);
		const replies = nativeReplies.length ? nativeReplies : undefined;
		if (
			sanitized.text.length === 0 &&
			!truncated &&
			progress === undefined &&
			replies === undefined &&
			!extracted.images &&
			!extracted.workTape
		)
			return;
		const previous = this.#toolOutput.get(toolCallId);
		const pending = this.#toolPending.get(toolCallId);
		const sent = this.#toolSent.get(toolCallId);
		const priorImages = pending?.images ?? sent?.images;
		const imagesChanged =
			extracted.images &&
			(priorImages?.length !== extracted.images.length ||
				extracted.images.some((image, i) => priorImages?.[i]?.data !== image.data));
		const priorReplies = pending?.replies ?? sent?.replies;
		const sameReplies =
			replies === undefined ||
			(priorReplies !== undefined &&
				priorReplies.length === replies.length &&
				replies.every((text, index) => text === priorReplies[index]));
		if (
			progress === undefined &&
			sameReplies &&
			!imagesChanged &&
			!extracted.workTape &&
			previous === sanitized.text &&
			(!truncated || pending?.truncated === true || sent?.truncated === true)
		)
			return;
		if (sanitized.text.length > 0 || previous === undefined)
			this.#rememberBoundedMap(this.#toolOutput, toolCallId, sanitized.text);
		// Buffer rather than emit. A streaming tool (build log, test run) produces
		// far more updates than a frame can show, and a partial result that is not
		// a prefix extension of the last one has to ship the whole retained text —
		// up to TEXT_BLOCK_MAX_BYTES — on every single update. Buffering is
		// lossless because the full text stays in `#toolOutput`; the flush sends
		// whatever the client is still missing.
		this.#rememberBoundedMap(this.#toolPending, toolCallId, {
			turnId: background?.turnId ?? pending?.turnId ?? this.#ensureTurnId(),
			images: imagesChanged ? extracted.images : pending?.images,
			workTape: extracted.workTape ?? pending?.workTape,
			truncated: truncated || pending?.truncated === true,
			...((replies ?? pending?.replies) ? { replies: replies ?? pending?.replies } : {}),
			...((progress ?? pending?.progress) === undefined ? {} : { progress: progress ?? pending?.progress }),
		});
		const sentText = sent?.text ?? "";
		const unsent = sanitized.text.startsWith(sentText)
			? sanitized.text.length - sentText.length
			: sanitized.text.length;
		const threshold = this.#options.toolFlushCharThreshold ?? CONVERSATION_LIVE_TOOL_FLUSH_CHARS;
		// Progress is sparse (the MCP bridge already coalesces it) and is the
		// whole point of the update, so it never waits for the coalesce timer.
		if (unsent >= threshold || progress !== undefined) this.#flushPendingTool(toolCallId);
		else this.#scheduleCoalesce();
	}

	#onToolEnd(event: Extract<AgentSessionEvent, { type: "tool_execution_end" }>): void {
		this.#flushPending();
		const toolCallId = publicToolCallId(event.toolCallId, "").id;
		if (toolCallId.length === 0) {
			this.#diagnostic("dropped tool end with empty toolCallId");
			return;
		}
		if (this.#completedToolIds.has(toolCallId)) return;
		const previousBackground = this.#backgroundTools.get(toolCallId);
		const details =
			event.result && typeof event.result === "object" && "details" in event.result
				? event.result.details
				: undefined;
		const background =
			["task", "bash", "eval"].includes(event.toolName) && asyncJobState(details) === "running" && !event.isError;
		const turnId = previousBackground?.turnId ?? this.#ensureTurnId();
		if (background) this.#rememberBoundedMap(this.#backgroundTools, toolCallId, { turnId, toolName: event.toolName });
		else {
			this.#backgroundTools.delete(toolCallId);
			this.#rememberCompletedTool(toolCallId);
		}
		const extracted = toolText(event.result);
		const isError = event.isError === true || extracted.isError || event.result instanceof Error;
		const output = shortenHomePath(extracted.text);
		const toolName = sanitizePublicText(event.toolName, CONVERSATION_LIMITS.TOOL_NAME_MAX_CHARS).text;
		const result: Extract<ConversationContentBlock, { type: "toolResult" }> = {
			type: "toolResult",
			toolCallId,
			isError,
		};
		if (toolName.length > 0) result.toolName = toolName;
		if (output) result.output = output;
		if (extracted.omission) result.omissions = { data: extracted.omission };
		if (extracted.data !== undefined) result.data = extracted.data;
		if (extracted.truncated === true) result.truncated = true;
		if (background || previousBackground) {
			const previousRetained = this.#retainedToolResults.get(toolCallId);
			if (previousRetained !== undefined) {
				this.#retainedToolResultBytes -= previousRetained.bytes;
				this.#retainedToolResults.delete(toolCallId);
			}
			const entryBytes = utf8ByteLength(JSON.stringify(result));
			this.#retainedToolResults.set(toolCallId, { result, bytes: entryBytes });
			this.#retainedToolResultBytes += entryBytes;
			while (this.#retainedToolResults.size > 32 || this.#retainedToolResultBytes > 4 * 1024 * 1024) {
				const oldest = this.#retainedToolResults.keys().next().value;
				if (!oldest) break;
				const evicted = this.#retainedToolResults.get(oldest);
				if (evicted !== undefined) this.#retainedToolResultBytes -= evicted.bytes;
				this.#retainedToolResults.delete(oldest);
			}
		}
		this.#toolOutput.delete(toolCallId);
		this.#toolSent.delete(toolCallId);
		this.#toolPending.delete(toolCallId);
		this.#emit({
			kind: "conversation.tool.completed",
			sessionId: this.#sessionId,
			turnId,
			toolCallId,
			result,
			completedAt: this.#clock.nowIso(),
		});
		if (!background) this.#toolOwners.delete(toolCallId);
	}

	#onCompactionStart(action: string, entryId?: string): void {
		this.#releaseOpenCompaction();
		this.#openCompactionId = entryId ?? this.#reserveCompactionId();
		this.#emit({
			kind: "conversation.compaction.started",
			sessionId: this.#sessionId,
			action,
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
		const completed: Extract<ConversationRuntimeEvent, { kind: "conversation.compaction.completed" }> = {
			kind: "conversation.compaction.completed",
			sessionId: this.#sessionId,
			aborted: false,
			item: {
				kind: "compaction",
				...compactionMetadata(
					marker?.method ??
						this.#options.persistedCompactionMethod?.(itemId) ??
						("action" in event ? event.action : undefined),
					marker ? marker.trigger === "cold-resume" : undefined,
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

	#appendDelta(open: OpenMessage, contentIndex: number, blockType: "text" | "thinking", delta: string): void {
		if (delta.length === 0) return;
		const blockId = this.#blockId(open.messageId, contentIndex, blockType);
		const existing = open.blocks.get(blockId) ?? { blockType, text: "", bytes: 0, truncated: false };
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
			const item: ConversationContentBlock = { type: block.blockType, text: sanitized.text };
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
			const raw = userText(message);
			const text = this.#options.restoreModelMentions?.(raw) ?? raw;
			return text ? [{ type: "text", text: shortenHomePath(text) }] : [];
		}
		if (!isAssistant(message) || !Array.isArray(message.content)) return this.#contentFromLiveBuffers(open);
		const content: ConversationContentBlock[] = [];
		for (const block of message.content) {
			if (block.type === "text" || block.type === "thinking") {
				const text = shortenHomePath(block.type === "text" ? block.text : block.thinking);
				if (text) content.push({ type: block.type, text });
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
		const previousOwner = this.#toolOwners.get(publicId.id);
		if (previousOwner && previousOwner !== open.messageId && !this.#backgroundTools.has(publicId.id)) {
			this.#toolOutput.delete(publicId.id);
			this.#toolPending.delete(publicId.id);
			this.#toolSent.delete(publicId.id);
		}
		const args = sanitizeToolArguments(toolCall.arguments, { complete });
		const toolName = sanitizePublicText(toolCall.name, CONVERSATION_LIMITS.TOOL_NAME_MAX_CHARS).text;
		if (toolName.length === 0) return;
		const block: Extract<ConversationContentBlock, { type: "toolCall" }> = {
			type: "toolCall",
			toolCallId: publicId.id,
			toolName,
		};
		if (args.arguments !== undefined) block.arguments = args.arguments;
		if (args.omission) block.omissions = { arguments: args.omission };
		if (isReplyWrite(toolCall.name, toolCall.arguments) === true) block.presentation = "reply";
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
		toolName: string;
		args: unknown;
	}): boolean {
		this.#flushPending();
		const publicId = publicToolCallId(input.toolCallId, "");
		if (publicId.id.length === 0) {
			this.#diagnostic("dropped tool start with empty toolCallId");
			return false;
		}
		this.#completedToolIds.delete(publicId.id);
		const toolName = sanitizePublicText(input.toolName, CONVERSATION_LIMITS.TOOL_NAME_MAX_CHARS).text;
		if (toolName.length === 0) {
			this.#diagnostic("dropped tool start with empty tool name");
			return false;
		}
		const args = sanitizeToolArguments(input.args);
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
		if (isReplyWrite(input.toolName, input.args) === true) started.presentation = "reply";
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
			...(message?.role === "assistant" ? { turnLatency: turnLatencyFromMessage(message) } : {}),
			...(message?.role === "custom" && message.excludeFromContext ? { excludeFromContext: true } : {}),
			...(message?.role === "custom" && message.customType === "async-notify" ? { asyncNotify: true } : {}),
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
		this.#clearCoalesceTimer();
		if (this.#turnId !== undefined) {
			for (const [messageId, message] of this.#openMessages) {
				if (message.turnId === this.#turnId && !message.completed) this.#openMessages.delete(messageId);
			}
		}
		this.#pending.clear();
		for (const id of this.#toolPending.keys()) if (!this.#backgroundTools.has(id)) this.#toolPending.delete(id);
		for (const id of this.#toolOutput.keys()) if (!this.#backgroundTools.has(id)) this.#toolOutput.delete(id);
		for (const id of this.#toolSent.keys()) if (!this.#backgroundTools.has(id)) this.#toolSent.delete(id);
		for (const id of this.#toolOwners.keys()) if (!this.#backgroundTools.has(id)) this.#toolOwners.delete(id);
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

	#scheduleCoalesce(): void {
		if (this.#coalesceTimer !== undefined) return;
		const delay = this.#options.coalesceIntervalMs ?? CONVERSATION_LIVE_COALESCE_INTERVAL_MS;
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

	/** Everything buffered, in wire order: text deltas first, then tool output. */
	#flushPending(): void {
		this.#flushPendingDeltas();
		this.#flushPendingTools();
	}

	#flushPendingDeltas(): void {
		this.#clearCoalesceTimer();
		for (const key of [...this.#pending.keys()]) this.#flushPendingKey(key);
	}

	#flushPendingTools(): void {
		for (const toolCallId of [...this.#toolPending.keys()]) this.#flushPendingTool(toolCallId);
	}

	/**
	 * Emit the part of one tool's retained output the client has not been sent.
	 *
	 * `append` is decided against `#toolSent` (what was emitted), not against the
	 * previous host-side snapshot, so a coalesced run of partials — or one that
	 * rewrote its text — always resolves to a payload the client can apply.
	 */
	#flushPendingTool(toolCallId: string): void {
		const pending = this.#toolPending.get(toolCallId);
		if (pending === undefined) return;
		this.#toolPending.delete(toolCallId);
		if (this.#completedToolIds.has(toolCallId) || (this.#turnAborted && !this.#backgroundTools.has(toolCallId)))
			return;
		const full = this.#toolOutput.get(toolCallId) ?? "";
		const sent = this.#toolSent.get(toolCallId);
		const textChanged = sent === undefined || full !== sent.text;
		const append = textChanged && sent !== undefined && full.startsWith(sent.text) && full.length > sent.text.length;
		const output = !textChanged ? "" : append ? full.slice(sent.text.length) : full;
		const truncatedChanged = pending.truncated && sent?.truncated !== true;
		if (
			output.length === 0 &&
			!truncatedChanged &&
			pending.progress === undefined &&
			pending.replies === undefined &&
			pending.presentation === undefined &&
			pending.ask === undefined &&
			pending.images === undefined &&
			pending.workTape === undefined
		)
			return;
		const updated: Extract<ConversationRuntimeEvent, { kind: "conversation.tool.updated" }> = {
			kind: "conversation.tool.updated",
			...pending.workTape,
			sessionId: this.#sessionId,
			turnId: pending.turnId,
			toolCallId,
			// A progress-only update carries no text; `append` of nothing keeps the client's output.
			updateMode: append || output.length === 0 ? "append" : "replace",
		};
		if (pending.images) updated.images = pending.images;
		if (pending.ask) updated.askPreview = streamingAskPreview(pending.ask.html, pending.ask.partial);
		if (output.length > 0) updated.output = output;
		if (truncatedChanged) updated.truncated = true;
		if (pending.progress !== undefined) updated.progress = pending.progress;
		if (pending.presentation) updated.presentation = pending.presentation;
		if (pending.replies) updated.replies = pending.replies;
		this.#rememberBoundedMap(this.#toolSent, toolCallId, {
			text: full,
			images: pending.images ?? sent?.images,
			...((pending.replies ?? sent?.replies) ? { replies: pending.replies ?? sent?.replies } : {}),
			truncated: sent?.truncated === true || pending.truncated,
		});
		this.#emit(updated);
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
			this.#emit({
				kind: "conversation.message.delta",
				sessionId: pending.sessionId,
				turnId: pending.turnId,
				messageId: pending.messageId,
				blockId: pending.blockId,
				blockType: pending.blockType,
				delta: chunk,
			});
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
		if (!this.#options.settleProjection) return;
		const generation = this.#generation;
		// AgentSession queues persistence after notifying live subscribers.
		setImmediate(async () => {
			if (this.#disposed || generation !== this.#generation) return;
			try {
				const durable = await this.#options.settleProjection!();
				if (!this.#disposed && generation === this.#generation) this.projections.confirm(scope, durable);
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
				itemId: this.#toolOwners.get(event.toolCallId) ?? this.#lastAssistantId ?? event.toolCallId,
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
		} else if (
			event.kind === "conversation.tool.updated" &&
			transcriptEncodedBytes(event) > CONVERSATION_LIMITS.PAGE_MAX_BYTES
		) {
			const { kind, sessionId, turnId, toolCallId, output, updateMode, presentation } = event;
			const base = { kind, sessionId, turnId, toolCallId, ...(presentation && { presentation }) };
			let rest = output ?? "",
				first = true;
			do {
				const part = truncateUtf8(rest, CONVERSATION_LIMITS.DELTA_MAX_BYTES).text;
				this.#deliver({ ...base, output: part, updateMode: first ? updateMode : "append", truncated: true });
				first = false;
				rest = rest.slice(part.length);
			} while (rest);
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
		this.projections.clear(this.#scope());
		this.#captionTarget = undefined;
		this.#lastFailure = undefined;
		this.#clearCoalesceTimer();
		this.#pending.clear();
		this.#toolPending.clear();
		this.#openMessages.clear();
		this.#completedMessageIds.clear();
		this.#completedToolIds.clear();
		this.#backgroundTools.clear();
		this.#retainedToolResults.clear();
		this.#retainedToolResultBytes = 0;
		this.#toolOutput.clear();
		this.#toolSent.clear();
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
