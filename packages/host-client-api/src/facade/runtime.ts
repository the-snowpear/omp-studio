import { isHostLocaleZh } from "../locale.js";
import { readInputPreferences } from "../input-preferences.js";
import type { RuntimeReadScope } from "../shared-environment-reads.js";
import { MODEL_SERVICES_COMMAND_KINDS } from "@omp-studio/studio-protocol";
import { randomUUID } from "node:crypto";
import { isSensitiveOperationKind, isWorkbenchQueryKind } from "@omp-studio/studio-protocol";
import type { RuntimeViewOperation, WorkbenchOperation, StudioRequest } from "@omp-studio/studio-protocol";
import { isComputerWorkspaceCommand, type ComputerWorkspaceQuery, type ContextViewOperation } from "@omp-studio/studio-protocol";
import { isWorkbenchViewKind, WORKBENCH_VIEW_KINDS, type WorkbenchView, isWorkbenchOperationKind } from "@omp-studio/studio-protocol";
import type {
  ClientCommandAccepted,
  ClientCommandRequest,
  ClientInteraction,
  ClientQueryRequest,
  ClientQueryResponse,
  CommandName,
  CommandInput,
  DiagnosticEntry,
  DiagnosticReadModel,
  EnvironmentReadModel,
  InteractionId,
  QueryName,
  RuntimeConnection,
  RuntimeEpoch,
  RuntimeId,
  RuntimeInstallState,
  SessionId,
} from "@omp-studio/client-contract";
import type {
  CapabilityManifest,
  ConversationOpenResult,
  OperatorCommandManifest,
  OperatorStateSnapshot,
  RuntimeInstallationManifest,
  SessionBranchGraph,
  SessionRewindTargetOptions,
} from "@omp-studio/studio-protocol";
import type { StudioOperation } from "@omp-studio/studio-protocol";
import { StudioHostError } from "@omp-studio/studio-host";
import type { HostEventContext } from "../events.js";
import { buildDiagnosticsReadModel, neutralCapabilityManifest, neutralCommandManifest } from "../read-models.js";
import { mapRemoteInteractionToClient } from "../interaction-map.js";
import { hostText } from "../locale.js";
import {
  isClientError,
  toClientError,
  type HostManifestProvider,
  type HostRuntimeHelloView,
} from "../services.js";
import { clientError, unavailableError, isThreadCommandInput, type FacadeContext } from "./shared.js";
import { disconnectDiagnostic, readDisconnect, readUnavailable, unavailableDiagnostic } from "./runtime-diagnostics.js";
import { RuntimeEvents } from "./runtime-events.js";

const OPTIONAL_OPERATION_CAPABILITIES: Readonly<Partial<Record<QueryName | CommandName, string>>> = {
  "extensions.layers.get": "extensions.layers.get",
  "extensions.layers.set": "extensions.layers.set",
  "session.move": "session.move",
  "worktrees.session.create.status": "worktrees.session.create.status",
  "worktrees.session.create.cancel": "worktrees.session.create.cancel",
  "session.execute": "session.execute",
  "secrets.session.list": "secrets.session.list",
  "secrets.session.remove": "secrets.session.remove",
  "session.handoff.local.prepare": "session.handoff.local",
  "session.handoff.local.commit": "session.handoff.local",
  "loop.draftHold": "loop.draftHold",
  "tan.list": "tan.live",
  "tan.get": "tan.live",
  "tan.followUp": "tan.live",
  "tan.abort": "tan.live",
  "session.tree.graph": "session.tree.graph",
  "session.tree.compare": "session.tree.graph",
  "diagnostics.request.read": "diagnostics.request.read",
  "diagnostics.request.abortAndRetry": "diagnostics.request.read",
  "diagnostics.perf.read": "diagnostics.perf.read",
  "diagnostics.perf.export": "diagnostics.perf.read",
};

const REWIND_OPTIONS = ["granularity", "blockIndex", "toolCallId", "stopInFlight", "summarizeBranch", "summaryInstructions", "reopenAsk"] as const satisfies readonly (keyof SessionRewindTargetOptions)[];

function optionalCapabilityFor(name: QueryName | CommandName, input: object): string | undefined {
  if (name === "worktrees.session.create" && ("base" in input || "operationId" in input)) {
    return "worktrees.session.create.status";
  }
  if ((name === "session.rewind.preview" || name === "session.rewind.execute") && REWIND_OPTIONS.some(key => key in input)) {
    return "session.rewind.fineGrained";
  }
  if (name.startsWith("session.import.") && (("source" in input && input.source === "agy") || "scope" in input ||
      "targetWorkspaceId" in input || "targetCwd" in input || "triggerTurn" in input)) {
    return "session.import.agy";
  }
  return OPTIONAL_OPERATION_CAPABILITIES[name];
}

const RUNTIME_VIEW_QUERIES: ReadonlySet<QueryName> = new Set([
  ...WORKBENCH_VIEW_KINDS,
  "tan.list", "tan.get", "loop.draftHold", "session.tree.graph", "session.tree.compare", "diagnostics.request.read",
  "composer.mentions.read", "composer.attachment.import", "composer.image.stage",
  "archive.search", "archive.transcript.read", "archive.calls.list",
  "archive.messages.grep", "archive.stats.read", "history.prompts.list",
  "history.prompts.read", "session.lease.read", "session.cache.get", "session.rewind.preview",
  "models.available.read", "models.available.release", "models.antigravity.readiness",
  "models.systemTemplates.list", "models.systemTemplates.inspect", "models.systemTemplates.file.read",
  "models.auth.providers.read", "models.auth.deviceCode.read", "commit.draft.prepare", "commit.draft.read",
  "commit.draft.preview", "commit.draft.release", "agent.spawn.options.read",
  "agent.messages.list", "agent.peers.list", "extensions.links.list",
  "browser.relayHost.status", "runtime.close.confirm", "interaction.form.read",
  "browser.webmcp.list", "shell.view.read", "shell.view.release",
  "live.webrtc.connect", "live.webrtc.status", "live.webrtc.mute",
  "live.webrtc.release",
]);

type SemanticCommandName = "session.create" | "session.resume" | "session.drop" | "interaction.respond";

/**
 * Runtime validates operation shapes; the Host only keeps fields that the
 * desktop seam injects (staged transfers, resolved paths) out of client hands.
 */
function rejectPrivateOperationFields(commandName: CommandName, input: unknown): void {
  if (input === null || typeof input !== "object") return;
  if ((commandName === "session.fork" && "studioTargetCwd" in input) ||
      (isWorkbenchOperationKind(commandName) && ("inputTransfers" in input || "targetCwd" in input || "kind" in input ||
        (commandName === "worktrees.session.resume.prepare" && "executionCwd" in input)))) {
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

/** Runtime queries and commands share the authenticated connection and snapshot fence. */
export class RuntimeFacade {

  #lastHello: HostRuntimeHelloView | undefined;

  #installInFlight = false;

  readonly #events: RuntimeEvents;

  readonly #context: FacadeContext;

  constructor(context: FacadeContext) {
    this.#context = context;
    this.#events = new RuntimeEvents(context);
  }

  async query(request: ClientQueryRequest): Promise<ClientQueryResponse> {
    if (request.queryName === "composer.preferences.get") {
      const preferences = await readInputPreferences(this.#context.options.workspaceCwd?.());
      const settings = this.currentSnapshotRef()?.runtimeSettings;
      for (const key of Object.keys(preferences) as (keyof typeof preferences)[]) {
        if (settings?.[key] !== undefined) Object.assign(preferences, { [key]: settings[key] });
      }
      return { ok: true, queryName: request.queryName, result: preferences };
    }
    if (request.queryName === "loop.draftHold") {
      if (await this.hasRuntimeCapability("loop.draftHold")) return this.#readRuntimeView(request);
      return { ok: true, queryName: request.queryName, result: { holding: false } };
    }
    const optionalCapability = optionalCapabilityFor(request.queryName, request.input);
    if (optionalCapability) await this.requireRuntimeCapability(optionalCapability);
    if (RUNTIME_VIEW_QUERIES.has(request.queryName)) return this.#readRuntimeView(request);
    const sensitive = isSensitiveOperationKind(request.queryName);
    if (sensitive || isWorkbenchQueryKind(request.queryName)) {
      const session = this.runtimeSession();
      const snapshot = this.currentSnapshotRef();
      if (!session || !snapshot) {
        throw unavailableError(sensitive ? hostText("秘密保护需要连接 Runtime", "Secret protection requires a connected Runtime") :
          hostText("此操作需要连接 Runtime", "This operation requires a connected Runtime"));
      }
      const unavailable = () => unavailableError(sensitive ? hostText("秘密操作不可用", "Secret operation unavailable") :
        hostText("Runtime 操作不可用", "Runtime operation unavailable"));
      // A query response is private to its caller: no command registry, event bus,
      // diagnostics payload, or broadcast snapshot ever owns this input.
      try {
        const receipt = await session.invoke({
          type: "studio.request",
          requestId: randomUUID(),
          runtimeEpoch: snapshot.runtimeEpoch,
          operation: { ...request.input, kind: request.queryName } as WorkbenchOperation,
        } as StudioRequest);
        if (receipt.status !== "completed") {
          if (receipt.error && receipt.error.code !== "INTERNAL_ERROR") {
            throw new StudioHostError(receipt.error.code, receipt.error.message);
          }
          throw unavailable();
        }
        return { ok: true, queryName: request.queryName, result: receipt.result } as ClientQueryResponse;
      } catch (error) {
        if (isClientError(error) || (error instanceof StudioHostError && error.code !== "INTERNAL_ERROR")) {
          throw toClientError(error);
        }
        throw unavailable();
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
        await this.requireRuntimeCapability(request.queryName);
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
        const result = await this.queryCommandManifest();
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "diagnostics.get": {
        const result = await this.#queryDiagnostics();
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "conversation.open": {
        const openRequest = request as ClientQueryRequest<"conversation.open">;
        const result = await this.#queryConversationOpen(openRequest.input);
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      default:
        throw clientError("COMMAND_UNKNOWN", hostText(`未知查询：${request.queryName}`, `Unknown query: ${request.queryName}`));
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
      case "session.create":
      case "session.resume":
      case "session.drop":
      case "interaction.respond":
        return this.#commandSemantic(request as ClientCommandRequest<SemanticCommandName>);
      case "permissions.mode.set": {
        const modeRequest = request as ClientCommandRequest<"permissions.mode.set">;
        return this.#commandSetApprovalMode(modeRequest);
      }
      default:
        return this.#dispatchRuntimeCommand(request);
    }
  }

  get installInProgress(): boolean {
    return this.#installInFlight;
  }

  connectionForBootstrap(): RuntimeConnection {
    return this.#events.connectionForBootstrap();
  }

  start(): void {
    this.#events.start();
  }

  bindStreams(): void {
    this.#events.bindStreams();
  }

  async #readRuntimeView(request: ClientQueryRequest): Promise<ClientQueryResponse> {
    const session = this.runtimeSession();
    if (!session) throw unavailableError("Runtime view requires a connected Runtime");
    let operation: RuntimeViewOperation;
    if (isWorkbenchViewKind(request.queryName)) {
      const read = { ...request.input, kind: request.queryName } as WorkbenchView;
      // Keep the envelope bound to the caller's session. The dispatcher rejects stale reads normally.
      const sessionId = ("sessionId" in read ? read.sessionId : undefined) ?? this.currentSnapshotRef()?.sessionId;
      if (!sessionId) throw unavailableError("Runtime view requires a connected session");
      operation = { kind: "runtime.views.workbenchRead", sessionId, read };
    } else {
      operation = { ...request.input, kind: request.queryName } as RuntimeViewOperation;
    }
    const result = await session.readRuntimeView(operation);
    if (request.queryName === "session.tree.graph") {
      return { ok: true, queryName: request.queryName, result: await this.#includeCatalogForks(result as SessionBranchGraph) };
    }
    return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
  }

  async #includeCatalogForks(graph: SessionBranchGraph): Promise<SessionBranchGraph> {
    if (!graph.nodes.length) return graph;
    const known = new Set(graph.nodes.flatMap(node => node.forkedSessionIds ?? []));
    const hidden = this.#context.options.evaluations?.sessionIds();
    const additions = new Map<string, string[]>();
    for (const row of await this.#context.options.catalog.list()) {
      if (row.parentSessionId !== graph.sessionId || !row.forkPointId || known.has(row.sessionId) || hidden?.has(row.sessionId)) continue;
      const children = additions.get(row.forkPointId) ?? [];
      children.push(row.sessionId);
      additions.set(row.forkPointId, children);
      known.add(row.sessionId);
    }
    if (!additions.size) return graph;
    return { ...graph, nodes: graph.nodes.map(node => {
      const added = additions.get(node.id);
      return added ? { ...node, branchCount: node.branchCount + added.length, forkedSessionIds: [...(node.forkedSessionIds ?? []), ...added] } : node;
    }) };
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
        sessionBound: false,
        classification: last.classification,
        runtimeId: last.runtimeId as RuntimeId,
        runtimeEpoch: last.runtimeEpoch as RuntimeEpoch,
        ...(last.backend === undefined ? {} : { backend: last.backend }),
        ...(last.runtimeVersion === undefined ? {} : { runtimeVersion: last.runtimeVersion }),
        ...(last.upstreamVersion === undefined ? {} : { upstreamVersion: last.upstreamVersion }),
        ...(last.upstreamCommit === undefined ? {} : { upstreamCommit: last.upstreamCommit }),
      };
    }
    const snapshot = this.currentSnapshotRef();
    const runtimeId = hello.runtimeId as RuntimeId;
    const runtimeEpoch = hello.runtimeEpoch as RuntimeEpoch;
    const sessionBound = snapshot?.runtimeId === runtimeId && snapshot.runtimeEpoch === runtimeEpoch;
    return {
      status: sessionBound ? "connected" : "connecting",
      sessionBound,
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

  syncRuntimeEvents(): void {
    this.#events.syncRuntimeEvents();
  }

  private async hasRuntimeCapability(kind: string): Promise<boolean> {
    const manifest = await this.queryCapabilities();
    return manifest.capabilities.some(capability => capability.id === kind && capability.grade !== "unavailable");
  }

  async requireRuntimeCapability(kind: string): Promise<void> {
    if (!await this.hasRuntimeCapability(kind)) {
      throw clientError("CAPABILITY_UNAVAILABLE", hostText(`当前 Runtime 不支持 ${kind}，请升级 Runtime。`, `This Runtime does not support ${kind}. Upgrade the Runtime to use it.`));
    }
  }

  runtimeSession() {
    return this.#context.options.runtime?.currentSession?.() ?? this.#context.options.runtime?.session;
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

  runtimeReadScope(): RuntimeReadScope {
    return { cwd: this.#context.options.workspaceCwd?.(), locale: isHostLocaleZh() ? "zh" : "en" };
  }

  async queryCapabilities(): Promise<CapabilityManifest> {
    return this.resolveManifest(this.#context.options.capabilityManifest, () =>
      (!this.currentSnapshotRef() ? this.#context.options.sharedRuntimeReads?.getReadonlyCapabilities(this.runtimeReadScope()) : undefined)
      ?? neutralCapabilityManifest(this.#context.options.diagnostics.now()),
    );
  }

  async queryCommandManifest(): Promise<OperatorCommandManifest> {
    return this.resolveManifest(this.#context.options.commandManifest, () =>
      (!this.currentSnapshotRef() ? this.#context.options.sharedRuntimeReads?.getCommandManifest(this.runtimeReadScope()) : undefined)
      ?? neutralCommandManifest(this.#context.options.diagnostics.now()),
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
    for (const past of this.#events.runtimeLossDiagnostics) {
      const sameCurrentLoss =
        (connection.status === "disconnected" || connection.status === "unavailable") &&
        past.detail?.code === currentCode &&
        (currentAt === undefined || past.occurredAt === currentAt);
      if (sameCurrentLoss) continue;
      entries.push(past);
    }
    entries.push(...this.#events.conversationDiagnostics);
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
    return this.#context.commandLocalTask(request, async () => {
      const state = await this.#context.options.install(channel);
      if (state.status === "failed") {
        throw clientError("INTERNAL_ERROR", state.message ?? "Runtime installation failed");
      }
      return state;
    }, {
      onAccepted: () => { this.#installInFlight = true; },
      onSettled: () => { this.#installInFlight = false; },
    });
  }

  async #commandEnsure(request: ClientCommandRequest<"runtime.ensure">): Promise<ClientCommandAccepted<"runtime.ensure">> {
    if (request.input === null || typeof request.input !== "object" || Array.isArray(request.input)) {
      throw clientError("INVALID_ARGUMENT", "runtime.ensure input must be an object");
    }
    if (request.input.force !== undefined && typeof request.input.force !== "boolean") {
      throw clientError("INVALID_ARGUMENT", "runtime.ensure force must be boolean");
    }
    const ensure = this.#context.options.runtime?.ensure;
    if (ensure === undefined) {
      throw clientError("CAPABILITY_UNAVAILABLE", "runtime.ensure is not available: no Runtime session port is wired");
    }
    return this.#context.commandLocalTask(request, async () => {
      try {
        await ensure(request.input.force === true ? { force: true } : {});
      } finally {
        this.syncRuntimeEvents();
      }
      return this.currentConnection();
    });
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
  async #commandSemantic(request: ClientCommandRequest<SemanticCommandName>): Promise<ClientCommandAccepted<SemanticCommandName>> {
    const service = this.#context.options.commands;
    const commandName = request.commandName;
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
    return this.#context.commandLocalTask(request, () => {
      switch (commandName) {
        case "session.create":
          return service.create!(request.input as CommandInput<"session.create">);
        case "session.resume": {
          const { threadId, model } = request.input as CommandInput<"session.resume">;
          return service.resume({ threadId, ...(model === undefined ? {} : { model }) });
        }
        case "session.drop": {
          const { threadId } = request.input as CommandInput<"session.drop">;
          return service.drop({ threadId, requestId: request.requestId });
        }
        case "interaction.respond": {
          const { interactionId, leaseGeneration, decision, value } = request.input as CommandInput<"interaction.respond">;
          return service.respond({ interactionId, leaseGeneration, decision, ...(value === undefined ? {} : { value }) });
        }
      }
    });
  }

  #validateSemanticInput(
    commandName: SemanticCommandName,
    input: unknown,
  ): void {
    if (commandName === "session.create") return;
    if (commandName === "session.resume" || commandName === "session.drop") {
      if (!isThreadCommandInput(input)) {
        throw clientError("INVALID_ARGUMENT", `${commandName} threadId must not be empty`);
      }
      return;
    }
    if (!isInteractionCommandInput(input)) {
      throw clientError("INVALID_ARGUMENT", "interaction.respond interactionId/decision are invalid");
    }
    validateInteractionValue(input.value);
  }

  async #dispatchRuntimeCommand(request: ClientCommandRequest): Promise<ClientCommandAccepted> {
    rejectPrivateOperationFields(request.commandName, request.input);
    const service = this.#context.options.commands;
    if (service?.invoke === undefined) throw clientError("CAPABILITY_UNAVAILABLE", `${request.commandName} is not available on this Host`);
    if (!this.hasSnapshot()) throw unavailableError(`${request.commandName} requires a Runtime snapshot`);
    const optionalCapability = optionalCapabilityFor(request.commandName, request.input);
    if (optionalCapability) await this.requireRuntimeCapability(optionalCapability);
    if (isComputerWorkspaceCommand(request.commandName)) await this.requireRuntimeCapability(request.commandName);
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
    const invalidateModels = (MODEL_SERVICES_COMMAND_KINDS as readonly string[]).includes(request.commandName)
      || request.commandName === "runtime.settings.set";
    return this.#context.commandLocalTask(request, () => service.invoke!(operation, request.requestId, richMode ? snapshot?.sessionId : undefined), invalidateModels ? {
      onAccepted: () => this.#context.invalidateModelReads(),
      onSettled: () => this.#context.invalidateModelReads(),
    } : undefined);
  }
}
