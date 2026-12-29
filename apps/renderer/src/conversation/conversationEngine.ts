import type { ClientEvent, ConversationItem, ConversationRuntimeEvent, ConversationTranscriptReadPage } from "@omp-studio/client-contract";
import { CONVERSATION_LIMITS, utf8ByteLength } from "@omp-studio/client-contract";
import type { ConversationTarget, TranscriptContentCursor } from "@omp-studio/studio-protocol";
import type { PreviewConversationTree } from "../preview/conversationScenarios";
import { getPreviewConversationTree, getPreviewConvoLive, PREVIEW_CONVO_IDENTITY, previewConversationItems } from "../preview/conversationFixtures";
import { asClientError, identityKey, isStaleCursorError, type ConversationClient, type ConversationIdentity } from "./conversationHost";
import { createConversationSource } from "./conversationSource";
import { canHydratePageInline, ConversationStore } from "./conversationStore";
import { classifyReplayReason, type ConversationState, type PendingUser, type TimelineRow } from "./conversationViewModel";
import { getDefaultThumbStore, type UserThumbStore } from "./userMessageThumbs";
import { registerRendererResource } from "../rendererResources";
import { projectReadsFor } from "../conversationWorkspace/projectReads";
import { sessionSwitchPerformance } from "../sessionSwitchPerformance";
import { isZh } from "../i18n";

export type ConversationEngineInput = {
  readonly preview: boolean; readonly client: ConversationClient | null; readonly identity: ConversationIdentity | null;
  readonly canRead: boolean; readonly runtimeConnected: boolean; readonly previewItems: readonly ConversationItem[];
  /** Hold archive/live I/O while a selected resident session is being activated. */
  readonly deferHydrate?: boolean;
  readonly previewLive?: readonly ConversationRuntimeEvent[]; readonly thumbStore?: UserThumbStore;
  readonly previewTree?: PreviewConversationTree;
};
export type ConversationSnapshot = { readonly state: ConversationState; readonly rows: readonly TimelineRow[]; readonly demo: boolean; readonly loadingOlder: boolean; readonly identityKey: string };
/** Numeric-only counters for the diagnostics sampler; never rows, text or ids. */
export type ConversationEngineDiagnostics = {
  readonly disposed: number;
  readonly rows: number;
  readonly listeners: number;
  readonly metadataListeners: number;
  readonly openBufferEvents: number;
  readonly openBufferBytes: number;
};
export type ConversationEngine = {
  getSnapshot(): ConversationSnapshot; subscribe(listener: () => void): () => void;
  getMetadataSnapshot(): ConversationSnapshot; subscribeMetadata(listener: () => void): () => void;
  start(): void; dispose(): void; loadOlder(): Promise<void>; reload(): Promise<void>; viewSavedHistory(): Promise<void>;
  loadContent(cursor: TranscriptContentCursor, signal: AbortSignal): Promise<void>;
  restoreFromUser(itemId: string): boolean; trackPending(pending: PendingUser): void; failPending(requestId: string, error: string): void; dropPending(requestId: string): void;
  settleOpenTurns(stoppedTurnId?: string): boolean;
  getDiagnostics(): ConversationEngineDiagnostics;
};

let nextGeneration = 1;
/** Engines that started and have not yet been disposed. */
let activeEngines = 0;
export function activeConversationEngineCount(): number { return activeEngines; }
type BufferedConversationEvent = Extract<ClientEvent, { kind: "conversation.changed" }>;
const OPEN_BUFFER_MAX_BYTES = 2 * 1024 * 1024;
const MAX_AUTO_RESYNC_ATTEMPTS = 2;

export function createConversationEngine(input: ConversationEngineInput): ConversationEngine {
  const generation = nextGeneration++;
  const identity: ConversationIdentity | null = input.preview ? PREVIEW_CONVO_IDENTITY : input.identity;
  const thumbStore = input.thumbStore ?? getDefaultThumbStore();
  const store = new ConversationStore({
    target: { sessionId: identity?.sessionId ?? ("unavailable" as ConversationIdentity["sessionId"]) }, identity, generation,
    ...(!input.preview && identity && { thumbStore }),
  }, "on-start");
  const listeners = new Set<() => void>();
  const metadataListeners = new Set<() => void>();
  let transportUnsubscribe: (() => void) | undefined;
  let started = false; let disposed = false; let loadingOlder = false; let run = 0; let thumbRead = 0;
  let initialCachedPage: ConversationTranscriptReadPage | undefined;
  const storeUnsubscribe = store.subscribe(() => publish());
  let metadataSnapshot: ConversationSnapshot;
  const storeMetadataUnsubscribe = store.subscribeMetadata(() => {
    if (disposed) return;
    const value = store.getMetadataSnapshot(); metadataSnapshot = { ...value, demo: input.preview, loadingOlder, identityKey: identityKey(value.state.identity) };
    for (const listener of metadataListeners) listener();
  });
  let liveTarget: ConversationTarget | undefined; let conversationSessionId: string | undefined; let watermark = 0;
  let buffer: BufferedConversationEvent[] = []; let bufferBytes = 0; let bufferOverflowed = false;
  let savedHistoryOnly = false;
  let replayResyncOnTurnEnd = false;
  let autoResyncAttempts = 0;
  let snapshot: ConversationSnapshot = { ...store.getSnapshot(), demo: input.preview, loadingOlder: false, identityKey: identityKey(identity) };
  let unregisterDiagnostics: (() => void) | undefined;
  metadataSnapshot = { ...store.getMetadataSnapshot(), demo: input.preview, loadingOlder: false, identityKey: identityKey(identity) };

  function publish(): void {
    if (disposed) return;
    snapshot = { ...store.getSnapshot(), demo: input.preview, loadingOlder, identityKey: identityKey(store.getSnapshot().state.identity) };
    for (const listener of listeners) listener();
  }
  function triggerBoundedAutoResync(reason: string): void {
    if (savedHistoryOnly) return;
    if (autoResyncAttempts < MAX_AUTO_RESYNC_ATTEMPTS) {
      autoResyncAttempts += 1;
      store.requireResync(reason);
      void hydrate(true, { autoRetry: true });
      return;
    }
    store.setReplayState({ mode: "resync-failed", reason: classifyReplayReason(reason), detail: reason });
  }
  function applyLiveEvent(event: BufferedConversationEvent): void {
    if (savedHistoryOnly) return;
    if (event.streamSeq <= watermark) return;
    if (event.streamSeq !== watermark + 1) {
      triggerBoundedAutoResync(isZh() ? "对话流序号不连续，正在重新同步。" : "Conversation stream sequence gap detected; resyncing.");
      return;
    }
    watermark = event.streamSeq;
    store.applyEvent(event.update, event.streamSeq);
    if (replayResyncOnTurnEnd && (event.update.kind === "conversation.turn.completed" || event.update.kind === "conversation.turn.aborted")) {
      replayResyncOnTurnEnd = false;
      void hydrate(true, { autoRetry: true, fromTurnEnd: true });
    }
  }
  function onEvent(event: ClientEvent): void {
    if (savedHistoryOnly) return;
    if (event.kind === "resync.required") { triggerBoundedAutoResync(event.reason); return; }
    if (event.kind !== "conversation.changed") return;
    if (conversationSessionId === undefined) {
      const bytes = utf8ByteLength(JSON.stringify(event));
      if (bytes > OPEN_BUFFER_MAX_BYTES) { buffer = []; bufferBytes = 0; bufferOverflowed = true; return; }
      buffer.push(event); bufferBytes += bytes;
      while (bufferBytes > OPEN_BUFFER_MAX_BYTES && buffer.length > 0) {
        bufferOverflowed = true;
        bufferBytes -= utf8ByteLength(JSON.stringify(buffer.shift()));
      }
      return;
    }
    if (event.sessionId !== conversationSessionId) return;
    applyLiveEvent(event);
  }
  async function loadThumbs(token: number, sessionId: string): Promise<void> {
    const current = ++thumbRead;
    const itemIds = store.getSnapshot().state.items.filter(item => item.kind === "message" && item.role === "user").map(item => item.itemId);
    const thumbs = await thumbStore.load(sessionId, itemIds).catch(() => ({}));
    if (!disposed && token === run && current === thumbRead) store.finishThumbRead(thumbs);
  }
  function displayCachedPage(page: ConversationTranscriptReadPage): void {
    store.hydrate(page);
    store.setLoading(true);
    sessionSwitchPerformance.mark("conversation.cacheDisplay", { rows: page.items.length });
  }
  async function hydrate(resyncing = false, options: { readonly autoRetry?: boolean; readonly fromTurnEnd?: boolean } = {}): Promise<void> {
    if (disposed) return;
    const token = ++run; loadingOlder = false; buffer = []; bufferBytes = 0; bufferOverflowed = false; conversationSessionId = undefined; watermark = 0;
    if (identity === null) { store.setUnavailable(isZh() ? "当前没有活动会话。" : "No active conversation."); return; }
    const current = () => !disposed && token === run;
    const cached = token === 1 ? initialCachedPage : undefined;
    let cachedDisplay: Promise<void> | undefined;
    if (cached && cached.items.length > 0 && snapshot.rows.length === 0) {
      const display = () => { if (current()) displayCachedPage(cached); };
      const work = store.preparePage(cached, current);
      if (work) cachedDisplay = work.then(display);
      else display();
    }
    if (input.deferHydrate) {
      if (cachedDisplay) await cachedDisplay;
      if (current()) {
        store.setLoading(false);
        if (cached) void loadThumbs(token, identity.sessionId);
      }
      return;
    }
    if (input.preview) {
      const live = input.previewTree && !input.previewTree.untouched ? [] : input.previewLive ?? [];
      store.setLoading(resyncing); store.hydrate(input.previewTree?.page() ?? { items: input.previewItems, headCursor: "preview" as never, hasMoreBefore: false }, live.map((update, index) => ({ streamSeq: index + 1, update })), live.length); return;
    }
    if (!input.canRead || input.client === null) { store.setUnavailable(isZh() ? "当前环境无法读取对话。" : "Cannot read conversations in this environment."); return; }
    store.setLoading(resyncing || initialCachedPage !== undefined);
    const source = createConversationSource(input.client);
    const target = !savedHistoryOnly && input.runtimeConnected && identity.runtimeEpoch !== undefined ? { kind: "session" as const, sessionId: identity.sessionId } : undefined;
    liveTarget = target;
    try {
      if (target) {
        const opening = source.open(target, CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_DEFAULT);
        const opened = cachedDisplay ? (await Promise.all([opening, cachedDisplay]))[0] : await opening;
        if (disposed || token !== run) return;
        const work = store.preparePage(opened.page, current);
        if (work) await work;
        if (!current()) return;
        const resolvedSessionId = opened.target.conversationSessionId; conversationSessionId = resolvedSessionId; store.resolveTarget(resolvedSessionId, opened.page.runtimeEpoch);
        watermark = opened.live.watermark;
        if (opened.live.status === "resyncRequired") {
          store.hydrate(opened.page, [], watermark);
          const reason = classifyReplayReason(opened.live.reason);
          const exhausted = options.fromTurnEnd === true || resyncing;
          replayResyncOnTurnEnd = !exhausted;
          store.setReplayState({
            mode: exhausted ? "resync-failed" : "limited",
            reason,
            detail: opened.live.reason,
          });
        } else {
          autoResyncAttempts = 0;
          replayResyncOnTurnEnd = false;
          store.hydrate(opened.page, opened.live.events.map((event) => ({ streamSeq: event.streamSeq, update: event.update })), watermark);
        }
        initialCachedPage = undefined;
        const buffered = buffer; const overflowed = bufferOverflowed; buffer = []; bufferBytes = 0; bufferOverflowed = false;
        if (overflowed) { triggerBoundedAutoResync(isZh() ? "打开对话期间的事件缓冲已满，正在重新同步。" : "Event buffer filled while opening conversation; resyncing."); return; }
        for (const event of buffered) if (event.sessionId === conversationSessionId) applyLiveEvent(event);
      } else {
        const reading = source.readArchive(identity.sessionId, undefined, undefined, CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_DEFAULT);
        const page = cachedDisplay ? (await Promise.all([reading, cachedDisplay]))[0] : await reading;
        if (!current()) return;
        if (token === 1 && page === initialCachedPage) store.confirmHydrated();
        else {
          const work = store.preparePage(page, current);
          if (work) await work;
          if (!current()) return;
          store.hydrate(page);
        }
        if (savedHistoryOnly) store.setReplayState({ mode: "saved-history" });
        conversationSessionId = identity.sessionId;
        initialCachedPage = undefined;
      }
      void loadThumbs(token, identity.sessionId);
    } catch (cause) {
      if (disposed || token !== run) return;
      try {
        const page = await source.readArchive(identity.sessionId, undefined, undefined, CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_DEFAULT);
        if (cachedDisplay) await cachedDisplay;
        const work = store.preparePage(page, current);
        if (work) await work;
        if (!current()) return;
        liveTarget = undefined; conversationSessionId = identity.sessionId; store.hydrate(page);
        if (options.autoRetry || savedHistoryOnly) {
          store.setReplayState(savedHistoryOnly
            ? { mode: "saved-history" }
            : { mode: "resync-failed", reason: "resync-failed", detail: asClientError(cause).message });
        }
        void loadThumbs(token, identity.sessionId);
      } catch (fallbackCause) {
        if (current()) {
          const hadRows = snapshot.rows.length > 0;
          if (hadRows && (options.autoRetry || savedHistoryOnly)) {
            store.setReplayState({ mode: "resync-failed", reason: "resync-failed", detail: asClientError(fallbackCause ?? cause).message });
          } else {
            store.setError(asClientError(fallbackCause ?? cause));
          }
          if (cached) void loadThumbs(token, identity.sessionId);
        }
      }
    }
  }
  async function viewSavedHistory(): Promise<void> {
    if (disposed) return;
    if (input.preview) {
      store.setReplayState({ mode: "saved-history" });
      return;
    }
    if (identity === null || !input.canRead || input.client === null) return;
    const previousReason = store.getSnapshot().state.replayState?.reason;
    savedHistoryOnly = true;
    replayResyncOnTurnEnd = false;
    liveTarget = undefined;
    const token = ++run;
    loadingOlder = false;
    buffer = []; bufferBytes = 0; bufferOverflowed = false;
    const current = () => !disposed && token === run;
    const source = createConversationSource(input.client);
    try {
      const page = await source.readArchive(identity.sessionId, undefined, undefined, CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_DEFAULT);
      const work = store.preparePage(page, current);
      if (work) await work;
      if (!current()) return;
      conversationSessionId = identity.sessionId;
      store.hydrate(page);
      store.setReplayState({ mode: "saved-history", ...(previousReason === undefined ? {} : { reason: previousReason }) });
      void loadThumbs(token, identity.sessionId);
    } catch (cause) {
      if (!current()) return;
      const error = asClientError(cause);
      if (snapshot.rows.length > 0) {
        store.setReplayState({ mode: "resync-failed", reason: "resync-failed", detail: error.message });
      } else {
        store.setError(error);
      }
    }
  }
  async function loadOlder(): Promise<void> {
    if (disposed || loadingOlder || input.client === null) return; const cursor = store.getOlderCursor(); if (cursor === undefined) return;
    loadingOlder = true; publish(); metadataSnapshot = { ...store.getMetadataSnapshot(), demo: input.preview, loadingOlder, identityKey: identityKey(store.getMetadataSnapshot().state.identity) }; for (const listener of metadataListeners) listener(); const token = run; const source = createConversationSource(input.client);
    try {
      const page = liveTarget !== undefined && input.runtimeConnected ? await source.readLiveOlder(liveTarget, cursor, CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_DEFAULT) : await source.readArchive(identity!.sessionId, undefined, cursor, CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_DEFAULT);
      const work = store.preparePage(page, () => !disposed && token === run);
      if (work) await work;
      if (!disposed && token === run) { store.prepend(page); void loadThumbs(token, identity!.sessionId); }
    } catch (cause) {
      if (disposed || token !== run) return;
      const error = asClientError(cause);
      if (isStaleCursorError(error)) await hydrate(true);
      else store.setError(error, "loadOlder");
    }
    finally { if (!disposed && token === run) { loadingOlder = false; publish(); metadataSnapshot = { ...store.getMetadataSnapshot(), demo: input.preview, loadingOlder, identityKey: identityKey(store.getMetadataSnapshot().state.identity) }; for (const listener of metadataListeners) listener(); } }
  }

  // Preview data is already available. Publish it before the first render so
  // a locale change does not briefly replace the mounted transcript with an empty view.
  if (input.preview) void hydrate();
  else if (input.canRead && input.client && identity) {
    const cached = projectReadsFor(input.client)?.page(identity.sessionId, identity.transcriptRevision);
    if (cached) {
      initialCachedPage = cached;
      if (canHydratePageInline(cached)) displayCachedPage(cached);
    }
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) { if (disposed) return () => {}; listeners.add(listener); return () => listeners.delete(listener); },
    getMetadataSnapshot: () => metadataSnapshot,
    subscribeMetadata(listener) { if (disposed) return () => {}; metadataListeners.add(listener); return () => metadataListeners.delete(listener); },
    start() {
      if (started || disposed) return;
      started = true;
      activeEngines++;
      store.start();
      unregisterDiagnostics = registerRendererResource("engines", () => ({ rows: snapshot.rows.length, listeners: listeners.size + metadataListeners.size,
        openBufferEvents: buffer.length, openBufferBytes: bufferBytes }));
      if (input.preview) { transportUnsubscribe = input.previewTree?.subscribe(() => { void hydrate(); }); return; }
      if (input.client !== null) transportUnsubscribe = createConversationSource(input.client).subscribe(onEvent);
      void hydrate();
    },
    /**
     * Release everything, including the snapshots this engine published.
     *
     * The store already swaps its own snapshots for empty ones on dispose, but
     * `snapshot` / `metadataSnapshot` here are separate closures that would keep
     * the last `rows` alive for as long as anyone still holds the engine (a
     * ConversationPane mid-unmount, a retained `previous` ref). They are
     * replaced — not dropped — so a racing `getSnapshot()` still reads "this
     * conversation, empty" with identity and generation intact. Listeners are
     * cleared first so nobody is told about the blanking.
     */
    dispose() {
      if (disposed) return; disposed = true; run += 1;
      unregisterDiagnostics?.();
      transportUnsubscribe?.(); transportUnsubscribe = undefined;
      storeUnsubscribe(); storeMetadataUnsubscribe();
      listeners.clear(); metadataListeners.clear();
      store.dispose();
      const empty = { ...store.getSnapshot(), demo: input.preview, loadingOlder: false, identityKey: identityKey(store.getSnapshot().state.identity) };
      snapshot = empty; metadataSnapshot = empty;
      buffer = []; bufferBytes = 0; bufferOverflowed = false; loadingOlder = false;
      liveTarget = undefined; conversationSessionId = undefined; watermark = 0;
      savedHistoryOnly = false; replayResyncOnTurnEnd = false; autoResyncAttempts = 0;
      initialCachedPage = undefined;
      if (started) activeEngines--;
    },
    getDiagnostics: () => ({ disposed: disposed ? 1 : 0, rows: snapshot.rows.length, listeners: listeners.size, metadataListeners: metadataListeners.size, openBufferEvents: buffer.length, openBufferBytes: bufferBytes }),
    loadOlder,
    async loadContent(cursor, signal) {
      if (input.preview || !input.client || !identity || disposed) return;
      const token = run;
      try {
        const page = await createConversationSource(input.client).readContent(liveTarget, identity.sessionId, undefined, cursor, signal);
        if (!disposed && !signal.aborted && token === run) store.mergeContent(cursor, page);
      } catch (cause) {
        if (disposed || signal.aborted || token !== run) return;
        if (!isStaleCursorError(asClientError(cause))) throw cause;
        await hydrate(true);
      }
    },
    reload: () => {
      savedHistoryOnly = false;
      replayResyncOnTurnEnd = false;
      autoResyncAttempts = 0;
      return hydrate(true);
    },
    viewSavedHistory,
    restoreFromUser: (itemId) => input.preview && store.restoreFromUser(itemId),
    trackPending: (pending) => store.trackPending(pending),
    failPending: (requestId, error) => store.failPending(requestId, error),
    dropPending: (requestId) => store.dropPending(requestId),
    settleOpenTurns: (stoppedTurnId) => store.settleOpenTurns(stoppedTurnId),
  };
}

export function defaultConversationEngineInput(input: Omit<ConversationEngineInput, "previewItems" | "previewLive"> & { readonly previewThreadId?: string; readonly zh?: boolean | undefined }): ConversationEngineInput {
  const previewZh = input.zh ?? isZh();
  // Only `t1` is the streaming demo. Handing the live fixture to every preview
  // thread pins `running` true everywhere, which turns the send button into the
  // stop button and hides the paused-continue state entirely.
  return { ...input, ...(input.preview ? { previewTree: getPreviewConversationTree(input.previewThreadId, previewZh) } : {}), previewItems: input.preview ? previewConversationItems(input.previewThreadId, previewZh) : [], ...(input.preview && input.previewThreadId === "t1" ? { previewLive: getPreviewConvoLive(previewZh) } : {}) };
}
