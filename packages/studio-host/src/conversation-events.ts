import {
  CONVERSATION_LIMITS,
  advanceToolOutputGap,
  fitUpdateMetadata,
  toolOwnerKey,
  truncateUtf8,
  utf8ByteLength,
  type ConversationRuntimeEvent,
  type StudioEventEnvelope,
} from "@omp-studio/studio-protocol";
import { ReplayTextBuffer } from "./replay-text-buffer.js";
import { ConversationCoalescer, toolUpdateMetadata, type ToolUpdate, type ConversationCoalescerOptions } from "./conversation-coalescer.js";

export const CONVERSATION_RUNTIME_EVENT_KINDS = [
  "conversation.message.started",
  "conversation.message.delta",
  "conversation.message.completed",
  "conversation.tool.started",
  "conversation.tool.updated",
  "conversation.tool.completed",
  "conversation.turn.completed",
  "conversation.turn.aborted",
  "conversation.compaction.started",
  "conversation.compaction.completed",
  "conversation.notice",
] as const satisfies readonly ConversationRuntimeEvent["kind"][];

export const CONVERSATION_REPLAY_EVENT_LIMIT = CONVERSATION_LIMITS.LIVE_REPLAY_MAX_EVENTS;
/** Includes event envelopes and retained coalesced text, measured as UTF-8 JSON. */
export const CONVERSATION_REPLAY_MAX_BYTES = CONVERSATION_LIMITS.LIVE_REPLAY_MAX_BYTES;
export const CONVERSATION_REPLAY_GLOBAL_MAX_BYTES = 16 * 1024 * 1024;
export const CONVERSATION_REPLAY_SESSION_LIMIT = 32;

export function isAllowListedConversationKind(kind: unknown): kind is ConversationRuntimeEvent["kind"] {
  return typeof kind === "string" && (CONVERSATION_RUNTIME_EVENT_KINDS as readonly string[]).includes(kind);
}

export interface StudioConversationForward {
  readonly envelope: StudioEventEnvelope<ConversationRuntimeEvent>;
  /** Monotonic within one conversation session and Runtime controller lifetime. */
  readonly streamSeq: number;
}

type ToolEvent = Extract<ConversationRuntimeEvent, { kind: `conversation.tool.${string}` }>;
type ToolCompletion = Extract<ToolEvent, { kind: "conversation.tool.completed" }>;
type ToolSlot = {
  turnId: string;
  messageId?: string;
  toolCallId: string;
  jobId?: string;
  presentation?: "reply";
  state: "started" | "running" | "settled";
};

function toolJob(event: ToolCompletion) {
  return (event.result.data as { async?: { jobId?: string; state?: string } } | undefined)?.async;
}

function toolKeys(id: string) {
  return [`tool-started:${id}`, `tool-updated:${id}`, `tool-completed:${id}`];
}

function advancesTurn(event: ConversationRuntimeEvent, current?: string) {
  return current === undefined || event.kind === "conversation.message.started" || event.kind === "conversation.message.delta";
}

type ReplaySession = {
  readonly tools: Map<string, ToolSlot>;
  incomplete?: boolean;
  turnId?: string;
  terminal?: boolean;
  overflowed?: boolean;
  byteSize: number;
  readonly events: Map<string, StudioConversationForward>;
  readonly eventBytes: Map<string, number>;
  readonly deltaChunks: Map<string, { totalBytes: number; lastChunkBytes: number; lastKey: string; nextIndex: number }>;
  readonly toolBuffers: Map<string, ReplayTextBuffer>;
};

function turnIdOf(event: ConversationRuntimeEvent): string | undefined {
  return "turnId" in event ? event.turnId : undefined;
}

function cloneNonPrimitiveFields<T extends Record<string, unknown>>(value: T): T {
  let copy: Record<string, unknown> | undefined;
  for (const key of Object.keys(value)) {
    const field = value[key];
    if (field !== null && typeof field === "object") {
      if (copy === undefined) copy = { ...value };
      copy[key] = structuredClone(field);
    }
  }
  return (copy ?? value) as T;
}

/**
 * Live conversation fan-out. Besides current delivery, it retains a bounded,
 * normalized reconstruction of each session's open turn. Desktop session
 * selection can explicitly replay that reconstruction after publishing the
 * selected Runtime identity; ordinary facade reloads do not replay it.
 */
export class ConversationEventFanout {
  readonly #listeners = new Set<(event: StudioConversationForward) => void>();
  readonly #resyncListeners = new Set<(reason: string) => void>();
  readonly #replay = new Map<string, ReplaySession>();
  readonly #streamSeq = new Map<string, number>();
  /** Includes frames queued by the coalescer, before they receive streamSeq. */
  readonly #receivedTurns = new Map<string, string>();
  readonly #evictedTurns = new Map<string, string | undefined>();
  readonly #lastActivity = new Map<string, number>();
  #activitySeq = 0;
  #replayBytes = 0;
  #epoch: number | undefined;
  readonly #coalescer: ConversationCoalescer;

  constructor(readonly options: { readonly incrementalToolReplay?: boolean; readonly backgroundCoalescing?: boolean;
    readonly timers?: Pick<ConversationCoalescerOptions, "setTimer" | "clearTimer">;
    /** Slice budget / scheduler for bulk flushes (tests inject a manual one). */
    readonly delivery?: Pick<ConversationCoalescerOptions, "schedule" | "cancelSchedule" | "sliceEvents" | "sliceMs" | "now"> } = {}) {
    this.#coalescer = new ConversationCoalescer({ ...options.timers, ...options.delivery, emit: (envelope) => this.#deliver(envelope) });
  }

  setVisibleSessions(ids: ReadonlySet<string> | undefined): void {
    this.#coalescer.setVisibleSessions(this.options.backgroundCoalescing === true ? ids : undefined);
  }

  flush(): void { this.#coalescer.flush(); }

  resetEpoch(epoch: number): void {
    if (this.#epoch !== undefined && this.#epoch !== epoch) {
      this.#coalescer.reset();
      this.#replay.clear(); this.#streamSeq.clear(); this.#receivedTurns.clear(); this.#evictedTurns.clear(); this.#lastActivity.clear(); this.#replayBytes = 0;
    }
    this.#epoch = epoch;
  }

  currentTurnId(sessionId: string): string | undefined { return this.#receivedTurns.get(sessionId); }

  /** Monotonic arrival counter across all sessions; used by openConversation to fence idle reconciliation. */
  activitySeq(): number { return this.#activitySeq; }

  /**
   * Clear a stale replay overflow/eviction once persisted history has been read
   * for an idle session with no newer live events since `maxActivitySeq`.
   * Preserves the monotonic streamSeq watermark.
   */
  acknowledgePersisted(sessionId: string, maxActivitySeq?: number): boolean {
    this.#coalescer.flushSliced(sessionId);
    if (maxActivitySeq !== undefined && (this.#lastActivity.get(sessionId) ?? 0) > maxActivitySeq) {
      return false;
    }
    if (this.#coalescer.hasPending(sessionId)) return false;
    const session = this.#replay.get(sessionId);
    if (session !== undefined) {
      if (this.#hasRunningTools(session) || session.events.has("compaction")) return false;
      if (session.overflowed || session.incomplete) {
        this.#clear(session);
        this.#replay.delete(sessionId);
      }
    }
    this.#evictedTurns.delete(sessionId);
    return true;
  }

  /** Branch navigation invalidates replay, not the session's monotonic watermark.
   * Legacy Ask reanswers may already have started a distinct new turn. */
  resetSession(sessionId: string, preserveTurnId?: string): void {
    this.#coalescer.resetSession(sessionId, preserveTurnId);
    const session = this.#replay.get(sessionId);
    if (preserveTurnId !== undefined && session?.turnId === preserveTurnId) {
      for (const [key, forward] of session.events) {
        if (turnIdOf(forward.envelope.event) !== preserveTurnId) this.#delete(session, key);
      }
      for (const [id, tool] of session.tools) if (tool.turnId !== preserveTurnId) session.tools.delete(id);
    } else {
      if (session !== undefined) this.#clear(session);
      this.#replay.delete(sessionId);
    }
    if (preserveTurnId === undefined) this.#receivedTurns.delete(sessionId);
    else this.#receivedTurns.set(sessionId, preserveTurnId);
    if (preserveTurnId === undefined || this.#evictedTurns.get(sessionId) !== preserveTurnId) this.#evictedTurns.delete(sessionId);
  }

  getDiagnostics(): Readonly<Record<string, number>> {
    let events = 0;
    let chunks = 0;
    for (const session of this.#replay.values()) {
      events += session.events.size;
      for (const buffer of session.toolBuffers.values()) chunks += buffer.chunkCount;
    }
    return { listeners: this.#listeners.size + this.#resyncListeners.size, replaySessions: this.#replay.size,
      replayEvents: events, replayBytes: this.#replayBytes, toolChunks: chunks, ...this.#coalescer.getDiagnostics() };
  }

  #materialize(session: ReplaySession, key: string, forward: StudioConversationForward): StudioConversationForward {
    const buffer = session.toolBuffers.get(key);
    const event = forward.envelope.event;
    if (buffer === undefined || event.kind !== "conversation.tool.updated" || !("output" in event)) return forward;
    return { ...forward, envelope: { ...forward.envelope, event: { ...event, output: buffer.materialize() } } };
  }

  #releaseToolBuffers(session: ReplaySession): void {
    for (const [key, buffer] of session.toolBuffers) {
      const event = session.events.get(key);
      if (event !== undefined) session.events.set(key, this.#materialize(session, key, event));
      buffer.clear();
    }
    session.toolBuffers.clear();
  }

  onEvent(listener: (event: StudioConversationForward) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  onResync(listener: (reason: string) => void): () => void {
    this.#resyncListeners.add(listener);
    return () => {
      this.#resyncListeners.delete(listener);
    };
  }

  snapshot(sessionId: ConversationRuntimeEvent["sessionId"]):
    | { readonly status: "complete"; readonly watermark: number; readonly events: readonly StudioConversationForward[] }
    | { readonly status: "resyncRequired"; readonly watermark: number; readonly events: readonly []; readonly reason: string } {
    // Sliced on purpose: `conversation.open` must return after one bounded slice
    // instead of draining a whole background backlog in one task. The envelopes
    // left queued keep their order, are delivered as ordinary live events and
    // get streamSeq > watermark, so the subscribe-before-open dedupe still holds
    // (the Client drops buffered events at or below the watermark only).
    this.#coalescer.flushSliced(sessionId);
    const session = this.#replay.get(sessionId);
    const watermark = this.#streamSeq.get(sessionId) ?? 0;
    if (session?.overflowed === true || session?.incomplete || this.#evictedTurns.has(sessionId)) {
      return {
        status: "resyncRequired",
        watermark,
        events: [],
        reason: session?.incomplete ? "live conversation replay is missing an earlier tool frame" :
          "live conversation replay exceeded the Host byte or event limit; reopen the conversation",
      };
    }
    const events = [...(session?.events.entries() ?? [])]
      .map(([key, event]) => this.#materialize(session!, key, event))
      .sort((left, right) => left.streamSeq - right.streamSeq)
      .map((event) => structuredClone(event));
    return { status: "complete", watermark, events };
  }

  replay(
    sessionId: ConversationRuntimeEvent["sessionId"],
    listener: (event: StudioConversationForward) => void,
    options?: { readonly emitResyncOnOverflow?: boolean },
  ): void {
    const snapshot = this.snapshot(sessionId);
    if (snapshot.status === "resyncRequired") {
      if (options?.emitResyncOnOverflow !== false) this.emitResync(snapshot.reason);
      return;
    }
    for (const event of snapshot.events) {
      try {
        listener(event);
      } catch {
        // Replay consumers are isolated just like live subscribers.
      }
    }
  }

  /** Allow-list and route typed Runtime events; missing session identity requires resync. */
  forward(envelope: StudioEventEnvelope): boolean {
    const kind =
      envelope.event !== null && typeof envelope.event === "object" && "kind" in envelope.event
        ? (envelope.event as { readonly kind?: unknown }).kind
        : undefined;
    if (!isAllowListedConversationKind(kind)) {
      this.flush();
      return false;
    }
    const event = envelope.event as ConversationRuntimeEvent;
    if (typeof event.sessionId !== "string" || event.sessionId.length === 0) {
      this.emitResync("conversation mapping failed; re-read open transcripts");
      return false;
    }
    this.resetEpoch(Number(envelope.runtimeEpoch));
    this.#activitySeq += 1;
    this.#lastActivity.set(event.sessionId, this.#activitySeq);
    const turnId = turnIdOf(event);
    if (turnId !== undefined && advancesTurn(event, this.#receivedTurns.get(event.sessionId))) {
      this.#receivedTurns.set(event.sessionId, turnId);
    }
    this.#coalescer.push(envelope as StudioEventEnvelope<ConversationRuntimeEvent>);
    return true;
  }

  #deliver(envelope: StudioEventEnvelope<ConversationRuntimeEvent>): void {
    const sessionId = envelope.event.sessionId;
    const streamSeq = (this.#streamSeq.get(sessionId) ?? 0) + 1;
    this.#streamSeq.set(sessionId, streamSeq);
    const incoming = { envelope, streamSeq };
    const event = this.#remember(incoming) ?? incoming;
    this.#enforceGlobalBudget(sessionId);
    const listeners = [...this.#listeners];
    for (const listener of listeners) {
      try {
        listener(listeners.length > 1 ? structuredClone(event) : event);
      } catch {
        // Sibling listener isolation: one throw must not skip the rest.
      }
    }
  }

  #remember(forward: StudioConversationForward): StudioConversationForward | undefined {
    const event = forward.envelope.event;
    const sessionId = event.sessionId;
    let session = this.#replay.get(sessionId);
    const turnId = turnIdOf(event);
    if (session === undefined && this.#evictedTurns.has(sessionId)) {
      const evictedTurn = this.#evictedTurns.get(sessionId);
      if (event.kind === "conversation.turn.completed" || event.kind === "conversation.turn.aborted") {
        if (turnId === undefined || evictedTurn === undefined || turnId === evictedTurn) {
          this.#evictedTurns.delete(sessionId);
        } else {
          return;
        }
      } else if (turnId === undefined || turnId === evictedTurn || !advancesTurn(event, evictedTurn)) {
        return;
      } else {
        this.#evictedTurns.delete(sessionId);
      }
    }
    if (session === undefined) {
      session = {
        events: new Map(),
        eventBytes: new Map(),
        deltaChunks: new Map(),
        toolBuffers: new Map(),
        tools: new Map(),
        byteSize: 0,
      };
      this.#replay.set(sessionId, session);
    }
    if (turnId !== undefined && session.turnId !== turnId && advancesTurn(event, session.turnId)) {
      this.#advance(session, turnId);
    }
    if (session.overflowed) {
      if (
        (event.kind === "conversation.turn.completed" || event.kind === "conversation.turn.aborted") &&
        (session.turnId === undefined || session.turnId === turnId)
      ) {
        this.#clear(session);
        if (turnId !== undefined) session.turnId = turnId;
        session.overflowed = false;
        session.incomplete = false;
        session.terminal = true;
        this.#store(session, "turn-terminal", structuredClone(forward));
      }
      return;
    }
    switch (event.kind) {
      case "conversation.message.started":
        session.terminal = false;
        this.#store(session, `message-started:${event.messageId}`, structuredClone(forward));
        return;
      case "conversation.message.delta":
        session.terminal = false;
        this.#rememberDelta(session, forward, event);
        return;
      case "conversation.message.completed":
        for (const [id, slot] of session.tools) {
          if (slot.messageId === event.messageId) this.#clearArgsPreview(session, `tool-updated:${id}`);
        }
        this.#delete(session, `message-started:${event.messageId}`);
        for (const key of [...session.events.keys()]) {
          if (key.startsWith(`message-delta:${event.messageId}:`)) this.#delete(session, key);
        }
        for (const key of [...session.deltaChunks.keys()]) {
          if (key.startsWith(`${event.messageId}:`)) session.deltaChunks.delete(key);
        }
        this.#store(session, `message-completed:${event.messageId}`, structuredClone(forward));
        return;
      case "conversation.tool.started":
      case "conversation.tool.updated":
      case "conversation.tool.completed":
        if (event.kind === "conversation.tool.started") session.terminal = false;
        return this.#rememberTool(session, forward, event);
      case "conversation.turn.completed":
      case "conversation.turn.aborted":
        if (session.turnId !== undefined && session.turnId !== turnId) return;
        if (session.turnId === undefined && turnId !== undefined) session.turnId = turnId;
        for (const [id, slot] of session.tools) {
          if (slot.turnId === turnId) this.#clearArgsPreview(session, `tool-updated:${id}`);
        }
        this.#releaseToolBuffers(session);
        session.terminal = true;
        if (!this.#hasRunningTools(session)) session.incomplete = false;
        this.#store(session, "turn-terminal", structuredClone(forward));
        return;
      case "conversation.compaction.started":
        this.#store(session, "compaction", structuredClone(forward));
        return;
      case "conversation.compaction.completed":
        this.#delete(session, "compaction");
        this.#store(session, "compaction-completed", structuredClone(forward));
        return;
      case "conversation.notice":
        this.#store(session, `notice:${forward.streamSeq}`, structuredClone(forward));
        return;
      default:
        return;
    }
  }

  /** End only the foreground lifetime. A job that returned a running receipt
   * owns a separate start, progress and settlement on its original turn. */
  #advance(session: ReplaySession, turnId: string): void {
    const keep = new Set<string>();
    for (const [id, slot] of session.tools) {
      if (slot.state === "running") for (const key of toolKeys(id)) keep.add(key);
      else session.tools.delete(id);
    }
    for (const key of session.events.keys()) if (!keep.has(key)) this.#delete(session, key);
    session.deltaChunks.clear();
    session.turnId = turnId;
    session.terminal = false;
    session.overflowed = false;
    session.incomplete = false;
  }

  #rememberTool(session: ReplaySession, forward: StudioConversationForward, event: ToolEvent) {
    const { turnId, toolCallId } = event;
    const job = event.kind === "conversation.tool.completed" ? toolJob(event) : undefined;
    const jobId = event.kind === "conversation.tool.started" ? undefined : event.jobId ?? job?.jobId;
    const messageId = event.messageId ?? (event.kind === "conversation.tool.completed" ? event.result.messageId : undefined);
    let id = toolOwnerKey(messageId ?? turnId, toolCallId);
    if (!messageId) {
      const candidates = [...session.tools].filter(([, slot]) => slot.toolCallId === toolCallId && slot.turnId === turnId
        && (!jobId || !slot.jobId || slot.jobId === jobId));
      if (candidates.length > 1) { session.incomplete = true; return; }
      if (candidates[0]) id = candidates[0][0];
    }
    let slot = session.tools.get(id);
    if (slot && jobId && slot.jobId && slot.jobId !== jobId) return;
    if (!slot) {
      if (turnId !== session.turnId && event.kind === "conversation.tool.updated" && event.updateMode === "append") {
        session.incomplete = true;
        return;
      }
      slot = { turnId, toolCallId, ...(messageId && { messageId }), state: "started" };
      session.tools.set(id, slot);
    }
    if (slot.state === "settled") return;
    if (jobId) slot.jobId = jobId;
    if (event.kind !== "conversation.tool.completed" && event.presentation) slot.presentation = event.presentation;
    const key = `tool-updated:${id}`;
    if (event.kind === "conversation.tool.started") {
      this.#clearArgsPreview(session, key);
      this.#store(session, `tool-started:${id}`, structuredClone(forward));
      return;
    }
    if (event.kind === "conversation.tool.updated") {
      this.#rememberUpdate(session, key, forward, event, slot);
      return;
    }

    const completedKey = `tool-completed:${id}`;
    const receipt = session.events.get(completedKey)?.envelope.event;
    const running = job?.state === "running" && !event.result.isError;
    let completed = forward;
    if (running) this.#clearArgsPreview(session, key);
    else {
      // Materialize the last actual progress before dropping the buffer. A
      // receipt can be displayed but must never form an append baseline.
      const last = session.events.get(key);
      const progress = last && this.#materialize(session, key, last).envelope.event;
      const fallback = progress?.kind === "conversation.tool.updated" && progress.output !== undefined
        ? progress : receipt?.kind === "conversation.tool.completed" ? receipt.result : undefined;
      if (fallback?.output !== undefined && event.result.output === undefined && !event.result.omissions?.output
        && event.result.toolProjection !== "mcp-summary" && (!fallback.toolProjection || fallback.toolProjection === event.result.toolProjection)) {
        const room = Math.max(0, CONVERSATION_LIMITS.PAGE_MAX_BYTES - utf8ByteLength(JSON.stringify(forward)) - 256);
        const text = new ReplayTextBuffer(CONVERSATION_LIMITS.TEXT_BLOCK_MAX_BYTES, slot.presentation ? "head" : "tail");
        const clipped = text.replace(fallback.output);
        const escaped = text.limitJson(room);
        const gap = advanceToolOutputGap(undefined, fallback.outputGap, true, text.droppedBytes);
        completed = { ...forward, envelope: { ...forward.envelope, event: { ...event, result: {
          ...event.result, output: text.materialize(), ...(gap && { outputGap: gap }),
          ...((clipped || escaped || fallback.truncated) && { truncated: true }),
        } } } };
      }
      this.#delete(session, key);
    }
    slot.state = running ? "running" : "settled";
    this.#store(session, completedKey, structuredClone(completed));
    return completed;
  }

  /** A refreshed start or a terminal barrier seals generation. Preserve any
   * progress and its buffer, including the incremental JSON byte charge. */
  #clearArgsPreview(session: ReplaySession, key: string): void {
    const saved = session.events.get(key);
    if (!saved || saved.envelope.event.kind !== "conversation.tool.updated" || !saved.envelope.event.argsPreview) return;
    const { argsPreview: _preview, ...event } = saved.envelope.event;
    const next = { ...saved, envelope: { ...saved.envelope, event } };
    this.#store(session, key, next, utf8ByteLength(JSON.stringify(next)) + (session.toolBuffers.get(key)?.jsonBytes ?? 0));
  }

  #rememberUpdate(session: ReplaySession, key: string, forward: StudioConversationForward, event: ToolUpdate, slot: ToolSlot) {
    const existing = session.events.get(key)?.envelope.event;
    const previous = existing?.kind === "conversation.tool.updated" ? existing : undefined;
    const meta = toolUpdateMetadata(previous, cloneNonPrimitiveFields(event));
    if (slot.messageId) meta.messageId = slot.messageId;
    if (slot.jobId) meta.jobId = slot.jobId;
    if (slot.presentation) meta.presentation = slot.presentation;
    // Reserve the wire envelope first, including escaped JSON payload bytes.
    const cap = CONVERSATION_LIMITS.PAGE_MAX_BYTES - utf8ByteLength(JSON.stringify({ ...forward, envelope: { ...forward.envelope, event: {} } })) - 512;
    meta.updateMode = "replace";
    if (event.output === undefined && previous?.output === undefined) {
      if (previous?.truncated) meta.truncated = true;
      if (previous?.outputGap) meta.outputGap = previous.outputGap;
      this.#store(session, key, { ...forward, envelope: { ...forward.envelope, event: fitUpdateMetadata(meta, cap) } });
      return;
    }
    let buffer = session.toolBuffers.get(key);
    if (!buffer) {
      buffer = new ReplayTextBuffer(CONVERSATION_LIMITS.TEXT_BLOCK_MAX_BYTES, meta.presentation === "reply" ? "head" : "tail");
      if (previous?.output !== undefined) buffer.replace(previous.output);
    }
    const replace = event.output !== undefined && event.updateMode === "replace";
    const clipped = replace ? buffer.replace(event.output!) : buffer.append(event.output ?? "");
    const escaped = buffer.limitJson(cap - 16 * 1024);
    const gap = advanceToolOutputGap(previous?.outputGap, event.outputGap, replace, buffer.droppedBytes);
    if (gap) meta.outputGap = gap;
    else delete meta.outputGap;
    if (clipped || escaped || (!replace && previous?.truncated)) meta.truncated = true;
    const bounded = fitUpdateMetadata(meta, cap - buffer.jsonBytes);
    const incremental = this.options.incrementalToolReplay === true;
    if (incremental) session.toolBuffers.set(key, buffer);
    const saved = { ...forward, envelope: { ...forward.envelope,
      event: { ...bounded, output: incremental ? "" : buffer.materialize() } } };
    this.#store(session, key, saved, utf8ByteLength(JSON.stringify(saved)) + (incremental ? buffer.jsonBytes : 0));
  }

  #store(session: ReplaySession, key: string, event: StudioConversationForward, bytes?: number): void {
    if (session.overflowed === true) return;
    const previousBytes = session.eventBytes.get(key) ?? 0;
    const measured = bytes ?? utf8ByteLength(JSON.stringify(event));
    session.events.set(key, event);
    session.eventBytes.set(key, measured);
    session.byteSize += measured - previousBytes;
    this.#replayBytes += measured - previousBytes;
    if (session.events.size <= CONVERSATION_REPLAY_EVENT_LIMIT && session.byteSize <= CONVERSATION_REPLAY_MAX_BYTES) return;
    // Discard old background slots first and signal a missing prefix. Foreground
    // state remains available for subsequent delivery and branch transitions.
    for (const [id, slot] of session.tools) {
      if (slot.turnId === session.turnId) continue;
      for (const toolKey of toolKeys(id)) this.#delete(session, toolKey);
      session.tools.delete(id);
      session.incomplete = true;
      if (session.events.size <= CONVERSATION_REPLAY_EVENT_LIMIT && session.byteSize <= CONVERSATION_REPLAY_MAX_BYTES) return;
    }
    this.#clear(session);
    session.overflowed = true;
  }

  #delete(session: ReplaySession, key: string): void {
    const bytes = session.eventBytes.get(key);
    if (bytes !== undefined) {
      session.byteSize -= bytes;
      this.#replayBytes -= bytes;
    }
    session.eventBytes.delete(key);
    session.events.delete(key);
    session.toolBuffers.get(key)?.clear();
    session.toolBuffers.delete(key);
  }

  #clear(session: ReplaySession): void {
    this.#replayBytes -= session.byteSize;
    session.tools.clear();
    session.events.clear();
    session.eventBytes.clear();
    session.deltaChunks.clear();
    for (const buffer of session.toolBuffers.values()) buffer.clear();
    session.toolBuffers.clear();
    session.byteSize = 0;
  }

  #hasRunningTools(session: ReplaySession): boolean {
    for (const slot of session.tools.values()) {
      if (slot.state === "running") return true;
    }
    return false;
  }

  #isIdleTerminal(session: ReplaySession): boolean {
    return session.terminal === true && !session.events.has("compaction") && !this.#hasRunningTools(session);
  }

  #pickEvictionCandidate(): [string, ReplaySession] | undefined {
    for (const entry of this.#replay.entries()) {
      const [, session] = entry;
      if (this.#isIdleTerminal(session) && !session.overflowed && !session.incomplete) return entry;
    }
    return this.#replay.entries().next().value as [string, ReplaySession] | undefined;
  }

  #enforceGlobalBudget(recentSessionId: string): void {
    const recent = this.#replay.get(recentSessionId);
    if (recent !== undefined) {
      this.#replay.delete(recentSessionId);
      this.#replay.set(recentSessionId, recent);
    }
    while (
      this.#replay.size > CONVERSATION_REPLAY_SESSION_LIMIT ||
      this.#replayBytes > CONVERSATION_REPLAY_GLOBAL_MAX_BYTES
    ) {
      const candidate = this.#pickEvictionCandidate();
      if (candidate === undefined) return;
      const [sessionId, session] = candidate;
      // An already-completed idle turn is persisted on disk; evicting its replay
      // must not poison future reopens with a permanent resyncRequired flag.
      if (!this.#isIdleTerminal(session) || session.overflowed || session.incomplete) {
        this.#evictedTurns.set(sessionId, session.turnId);
      }
      this.#clear(session);
      this.#replay.delete(sessionId);
    }
  }

  #rememberDelta(
    session: ReplaySession,
    forward: StudioConversationForward,
    event: Extract<ConversationRuntimeEvent, { kind: "conversation.message.delta" }>,
  ): void {
    if (session.overflowed === true) return;
    const blockKey = `${event.messageId}:${event.blockId}`;
    if (event.updateMode === "replace") {
      for (const key of session.events.keys()) if (key.startsWith(`message-delta:${blockKey}:`)) this.#delete(session, key);
      session.deltaChunks.delete(blockKey);
    }
    const meta = session.deltaChunks.get(blockKey) ?? {
      totalBytes: 0,
      lastChunkBytes: 0,
      lastKey: `message-delta:${blockKey}:0`,
      nextIndex: 1,
    };
    const remaining = Math.max(0, CONVERSATION_LIMITS.TEXT_BLOCK_MAX_BYTES - meta.totalBytes);
    const addition = truncateUtf8(event.delta, remaining).text;
    const additionBytes = utf8ByteLength(addition);
    meta.totalBytes += additionBytes;
    if (addition.length === 0) {
      session.deltaChunks.set(blockKey, meta);
      return;
    }
    const previous = session.events.get(meta.lastKey);
    const previousEvent = previous?.envelope.event;
    if (previous !== undefined && previousEvent?.kind === "conversation.message.delta") {
      const text = previousEvent.delta + addition;
      // Separately counted deltas give an upper bound even when two UTF-16
      // halves join across updates. Only encode the accumulated text at a split.
      const upperBytes = meta.lastChunkBytes + additionBytes;
      const limit = CONVERSATION_LIMITS.DELTA_MAX_BYTES;
      const combined = upperBytes <= limit ? { text, truncated: false } : truncateUtf8(text, limit);
      // Coalescing only appends, so the retained size grows by the appended
      // bytes; re-serializing the whole block per token is what we are avoiding
      // here. A truncated combine is not an append and must be measured.
      const storedBytes = session.eventBytes.get(meta.lastKey);
      const isolatedEvent = cloneNonPrimitiveFields(event);
      this.#store(
        session,
        meta.lastKey,
        {
          streamSeq: forward.streamSeq,
          envelope: {
            ...(combined.truncated ? previous.envelope : forward.envelope),
            event: { ...isolatedEvent, ...(previousEvent.updateMode && { updateMode: previousEvent.updateMode }), delta: combined.text },
          },
        },
        combined.truncated || storedBytes === undefined ? undefined : storedBytes + utf8ByteLength(JSON.stringify(addition)) - 2
          + String(forward.streamSeq).length - String(previous.streamSeq).length
          + String(forward.envelope.eventSeq).length - String(previous.envelope.eventSeq).length,
      );
      if (combined.truncated) {
        const remainder = text.slice(combined.text.length);
        if (remainder.length > 0) {
          meta.lastChunkBytes = utf8ByteLength(remainder);
          meta.lastKey = `message-delta:${blockKey}:${meta.nextIndex}`;
          meta.nextIndex += 1;
          this.#store(session, meta.lastKey, {
            streamSeq: forward.streamSeq,
            envelope: { ...forward.envelope, event: { ...cloneNonPrimitiveFields(event), delta: remainder } },
          });
        }
      } else {
        meta.lastChunkBytes = upperBytes <= limit ? upperBytes : utf8ByteLength(text);
      }
    } else {
      meta.lastChunkBytes = additionBytes;
      this.#store(session, meta.lastKey, structuredClone(forward));
    }
    if (session.events.size > 0) session.deltaChunks.set(blockKey, meta);
  }

  emitResync(reason: string): void {
    this.flush();
    for (const listener of [...this.#resyncListeners]) {
      try {
        listener(reason);
      } catch {
        // Isolate resync subscribers the same way as event listeners.
      }
    }
  }

  dispose(): void {
    this.#coalescer.dispose();
    this.#listeners.clear();
    this.#resyncListeners.clear();
    this.#replay.clear();
    this.#streamSeq.clear();
    this.#receivedTurns.clear();
    this.#evictedTurns.clear();
    this.#lastActivity.clear();
    this.#replayBytes = 0;
  }
}
