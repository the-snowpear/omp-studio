import type { RuntimeViewOperation, RuntimeViewResultMap } from "@omp-studio/studio-protocol";
import type { SessionOwnerState } from "@omp-studio/studio-protocol";
import type { ContextViewOperation, ContextViewResultMap, ComputerWorkspaceQuery, ComputerWorkspaceResultMap, StudioComputerEventEnvelope } from "@omp-studio/studio-protocol";

import type {
  AgentTranscriptPage,
  CommandId,
  CommandLedgerEntry,
  ConversationOpenResult,
  ConversationTarget,
  ConversationTranscriptPage,
  SessionTranscriptReadBlockInput, SessionTranscriptReadBlockResult, TranscriptContentCursor,
  OpaqueCursor,
  RuntimeEpoch,
  RuntimeId,
  SessionId,
  OperatorStateSnapshot,
  StudioPendingInteraction,
  StudioForkGrantOperation,
  StudioForkGrantResultMap,
  StudioReceipt,
  StudioRequest,
  StudioBridgeEvent,
  StudioEventEnvelope,
} from "@omp-studio/studio-protocol";
import { changedSessionBranch, isSensitiveOperationKind, isWorkbenchQueryKind } from "@omp-studio/studio-protocol";
import { StudioBridgeClient } from "./bridge-client.js";
import { BtwEventFanout, type StudioBtwForward } from "./btw-events.js";
import { COMMAND_LEDGER_TERMINAL_CAP, CommandLedger } from "./command-ledger.js";
import { StudioHostError } from "./command-arbiter.js";
import { hostText } from "./locale.js";
import {
  ConversationEventFanout,
  type StudioConversationForward,
} from "./conversation-events.js";
import {
  InteractionEventFanout,
  type StudioInteractionForward,
} from "./interaction-events.js";
import { TelemetryEventFanout, type StudioTelemetryForward } from "./telemetry-events.js";
import { RuntimePublicationStore, type RuntimePublication } from "./runtime-publication.js";

export interface StudioTanForward {
  readonly sessionId: SessionId;
  readonly envelope: StudioEventEnvelope<Extract<StudioBridgeEvent, { kind: "tan.changed" }>>;
}

export interface StudioComputerForward {
  readonly envelope: StudioComputerEventEnvelope;
}

const TERMINAL = new Set<CommandLedgerEntry["status"]>(["completed", "failed", "rejected", "outcome_unknown"]);

/**
 * Delay between snapshot-recovery attempts after an event-sequence gap. The
 * first attempt is immediate. Another gap may arrive in the same read as the
 * recovery snapshot, so subsequent attempts wait long enough not to spin —
 * 250 ms matches the Runtime's telemetry debounce.
 */
const RESYNC_SNAPSHOT_RETRY_MS = 250;

export class StudioRuntimeSessionController {
  readonly #unsubscribeProjection: () => void;
  readonly #unsubscribeEvent: () => void;
  readonly #unsubscribeComputer: (() => void) | undefined;
  readonly #tanListeners = new Set<(event: StudioTanForward) => void>();
  readonly #computerListeners = new Set<(event: StudioComputerForward) => void>();
  readonly #unsubscribeResync: () => void;
  readonly #conversation: ConversationEventFanout;
  readonly #conversationBranchRevisions = new Map<string, number>();
  readonly #conversationReplayResetRequests = new Set<string>();
  readonly #interaction = new InteractionEventFanout();
  readonly #telemetry = new TelemetryEventFanout();
  readonly #btw = new BtwEventFanout();
  readonly #publicationListeners = new Set<(publication: RuntimePublication) => void>();
  #resyncTimer: ReturnType<typeof setTimeout> | undefined;
  #resyncInFlight = false;
  #disposed = false;
  #publishedTerminalRevision = -1;
  #publishedTerminalOutcomes: CommandLedgerEntry[] = [];

  constructor(
    private readonly bridge: StudioBridgeClient,
    private readonly ledger: CommandLedger,
    private readonly publications = new RuntimePublicationStore(),
    options: ConstructorParameters<typeof ConversationEventFanout>[0] = {},
  ) {
    this.#conversation = new ConversationEventFanout(options);
    this.#unsubscribeProjection = bridge.onProjectionChanged((snapshot) => {
      this.#publish(snapshot);
    });
    this.#unsubscribeEvent = bridge.onEvent((envelope) => {
      this.#conversation.forward(envelope);
      this.#telemetry.forward(envelope);
      this.#btw.forward(envelope);
      const update = envelope.event as StudioBridgeEvent;
      if (update.kind === "tan.changed") {
        const snapshot = this.publications.current()?.snapshot;
        if (snapshot && envelope.runtimeEpoch === snapshot.runtimeEpoch && (update.sessionId ?? snapshot.sessionId) === snapshot.sessionId) {
          const forward = { sessionId: snapshot.sessionId, envelope: { ...envelope, event: update } };
          for (const listener of this.#tanListeners) {
            try { listener(forward); } catch { /* Isolate independent observers. */ }
          }
        }
      }
      this.#interaction.forward(envelope, (commandId) => this.requestIdForCommandId(commandId));
    });
    this.#unsubscribeComputer = bridge.onComputerEvent?.((envelope) => {
      const snapshot = this.publications.current()?.snapshot;
      if (bridge.state !== "ready" || !snapshot || envelope.runtimeEpoch !== snapshot.runtimeEpoch || envelope.event.sessionId !== snapshot.sessionId) return;
      const event: StudioComputerForward = { envelope };
      for (const listener of [...this.#computerListeners]) {
        try { listener(event); } catch { /* Isolate Computer consumers. */ }
      }
    });
    this.#unsubscribeResync = bridge.onResyncRequired(() => {
      this.#conversation.flush();
      this.#conversation.emitResync("conversation gap; re-read open transcripts");
      this.#recoverFromGap();
    });
  }

  /**
   * Telling the Renderer to re-read transcripts is only half of gap recovery. A
   * gap also leaves the Bridge's projection in `snapshot-required`, and nothing
   * else re-requests a snapshot — `refresh()` is
   * called once at startup — so without this the connection stays wedged and no
   * further Runtime event is processed at all.
   */
  #recoverFromGap(): void {
    if (this.#resyncInFlight || this.#resyncTimer !== undefined) return;
    if (this.#disposed || this.bridge.state !== "snapshot-required") return;
    this.#resyncInFlight = true;
    // Deferred by one microtask: the resync fires from inside the Bridge's socket
    // data handler, and `requestSnapshot` swaps that very handler out.
    void Promise.resolve()
      .then(async () => {
        if (this.#disposed || this.bridge.state !== "snapshot-required") return;
        await this.refresh();
      })
      .catch(() => undefined)
      .finally(() => {
        this.#resyncInFlight = false;
        // A new gap can be delivered before refresh() settles. Its subscriber
        // could not start another refresh while this one was still in flight.
        if (this.#disposed || this.bridge.state !== "snapshot-required") return;
        this.#resyncTimer = setTimeout(() => {
          this.#resyncTimer = undefined;
          this.#recoverFromGap();
        }, RESYNC_SNAPSHOT_RETRY_MS);
      });
  }

  #publish(snapshot: Parameters<RuntimePublicationStore["publish"]>[0]): RuntimePublication {
    this.#conversation.resetEpoch(Number(snapshot.runtimeEpoch));
    this.#conversation.flush();
    if (this.#publishedTerminalRevision !== this.ledger.terminalRevision) {
      this.#publishedTerminalRevision = this.ledger.terminalRevision;
      this.#publishedTerminalOutcomes = this.ledger.terminalSnapshot();
    }
    const publication = this.publications.publish(snapshot, this.#publishedTerminalOutcomes);

    for (const listener of [...this.#publicationListeners]) {
      try {
        listener(publication);
      } catch {
        // Isolate publication consumers from the Bridge/ledger path.
      }
    }
    return publication;
  }

  async refresh(): Promise<RuntimePublication> {
    if (this.#disposed) {
      throw new StudioHostError("OUTCOME_UNKNOWN", "Runtime session controller is disposed");
    }
    const response = await this.bridge.requestSnapshot();
    if (this.#disposed) {
      throw new StudioHostError("OUTCOME_UNKNOWN", "Runtime session controller was disposed during refresh");
    }
    for (const receipt of response.terminalReceipts) {
      const entry = this.ledger.getByRequestId(receipt.requestId);
      // The authenticated snapshot can settle only work owned by this Runtime
      // and epoch. A new Runtime cannot resolve its predecessor's unknown work.
      if (entry === undefined || entry.runtimeId !== response.snapshot.runtimeId || entry.runtimeEpoch !== response.snapshot.runtimeEpoch) continue;
      this.ledger.reconcileReceipt(receipt);
    }
    // The Bridge has already published its isolated projection, including any
    // events coalesced after the snapshot. Only a newly reconciled receipt tail
    // warrants another commit; reuse the store-owned snapshot for that commit.
    const publication = this.publications.current();
    if (publication === undefined) {
      return this.#publish(response.snapshot);
    }
    return this.#publishedTerminalRevision === this.ledger.terminalRevision
      ? publication
      : this.#publish(publication.snapshot);
  }

  onEvaluationChanged(listener: () => void): () => void {
    return this.bridge.onEvent(event => { if ((event.event as { kind?: string }).kind === "evaluation.changed") listener(); });
  }

  async invoke(request: StudioRequest): Promise<StudioReceipt> {
    const snapshot = this.bridge.projectionSnapshot();
    if (snapshot === undefined) throw new Error("Runtime snapshot is required before command invocation");
    // Sensitive queries never become ledger rows (including failures/replays).
    // Their Runtime service returns only value-free atoms and metadata.
    if (isSensitiveOperationKind(request.operation.kind) || isWorkbenchQueryKind(request.operation.kind)) return this.bridge.invoke(request);
    const previousTurnId = this.#conversation.currentTurnId(snapshot.sessionId);
    const provisionalCommandId = request.requestId as unknown as CommandId;
    let registered = false;
    const register = () => {
      this.ledger.request(provisionalCommandId, request, snapshot.runtimeId, snapshot.stateVersion);
      registered = true;
    };
    try {
      const result = this.bridge.invoke(request, (receipt) => {
        const kind = request.operation.kind;
        if (receipt.status === "completed" && changedSessionBranch(kind, receipt.result)) {
          // New Runtime resumes Ask AFTER this receipt. Preserve only a proven distinct turn from a legacy Runtime.
          const outcome = receipt.result as { askReanswerCommitted?: boolean } | undefined;
          const currentTurnId = this.#conversation.currentTurnId(snapshot.sessionId);
          const resumedTurnId = kind === "session.tree.navigate" && outcome?.askReanswerCommitted === true
            && currentTurnId !== previousTurnId ? currentTurnId : undefined;
          this.resetConversationReplay(snapshot.sessionId, request.requestId, resumedTurnId);
        }
        this.ledger.reconcileReceipt(receipt);
        const current = this.bridge.projectionSnapshot();
        if (current !== undefined) this.#publish(current);
      }, undefined, register);
      if (registered) this.#publish(snapshot);
      return await result;
    } catch (error) {
      if (!registered) throw error;
      const entry = this.ledger.getByRequestId(request.requestId);
      if (entry !== undefined && !TERMINAL.has(entry.status)) {
        if (error instanceof StudioHostError) {
          this.ledger.transition(entry.commandId, "failed", { errorCode: error.code, errorMessage: error.message });
        } else {
          this.ledger.transition(entry.commandId, "outcome_unknown", { errorCode: "OUTCOME_UNKNOWN" });
        }
        const current = this.bridge.projectionSnapshot();
        if (current !== undefined) this.#publish(current);
      }
      throw error;
    }
  }

  /**
   * Read the active-branch transcript. This is a query, not a Composer
   * command: it is not recorded on the command ledger.
   */
  updateOwnerState(state: SessionOwnerState): void { void this.bridge.updateOwner(state).catch(() => {}); }

  async readRuntimeView<K extends RuntimeViewOperation["kind"]>(operation: Extract<RuntimeViewOperation, { kind: K }>): Promise<RuntimeViewResultMap[K]> {
    const snapshot = this.bridge.projectionSnapshot();
    if (!snapshot || snapshot.sessionId !== operation.sessionId) throw new StudioHostError("OUTCOME_UNKNOWN", "Runtime view session unavailable");
    const result = await this.bridge.readRuntimeView(operation);
    if (this.bridge.projectionSnapshot()?.sessionId !== operation.sessionId) throw new StudioHostError("CURSOR_STALE", "Session changed during Runtime view");
    return result;
  }

  async readContext<K extends ContextViewOperation["kind"]>(operation: Extract<ContextViewOperation, { kind: K }>): Promise<ContextViewResultMap[K]> {
    const snapshot = this.bridge.projectionSnapshot();
    if (!snapshot || snapshot.sessionId !== operation.sessionId) throw new StudioHostError("OUTCOME_UNKNOWN", "Context session unavailable");
    const result = await this.bridge.readContext(operation);
    if (this.bridge.projectionSnapshot()?.sessionId !== operation.sessionId) throw new StudioHostError("CURSOR_STALE", "Session changed during context read");
    return result;
  }

  async readComputer<K extends ComputerWorkspaceQuery["kind"]>(operation: Extract<ComputerWorkspaceQuery, { kind: K }>): Promise<ComputerWorkspaceResultMap[K]> {
    const snapshot = this.publications.current()?.snapshot;
    if (!snapshot || snapshot.sessionId !== operation.sessionId) throw new StudioHostError("CURSOR_STALE", "Computer session is not active");
    if (!this.bridge.readComputer) throw new StudioHostError("CAPABILITY_UNAVAILABLE", "Computer workspace queries are not supported");
    const result = await this.bridge.readComputer(operation);
    const current = this.publications.current()?.snapshot;
    if (this.bridge.state !== "ready" || current?.runtimeEpoch !== snapshot.runtimeEpoch || current.sessionId !== operation.sessionId) {
      throw new StudioHostError("CURSOR_STALE", "Session changed during Computer read");
    }
    return result;
  }

  /** Main-only private bridge path; deliberately bypasses invoke and the ledger. */
  async forkGrants<K extends StudioForkGrantOperation["kind"]>(operation: Extract<StudioForkGrantOperation, { kind: K }>): Promise<StudioForkGrantResultMap[K]> {
    if (this.#disposed) throw new StudioHostError("OUTCOME_UNKNOWN", hostText("秘密授权移交已结束。", "The secret authorization transfer is closed."));
    return this.bridge.forkGrants(operation);
  }

  onComputerEvent(listener: (event: StudioComputerForward) => void): () => void {
    this.#computerListeners.add(listener);
    return () => this.#computerListeners.delete(listener);
  }

  readBlock(input: SessionTranscriptReadBlockInput, signal?: AbortSignal): Promise<SessionTranscriptReadBlockResult> {
    return this.bridge.readBlock(input, signal);
  }

  async readTranscript(
    input: { readonly cursor?: OpaqueCursor; readonly contentCursor?: TranscriptContentCursor; readonly limit?: number } = {},
  ): Promise<ConversationTranscriptPage> {
    const snapshot = this.bridge.projectionSnapshot();
    if (snapshot === undefined) {
      throw new StudioHostError("OUTCOME_UNKNOWN", "Runtime snapshot is required before transcript read");
    }
    const page = await this.bridge.readTranscript(input);
    const current = this.bridge.projectionSnapshot();
    if (current === undefined) {
      throw new StudioHostError("OUTCOME_UNKNOWN", "Runtime snapshot disappeared during transcript read");
    }
    if (page.runtimeEpoch !== current.runtimeEpoch) {
      throw new StudioHostError(
        "RUNTIME_EPOCH_STALE",
        "Transcript page runtime epoch does not match the current session",
      );
    }
    if (page.sessionId !== current.sessionId) {
      throw new StudioHostError("CURSOR_STALE", "Transcript page session does not match the current session");
    }
    return page;
  }

  /**
   * Read one page of a per-agent transcript from the Runtime Agent Hub.
   * Query, not a Composer command: it is not recorded on the command ledger.
   * The page carries its own generation-bound signed cursor.
   */
  async readAgentTranscript(input: {
    readonly agentId: string;
    readonly cursor?: OpaqueCursor;
    readonly limit?: number;
  }): Promise<AgentTranscriptPage> {
    const snapshot = this.bridge.projectionSnapshot();
    if (snapshot === undefined) {
      throw new StudioHostError("OUTCOME_UNKNOWN", "Runtime snapshot is required before agent transcript read");
    }
    const page = await this.bridge.readAgentTranscript(input);
    const current = this.bridge.projectionSnapshot();
    if (current === undefined) {
      throw new StudioHostError("OUTCOME_UNKNOWN", "Runtime snapshot disappeared during agent transcript read");
    }
    if (page.agentId !== input.agentId) {
      throw new StudioHostError("CURSOR_STALE", "Agent transcript page does not match the requested agent");
    }
    return page;
  }

  /**
   * Read one ConversationItem page for a child agent. Query, not a Composer
   * command. The child's sessionId is expected and must not match the main
   * snapshot session.
   */
  async readAgentConversation(input: {
    readonly contentCursor?: TranscriptContentCursor;
    readonly agentId: string;
    readonly cursor?: OpaqueCursor;
    readonly limit?: number;
  }): Promise<ConversationTranscriptPage> {
    const snapshot = this.bridge.projectionSnapshot();
    if (snapshot === undefined) {
      throw new StudioHostError("OUTCOME_UNKNOWN", "Runtime snapshot is required before agent conversation read");
    }
    const page = await this.bridge.readAgentConversation(input);
    const current = this.bridge.projectionSnapshot();
    if (current === undefined) {
      throw new StudioHostError("OUTCOME_UNKNOWN", "Runtime snapshot disappeared during agent conversation read");
    }
    if (page.runtimeEpoch !== current.runtimeEpoch) {
      throw new StudioHostError(
        "RUNTIME_EPOCH_STALE",
        "Agent conversation page runtime epoch does not match the current session",
      );
    }
    if (page.sessionId === current.sessionId) {
      throw new StudioHostError("CURSOR_STALE", "Agent conversation page belongs to the parent session");
    }
    return page;
  }

  /**
   * Read the latest page and then atomically capture the bounded live recovery
   * state. Callers subscribe before invoking this method and discard buffered
   * events through `live.watermark` to close the query/subscription race.
   */
  async openConversation(input: {
    readonly target: ConversationTarget;
    readonly limit?: number;
  }): Promise<ConversationOpenResult> {
    const snapshot = this.bridge.projectionSnapshot();
    if (snapshot === undefined) {
      throw new StudioHostError("OUTCOME_UNKNOWN", "Runtime snapshot is required before conversation open");
    }
    const branchRevision = this.#conversationBranchRevisions.get(snapshot.sessionId) ?? 0;
    const openBarrier = this.#conversation.activitySeq();
    let page: ConversationTranscriptPage;
    let target: ConversationOpenResult["target"];
    if (input.target.kind === "session") {
      if (input.target.sessionId !== snapshot.sessionId) {
        throw new StudioHostError("CURSOR_STALE", "Conversation target is not the active Runtime session");
      }
      page = await this.readTranscript(input.limit === undefined ? {} : { limit: input.limit });
      target = {
        kind: "session",
        sessionId: input.target.sessionId,
        conversationSessionId: page.sessionId,
      };
    } else {
      if (input.target.parentSessionId !== snapshot.sessionId) {
        throw new StudioHostError("CURSOR_STALE", "Agent conversation parent is not the active Runtime session");
      }
      page = await this.readAgentConversation({
        agentId: input.target.agentId,
        ...(input.limit === undefined ? {} : { limit: input.limit }),
      });
      target = {
        kind: "agent",
        parentSessionId: input.target.parentSessionId,
        agentId: input.target.agentId,
        conversationSessionId: page.sessionId,
      };
    }
    if (input.target.kind === "session" && branchRevision !== (this.#conversationBranchRevisions.get(snapshot.sessionId) ?? 0)) {
      throw new StudioHostError("CURSOR_STALE", hostText("读取期间对话分支已切换，请重新载入。", "The conversation branch changed while loading. Reopen it."));
    }
    const current = this.bridge.projectionSnapshot();
    const replay = this.#conversation.snapshot(page.sessionId);
    const reconciled =
      replay.status === "resyncRequired" &&
      current !== undefined &&
      this.#isTargetIdle(current, target) &&
      this.#conversation.acknowledgePersisted(page.sessionId, openBarrier);
    const live = reconciled
      ? {
          status: "complete" as const,
          watermark: replay.watermark,
          events: [],
        }
      : replay.status === "resyncRequired"
      ? replay
      : {
          status: "complete" as const,
          watermark: replay.watermark,
          events: replay.events.map(({ streamSeq, envelope }) => ({
            streamSeq,
            eventSeq: Number(envelope.eventSeq),
            stateVersion: Number(envelope.stateVersion),
            occurredAt: envelope.occurredAt,
            update: envelope.event,
          })),
        };
    return { target, page, live };
  }

  #isTargetIdle(snapshot: OperatorStateSnapshot, target: ConversationOpenResult["target"]): boolean {
    const activeJob = (job: OperatorStateSnapshot["jobs"][number]) =>
      job.status === "running" || job.status === "queued";
    if (target.kind === "session") {
      if (snapshot.isStreaming !== false || snapshot.isCompacting !== false || snapshot.awaitingAsyncWork === true) {
        return false;
      }
      if (!Array.isArray(snapshot.jobs)) return true;
      return !snapshot.jobs.some(
        (job) => activeJob(job) && (job.ownerAgentId === "main" || job.ownerAgentId === "Main"),
      );
    }
    if (!Array.isArray(snapshot.agents)) return false;
    const agent = snapshot.agents.find((entry) => entry.agentId === target.agentId);
    if (agent !== undefined) {
      if (
        agent.status === "starting" ||
        agent.status === "running" ||
        agent.status === "reviving" ||
        agent.queued === true ||
        agent.activeJobIds.length > 0
      ) {
        return false;
      }
    }
    if (!Array.isArray(snapshot.jobs)) return true;
    return !snapshot.jobs.some(
      (job) => activeJob(job) && (job.ownerAgentId === target.agentId || job.agentId === target.agentId),
    );
  }

  onConversationEvent(listener: (event: StudioConversationForward) => void): () => void {
    return this.#conversation.onEvent(listener);
  }

  setConversationVisibleSessions(ids: ReadonlySet<string> | undefined): void { this.#conversation.setVisibleSessions(ids); }
  getConversationDiagnostics(): Readonly<Record<string, number>> { return this.#conversation.getDiagnostics(); }

  resetConversationReplay(sessionId: string, requestId?: string, preserveTurnId?: string): void {
    if (requestId !== undefined) {
      if (this.#conversationReplayResetRequests.has(requestId)) return;
      this.#conversationReplayResetRequests.add(requestId);
      if (this.#conversationReplayResetRequests.size > COMMAND_LEDGER_TERMINAL_CAP) {
        this.#conversationReplayResetRequests.delete(this.#conversationReplayResetRequests.values().next().value!);
      }
    }
    this.#conversationBranchRevisions.set(sessionId, (this.#conversationBranchRevisions.get(sessionId) ?? 0) + 1);
    this.#conversation.resetSession(sessionId, preserveTurnId);
  }

  replayConversationEvents(
    sessionId: SessionId,
    listener: (event: StudioConversationForward) => void,
    options?: { readonly emitResyncOnOverflow?: boolean },
  ): void {
    this.#conversation.replay(sessionId, listener, options);
  }

  onConversationResync(listener: (reason: string) => void): () => void {
    return this.#conversation.onResync(listener);
  }

  onInteractionEvent(listener: (event: StudioInteractionForward) => void): () => void {
    return this.#interaction.onEvent(listener);
  }

  onTelemetryEvent(listener: (event: StudioTelemetryForward) => void): () => void {
    return this.#telemetry.onEvent(listener);
  }

  onTanEvent(listener: (event: StudioTanForward) => void): () => void {
    this.#tanListeners.add(listener);
    return () => this.#tanListeners.delete(listener);
  }

  onBtwEvent(listener: (event: StudioBtwForward) => void): () => void {
    return this.#btw.onEvent(listener);
  }

  requestIdForCommandId(commandId: CommandId): string | undefined {
    return this.ledger.get(commandId)?.requestId ?? this.ledger.getByRequestId(String(commandId))?.requestId;
  }

  messagesCursor(): OpaqueCursor | undefined {
    return this.bridge.messagesCursor();
  }

  runtimeLost(runtimeId: RuntimeId, runtimeEpoch: RuntimeEpoch): CommandLedgerEntry[] {
    this.#conversation.flush();
    const changed = this.ledger.markRuntimeLost(runtimeId, runtimeEpoch);
    const snapshot = this.bridge.projectionSnapshot();
    if (snapshot !== undefined) this.#publish(snapshot);
    this.#conversation.emitResync("runtime lost; re-read open transcripts");
    return changed;
  }

  publication(): RuntimePublication | undefined {
    return this.publications.current();
  }

  /** Recover the Runtime-owned pending interaction when a resident session is reattached. */
  pendingInteraction(): StudioPendingInteraction | undefined {
    return this.publications.current()?.snapshot.pendingInteraction;
  }

  onPublication(listener: (publication: RuntimePublication) => void): () => void {
    this.#publicationListeners.add(listener);
    return () => {
      this.#publicationListeners.delete(listener);
    };
  }

  dispose(): void {
    this.#disposed = true;
    if (this.#resyncTimer !== undefined) clearTimeout(this.#resyncTimer);
    this.#resyncTimer = undefined;
    this.#unsubscribeProjection();
    this.#unsubscribeEvent();
    this.#unsubscribeComputer?.();
    this.#computerListeners.clear();
    this.#unsubscribeResync();
    this.#publicationListeners.clear();
    this.#conversation.dispose();
    this.#conversationBranchRevisions.clear();
    this.#conversationReplayResetRequests.clear();
    this.#interaction.dispose();
    this.#telemetry.dispose();
    this.#btw.dispose();
    this.#tanListeners.clear();
  }
}
