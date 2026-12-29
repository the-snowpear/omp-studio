import type { ClientEvent, ConversationItem, SessionId, StudioClient } from "@omp-studio/client-contract";
import { CONVERSATION_LIMITS, utf8ByteLength } from "@omp-studio/client-contract";
import type { AgentId, ConversationTarget, TranscriptContentCursor } from "@omp-studio/studio-protocol";
import { previewSubagentConversationItems, previewSubagentConversationStream } from "../preview/subagentConversation";
import { asClientError, identityKey, isStaleCursorError } from "./conversationHost";
import { createConversationSource } from "./conversationSource";
import { ConversationStore } from "./conversationStore";
import { classifyReplayReason, type ConversationState, type TimelineRow } from "./conversationViewModel";
import type { SubagentHubTarget } from "./subagentMeta";
import { registerRendererResource } from "../rendererResources";
import { isZh } from "../i18n";

export type SubagentConversationClient = Pick<StudioClient, "query" | "subscribe">;
export type SubagentConversationEngineInput = { readonly preview: boolean; readonly previewStream?: boolean; readonly previewItems: readonly ConversationItem[]; readonly client: SubagentConversationClient | null; readonly target: SubagentHubTarget | null; readonly runtimeConnected: boolean; readonly parentSessionId?: SessionId; readonly liveSessionId?: SessionId };
export type SubagentConversationSnapshot = { readonly state: ConversationState; readonly rows: readonly TimelineRow[]; readonly demo: boolean; readonly loadingOlder: boolean; readonly identityKey: string };
/** Numeric-only counters for the diagnostics sampler; never rows, text or ids. */
export type SubagentConversationEngineDiagnostics = { readonly disposed: number; readonly rows: number; readonly listeners: number; readonly openBufferEvents: number; readonly openBufferBytes: number };
export type SubagentConversationEngine = { loadContent(cursor: TranscriptContentCursor, signal: AbortSignal): Promise<void>; getSnapshot(): SubagentConversationSnapshot; subscribe(listener: () => void): () => void; start(): void; setActive(active: boolean, connected: boolean): void; dispose(): void; loadOlder(): Promise<void>; reload(): Promise<void>; viewSavedHistory(): Promise<void>; getDiagnostics(): SubagentConversationEngineDiagnostics };

let generation = 10_000;
/** Engines created and not yet disposed; only the open subagent pane should hold one. */
let activeEngines = 0;
export function activeSubagentConversationEngineCount(): number { return activeEngines; }
const OPEN_BUFFER_MAX_BYTES = 2 * 1024 * 1024;
const MAX_AUTO_RESYNC_ATTEMPTS = 2;
export function createSubagentConversationEngine(input: SubagentConversationEngineInput): SubagentConversationEngine {
  const parentSessionId = input.parentSessionId ?? input.liveSessionId;
  const initialSessionId = parentSessionId ?? ("unavailable" as SessionId);
  const store = new ConversationStore({ target: { sessionId: initialSessionId, ...(input.target === null ? {} : { agentId: input.target.agentId }) }, identity: parentSessionId === undefined ? null : { sessionId: parentSessionId }, generation: generation++ }, "on-start");
  const listeners = new Set<() => void>(); let disposed = false; let started = false; let loadingOlder = false; let token = 0;
  let active = false;
  let connected = input.runtimeConnected;
  let unsubscribe: (() => void) | undefined; let conversationSessionId: SessionId | undefined; let watermark = 0; let buffered: Array<Extract<ClientEvent, { kind: "conversation.changed" }>> = []; let bufferedBytes = 0; let bufferOverflowed = false;
  let liveTarget: ConversationTarget | undefined;
  let savedHistoryOnly = false;
  let replayResyncOnTurnEnd = false;
  let autoResyncAttempts = 0;
  let previewTimers: Array<ReturnType<typeof setTimeout>> = [];
  function stopPreviewStream(): void { previewTimers.forEach(clearTimeout); previewTimers = []; }
  let snapshot: SubagentConversationSnapshot = { ...store.getSnapshot(), demo: input.preview, loadingOlder, identityKey: identityKey(store.getSnapshot().state.identity) };
  const offStore = store.subscribe(() => publish());
  let unregisterDiagnostics: (() => void) | undefined;
  function publish(): void { if (disposed) return; const value = store.getSnapshot(); snapshot = { ...value, demo: input.preview, loadingOlder, identityKey: identityKey(value.state.identity) }; for (const listener of listeners) listener(); }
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
  function applyLiveEvent(event: Extract<ClientEvent, { kind: "conversation.changed" }>): void {
    if (savedHistoryOnly) return;
    if (event.streamSeq <= watermark) return;
    if (event.streamSeq !== watermark + 1) {
      triggerBoundedAutoResync(isZh() ? "子 Agent 对话流序号不连续，正在重新同步。" : "Subagent conversation stream sequence gap detected; resyncing.");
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
    if (!active || disposed || savedHistoryOnly) return;
    if (event.kind === "resync.required") { triggerBoundedAutoResync(event.reason); return; }
    if (event.kind !== "conversation.changed") return;
    if (conversationSessionId === undefined) {
      const bytes = utf8ByteLength(JSON.stringify(event));
      if (bytes > OPEN_BUFFER_MAX_BYTES) { buffered = []; bufferedBytes = 0; bufferOverflowed = true; return; }
      buffered.push(event); bufferedBytes += bytes;
      while (bufferedBytes > OPEN_BUFFER_MAX_BYTES && buffered.length > 0) { bufferOverflowed = true; bufferedBytes -= utf8ByteLength(JSON.stringify(buffered.shift())); }
      return;
    }
    if (event.sessionId !== conversationSessionId) return;
    applyLiveEvent(event);
  }
  async function hydrate(resyncing = false, options: { readonly autoRetry?: boolean; readonly fromTurnEnd?: boolean } = {}): Promise<void> {
    if (disposed || !active) return;
    const current = ++token; loadingOlder = false; buffered = []; bufferedBytes = 0; bufferOverflowed = false; conversationSessionId = undefined; watermark = 0;
    const isCurrent = () => !disposed && current === token;
    if (input.target === null) { store.setUnavailable(isZh() ? "没有可读取的子 Agent 对话。" : "No subagent conversation available."); return; }
    store.setLoading(resyncing);
    if (input.preview) {
      stopPreviewStream();
      const sessionId = `preview-child:${parentSessionId ?? "preview"}:${input.target.agentId}` as SessionId;
      store.resolveTarget(sessionId);
      store.hydrate({ items: input.previewItems, headCursor: "preview" as never, hasMoreBefore: false });
      if (input.previewStream) previewTimers = previewSubagentConversationStream(input.target.agentId, sessionId).map(({ afterMs, event }, index) =>
        setTimeout(() => store.applyEvent(event, index + 1), afterMs));
      return;
    }
    if (parentSessionId === undefined) { store.setUnavailable(isZh() ? "没有可读取的子 Agent 对话。" : "No subagent conversation available."); return; }
    if (input.client === null) { store.setUnavailable(isZh() ? "当前环境无法读取子 Agent 对话。" : "Cannot read subagent conversations in this environment."); return; }
    const source = createConversationSource(input.client);
    const target: ConversationTarget = { kind: "agent", parentSessionId, agentId: input.target.agentId as AgentId };
    liveTarget = undefined;
    try {
      if (!savedHistoryOnly && connected && input.liveSessionId === parentSessionId) {
        liveTarget = target;
        const opened = await source.open(target, CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_DEFAULT);
        const work = store.preparePage(opened.page, isCurrent);
        if (work) await work;
        if (!isCurrent()) return;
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
        const queued = buffered; const overflowed = bufferOverflowed; buffered = []; bufferedBytes = 0; bufferOverflowed = false;
        if (overflowed) { triggerBoundedAutoResync(isZh() ? "打开子 Agent 对话期间的事件缓冲已满，正在重新同步。" : "Event buffer filled while opening subagent conversation; resyncing."); return; }
        for (const event of queued) if (event.sessionId === conversationSessionId) applyLiveEvent(event);
      } else {
        const page = await source.readArchive(parentSessionId, input.target.agentId, undefined, CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_DEFAULT);
        const work = store.preparePage(page, isCurrent);
        if (work) await work;
        if (!isCurrent()) return;
        conversationSessionId = page.sessionId; store.resolveTarget(page.sessionId); store.hydrate(page);
        if (savedHistoryOnly) store.setReplayState({ mode: "saved-history" });
      }
    } catch (cause) {
      if (disposed || current !== token) return;
      liveTarget = undefined;
      try {
        const page = await source.readArchive(parentSessionId, input.target.agentId, undefined, CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_DEFAULT);
        const work = store.preparePage(page, isCurrent);
        if (work) await work;
        if (!isCurrent()) return;
        conversationSessionId = page.sessionId; store.resolveTarget(page.sessionId); store.hydrate(page);
        if (options.autoRetry || savedHistoryOnly) {
          store.setReplayState(savedHistoryOnly
            ? { mode: "saved-history" }
            : { mode: "resync-failed", reason: "resync-failed", detail: asClientError(cause).message });
        }
      } catch (fallback) {
        if (!disposed && current === token) {
          if (snapshot.rows.length > 0 && (options.autoRetry || savedHistoryOnly)) {
            store.setReplayState({ mode: "resync-failed", reason: "resync-failed", detail: asClientError(fallback ?? cause).message });
          } else {
            store.setError(asClientError(fallback ?? cause));
          }
        }
      }
    }
  }
  async function viewSavedHistory(): Promise<void> {
    if (disposed) return;
    if (input.preview) { store.setReplayState({ mode: "saved-history" }); return; }
    if (input.target === null || parentSessionId === undefined || input.client === null) return;
    const previousReason = store.getSnapshot().state.replayState?.reason;
    savedHistoryOnly = true;
    replayResyncOnTurnEnd = false;
    liveTarget = undefined;
    const current = ++token;
    loadingOlder = false;
    buffered = []; bufferedBytes = 0; bufferOverflowed = false;
    const isCurrent = () => !disposed && current === token;
    const source = createConversationSource(input.client);
    try {
      const page = await source.readArchive(parentSessionId, input.target.agentId, undefined, CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_DEFAULT);
      const work = store.preparePage(page, isCurrent);
      if (work) await work;
      if (!isCurrent()) return;
      conversationSessionId = page.sessionId; store.resolveTarget(page.sessionId); store.hydrate(page);
      store.setReplayState({ mode: "saved-history", ...(previousReason === undefined ? {} : { reason: previousReason }) });
    } catch (cause) {
      if (!isCurrent()) return;
      const error = asClientError(cause);
      if (snapshot.rows.length > 0) store.setReplayState({ mode: "resync-failed", reason: "resync-failed", detail: error.message });
      else store.setError(error);
    }
  }
  async function loadOlder(): Promise<void> {
    if (disposed || !active || loadingOlder || input.client === null || input.target === null || parentSessionId === undefined) return;
    const cursor = store.getOlderCursor(); if (cursor === undefined) return; loadingOlder = true; publish(); const current = token; const source = createConversationSource(input.client);
    try {
      const page = liveTarget !== undefined && connected ? await source.readLiveOlder(liveTarget, cursor, CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_DEFAULT) : await source.readArchive(parentSessionId, input.target.agentId, cursor, CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_DEFAULT);
      const work = store.preparePage(page, () => !disposed && current === token);
      if (work) await work;
      if (!disposed && current === token) store.prepend(page);
    } catch (cause) {
      if (disposed || current !== token) return;
      const error = asClientError(cause);
      if (isStaleCursorError(error)) await hydrate(true);
      else store.setError(error, "loadOlder");
    }
    finally { if (!disposed && current === token) { loadingOlder = false; publish(); } }
  }
  function setActive(next: boolean, online: boolean): void {
    if (disposed || (started && next === active && online === connected)) return;
    const wasStarted = started;
    active = next; connected = online;
    token += 1;
    stopPreviewStream();
    unsubscribe?.(); unsubscribe = undefined;
    buffered = []; bufferedBytes = 0; loadingOlder = false;
    if (!active) return;
    if (!wasStarted) {
      activeEngines++;
      store.start();
      unregisterDiagnostics = registerRendererResource("engines", () => ({ rows: snapshot.rows.length, listeners: listeners.size,
        openBufferEvents: buffered.length, openBufferBytes: bufferedBytes }));
    }
    started = true;
    if (!input.preview && input.client !== null && connected) unsubscribe = createConversationSource(input.client).subscribe(onEvent);
    // Offline leaves the already-read conversation visible. A cold historical
    // target can still read its archive without a live Runtime.
    if (connected || !wasStarted || input.preview) void hydrate(snapshot.rows.length > 0);
  }
  return {
    getSnapshot: () => snapshot, subscribe(listener) { if (disposed) return () => {}; listeners.add(listener); return () => listeners.delete(listener); },
    start() { setActive(true, input.runtimeConnected); },
    setActive,
    // Same shape as the main engine's dispose: listeners go first so the
    // blanking is never broadcast, then the published snapshot is replaced by
    // the store's empty one so a retained engine cannot hold the child transcript.
    dispose() {
      if (disposed) return; disposed = true; token += 1;
      unregisterDiagnostics?.();
      stopPreviewStream();
      unsubscribe?.(); unsubscribe = undefined; offStore(); listeners.clear();
      store.dispose();
      const value = store.getSnapshot();
      snapshot = { ...value, demo: input.preview, loadingOlder: false, identityKey: identityKey(value.state.identity) };
      buffered = []; bufferedBytes = 0; bufferOverflowed = false; loadingOlder = false;
      liveTarget = undefined; conversationSessionId = undefined; watermark = 0;
      savedHistoryOnly = false; replayResyncOnTurnEnd = false; autoResyncAttempts = 0;
      if (started) activeEngines--;
    },
    loadOlder,
    async loadContent(cursor, signal) {
      if (input.preview || !input.client || !input.target || !parentSessionId || disposed || !active) return;
      const current = token;
      try {
        const page = await createConversationSource(input.client).readContent(connected ? liveTarget : undefined,
          parentSessionId, input.target.agentId, cursor, signal);
        if (!disposed && !signal.aborted && current === token) store.mergeContent(cursor, page);
      } catch (cause) {
        if (disposed || signal.aborted || current !== token) return;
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
    getDiagnostics: () => ({ disposed: disposed ? 1 : 0, rows: snapshot.rows.length, listeners: listeners.size, openBufferEvents: buffered.length, openBufferBytes: bufferedBytes }),
  };
}

export function subagentEngineInput(input: Omit<SubagentConversationEngineInput, "previewItems">): SubagentConversationEngineInput {
  return { ...input, previewItems: input.preview && input.target !== null ? previewSubagentConversationItems(input.target.agentId) : [] };
}
