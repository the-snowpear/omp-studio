import { randomUUID } from "node:crypto";
import { isSensitiveOperationKind } from "@omp-studio/studio-protocol";
import type { RuntimeViewOperation, SecretsOperation, StudioRequest } from "@omp-studio/studio-protocol";
import { isComputerWorkspaceCommand, type ComputerWorkspaceQuery, type ContextViewOperation } from "@omp-studio/studio-protocol";
import { isWorkbenchOperationKind } from "@omp-studio/studio-protocol";
import type {
  ClientCommandAccepted,
  ClientCommandRequest,
  ClientInteraction,
  ClientQueryRequest,
  ClientQueryResponse,
  CommandName,
  CommandInput,
  CommandRequestId,
  DiagnosticEntry,
  DiagnosticReadModel,
  EnvironmentReadModel,
  InteractionId,
  RuntimeChannel,
  RuntimeConnection,
  RuntimeEpoch,
  RuntimeId,
  RuntimeInstallState,
  SessionId,
  StateVersion,
} from "@omp-studio/client-contract";
import type {
  CapabilityManifest,
  ConversationOpenResult,
  OperatorCommandManifest,
  OperatorStateSnapshot,
  RuntimeInstallationManifest,
} from "@omp-studio/studio-protocol";
import type { StudioOperation } from "@omp-studio/studio-protocol";
import type {
  RuntimePublication,
  StudioBtwForward,
  StudioComputerForward,
  StudioConversationForward,
  StudioInteractionForward,
  StudioTelemetryForward,
} from "@omp-studio/studio-host";
import { isAllowListedConversationKind, StudioHostError } from "@omp-studio/studio-host";
import type { HostEventContext } from "../events.js";
import { buildDiagnosticsReadModel, neutralCapabilityManifest, neutralCommandManifest, redactText } from "../read-models.js";
import { mapRemoteInteractionToClient } from "../interaction-map.js";
import { hostText } from "../locale.js";
import {
  formatRuntimeDisconnectMessage,
  formatRuntimeUnavailableMessage,
  isClientError,
  toClientError,
  type HostManifestProvider,
  type HostRuntimeAccess,
  type HostRuntimeDisconnect,
  type HostRuntimeHelloView,
  type HostRuntimeUnavailable,
} from "../services.js";
import { clientError, unavailableError, isThreadCommandInput, type FacadeContext } from "./shared.js";

function guiInteractionKey(interactionId: string, leaseGeneration: number): string {
  return `${interactionId}:${leaseGeneration}`;
}

/**
 * Runtime validates operation shapes; the Host only keeps fields that the
 * desktop seam injects (staged transfers, resolved paths) out of client hands.
 */
function rejectPrivateOperationFields(commandName: CommandName, input: unknown): void {
  if (!isWorkbenchOperationKind(commandName) || input === null || typeof input !== "object") return;
  if ("inputTransfers" in input || "targetCwd" in input || "kind" in input ||
      (commandName === "worktrees.session.resume.prepare" && "executionCwd" in input)) {
    throw clientError("INVALID_ARGUMENT", `${commandName} input is invalid: Private operation fields are not client inputs`);
  }
}

function validateInteractionValue(value: unknown): void {
  const MAX_TEXT = 128 * 1024;
  const MAX_ITEMS = 256;
  if (value === undefined || typeof value === "boolean") return;
  if (typeof value === "string") {
    if (value.length > MAX_TEXT) throw clientError("INVALID_ARGUMENT", "interaction.respond text value is too large");
    return;
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_ITEMS) throw clientError("INVALID_ARGUMENT", "interaction.respond has too many selected values");
    if (value.every((item) => typeof item === "string" && item.length <= MAX_TEXT)) return;
    throw clientError("INVALID_ARGUMENT", "interaction.respond array value must contain only strings");
  }
  if (value !== null && typeof value === "object") {
    try {
      if (JSON.stringify(value).length <= MAX_TEXT) return;
    } catch {
      // Fall through to the same fail-closed error as non-JSON values.
    }
  }
  throw clientError("INVALID_ARGUMENT", "interaction.respond value has an unsupported shape");
}

function isInteractionCommandInput(
  value: unknown,
): value is {
  readonly interactionId: InteractionId;
  readonly leaseGeneration: number;
  readonly decision: "submit" | "cancel";
  readonly value?: unknown;
} {
  if (value === null || typeof value !== "object") return false;
  if (!("interactionId" in value) || !("leaseGeneration" in value) || !("decision" in value)) return false;
  const { interactionId, leaseGeneration, decision } = value;
  if (typeof interactionId !== "string" || interactionId.length === 0) return false;
  if (typeof leaseGeneration !== "number" || !Number.isSafeInteger(leaseGeneration) || leaseGeneration < 1) return false;
  return decision === "submit" || decision === "cancel";
}

function unavailableDiagnostic(facts: HostRuntimeUnavailable | undefined): {
  readonly message: string;
  readonly detail?: Readonly<Record<string, unknown>>;
} {
  if (facts === undefined) {
    return { message: "Runtime is not available" };
  }
  const reason = redactText(facts.reason);
  return {
    message: formatRuntimeUnavailableMessage(facts),
    detail: { code: facts.code, reason, ...(facts.rejectionCode === undefined ? {} : { rejectionCode: facts.rejectionCode }) },
  };
}

function disconnectDiagnostic(facts: HostRuntimeDisconnect | undefined): {
  readonly message: string;
  readonly detail?: Readonly<Record<string, unknown>>;
} {
  if (facts === undefined) {
    return { message: "Runtime connection was lost" };
  }
  const reason = redactText(facts.reason);
  return {
    message: formatRuntimeDisconnectMessage(facts),
    detail: {
      code: facts.code,
      reason,
      ...(facts.occurredAt === undefined ? {} : { occurredAt: facts.occurredAt }),
      ...(facts.exitCode === undefined ? {} : { exitCode: facts.exitCode }),
      ...(facts.exitSignal === undefined ? {} : { exitSignal: facts.exitSignal }),
      ...(facts.autoRespawn === undefined ? {} : { autoRespawn: facts.autoRespawn }),
    },
  };
}

function readUnavailable(runtime: HostRuntimeAccess | undefined): HostRuntimeUnavailable | undefined {
  try {
    const facts = runtime?.unavailable?.();
    if (facts === undefined) return undefined;
    const reason = redactText(facts.reason).trim();
    return { code: facts.code, reason, ...(facts.rejectionCode === undefined ? {} : { rejectionCode: facts.rejectionCode }) };
  } catch {
    return undefined;
  }
}

function readDisconnect(runtime: HostRuntimeAccess | undefined): HostRuntimeDisconnect | undefined {
  try {
    const facts = runtime?.disconnect?.();
    if (facts === undefined) return undefined;
    const reason = redactText(facts.reason).trim();
    return {
      code: facts.code,
      reason,
      ...(facts.occurredAt === undefined ? {} : { occurredAt: facts.occurredAt }),
      ...(facts.exitCode === undefined ? {} : { exitCode: facts.exitCode }),
      ...(facts.exitSignal === undefined ? {} : { exitSignal: facts.exitSignal }),
      ...(facts.autoRespawn === undefined ? {} : { autoRespawn: facts.autoRespawn }),
    };
  } catch {
    return undefined;
  }
}

function connectionEquals(left: RuntimeConnection, right: RuntimeConnection): boolean {
  return (
    left.status === right.status &&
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

/** Runtime bridge dispatch, connection fencing and event forwarding. */
export class RuntimeFacade {

  #lastHello: HostRuntimeHelloView | undefined;

  #lastEmittedConnection: RuntimeConnection | undefined;

  #lastPublishedVersion: StateVersion | undefined;

  #lastPublishedRuntimeId: RuntimeId | undefined;

  #lastPublishedEpoch: RuntimeEpoch | undefined;

  /** A connection fence requires replay even when the Runtime version did not advance. */
  #snapshotReplayRequired = false;

  /** Last GUI `interaction.required` published as `id:generation`. Snapshot recovery must not re-emit the same card. */
  #lastGuiInteractionKey: string | undefined;

  #installInFlight = false;

  #lastInstallResult: RuntimeInstallState | undefined;

  readonly #conversationDiagnostics: DiagnosticEntry[] = [];

  readonly #runtimeLossDiagnostics: DiagnosticEntry[] = [];

  readonly #context: FacadeContext;

  constructor(context: FacadeContext) {
    this.#context = context;
  }

  async query(request: ClientQueryRequest): Promise<ClientQueryResponse | undefined> {
    if (isSensitiveOperationKind(request.queryName)) {
      const session = this.runtimeSession();
      const snapshot = this.currentSnapshotRef();
      if (!session || !snapshot) {
        throw unavailableError(hostText("秘密保护需要连接 Runtime", "Secret protection requires a connected Runtime"));
      }
      // A query response is private to its caller: no command registry, event bus,
      // diagnostics payload, or broadcast snapshot ever owns this input.
      try {
        const receipt = await session.invoke({
          type: "studio.request",
          requestId: randomUUID(),
          runtimeEpoch: snapshot.runtimeEpoch,
          operation: { ...request.input, kind: request.queryName } as SecretsOperation,
        } as StudioRequest);
        if (receipt.status !== "completed") {
          if (receipt.error && receipt.error.code !== "INTERNAL_ERROR") {
            throw new StudioHostError(receipt.error.code, receipt.error.message);
          }
          throw unavailableError(hostText("秘密操作不可用", "Secret operation unavailable"));
        }
        return { ok: true, queryName: request.queryName, result: receipt.result } as ClientQueryResponse;
      } catch (error) {
        if (isClientError(error) || (error instanceof StudioHostError && error.code !== "INTERNAL_ERROR")) {
          throw toClientError(error);
        }
        throw unavailableError(hostText("秘密操作不可用", "Secret operation unavailable"));
      }
    }
    switch (request.queryName) {
      case "computer.workspace.get":
      case "computer.activity.list":
      case "computer.frame.get":
      case "computer.structure.get": {
        const operation = { ...request.input, kind: request.queryName } as ComputerWorkspaceQuery;
        const snapshot = this.currentSnapshotRef();
        if (!snapshot) throw unavailableError("Computer workspace requires a connected Runtime");
        if (snapshot.sessionId !== operation.sessionId) throw clientError("INVALID_ARGUMENT", "Computer session is not active in this context");
        await this.requireComputerCapability(request.queryName);
        const runtime = this.#context.options.runtime;
        const session = this.runtimeSession();
        const readComputer = runtime?.readComputer?.bind(runtime) ?? session?.readComputer?.bind(session);
        if (!readComputer) throw clientError("CAPABILITY_UNAVAILABLE", "Computer workspace query channel is not available on this Host");
        const result = await readComputer(operation);
        const current = this.currentSnapshotRef();
        if (!current || current.runtimeId !== snapshot.runtimeId || current.runtimeEpoch !== snapshot.runtimeEpoch || current.sessionId !== snapshot.sessionId) {
          throw clientError("STALE_EPOCH", "Runtime session changed during Computer read");
        }
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "browser.relayHost.status":
      case "runtime.close.confirm":
      case "interaction.form.read":
      case "browser.webmcp.list":
      case "shell.view.read":
      case "shell.view.release":
      case "live.webrtc.connect":
      case "live.webrtc.status":
      case "live.webrtc.mute":
      case "live.webrtc.release": {
        return this.readRuntimeView(request);
      }
      case "context.view.open":
      case "context.view.list":
      case "context.view.entry":
      case "context.view.release": {
        const session = this.runtimeSession();
        if (!session) throw unavailableError("Context requires a connected Runtime");
        const result = await session.readContext({ kind: request.queryName, ...request.input } as ContextViewOperation);
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "prediction.query": {
        const input = (request as ClientQueryRequest<"prediction.query">).input;
        const session = this.runtimeSession();
        if (!session) throw unavailableError("Prediction requires a connected Runtime");
        return { ok: true, queryName: request.queryName, result: await session.predict(input) } as ClientQueryResponse;
      }
      case "environment.get": {
        const result = await this.#queryEnvironment();
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "capabilities.get": {
        const result = await this.queryCapabilities();
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "commands.getManifest": {
        const result = await this.#queryCommandManifest();
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "diagnostics.get": {
        const result = await this.#queryDiagnostics();
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "evaluations.exportChunk":
      case "evaluations.patch":
      case "evaluations.retrySpec":
      case "evaluations.context":
      case "evaluations.list":
      case "evaluations.read":
      case "evaluations.rows": {
        const service = this.#context.options.evaluations;
        if (!service) throw clientError("CAPABILITY_UNAVAILABLE", "Evaluation workspace is unavailable on this Host");
        let result: unknown;
        if (request.queryName === "evaluations.exportChunk") result = await service.exportChunk(request.input as { artifactId: string; offset?: number });
        else if (request.queryName === "evaluations.patch") result = await service.patch(request.input as { id: string; offset?: number });
        else if (request.queryName === "evaluations.retrySpec") result = await service.retrySpec((request.input as { id: string }).id);
        else if (request.queryName === "evaluations.context") result = await service.context((request.input as { workspaceId: string }).workspaceId);
        else if (request.queryName === "evaluations.list") result = await service.list(request.input as import("@omp-studio/studio-protocol").EvaluationListInput);
        else if (request.queryName === "evaluations.rows") result = await service.rows(request.input as { id: string });
        else {
          const record = await service.read((request.input as { id: string }).id);
          const pending = record.interaction;
          const clientInteraction = pending && record.sessionId ? mapRemoteInteractionToClient(pending.request, record.sessionId as SessionId, pending.leaseGeneration) : undefined;
          result = { ...record, ...(clientInteraction ? { clientInteraction } : {}) };
        }
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "conversation.open": {
        const openRequest = request as ClientQueryRequest<"conversation.open">;
        const result = await this.#queryConversationOpen(openRequest.input);
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
    }
  }

  async command(request: ClientCommandRequest): Promise<ClientCommandAccepted> {
    switch (request.commandName) {
      case "runtime.install": {
        // The switch verified the discriminant; TS cannot re-narrow the envelope type.
        const installRequest = request as ClientCommandRequest<"runtime.install">;
        return this.#commandInstall(installRequest);
      }
      case "runtime.ensure": {
        const ensureRequest = request as ClientCommandRequest<"runtime.ensure">;
        return this.#commandEnsure(ensureRequest);
      }
      case "interaction.respond": {
        const respondRequest = request as ClientCommandRequest<"interaction.respond">;
        return this.#commandRespond(respondRequest);
      }
      case "permissions.mode.set": {
        const modeRequest = request as ClientCommandRequest<"permissions.mode.set">;
        return this.#commandSetApprovalMode(modeRequest);
      }
      case "evaluations.openWorkspace":
      case "evaluations.prepare":
      case "evaluations.start":
      case "evaluations.control":
      case "evaluations.export":
      case "evaluations.respond": {
        const service = this.#context.options.evaluations;
        if (!service) throw clientError("CAPABILITY_UNAVAILABLE", "Evaluation workspace is unavailable on this Host");
        const commandName = request.commandName;
        return this.#context.commandLocalTask(request, async () => {
          switch (commandName) {
            case "evaluations.openWorkspace": await service.openWorkspace((request.input as {id: string}).id); return { opened: true };
            case "evaluations.prepare": return service.prepare(request.input as CommandInput<"evaluations.prepare">);
            case "evaluations.start": return service.start(request.input as CommandInput<"evaluations.start">);
            case "evaluations.control": return service.control(request.input as CommandInput<"evaluations.control">);
            case "evaluations.export": return service.export(request.input as CommandInput<"evaluations.export">);
            case "evaluations.respond": await service.respond(request.input as CommandInput<"evaluations.respond">); return { responded: true };
          }
        });
      }
      default:
        return this.#dispatchRuntimeCommand(request);
    }
  }

  get installInProgress(): boolean {
    return this.#installInFlight;
  }

  connectionForBootstrap(): RuntimeConnection {
    const connection = this.currentConnection();
    this.#lastEmittedConnection = connection;
    return connection;
  }

  start(): void {
    const options = this.#context.options;
    this.#lastEmittedConnection = this.currentConnection();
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
    this.#bindComputer();
    this.#bindInteraction();
  }

  async readRuntimeView(request: ClientQueryRequest): Promise<ClientQueryResponse> {
        const session = this.runtimeSession();
        if (!session) throw unavailableError("Runtime view requires a connected Runtime");
        const result = await session.readRuntimeView({ ...request.input, kind: request.queryName } as RuntimeViewOperation);
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }

  dispatchRuntimeCommand(request: ClientCommandRequest): Promise<ClientCommandAccepted> {
    return this.#dispatchRuntimeCommand(request);
  }

  /**
   * Recoverable pending interaction for bootstrap (plan §1.4): read the
   * full pending from the Runtime snapshot, map through the same redacting
   * mapper. TUI-owned interactions are never exposed as submittable cards.
   */
  bootstrapPendingInteraction(snapshot: OperatorStateSnapshot): ClientInteraction | undefined {
    const pending = snapshot.pendingInteraction;
    if (pending === undefined || pending.owner !== "gui") {
      return undefined;
    }
    return mapRemoteInteractionToClient(pending.request, snapshot.sessionId as SessionId, pending.leaseGeneration);
  }

  // ------------------------------------------------------------------
  // Bootstrap helpers
  // ------------------------------------------------------------------

  eventContext(): HostEventContext {
    // Read two fields; the operator pack is never copied for an event envelope.
    const snapshot = this.currentSnapshotRef();
    if (snapshot === undefined) {
      return {};
    }
    return { stateVersion: snapshot.stateVersion, runtimeEpoch: snapshot.runtimeEpoch };
  }

  async resolveManifest<T>(provider: HostManifestProvider<T>, fallback: () => T): Promise<T> {
    try {
      const value = await provider();
      return value === undefined ? fallback() : value;
    } catch {
      return fallback();
    }
  }

  // ------------------------------------------------------------------
  // Runtime connection / snapshot access
  // ------------------------------------------------------------------

  #deriveHello(): HostRuntimeHelloView | undefined {
    const runtime = this.#context.options.runtime;
    if (runtime === undefined) {
      return undefined;
    }
    const hello = runtime.hello();
    if (hello !== undefined) {
      this.#lastHello = hello;
    }
    return hello;
  }

  /**
   * Current safe snapshot as an internal read-only view, or undefined when no
   * Runtime is ready. Once a Runtime was seen, a vanished hello isolates its
   * stale snapshot: the facade never serves Runtime state that belongs to a
   * lost epoch.
   *
   * This is the zero-copy seam: the returned object is the committed
   * publication snapshot (`RuntimePublicationStore` hands that same object to
   * every consumer and requires it to be treated as frozen). Internal code may
   * read fields from it, but it must never mutate it and must never hand it to
   * a caller outside the facade. External boundaries copy once through
   * {@link StudioHostClientFacade.snapshotCopy}; cloning per read made every
   * streamed conversation event deep-copy the whole operator pack (agents,
   * jobs, telemetry) two or three times.
   */
  currentSnapshotRef(): OperatorStateSnapshot | undefined {
    const runtime = this.#context.options.runtime;
    if (runtime === undefined) {
      return undefined;
    }
    if (this.#deriveHello() === undefined && this.#lastHello !== undefined) {
      return undefined;
    }
    return runtime.snapshot?.() ?? runtime.session?.publication()?.snapshot;
  }

  /** Narrow existence check: no snapshot copy, no field reads. */
  hasSnapshot(): boolean {
    return this.currentSnapshotRef() !== undefined;
  }

  /** Narrow epoch read for the epoch fence on forwarded Runtime events. */
  #currentRuntimeEpoch(): RuntimeEpoch | undefined {
    return this.currentSnapshotRef()?.runtimeEpoch;
  }

  /**
   * The single external copy of the current snapshot. Call it only where the
   * value leaves the facade (query results, bootstrap); internal reads use
   * {@link StudioHostClientFacade.currentSnapshotRef} so one logical path
   * never copies the operator pack twice.
   */
  snapshotCopy(): OperatorStateSnapshot | undefined {
    const snapshot = this.currentSnapshotRef();
    return snapshot === undefined ? undefined : structuredClone(snapshot);
  }

  currentConnection(): RuntimeConnection {
    const runtime = this.#context.options.runtime;
    if (runtime === undefined) {
      return this.#unavailableConnection();
    }
    const hello = this.#deriveHello();
    if (hello === undefined) {
      if (runtime.startupState?.() === "connecting") {
        return { status: "connecting", classification: "unavailable" };
      }
      const last = this.#lastHello;
      if (last === undefined) {
        return this.#unavailableConnection();
      }
      const lost = readDisconnect(runtime);
      if (lost !== undefined) {
        // Runtime lost: keep the last known identity so clients can isolate
        // its epoch; nothing else is claimed.
        const runtimeId = last.runtimeId as RuntimeId;
        const runtimeEpoch = last.runtimeEpoch as RuntimeEpoch;
        return {
          status: "disconnected",
          classification: last.classification,
          runtimeId,
          runtimeEpoch,
          ...(last.backend === undefined ? {} : { backend: last.backend }),
          ...(last.runtimeVersion === undefined ? {} : { runtimeVersion: last.runtimeVersion }),
          ...(last.upstreamVersion === undefined ? {} : { upstreamVersion: last.upstreamVersion }),
          ...(last.upstreamCommit === undefined ? {} : { upstreamCommit: last.upstreamCommit }),
          disconnectCode: lost.code,
          disconnectReason: lost.reason,
          ...(lost.exitCode === undefined ? {} : { exitCode: lost.exitCode }),
          ...(lost.exitSignal === undefined ? {} : { exitSignal: lost.exitSignal }),
          ...(lost.occurredAt === undefined ? {} : { disconnectedAt: lost.occurredAt }),
          ...(lost.autoRespawn === undefined ? {} : { autoRespawn: lost.autoRespawn }),
        };
      }
      const unavailable = readUnavailable(runtime);
      if (unavailable !== undefined) {
        return {
          status: "unavailable",
          classification: "unavailable",
          unavailableCode: unavailable.code,
          unavailableReason: unavailable.reason,
          ...(unavailable.rejectionCode === undefined ? {} : { rejectionCode: unavailable.rejectionCode }),
        };
      }
      // No disconnect and no unavailable facts: the Host runtime environment is ready
      // and managed (e.g. read-only dormant workspace or between session attaches).
      return {
        status: "connected",
        classification: last.classification,
        runtimeId: last.runtimeId as RuntimeId,
        runtimeEpoch: last.runtimeEpoch as RuntimeEpoch,
        ...(last.backend === undefined ? {} : { backend: last.backend }),
        ...(last.runtimeVersion === undefined ? {} : { runtimeVersion: last.runtimeVersion }),
        ...(last.upstreamVersion === undefined ? {} : { upstreamVersion: last.upstreamVersion }),
        ...(last.upstreamCommit === undefined ? {} : { upstreamCommit: last.upstreamCommit }),
      };
    }
    const hasSnapshot = this.hasSnapshot();
    const runtimeId = hello.runtimeId as RuntimeId;
    const runtimeEpoch = hello.runtimeEpoch as RuntimeEpoch;
    return {
      status: hasSnapshot ? "connected" : "connecting",
      classification: hello.classification,
      runtimeId,
      runtimeEpoch,
      ...(hello.backend === undefined ? {} : { backend: hello.backend }),
      ...(hello.runtimeVersion === undefined ? {} : { runtimeVersion: hello.runtimeVersion }),
      ...(hello.upstreamVersion === undefined ? {} : { upstreamVersion: hello.upstreamVersion }),
      ...(hello.upstreamCommit === undefined ? {} : { upstreamCommit: hello.upstreamCommit }),
    };
  }

  #unavailableConnection(): RuntimeConnection {
    const facts = readUnavailable(this.#context.options.runtime);
    return {
      status: "unavailable",
      classification: "unavailable",
      ...(facts === undefined
        ? {}
        : {
            unavailableCode: facts.code,
            unavailableReason: facts.reason,
            ...(facts.rejectionCode === undefined ? {} : { rejectionCode: facts.rejectionCode }),
          }),
    };
  }

  /**
   * Detect Runtime connection transitions and mirror them as
   * `runtime.changed` events so the client reducer can mark pending
   * commands outcome_unknown on loss/epoch change (§8.3.5).
   */
  syncRuntimeEvents(): void {
    const next = this.currentConnection();
    const prev = this.#lastEmittedConnection;
    this.#lastEmittedConnection = next;
    if (prev === undefined || connectionEquals(prev, next)) {
      return;
    }
    if (prev.status !== "connected" || next.status !== "connected") {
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
    const last = this.#runtimeLossDiagnostics[this.#runtimeLossDiagnostics.length - 1];
    const nextEntry: DiagnosticEntry = {
      entryId: this.#context.options.diagnostics.newEntryId(),
      scope: "host",
      level: connection.status === "unavailable" ? "warning" : "error",
      message: diagnostic.message,
      ...(diagnostic.detail === undefined ? {} : { detail: diagnostic.detail }),
      occurredAt,
    };
    if (last !== undefined && last.detail?.code === nextEntry.detail?.code && last.occurredAt === occurredAt) {
      this.#runtimeLossDiagnostics[this.#runtimeLossDiagnostics.length - 1] = nextEntry;
    } else {
      this.#runtimeLossDiagnostics.push(nextEntry);
      if (this.#runtimeLossDiagnostics.length > 8) this.#runtimeLossDiagnostics.shift();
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
    const ready = currentConnection?.status === "connected"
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
        const requestId = this.runtimeSession()?.requestIdForCommandId?.(pending.request.commandId) as CommandRequestId | undefined;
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
    const session = this.runtimeSession();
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
    const session = this.runtimeSession();
    if (session?.onTelemetryEvent !== undefined) {
      this.#context.subscriptions.telemetry = session.onTelemetryEvent((event) => this.#onTelemetryForward(event));
    }
  }

  #onTelemetryForward(forward: StudioTelemetryForward): void {
    this.syncRuntimeEvents();
    const snapshot = this.currentSnapshotRef();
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

  async requireComputerCapability(kind: string): Promise<void> {
    const manifest = await this.queryCapabilities();
    if (!manifest.capabilities.some(capability => capability.id === kind && capability.grade !== "unavailable")) {
      throw clientError("CAPABILITY_UNAVAILABLE", kind + " is not supported by this Runtime");
    }
  }

  #bindComputer(): void {
    const runtime = this.#context.options.runtime;
    if (runtime?.onComputerEvent) {
      this.#context.subscriptions.computer = runtime.onComputerEvent(event => this.#onComputerForward(event));
    } else {
      this.#context.subscriptions.computer = this.runtimeSession()?.onComputerEvent?.(event => this.#onComputerForward(event));
    }
  }

  #onComputerForward({ envelope }: StudioComputerForward): void {
    this.syncRuntimeEvents();
    const snapshot = this.currentSnapshotRef();
    if (!snapshot || envelope.runtimeEpoch !== snapshot.runtimeEpoch || envelope.event.sessionId !== snapshot.sessionId) return;
    this.#context.bus.emit({
      kind: "computer.changed",
      runtimeEpoch: envelope.runtimeEpoch,
      stateVersion: envelope.stateVersion,
      occurredAt: envelope.occurredAt,
      change: envelope.event,
    });
  }

  #bindBtw(): void {
    const runtime = this.#context.options.runtime;
    if (runtime === undefined) return;
    if (runtime.onBtwEvent !== undefined) {
      this.#context.subscriptions.btw = runtime.onBtwEvent((event) => this.#onBtwForward(event));
      return;
    }
    const session = this.runtimeSession();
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
    const snapshot = this.currentSnapshotRef();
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
    const snapshot = this.currentSnapshotRef();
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

  runtimeSession() {
    return this.#context.options.runtime?.currentSession?.() ?? this.#context.options.runtime?.session;
  }

  #onConversationResync(reason: string): void {
    this.syncRuntimeEvents();
    this.#context.bus.emit({ kind: "resync.required", reason });
  }

  #onConversationForward(forward: StudioConversationForward): void {
    this.syncRuntimeEvents();
    // Hottest Host path: one epoch read per streamed event, no snapshot copy.
    const runtimeEpoch = this.#currentRuntimeEpoch();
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
    this.#conversationDiagnostics.push({
      entryId: this.#context.options.diagnostics.newEntryId(),
      scope: "runtime",
      level: "warning",
      message,
      occurredAt: this.#context.options.diagnostics.now(),
    });
    if (this.#conversationDiagnostics.length > 8) {
      this.#conversationDiagnostics.shift();
    }
    this.#context.bus.emit({ kind: "diagnostics.changed" });
  }

  // ------------------------------------------------------------------
  // Queries
  // ------------------------------------------------------------------

  async #queryEnvironment(): Promise<EnvironmentReadModel> {
    this.syncRuntimeEvents();
    const installed = await this.#currentInstalledManifest();
    return {
      platform: this.#context.options.platform,
      arch: this.#context.options.arch,
      authority: { ...this.#context.options.authority },
      runtime: this.currentConnection(),
      installer: await this.#installState(installed),
    };
  }

  async queryCapabilities(): Promise<CapabilityManifest> {
    return this.resolveManifest(this.#context.options.capabilityManifest, () =>
      neutralCapabilityManifest(this.#context.options.diagnostics.now()),
    );
  }

  async #queryCommandManifest(): Promise<OperatorCommandManifest> {
    return this.resolveManifest(this.#context.options.commandManifest, () =>
      neutralCommandManifest(this.#context.options.diagnostics.now()),
    );
  }

  async #queryDiagnostics(): Promise<DiagnosticReadModel> {
    this.syncRuntimeEvents();
    const now = this.#context.options.diagnostics.now();
    const connection = this.currentConnection();
    const installed = await this.#currentInstalledManifest();
    const installer = await this.#installState(installed);
    const entries: DiagnosticEntry[] = [];
    if (installer.status === "update-available") {
      entries.push({
        entryId: this.#context.options.diagnostics.newEntryId(),
        scope: "installer",
        level: "warning",
        message: "A newer trusted Runtime artifact is available locally",
        detail: {
          ...(installer.version === undefined ? {} : { version: installer.version }),
          ...(installer.availableVersion === undefined ? {} : { availableVersion: installer.availableVersion }),
        },
        occurredAt: now,
      });
    } else if (installed === undefined) {
      entries.push({
        entryId: this.#context.options.diagnostics.newEntryId(),
        scope: "installer",
        level: "warning",
        message: "No trusted Runtime is installed",
        occurredAt: now,
      });
    } else {
      entries.push({
        entryId: this.#context.options.diagnostics.newEntryId(),
        scope: "installer",
        level: "info",
        message: "Trusted Runtime is installed",
        detail: { version: installed.manifest.runtimeVersion },
        occurredAt: now,
      });
    }
    switch (connection.status) {
      case "unavailable": {
        const diagnostic = unavailableDiagnostic(
          connection.unavailableCode === undefined
            ? undefined
            : {
                code: connection.unavailableCode,
                reason: connection.unavailableReason ?? "",
                ...(connection.rejectionCode === undefined ? {} : { rejectionCode: connection.rejectionCode }),
              },
        );
        entries.push({
          entryId: this.#context.options.diagnostics.newEntryId(),
          scope: "host",
          level: "warning",
          message: diagnostic.message,
          ...(diagnostic.detail === undefined ? {} : { detail: diagnostic.detail }),
          occurredAt: now,
        });
        break;
      }
      case "connecting":
        entries.push({
          entryId: this.#context.options.diagnostics.newEntryId(),
          scope: "host",
          level: "info",
          message: "Runtime is connecting",
          occurredAt: now,
        });
        break;
      case "disconnected": {
        const diagnostic = disconnectDiagnostic(readDisconnect(this.#context.options.runtime));
        entries.push({
          entryId: this.#context.options.diagnostics.newEntryId(),
          scope: "host",
          level: "error",
          message: diagnostic.message,
          ...(diagnostic.detail === undefined ? {} : { detail: diagnostic.detail }),
          occurredAt: connection.disconnectedAt ?? now,
        });
        break;
      }
      case "connected":
        entries.push({
          entryId: this.#context.options.diagnostics.newEntryId(),
          scope: "runtime",
          level: "info",
          message: "Runtime is connected",
          detail: {
            runtimeEpoch: Number(connection.runtimeEpoch),
            ...(connection.runtimeVersion === undefined ? {} : { runtimeVersion: connection.runtimeVersion }),
            ...(connection.upstreamVersion === undefined ? {} : { upstreamVersion: connection.upstreamVersion }),
          },
          occurredAt: now,
        });
        break;
    }
    const currentCode = connection.disconnectCode ?? connection.unavailableCode;
    const currentAt = connection.disconnectedAt;
    for (const past of this.#runtimeLossDiagnostics) {
      const sameCurrentLoss =
        (connection.status === "disconnected" || connection.status === "unavailable") &&
        past.detail?.code === currentCode &&
        (currentAt === undefined || past.occurredAt === currentAt);
      if (sameCurrentLoss) continue;
      entries.push(past);
    }
    entries.push(...this.#conversationDiagnostics);
    return buildDiagnosticsReadModel(now, { ...this.#context.options.authority }, entries);
  }

  async #queryConversationOpen(
    input: ClientQueryRequest<"conversation.open">["input"],
  ): Promise<ConversationOpenResult> {
    const session = this.runtimeSession();
    if (session === undefined) {
      throw unavailableError("conversation.open requires a connected Runtime session");
    }
    try {
      return await session.openConversation(input);
    } catch (error) {
      throw toClientError(error);
    }
  }

  async #currentInstalledManifest(): Promise<{ readonly manifest: RuntimeInstallationManifest } | undefined> {
    try {
      return await this.#context.options.backend.installer.currentManifest();
    } catch {
      return undefined;
    }
  }

  async #installState(installed: { readonly manifest: RuntimeInstallationManifest } | undefined): Promise<RuntimeInstallState> {
    if (this.#installInFlight) {
      return { status: "installing", signature: "unknown" };
    }
    const probe = this.#context.options.installProbe;
    if (probe !== undefined) {
      return await probe();
    }
    if (installed !== undefined) {
      return { status: "installed", version: installed.manifest.runtimeVersion, signature: "verified" };
    }
    return { status: "not-installed", signature: "unknown" };
  }

  // ------------------------------------------------------------------
  // Commands
  // ------------------------------------------------------------------

  async #commandInstall(request: ClientCommandRequest<"runtime.install">): Promise<ClientCommandAccepted<"runtime.install">> {
    const channel = request.input.channel;
    if (channel !== undefined && channel !== "stable" && channel !== "canary") {
      throw clientError("INVALID_ARGUMENT", "runtime.install channel must be 'stable' or 'canary'");
    }
    const acceptedAt = this.#context.options.diagnostics.now();
    const replay = this.#context.registry.accept(request, acceptedAt);
    if (replay !== undefined) {
      this.#context.replayTerminal(replay, request.requestId);
      return { commandName: "runtime.install", requestId: request.requestId, status: "accepted", acceptedAt: replay.acceptedAt };
    }
    const accepted: ClientCommandAccepted<"runtime.install"> = {
      commandName: "runtime.install",
      requestId: request.requestId,
      status: "accepted",
      acceptedAt,
    };
    this.#installInFlight = true;
    this.#context.bus.emit({ kind: "command.accepted", accepted });
    void this.#runInstall(channel, request.requestId);
    return accepted;
  }

  async #commandEnsure(request: ClientCommandRequest<"runtime.ensure">): Promise<ClientCommandAccepted<"runtime.ensure">> {
    if (request.input === null || typeof request.input !== "object" || Array.isArray(request.input)) {
      throw clientError("INVALID_ARGUMENT", "runtime.ensure input must be an object");
    }
    const keys = Object.keys(request.input);
    if (keys.some((key) => key !== "force")) {
      throw clientError("INVALID_ARGUMENT", "runtime.ensure input only accepts force");
    }
    if (request.input.force !== undefined && typeof request.input.force !== "boolean") {
      throw clientError("INVALID_ARGUMENT", "runtime.ensure force must be boolean");
    }
    const ensure = this.#context.options.runtime?.ensure;
    if (ensure === undefined) {
      throw clientError("CAPABILITY_UNAVAILABLE", "runtime.ensure is not available: no Runtime session port is wired");
    }
    const acceptedAt = this.#context.options.diagnostics.now();
    const replay = this.#context.registry.accept(request, acceptedAt);
    if (replay !== undefined) {
      this.#context.replayTerminal(replay, request.requestId);
      return { commandName: "runtime.ensure", requestId: request.requestId, status: "accepted", acceptedAt: replay.acceptedAt };
    }
    const accepted: ClientCommandAccepted<"runtime.ensure"> = {
      commandName: "runtime.ensure",
      requestId: request.requestId,
      status: "accepted",
      acceptedAt,
    };
    this.#context.bus.emit({ kind: "command.accepted", accepted });
    const force = request.input.force === true;
    void this.#runEnsure(ensure, request.requestId, force);
    return accepted;
  }

  async #runEnsure(
    ensure: (input?: { readonly force?: boolean }) => Promise<void>,
    requestId: CommandRequestId,
    force: boolean,
  ): Promise<void> {
    try {
      await ensure(force ? { force: true } : {});
      this.syncRuntimeEvents();
      this.#context.emitTerminal(requestId, {
        requestId,
        commandName: "runtime.ensure",
        status: "completed",
        result: this.currentConnection(),
        observedAt: this.#context.options.diagnostics.now(),
      });
    } catch (error) {
      this.syncRuntimeEvents();
      this.#context.emitTerminal(requestId, {
        requestId,
        commandName: "runtime.ensure",
        status: "failed",
        error: toClientError(error),
        observedAt: this.#context.options.diagnostics.now(),
      });
    }
  }

  async #commandRespond(request: ClientCommandRequest<"interaction.respond">): Promise<ClientCommandAccepted<"interaction.respond">> {
    return this.commandSemantic(request, "interaction.respond");
  }

  /**
   * `permissions.mode.set`: session-exclusive approval mode sync (plan §5.4).
   * Requires a live Runtime snapshot and the injected semantic service.
   * A live turn records the mode immediately and writes it on the next user
   * turn. The receipt carries the sync statistics — never a fabricated
   * "complete".
   */
  async #commandSetApprovalMode(
    request: ClientCommandRequest<"permissions.mode.set">,
  ): Promise<ClientCommandAccepted<"permissions.mode.set">> {
    const service = this.#context.options.commands;
    if (service?.setApprovalMode === undefined) {
      throw clientError(
        "CAPABILITY_UNAVAILABLE",
        "permissions.mode.set is not available: no semantic command service is wired",
      );
    }
    if (!this.hasSnapshot()) {
      throw unavailableError("permissions.mode.set requires a Runtime snapshot");
    }
    const mode = request.input.mode;
    if (mode !== "always-ask" && mode !== "always-ask-cached" && mode !== "write" && mode !== "yolo") {
      throw clientError("INVALID_ARGUMENT", "permissions.mode.set mode must be always-ask, always-ask-cached, write or yolo");
    }
    return this.#context.commandLocalTask(request, () => service.setApprovalMode!({ mode }));
  }

  /**
   * Shared gate for the semantic session/interaction commands: an explicit injected
   * service is required before anything is accepted. `session.drop` and
   * `interaction.respond` also need a live Runtime snapshot.
   * `session.create` / `session.resume` must not: they start or rebind a
   * Runtime even when no snapshot exists yet.
   * Missing pieces fail closed with CAPABILITY_UNAVAILABLE / UNAVAILABLE
   * and no fake completion is ever published.
   */
  async commandSemantic<TName extends "session.create" | "session.resume" | "session.drop" | "interaction.respond">(
    request: ClientCommandRequest<TName>,
    commandName: TName,
  ): Promise<ClientCommandAccepted<TName>> {
    const service = this.#context.options.commands;
    if (service === undefined) {
      throw clientError("CAPABILITY_UNAVAILABLE", `${commandName} is not available: no semantic command service is wired`);
    }
    if (commandName === "session.create" && service.create === undefined) {
      throw clientError("CAPABILITY_UNAVAILABLE", "session.create is not available");
    }
    if (commandName !== "session.create" && commandName !== "session.resume" && !this.hasSnapshot()) {
      throw unavailableError(`${commandName} requires a Runtime snapshot`);
    }
    this.#validateSemanticInput(commandName, request.input);
    const acceptedAt = this.#context.options.diagnostics.now();
    const replay = this.#context.registry.accept(request, acceptedAt);
    if (replay !== undefined) {
      this.#context.replayTerminal(replay, request.requestId);
      return { commandName, requestId: request.requestId, status: "accepted", acceptedAt: replay.acceptedAt };
    }
    const accepted: ClientCommandAccepted<TName> = {
      commandName,
      requestId: request.requestId,
      status: "accepted",
      acceptedAt,
    };
    this.#context.bus.emit({ kind: "command.accepted", accepted });
    const input = request.input;
    switch (commandName) {
      case "session.create":
        void this.#runSemanticCommand(() => service.create!(input as CommandInput<"session.create">), request.requestId, commandName);
        break;
      case "session.resume":
      case "session.drop": {
        // Re-narrow with the same guard used for validation so the typed
        // fields become readable (TS cannot narrow CommandInput<TName>).
        if (!isThreadCommandInput(input)) {
          throw clientError("INVALID_ARGUMENT", `${commandName} threadId must not be empty`);
        }
        const threadId = input.threadId;
        if (commandName === "session.resume") {
          void this.#runSemanticCommand(() => service.resume({ threadId, ...(input.model === undefined ? {} : { model: input.model }) }), request.requestId, commandName);
        } else {
          void this.#runSemanticCommand(
            () => service.drop({ threadId, requestId: request.requestId }),
            request.requestId,
            commandName,
          );
        }
        break;
      }
      case "interaction.respond": {
        if (!isInteractionCommandInput(input)) {
          throw clientError("INVALID_ARGUMENT", "interaction.respond interactionId/decision are invalid");
        }
        const interactionId = input.interactionId;
        const leaseGeneration = input.leaseGeneration;
        const decision = input.decision;
        void this.#runSemanticCommand(
          () =>
            service.respond({
              interactionId,
              leaseGeneration,
              decision,
              ...(input.value === undefined ? {} : { value: input.value }),
            }),
          request.requestId,
          commandName,
        );
        break;
      }
    }
    return accepted;
  }

  #validateSemanticInput(
    commandName: "session.create" | "session.resume" | "session.drop" | "interaction.respond",
    input: unknown,
  ): void {
    if (commandName === "session.create") return;
    if (commandName === "session.resume" || commandName === "session.drop") {
      if (!isThreadCommandInput(input)) {
        throw clientError("INVALID_ARGUMENT", `${commandName} threadId must not be empty`);
      }
      if (commandName === "session.resume" && input.model !== undefined && (typeof input.model !== "string" || input.model.length > 512 || !/^[^\s\u0000-\u001f-][^\u0000-\u001f]*\/[^\u0000-\u001f]+$/u.test(input.model))) throw clientError("INVALID_ARGUMENT", "Recovery requires a provider/model selector");
      return;
    }
    if (!isInteractionCommandInput(input)) {
      throw clientError("INVALID_ARGUMENT", "interaction.respond interactionId/decision are invalid");
    }
    validateInteractionValue(input.value);
  }

  async #runInstall(channel: RuntimeChannel | undefined, requestId: CommandRequestId): Promise<void> {
    this.#installInFlight = true;
    try {
      const state = await this.#context.options.install(channel);
      const result = { ...state };
      this.#lastInstallResult = result;
      if (state.status === "failed") {
        this.#context.emitTerminal(requestId, {
          requestId,
          commandName: "runtime.install",
          status: "failed",
          error: clientError("INTERNAL_ERROR", state.message ?? "Runtime installation failed"),
          observedAt: this.#context.options.diagnostics.now(),
        });
        return;
      }
      this.#context.emitTerminal(requestId, {
        requestId,
        commandName: "runtime.install",
        status: "completed",
        result,
        observedAt: this.#context.options.diagnostics.now(),
      });
    } catch (error) {
      const err = toClientError(error);
      this.#lastInstallResult = { status: "failed", signature: "unknown", message: err.message };
      this.#context.emitTerminal(requestId, {
        requestId,
        commandName: "runtime.install",
        status: "failed",
        error: err,
        observedAt: this.#context.options.diagnostics.now(),
      });
    } finally {
      this.#installInFlight = false;
    }
  }

  async #runSemanticCommand(
    run: () => OperatorStateSnapshot | Promise<OperatorStateSnapshot>,
    requestId: CommandRequestId,
    commandName: "session.create" | "session.resume" | "session.drop" | "interaction.respond",
  ): Promise<void> {
    try {
      const result = await run();
      this.#context.emitTerminal(requestId, {
        requestId,
        commandName,
        status: "completed",
        result,
        observedAt: this.#context.options.diagnostics.now(),
      });
    } catch (error) {
      this.#context.emitTerminal(requestId, {
        requestId,
        commandName,
        status: "failed",
        error: toClientError(error),
        observedAt: this.#context.options.diagnostics.now(),
      });
    }
  }

  async #dispatchRuntimeCommand(request: ClientCommandRequest): Promise<ClientCommandAccepted> {
    rejectPrivateOperationFields(request.commandName, request.input);
    const service = this.#context.options.commands;
    if (service?.invoke === undefined) throw clientError("CAPABILITY_UNAVAILABLE", `${request.commandName} is not available on this Host`);
    if (!this.hasSnapshot()) throw unavailableError(`${request.commandName} requires a Runtime snapshot`);
    if (isComputerWorkspaceCommand(request.commandName)) await this.requireComputerCapability(request.commandName);
    const input = request.input as { text?: string; richText?: unknown };
    const snapshot = this.currentSnapshotRef();
    const hasRichAtoms = Array.isArray(input.richText) && input.richText.some(part => typeof part !== "string");
    const richMode = request.commandName === "core.prompt" ? "prompt" : request.commandName === "core.steer" ? "steer" : request.commandName === "core.followUp" ? "followUp" : undefined;
    let operation: StudioOperation;
    if (richMode && hasRichAtoms) {
      operation = { ...request.input, kind: "richText.submit", mode: richMode, sessionId: snapshot?.sessionId } as unknown as StudioOperation;
    } else if ((richMode || request.commandName === "agent.send") && !hasRichAtoms && input.richText !== undefined) {
      const { richText: _plainRich, ...rest } = request.input as Record<string, unknown>;
      operation = { ...rest, kind: request.commandName } as unknown as StudioOperation;
    } else {
      operation = { ...request.input, kind: request.commandName } as unknown as StudioOperation;
    }
    return this.#context.commandLocalTask(request, () => service.invoke!(operation, request.requestId));
  }
}
