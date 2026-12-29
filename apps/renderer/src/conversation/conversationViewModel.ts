import { fieldLocation, type ContentPart, type TranscriptContentCursor } from "@omp-studio/studio-protocol";
import type { OmittedField } from "../content/blockReader";
import type {
  ConversationCompactionItem,
  ConversationContentBlock,
  ConversationItem,
  ConversationMessageError,
  ConversationMessageItem,
  ConversationResetBoundaryItem,
  JsonValue,
  OpaqueCursor,
} from "@omp-studio/client-contract";
import type { ToolOutputGap, ToolProjection, WorkTapeDetails, ConversationToolImage, StreamingAskPreview, StreamingToolArgsPreview, TurnLatencyMeta, ConversationBranchNav, ConversationRootBranchNav, ConversationAtomReferences, RichTextPart } from "@omp-studio/studio-protocol";
import type { ComposerDoc } from "../composer/types";
import type { ConversationIdentity } from "./conversationHost";
import type { UserMessageThumb, UserThumbMap } from "./userMessageThumbs";

/** Latest MCP progress notification of a running call. */
export type ToolProgress = { readonly progress: number; readonly total?: number; readonly message?: string };
export type ToolStatus = "queued" | "running" | "succeeded" | "failed" | "aborted" | "missing";
export type LiveBlock = { readonly blockId: string; readonly blockType: "text" | "thinking"; readonly text: string; readonly titles?: true; readonly truncated?: boolean };
export type LiveMessage = { readonly messageId: string; readonly turnId: string; readonly role: ConversationMessageItem["role"]; readonly createdAt: string; readonly blocks: readonly LiveBlock[]; readonly aborted: boolean };
type LiveOutput = {
  readonly argumentSanitization?: import("@omp-studio/studio-protocol").FieldSanitizationNote | undefined;
  readonly toolProjection?: ToolProjection | undefined;
  readonly argumentsVerbatim?: true | undefined;
  readonly outputGap?: ToolOutputGap | undefined;
  readonly metadataTruncated?: true | undefined;
  readonly jobId?: string | undefined;
  readonly startedAt?: string;
  readonly workTape?: WorkTapeDetails | undefined;
  readonly askPreview?: StreamingAskPreview;
  readonly argsPreview?: StreamingToolArgsPreview | undefined;
  readonly images?: readonly ConversationToolImage[];
};
export type LiveTool = LiveOutput & { readonly invocationOrder?: number; readonly parentToolCallId?: string; readonly presentation?: "reply" | undefined; readonly replies?: readonly string[] | undefined; readonly toolCallId: string; readonly messageId: string; readonly turnId: string; readonly toolName: string; readonly arguments?: JsonValue; readonly output?: string; readonly truncated?: boolean; readonly result?: Extract<ConversationContentBlock, { type: "toolResult" }>; readonly status: ToolStatus; readonly progress?: ToolProgress };
export type PendingUser = { readonly requestId: string; readonly text: string; readonly draft: string; readonly status: "pending" | "failed"; readonly sessionId?: string; readonly error?: string; readonly doc?: ComposerDoc };
export type ConversationNotice = { readonly id: string; readonly level: "info" | "warning" | "error"; readonly message: string; readonly source?: string };
export type ConversationReplayReason = "replay-limit" | "missing-tool-frame" | "resync-failed";
export type ConversationReplayState =
  | { readonly mode: "limited"; readonly reason: ConversationReplayReason; readonly detail?: string }
  | { readonly mode: "resync-failed"; readonly reason: ConversationReplayReason; readonly detail?: string }
  | { readonly mode: "saved-history"; readonly reason?: ConversationReplayReason; readonly detail?: string };
export type HydrateStatus = "idle" | "loading" | "ready" | "error" | "resyncing" | "unavailable";
export type ConversationState = {
  readonly generation: number; readonly identity: ConversationIdentity | null; readonly items: readonly ConversationItem[];
  readonly liveMessages: { readonly [messageId: string]: LiveMessage }; readonly liveTools: { readonly [ownerKey: string]: LiveTool }; readonly liveOrder: readonly string[];
  readonly olderCursor?: OpaqueCursor; readonly headCursor?: OpaqueCursor; readonly hasMoreBefore: boolean; readonly hydrateStatus: HydrateStatus;
  readonly unavailableReason?: string; readonly error?: { readonly code: string; readonly message: string }; readonly notices: readonly ConversationNotice[];
  readonly pendingUsers: readonly PendingUser[]; readonly lastEventSeq?: number; readonly resyncRequired: boolean;
  readonly replayState?: ConversationReplayState;
  /** 上一轮停在中止上（`turn.aborted`）。行状态常被 `message.completed` 提前退化成
   *  `completed`，所以「还能继续」要另存一个会话级闩锁。 */
  readonly lastTurnInterrupted: boolean;
  readonly rootBranchNav?: ConversationRootBranchNav;
  readonly userDisplays: { readonly [itemId: string]: ComposerDoc }; readonly userThumbs: UserThumbMap; readonly openTurnItems: { readonly [itemId: string]: string };
  readonly restoringThumbs?: ReadonlySet<string>;
  readonly compacting?: { readonly action: string }; readonly messageErrors?: { readonly [messageId: string]: ConversationMessageError };
};

export function classifyReplayReason(reason: string | undefined): ConversationReplayReason {
  if (reason && /missing.*tool|earlier tool frame/i.test(reason)) return "missing-tool-frame";
  if (reason && /exceeded|byte|event limit|replay/i.test(reason)) return "replay-limit";
  return "resync-failed";
}
type ContentState = { readonly omittedFields?: readonly OmittedField[]; readonly contentCursor?: TranscriptContentCursor };

/** Keep the address from the original projection, before the timeline coalesces
 * messages, tool groups or consecutive thinking blocks. */
export function omittedFields(itemId: string, block: ConversationContentBlock, index: number): OmittedField[] {
  if (!block.omissions && !block.truncated) return [];
  const legacy = block.type === "toolCall" ? "arguments" : block.type === "toolResult" ?
    block.output === undefined && block.data !== undefined ? "data" : "output" : block.type;
  const parts = block.omissions ? Object.keys(block.omissions) as ContentPart[] : [legacy] as ContentPart[];
  return parts.map(part => ({
    location: fieldLocation(itemId, block, index, part), omission: block.omissions?.[part],
    ...(part === "arguments" && block.type === "toolCall" && block.presentation === "reply" && { presentation: "reply" as const }),
    ...(part === "data" && block.type === "toolResult" && Array.isArray(jsonRecord(block.data)?.replies) && { presentation: "replies" as const }),
  }));
}

function bodyState(item: ConversationMessageItem): ContentState {
  const fields = item.content.flatMap((block, index) => block.type === "text" ? omittedFields(item.itemId, block, index) : []);
  return { ...(fields.length && { omittedFields: fields }), ...(item.contentCursor && { contentCursor: item.contentCursor }) };
}

export type ToolView = LiveOutput & ContentState & { readonly itemId?: string; readonly parentToolCallId?: string; readonly presentation?: "reply" | undefined; readonly replies?: readonly string[] | undefined; readonly toolCallId: string; readonly toolName: string; readonly arguments?: JsonValue; readonly output?: string; readonly result?: Extract<ConversationContentBlock, { type: "toolResult" }>; readonly status: ToolStatus; readonly truncated?: boolean; readonly progress?: ToolProgress };
export type AssistantSegment = ContentState & (
  | { readonly type: "text"; readonly key: string; readonly text: string; readonly atomReferences?: ConversationAtomReferences; readonly truncated?: boolean; readonly streaming?: boolean }
  | { readonly type: "thinking"; readonly key: string; readonly text: string; readonly titles?: true; readonly truncated?: boolean }
  | { readonly type: "batch"; readonly key: string; readonly tools: readonly ToolView[] });
export type TimelineRow = ContentState & (
  | { readonly type: "user"; readonly turnStartedAt?: number | null; readonly blocks?: readonly ConversationContentBlock[]; readonly historical?: boolean; readonly branchNav?: ConversationBranchNav; readonly itemId: string; readonly createdAt: string; readonly text: string; readonly turnId?: string; readonly richText?: readonly RichTextPart[]; readonly atomReferences?: ConversationAtomReferences; readonly pending?: PendingUser["status"]; readonly requestId?: string; readonly clientSubmissionId?: string; readonly error?: string; readonly doc?: ComposerDoc; readonly thumbs?: readonly UserMessageThumb[]; readonly restoringThumbs?: true }
  | { readonly type: "extension"; readonly turnStartedAt?: number | null; readonly historical?: boolean; readonly excludeFromContext?: boolean; readonly asyncNotify?: boolean; readonly forwardedBy?: "btw" | "live"; readonly liveNotice?: ConversationMessageItem["liveNotice"]; readonly itemId: string; readonly createdAt: string; readonly text: string; readonly atomReferences?: ConversationAtomReferences }
  | { readonly type: "advisor"; readonly itemId: string; readonly createdAt: string; readonly notes: readonly Extract<ConversationContentBlock, { type: "text" }>[] }
  | { readonly type: "assistant"; readonly stepSummary?: string; readonly turnLatency?: TurnLatencyMeta; readonly requestUsage?: ConversationMessageItem["requestUsage"]; readonly branchNav?: ConversationBranchNav; readonly persisted?: boolean; readonly itemId: string; readonly createdAt: string; readonly segments: readonly AssistantSegment[]; readonly status: "streaming" | "completed" | "aborted" | "error"; readonly presentation?: "process" | "reply"; readonly turnId?: string; readonly turnOpen?: boolean; readonly error?: ConversationMessageError }
  | { readonly type: "compaction"; readonly item: ConversationCompactionItem }
  | { readonly type: "compacting"; readonly action?: string }
  | { readonly type: "resetBoundary"; readonly item: ConversationResetBoundaryItem });

export const COMPACTING_ROW_ID = "compacting";
const EMPTY_MESSAGE_PROTOCOL_PLACEHOLDER = "[System: Empty message content sanitised to satisfy protocol]";

function isEmptyAssistantText(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length === 0 || trimmed === EMPTY_MESSAGE_PROTOCOL_PLACEHOLDER;
}

export function timelineRowKey(row: TimelineRow): string { return row.type === "compacting" ? COMPACTING_ROW_ID : row.type === "compaction" || row.type === "resetBoundary" ? row.item.itemId : row.itemId; }

export type TranscriptRenderItem =
  | { readonly kind: "row"; readonly index: number; readonly key: string }
  | {
      readonly kind: "assistantRun";
      readonly start: number;
      readonly end: number;
      readonly key: string;
      readonly continued: boolean;
      readonly continues: boolean;
    };

// A virtual row is a rendering unit, independent of prompt and turn boundaries.
// Count text in UTF-16 units without encoding it on the UI thread. A message
// stays atomic, including its actions and tool owners.
const RESPONSES_PER_ROW = 8;
const TEXT_PER_ROW = 64 * 1024;
export const MAX_CHAIN_ITEMS = 16;

export function transcriptRenderItems(rows: readonly TimelineRow[]): TranscriptRenderItem[] {
  const items: TranscriptRenderItem[] = [];
  for (let start = 0; start < rows.length;) {
    const row = rows[start]!;
    if (row.type !== "assistant") {
      items.push({ kind: "row", index: start, key: timelineRowKey(row) });
      start++;
      continue;
    }
    let next = start, tools = 0, text = 0;
    while (next - start < RESPONSES_PER_ROW && tools < MAX_CHAIN_ITEMS && text < TEXT_PER_ROW) {
      const member = rows[next];
      if (member?.type !== "assistant") break;
      for (const segment of member.segments) {
        if (segment.type === "batch") tools += segment.tools.length;
        else text += segment.text.length;
      }
      next++;
    }
    // Key from the first member so extending the live tail preserves its DOM.
    items.push({
      kind: "assistantRun", key: `assistant-run:${row.itemId}`, start, end: next - 1,
      continued: rows[start - 1]?.type === "assistant", continues: rows[next]?.type === "assistant",
    });
    start = next;
  }
  return items;
}

export function withCompactingRow(rows: readonly TimelineRow[], compacting: boolean, action?: string): readonly TimelineRow[] {
  if (!compacting || rows[rows.length - 1]?.type === "compacting") return rows;
  return [...rows, { type: "compacting", ...(action ? { action } : {}) }];
}

/**
 * 尾部是否正在流式产出。
 *
 * 用途是「这一帧要不要把动画和小地图测量让给流式」，所以只需要一个便宜的判定：流式行
 * 只可能出现在时间线末尾（后面最多再跟一条 compacting/边界行），从尾部看几行就够，不
 * 必扫全表 —— 这个函数在流式期间每帧都会被调用。
 */
export function tailStreaming(rows: readonly TimelineRow[]): boolean {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    // 压缩提示、顾问意见与尚未落盘的用户请求都不改变运行状态；正在运行的回合仍应
    // 获得流式预算。遇到任何其他实质行就必须停，不能固定向前猜三行——否则一条历史
    // stale streaming 行会让后续一两个完整回合仍被误判为忙碌。
    if (row.type === "compacting" || row.type === "advisor") continue;
    if (row.type === "user" && (row.pending !== undefined || row.itemId.startsWith("pending:"))) continue;
    return row.type === "assistant" && (row.status === "streaming" || row.turnOpen === true);
  }
  return false;
}

/**
 * 尾部是否停在「非完成暂停」（报错停止 / 手动中止）。
 *
 * 这是「空输入继续」的唯一行级依据，必须与 `tailStreaming` 用同一套「尾行」定义：
 * 两个判定若各扫各的，同一个尾部可能同时被当成在流式与已中断，播放键就会和停止键
 * 抢同一个位置。行状态里只有 `error` 与 `aborted` 两种中断表达，正常完成是
 * `completed`；同样只看尾部几行，因为中断只会落在时间线末尾。
 */
export function tailInterrupted(rows: readonly TimelineRow[]): boolean {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (row.type === "compacting" || row.type === "advisor") continue;
    if (row.type === "user" && (row.pending !== undefined || row.itemId.startsWith("pending:"))) continue;
    return row.type === "assistant" && (row.status === "error" || row.status === "aborted");
  }
  return false;
}

/**
 * 时间线的两级内容版本。
 *
 * `structure` 在**任何**行内容变化时前进（含工具启停 —— 见 store 的 `markRowChanged`），
 * `shape` 只在行序列/行类型变化时前进。虚拟行分组在消息边界更新，避免因为
 * 某张工具卡开始跑就对全对话重新分段，而 `turnChangeBinds` /
 * `planCreatedBinds` 确实要读工具内容，必须跟着 `structure`。
 */
type TimelineTokens = { readonly structure: object; readonly shape: object };
const timelineStructureTokens = new WeakMap<readonly TimelineRow[], TimelineTokens>();
export function tagTimelineStructure<T extends readonly TimelineRow[]>(rows: T, token: object, shape: object = token): T {
  timelineStructureTokens.set(rows, { structure: token, shape });
  return rows;
}
export function timelineStructureToken(rows: readonly TimelineRow[]): object {
  return timelineStructureTokens.get(rows)?.structure ?? rows;
}
export function timelineShapeToken(rows: readonly TimelineRow[]): object {
  return timelineStructureTokens.get(rows)?.shape ?? rows;
}
export function emptyConversationState(generation = 0): ConversationState {
  return { generation, identity: null, items: [], liveMessages: {}, liveTools: {}, liveOrder: [], hasMoreBefore: false, hydrateStatus: "idle", notices: [], pendingUsers: [], resyncRequired: false, lastTurnInterrupted: false, userDisplays: {}, userThumbs: {}, openTurnItems: {} };
}
export function resetConversation(generation: number, identity: ConversationIdentity | null, hydrateStatus: HydrateStatus, unavailableReason?: string): ConversationState {
  return { ...emptyConversationState(generation), identity, hydrateStatus, ...(unavailableReason === undefined ? {} : { unavailableReason }) };
}
export function messageText(item: ConversationMessageItem): string { return item.content.filter((block): block is Extract<ConversationContentBlock, { type: "text" }> => block.type === "text").map((block) => block.text).join("\n"); }
export function jsonRecord(value: JsonValue | undefined): { readonly [key: string]: JsonValue } | undefined { return value !== null && value !== undefined && typeof value === "object" && !Array.isArray(value) ? value as { readonly [key: string]: JsonValue } : undefined; }
export function jsonString(value: JsonValue | undefined): string | undefined { return typeof value === "string" ? value : undefined; }

function containsMcp(value: JsonValue | undefined): boolean {
  const data = jsonRecord(value);
  if (!data) return false;
  if ("mcpToolName" in data || "structuredContent" in data || "rawContent" in data) return true;
  const nested = (value: JsonValue | undefined) => {
    const dispatch = jsonRecord(value);
    return /^mcp(?:__|$)/iu.test(jsonString(dispatch?.tool) ?? "") || containsMcp(dispatch?.inner);
  };
  return nested(data.xdev) || (Array.isArray(data.toolCommands) && data.toolCommands.some(nested));
}

/** An old wrapper preview can lose every trace of the nested tool. Don't fetch
 * its body to find out whether it was safe to fetch. */
export function toolSummaryOnly(tool: ToolView): boolean {
  const projection = tool.result ? tool.result.toolProjection : tool.toolProjection;
  if (projection === "mcp-summary") return true;
  if (projection === "mcp-v1") return false;
  if (/^mcp(?:__|$)|\./iu.test(tool.toolName) || containsMcp(tool.result?.data)) return true;
  if (projection === "native-v1") return false;
  const wrapper = /^(?:bash|powershell|eval|xdev)$/iu.test(tool.toolName) ||
    /^xd:\/\//iu.test(jsonString(jsonRecord(tool.arguments)?.path) ?? "");
  return wrapper && (tool.result?.omissions?.data !== undefined ||
    (tool.result?.truncated === true && !tool.result.omissions) ||
    tool.omittedFields?.some(field => field.location.part === "data") === true);
}

type ToolCall = Extract<ConversationContentBlock, { type: "toolCall" }> & { readonly parentToolCallId?: string };
type ToolViewCache = Map<string, {
  call: ToolCall | undefined;
  result: LiveTool["result"];
  live: LiveTool | undefined;
  turnOpen: boolean;
  view: ToolView;
}>;
type RowCacheEntry = {
  readonly dependencies: readonly unknown[];
  readonly row: TimelineRow;
  readonly tools?: ToolViewCache;
  readonly identity?: ConversationIdentity | null;
  readonly generation?: number;
};
export type TimelineRowCache = Map<string, RowCacheEntry>;

function cachedRow(
  cache: TimelineRowCache, key: string, dependencies: readonly unknown[],
  create: (tools: ToolViewCache) => TimelineRow, scope?: ConversationState,
): TimelineRow {
  const previous = cache.get(key);
  const sameScope = previous && previous.identity === scope?.identity && previous.generation === scope?.generation;
  if (sameScope && previous.dependencies.length === dependencies.length &&
      previous.dependencies.every((value, index) => value === dependencies[index])) return previous.row;
  // The per-tool cache lives exactly as long as its owning message in this store.
  const tools = (sameScope && previous.tools) || new Map();
  const row = create(tools);
  cache.set(key, { dependencies, row, ...(scope && { tools, identity: scope.identity, generation: scope.generation }) });
  return row;
}
function backgroundJob(result: LiveTool["result"]) {
  return jsonRecord(jsonRecord(result?.data)?.async);
}
export function backgroundToolState(result: LiveTool["result"]): string | undefined {
  return jsonString(backgroundJob(result)?.state);
}
export function backgroundToolJobId(result: LiveTool["result"]): string | undefined {
  return jsonString(backgroundJob(result)?.jobId);
}
export function toolResultStatus(result: Extract<ConversationContentBlock, { type: "toolResult" }>): ToolStatus {
  const state = backgroundToolState(result);
  return state === "unknown" ? "missing" : state === "cancelled" ? "aborted" : state === "running" ? "running" : state === "failed" || result.isError ? "failed" : "succeeded";
}
function toolViews(
  cache: ToolViewCache, itemId: string, content: readonly ConversationContentBlock[],
  live: readonly LiveTool[], turnOpen: boolean,
): readonly ToolView[] {
  const calls = new Map<string, ToolCall | undefined>();
  const results = new Map<string, NonNullable<LiveTool["result"]>>();
  for (const block of content) {
    if (block.type === "toolCall") calls.set(block.toolCallId, block);
    if (block.type === "toolResult") results.set(block.toolCallId, block);
  }
  // Numeric IDs are enumerated numerically, so transient calls use the invocation ordinal.
  const liveById = new Map(live.map(tool => [tool.toolCallId, tool]));
  for (const tool of [...live].sort((a, b) => (a.invocationOrder ?? 0) - (b.invocationOrder ?? 0))) {
    if (!calls.has(tool.toolCallId)) calls.set(tool.toolCallId, undefined);
  }
  for (const id of cache.keys()) if (!calls.has(id)) cache.delete(id);
  const views: ToolView[] = [];
  for (const [toolCallId, call] of calls) {
    const persisted = results.get(toolCallId);
    const tool = liveById.get(toolCallId);
    const state = backgroundToolState(persisted);
    const result = state === "running" || state === "unknown" ? tool?.result ?? persisted : persisted ?? tool?.result;
    const cached = cache.get(toolCallId);
    if (cached && cached.call === call && cached.result === result && cached.live === tool && cached.turnOpen === turnOpen) {
      views.push(cached.view);
      continue;
    }
    const status = tool && (!result || ["running", "unknown"].includes(backgroundToolState(result) ?? ""))
      ? tool.status : result ? toolResultStatus(result) : turnOpen ? "running" : "missing";
    const fields = [...(call ? omittedFields(itemId, call, 0) : []), ...(result ? omittedFields(itemId, result, 0) : [])];
    const name = call?.toolName ?? tool!.toolName;
    for (const field of fields) {
      const block = field.location.part === "arguments" ? call : result;
      if (block?.toolProjection === "mcp-v1" || /^(?:bash|powershell|eval|xdev)$/iu.test(name)
        || jsonString(jsonRecord(call?.arguments)?.path)?.startsWith("xd://")) {
        field.toolProjection = block?.toolProjection;
      }
    }
    const parentToolCallId = tool?.parentToolCallId ?? call?.parentToolCallId;
    const liveProof = tool?.argumentsVerbatim && !call?.omissions?.arguments && !call?.truncated;
    const args = liveProof ? tool.arguments : call?.arguments ?? tool?.arguments;
    const projection = result?.toolProjection ?? tool?.toolProjection ?? call?.toolProjection;
    const gap = status === "running" ? tool?.outputGap : result?.outputGap;
    const view: ToolView = {
      itemId, toolCallId, toolName: name, status,
      presentation: tool?.presentation ?? call?.presentation,
      replies: tool?.replies,
      ...(projection && { toolProjection: projection }),
      ...(call?.sanitizations?.arguments && { argumentSanitization: call.sanitizations.arguments }),
      ...((liveProof || call?.argumentsVerbatim) && { argumentsVerbatim: true }),
      ...(gap && { outputGap: gap }),
      ...(tool?.metadataTruncated && { metadataTruncated: true }),
      ...(parentToolCallId && { parentToolCallId }),
      ...(fields.length && { omittedFields: fields }),
      ...(args !== undefined && { arguments: args }),
      ...(tool?.output !== undefined && { output: tool.output }),
      ...(result && { result }),
      ...((call?.truncated || tool?.truncated) && { truncated: true }),
      ...(status === "running" && tool && {
        ...(tool.startedAt && { startedAt: tool.startedAt }),
        ...(tool.workTape && { workTape: tool.workTape }),
        ...(tool.askPreview && { askPreview: tool.askPreview }),
        ...(tool.argsPreview && !result && tool.output === undefined && { argsPreview: tool.argsPreview }),
        ...(tool.images && { images: tool.images }),
        ...(tool.progress && { progress: tool.progress }),
      }),
    };
    cache.set(toolCallId, { call, result, live: tool, turnOpen, view });
    views.push(view);
  }
  return views;
}
function assistantSegments(cache: ToolViewCache, itemId: string, content: readonly ConversationContentBlock[], liveTools: readonly LiveTool[], turnOpen: boolean, streaming = false, itemAtomReferences?: ConversationAtomReferences): readonly AssistantSegment[] {
  const segments: AssistantSegment[] = [];
  const tools = toolViews(cache, itemId, content, liveTools, turnOpen), byId = new Map(tools.map(tool => [tool.toolCallId, tool]));
  const seen = new Set<string>();
  let batch: ToolView[] = [];
  const flush = () => { if (batch.length) { segments.push({ type: "batch", key: `tools-${batch.map(tool => tool.toolCallId).join("-")}`, tools: batch }); batch = []; } };
  const appendTool = (tool: ToolView) => {
    seen.add(tool.toolCallId);
    if (tool.presentation === "reply") {
      flush();
      const text = tool.status === "running" ? tool.output ?? jsonString(jsonRecord(tool.arguments)?.content) ?? "" : jsonString(jsonRecord(tool.arguments)?.content) ?? tool.output ?? "";
      if (text || tool.omittedFields?.length) segments.push({ type: "text", key: `reply-${tool.toolCallId}`, text, ...(tool.omittedFields && { omittedFields: tool.omittedFields }), ...(tool.status === "running" ? { streaming: true } : {}), ...(tool.truncated ? { truncated: true } : {}) });
      if (tool.result?.isError) { batch.push(tool); flush(); }
      return;
    }
    batch.push(tool);
    const raw = jsonRecord(tool.result?.data)?.replies;
    const persisted = Array.isArray(raw) ? raw.filter((value): value is string => typeof value === "string") : [];
    const replies = persisted.length >= (tool.replies?.length ?? 0) ? persisted : tool.replies ?? [];
    const deferred = tool.omittedFields?.filter(field => field.presentation === "replies")
      .map(field => toolSummaryOnly(tool)
        ? { ...field, omission: { state: "unavailable" as const, reason: "unsupported" as const } }
        : field);
    if (deferred?.length) {
      flush();
      segments.push({ type: "text", key: `reply-${tool.toolCallId}-0`, text: replies.join("\n\n"), omittedFields: deferred });
    } else if (replies.length) {
      flush();
      for (const [index, text] of replies.entries()) segments.push({ type: "text", key: `reply-${tool.toolCallId}-${index}`, text });
    }
  };
  for (let index = 0; index < content.length; index++) {
    const block = content[index]!;
    const recover = !streaming && (block.type === "text" || block.type === "thinking") && (block.omissions || block.truncated)
      ? { omittedFields: omittedFields(itemId, block, index) } : {};
    if (block.type === "text" && (!isEmptyAssistantText(block.text) || block.omissions)) {
      const atomReferences = block.atomReferences ?? itemAtomReferences;
      flush(); segments.push({ type: "text", key: `text-${index}`, text: block.text, ...recover, ...(atomReferences === undefined ? {} : { atomReferences }), ...(block.truncated ? { truncated: true } : {}), ...(streaming ? { streaming: true } : {}) });
    } else if (block.type === "thinking") {
      flush(); segments.push({ type: "thinking", key: `thinking-${index}`, text: block.text, ...recover, ...(block.titles && { titles: true }), ...(block.truncated ? { truncated: true } : {}) });
    } else if (block.type === "toolCall") {
      const tool = byId.get(block.toolCallId); if (tool && !seen.has(tool.toolCallId)) appendTool(tool);
    }
  }
  for (const tool of tools) if (!seen.has(tool.toolCallId)) appendTool(tool);
  flush();
  return segments;
}

function liveToolsByMessage(state: ConversationState): Map<string, LiveTool[]> {
  const liveByMessage = new Map<string, LiveTool[]>();
  for (const tool of Object.values(state.liveTools)) { const list = liveByMessage.get(tool.messageId) ?? []; list.push(tool); liveByMessage.set(tool.messageId, list); }
  return liveByMessage;
}

function persistedTimelineRow(state: ConversationState, item: ConversationItem, tools: readonly LiveTool[], cache: TimelineRowCache, turnId?: string): TimelineRow {
  if (item.kind === "compaction" || item.kind === "resetBoundary") return cachedRow(cache, item.itemId, [item], () => item.kind === "compaction" ? { type: "compaction", item } : { type: "resetBoundary", item });
  if (item.role === "extension" || item.asyncNotify) return cachedRow(cache, item.itemId, [item], () => ({ type: "extension", ...bodyState(item), ...(item.turnStartedAt !== undefined && { turnStartedAt: item.turnStartedAt }), historical: true, ...(item.excludeFromContext ? { excludeFromContext: true } : {}), ...(item.asyncNotify ? { asyncNotify: true } : {}), ...(item.forwardedBy && { forwardedBy: item.forwardedBy }), ...(item.liveNotice && { liveNotice: item.liveNotice }), itemId: item.itemId, createdAt: item.createdAt, text: messageText(item), ...(item.atomReferences === undefined ? {} : { atomReferences: item.atomReferences }) }));
  if (item.role === "advisor") return cachedRow(cache, item.itemId, [item], () => ({
    type: "advisor", ...(item.contentCursor && { contentCursor: item.contentCursor }), itemId: item.itemId, createdAt: item.createdAt, notes: item.content.filter(block => block.type === "text"),
  }));
  if (item.role === "user") {
    const doc = state.userDisplays[item.itemId]; const thumbs = state.userThumbs[item.itemId];
    const restoringThumbs = state.restoringThumbs?.has(item.itemId) === true;
    return cachedRow(cache, item.itemId, [item, doc, thumbs, restoringThumbs, turnId], () => ({ type: "user", ...bodyState(item), ...(item.clientSubmissionId && { clientSubmissionId: item.clientSubmissionId }), ...(item.turnStartedAt !== undefined && { turnStartedAt: item.turnStartedAt }), blocks: item.content, historical: true, ...(item.branchNav ? { branchNav: item.branchNav } : {}), itemId: item.itemId, createdAt: item.createdAt, text: messageText(item), ...(turnId === undefined ? {} : { turnId }), ...(item.richText === undefined ? {} : { richText: item.richText }), ...(item.atomReferences === undefined ? {} : { atomReferences: item.atomReferences }), ...(doc === undefined ? {} : { doc }), ...(restoringThumbs && { restoringThumbs: true as const }), ...(thumbs === undefined ? {} : { thumbs }) }));
  }
  const turnOpen = state.openTurnItems[item.itemId] !== undefined; const error = state.messageErrors?.[item.itemId];
  return cachedRow(cache, item.itemId, [item, ...tools, turnOpen, error, turnId], toolCache => ({ type: "assistant", ...(item.contentCursor && { contentCursor: item.contentCursor }), persisted: true, ...(item.stepSummary ? { stepSummary: item.stepSummary } : {}), ...(item.turnLatency ? { turnLatency: item.turnLatency } : {}), ...(item.requestUsage && { requestUsage: item.requestUsage }), ...(item.branchNav ? { branchNav: item.branchNav } : {}), itemId: item.itemId, createdAt: item.createdAt, segments: assistantSegments(toolCache, item.itemId, item.content, tools, turnOpen, false, item.atomReferences), status: error === undefined ? "completed" : "error", presentation: "reply", ...(turnId === undefined ? {} : { turnId }), ...(turnOpen ? { turnOpen: true } : {}), ...(error === undefined ? {} : { error }) }), state);
}

export function buildPersistedTimelineRow(state: ConversationState, item: ConversationItem, cache: TimelineRowCache = new Map(), turnId?: string): TimelineRow {
  const tools = Object.values(state.liveTools).filter((tool) => tool.messageId === item.itemId);
  return persistedTimelineRow(state, item, tools, cache, turnId);
}

/** Projects the bounded persisted prefix. The Store only calls this after a structural mutation. */
export function buildPersistedTimeline(state: ConversationState, cache: TimelineRowCache = new Map(), turnIds?: ReadonlyMap<string, string>): TimelineRow[] {
  const rows: TimelineRow[] = [];
  const liveByMessage = liveToolsByMessage(state);
  for (const item of state.items) {
    rows.push(persistedTimelineRow(state, item, liveByMessage.get(item.itemId) ?? [], cache, turnIds?.get(item.itemId)));
  }
  return rows;
}

/** Projects only the mutable tail; its work is bounded independently of transcript length. */
export function buildTransientTimeline(state: ConversationState, persistedIds: ReadonlySet<string>, cache: TimelineRowCache = new Map()): TimelineRow[] {
  const rows: TimelineRow[] = [];
  const liveByMessage = liveToolsByMessage(state);
  for (const messageId of state.liveOrder) {
    if (persistedIds.has(messageId)) continue; const message = state.liveMessages[messageId]; if (message === undefined) continue;
    // Advisor notes arrive in full on message.completed, without token deltas.
    if (message.role === "advisor") continue;
    if (message.role === "extension") {
      rows.push(cachedRow(cache, messageId, [message], () => ({ type: "extension", itemId: messageId, createdAt: message.createdAt, text: message.blocks.filter(block => block.blockType === "text").map(block => block.text).join("\n") })));
      continue;
    }
    const tools = liveByMessage.get(messageId) ?? []; const content: ConversationContentBlock[] = message.blocks.map((block) => ({ type: block.blockType, text: block.text, ...(block.titles && { titles: true as const }), ...(block.truncated ? { truncated: true } : {}) }));
    rows.push(cachedRow(cache, messageId, [message, ...tools], toolCache => message.role === "user" ? { type: "user", blocks: content, itemId: message.messageId, createdAt: message.createdAt, text: message.blocks.filter((block) => block.blockType === "text").map((block) => block.text).join("\n"), turnId: message.turnId } : { type: "assistant", itemId: message.messageId, createdAt: message.createdAt, segments: assistantSegments(toolCache, messageId, content, tools, !message.aborted, !message.aborted), status: message.aborted ? "aborted" : "streaming", presentation: "process", turnId: message.turnId, ...(!message.aborted ? { turnOpen: true } : {}) }, state));
  }
  for (const pending of state.pendingUsers) rows.push(cachedRow(cache, `pending:${pending.requestId}`, [pending], () => ({ type: "user", itemId: `pending:${pending.requestId}`, createdAt: "", text: pending.text, pending: pending.status, requestId: pending.requestId, ...(pending.error === undefined ? {} : { error: pending.error }), ...(pending.doc === undefined ? {} : { doc: pending.doc }) })));
  if (state.compacting !== undefined) rows.push(cachedRow(cache, COMPACTING_ROW_ID, [state.compacting.action], () => ({ type: "compacting", ...(state.compacting?.action ? { action: state.compacting.action } : {}) })));
  return rows;
}

/** Pure full projection used outside the hot Store path and by focused tests. */
export function buildTimeline(state: ConversationState, cache: TimelineRowCache = new Map()): TimelineRow[] {
  const persistedIds = new Set(state.items.map((item) => item.itemId));
  return [...buildPersistedTimeline(state, cache), ...buildTransientTimeline(state, persistedIds, cache)];
}
