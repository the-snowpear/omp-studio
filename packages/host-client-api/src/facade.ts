import type { SharedRuntimeReadCache } from "./shared-environment-reads.js";
import type { EvaluationCoordinator } from "@omp-studio/studio-host";
import type {
  ArchId,
  ClientBootstrap,
  ClientBootstrapBase,
  ClientCommandAccepted,
  ClientCommandRequest,
  ClientEvent,
  ClientQueryRequest,
  ClientQueryResponse,
  ClientSelection,
  ClientTransport,
  CommandName, ConversationSubmission, OutboxEntry, OutboxControl, QueryInput,
  CommandReceipt,
  CommandRequestId,
  CommandResult,
  HistoryCatalogChange,
  PlatformId,
  PublicAuthorityIdentity,
  QueryName,
  ResidentsReadModel,
  SessionId,
  StateVersion,
  SubscribeOptions,
  SubscriptionScope,
  SurfaceCapabilities,
  Unsubscribe,
  WorkspaceId,
} from "@omp-studio/client-contract";
import { CHAT_WORKSPACE_ID, CLIENT_CONTRACT_VERSION } from "@omp-studio/client-contract";
import type {
  CapabilityManifest,
  CommandLedgerEntry,
  OperatorCommandManifest,
  OperatorStateSnapshot,
  SessionTelemetryReadResult,
} from "@omp-studio/studio-protocol";
import type { CatalogChangeEvent, HostBackend } from "@omp-studio/studio-host";
import { HostEventBus, receiptFromLedgerEntry } from "./events.js";
import { environmentIdFor } from "./read-models.js";
import {
  toClientError,
  type HostDiagnosticsFactory,
  type HostExtensibilityService,
  type HostMcpService,
  type HostAgentDefinitionsService,
  type HostManifestProvider,
  type HostModelsService,
  type HostRuntimeAccess,
  type HostResidentsService,
  type HostRuntimeInstallProbe,
  type HostRuntimeInstallService,
  type HostSemanticCommandService,
  type HostSessionCatalogProvider,
  type HostSessionArchiveProvider,
  type HostSessionTelemetryProbePort,
  type HostSessionTelemetryStorePort,
  type HostTelemetryProbeWorkspacePort,
  type HostUsageService,
  type HostWorkspaceService,
  type HostWorkspaceFileService,
  type HostSystemFileService,
  type HostGitService,
  type HostGitHubService,
  type HostGitLabService,
} from "./services.js";
import type { SharedProjectReads, SharedArchiveTelemetry } from "./shared-reads.js";
import { HistoryFacade } from "./facade/history.js";
import { ModelsFacade } from "./facade/models.js";
import { WorkspaceFacade } from "./facade/workspace.js";
import { RuntimeFacade } from "./facade/runtime.js";
import { EvaluationsFacade } from "./facade/evaluations.js";
import {
  CommandRegistry,
  clientError,
  unavailableError,
  validateEnvelope,
  type RegistryEntry,
  type FacadeContext,
  type FacadeSubscriptions,
  type LocalTaskOptions,
} from "./facade/shared.js";

/** Facade constructor inputs; every seam is explicit and injectable. */
export interface StudioHostClientFacadeOptions {
  readonly authority: PublicAuthorityIdentity;
  readonly platform: PlatformId;
  readonly arch: ArchId;
  readonly backend: HostBackend;
  readonly capabilityManifest: HostManifestProvider<CapabilityManifest>;
  readonly commandManifest: HostManifestProvider<OperatorCommandManifest>;
  /** Optional ready Runtime session controller plus safe hello/snapshot access. */
  readonly runtime?: HostRuntimeAccess;
  /** Optional authority-level Runtime resident projection. */
  readonly residents?: HostResidentsService;
  readonly catalog: HostSessionCatalogProvider;
  /** Optional Runtime-independent persistent transcript reader. */
  readonly archive?: HostSessionArchiveProvider;
  readonly canvas?: import("./services.js").HostCanvasService;
  readonly timeTravel?: import("./services.js").HostTimeTravelService;
  /** Optional "last observed" telemetry persistence for archived sessions. */
  readonly telemetryStore?: HostSessionTelemetryStorePort;
  /** Optional one-shot OMP probe for archived-session telemetry. */
  readonly telemetryProbe?: HostSessionTelemetryProbePort;
  /** Optional scratch-directory factory for probe transcript copies. */
  readonly telemetryProbeWorkspace?: HostTelemetryProbeWorkspacePort;
  readonly projectReads?: SharedProjectReads;
  /** Authority-local verified Runtime read projections shared by draft facades. */
  readonly sharedRuntimeReads?: SharedRuntimeReadCache;
  readonly archiveTelemetry?: SharedArchiveTelemetry<SessionTelemetryReadResult | undefined>;
  /** Resolves the active workspace cwd used to scope probe requests. */
  readonly workspaceCwd?: () => string | undefined;
  readonly diagnostics: HostDiagnosticsFactory;
  readonly install: HostRuntimeInstallService;
  /**
   * Optional local-artifact version probe. When set, `environment.get`
   * uses it instead of the last `runtime.install` receipt so a later
   * newer artifact can surface as `update-available`.
   */
  readonly installProbe?: HostRuntimeInstallProbe;
  /** Optional semantic service for session.resume/drop and interaction.respond. */
  readonly commands?: HostSemanticCommandService;
  /** Optional OMP models.yml / config / login adapter. */
  readonly models?: HostModelsService;
  readonly conversations?: {
    readonly supportsCancel?: true;
    readonly supportsReconcile?: true;
    list(): readonly OutboxEntry[];
    admit(owner: object, input: ConversationSubmission): Promise<OutboxEntry>;
    stage(owner: object, input: QueryInput<"conversation.image.stage">): { staged: boolean };
    decide(owner: object, input: OutboxControl): Promise<OutboxEntry>;
    releaseUploads(owner: object): void;
    subscribe(listener: (entry: OutboxEntry) => void): Unsubscribe;
    disconnect(owner: object): void;
  };
  readonly evaluations?: EvaluationCoordinator;
  readonly artifacts?: import("./services.js").HostArtifactService;
  /** Optional configured skills/plugins inventory adapter. */
  readonly extensibility?: HostExtensibilityService;
  /** Optional configured MCP server inventory adapter. */
  readonly mcp?: HostMcpService;
  /** Optional configured task-agent definition adapter. */
  readonly agentDefinitions?: HostAgentDefinitionsService;
  /** Optional Host workspace registry adapter (paths never leave it). */
  readonly workspaces?: HostWorkspaceService;
  /** Optional Host-owned workspace-relative file tree adapter. */
  readonly workspaceFiles?: HostWorkspaceFileService;
  readonly systemFiles?: HostSystemFileService;
  /** Optional Host-owned system Git adapter. Independent of Runtime availability. */
  readonly git?: HostGitService;
  /** Optional Host-owned GitHub CLI adapter. Independent of Runtime availability. */
  readonly github?: HostGitHubService;
  readonly gitlab?: HostGitLabService;
  readonly onForgeChanged?: (listener: (workspaceId: import("@omp-studio/client-contract").WorkspaceId) => void) => () => void;
  readonly usage?: HostUsageService;
  /** Bounded idempotency registry capacity (default 512). */
  readonly registryCapacity?: number;
}

/** Conservative surface grants: every optional surface is off by default. */
const DEFAULT_SURFACE: SurfaceCapabilities = Object.freeze({
  terminalAttach: false,
  fileReveal: false,
  previewInput: false,
  openExternal: false,
});

const DEFAULT_REGISTRY_CAPACITY = 512;

/**
 * Retained "already emitted" fingerprints per facade. Two entries per command
 * (`#terminalEmitted` + `#ledgerReceiptKeys`) would otherwise grow for the
 * whole process lifetime. Sized well above the Renderer's
 * `COMMAND_STATE_TERMINAL_CAP` (100) and equal to `DEFAULT_REGISTRY_CAPACITY`,
 * so a receipt can never be de-duplicated away while a client still shows —
 * or could still replay — the command it belongs to.
 */
const DEDUPE_KEY_CAPACITY = 512;

const SUBSCRIPTION_CLOSE_ORDER = [
  "connection", "publication", "conversation", "conversationResync", "telemetry",
  "btw", "computer", "residents", "residentTerminalOutcomes", "interaction",
  "gitProgress", "outbox", "evaluations", "gitExternal", "githubProgress", "history",
] as const;

/** FIFO trim for insertion-ordered dedupe sets; mirrors `CommandRegistry#evictOldest`. */
function evictOldestKeys<T>(keys: Set<T>, capacity: number): void {
  while (keys.size > capacity) {
    const oldest = keys.keys().next().value as T | undefined;
    if (oldest === undefined) break;
    keys.delete(oldest);
  }
}

function residentsEqual(left: ResidentsReadModel | undefined, right: ResidentsReadModel): boolean {
  if (left === undefined || left.activeSessionId !== right.activeSessionId || left.residents.length !== right.residents.length) {
    return false;
  }
  return left.residents.every((previous, index) => {
    const next = right.residents[index];
    return next !== undefined &&
      previous.sessionId === next.sessionId &&
      previous.workspaceId === next.workspaceId &&
      previous.sessionKind === next.sessionKind &&
      previous.phase === next.phase &&
      previous.pendingMessages === next.pendingMessages &&
      previous.waitKind === next.waitKind &&
      previous.lastTurnError === next.lastTurnError &&
      previous.lastTurnOutcome === next.lastTurnOutcome &&
      previous.title === next.title &&
      previous.titleSource === next.titleSource;
  });
}

/** Presentation-neutral client transport; domain handlers share only typed Host seams. */
export class StudioHostClientFacade implements ClientTransport {

  readonly #options: StudioHostClientFacadeOptions;

  readonly #registry: CommandRegistry;
  readonly #outboxOwner = {};
  readonly #admissions = new Map<CommandRequestId, Promise<unknown>>();

  readonly #bus: HostEventBus;

  /** Bounded (`DEDUPE_KEY_CAPACITY`) FIFO of requestIds whose terminal receipt was already published. */
  readonly #terminalEmitted = new Set<CommandRequestId>();

  #closed = false;

  readonly #readLifetime = new AbortController();

  #dispatchesInFlight = 0;

  #lastResidents: ResidentsReadModel | undefined;

  /** Ledger entries repeat on every resident publication until its commit is
   * replaced; keep a request/status fingerprint so background receipts emit
   * once even after the active Worker changes. Bounded FIFO
   * (`DEDUPE_KEY_CAPACITY`). */
  readonly #ledgerReceiptKeys = new Set<string>();
  readonly #subscriptions: FacadeSubscriptions = {};
  readonly #runtime: RuntimeFacade;
  readonly #history: HistoryFacade;
  readonly #models: ModelsFacade;
  readonly #workspace: WorkspaceFacade;
  readonly #evaluations: EvaluationsFacade;

  get runtimeInstallInProgress(): boolean {
    return this.#runtime.installInProgress;
  }

  /** Commands and Runtime installs must finish before replacing the Host or closing for an update. */
  get hasPendingCommands(): boolean {
    return this.#runtime.installInProgress || this.#dispatchesInFlight > 0 || this.#registry.hasPending();
  }

  constructor(options: StudioHostClientFacadeOptions) {
    this.#options = options;
    this.#registry = new CommandRegistry(options.registryCapacity ?? DEFAULT_REGISTRY_CAPACITY);
    this.#bus = new HostEventBus(options.authority.authorityEpoch, () => options.diagnostics.now(), () => this.#runtime.eventContext());
    const facade = this;
    const context: FacadeContext = {
      options,
      invalidateModelReads: () => this.#models.invalidateReads(),
      bus: this.#bus,
      readLifetime: this.#readLifetime,
      subscriptions: this.#subscriptions,
      setLastResidents: residents => { this.#lastResidents = residents; },
      get closed() { return facade.#closed; },
      get runtime() { return facade.#runtime; },
      commandLocalTask: (request, execute, taskOptions) => this.#commandLocalTask(request, execute, taskOptions),
      emitLedgerReceipt: entry => this.#emitLedgerReceipt(entry),
    };
    this.#runtime = new RuntimeFacade(context);
    this.#history = new HistoryFacade(context);
    this.#models = new ModelsFacade(context);
    this.#workspace = new WorkspaceFacade(context);
    this.#evaluations = new EvaluationsFacade(context);
    this.#runtime.start();
    const onResidentsChanged = options.residents?.onChanged;
    if (onResidentsChanged !== undefined) {
      this.#subscriptions.residents = onResidentsChanged((residents) => this.#onResidentsChanged(residents));
    }
    const onResidentTerminalOutcomes = options.residents?.onTerminalOutcomes;
    if (onResidentTerminalOutcomes !== undefined) {
      this.#subscriptions.residentTerminalOutcomes = onResidentTerminalOutcomes((outcomes) => {
        for (const entry of outcomes) this.#emitLedgerReceipt(entry);
      });
    }
    this.#subscriptions.outbox = this.#options.conversations?.subscribe(entry => {
      this.#bus.emit({ kind: "conversation.outbox.changed", runtimeEpoch: null, stateVersion: null, entry });
    });
    const onCatalogChanged = options.catalog.onChanged;
    if (onCatalogChanged !== undefined) {
      this.#subscriptions.history = onCatalogChanged((change) => this.#onCatalogChanged(change));
    }
    this.#evaluations.bindEvents();
    this.#runtime.bindStreams();
    this.#workspace.bindEvents();
  }

  async bootstrap(): Promise<ClientBootstrap> {
    this.#assertOpen();
    // Capture the resume cursor before reading the snapshot. Events emitted
    // after this point remain strictly newer than the baseline and can be
    // replayed from StudioClient's bootstrap buffer instead of being
    // mistaken for duplicates of the snapshot.
    const bootstrapCursor = this.#bus.currentCursor();
    const [capabilityManifest, commandManifest, residents] = await Promise.all([
      this.#runtime.queryCapabilities(),
      this.#runtime.queryCommandManifest(),
      this.#readResidentsForBootstrap(),
    ]);
    // Read-only view: `selection` and the pending interaction are derived
    // fields; only the `snapshot` handed to the Client is copied below.
    const snapshot = this.#runtime.currentSnapshotRef();
    const connection = this.#runtime.connectionForBootstrap();
    const base: ClientBootstrapBase = {
      ...(this.#options.catalog.directoryIndex !== undefined && { historyDirectory: true as const }),
      ...(this.#options.conversations && { conversationSubmit: true as const, worktreeLaunch: true as const, literalPrompt: true as const }),
      ...(this.#options.conversations?.supportsCancel && { conversationCancel: true as const }),
      ...(this.#options.conversations?.supportsReconcile && { conversationReconcile: true as const }),
      contractVersion: CLIENT_CONTRACT_VERSION,
      authority: { ...this.#options.authority },
      runtime: connection,
      surface: DEFAULT_SURFACE,
      capabilityManifest,
      commandManifestHash: commandManifest.hash,
      selected: this.#selection(snapshot),
      ...(residents === undefined ? {} : { residents }),
    };
    if (snapshot === undefined) {
      // Without-snapshot variant: the three snapshot keys stay structurally
      // absent (exactOptionalPropertyTypes) until a Runtime snapshot exists.
      return base;
    }
    const messagesCursor = this.#options.runtime?.messagesCursor?.();
    const pendingInteraction = this.#runtime.bootstrapPendingInteraction(snapshot);
    return {
      ...base,
      // The one copy on this path: bootstrap is an external boundary.
      snapshot: structuredClone(snapshot),
      stateVersion: snapshot.stateVersion,
      cursor: bootstrapCursor,
      ...(messagesCursor === undefined ? {} : { messagesCursor }),
      ...(pendingInteraction === undefined ? {} : { pendingInteraction }),
    };
  }

  async query<TName extends QueryName>(request: ClientQueryRequest<TName>, signal?: AbortSignal): Promise<ClientQueryResponse<TName>> {
    this.#assertOpen();
    try {
      const response = await this.#dispatchQuery(request, signal);
      // The dispatch switch verified the queryName discriminant; TS cannot
      // narrow the generic type parameter itself, so the response is cast.
      return response as ClientQueryResponse<TName>;
    } catch (error) {
      return { ok: false, queryName: request.queryName, error: toClientError(error) };
    }
  }

  async #dispatchQuery(request: ClientQueryRequest, signal?: AbortSignal): Promise<ClientQueryResponse> {
    const conversations = this.#options.conversations;
    if (conversations && request.queryName === "conversation.outbox.get")
      return { ok: true, queryName: request.queryName, result: conversations.list() };
    if (conversations && request.queryName === "conversation.image.stage")
      return { ok: true, queryName: request.queryName, result: conversations.stage(this.#outboxOwner, request.input as QueryInput<"conversation.image.stage">) };
    const domain = [this.#history, this.#models, this.#workspace, this.#evaluations].find(handler => handler.handlesQuery(request.queryName));
    return (domain ?? this.#runtime).query(request, signal) as Promise<ClientQueryResponse>;
  }

  async command<TName extends CommandName>(request: ClientCommandRequest<TName>): Promise<ClientCommandAccepted<TName>> {
    this.#assertOpen();
    if (request.commandName.startsWith("secrets.")) throw clientError("INVALID_ARGUMENT", "Use the private secrets query channel");
    validateEnvelope(request);
    const replay = this.#registry.getByRequestId(request.requestId);
    if (this.#runtime.installInProgress && !(request.commandName === "runtime.install" && replay !== undefined)) {
      throw unavailableError("Runtime update is in progress; retry after it completes");
    }
    if (request.commandName === "runtime.install" && replay === undefined &&
        (this.#dispatchesInFlight > 0 || this.#registry.hasPending())) {
      throw unavailableError("Finish pending commands before updating Runtime");
    }
    this.#dispatchesInFlight += 1;
    let accepted: ClientCommandAccepted;
    try {
      accepted = await this.#dispatchCommand(request);
    } finally {
      this.#dispatchesInFlight -= 1;
    }
    // The dispatch switch verified the commandName discriminant; TS cannot
    // narrow the generic type parameter itself, so the ack is cast.
    return accepted as ClientCommandAccepted<TName>;
  }

  async #dispatchCommand(request: ClientCommandRequest): Promise<ClientCommandAccepted> {
    if (this.#options.timeTravel?.isRestoring() && request.commandName !== "timeTravel.settings.set" && request.commandName !== "timeTravel.cleanup" && request.commandName !== "core.abort") {
      throw unavailableError("Time Travel restore is in progress; wait for it to finish");
    }
    const conversations = this.#options.conversations;
    if (conversations && request.commandName === "conversation.submit")
      return this.#commandLocalTask(request, () => conversations.admit(this.#outboxOwner, request.input as ConversationSubmission));
    if (conversations && request.commandName === "conversation.outbox.control")
      return this.#commandLocalTask(request, () => conversations.decide(this.#outboxOwner, request.input as OutboxControl));
    const domain = [this.#history, this.#models, this.#workspace, this.#evaluations].find(handler => handler.handlesCommand(request.commandName));
    return (domain ?? this.#runtime).command(request) as Promise<ClientCommandAccepted>;
  }

  /** Host-owned tasks share the normal idempotency registry and terminal receipts. */
  async #commandLocalTask<TName extends CommandName>(
    request: ClientCommandRequest<TName>,
    execute: () => CommandResult<TName> | Promise<CommandResult<TName>>,
    options: LocalTaskOptions<TName> = {},
  ): Promise<ClientCommandAccepted<TName>> {
    const acceptedAt = this.#options.diagnostics.now();
    const replay = this.#registry.accept(request, acceptedAt);
    if (replay !== undefined) {
      await this.#admissions.get(replay.requestId);
      this.#replayTerminal(replay, request.requestId);
      return { commandName: request.commandName, requestId: request.requestId, status: "accepted", acceptedAt: replay.acceptedAt };
    }
    const accepted = { commandName: request.commandName, requestId: request.requestId, status: "accepted" as const, acceptedAt };
    // Accepting a submission promises a recoverable Host decision. Complete
    // this one durable mutation before either acknowledgement leaves the Host.
    if (request.commandName === "conversation.submit" || request.commandName === "conversation.outbox.control") {
      const admission = Promise.resolve(execute());
      this.#admissions.set(request.requestId, admission);
      try {
        const result = await admission;
        execute = () => result;
      } catch (error) {
        this.#emitTerminal(request.requestId, { requestId: request.requestId, commandName: request.commandName,
          status: "failed", error: toClientError(error), observedAt: this.#options.diagnostics.now() } as CommandReceipt);
        throw error;
      } finally { this.#admissions.delete(request.requestId); }
    }
    options.onAccepted?.();
    this.#bus.emit({ kind: "command.accepted", accepted });
    void (async () => {
      try {
        let result: CommandResult<TName>;
        try {
          result = await execute();
        } finally {
          // Receipt listeners may immediately submit another command.
          options.onSettled?.();
        }
        this.#emitTerminal(request.requestId, { requestId: request.requestId, commandName: request.commandName, status: "completed", result, observedAt: this.#options.diagnostics.now() } as CommandReceipt);
        options.onCompleted?.(result);
      } catch (error) {
        this.#emitTerminal(request.requestId, { requestId: request.requestId, commandName: request.commandName, status: "failed", error: toClientError(error), observedAt: this.#options.diagnostics.now() } as CommandReceipt);
      }
    })();
    return accepted;
  }

  subscribe(scope: SubscriptionScope, listener: (event: ClientEvent) => void, options?: SubscribeOptions): Unsubscribe {
    if (this.#closed) {
      return () => {};
    }
    return this.#bus.subscribe(scope, listener, options);
  }

  pauseOutbox(): void { this.#options.conversations?.disconnect(this.#outboxOwner); }

  /** Close the client session only: subscriptions are dropped, Host/Runtime keep running. */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#options.conversations?.releaseUploads(this.#outboxOwner);
    this.#readLifetime.abort();
    for (const name of SUBSCRIPTION_CLOSE_ORDER) {
      this.#subscriptions[name]?.call(this);
      this.#subscriptions[name] = undefined;
    }
    this.#bus.close();
    this.#terminalEmitted.clear();
    this.#ledgerReceiptKeys.clear();
    const store = this.#options.telemetryStore;
    if (store !== undefined) void store.flush().catch(() => {});
  }

  #assertOpen(): void {
    if (this.#closed) {
      throw clientError("TRANSPORT_ERROR", "host client facade is closed");
    }
  }

  #selection(snapshot: OperatorStateSnapshot | undefined): ClientSelection {
    const environmentId = environmentIdFor(this.#options.authority.authorityId);
    const activeWorkspaceId = snapshot?.sessionKind === "chat" ? CHAT_WORKSPACE_ID : this.#workspace.lastWorkspaceModel?.activeWorkspaceId;
    return {
      environmentId,
      ...(snapshot === undefined ? {} : { sessionId: snapshot.sessionId }),
      ...(activeWorkspaceId === undefined ? {} : { workspaceId: activeWorkspaceId }),
    };
  }

  async #readResidentsForBootstrap(): Promise<ResidentsReadModel | undefined> {
    const service = this.#options.residents;
    if (service === undefined) return undefined;
    try {
      const residents = await service.list();
      this.#lastResidents = residents;
      return residents;
    } catch {
      // Bootstrap remains useful when a broker read races shutdown; the
      // explicit residents.list query still fails closed through its service.
      return undefined;
    }
  }

  #onCatalogChanged(change: CatalogChangeEvent): void {
    if (this.#closed || this.#bus.historySubscriberCount === 0) return;
    const mapped: HistoryCatalogChange = {
      globalRevision: change.globalRevision,
      ...(change.workspaceId === undefined ? {} : { workspaceId: change.workspaceId as WorkspaceId }),
      ...(change.workspaceRevision === undefined ? {} : { workspaceRevision: change.workspaceRevision }),
      ...(change.detailsRevision === undefined ? {} : { detailsRevision: change.detailsRevision }),
      ...(change.sessionIds === undefined ? {} : { sessionIds: change.sessionIds as readonly SessionId[] }),
      reason: change.reason,
    };
    this.#bus.emit({
      kind: "history.changed",
      change: mapped,
      runtimeEpoch: null,
      stateVersion: null,
    });
  }

  #onResidentsChanged(residents: ResidentsReadModel): void {
    // Broker lifecycle changes are also the reliable wake-up when the active
    // Worker disappears before it can publish a final snapshot (for example,
    // lease loss followed by a failed relaunch). Publish runtime.changed first
    // so Clients fence the stale snapshot before rendering resident summaries.
    this.#runtime.syncRuntimeEvents();
    if (residentsEqual(this.#lastResidents, residents)) return;
    this.#lastResidents = residents;
    // Resident summaries are authority/broker facts, not a projection of the
    // currently selected Worker. Do not inherit the active Runtime epoch or
    // state version onto this event.
    this.#bus.emit({
      kind: "residents.changed",
      residents,
      runtimeEpoch: null,
      stateVersion: 0 as StateVersion,
    });
  }

  /**
   * Mirror Host ledger terminal outcomes (runtime loss, runtime-driven
   * failures) as client receipts for commands this facade issued. Only
   * statuses that need no result payload are mapped; `completed` results
   * arrive through the facade-driven command path.
   */
  #emitLedgerReceipt(entry: CommandLedgerEntry): void {
    const requestId = entry.requestId as CommandRequestId;
    const ledgerKey = `${entry.requestId}:${entry.commandId}:${entry.status}:${entry.terminalAt ?? ""}`;
    if (this.#ledgerReceiptKeys.has(ledgerKey)) {
      return;
    }
    if (this.#terminalEmitted.has(requestId)) {
      return;
    }
    const registration = this.#registry.getByRequestId(requestId);
    if (registration === undefined) {
      return;
    }
    const receipt = receiptFromLedgerEntry(entry, registration.commandName, this.#options.diagnostics.now());
    if (receipt === undefined) {
      return;
    }
    this.#ledgerReceiptKeys.add(ledgerKey);
    evictOldestKeys(this.#ledgerReceiptKeys, DEDUPE_KEY_CAPACITY);
    this.#terminalEmitted.add(requestId);
    evictOldestKeys(this.#terminalEmitted, DEDUPE_KEY_CAPACITY);
    this.#registry.recordTerminal(requestId, receipt);
    this.#bus.emit({ kind: "command.receipt", receipt, runtimeEpoch: entry.runtimeEpoch });
  }

  /** Publish a terminal receipt exactly once per requestId. */
  #emitTerminal(requestId: CommandRequestId, receipt: CommandReceipt): void {
    if (this.#terminalEmitted.has(requestId)) {
      return;
    }
    if (receipt.status === "completed" && /^(models\.|config\.)/.test(receipt.commandName)) this.#models.invalidateReads();
    if (receipt.status === "completed" && /^(models\.|skills\.|plugins\.|runtime\.install|config\.)/.test(receipt.commandName) &&
        receipt.commandName !== "skills.managed.list" && receipt.commandName !== "skills.managed.provenance") {
      const name = receipt.commandName;
      if (name.startsWith("skills.") || name.startsWith("plugins.")) {
        this.#options.projectReads?.invalidate("skills", "agents.definitions", "mcp");
      } else {
        this.#options.projectReads?.invalidate();
      }
      this.#options.archiveTelemetry?.invalidate();
    }
    this.#terminalEmitted.add(requestId);
    evictOldestKeys(this.#terminalEmitted, DEDUPE_KEY_CAPACITY);
    this.#registry.recordTerminal(requestId, receipt);
    this.#bus.emit({ kind: "command.receipt", receipt });
  }

  /** Replay a stored terminal receipt under the caller's new correlation id. */
  #replayTerminal(entry: RegistryEntry, requestId: CommandRequestId): void {
    const terminal = entry.terminal;
    if (terminal === undefined) {
      return;
    }
    const receipt: CommandReceipt = { ...terminal, requestId };
    this.#bus.emit({ kind: "command.receipt", receipt });
  }
}
