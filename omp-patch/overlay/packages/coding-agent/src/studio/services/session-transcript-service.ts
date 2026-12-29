import { runtimeMediaOptions } from "./conversation-media";
import { homedir } from "node:os";
import {
	fitTranscriptFrame,
	transcriptPageStart,
	matchesContentCursor,
	locatePublicField,
	readBlockSlice,
} from "../generated/contracts/transcript-budget";
import {
	runtimeAuthority,
	staleBlock,
	blockUnavailable,
	type DeferredProjectionStore,
	type DurableProjection,
	type ProjectionScope,
} from "./deferred-projection-store";
import {
	indexToolHistory,
	mcpName,
	nativeJobId,
	normalizePendingAsyncJob,
	toolOwnerKey,
	type NativeToolOwner,
	projectToolResultCore,
	projectConversationJson,
	projectArchiveBodyAtoms,
	publicRichText as projectRichText,
	projectUserMessageBlocks,
	unavailableBinaryImageBlock,
	isReplyWriteCall,
	isExecutionMessageRole,
} from "../generated/contracts/transcript-projection";
import { isIdleCompactionMarkerInfo, IDLE_COMPACTION_MARKER_MESSAGE_TYPE } from "../../session/compaction/labels";
import { stepSummariesFromUsage } from "../../step-summary/step-summarizer";
import { sessionExecutionText, turnLatencyFromMessage } from "../generated/contracts/conversation";
import { compactionMetadata } from "./conversation-metadata";
import { StudioDomainError } from "../domain-error";
import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import type { SessionManager } from "../../session/session-manager";
import type { RichText } from "@oh-my-pi/pi-wire";
import type { ProviderWireResolver } from "../../atoms/format";
import { buildWireReferenceResolver } from "../../atoms/session-refs";

export function publicRichText(rich: RichText) {
	return projectRichText(rich, homedir());
}

export function projectBodyAtoms(text: string, sessionId: string, resolver: ProviderWireResolver, authored?: RichText) {
	return projectArchiveBodyAtoms(text, sessionId, authored, resolver, homedir());
}
import { readModelMentions } from "../../session/model-mentions";
import { expandModelMentionTags } from "../../session/model-mention-syntax";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { SessionEntry } from "../../session/session-entries";
import {
	CONVERSATION_CURSOR_DIRECTION,
	CONVERSATION_CURSOR_NAMESPACE,
	CONVERSATION_CURSOR_SCHEMA_VERSION,
	CONVERSATION_LIMITS,
	type ConversationContentBlock,
	type ConversationItem,
	type ConversationRole,
	type ConversationTranscriptPage,
	type DeferredContentRef,
	type TranscriptContentCursor,
	type SessionTranscriptReadBlockInput,
	type SessionTranscriptReadBlockResult,
	parseContentCursor,
	parseSessionTranscriptReadLimit,
} from "../conversation-protocol";
import {
	hasAdvisorContent,
	projectAdvisorContent,
	publicToolCallId,
	sanitizePublicText,
	sanitizeToolArguments,
	shortenHomePath,
} from "./conversation-sanitizer";
import {
	isHarnessInjectedUserMessage,
	messageOrigin,
	projectLiveNotice,
	projectRequestUsage,
	publicConversationRole,
} from "../generated/contracts/transcript-projection";

export type StudioSessionTranscriptSessionManager = {
	getSessionId(): string;
	getLeafId(): string | null;
	getBranch(fromId?: string): readonly SessionEntry[];
	getEntries?(): readonly SessionEntry[];
};

export type StudioToolResultResolver = (
	toolCallId: string,
	itemId: string,
	jobId: string,
) => Extract<ConversationContentBlock, { type: "toolResult" }> | undefined;
export type StudioSessionTranscriptContext = {
	projections?: DeferredProjectionStore;
	reviewDocument?: () => { ref: DeferredContentRef; text: string } | undefined;
	toolResult?: StudioToolResultResolver;
	runtimeEpoch: number;
	sessionId: string;
	sessionManager?: StudioSessionTranscriptSessionManager | null;
};

export class StudioSessionTranscriptError extends StudioDomainError {
	constructor(
		readonly code: "INVALID_ARGUMENT" | "CURSOR_STALE" | "COMMAND_BLOCKED",
		message: string,
	) {
		super(code, message);
		this.name = "StudioSessionTranscriptError";
	}
}

type CursorFields = {
	sessionId: string;
	runtimeEpoch: number;
	branchLeafId: string;
	boundary: string;
};

type ToolResultEntry = SessionEntry & { type: "message" };
type IndexedConversationItem = Pick<ConversationItem, "itemId" | "kind"> & {
	entry: SessionEntry;
	role?: ConversationRole;
	toolCallIds: string[];
	toolResults: { entry: ToolResultEntry; toolCallId: string }[];
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
	return value as Record<string, unknown>;
}

function mapContentBlock(block: unknown, fallbackToolCallId: string): ConversationContentBlock | undefined {
	const record = asRecord(block);
	if (record === undefined) return undefined;
	if (record.type === "text" && typeof record.text === "string") {
		return { type: "text", text: shortenHomePath(record.text) };
	}
	if (record.type === "thinking" && typeof record.thinking === "string") {
		return {
			type: "thinking",
			text: shortenHomePath(record.thinking),
			...(record.titles === true && { titles: true }),
		};
	}
	if (record.type === "toolCall" && typeof record.id === "string" && typeof record.name === "string") {
		const publicId = publicToolCallId(record.id, fallbackToolCallId);
		const toolName = sanitizePublicText(record.name, CONVERSATION_LIMITS.TOOL_NAME_MAX_CHARS);
		const mapped: ConversationContentBlock = {
			type: "toolCall",
			toolProjection: mcpName(record.name) ? "mcp-v1" : "native-v1",
			toolCallId: publicId.id.length > 0 ? publicId.id : fallbackToolCallId,
			toolName: toolName.text.length > 0 ? toolName.text : "tool",
		};
		let truncated = toolName.truncated || publicId.truncated;
		if ("arguments" in record) {
			const args = sanitizeToolArguments(record.arguments, { complete: true });
			if (args.arguments !== undefined) mapped.arguments = args.arguments;
			if (args.omission) mapped.omissions = { arguments: args.omission };
			if (args.sanitization) mapped.sanitizations = { arguments: args.sanitization };
			truncated ||= args.truncated;
		}
		if (isReplyWriteCall(toolName.text, record.arguments)) mapped.presentation = "reply";
		if (truncated) mapped.truncated = true;
		return mapped;
	}
	if (record.type === "image") return unavailableBinaryImageBlock();
	return undefined;
}

function mapMessageEntry(
	entry: SessionEntry & { type: "message" },
	role: ConversationRole,
): ConversationItem | undefined {
	const message = asRecord(entry.message) ?? {};
	const createdAt =
		typeof entry.timestamp === "string" && entry.timestamp.length > 0 ? entry.timestamp : new Date(0).toISOString();
	const content: ConversationContentBlock[] = [];
	if (isExecutionMessageRole(message.role)) {
		content.push({ type: "text", text: shortenHomePath(sessionExecutionText(message)) });
	} else if (role === "user") {
		content.push(...projectUserMessageBlocks(message.content, { homeDir: homedir() }));
	} else if (role === "advisor") {
		content.push(...projectAdvisorContent(message.details, message.content));
	} else if (typeof message.content === "string") {
		content.push({ type: "text", text: shortenHomePath(message.content) });
	} else if (Array.isArray(message.content)) {
		for (const block of message.content) {
			try {
				const mapped = mapContentBlock(block, `tool:${entry.id}:${content.length}`);
				if (mapped !== undefined) content.push(mapped);
			} catch {
				content.push({
					type: "text",
					text: "",
					truncated: true,
					omissions: { text: { state: "unavailable", reason: "unsupported" } },
				});
			}
		}
	}
	if (content.length === 0) return undefined;
	return {
		kind: "message",
		itemId: entry.id,
		parentId: entry.parentId,
		createdAt,
		role,
		content,
		...messageOrigin(message),
		...(message.excludeFromContext === true ? { excludeFromContext: true } : {}),
	};
}

function mapCompactionEntry(entry: SessionEntry & { type: "compaction" }): ConversationItem | undefined {
	if (typeof entry.summary !== "string" || entry.summary.trim().length === 0) return undefined;
	const summary = sanitizePublicText(entry.summary, CONVERSATION_LIMITS.COMPACTION_SUMMARY_MAX_BYTES);
	const item: ConversationItem = {
		kind: "compaction",
		...compactionMetadata(entry.method),
		itemId: entry.id,
		parentId: entry.parentId,
		createdAt:
			typeof entry.timestamp === "string" && entry.timestamp.length > 0
				? entry.timestamp
				: new Date(0).toISOString(),
		summary: summary.text.length > 0 ? summary.text : " ",
	};
	if (typeof entry.shortSummary === "string") {
		const shortSummary = sanitizePublicText(entry.shortSummary, CONVERSATION_LIMITS.COMPACTION_SUMMARY_MAX_BYTES);
		if (shortSummary.text.length > 0) item.shortSummary = shortSummary.text;
	}
	if (typeof entry.warning === "string") {
		const warning = sanitizePublicText(entry.warning, CONVERSATION_LIMITS.COMPACTION_SUMMARY_MAX_BYTES);
		if (warning.text.length > 0) item.warning = warning.text;
	}
	return item;
}

function projectEntry({ entry, role }: IndexedConversationItem): ConversationItem | undefined {
	if (entry.type === "custom") return projectLiveNotice(entry, sanitizePublicText);
	if (entry.type === "custom_message") {
		if (
			entry.customType === IDLE_COMPACTION_MARKER_MESSAGE_TYPE &&
			isIdleCompactionMarkerInfo(entry.details) &&
			typeof entry.content === "string"
		)
			return {
				kind: "compaction",
				itemId: entry.id,
				parentId: entry.parentId,
				createdAt: entry.timestamp,
				summary: sanitizePublicText(entry.content, 2048).text,
				...compactionMetadata(entry.details.method, entry.details.trigger === "cold-resume"),
			};
		const blocks = typeof entry.content === "string" ? [{ type: "text", text: entry.content }] : entry.content;
		const content =
			role === "advisor"
				? projectAdvisorContent(entry.details, entry.content)
				: blocks.flatMap(block => {
						const mapped = mapContentBlock(block, `extension:${entry.id}`);
						return mapped ? [mapped] : [];
					});
		return {
			kind: "message",
			itemId: entry.id,
			parentId: entry.parentId,
			createdAt: entry.timestamp,
			role: role!,
			content,
			...(entry.excludeFromContext ? { excludeFromContext: true } : {}),
			...messageOrigin(entry),
		};
	}
	if (entry.type === "message") return mapMessageEntry(entry, role!);
	if (entry.type === "compaction") return mapCompactionEntry(entry);
	if (entry.type === "reset_boundary") {
		return {
			kind: "resetBoundary",
			itemId: entry.id,
			parentId: entry.parentId,
			createdAt: entry.timestamp,
		};
	}
	return undefined;
}

function indexConversationEntry(entry: SessionEntry): IndexedConversationItem | undefined {
	const toolCallIds: string[] = [];
	let kind: ConversationItem["kind"];
	let role: ConversationRole | undefined;
	if (entry.type === "message" || entry.type === "custom_message") {
		const message = entry.type === "message" ? (asRecord(entry.message) ?? {}) : { ...entry, role: "custom" };
		if (isHarnessInjectedUserMessage(message)) return undefined;
		const execution = isExecutionMessageRole(message.role);
		role = execution ? "extension" : publicConversationRole(message.role, message);
		if (role === undefined) return undefined;
		const content = message.content;
		let count = execution ? 1 : 0;
		if (role === "advisor") {
			if (hasAdvisorContent(message.details, message.content)) count = 1;
		} else if (typeof content === "string") {
			count = 1;
		} else if (Array.isArray(content)) {
			for (const block of content) {
				const record = asRecord(block);
				if (record === undefined) continue;
				if (record.type === "toolCall" && typeof record.id === "string" && typeof record.name === "string") {
					// Match mapMessageEntry's count of *mapped* blocks, not the raw array index.
					const fallback = entry.type === "message" ? `tool:${entry.id}:${count}` : `extension:${entry.id}`;
					toolCallIds.push(record.id || fallback);
				} else if (
					!(record.type === "text" && typeof record.text === "string") &&
					!(record.type === "thinking" && typeof record.thinking === "string") &&
					record.type !== "image"
				) {
					continue;
				}
				count++;
			}
		}
		if (count === 0) return undefined;
		kind = "message";
	} else if (
		entry.type === "custom" &&
		(entry.customType === "live-transcript" ||
			(entry.customType === "live-call" && asRecord(entry.data)?.event === "usage"))
	) {
		kind = "message";
		role = "extension";
	} else if (entry.type === "compaction") {
		if (typeof entry.summary !== "string" || entry.summary.trim().length === 0) return undefined;
		kind = "compaction";
	} else if (entry.type === "reset_boundary") {
		kind = "resetBoundary";
	} else {
		return undefined;
	}
	return { entry, itemId: entry.id, kind, role, toolCallIds, toolResults: [] };
}

/** Native message_end is published before its queued append. Include its already-reserved identity once. */
export function completedMessageBranchNav(manager: SessionManager, itemId: string, message: AgentMessage) {
	const entries = manager.getEntries();
	if (!manager.getEntry(itemId))
		entries.push({
			type: "message",
			id: itemId,
			parentId: manager.getLeafId(),
			timestamp: new Date(message.timestamp).toISOString(),
			message,
		});
	return projectRuntimeBranchNavigation(entries, itemId).branches.get(itemId);
}

/** Same visible-content tree as cold Host archives; bookkeeping can never create a sibling or leaf. */
export function projectRuntimeBranchNavigation(
	entries: readonly SessionEntry[],
	leafId: string | null,
): {
	branches: Map<string, { index: number; total: number; siblingLeaves: readonly string[] }>;
	rootBranchNav?: { total: number; latestLeafId: string };
} {
	const all = new Map(entries.map(entry => [entry.id, entry]));
	const order = new Map(entries.map((entry, index) => [entry.id, index]));
	const content = new Set(
		entries
			.filter(entry => {
				if (entry.type === "message" && entry.message.role === "toolResult") return true;
				try {
					return indexConversationEntry(entry) !== undefined;
				} catch {
					return false;
				}
			})
			.map(entry => entry.id),
	);
	const effective = new Map<string, string | null>();
	const nearest = (id: string | null): string | null => {
		const walked: string[] = [];
		const seen = new Set<string>();
		while (id !== null && !content.has(id)) {
			if (effective.has(id)) {
				id = effective.get(id)!;
				break;
			}
			if (seen.has(id)) {
				id = null;
				break;
			}
			seen.add(id);
			walked.push(id);
			id = all.get(id)?.parentId ?? null;
		}
		for (const step of walked) effective.set(step, id);
		return id;
	};
	const compare = (a: string, b: string): number =>
		(Date.parse(all.get(a)!.timestamp) || 0) - (Date.parse(all.get(b)!.timestamp) || 0) ||
		order.get(a)! - order.get(b)!;
	const children = new Map<string | null, string[]>();
	for (const id of content) {
		const parent = nearest(all.get(id)!.parentId);
		const siblings = children.get(parent) ?? [];
		siblings.push(id);
		children.set(parent, siblings);
	}
	for (const siblings of children.values()) siblings.sort(compare);
	const latest = new Map<string, string>();
	// Iterative post-order keeps long conversations off the JS call stack.
	const pending: Array<[string, boolean]> = [...content].map(id => [id, false]);
	const visiting = new Set<string>();
	while (pending.length) {
		const [id, done] = pending.pop()!;
		if (latest.has(id)) continue;
		const descendants = children.get(id) ?? [];
		if (!done && !visiting.has(id)) {
			visiting.add(id);
			pending.push([id, true]);
			for (const child of descendants) if (!visiting.has(child)) pending.push([child, false]);
			continue;
		}
		const leaves = descendants
			.map(child => latest.get(child))
			.filter((child): child is string => child !== undefined);
		latest.set(id, leaves.length ? leaves.reduce((a, b) => (compare(a, b) > 0 ? a : b)) : id);
	}
	const branches = new Map<string, { index: number; total: number; siblingLeaves: readonly string[] }>();
	for (const siblings of children.values())
		if (siblings.length > 1) {
			const siblingLeaves = siblings.map(id => latest.get(id)!);
			siblings.forEach((id, index) => branches.set(id, { index: index + 1, total: siblings.length, siblingLeaves }));
		}
	const roots = children.get(null) ?? [];
	return {
		branches,
		...(nearest(leafId) === null && roots.length
			? {
					rootBranchNav: {
						total: roots.length,
						latestLeafId: roots.map(id => latest.get(id)!).reduce((a, b) => (compare(a, b) > 0 ? a : b)),
					},
				}
			: {}),
	};
}

/** Index identities and result ownership without cleaning or expanding any message bodies. */
function indexConversationBranch(
	entries: readonly SessionEntry[],
	history = indexToolHistory(entries),
): IndexedConversationItem[] {
	const items: IndexedConversationItem[] = [];
	const toolOwners = new Map<string, IndexedConversationItem>();
	const itemOwners = new Map<string, IndexedConversationItem>();
	for (const entry of entries) {
		let item: IndexedConversationItem | undefined;
		if (
			entry.type === "custom_message" &&
			entry.customType === IDLE_COMPACTION_MARKER_MESSAGE_TYPE &&
			isIdleCompactionMarkerInfo(entry.details) &&
			entry.parentId &&
			itemOwners.get(entry.parentId)?.kind === "compaction"
		)
			continue;
		const message = entry.type === "message" ? asRecord(entry.message) : undefined;
		if (entry.type === "message" && message?.role === "toolResult") {
			const rawId = typeof message.toolCallId === "string" ? message.toolCallId : "";
			let toolCallId = rawId || `tool:${entry.id}`;
			const matched = history.byResult.get(entry.id);
			let owner = matched ? itemOwners.get(matched.itemId) : toolOwners.get(toolCallId);
			if (!owner && ((matched && matched.itemId !== entry.id) || message.executionId || message.messageId)) continue;
			if (owner === undefined && rawId.length === 0 && entry.parentId !== null) {
				const parent = itemOwners.get(entry.parentId);
				const call = parent?.toolCallIds.findLast(
					id => !parent.toolResults.some(result => result.toolCallId === id),
				);
				if (call !== undefined) {
					owner = parent;
					toolCallId = call;
				}
			}
			if (owner !== undefined) {
				if (!owner.toolResults.some(result => result.toolCallId === toolCallId)) {
					owner.toolResults.push({ entry, toolCallId });
				}
				continue;
			}
			// Orphans keep their own chronological row; their synthetic call is already paired.
			item = { entry, itemId: entry.id, kind: "message", role: "assistant", toolCallIds: [], toolResults: [] };
		} else {
			try {
				item = indexConversationEntry(entry);
			} catch {
				// A malformed entry is not allowed to create an empty public row.
			}
		}
		if (item === undefined) continue;
		items.push(item);
		if (!itemOwners.has(item.itemId)) itemOwners.set(item.itemId, item);
		for (const id of item.toolCallIds) toolOwners.set(id, item);
	}
	return items;
}

function projectToolResult(
	entry: ToolResultEntry,
	itemId: string,
	owner?: NativeToolOwner,
	resolveToolResult?: StudioToolResultResolver,
): Extract<ConversationContentBlock, { type: "toolResult" }> {
	const message = asRecord(entry.message) ?? {};
	const args = owner && projectConversationJson(owner.call.arguments, homedir()).value;
	const original = projectToolResultCore(message, "tool:" + entry.id, {
		...runtimeMediaOptions,
		args,
		toolName: typeof owner?.call.name === "string" ? owner.call.name : undefined,
	});
	const job = nativeJobId(message);
	const live = job ? resolveToolResult?.(original.toolCallId, itemId, job) : undefined;
	const candidate = live && asRecord(asRecord(live.data)?.async)?.jobId === job ? live : undefined;
	const recorded =
		owner?.final &&
		projectToolResultCore(owner.final, original.toolCallId, {
			...runtimeMediaOptions,
			toolName: original.toolName,
			args,
		});
	const result = recorded ?? candidate ?? original;
	const fallback =
		result.output === undefined &&
		original.output !== undefined &&
		!result.omissions?.output &&
		result.toolProjection !== "mcp-summary" &&
		(!result.toolProjection || result.toolProjection === original.toolProjection)
			? { output: original.output }
			: {};
	return normalizePendingAsyncJob({ ...result, ...fallback, messageId: itemId }, !!recorded, !!candidate);
}

function projectConversationWindow(
	window: readonly IndexedConversationItem[],
	entries: readonly SessionEntry[],
	resolveToolResult?: StudioToolResultResolver,
	sessionId = "",
	allEntries: readonly SessionEntry[] = entries,
): ConversationItem[] {
	const items: ConversationItem[] = [];
	const history = indexToolHistory(allEntries);
	const summaries = stepSummariesFromUsage(entries, allEntries, text => text);
	const markers = new Map(
		entries.flatMap(entry =>
			entry.type === "custom_message" &&
			entry.customType === IDLE_COMPACTION_MARKER_MESSAGE_TYPE &&
			isIdleCompactionMarkerInfo(entry.details)
				? [[entry.parentId, entry.details] as const]
				: [],
		),
	);
	const modelMentions = readModelMentions(entries);
	const mentions = new Map(modelMentions.map(mention => [mention.agent, mention.selector]));
	const resolver = buildWireReferenceResolver(
		entries.flatMap(entry => (entry.type === "message" ? [entry.message] : [])),
		modelMentions,
	);
	for (const indexed of window) {
		const { entry } = indexed;
		if (entry.type === "message" && asRecord(entry.message)?.role === "toolResult") {
			const mapped = projectToolResult(entry, entry.id, history.byResult.get(entry.id), resolveToolResult);
			items.push({
				kind: "message",
				itemId: entry.id,
				parentId: entry.parentId,
				createdAt: typeof entry.timestamp === "string" ? entry.timestamp : new Date(0).toISOString(),
				role: "assistant",
				content: [{ type: "toolCall", toolCallId: mapped.toolCallId, toolName: mapped.toolName ?? "tool" }, mapped],
			});
			continue;
		}
		let item: ConversationItem | undefined;
		try {
			item = projectEntry(indexed);
			if (item === undefined || (item.kind === "message" && item.content.length === 0)) continue;
			if (item.kind === "message" && item.role === "user") {
				item = {
					...item,
					content: item.content.map(block =>
						block.type === "text"
							? { ...block, text: expandModelMentionTags(block.text, agent => mentions.get(agent)) }
							: block,
					),
				};
			}
		} catch {
			continue;
		}
		if (item.kind === "compaction") {
			const marker = markers.get(item.itemId);
			if (marker) Object.assign(item, compactionMetadata(marker.method, marker.trigger === "cold-resume"));
		}
		if (item.kind === "message" && entry.type === "message" && entry.message.role === "assistant") {
			item.requestUsage = projectRequestUsage(entry.message);
			const latency = turnLatencyFromMessage(entry.message);
			if (latency) item.turnLatency = latency;
			const caption = summaries.get(entry.message.timestamp);
			if (caption) item.stepSummary = sanitizePublicText(caption, 1024).text;
		}
		if (item.kind === "message" && indexed.toolCallIds.length) {
			const calls = item.content.filter(block => block.type === "toolCall");
			for (const [i, rawId] of indexed.toolCallIds.entries()) {
				const owner = history.owners.get(toolOwnerKey(item.itemId, rawId));
				const call = calls[i];
				if (
					call &&
					owner?.argumentsVerbatim &&
					call.arguments !== undefined &&
					Bun.deepEquals(owner.call.arguments, call.arguments, true)
				)
					call.argumentsVerbatim = true;
			}
		}
		if (item.kind === "message" && indexed.toolResults.length > 0) {
			item = {
				...item,
				content: [
					...item.content,
					...indexed.toolResults.map(result => ({
						...projectToolResult(
							result.entry,
							indexed.itemId,
							history.byResult.get(result.entry.id),
							resolveToolResult,
						),
						toolCallId: publicToolCallId(result.toolCallId, "tool:" + result.entry.id).id,
					})),
				],
			};
		}
		if (item.kind === "message" && !item.liveNotice) {
			const authored =
				entry.type === "message" && entry.message.role === "user" ? entry.message.richText : undefined;
			item = {
				...item,
				...(entry.type === "message" &&
					entry.message.role === "user" &&
					entry.message.submissionSessionId === sessionId &&
					entry.message.clientSubmissionId && { clientSubmissionId: entry.message.clientSubmissionId }),
				...projectBodyAtoms(
					item.content.flatMap(block => (block.type === "text" ? [block.text] : [])).join("\n"),
					sessionId,
					resolver,
					authored,
				),
			};
		}
		items.push(item);
	}
	return items;
}

export function projectConversationBranch(
	entries: readonly SessionEntry[],
	resolveToolResult?: StudioToolResultResolver,
): ConversationItem[] {
	return projectConversationWindow(indexConversationBranch(entries), entries, resolveToolResult);
}

export type ConversationTranscriptSource = ProjectionScope & {
	projections?: DeferredProjectionStore;
	reviewDocument?: StudioSessionTranscriptContext["reviewDocument"];
	toolResult?: StudioToolResultResolver;
	branchLeafId: string;
	branch: readonly SessionEntry[];
	entries?: readonly SessionEntry[];
};

function encodeConversationCursor(fields: CursorFields, secret: Buffer): string {
	const payload = JSON.stringify({
		ns: CONVERSATION_CURSOR_NAMESPACE,
		v: CONVERSATION_CURSOR_SCHEMA_VERSION,
		sessionId: fields.sessionId,
		runtimeEpoch: fields.runtimeEpoch,
		branchLeafId: fields.branchLeafId,
		boundary: fields.boundary,
		direction: CONVERSATION_CURSOR_DIRECTION,
	});
	const token = `${payload}\n${signConversationCursor(payload, secret)}`;
	const cursor = Buffer.from(token, "utf8").toString("base64url");
	if (cursor.length === 0 || cursor.length > CONVERSATION_LIMITS.CURSOR_MAX_CHARS) {
		throw new StudioSessionTranscriptError("INVALID_ARGUMENT", "Transcript cursor exceeds the protocol limit");
	}
	return cursor;
}

function signConversationCursor(payload: string, secret: Buffer): string {
	return createHmac("sha256", secret).update(payload).digest("base64url");
}

function decodeConversationCursor(cursor: string, secret: Buffer): CursorFields {
	if (cursor.length === 0 || cursor.length > CONVERSATION_LIMITS.CURSOR_MAX_CHARS) {
		throw new StudioSessionTranscriptError("INVALID_ARGUMENT", "Malformed transcript cursor");
	}
	let decoded: string;
	try {
		decoded = Buffer.from(cursor, "base64url").toString("utf8");
	} catch {
		throw new StudioSessionTranscriptError("INVALID_ARGUMENT", "Malformed transcript cursor");
	}
	const separator = decoded.lastIndexOf("\n");
	if (separator <= 0 || separator === decoded.length - 1) {
		throw new StudioSessionTranscriptError("INVALID_ARGUMENT", "Malformed transcript cursor");
	}
	const payload = decoded.slice(0, separator);
	const signature = decoded.slice(separator + 1);
	const expected = signConversationCursor(payload, secret);
	const actual = Buffer.from(signature);
	const wanted = Buffer.from(expected);
	if (!(actual.length === wanted.length && actual.length > 0 && timingSafeEqual(actual, wanted))) {
		throw new StudioSessionTranscriptError("INVALID_ARGUMENT", "Malformed transcript cursor");
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(payload);
	} catch {
		throw new StudioSessionTranscriptError("INVALID_ARGUMENT", "Malformed transcript cursor");
	}
	const record = asRecord(parsed);
	if (
		record === undefined ||
		record.ns !== CONVERSATION_CURSOR_NAMESPACE ||
		record.v !== CONVERSATION_CURSOR_SCHEMA_VERSION ||
		record.direction !== CONVERSATION_CURSOR_DIRECTION ||
		typeof record.sessionId !== "string" ||
		record.sessionId.length === 0 ||
		!Number.isSafeInteger(record.runtimeEpoch) ||
		(record.runtimeEpoch as number) <= 0 ||
		typeof record.branchLeafId !== "string" ||
		typeof record.boundary !== "string"
	) {
		throw new StudioSessionTranscriptError("INVALID_ARGUMENT", "Malformed transcript cursor");
	}
	return {
		sessionId: record.sessionId,
		runtimeEpoch: record.runtimeEpoch as number,
		branchLeafId: record.branchLeafId,
		boundary: record.boundary,
	};
}

/** Select a structural window before projecting bodies, with the live session's signed cursor rules. */
export function readConversationTranscriptPage(
	source: ConversationTranscriptSource,
	args: { cursor?: string; limit?: number; contentCursor?: TranscriptContentCursor } = {},
	secret: Buffer,
): ConversationTranscriptPage {
	if (source.sessionId.length === 0) {
		throw new StudioSessionTranscriptError("COMMAND_BLOCKED", "Runtime has no active session");
	}
	if (!Number.isSafeInteger(source.runtimeEpoch) || source.runtimeEpoch <= 0) {
		throw new StudioSessionTranscriptError("INVALID_ARGUMENT", "Invalid runtime epoch");
	}
	let limit: number = CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_DEFAULT;
	if (args.limit !== undefined) {
		try {
			limit = parseSessionTranscriptReadLimit(args.limit);
		} catch {
			throw new StudioSessionTranscriptError("INVALID_ARGUMENT", "Invalid transcript limit");
		}
	}
	const publicItems = indexConversationBranch(source.branch);
	let endExclusive = publicItems.length;
	if (args.cursor !== undefined) {
		const cursor = decodeConversationCursor(args.cursor, secret);
		if (
			cursor.sessionId !== source.sessionId ||
			cursor.runtimeEpoch !== source.runtimeEpoch ||
			cursor.branchLeafId !== source.branchLeafId
		) {
			throw new StudioSessionTranscriptError("CURSOR_STALE", "Transcript cursor does not match the active branch");
		}
		if (cursor.boundary.length === 0) {
			endExclusive = 0;
		} else {
			const index = publicItems.findIndex(item => item.itemId === cursor.boundary);
			if (index < 0) {
				throw new StudioSessionTranscriptError(
					"CURSOR_STALE",
					"Transcript cursor boundary is not on the active branch",
				);
			}
			endExclusive = index;
		}
	}
	const cursor = parseContentCursor(args.contentCursor, args.cursor);
	const authority = source.projections?.authority(source) ?? runtimeAuthority(source, secret);
	const start = cursor
		? publicItems.findIndex(item => item.itemId === cursor.itemId)
		: transcriptPageStart(publicItems, endExclusive, limit);
	const selected = start < 0 ? [] : publicItems.slice(start, cursor ? start + 1 : endExclusive);
	const items = projectConversationWindow(
		selected,
		source.branch,
		source.toolResult,
		source.sessionId,
		source.entries ?? source.branch,
	);
	if (cursor && !items.length) {
		const pending = source.projections?.pendingItem(source, cursor.itemId, id =>
			source.branch.some(entry => entry.id === id),
		);
		if (pending) items.push(pending);
	}
	if (cursor && !matchesContentCursor(items[0], cursor, authority)) throw staleBlock("branch_changed");
	const navigation = projectRuntimeBranchNavigation(source.entries ?? source.branch, source.branchLeafId || null);
	const rows = items.map(item =>
		item.kind === "message" && navigation.branches.has(item.itemId)
			? { ...item, branchNav: navigation.branches.get(item.itemId)! }
			: item,
	);
	const base = { sessionId: source.sessionId, runtimeEpoch: source.runtimeEpoch, branchLeafId: source.branchLeafId };
	const headCursor = encodeConversationCursor({ ...base, boundary: publicItems.at(-1)?.itemId ?? "" }, secret);
	const page = fitTranscriptFrame(
		rows,
		(content, trimmed): ConversationTranscriptPage => {
			const hasMoreBefore = !cursor && (trimmed || start > 0);
			return {
				...base,
				branchLeafId: source.branchLeafId || null,
				items: content,
				headCursor,
				hasMoreBefore,
				...(navigation.rootBranchNav && { rootBranchNav: navigation.rootBranchNav }),
				...(hasMoreBefore &&
					content[0] && {
						olderCursor: encodeConversationCursor({ ...base, boundary: content[0].itemId }, secret),
					}),
			};
		},
		authority,
		cursor?.blockIndex,
	);
	if (!page) throw new StudioSessionTranscriptError("COMMAND_BLOCKED", "Transcript identity exceeds frame budget");
	return page;
}

/** Only the public projection of an entry on this branch can be addressed. */
/** Reconstruct from the persisted branch only. No live resolver or pending
 * store is allowed to supply the evidence for its own eviction. */
export function durableProjection(
	scope: ProjectionScope,
	store: DeferredProjectionStore,
	branch: readonly SessionEntry[],
	entries: readonly SessionEntry[] = branch,
): DurableProjection {
	const authority = store.authority(scope);
	const index = new Map(indexConversationBranch(branch).map(item => [item.itemId, item]));
	const projected = new Map<string, ConversationItem | undefined>();
	return ({ itemId, location, ref, jobId, jobState }) => {
		const indexed = index.get(itemId);
		if (!indexed) return false;
		if (!location) return true;
		if (!projected.has(itemId)) {
			projected.set(itemId, projectConversationWindow([indexed], branch, undefined, scope.sessionId, entries)[0]);
		}
		const item = projected.get(itemId);
		if (item?.kind !== "message") return false;
		if (location.toolCallId && location.part !== "arguments") {
			const block = item.content.find(b => b.type === "toolResult" && b.toolCallId === location.toolCallId);
			if (block?.type !== "toolResult") return false;
			const job = asRecord(asRecord(block.data)?.async);
			if (job?.jobId !== jobId || (job?.state !== jobState && !(job?.state === "unknown" && jobState === "running")))
				return false;
		}
		const field = locatePublicField(item, location);
		if (!ref || !field) return !ref && !field;
		return (
			authority.reference(field.location, field.text).version === ref.version &&
			field.evidence.toolProjection === ref.toolProjection &&
			(!ref.argumentsVerbatim || field.evidence.argumentsVerbatim === true)
		);
	};
}

function publicBlockSlice(ref: DeferredContentRef, text: string, input: SessionTranscriptReadBlockInput) {
	const page = readBlockSlice(ref, Buffer.from(text), input);
	if (!page) throw new StudioSessionTranscriptError("INVALID_ARGUMENT", "Invalid block offset");
	return page;
}

export function readConversationTranscriptBlock(
	source: ConversationTranscriptSource,
	input: SessionTranscriptReadBlockInput,
	secret: Buffer,
): SessionTranscriptReadBlockResult {
	if (
		input.sessionId !== (source.parentSessionId ?? source.sessionId) ||
		input.agentId !== source.agentId ||
		(input.childSessionId !== undefined && input.childSessionId !== source.sessionId)
	) {
		throw new StudioSessionTranscriptError("INVALID_ARGUMENT", "Transcript scope does not match");
	}
	const authority = source.projections?.authority(source) ?? runtimeAuthority(source, secret);
	const at = input.relocate ?? authority.resolve(input.ref, input.version);
	if (!at) throw staleBlock("source_switched");
	// A review is ephemeral: only its current signed handle may read it. No
	// relocation by item ID can turn an old submission into an editable draft.
	const document = input.ref && at.part === "text" ? source.reviewDocument?.() : undefined;
	if (document && document.ref.ref === input.ref) return publicBlockSlice(document.ref, document.text, input);
	const onBranch = (id: string) => source.branch.some(entry => entry.id === id);
	const indexed = indexConversationBranch(source.branch).find(entry => entry.itemId === at.itemId);
	const item = indexed
		? projectConversationWindow(
				[indexed],
				source.branch,
				source.toolResult,
				source.sessionId,
				source.entries ?? source.branch,
			)[0]
		: source.projections?.pendingItem(source, at.itemId, onBranch);
	const field = item?.kind === "message" ? locatePublicField(item, at) : undefined;
	const ref = field && { ...authority.reference(field.location, field.text), ...field.evidence };
	const buffered = source.projections?.read(source, at, input, onBranch, ref?.version);
	if (buffered) return buffered;
	if (!field || !ref) {
		if (input.ref && !indexed) throw staleBlock("branch_changed");
		throw blockUnavailable();
	}
	if (input.version !== undefined && input.version !== ref.version) throw staleBlock("ref_version_mismatch");
	return publicBlockSlice(ref, field.text, input);
}

/** Signed opaque cursor for the active session branch. Independent of agent.transcript.read. */
export class StudioSessionTranscriptService {
	readonly #context: () => StudioSessionTranscriptContext;
	readonly #cursorSecret: Buffer;

	constructor(context: () => StudioSessionTranscriptContext, cursorSecret: Buffer = randomBytes(32)) {
		this.#context = context;
		this.#cursorSecret = cursorSecret;
	}

	headCursor(): string {
		const snapshot = this.#snapshot(false);
		const publicItems = indexConversationBranch(snapshot.branch);
		return encodeConversationCursor(
			{
				sessionId: snapshot.sessionId,
				runtimeEpoch: snapshot.runtimeEpoch,
				branchLeafId: snapshot.branchLeafId,
				boundary: publicItems.at(-1)?.itemId ?? "",
			},
			this.#cursorSecret,
		);
	}

	read(
		args: { cursor?: string; limit?: number; contentCursor?: TranscriptContentCursor } = {},
	): ConversationTranscriptPage {
		return readConversationTranscriptPage(this.#snapshot(true), args, this.#cursorSecret);
	}

	readBlock(input: SessionTranscriptReadBlockInput): SessionTranscriptReadBlockResult {
		return readConversationTranscriptBlock(this.#snapshot(true), input, this.#cursorSecret);
	}

	#snapshot(requireSession: boolean): ConversationTranscriptSource {
		const context = this.#context();
		const sessionManager = context.sessionManager;
		const sessionId = sessionManager?.getSessionId?.() || context.sessionId;
		if (requireSession && (sessionManager === undefined || sessionManager === null || sessionId.length === 0)) {
			throw new StudioSessionTranscriptError("COMMAND_BLOCKED", "Runtime has no active session");
		}
		if (sessionId.length === 0) {
			throw new StudioSessionTranscriptError("COMMAND_BLOCKED", "Runtime has no active session");
		}
		if (!Number.isSafeInteger(context.runtimeEpoch) || context.runtimeEpoch <= 0) {
			throw new StudioSessionTranscriptError("INVALID_ARGUMENT", "Invalid runtime epoch");
		}
		const branch =
			sessionManager !== undefined && sessionManager !== null && typeof sessionManager.getBranch === "function"
				? sessionManager.getBranch()
				: [];
		const leafId =
			sessionManager !== undefined && sessionManager !== null && typeof sessionManager.getLeafId === "function"
				? (sessionManager.getLeafId() ?? "")
				: "";
		return {
			runtimeEpoch: context.runtimeEpoch,
			...(context.projections && { projections: context.projections }),
			...(context.reviewDocument && { reviewDocument: context.reviewDocument }),
			...(context.toolResult ? { toolResult: context.toolResult } : {}),
			sessionId,
			branchLeafId: leafId,
			branch,
			entries: sessionManager?.getEntries?.() ?? branch,
		};
	}
}
