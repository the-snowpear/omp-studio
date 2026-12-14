import type {
  ClientInteraction, CommandRequestId, DiagnosticEntry, RuntimeConnection,
  RuntimeEpoch, RuntimeId, SessionId, StateVersion,
} from "@omp-studio/client-contract";
import type {
  RuntimePublication, StudioBtwForward, StudioComputerForward, StudioTanForward,
  StudioConversationForward, StudioInteractionForward, StudioTelemetryForward,
} from "@omp-studio/studio-host";
import { isAllowListedConversationKind } from "@omp-studio/studio-host";
import { mapRemoteInteractionToClient } from "../interaction-map.js";
import { disconnectDiagnostic, unavailableDiagnostic } from "./runtime-diagnostics.js";
import type { FacadeContext } from "./shared.js";

function guiInteractionKey(interactionId: string, leaseGeneration: number): string {
  return `${interactionId}:${leaseGeneration}`;
}

function connectionEquals(left: RuntimeConnection, right: RuntimeConnection): boolean {
  return (
    left.status === right.status &&
    left.sessionBound === right.sessionBound &&
    left.classification === right.classification &&
    left.runtimeId === right.runtimeId &&
    left.runtimeEpoch === right.runtimeEpoch &&
    left.unavailableCode === right.unavailableCode &&
    left.unavailableReason === right.unavailableReason &&
    left.rejectionCode === right.rejectionCode &&
    left.disconnectCode === right.disconnectCode &&
    left.disconnectReason === right.disconnectReason &&
    left.exitCode === right.exitCode &&
    left.exitSignal === right.exitSignal &&
    left.disconnectedAt === right.disconnectedAt &&
    left.autoRespawn === right.autoRespawn
  );
}

/** Owns Runtime subscriptions, publication watermarks and epoch-bound forwards. */
export class RuntimeEvents {
  #lastEmittedConnection: RuntimeConnection | undefined;

  #lastPublishedVersion: StateVersion | undefined;

  #lastPublishedRuntimeId: RuntimeId | undefined;

  #lastPublishedEpoch: RuntimeEpoch | undefined;

  /** A connection fence requires replay even when the Runtime version did not advance. */
  #snapshotReplayRequired = false;

  /** Last GUI `interaction.required` published as `id:generation`. Snapshot recovery must not re-emit the same card. */
  #lastGuiInteractionKey: string | undefined;

  readonly conversationDiagnostics: DiagnosticEntry[] = [];
  readonly runtimeLossDiagnostics: DiagnosticEntry[] = [];
  readonly #context: FacadeContext;

  constructor(context: FacadeContext) {
    this.#context = context;
  }

  connectionForBootstrap(): RuntimeConnection {
    const connection = this.#context.runtime.currentConnection();
    this.#lastEmittedConnection = connection;
    return connection;
  }

  start(): void {
    const options = this.#context.options;
    this.#lastEmittedConnection = this.#context.runtime.currentConnection();
    this.#context.subscriptions.connection = options.runtime?.onConnectionChanged?.(() => this.syncRuntimeEvents());
    const onPublication = options.runtime?.onPublication;
    if (onPublication !== undefined) {
      this.#context.subscriptions.publication = onPublication((publication) => this.#onPublication(publication));
    }
  }

  bindStreams(): void {
    this.#bindConversation();
    this.#bindTelemetry();
    this.#bindBtw();
    this.#bindTan();
    this.#bindComputer();
    this.#bindInteraction();
  }

  syncRuntimeEvents(): void {
    const next = this.#context.runtime.currentConnection();
    const prev = this.#lastEmittedConnection;
    this.#lastEmittedConnection = next;
    if (prev === undefined || connectionEquals(prev, next)) {
      return;
    }
    if (prev.status !== "connected" || next.status !== "connected" || prev.sessionBound !== next.sessionBound) {
      this.#snapshotReplayRequired = true;
      this.#lastGuiInteractionKey = undefined;
    }
    this.#context.bus.emit({
      kind: "runtime.changed",
      connection: next,
      ...(next.runtimeEpoch === undefined ? {} : { runtimeEpoch: next.runtimeEpoch }),
    });
    if (
      next.status === "disconnected" ||
      next.status === "unavailable"
    ) {
      const lossChanged =
        prev.status !== next.status ||
        prev.disconnectCode !== next.disconnectCode ||
        prev.exitCode !== next.exitCode ||
        prev.exitSignal !== next.exitSignal ||
        prev.rejectionCode !== next.rejectionCode ||
        prev.autoRespawn !== next.autoRespawn ||
        prev.unavailableCode !== next.unavailableCode;
      if (lossChanged) this.#recordRuntimeLossDiagnostic(next);
    }
  }

  #recordRuntimeLossDiagnostic(connection: RuntimeConnection): void {
    const now = this.#context.options.diagnostics.now();
    const diagnostic =
      connection.status === "disconnected"
        ? disconnectDiagnostic(
            connection.disconnectCode === undefined
              ? undefined
              : {
                  code: connection.disconnectCode,
                  reason: connection.disconnectReason ?? "",
                  ...(connection.disconnectedAt === undefined ? {} : { occurredAt: connection.disconnectedAt }),
                  ...(connection.exitCode === undefined ? {} : { exitCode: connection.exitCode }),
                  ...(connection.exitSignal === undefined ? {} : { exitSignal: connection.exitSignal }),
                  ...(connection.autoRespawn === undefined ? {} : { autoRespawn: connection.autoRespawn }),
                },
          )
        : unavailableDiagnostic(
            connection.unavailableCode === undefined
              ? undefined
              : { code: connection.unavailableCode, reason: connection.unavailableReason ?? "", ...(connection.rejectionCode === undefined ? {} : { rejectionCode: connection.rejectionCode }) },
          );
    const occurredAt = connection.disconnectedAt ?? now;
    const last = this.runtimeLossDiagnostics[this.runtimeLossDiagnostics.length - 1];
    const nextEntry: DiagnosticEntry = {
      entryId: this.#context.options.diagnostics.newEntryId(),
      scope: "host",
      level: connection.status === "unavailable" ? "warning" : "error",
      message: diagnostic.message,
      ...(diagnostic.detail === undefined ? {} : { detail: diagnostic.detail }),
      occurredAt,
    };
    if (last !== undefined && last.detail?.code === nextEntry.detail?.code && last.occurredAt === occurredAt) {
      this.runtimeLossDiagnostics[this.runtimeLossDiagnostics.length - 1] = nextEntry;
    } else {
      this.runtimeLossDiagnostics.push(nextEntry);
      if (this.runtimeLossDiagnostics.length > 8) this.runtimeLossDiagnostics.shift();
    }
    this.#context.bus.emit({ kind: "diagnostics.changed" });
  }

  #onPublication(publication: RuntimePublication): void {
    const snapshot = publication.snapshot;
    // A resident Worker may be re-selected with an older per-Worker epoch.
    // Publish the connection change first so the Client resets its active
    // Runtime fence before receiving that Worker's snapshot.
    this.syncRuntimeEvents();
    const version = snapshot.stateVersion;
    const currentConnection = this.#lastEmittedConnection;
    const ready = currentConnection?.status === "connected" && currentConnection.sessionBound
      && currentConnection.runtimeId === snapshot.runtimeId
      && currentConnection.runtimeEpoch === snapshot.runtimeEpoch;
    const identityChanged =
      this.#lastPublishedRuntimeId !== snapshot.runtimeId ||
      this.#lastPublishedEpoch !== snapshot.runtimeEpoch;
    if (ready && identityChanged) {
      const hadIdentity = this.#lastPublishedRuntimeId !== undefined;
      this.#lastPublishedRuntimeId = snapshot.runtimeId;
      this.#lastPublishedEpoch = snapshot.runtimeEpoch;
      this.#lastPublishedVersion = undefined;
      // First publication is not a Runtime switch; keep a live-event key so
      // the follow-up snapshot of the same lease does not toast again.
      if (hadIdentity) {
        this.#lastGuiInteractionKey = undefined;
      }
    }
    let publishedSnapshot = false;
    if (ready && (this.#lastPublishedVersion === undefined
      || Number(version) > Number(this.#lastPublishedVersion)
      || (this.#snapshotReplayRequired && version === this.#lastPublishedVersion))) {
      this.#lastPublishedVersion = version;
      this.#snapshotReplayRequired = false;
      publishedSnapshot = true;
      this.#context.bus.emit({
        kind: "snapshot",
        snapshot,
        runtimeEpoch: snapshot.runtimeEpoch,
        stateVersion: version,
      });
    }
    if (publishedSnapshot) {
      const pending = snapshot.pendingInteraction;
      if (pending?.owner === "gui") {
        const requestId = this.#context.runtime.runtimeSession()?.requestIdForCommandId?.(pending.request.commandId) as CommandRequestId | undefined;
        const mapped = mapRemoteInteractionToClient(
          pending.request,
          snapshot.sessionId as SessionId,
          pending.leaseGeneration,
          requestId,
        );
        if (mapped !== undefined) {
          this.#emitGuiRequiredOnce(mapped, snapshot.runtimeEpoch, version);
        }
      } else {
        this.#lastGuiInteractionKey = undefined;
      }
    }
    for (const entry of publication.terminalOutcomes) {
      this.#context.emitLedgerReceipt(entry);
    }
  }

  #bindConversation(): void {
    const runtime = this.#context.options.runtime;
    if (runtime === undefined) {
      return;
    }
    if (runtime.onConversationEvent !== undefined) {
      this.#context.subscriptions.conversation = runtime.onConversationEvent((event) => this.#onConversationForward(event));
      if (runtime.onConversationResync !== undefined) {
        this.#context.subscriptions.conversationResync = runtime.onConversationResync((reason) => this.#onConversationResync(reason));
      }
      return;
    }
    const session = this.#context.runtime.runtimeSession();
    if (session === undefined) {
      return;
    }
    this.#context.subscriptions.conversation = session.onConversationEvent((event) => this.#onConversationForward(event));
    this.#context.subscriptions.conversationResync = session.onConversationResync((reason) => this.#onConversationResync(reason));
  }

  #bindTelemetry(): void {
    const runtime = this.#context.options.runtime;
    if (runtime === undefined) return;
    if (runtime.onTelemetryEvent !== undefined) {
      this.#context.subscriptions.telemetry = runtime.onTelemetryEvent((event) => this.#onTelemetryForward(event));
      return;
    }
    const session = this.#context.runtime.runtimeSession();
    if (session?.onTelemetryEvent !== undefined) {
      this.#context.subscriptions.telemetry = session.onTelemetryEvent((event) => this.#onTelemetryForward(event));
    }
  }

  #onTelemetryForward(forward: StudioTelemetryForward): void {
    this.syncRuntimeEvents();
    const snapshot = this.#context.runtime.currentSnapshotRef();
    if (snapshot === undefined) return;
    const envelope = forward.envelope;
    if (envelope.runtimeEpoch !== snapshot.runtimeEpoch) return;
    const event = envelope.event;
    if (event.sessionId !== snapshot.sessionId || event.telemetry.sessionId !== snapshot.sessionId) return;
    this.#context.bus.emit({
      kind: "telemetry.changed",
      runtimeEpoch: envelope.runtimeEpoch,
      stateVersion: envelope.stateVersion,
      occurredAt: envelope.occurredAt,
      sessionId: event.sessionId as SessionId,
      telemetry: event.telemetry,
    });
    this.#context.options.telemetryStore?.record(event.sessionId, event.telemetry);
  }

  #bindComputer(): void {
    const runtime = this.#context.options.runtime;
    if (runtime?.onComputerEvent) {
      this.#context.subscriptions.computer = runtime.onComputerEvent(event => this.#onComputerForward(event));
    } else {
      this.#context.subscriptions.computer = this.#context.runtime.runtimeSession()?.onComputerEvent?.(event => this.#onComputerForward(event));
    }
  }

  #onComputerForward({ envelope }: StudioComputerForward): void {
    this.syncRuntimeEvents();
    const snapshot = this.#context.runtime.currentSnapshotRef();
    if (!snapshot || envelope.runtimeEpoch !== snapshot.runtimeEpoch || envelope.event.sessionId !== snapshot.sessionId) return;
    this.#context.bus.emit({
      kind: "computer.changed",
      runtimeEpoch: envelope.runtimeEpoch,
      stateVersion: envelope.stateVersion,
      occurredAt: envelope.occurredAt,
      change: envelope.event,
    });
  }

  #bindTan(): void {
    const runtime = this.#context.options.runtime;
    const listener = ({ sessionId, envelope }: StudioTanForward) => {
      this.syncRuntimeEvents();
      const snapshot = this.#context.runtime.currentSnapshotRef();
      if (!snapshot || envelope.runtimeEpoch !== snapshot.runtimeEpoch || sessionId !== snapshot.sessionId) return;
      this.#context.bus.emit({
        kind: "tan.changed",
        sessionId: sessionId as SessionId,
        eventSeq: Number(envelope.eventSeq),
        runtimeEpoch: envelope.runtimeEpoch,
        stateVersion: envelope.stateVersion,
        occurredAt: envelope.occurredAt,
        tan: envelope.event.tan,
      });
    };
    this.#context.subscriptions.tan = runtime?.onTanEvent
      ? runtime.onTanEvent(listener)
      : this.#context.runtime.runtimeSession()?.onTanEvent?.(listener);
  }

  #bindBtw(): void {
    const runtime = this.#context.options.runtime;
    if (runtime === undefined) return;
    if (runtime.onBtwEvent !== undefined) {
      this.#context.subscriptions.btw = runtime.onBtwEvent((event) => this.#onBtwForward(event));
      return;
    }
    const session = this.#context.runtime.runtimeSession();
    if (session?.onBtwEvent !== undefined) {
      this.#context.subscriptions.btw = session.onBtwEvent((event) => this.#onBtwForward(event));
    }
  }

  /**
   * Attach the current session identity to a BTW delta. The Runtime scopes the
   * side-channel to the live session implicitly, so unlike telemetry there is
   * no sessionId on the wire to cross-check; a snapshot-less or epoch-mismatched
   * forward is dropped rather than attributed to whatever session is current.
   */
  #onBtwForward(forward: StudioBtwForward): void {
    this.syncRuntimeEvents();
    const snapshot = this.#context.runtime.currentSnapshotRef();
    if (snapshot === undefined) return;
    const envelope = forward.envelope;
    if (envelope.runtimeEpoch !== snapshot.runtimeEpoch) return;
    this.#context.bus.emit({
      kind: "btw.changed",
      runtimeEpoch: envelope.runtimeEpoch,
      stateVersion: envelope.stateVersion,
      occurredAt: envelope.occurredAt,
      sessionId: snapshot.sessionId as SessionId,
      eventSeq: Number(envelope.eventSeq),
      snapshot: envelope.event.snapshot,
    });
  }

  #bindInteraction(): void {
    const runtime = this.#context.options.runtime;
    if (runtime?.onInteractionEvent === undefined) {
      return;
    }
    this.#context.subscriptions.interaction = runtime.onInteractionEvent((event) => this.#onInteractionForward(event));
  }

  #onInteractionForward(forward: StudioInteractionForward): void {
    this.syncRuntimeEvents();
    const snapshot = this.#context.runtime.currentSnapshotRef();
    if (snapshot === undefined) {
      return;
    }
    const envelope = forward.envelope;
    if (envelope.runtimeEpoch !== snapshot.runtimeEpoch) {
      return;
    }
    const event = envelope.event;
    if (event.kind === "interaction.resolved") {
      if (this.#lastGuiInteractionKey === guiInteractionKey(event.interactionId, event.leaseGeneration)) {
        this.#lastGuiInteractionKey = undefined;
      }
      this.#context.bus.emit({
        kind: "interaction.resolved",
        runtimeEpoch: envelope.runtimeEpoch,
        stateVersion: envelope.stateVersion,
        occurredAt: envelope.occurredAt,
        interactionId: event.interactionId,
        leaseGeneration: event.leaseGeneration,
        outcome: event.outcome,
        ...(event.resolutionSource === undefined ? {} : { resolutionSource: event.resolutionSource }),
        ...(event.toolCallId === undefined ? {} : { toolCallId: event.toolCallId }),
        ...(event.parentToolCallId === undefined ? {} : { parentToolCallId: event.parentToolCallId }),
        ...(event.toolName === undefined ? {} : { toolName: event.toolName }),
        ...(event.approved === undefined ? {} : { approved: event.approved }),
      });
      return;
    }
    if (event.owner === "tui") {
      this.#recordConversationDiagnostic("A terminal-owned interaction is pending; handle it in the TUI");
      return;
    }
    const requestId = forward.clientRequestId as CommandRequestId | undefined;
    const mapped = mapRemoteInteractionToClient(
      event.request,
      snapshot.sessionId as SessionId,
      event.leaseGeneration,
      requestId,
    );
    if (mapped === undefined) {
      this.#recordConversationDiagnostic("Dropped an interaction with an unsupported kind");
      return;
    }
    this.#emitGuiRequiredOnce(mapped, envelope.runtimeEpoch, envelope.stateVersion, envelope.occurredAt);
  }

  #emitGuiRequiredOnce(
    interaction: ClientInteraction,
    runtimeEpoch: RuntimeEpoch,
    stateVersion: StateVersion,
    occurredAt?: string,
  ): void {
    const key = guiInteractionKey(interaction.interactionId, interaction.leaseGeneration);
    if (this.#lastGuiInteractionKey === key) {
      return;
    }
    this.#lastGuiInteractionKey = key;
    this.#context.bus.emit({
      kind: "interaction.required",
      runtimeEpoch,
      stateVersion,
      ...(occurredAt === undefined ? {} : { occurredAt }),
      interaction,
    });
  }

  #onConversationResync(reason: string): void {
    this.syncRuntimeEvents();
    this.#context.bus.emit({ kind: "resync.required", reason });
  }

  #onConversationForward(forward: StudioConversationForward): void {
    this.syncRuntimeEvents();
    // Hottest Host path: one epoch read per streamed event, no snapshot copy.
    const runtimeEpoch = this.#context.runtime.currentSnapshotRef()?.runtimeEpoch;
    if (runtimeEpoch === undefined) {
      return;
    }
    const envelope = forward.envelope;
    if (envelope.runtimeEpoch !== runtimeEpoch) {
      return;
    }
    const update = envelope.event;
    if (!isAllowListedConversationKind(update.kind) || typeof update.sessionId !== "string" || update.sessionId.length === 0) {
      this.#recordConversationDiagnostic("Dropped a malformed conversation event; transcript resync is required");
      this.#context.bus.emit({
        kind: "resync.required",
        reason: "conversation mapping failed; re-read open transcripts",
      });
      return;
    }
    this.#context.bus.emit({
      kind: "conversation.changed",
      runtimeEpoch: envelope.runtimeEpoch,
      stateVersion: envelope.stateVersion,
      occurredAt: envelope.occurredAt,
      sessionId: update.sessionId as SessionId,
      streamSeq: forward.streamSeq,
      eventSeq: Number(envelope.eventSeq),
      update,
    });
  }

  #recordConversationDiagnostic(message: string): void {
    this.conversationDiagnostics.push({
      entryId: this.#context.options.diagnostics.newEntryId(),
      scope: "runtime",
      level: "warning",
      message,
      occurredAt: this.#context.options.diagnostics.now(),
    });
    if (this.conversationDiagnostics.length > 8) {
      this.conversationDiagnostics.shift();
    }
    this.#context.bus.emit({ kind: "diagnostics.changed" });
  }

}
