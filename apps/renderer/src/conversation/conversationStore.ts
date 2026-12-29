import { advanceToolOutputGap, mergeWorkTape, toolOwnerKey, type WorkTapeDetails, type WorkTapePatch } from "@omp-studio/studio-protocol";
import type {
  ConversationItem,
  ConversationMessageItem,
  TranscriptContentCursor,
  ConversationMessageError,
  ConversationRuntimeEvent,
  ConversationTranscriptPage,
  OpaqueCursor,
} from "@omp-studio/client-contract";
import { truncateUtf8, utf8ByteLength } from "@omp-studio/client-contract";
import { ToolOutputTail } from "./toolOutputTail";
import type { ComposerDoc } from "../composer/types";
import type { ConversationIdentity } from "./conversationHost";
import { backgroundToolJobId, backgroundToolState, toolResultStatus, buildPersistedTimeline, buildPersistedTimelineRow, buildTransientTimeline, emptyConversationState, tagTimelineStructure, type ConversationNotice, type ConversationState, type LiveMessage, type LiveTool, type PendingUser, type TimelineRow, type TimelineRowCache } from "./conversationViewModel";
import type { UserThumbMap, UserThumbStore } from "./userMessageThumbs";
import { capByImageBytes, docImageBytes, mergeThumbMaps, thumbsFromDoc, thumbsImageBytes } from "./userMessageThumbs";
import { getAppSettings, type StreamingCadenceHz } from "../settings/appSettings";
import { registerRendererResource } from "../rendererResources";
import { performanceOptions } from "../performanceOptions";
import { estimateValueBytes } from "../valueBytes";

const DEFAULT_MAX_ROWS = 2_000;
const DEFAULT_MAX_BYTES = 24 * 1024 * 1024;
const LIVE_BLOCK_MAX_BYTES = 256 * 1024;
const TOOL_OUTPUT_MAX_BYTES = 64 * 1024;
const NOTICE_LIMIT = 100;
const LIVE_MESSAGE_LIMIT = 16;
const LIVE_BLOCK_LIMIT = 64;
const LIVE_TOOL_LIMIT = 256;
const CADENCE_EPSILON_MS = 0.5;

type FrameHandle = number | ReturnType<typeof setTimeout>;
type FrameScheduler = { request(callback: () => void): FrameHandle; cancel(handle: FrameHandle): void; now?: () => number };
const defaultScheduler: FrameScheduler = typeof requestAnimationFrame === "function"
  ? { request: (callback) => requestAnimationFrame(callback), cancel: (handle) => cancelAnimationFrame(handle as number), now: () => performance.now() }
  : { request: (callback) => setTimeout(callback, 0), cancel: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>), now: () => Date.now() };

type MutableBlock = { readonly blockId: string; readonly blockType: "text" | "thinking"; titles?: true; text: string; pending: string[]; bytes: number; truncated: boolean };
type MutableMessage = { readonly messageId: string; readonly turnId: string; readonly role: ConversationMessageItem["role"]; readonly createdAt: string; readonly blocks: Map<string, MutableBlock>; aborted: boolean; dirty: boolean; materialized?: LiveMessage };

export type ConversationStoreSnapshot = { readonly state: ConversationState; readonly rows: readonly TimelineRow[] };
export type ConversationPage = Pick<ConversationTranscriptPage, "items" | "olderCursor" | "headCursor" | "hasMoreBefore" | "rootBranchNav">;
export type ConversationStoreTarget = { readonly sessionId: string; readonly agentId?: string };
export type ConversationStoreOptions = {
  readonly target: ConversationStoreTarget;
  readonly identity: ConversationIdentity | null;
  readonly generation: number;
  readonly maxRows?: number;
  readonly maxBytes?: number;
  readonly scheduler?: FrameScheduler;
  readonly streamingCadenceHz?: () => StreamingCadenceHz;
  readonly backgroundPublishing?: boolean;
  readonly thumbStore?: UserThumbStore;
};

/** `ConversationItem` is immutable, so its byte size can be memoised per object.
 *  Without this, every completed message re-stringifies the whole hot window. */
const itemByteCache = new WeakMap<ConversationItem, number>();
function itemBytes(item: ConversationItem): number {
  const cached = itemByteCache.get(item);
  if (cached !== undefined) return cached;
  const bytes = estimateValueBytes(item);
  itemByteCache.set(item, bytes);
  return bytes;
}
const PAGE_SLICE_ROWS = 64;
const PAGE_SLICE_BYTES = 256 * 1024;
const PAGE_SLICE_MS = 4;

export function canHydratePageInline(page: ConversationPage): boolean {
  if (page.items.length > PAGE_SLICE_ROWS) return false;
  const deadline = performance.now() + PAGE_SLICE_MS;
  let bytes = 0;
  for (const item of page.items) {
    bytes += itemBytes(item);
    if (bytes > PAGE_SLICE_BYTES || performance.now() >= deadline) return false;
  }
  return true;
}

function yieldToMainThread(): Promise<void> {
  const scheduler = (globalThis as { scheduler?: { yield?(): Promise<void> } }).scheduler;
  return scheduler?.yield?.() ?? new Promise(resolve => setTimeout(resolve, 0));
}

function pageItems(items: readonly ConversationItem[], maxRows: number, maxBytes: number): { items: ConversationItem[]; trimmed: boolean } {
  let bytes = 0; let start = items.length;
  while (start > 0 && items.length - start < maxRows) {
    const next = itemBytes(items[start - 1]!);
    if (start < items.length && bytes + next > maxBytes) break;
    bytes += next; start -= 1;
  }
  return { items: items.slice(start), trimmed: start > 0 };
}

function isPendingBackgroundResult(result: LiveTool["result"]): boolean {
  const state = backgroundToolState(result);
  return state === "running" || state === "unknown";
}

function mergeLiveTape(previous: WorkTapeDetails | undefined, update: WorkTapePatch) {
  const { workTapeCleared: _cleared, ...workTape } = mergeWorkTape(previous, update);
  return Object.keys(workTape).length ? workTape : undefined;
}

function foldMessageTools(item: ConversationMessageItem, tools: readonly LiveTool[]): ConversationMessageItem {
  const remainingResults = new Map<string, NonNullable<LiveTool["result"]>>();
  for (const tool of tools) if (tool.result) remainingResults.set(tool.toolCallId, tool.result);
  const callIds = new Set<string>();
  let replacedPlaceholder = false;
  const content = item.content.map(block => {
    if (block.type === "toolCall") {
      callIds.add(block.toolCallId);
      const live = tools.find(tool => tool.toolCallId === block.toolCallId);
      if (live?.argumentsVerbatim && !block.argumentsVerbatim && !block.omissions?.arguments && !block.truncated &&
        JSON.stringify(live.arguments) === JSON.stringify(block.arguments)) {
        replacedPlaceholder = true;
        return { ...block, argumentsVerbatim: true as const };
      }
    }
    if (block.type !== "toolResult") return block;
    const result = remainingResults.get(block.toolCallId);
    remainingResults.delete(block.toolCallId);
    if (!result || !isPendingBackgroundResult(block) || isPendingBackgroundResult(result)) return block;
    replacedPlaceholder = true;
    return result;
  });
  const nestedCalls = tools.filter(tool => tool.parentToolCallId && !callIds.has(tool.toolCallId)).map(tool => ({
    type: "toolCall" as const, toolCallId: tool.toolCallId, toolName: tool.toolName, parentToolCallId: tool.parentToolCallId!,
    ...(tool.arguments === undefined ? {} : { arguments: tool.arguments }),
    ...(tool.argumentsVerbatim && { argumentsVerbatim: true as const }),
    ...(tool.toolProjection && { toolProjection: tool.toolProjection }),
  }));
  if (!replacedPlaceholder && nestedCalls.length === 0 && remainingResults.size === 0) return item;
  return { ...item, content: [...content, ...nestedCalls, ...remainingResults.values()] };
}

export class ConversationStore {
  private published = 0;
  private unregisterDiagnostics: (() => void) | undefined;
  private background = false;
  private readonly backgroundPublishing: boolean;
  private backgroundTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly visibilityChanged = () => this.setBackground(document.hidden);
  private readonly listeners = new Set<() => void>();
  private readonly metadataListeners = new Set<() => void>();
  private readonly scheduler: FrameScheduler;
  private target: ConversationStoreTarget;
  private identity: ConversationIdentity | null;
  private readonly generation: number;
  private readonly maxRows: number;
  private readonly maxBytes: number;
  private readonly streamingCadenceHz: () => StreamingCadenceHz;
  private readonly rowCache: TimelineRowCache = new Map();
  private persistedRows: readonly TimelineRow[] = [];
  private persistedIds = new Set<string>();
  private persistedIndexes = new Map<string, number>();
  /** `persistedIds` is only refreshed when a frame is published, so it is stale
   *  for events applied earlier in the same animation frame (`message.completed`
   *  followed by `tool.started` is the common case). Membership questions asked
   *  between publishes go through `hasItem`, which rebuilds from `items` — a new
   *  array on every mutation — and then answers in O(1). */
  private itemIdCache: { readonly items: readonly ConversationItem[]; readonly ids: ReadonlySet<string> } | undefined;
  private persistedRowsDirty = true;
  private readonly dirtyPersistedRows = new Set<string>();
  private rowCachePruneRequired = false;
  private structureToken: object = {};
  private shapeToken: object = {};
  private items: ConversationItem[] = [];
  private liveMessages = new Map<string, MutableMessage>();
  private liveTools = new Map<string, LiveTool>();
  private nextToolOrder = 0;
  private readonly toolOutputTails = new Map<string, ToolOutputTail>();
  private liveToolsCache: { readonly [ownerKey: string]: LiveTool } | undefined;
  private liveOrder: string[] = [];
  private openTurnItems = new Map<string, string>();
  // Keep turn membership for the bounded transcript even after the turn closes.
  private readonly messageTurnIds = new Map<string, string>();
  private messageErrors = new Map<string, ConversationMessageError>();
  private notices: ConversationNotice[] = [];
  private pendingUsers: PendingUser[] = [];
  private userDisplays: Record<string, PendingUser["doc"]> = {};
  private userThumbs: UserThumbMap = {};
  private restoringThumbs = new Set<string>();
  private readonly thumbStore: UserThumbStore | undefined;
  private olderCursor: OpaqueCursor | undefined;
  private headCursor: OpaqueCursor | undefined;
  private rootBranchNav: ConversationState["rootBranchNav"];
  private hasMoreBefore = false;
  private status: ConversationState["hydrateStatus"] = "idle";
  private unavailableReason: string | undefined;
  private error: ConversationState["error"] | undefined;
  private compacting: { readonly action: string } | undefined;
  private waitingForCompactionTurnEnd = false;
  private lastStreamSeq: number | undefined;
  private resyncRequired = false;
  private replayState: ConversationState["replayState"] = undefined;
  private lastTurnInterrupted = false;
  private disposed = false;
  private frame: FrameHandle | undefined;
  private queuedStreaming = false;
  private queuedImmediate = false;
  private lastPublishedAt: number | undefined;
  private snapshot: ConversationStoreSnapshot;
  private metadataSnapshot: ConversationStoreSnapshot;
  private metadataDependencies: readonly unknown[] = [];

  constructor(options: ConversationStoreOptions, activation: "immediate" | "on-start" = "immediate") {
    this.target = options.target; this.identity = options.identity; this.generation = options.generation;
    this.thumbStore = options.thumbStore;
    this.maxRows = options.maxRows ?? DEFAULT_MAX_ROWS; this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES; this.scheduler = options.scheduler ?? defaultScheduler;
    this.streamingCadenceHz = options.streamingCadenceHz ?? (() => getAppSettings().streamingCadenceHz);
    const state = { ...emptyConversationState(this.generation), identity: this.identity };
    this.snapshot = { state, rows: [] };
    this.metadataSnapshot = this.snapshot;
    this.backgroundPublishing = options.backgroundPublishing ?? performanceOptions.backgroundPublishing;
    if (activation === "immediate") this.start();
  }

  /** React can discard a prepared engine before it commits. Only a started
   * store owns a diagnostic callback or document listener. */
  start(): void {
    if (this.disposed || this.unregisterDiagnostics) return;
    this.unregisterDiagnostics = registerRendererResource("stores", () => this.getDiagnostics());
    if (this.backgroundPublishing && typeof document !== "undefined") {
      this.background = document.hidden;
      document.addEventListener("visibilitychange", this.visibilityChanged);
    }
  }

  setBackground(hidden: boolean): void {
    if (this.disposed || !this.backgroundPublishing || this.background === hidden) return;
    this.background = hidden;
    if (this.frame !== undefined) { this.scheduler.cancel(this.frame); this.frame = undefined; }
    if (this.backgroundTimer !== undefined) clearTimeout(this.backgroundTimer);
    this.backgroundTimer = undefined;
    if (!hidden) this.publishNow();
    else if (this.queuedStreaming || this.queuedImmediate) this.queuePublish(!this.queuedImmediate);
  }

  getDiagnostics(): Readonly<Record<string, number>> { return { rows: this.snapshot.rows.length, rowCache: this.rowCache.size,
    listeners: this.listeners.size + this.metadataListeners.size, published: this.published }; }

  getSnapshot = (): ConversationStoreSnapshot => this.snapshot;
  getMetadataSnapshot = (): ConversationStoreSnapshot => this.metadataSnapshot;
  subscribe = (listener: () => void): (() => void) => { if (this.disposed) return () => {}; this.listeners.add(listener); return () => this.listeners.delete(listener); };
  subscribeMetadata = (listener: () => void): (() => void) => { if (this.disposed) return () => {}; this.metadataListeners.add(listener); return () => this.metadataListeners.delete(listener); };

  /** `liveTools` is projected into a plain object on every published frame.
   *  Route every write through these so the object is rebuilt only on change. */
  private setLiveTool(ownerKey: string, tool: LiveTool, tail?: ToolOutputTail): void {
    this.liveTools.set(ownerKey, tool);
    if (tail) this.toolOutputTails.set(ownerKey, tail);
    else this.toolOutputTails.delete(ownerKey);
    this.liveToolsCache = undefined;
  }
  private deleteLiveTool(ownerKey: string): void {
    this.toolOutputTails.delete(ownerKey);
    if (this.liveTools.delete(ownerKey)) this.liveToolsCache = undefined;
  }
  private clearLiveTools(): void { this.liveTools.clear(); this.toolOutputTails.clear(); this.liveToolsCache = undefined; }
  private liveToolsRecord(): { readonly [ownerKey: string]: LiveTool } {
    if (this.liveToolsCache === undefined) this.liveToolsCache = Object.fromEntries(this.liveTools);
    return this.liveToolsCache;
  }

  resolveTarget(sessionId: string, runtimeEpoch?: ConversationIdentity["runtimeEpoch"]): void {
    if (this.target.sessionId === sessionId && (runtimeEpoch === undefined || this.identity?.runtimeEpoch === runtimeEpoch)) return;
    this.messageTurnIds.clear();
    this.target = { ...this.target, sessionId };
    this.identity = { ...(this.identity ?? {}), sessionId: sessionId as ConversationIdentity["sessionId"], ...(runtimeEpoch === undefined ? {} : { runtimeEpoch }) };
  }

  setLoading(resyncing = false): void {
    const status = resyncing ? "resyncing" : "loading";
    if (this.status === status && this.error === undefined && !this.resyncRequired) return;
    this.status = status; this.error = undefined; this.resyncRequired = false; this.publishNow();
  }
  /** The revalidated archive is the exact cached page already on screen. */
  confirmHydrated(): void { this.status = "ready"; this.error = undefined; this.resyncRequired = false; this.replayState = undefined; this.publishNow(); }
  setUnavailable(reason: string): void { this.status = "unavailable"; this.unavailableReason = reason; this.replayState = undefined; this.publishNow(); }
  setError(error: NonNullable<ConversationState["error"]>, operation: "hydrate" | "loadOlder" = "hydrate"): void {
    // A failed history request does not invalidate the visible live transcript.
    if (operation === "hydrate") {
      this.status = "error";
      this.resyncRequired = false;
    }
    this.error = error;
    this.publishNow();
  }
  requireResync(reason: string): void { this.status = "resyncing"; this.resyncRequired = true; this.notices = [...this.notices.slice(-(NOTICE_LIMIT - 1)), { id: `resync:${this.generation}:${Date.now()}`, level: "warning", message: reason, source: "conversation" }]; this.publishNow(); }
  setReplayState(next: ConversationState["replayState"]): void {
    this.replayState = next;
    this.status = "ready";
    this.error = undefined;
    this.resyncRequired = false;
    this.notices = this.notices.filter((notice) => !notice.id.startsWith("resync:"));
    this.publishNow();
  }

  /** Stage immutable projection work before publishing a large page. At commit,
   * row dependency checks reconcile any intervening live or local changes. */
  preparePage(page: ConversationPage, current: () => boolean): Promise<void> | undefined {
    if (this.disposed || !current() || canHydratePageInline(page)) return;
    return this.prepareLargePage(page, current);
  }

  private async prepareLargePage(page: ConversationPage, current: () => boolean): Promise<void> {
    const state = { ...emptyConversationState(this.generation), identity: this.identity, userDisplays: this.snapshot.state.userDisplays, userThumbs: this.userThumbs };
    const prepared: TimelineRowCache = new Map();
    let cursor = page.items.length;
    let bytes = 0;
    while (cursor > 0 && page.items.length - cursor < this.maxRows) {
      await yieldToMainThread();
      if (this.disposed || !current()) return;
      const deadline = performance.now() + PAGE_SLICE_MS;
      let sliceBytes = 0;
      let sliceRows = 0;
      while (cursor > 0 && page.items.length - cursor < this.maxRows) {
        const item = page.items[cursor - 1]!;
        const size = itemBytes(item);
        if (cursor < page.items.length && bytes + size > this.maxBytes) { cursor = 0; break; }
        buildPersistedTimelineRow(state, item, prepared, this.messageTurnIds.get(item.itemId));
        cursor--;
        bytes += size;
        sliceBytes += size;
        if (++sliceRows >= PAGE_SLICE_ROWS || sliceBytes >= PAGE_SLICE_BYTES || performance.now() >= deadline) break;
      }
    }
    for (const [id, entry] of prepared) this.rowCache.set(id, entry);
  }

  hydrate(page: ConversationPage, replay: readonly { readonly streamSeq: number; readonly update: ConversationRuntimeEvent }[] = [], watermark?: number): void {
    this.rootBranchNav = page.rootBranchNav;
    const bounded = pageItems(page.items, this.maxRows, this.maxBytes);
    this.items = bounded.items; this.olderCursor = page.olderCursor; this.headCursor = page.headCursor; this.hasMoreBefore = page.hasMoreBefore || bounded.trimmed;
    this.liveMessages.clear(); this.clearLiveTools(); this.liveOrder = []; this.openTurnItems.clear(); this.messageErrors.clear(); this.compacting = undefined;
    this.waitingForCompactionTurnEnd = false;
    this.lastStreamSeq = undefined; this.status = "ready"; this.error = undefined; this.resyncRequired = false; this.replayState = undefined;
    this.notices = this.notices.filter((notice) => !notice.id.startsWith("resync:"));
    this.setLastTurnInterrupted(false);
    this.markStructureChanged();
    this.trimAncillary();
    const initialIds = new Set(this.items.map((item) => item.itemId));
    let lastPageSeq: number | undefined;
    for (const { streamSeq, update } of replay) {
      const itemId = update.kind === "conversation.message.completed"
        ? update.item.itemId
        : update.kind === "conversation.compaction.completed"
          ? update.item?.itemId
          : undefined;
      if (itemId !== undefined && initialIds.has(itemId)) {
        lastPageSeq = lastPageSeq === undefined ? streamSeq : Math.max(lastPageSeq, streamSeq);
      }
    }
    const headCreatedAt = this.items[0] !== undefined ? Date.parse(this.items[0].createdAt) : Number.NaN;
    const tailItemId = this.items.at(-1)?.itemId;
    const isPreWindowTime = (createdAt: string, parentId?: string | null): boolean => {
      if (!this.hasMoreBefore || this.items.length === 0 || (parentId != null && parentId === tailItemId)) return false;
      const itemCreatedAt = Date.parse(createdAt);
      return Number.isFinite(headCreatedAt) && Number.isFinite(itemCreatedAt) && itemCreatedAt < headCreatedAt;
    };
    const isPreWindowItem = (item: ConversationItem, streamSeq: number): boolean => {
      if (initialIds.has(item.itemId)) return false;
      if (lastPageSeq !== undefined) return streamSeq < lastPageSeq;
      return isPreWindowTime(item.createdAt, item.parentId);
    };
    for (const { streamSeq, update } of replay) {
      if (this.lastStreamSeq !== undefined && streamSeq <= this.lastStreamSeq) continue;
      if (
        update.kind === "conversation.message.started"
        && !initialIds.has(update.messageId)
        && (lastPageSeq !== undefined ? streamSeq < lastPageSeq : isPreWindowTime(update.createdAt))
      ) {
        this.lastStreamSeq = streamSeq;
        continue;
      }
      if (update.kind === "conversation.message.completed" && isPreWindowItem(update.item, streamSeq)) {
        this.lastStreamSeq = streamSeq;
        continue;
      }
      if (update.kind === "conversation.compaction.completed" && update.item !== undefined && isPreWindowItem(update.item, streamSeq)) {
        this.lastStreamSeq = streamSeq;
        this.compacting = undefined;
        continue;
      }
      if (
        (update.kind === "conversation.turn.aborted" || update.kind === "conversation.turn.completed")
        && lastPageSeq !== undefined
        && streamSeq < lastPageSeq
        && ![...this.liveMessages.values()].some((msg) => msg.turnId === update.turnId)
        && ![...this.openTurnItems.values()].includes(update.turnId)
      ) {
        this.lastStreamSeq = streamSeq;
        continue;
      }
      if (update.kind === "conversation.tool.started" && !initialIds.has(update.messageId) && !this.liveMessages.has(update.messageId) && !this.hasItem(update.messageId)) {
        this.lastStreamSeq = streamSeq;
        continue;
      }
      this.applyEventInternal(update, streamSeq, initialIds);
    }
    this.settlePendingFromItems();
    this.reserveThumbs();
    if (watermark !== undefined) this.lastStreamSeq = Math.max(this.lastStreamSeq ?? 0, watermark);
    this.publishNow();
  }

  /** A continuation belongs to a row already present. It must not advance history,
   * replace another item, or re-append a response that arrived twice. */
  mergeContent(cursor: TranscriptContentCursor, page: ConversationPage): void {
    if (this.disposed) return;
    const item = this.items.find(entry => entry.itemId === cursor.itemId);
    const next = page.items.find(entry => entry.itemId === cursor.itemId);
    if (item?.kind !== "message" || next?.kind !== "message" ||
      item.contentCursor?.version !== cursor.version || item.contentCursor.blockIndex !== cursor.blockIndex) return;
    const { contentCursor: _previous, ...base } = item;
    this.upsertItem({ ...base, content: [...item.content.slice(0, cursor.blockIndex), ...next.content],
      ...(next.contentCursor && { contentCursor: next.contentCursor }) });
    this.publishNow();
  }

  prepend(page: ConversationPage): void {
    this.error = undefined;
    const existing = new Set(this.items.map((item) => item.itemId));
    const combined = [...page.items.filter((item) => !existing.has(item.itemId)), ...this.items];
    const bounded = pageItems(combined, this.maxRows, this.maxBytes);
    this.items = bounded.items; this.olderCursor = page.olderCursor; this.headCursor = this.headCursor ?? page.headCursor;
    // Once the hot window is full, retaining the newest live tail is more
    // important than repeatedly fetching pages that cannot fit in memory.
    this.hasMoreBefore = bounded.trimmed ? false : page.hasMoreBefore;
    this.settlePendingFromItems();
    this.reserveThumbs();
    this.markStructureChanged(); this.trimAncillary(); this.publishNow();
  }

  applyEvent(update: ConversationRuntimeEvent, streamSeq?: number): boolean {
    if (this.disposed || update.sessionId !== this.target.sessionId) return false;
    const eventAgentId = (update as ConversationRuntimeEvent & { readonly agentId?: string }).agentId;
    if (eventAgentId !== undefined && eventAgentId !== this.target.agentId) return false;
    if (streamSeq !== undefined && this.lastStreamSeq !== undefined && streamSeq <= this.lastStreamSeq) return false;
    this.applyEventInternal(update, streamSeq);
    this.queuePublish(update.kind === "conversation.message.delta" || update.kind === "conversation.tool.updated");
    return true;
  }

  private applyEventInternal(update: ConversationRuntimeEvent, streamSeq?: number, hydratedIds?: ReadonlySet<string>): void {
    if (streamSeq !== undefined) this.lastStreamSeq = streamSeq;
    switch (update.kind) {
      case "conversation.message.started": {
        // An aborted/incomplete row is useful until the next turn begins, but
        // must not accumulate for the lifetime of a long session.
        for (const [id, previous] of this.liveMessages) {
          if (previous.turnId !== update.turnId) this.liveMessages.delete(id);
        }
        this.liveOrder = this.liveOrder.filter((id) => this.liveMessages.has(id));
        // Tools an aborted turn kept alive for its transient row die with that
        // row; without this they would linger until the LRU cap evicted them.
        for (const [id, tool] of this.liveTools) {
          if (!this.liveMessages.has(tool.messageId) && !this.hasItem(tool.messageId)) this.deleteLiveTool(id);
        }
        while (this.liveMessages.size >= LIVE_MESSAGE_LIMIT) {
          const oldest = this.liveMessages.keys().next().value as string | undefined;
          if (oldest === undefined) break;
          this.liveMessages.delete(oldest);
          this.liveOrder = this.liveOrder.filter((id) => id !== oldest);
        }
        const message: MutableMessage = { messageId: update.messageId, turnId: update.turnId, role: update.role, createdAt: update.createdAt, blocks: new Map(), aborted: false, dirty: true };
        this.liveMessages.set(update.messageId, message); if (!this.liveOrder.includes(update.messageId)) this.liveOrder.push(update.messageId);
        const clearsPersistedErrors = update.role === "assistant" && this.messageErrors.size > 0;
        if (update.role === "assistant") { this.messageErrors.clear(); this.setLastTurnInterrupted(false); }
        this.markStructureChanged(clearsPersistedErrors); break;
      }
      case "conversation.message.delta": {
        const message = this.liveMessages.get(update.messageId); if (message === undefined || message.turnId !== update.turnId) break;
        let block = message.blocks.get(update.blockId);
        if (block === undefined) {
          if (message.blocks.size >= LIVE_BLOCK_LIMIT) break;
          block = { blockId: update.blockId, blockType: update.blockType, text: "", pending: [], bytes: 0, truncated: false }; message.blocks.set(update.blockId, block);
        }
        if (block.blockType !== update.blockType) break;
        // A secret's settled prefix can change at block end. Replacements are
        // authoritative, including an empty snapshot and a formerly capped block.
        const mode = update.updateMode;
        if (update.blockType === "thinking" && update.titles === true) block.titles = true;
        else if (mode === "replace") delete block.titles;
        if (mode === "replace") {
          const clipped = truncateUtf8(update.delta, LIVE_BLOCK_MAX_BYTES);
          block.text = clipped.text; block.pending = []; block.bytes = utf8ByteLength(clipped.text);
          block.truncated = clipped.truncated; message.dirty = true; break;
        }
        if (block.truncated) break;
        const room = LIVE_BLOCK_MAX_BYTES - block.bytes;
        const clipped = truncateUtf8(update.delta, room);
        if (clipped.text.length > 0) { block.pending.push(clipped.text); block.bytes += utf8ByteLength(clipped.text); message.dirty = true; }
        if (clipped.truncated) { block.truncated = true; message.dirty = true; } break;
      }
      case "conversation.message.completed": {
        if (update.item.role === "assistant") {
          // Dispatch can replace IDs reported during streaming. Drop provisional
          // cards missing from the final message, which can never receive a result.
          const callIds = new Set(update.item.content.flatMap(block => block.type === "toolCall" ? [block.toolCallId] : []));
          for (const [id, tool] of this.liveTools) {
            if (tool.messageId !== update.messageId || tool.turnId !== update.turnId) continue;
            if (tool.result === undefined && !callIds.has(tool.toolCallId) && !(tool.parentToolCallId && callIds.has(tool.parentToolCallId))) {
              this.deleteLiveTool(id);
            } else if (tool.argsPreview) {
              this.setLiveTool(id, { ...tool, argsPreview: undefined }, this.toolOutputTails.get(id));
            }
          }
        }
        if (update.item.role === "user" || update.item.role === "assistant") {
          this.rootBranchNav = undefined;
          this.messageTurnIds.set(update.item.itemId, update.turnId);
        }
        if (!hydratedIds?.has(update.item.itemId)) this.upsertItem(update.item);
        this.liveMessages.delete(update.messageId);
        this.liveOrder = this.liveOrder.filter((id) => id !== update.messageId);
        // Extension notices (including /tan) can arrive outside any main-agent turn.
        if (update.item.role !== "advisor" && update.item.role !== "extension") this.openTurnItems.set(update.item.itemId, update.turnId);
        if (update.error === undefined) this.messageErrors.delete(update.messageId); else this.messageErrors.set(update.messageId, update.error);
        if (update.item.role === "user" && update.sessionId === this.target.sessionId) this.settlePending(update.item);
        this.markStructureChanged(); break;
      }
      case "conversation.tool.started": {
        const key = toolOwnerKey(update.messageId, update.toolCallId);
        const existing = this.liveTools.get(key);
        if (hydratedIds?.has(update.messageId)) {
          const item = this.items.find(entry => entry.itemId === update.messageId);
          const result = item?.kind === "message" && item.content.find(b => b.type === "toolResult" && b.toolCallId === update.toolCallId);
          if (result && result.type === "toolResult" && !isPendingBackgroundResult(result)) break;
        }
        // Identity never moves between concurrent messages/turns, even if a
        // provider briefly reuses a provisional id. A duplicate start is not a restart.
        if (existing && (existing.messageId !== update.messageId || existing.turnId !== update.turnId)) break;
        while (!existing && this.liveTools.size >= LIVE_TOOL_LIMIT) {
          const oldest = this.liveTools.keys().next().value as string | undefined;
          if (oldest === undefined) break;
          this.deleteLiveTool(oldest);
        }
        this.setLiveTool(key, {
          ...existing,
          argsPreview: undefined,
          argumentsVerbatim: update.argumentsVerbatim,
          toolProjection: update.toolProjection ?? existing?.toolProjection,
          startedAt: existing?.startedAt ?? update.startedAt,
          invocationOrder: existing?.invocationOrder ?? this.nextToolOrder++,
          toolCallId: update.toolCallId, messageId: update.messageId, turnId: update.turnId,
          toolName: update.toolName, status: existing?.status ?? "running",
          ...(update.presentation && { presentation: update.presentation }),
          ...(update.parentToolCallId && { parentToolCallId: update.parentToolCallId }),
          ...(update.arguments !== undefined && { arguments: update.arguments }),
        }, this.toolOutputTails.get(key));
        if (!hydratedIds?.has(update.messageId)) this.openTurnItems.set(update.messageId, update.turnId);
        this.markRowChanged(update.messageId); break;
      }
      case "conversation.tool.updated": {
        const tool = this.toolForEvent(update.toolCallId, update.turnId, update.messageId, update.jobId);
        if (!tool || tool.status !== "running") break;
        const key = toolOwnerKey(tool.messageId, tool.toolCallId);
        let tail = this.toolOutputTails.get(key);
        // A receipt and metadata-only notifications never establish a text baseline.
        let text: Pick<LiveTool, "output" | "truncated" | "outputGap"> = {};
        if (update.output !== undefined) {
          const append = update.updateMode === "append";
          const truncated = update.truncated || (append && tool.truncated === true);
          if ((update.presentation ?? tool.presentation) === "reply") {
            const reply = truncateUtf8((append ? tool.output ?? "" : "") + update.output, LIVE_BLOCK_MAX_BYTES);
            text = { output: reply.text, truncated: truncated || reply.truncated, outputGap: undefined };
            tail = undefined;
          } else {
            tail ??= new ToolOutputTail(TOOL_OUTPUT_MAX_BYTES);
            const clipped = append ? tail.append(update.output) : tail.replace(update.output);
            text = { output: tail.text, truncated: truncated || clipped,
              outputGap: advanceToolOutputGap(tool.outputGap, update.outputGap, !append, tail.droppedBytes) };
          }
        }
        this.setLiveTool(key, {
          ...tool, ...text, jobId: update.jobId ?? tool.jobId,
          ...(update.argsPreview !== undefined && { argsPreview: update.argsPreview ?? undefined }),
          workTape: mergeLiveTape(tool.workTape, update),
          toolProjection: update.toolProjection ?? tool.toolProjection,
          ...(update.metadataTruncated && { metadataTruncated: true }),
          ...(update.askPreview && { askPreview: update.askPreview }),
          ...(update.images && { images: update.images }),
          ...(update.presentation && { presentation: update.presentation }),
          ...(update.replies && { replies: update.replies }),
          ...(update.progress && { progress: update.progress }),
        }, tail);
        if (this.hasItem(tool.messageId)) this.dirtyPersistedRows.add(tool.messageId);
        break;
      }
      case "conversation.tool.completed": {
        const jobId = update.jobId ?? backgroundToolJobId(update.result);
        const tool = this.toolForEvent(update.toolCallId, update.turnId, update.messageId ?? update.result.messageId, jobId);
        if (!tool || (tool.result && !isPendingBackgroundResult(tool.result))) break;
        const key = toolOwnerKey(tool.messageId, tool.toolCallId);
        let result = update.result;
        const pending = isPendingBackgroundResult(result);
        // Status-only background completions keep the last output displayed by the card.
        if (!pending && result.output === undefined && !result.omissions?.output && result.toolProjection !== "mcp-summary"
          && (!tool.toolProjection || result.toolProjection === tool.toolProjection)) {
          const output = tool.output ?? tool.result?.output;
          const truncated = tool.truncated || tool.result?.truncated;
          if (output !== undefined) result = { ...result, output, ...(truncated ? { truncated: true } : {}),
            ...(tool.outputGap && { outputGap: tool.outputGap }) };
        }
        // Keep the settled result until its owner can absorb it. Never seed the
        // live log with a background start receipt, even on older append-only hosts.
        const updatedTool = { ...tool, argsPreview: undefined, result, jobId: jobId ?? tool.jobId, status: toolResultStatus(result) };
        if (pending || this.openTurnItems.get(tool.messageId) === tool.turnId
          || (this.liveMessages.has(tool.messageId) && !this.hasItem(tool.messageId))) {
          this.setLiveTool(key, updatedTool, pending ? this.toolOutputTails.get(key) : undefined);
        } else {
          // A background job can finish after its owning turn closed. Fold it now
          // so the terminal output belongs to the same budget as the rest of the message.
          const owner = this.items.find(item => item.itemId === tool.messageId);
          if (owner?.kind === "message") {
            const merged = foldMessageTools(owner, [updatedTool]);
            if (merged !== owner) this.upsertItem(merged);
          }
          this.deleteLiveTool(key);
        }
        this.markRowChanged(tool.messageId);
        break;
      }
      case "conversation.turn.completed":
      case "conversation.turn.aborted": {
        const aborted = update.kind === "conversation.turn.aborted";
        this.waitingForCompactionTurnEnd = false;
        this.setLastTurnInterrupted(aborted);
        this.closeTurn(update.turnId, aborted);
        this.finishResync();
        break;
      }
      case "conversation.compaction.started": {
        // Only foreground manual passes detach the agent listener during abort.
        // Legacy method names can also be automatic; only `compact` was unambiguous.
        const manual = update.source === undefined ? update.action === "compact" : update.source === "manual";
        const interruptsTurn = manual && !update.background;
        if (interruptsTurn) this.closeOpenTurns();
        this.waitingForCompactionTurnEnd = !interruptsTurn;
        this.compacting = { action: update.action }; this.markStructureChanged(false); break;
      }
      case "conversation.compaction.completed": if (update.item !== undefined && !hydratedIds?.has(update.item.itemId)) this.upsertItem(update.item); this.compacting = undefined; this.markStructureChanged(); break;
      case "conversation.notice": this.notices = [...this.notices.slice(-(NOTICE_LIMIT - 1)), { id: `notice:${this.generation}:${this.notices.length}`, level: update.level, message: update.message, ...(update.source === undefined ? {} : { source: update.source }) }]; break;
    }
  }

  private toolForEvent(toolCallId: string, turnId: string, messageId?: string, jobId?: string): LiveTool | undefined {
    const matches = (tool: LiveTool) => {
      const job = tool.jobId ?? backgroundToolJobId(tool.result);
      return tool.turnId === turnId && tool.toolCallId === toolCallId && (!jobId || !job || job === jobId);
    };
    if (messageId) {
      const exact = this.liveTools.get(toolOwnerKey(messageId, toolCallId));
      if (exact) return matches(exact) ? exact : undefined;
    }
    // Only legacy events need a candidate search. Refuse ambiguous attribution
    // even when one matching owner already has a live record.
    let owner: LiveTool | undefined;
    if (!messageId) for (const tool of this.liveTools.values()) {
      if (!matches(tool)) continue;
      if (owner) return;
      owner = tool;
    }
    if (owner && !isPendingBackgroundResult(owner.result)) return owner;
    for (const item of this.items) {
      if (item.kind !== "message" || (messageId && item.itemId !== messageId) || owner?.messageId === item.itemId) continue;
      const ownerTurn = this.messageTurnIds.get(item.itemId);
      if (ownerTurn !== undefined && ownerTurn !== turnId) continue;
      const call = item.content.find(block => block.type === "toolCall" && block.toolCallId === toolCallId);
      if (!call || call.type !== "toolCall") continue;
      const result = item.content.find(block => block.type === "toolResult" && block.toolCallId === toolCallId);
      if (!result && !messageId) continue;
      if (result && (result.type !== "toolResult" || !isPendingBackgroundResult(result))) continue;
      const recordedJob = backgroundToolJobId(result);
      if (jobId && recordedJob && recordedJob !== jobId) continue;
      if (owner) return;
      owner = { toolCallId, messageId: item.itemId, turnId, toolName: call.toolName,
        ...(result && { result }), presentation: call.presentation, jobId: recordedJob, status: "running" };
    }
    return owner;
  }

  private upsertItem(item: ConversationItem): void {
    const index = this.items.findIndex((current) => current.itemId === item.itemId);
    if (index < 0) {
      this.items = [...this.items, item];
    } else if (this.items[index] !== item) {
      const existing = this.items[index]!;
      let merged = item;
      if (existing.kind === "message" && item.kind === "message") {
        const incomingResults = new Set(item.content.flatMap((block) => (block.type === "toolResult" ? [block.toolCallId] : [])));
        const preservedResults = existing.content.filter((block) => block.type === "toolResult" && !incomingResults.has(block.toolCallId));
        if (preservedResults.length > 0) {
          merged = { ...item, parentId: existing.parentId ?? item.parentId, content: [...item.content, ...preservedResults] };
        } else if (existing.parentId !== null && item.parentId === null) {
          merged = { ...item, parentId: existing.parentId };
        }
      }
      const next = this.items.slice();
      next[index] = merged;
      this.items = next;
    }
    this.trimHistory();
    this.markStructureChanged();
    this.trimAncillary();
  }
  private trimHistory(): void {
    const bounded = pageItems(this.items, this.maxRows, this.maxBytes);
    this.items = bounded.items;
    if (bounded.trimmed) this.hasMoreBefore = true;
  }
  private finishResync(): void {
    if (!this.resyncRequired) return;
    this.resyncRequired = false;
    this.status = "ready";
  }
  /**
   * Latch "the last turn stopped without a final report".
   *
   * The tail row cannot carry this by itself: `message.completed` usually lands
   * before `turn.aborted` and folds the live row into a persisted item, so the
   * status degrades to `completed` and `closeTurn` has no row left to mark. Only
   * a new assistant message or a completed turn clears it again — an unrelated
   * event must not, or a continue in flight would lose the slot it just took.
   * Guarded on assignment: this sits on the streaming hot path.
   */
  private setLastTurnInterrupted(interrupted: boolean): void {
    if (this.lastTurnInterrupted === interrupted) return;
    this.lastTurnInterrupted = interrupted;
  }
  private closeTurn(turnId: string, aborted: boolean): void {
    let dropped = false;
    for (const [id, message] of this.liveMessages) if (message.turnId === turnId) { message.aborted = aborted; message.dirty = true; if (!aborted) { this.liveMessages.delete(id); dropped = true; } }
    // `message.completed` prunes `liveOrder` itself; a completed turn must do
    // the same or the order array keeps one dead id per turn and is walked on
    // every published frame.
    if (dropped) this.liveOrder = this.liveOrder.filter((id) => this.liveMessages.has(id));
    const turnTools = [...this.liveTools.values()].filter((tool) => tool.turnId === turnId);
    // Settled results are folded for an aborted turn too: a tool that finished
    // before the abort is real history, and dropping its live entry without
    // folding leaves the persisted row rendering that call as `missing`.
    if (turnTools.length > 0) {
      let historyChanged = false;
      const byMessage = new Map<string, LiveTool[]>();
      for (const tool of turnTools) { const list = byMessage.get(tool.messageId) ?? []; list.push(tool); byMessage.set(tool.messageId, list); }
      this.items = this.items.map((item) => {
        const tools = byMessage.get(item.itemId);
        if (item.kind !== "message" || !tools) return item;
        const merged = foldMessageTools(item, tools);
        if (merged !== item) historyChanged = true;
        return merged;
      });
      if (historyChanged) this.trimHistory();
    }
    for (const [id, tool] of this.liveTools) {
      if (tool.turnId !== turnId) continue;
      if (tool.status === "running" && isPendingBackgroundResult(tool.result)) continue;
      // An aborted turn keeps its live row on screen until the next turn opens,
      // so tools owned by that still-live row must stay addressable there —
      // only their non-terminal status is settled. Everything else is either
      // folded into a persisted item above or orphaned, and can go.
      if (!aborted || this.hasItem(tool.messageId) || !this.liveMessages.has(tool.messageId)) { this.deleteLiveTool(id); continue; }
      if (tool.status === "running" || tool.status === "queued") this.setLiveTool(id, { ...tool, argsPreview: undefined, status: "aborted" });
    }
    for (const [itemId, owner] of this.openTurnItems) if (owner === turnId) this.openTurnItems.delete(itemId);
    this.markStructureChanged();
    this.trimAncillary();
  }
  private closeOpenTurns(): boolean {
    const turnIds = new Set<string>();
    for (const message of this.liveMessages.values()) turnIds.add(message.turnId);
    for (const tool of this.liveTools.values()) turnIds.add(tool.turnId);
    for (const turnId of this.openTurnItems.values()) turnIds.add(turnId);
    if (turnIds.size === 0) return false;
    for (const turnId of turnIds) this.closeTurn(turnId, true);
    return true;
  }
  /**
   * Settle every turn the client still holds open, with `turn.aborted` semantics.
   *
   * A user abort can supersede the continuation that would have closed the turn,
   * leaving `openTurnItems` and folded tools active after the Runtime goes idle.
   * Manual compaction has the same missing-terminal window while its AgentSession
   * listener is detached; both paths use `closeOpenTurns` to keep run state honest.
   */
  settleOpenTurns(stoppedTurnId?: string): boolean {
    if (stoppedTurnId !== undefined) {
      // A stop receipt can race with the next turn. Settle only the turn it targeted.
      const stillOpen = [...this.openTurnItems.values()].includes(stoppedTurnId)
        || [...this.liveMessages.values()].some((message) => message.turnId === stoppedTurnId && !message.aborted);
      if (!stillOpen) return false;
      this.closeTurn(stoppedTurnId, true);
    } else {
      // The Runtime can report idle between compaction and its continuation.
      if (this.waitingForCompactionTurnEnd || !this.closeOpenTurns()) return false;
    }
    this.waitingForCompactionTurnEnd = false;
    this.setLastTurnInterrupted(true);
    this.publishNow();
    return true;
  }
  private rememberUserDisplay(itemId: string, submissionId: string, doc: ComposerDoc | undefined): void {
    if (!doc) return;
    this.userDisplays = { ...this.userDisplays, [itemId]: doc };
    if (!this.thumbStore || !docImageBytes(doc)) return;
    const sessionId = this.target.sessionId;
    void this.thumbStore.save(sessionId, itemId, thumbsFromDoc(doc), submissionId).then(images => {
      // The full draft may already have aged out of the image budget.
      if (images.length && !this.disposed && sessionId === this.target.sessionId && this.hasItem(itemId)) {
        this.setUserThumbs({ [itemId]: images });
      }
    }).catch(() => { /* A local preview must never block delivery. */ });
  }

  private previewForReceipt(item: ConversationMessageItem): boolean {
    if (!item.clientSubmissionId || this.userDisplays[item.itemId] || this.userThumbs[item.itemId]) return false;
    const images = this.thumbStore?.recent?.(this.target.sessionId, item.itemId, item.clientSubmissionId);
    if (!images) return false;
    this.userThumbs = { ...this.userThumbs, [item.itemId]: images };
    return true;
  }

  private settlePending(item: ConversationMessageItem): void {
    // Multiple windows may submit identical prose to the same session. Only
    // the writer's exact identity can carry the pending document and thumbnails.
    if (!item.clientSubmissionId) return;
    const row = this.pendingUsers.find(pending => pending.requestId === item.clientSubmissionId &&
      (!pending.sessionId || pending.sessionId === this.target.sessionId));
    if (!row) {
      if (this.previewForReceipt(item)) this.trimAncillary();
      return;
    }
    this.pendingUsers = this.pendingUsers.filter(pending => pending !== row);
    if (row.doc !== this.userDisplays[item.itemId]) this.rememberUserDisplay(item.itemId, item.clientSubmissionId, row.doc);
    this.markStructureChanged();
  }

  private settlePendingFromItems(): void {
    for (const item of this.items) {
      if (!this.pendingUsers.length) break;
      if (item.kind === "message" && item.role === "user") this.settlePending(item);
    }
  }

  private trimAncillary(): void {
    const visible = new Set(this.items.map((item) => item.itemId));
    this.pendingUsers = this.pendingUsers.slice(-100);
    // 条数上限之外还要有字节上限：这两张表携带的是原图 base64，光靠 2000 条的条数
    // 上限，几十张 4K 截图就能吃掉 GB 级内存。见 `USER_IMAGE_BUDGET_BYTES`。
    this.userDisplays = Object.fromEntries(
      capByImageBytes(
        Object.entries(this.userDisplays)
          // `PendingUser["doc"]` 是可选的，所以这张表的值类型带 undefined；
          // 记账函数只认真实的 doc。
          .filter((entry): entry is [string, ComposerDoc] => entry[1] !== undefined && visible.has(entry[0]))
          .slice(-this.maxRows),
        docImageBytes,
      ),
    );
    this.userThumbs = Object.fromEntries(
      capByImageBytes(
        Object.entries(this.userThumbs).filter(([itemId]) => visible.has(itemId)).slice(-this.maxRows),
        thumbsImageBytes,
      ),
    );
    this.rowCachePruneRequired = true;
    // `openTurnItems` 只在精确 turnId 匹配时删（见 `closeTurn`），abort / resync /
    // runtime 丢失漏掉的那些会永久留存，而 `state()` 每帧对它做 `Object.fromEntries`。
    // 跟着可见窗口一起裁。
    for (const itemId of this.openTurnItems.keys()) {
      if (!visible.has(itemId) && !this.liveMessages.has(itemId)) this.openTurnItems.delete(itemId);
    }
    for (const itemId of this.messageTurnIds.keys()) {
      if (!visible.has(itemId)) this.messageTurnIds.delete(itemId);
    }
  }
  private markStructureChanged(persisted = true): void {
    if (persisted) { this.persistedRowsDirty = true; this.dirtyPersistedRows.clear(); }
    this.rowCachePruneRequired = true;
    this.structureToken = {};
    // 行序列真的变了才动 shape：只按行 type 分组的派生结果（`renderItems`）依赖它。
    this.shapeToken = {};
  }
  private hasItem(itemId: string): boolean {
    if (this.itemIdCache === undefined || this.itemIdCache.items !== this.items) {
      this.itemIdCache = { items: this.items, ids: new Set(this.items.map((item) => item.itemId)) };
    }
    return this.itemIdCache.ids.has(itemId);
  }
  /**
   * A tool event changes one row's content, never the timeline's shape.
   *
   * `markStructureChanged(true)` would drop the dirty set and re-project the
   * whole bounded window (up to `maxRows` rows) for every tool start and
   * completion; marking the owning row keeps that rebuild proportional to the
   * one row that actually changed. The structure token still advances so the
   * transcript's per-structure memos (`renderItems`, plan/change binds) see the
   * new tool set.
   */
  private markRowChanged(itemId: string): void {
    if (this.hasItem(itemId)) this.dirtyPersistedRows.add(itemId);
    this.rowCachePruneRequired = true;
    this.structureToken = {};
  }
  private pruneRowCache(): void {
    if (!this.rowCachePruneRequired) return;
    const active = new Set(this.items.map((item) => item.itemId));
    for (const messageId of this.liveMessages.keys()) active.add(messageId);
    for (const pending of this.pendingUsers) active.add(`pending:${pending.requestId}`);
    if (this.compacting !== undefined) active.add("compacting");
    for (const key of this.rowCache.keys()) if (!active.has(key)) this.rowCache.delete(key);
    this.rowCachePruneRequired = false;
  }
  trackPending(pending: PendingUser): void {
    const index = this.pendingUsers.findIndex(row => row.requestId === pending.requestId);
    this.pendingUsers = index < 0 ? [...this.pendingUsers, pending].slice(-100)
      : this.pendingUsers.map((row, at) => at === index ? pending : row);
    this.settlePendingFromItems();
    this.markStructureChanged(false);
    this.publishNow();
  }
  failPending(requestId: string, error: string): void { this.pendingUsers = this.pendingUsers.map((item) => item.requestId === requestId ? { ...item, status: "failed", error } : item); this.publishNow(); }
  dropPending(requestId: string): void { this.pendingUsers = this.pendingUsers.filter((item) => item.requestId !== requestId); this.markStructureChanged(false); this.publishNow(); }
  restoreFromUser(itemId: string): boolean {
    const index = this.items.findIndex((item) => item.itemId === itemId && item.kind === "message" && item.role === "user"); if (index < 0) return false;
    this.items = this.items.slice(0, index); this.markStructureChanged(); this.trimAncillary(); this.publishNow(); return true;
  }
  /** Reserve only new history rows. Paging must not reopen a previous cache miss. */
  private reserveThumbs(): void {
    if (!this.thumbStore) return;
    const pending = new Set<string>();
    let reused = false;
    for (const item of this.items) {
      if (item.kind !== "message" || item.role !== "user" || this.userDisplays[item.itemId] || this.userThumbs[item.itemId]) continue;
      if (this.previewForReceipt(item)) { reused = true; continue; }
      if (this.persistedIds.has(item.itemId) && !this.restoringThumbs.has(item.itemId)) continue;
      // The display doc resolves actual chips, including legacy markers and paths.
      const possibleImage = item.richText
        ? item.richText.some(part => typeof part !== "string" && part.type === "image")
        : item.content.some(block => block.type === "text" && (block.text.includes("[") || block.text.includes("@")));
      if (possibleImage) pending.add(item.itemId);
    }
    if (reused) this.trimAncillary();
    this.restoringThumbs = pending;
  }

  finishThumbRead(thumbs: UserThumbMap): void {
    if (!this.restoringThumbs.size && !Object.keys(thumbs).length) return;
    this.restoringThumbs = new Set();
    this.setUserThumbs(thumbs);
  }

  private setUserThumbs(thumbs: UserThumbMap): void {
    // Archive reads and individual live writes can finish in either order.
    this.userThumbs = mergeThumbMaps(this.userThumbs, thumbs);
    this.markStructureChanged(); this.trimAncillary(); this.publishNow();
  }
  getOlderCursor(): OpaqueCursor | undefined { return this.olderCursor; }

  private materializeMessages(): Record<string, LiveMessage> {
    const result: Record<string, LiveMessage> = {};
    for (const message of this.liveMessages.values()) {
      if (message.materialized === undefined || message.dirty) {
        message.materialized = { messageId: message.messageId, turnId: message.turnId, role: message.role, createdAt: message.createdAt, blocks: [...message.blocks.values()].map((block) => {
          if (block.pending.length > 0) {
            block.text += block.pending.join("");
            block.pending = [];
          }
          return { blockId: block.blockId, blockType: block.blockType, text: block.text, ...(block.titles && { titles: true as const }), ...(block.truncated ? { truncated: true } : {}) };
        }), aborted: message.aborted };
        message.dirty = false;
      }
      result[message.messageId] = message.materialized;
    }
    return result;
  }
  private state(): ConversationState {
    return { generation: this.generation, identity: this.identity, items: this.items, liveMessages: this.materializeMessages(), liveTools: this.liveToolsRecord(), liveOrder: this.liveOrder, ...(this.olderCursor === undefined ? {} : { olderCursor: this.olderCursor }), ...(this.headCursor === undefined ? {} : { headCursor: this.headCursor }), hasMoreBefore: this.hasMoreBefore, ...(this.rootBranchNav ? { rootBranchNav: this.rootBranchNav } : {}), hydrateStatus: this.status, ...(this.unavailableReason === undefined ? {} : { unavailableReason: this.unavailableReason }), ...(this.error === undefined ? {} : { error: this.error }), notices: this.notices, pendingUsers: this.pendingUsers, ...(this.lastStreamSeq === undefined ? {} : { lastEventSeq: this.lastStreamSeq }), resyncRequired: this.resyncRequired, ...(this.replayState === undefined ? {} : { replayState: this.replayState }), lastTurnInterrupted: this.lastTurnInterrupted, userDisplays: this.userDisplays as Record<string, ComposerDoc>, userThumbs: this.userThumbs, restoringThumbs: this.restoringThumbs, openTurnItems: Object.fromEntries(this.openTurnItems), ...(this.compacting === undefined ? {} : { compacting: this.compacting }), messageErrors: Object.fromEntries(this.messageErrors) };
  }
  private queuePublish(streaming = false): void {
    if (this.disposed) return;
    this.queuedStreaming ||= streaming;
    this.queuedImmediate ||= !streaming;
    if (this.background) {
      if (!streaming) { this.publishNow(); return; }
      if (this.backgroundTimer === undefined) this.backgroundTimer = setTimeout(() => { this.backgroundTimer = undefined; this.publishNow(); }, 250);
      return;
    }
    if (this.frame !== undefined) return;
    this.frame = this.scheduler.request(() => {
      this.frame = undefined;
      const immediate = this.queuedImmediate;
      const streamingOnly = this.queuedStreaming && !immediate;
      this.queuedStreaming = false;
      this.queuedImmediate = false;
      if (streamingOnly) {
        const now = this.scheduler.now?.() ?? Date.now();
        const minInterval = 1000 / this.streamingCadenceHz();
        if (this.lastPublishedAt !== undefined && now - this.lastPublishedAt + CADENCE_EPSILON_MS < minInterval) {
          this.queuedStreaming = true;
          this.queuePublish(true);
          return;
        }
      }
      this.publishNow();
    });
  }
  private publishNow(): void {
    if (this.disposed) return; if (this.frame !== undefined) { this.scheduler.cancel(this.frame); this.frame = undefined; }
    if (this.backgroundTimer !== undefined) clearTimeout(this.backgroundTimer);
    this.backgroundTimer = undefined;
    this.queuedStreaming = false; this.queuedImmediate = false;
    this.published++;
    this.lastPublishedAt = this.scheduler.now?.() ?? Date.now();
    const state = this.state();
    this.pruneRowCache();
    if (this.persistedRowsDirty) {
      this.persistedIds = new Set(state.items.map((item) => item.itemId));
      this.persistedIndexes = new Map(state.items.map((item, index) => [item.itemId, index]));
      this.persistedRows = buildPersistedTimeline(state, this.rowCache, this.messageTurnIds);
      this.persistedRowsDirty = false;
      this.dirtyPersistedRows.clear();
    } else if (this.dirtyPersistedRows.size > 0) {
      const next = this.persistedRows.slice();
      for (const itemId of this.dirtyPersistedRows) {
        const index = this.persistedIndexes.get(itemId); const item = index === undefined ? undefined : state.items[index];
        if (index !== undefined && item !== undefined) next[index] = buildPersistedTimelineRow(state, item, this.rowCache, this.messageTurnIds.get(itemId));
      }
      this.persistedRows = next;
      this.dirtyPersistedRows.clear();
    }
    const transientRows = buildTransientTimeline(state, this.persistedIds, this.rowCache);
    // Idle transcripts publish the persisted prefix by reference. Only a live
    // tail forces a copy, and then only because `rows` must stay one array.
    const rows = tagTimelineStructure(transientRows.length === 0 ? this.persistedRows : [...this.persistedRows, ...transientRows], this.structureToken, this.shapeToken);
    this.snapshot = { state, rows };
    const metadataDependencies: readonly unknown[] = [state.identity, state.items, state.rootBranchNav, state.olderCursor, state.headCursor, state.hasMoreBefore, state.hydrateStatus, state.unavailableReason, state.error, state.notices, state.pendingUsers, state.resyncRequired, state.replayState, state.lastTurnInterrupted, state.userDisplays, state.userThumbs, state.compacting];
    const metadataChanged = metadataDependencies.length !== this.metadataDependencies.length || metadataDependencies.some((value, index) => value !== this.metadataDependencies[index]);
    if (metadataChanged) { this.metadataDependencies = metadataDependencies; this.metadataSnapshot = this.snapshot; for (const listener of this.metadataListeners) listener(); }
    for (const listener of this.listeners) listener();
  }
  /**
   * Release every buffer the store owns, including the published snapshots.
   *
   * Clearing the working fields is not enough on its own: `snapshot` and
   * `metadataSnapshot` keep the last `state`/`rows` alive, so a store that is
   * still referenced anywhere would hold a whole transcript window through
   * them. `getSnapshot` stays callable after dispose (a render can race an
   * unmount), so they are replaced with an empty snapshot rather than dropped —
   * identity and generation are preserved so a stray read still reads as "this
   * conversation, empty" instead of a null identity.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unregisterDiagnostics?.();
    if (this.backgroundTimer !== undefined) clearTimeout(this.backgroundTimer);
    this.backgroundTimer = undefined;
    if (this.backgroundPublishing && typeof document !== "undefined") document.removeEventListener("visibilitychange", this.visibilityChanged);
    if (this.frame !== undefined) this.scheduler.cancel(this.frame);
    this.frame = undefined;
    this.listeners.clear(); this.metadataListeners.clear();
    this.liveMessages.clear(); this.clearLiveTools(); this.rowCache.clear();
    this.liveOrder = []; this.openTurnItems.clear(); this.messageErrors.clear();
    this.messageTurnIds.clear();
    this.items = []; this.persistedRows = []; this.notices = []; this.pendingUsers = []; this.userDisplays = {}; this.userThumbs = {};
    this.restoringThumbs = new Set();
    this.persistedIds = new Set(); this.persistedIndexes.clear(); this.dirtyPersistedRows.clear();
    this.itemIdCache = undefined;
    this.compacting = undefined;
    this.replayState = undefined;
    this.waitingForCompactionTurnEnd = false;
    this.queuedStreaming = false; this.queuedImmediate = false; this.lastPublishedAt = undefined;
    this.setLastTurnInterrupted(false);
    const empty: ConversationStoreSnapshot = { state: { ...emptyConversationState(this.generation), identity: this.identity }, rows: [] };
    this.snapshot = empty; this.metadataSnapshot = empty; this.metadataDependencies = [];
  }
}
