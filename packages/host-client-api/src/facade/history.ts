import { hostText } from "../locale.js";
import type {
  ClientCommandAccepted,
  ClientCommandRequest,
  ConversationTranscriptReadPage,
  ClientQueryRequest,
  ClientQueryResponse,
  CommandName,
  HomeReadModel,
  QueryName,
  SessionHistoryEntry,
  SessionHistoryReadModel,
  SessionId,
  TokenUsageReadModel,
  OpaqueCursor,
} from "@omp-studio/client-contract";
import type {
  AgentTranscriptPage,
  ConversationTranscriptPage,
  OperatorStateSnapshot,
  SessionTelemetryReadResult,
  SessionTelemetrySnapshot,
  StudioAgentSnapshot,
} from "@omp-studio/studio-protocol";
import { parseConversationTranscriptPage, parseSessionTelemetrySnapshot } from "@omp-studio/studio-protocol";
import { environmentIdFor, historyIdFor, sanitizeDisplayText, threadIdFor } from "../read-models.js";
import { toClientError, type HostCatalogEntry } from "../services.js";
import { clientError, unavailableError, isThreadCommandInput, type FacadeContext } from "./shared.js";

const HISTORY_DEFAULT_LIMIT = 20;

const HISTORY_MAX_LIMIT = 200;

const HOME_RECENT_THREADS = 5;

const HOME_RECENT_WORKSPACES = 8;

const QUERY_NAMES = new Set<QueryName>([
  "archive.search", "archive.transcript.read", "archive.calls.list",
  "archive.messages.grep", "archive.stats.read", "history.prompts.list",
  "history.prompts.read", "session.lease.read", "session.cache.get",
  "history.locate", "history.list", "residents.list",
  "session.state", "home.get", "usage.get",
  "stats.dashboard", "session.transcript.read", "agent.transcript.read",
  "agent.conversation.read", "session.transcript.readPage", "session.transcript.prefetch",
  "session.agents.list", "session.telemetry.read", "session.compaction.read",
]);

const RUNTIME_SESSION_PREFIXES = [
  "session.queue.", "session.speed.", "session.fast.", "session.prewalk.",
  "session.model", "session.thinking.", "session.taskModel.",
];

const COMMAND_PREFIXES = [
  "archive.", "history.", "worktrees.session.", "maintenance.compression.", "maintenance.session.export",
];

/** Session catalog, archives, lifecycle and telemetry reads. */
export class HistoryFacade {

  readonly #context: FacadeContext;

  constructor(context: FacadeContext) {
    this.#context = context;
  }

  handlesQuery(name: QueryName): boolean {
    return QUERY_NAMES.has(name);
  }

  handlesCommand(name: CommandName): boolean {
    if (name.startsWith("session.")) return !RUNTIME_SESSION_PREFIXES.some(prefix => name.startsWith(prefix));
    return name === "usage.openDashboard" || COMMAND_PREFIXES.some(prefix => name.startsWith(prefix));
  }

  async query(request: ClientQueryRequest): Promise<ClientQueryResponse | undefined> {
    switch (request.queryName) {
      case "archive.search":
      case "archive.transcript.read":
      case "archive.calls.list":
      case "archive.messages.grep":
      case "archive.stats.read":
      case "history.prompts.list":
      case "history.prompts.read":
      case "session.lease.read":
      case "session.cache.get": {
        return this.#context.runtime.readRuntimeView(request);
      }
      case "history.locate": {
        const { sessionId } = request.input as ClientQueryRequest<"history.locate">["input"];
        if (typeof sessionId !== "string" || sessionId.length === 0) {
          throw clientError("INVALID_ARGUMENT", "Session id is required");
        }
        const catalog = this.#context.options.catalog;
        if (!catalog.locate) throw clientError("CAPABILITY_UNAVAILABLE", "Session lookup is not available on this Host");
        const matches = this.#context.options.evaluations?.sessionIds().has(sessionId) ? [] : await catalog.locate(sessionId);
        const result = matches.map(match => ({ ...match, entry: this.#mapHistoryEntry(match.entry) }));
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "history.list": {
        const result = await this.#queryHistory(request.input as ClientQueryRequest<"history.list">["input"]);
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "residents.list": {
        const service = this.#context.options.residents;
        if (service === undefined) {
          throw clientError("CAPABILITY_UNAVAILABLE", "residents.list is not available on this Host");
        }
        const result = await service.list();
        this.#context.setLastResidents(result);
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "session.state": {
        const result = this.#querySessionState();
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "home.get": {
        const result = await this.#queryHome();
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "usage.get": {
        const result = await this.#queryUsage();
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "stats.dashboard": {
        const usage = this.#context.options.usage;
        if (usage?.dashboard === undefined) {
          return {
            ok: true,
            queryName: request.queryName,
            result: { available: false, reason: hostText("本机统计面板未接入。", "Local stats dashboard is not wired up.") },
          } as ClientQueryResponse;
        }
        return { ok: true, queryName: request.queryName, result: await usage.dashboard() } as ClientQueryResponse;
      }
      case "session.transcript.read": {
        const result = await this.#queryTranscript(request.input as { readonly cursor?: OpaqueCursor; readonly limit?: number });
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "agent.transcript.read": {
        const result = await this.#queryAgentTranscript(request.input as { readonly agentId: string; readonly cursor?: OpaqueCursor; readonly limit?: number });
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "agent.conversation.read": {
        const result = await this.#queryAgentConversation(request.input as { readonly agentId: string; readonly cursor?: OpaqueCursor; readonly limit?: number });
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "session.transcript.readPage": {
        const archiveRequest = request as ClientQueryRequest<"session.transcript.readPage">;
        const result = await this.#queryArchiveTranscript(archiveRequest.input);
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "session.transcript.prefetch": {
        const page = await this.#context.options.archive?.prefetch?.((request as ClientQueryRequest<"session.transcript.prefetch">).input.sessionId);
        return { ok: true, queryName: request.queryName, result: page ? { status: "ready", page } : { status: "skipped" } } as ClientQueryResponse;
      }
      case "session.agents.list": {
        const agentsRequest = request as ClientQueryRequest<"session.agents.list">;
        const result = await this.#queryPersistedAgents(agentsRequest.input);
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "session.telemetry.read": {
        const telemetryRequest = request as ClientQueryRequest<"session.telemetry.read">;
        const result = await this.#querySessionTelemetry(telemetryRequest.input);
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "session.compaction.read": {
        const archive = this.#context.options.archive;
        if (!archive?.readCompaction) throw unavailableError("Session compaction settings are unavailable");
        const result = await archive.readCompaction((request as ClientQueryRequest<"session.compaction.read">).input.sessionId);
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
    }
  }

  async command(request: ClientCommandRequest): Promise<ClientCommandAccepted> {
    switch (request.commandName) {
      case "session.create": {
        const createRequest = request as ClientCommandRequest<"session.create">;
        return this.#commandCreate(createRequest);
      }
      case "session.resume": {
        const resumeRequest = request as ClientCommandRequest<"session.resume">;
        return this.#commandResume(resumeRequest);
      }
      case "session.drop": {
        const dropRequest = request as ClientCommandRequest<"session.drop">;
        return this.#commandDrop(dropRequest);
      }
      case "session.archive":
      case "session.unarchive": {
        return this.#commandArchiveToggle(request as ClientCommandRequest<"session.archive" | "session.unarchive">);
      }
      case "session.delete": {
        return this.#commandDelete(request as ClientCommandRequest<"session.delete">);
      }
      case "session.deleteArchived": {
        const run = this.#context.options.commands?.deleteArchived;
        const { input } = request as ClientCommandRequest<"session.deleteArchived">;
        if (run === undefined) throw clientError("CAPABILITY_UNAVAILABLE", "Archived session deletion is not available on this Host");
        return this.#context.commandLocalTask(request, async () => run(input));
      }
      case "usage.openDashboard": {
        return this.#commandUsage(request as ClientCommandRequest<"usage.openDashboard">);
      }
      default:
        return this.#context.runtime.dispatchRuntimeCommand(request);
    }
  }

  async #queryHistory(input: ClientQueryRequest<"history.list">["input"]): Promise<SessionHistoryReadModel> {
    const requested = input.limit ?? HISTORY_DEFAULT_LIMIT;
    const offset = input.offset ?? 0;
    if (!Number.isSafeInteger(requested) || requested < 1) {
      throw clientError("INVALID_ARGUMENT", "history limit must be a positive integer");
    }
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw clientError("INVALID_ARGUMENT", "history offset must be a non-negative integer");
    }
    if (input.status !== undefined && input.status !== "active" && input.status !== "archived" && input.status !== "closed") {
      throw clientError("INVALID_ARGUMENT", "history status must be active, archived or closed");
    }
    const limit = Math.min(requested, HISTORY_MAX_LIMIT);
    const catalog = await this.#context.options.catalog.list(
      input.workspaceId === undefined ? undefined : { workspaceId: input.workspaceId },
    );
    // The list view hides sessions without a conversation message yet (freshly
    // created, never sent), but an explicit single-session query may target
    // exactly such a session — the renderer resolves provisional (unsent) rows
    // through it for resume, archive and delete. Merge the Host's
    // single-session lookup so the query can reach it; list views are
    // unaffected (they never pass sessionId).
    let entries = catalog;
    if (input.sessionId !== undefined && !catalog.some(entry => entry.sessionId === input.sessionId)) {
      const locate = this.#context.options.catalog.locate;
      if (locate !== undefined) {
        const located = await locate.call(this.#context.options.catalog, input.sessionId);
        const listed = new Set(catalog.map(entry => entry.sessionId));
        const extras = located
          .filter(row => input.workspaceId === undefined || row.workspaceId === input.workspaceId)
          .map(row => row.entry)
          .filter(entry => !listed.has(entry.sessionId));
        if (extras.length > 0) entries = [...catalog, ...extras];
      }
    }
    const visible = entries.filter(entry =>
      (input.sessionId === undefined || input.sessionId === entry.sessionId) &&
      !this.#context.options.evaluations?.sessionIds().has(entry.sessionId),
    );
    const filtered = input.status === undefined ? visible : visible.filter((entry) => entry.status === input.status);
    const sorted = [...filtered].sort(
      (left, right) =>
        Number(right.pinned === true) - Number(left.pinned === true) ||
        (right.lastActivityAt ?? right.modifiedAt).localeCompare(left.lastActivityAt ?? left.modifiedAt) ||
        left.sessionId.localeCompare(right.sessionId),
    );
    return { entries: sorted.slice(offset, offset + limit).map(entry => this.#mapHistoryEntry(entry)), total: sorted.length };
  }

  #mapHistoryEntry(entry: HostCatalogEntry): SessionHistoryEntry {
    const title = sanitizeDisplayText(entry.title, 120);
    const summary = sanitizeDisplayText(entry.summary, 200);
    // Boundary: the catalog's opaque session identity becomes the client
    // SessionId brand; the id itself is never a path.
    const sessionId = entry.sessionId as SessionId;
    return {
      historyId: historyIdFor(entry.sessionId),
      threadId: threadIdFor(entry.sessionId),
      environmentId: environmentIdFor(this.#context.options.authority.authorityId),
      ...(entry.sessionId.length === 0 ? {} : { sessionId }),
      ...(title === undefined ? {} : { title }),
      ...(summary === undefined ? {} : { summary }),
      startedAt: entry.createdAt ?? entry.modifiedAt,
      lastActiveAt: entry.lastActivityAt ?? entry.modifiedAt,
      messageCount: entry.messageCount,
      status: entry.status,
      ...(entry.pinned === undefined ? {} : { pinned: entry.pinned }),
      ...(entry.waitingForApproval === undefined ? {} : { waitingForApproval: entry.waitingForApproval }),
      ...(entry.lastTurnError === undefined ? {} : { lastTurnError: entry.lastTurnError }),
    };
  }

  #querySessionState(): OperatorStateSnapshot {
    // Query results leave the facade: copy the operator pack exactly once here.
    const snapshot = this.#context.runtime.snapshotCopy();
    if (snapshot === undefined) {
      throw unavailableError("session.state requires a Runtime snapshot");
    }
    return snapshot;
  }

  async #queryHome(): Promise<HomeReadModel> {
    const snapshot = this.#context.runtime.currentSnapshotRef();
    if (snapshot === undefined) {
      throw unavailableError("home.get requires a Runtime snapshot");
    }
    const catalog = await this.#context.options.catalog.list();
    // Archived sessions are not resumable; the home page only offers live threads.
    const recentThreads = [...catalog]
      .filter((entry) => entry.status !== "archived")
      .sort(
        (left, right) => (right.lastActivityAt ?? right.modifiedAt).localeCompare(left.lastActivityAt ?? left.modifiedAt) || left.sessionId.localeCompare(right.sessionId),
      )
      .slice(0, HOME_RECENT_THREADS)
      .map((entry) => {
        const title = sanitizeDisplayText(entry.title, 120);
        return {
          threadId: threadIdFor(entry.sessionId),
          ...(title === undefined ? {} : { title }),
          lastActiveAt: entry.lastActivityAt ?? entry.modifiedAt,
        };
      });
    const workspaces = this.#context.options.workspaces;
    const recentWorkspaces =
      workspaces === undefined ? undefined : (await workspaces.list()).workspaces.slice(0, HOME_RECENT_WORKSPACES);
    return {
      authority: { ...this.#context.options.authority },
      runtime: this.#context.runtime.currentConnection(),
      // External boundary: copy the snapshot read at the start of this query.
      snapshot: structuredClone(snapshot),
      recentThreads,
      ...(recentWorkspaces === undefined ? {} : { recentWorkspaces }),
    };
  }

  async #queryUsage(): Promise<TokenUsageReadModel> {
    const service = this.#context.options.usage;
    if (service === undefined) {
      return {
        generatedAt: this.#context.options.diagnostics.now(),
        days: [],
        models: [],
        byModel: [],
        hours: [],
        unavailableReason: hostText("Host 未接入用量适配器。", "Host usage adapter is not wired up."),
      };
    }
    return service.get();
  }

  async #queryTranscript(input: {
    readonly cursor?: OpaqueCursor;
    readonly limit?: number;
  }): Promise<ConversationTranscriptPage> {
    if (!this.#context.runtime.hasSnapshot()) {
      throw unavailableError("session.transcript.read requires a connected Runtime");
    }
    const reader = this.#context.options.runtime?.readTranscript;
    const session = this.#context.runtime.runtimeSession();
    if (reader === undefined && session === undefined) {
      throw unavailableError("session.transcript.read requires a connected Runtime");
    }
    const raw = reader === undefined ? await session!.readTranscript(input) : await reader(input);
    let page: ConversationTranscriptPage;
    try {
      page = parseConversationTranscriptPage(raw);
    } catch (error) {
      throw clientError(
        "INTERNAL_ERROR",
        error instanceof Error ? error.message : "malformed transcript page",
      );
    }
    const current = this.#context.runtime.currentSnapshotRef();
    if (current === undefined) {
      throw unavailableError("session.transcript.read requires a connected Runtime");
    }
    if (page.runtimeEpoch !== current.runtimeEpoch) {
      throw clientError("STALE_EPOCH", "transcript page runtime epoch does not match the current session");
    }
    if (page.sessionId !== current.sessionId) {
      throw clientError("CURSOR_STALE", "transcript page session does not match the current session");
    }
    return page;
  }

  async #queryArchiveTranscript(input: {
    readonly sessionId: SessionId;
    readonly agentId?: string;
    readonly cursor?: OpaqueCursor;
    readonly limit?: number;
  }): Promise<ConversationTranscriptReadPage> {
    const archive = this.#context.options.archive;
    if (archive === undefined) {
      throw unavailableError("session.transcript.readPage is not available");
    }
    try {
      return await archive.readPage(input, this.#context.readLifetime.signal);
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (code === "SESSION_NOT_FOUND" || code === "AGENT_NOT_FOUND") {
        throw unavailableError(error instanceof Error ? error.message : "session is not available");
      }
      throw toClientError(error);
    }
  }

  async #queryPersistedAgents(input: {
    readonly sessionId: SessionId;
  }): Promise<{ readonly sessionId: SessionId; readonly agents: readonly StudioAgentSnapshot[] }> {
    const archive = this.#context.options.archive;
    if (archive === undefined || archive.listPersistedAgents === undefined) {
      throw unavailableError("session.agents.list is not available");
    }
    try {
      const agents = await archive.listPersistedAgents(input.sessionId);
      return { sessionId: input.sessionId, agents: [...agents] };
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "SESSION_NOT_FOUND") {
        throw unavailableError("session is not available");
      }
      throw toClientError(error);
    }
  }

  async #queryAgentTranscript(input: {
    readonly agentId: string;
    readonly cursor?: OpaqueCursor;
    readonly limit?: number;
  }): Promise<AgentTranscriptPage> {
    if (!this.#context.runtime.hasSnapshot()) {
      throw unavailableError("agent.transcript.read requires a connected Runtime");
    }
    const reader = this.#context.options.runtime?.readAgentTranscript;
    const session = this.#context.runtime.runtimeSession();
    if (reader === undefined && (session === undefined || session.readAgentTranscript === undefined)) {
      throw unavailableError("agent.transcript.read requires a connected Runtime");
    }
    const run =
      reader === undefined
        ? session!.readAgentTranscript!.bind(session!)
        : () => reader(input);
    try {
      return await run(input);
    } catch (error) {
      throw toClientError(error);
    }
  }

  async #queryAgentConversation(input: {
    readonly agentId: string;
    readonly cursor?: OpaqueCursor;
    readonly limit?: number;
  }): Promise<ConversationTranscriptPage> {
    if (!this.#context.runtime.hasSnapshot()) {
      throw unavailableError("agent.conversation.read requires a connected Runtime");
    }
    const reader = this.#context.options.runtime?.readAgentConversation;
    const session = this.#context.runtime.runtimeSession();
    if (reader === undefined && (session === undefined || session.readAgentConversation === undefined)) {
      throw unavailableError("agent.conversation.read requires a connected Runtime");
    }
    const run =
      reader === undefined
        ? session!.readAgentConversation!.bind(session!)
        : () => reader(input);
    try {
      return await run(input);
    } catch (error) {
      throw toClientError(error);
    }
  }

  /**
   * Read-only session telemetry with provenance. Priority: live Runtime
   * snapshot → persisted "last observed" record (exact archive revision) →
   * one-shot OMP probe over a temporary transcript copy. The probe copy and
   * any absolute path stay Host-internal.
   */
  async #querySessionTelemetry(input: { readonly sessionId: SessionId; readonly refresh?: boolean }): Promise<SessionTelemetryReadResult> {
    const archive = this.#context.options.archive;
    if (archive === undefined || archive.readRevision === undefined || archive.createProbeCopy === undefined) {
      throw unavailableError("session.telemetry.read requires the session archive");
    }
    const liveSnapshot = this.#context.runtime.currentSnapshotRef();
    if (liveSnapshot !== undefined && liveSnapshot.sessionId === input.sessionId && liveSnapshot.telemetry !== undefined) {
      // The published snapshot owns this telemetry object; the read result is an
      // external boundary, so copy the payload (not the whole operator pack).
      return this.#telemetryReadResult(input.sessionId, "live", "current-live", structuredClone(liveSnapshot.telemetry));
    }
    let revision: { sessionId: string; transcriptRevision: string };
    try {
      revision = await archive.readRevision(input.sessionId);
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "SESSION_NOT_FOUND") {
        throw unavailableError("session is not available");
      }
      throw toClientError(error);
    }
    if (revision.sessionId !== input.sessionId) {
      throw unavailableError("session is not available");
    }
    const store = this.#context.options.telemetryStore;
    if (store !== undefined && !input.refresh) {
      const persisted = await this.#readPersistedTelemetry(store, input.sessionId, revision.transcriptRevision);
      if (persisted !== undefined) {
        return this.#telemetryReadResult(input.sessionId, "persisted", "last-observed", persisted);
      }
    }
    const run = (signal: AbortSignal) => this.#probeSessionTelemetry(input.sessionId, revision.transcriptRevision, signal);
    const probed = this.#context.options.archiveTelemetry
      ? await this.#context.options.archiveTelemetry.read(`${this.#context.options.workspaceCwd?.()}\0${input.sessionId}\0${revision.transcriptRevision}`, this.#context.readLifetime.signal, run, input.refresh)
      : await run(this.#context.readLifetime.signal);
    const latest = this.#context.runtime.currentSnapshotRef();
    if (latest?.sessionId === input.sessionId && latest.telemetry) return this.#telemetryReadResult(input.sessionId, "live", "current-live", structuredClone(latest.telemetry));
    if (probed !== undefined) return probed;
    throw unavailableError("session telemetry is not available for this session");
  }

  async #readPersistedTelemetry(
    store: { read(sessionId: string, revision: string): Promise<unknown> },
    sessionId: SessionId,
    revision: string,
  ): Promise<SessionTelemetrySnapshot | undefined> {
    try {
      const record = (await store.read(sessionId, revision)) as { telemetry?: unknown } | undefined;
      if (record === undefined || record.telemetry === undefined) return undefined;
      const telemetry = parseSessionTelemetrySnapshot(record.telemetry);
      return telemetry.sessionId === sessionId ? telemetry : undefined;
    } catch {
      return undefined;
    }
  }

  async #probeSessionTelemetry(sessionId: SessionId, transcriptRevision: string, signal: AbortSignal): Promise<SessionTelemetryReadResult | undefined> {
    const probe = this.#context.options.telemetryProbe;
    const workspace = this.#context.options.telemetryProbeWorkspace;
    const archive = this.#context.options.archive;
    const allowedCwd = this.#context.options.workspaceCwd?.();
    if (
      probe === undefined ||
      workspace === undefined ||
      archive?.createProbeCopy === undefined ||
      allowedCwd === undefined ||
      allowedCwd.length === 0
    ) {
      return undefined;
    }
    let directory: string | undefined;
    try {
      signal.throwIfAborted();
      directory = await workspace.create();
      signal.throwIfAborted();
      const copy = await archive.createProbeCopy(sessionId, directory);
      if (copy.transcriptRevision !== transcriptRevision) return undefined;
      signal.throwIfAborted();
      const outcome = await probe.run({
        sessionId,
        sessionFile: copy.temporarySessionFile,
        allowedCwd,
        signal,
      });
      if (!outcome.ok) return undefined;
      const telemetry = parseSessionTelemetrySnapshot(outcome.telemetry);
      if (telemetry.sessionId !== sessionId) return undefined;
      return this.#telemetryReadResult(sessionId, "archive-recomputed", "current-environment-recomputed", telemetry);
    } catch {
      return undefined;
    } finally {
      if (directory !== undefined) await workspace.remove(directory).catch(() => {});
    }
  }

  #telemetryReadResult(
    sessionId: SessionId,
    source: "live" | "persisted" | "archive-recomputed",
    semantics: "current-live" | "last-observed" | "current-environment-recomputed",
    telemetry: SessionTelemetrySnapshot,
  ): SessionTelemetryReadResult {
    if (telemetry.sessionId !== sessionId) {
      throw unavailableError("session telemetry identity mismatch");
    }
    return { sessionId, source, semantics, telemetry };
  }

  async #commandResume(request: ClientCommandRequest<"session.resume">): Promise<ClientCommandAccepted<"session.resume">> {
    return this.#context.runtime.commandSemantic(request, "session.resume");
  }

  async #commandCreate(request: ClientCommandRequest<"session.create">): Promise<ClientCommandAccepted<"session.create">> {
    return this.#context.runtime.commandSemantic(request, "session.create");
  }

  async #commandDrop(request: ClientCommandRequest<"session.drop">): Promise<ClientCommandAccepted<"session.drop">> {
    return this.#context.runtime.commandSemantic(request, "session.drop");
  }

  /**
   * `session.archive` / `session.unarchive`: Host-owned cold-archive moves.
   * Unarchive never touches the Runtime. Archive of a live resident session
   * first aborts a streaming turn and switches the Runtime off that file.
   * Like the other semantic commands they need an explicit injected service
   * and fail closed without one.
   */
  async #commandArchiveToggle(
    request: ClientCommandRequest<"session.archive" | "session.unarchive">,
  ): Promise<ClientCommandAccepted<"session.archive" | "session.unarchive">> {
    const service = this.#context.options.commands;
    if (service === undefined) {
      throw clientError(
        "CAPABILITY_UNAVAILABLE",
        `${request.commandName} is not available: no semantic command service is wired`,
      );
    }
    const run = request.commandName === "session.archive" ? service.archive : service.unarchive;
    if (run === undefined) {
      throw clientError("CAPABILITY_UNAVAILABLE", `${request.commandName} is not available`);
    }
    if (!isThreadCommandInput(request.input)) {
      throw clientError("INVALID_ARGUMENT", `${request.commandName} threadId must not be empty`);
    }
    const threadId = request.input.threadId;
    return this.#context.commandLocalTask(request, () => run({ threadId }));
  }

  /**
   * `session.delete`: destructive Host-owned removal of the thread's session
   * files and every related local artifact. Like archive it needs an explicit
   * injected service and fails closed without one; the Renderer must confirm
   * before issuing this command.
   */
  async #commandDelete(request: ClientCommandRequest<"session.delete">): Promise<ClientCommandAccepted<"session.delete">> {
    const service = this.#context.options.commands;
    if (service?.delete === undefined) {
      throw clientError(
        "CAPABILITY_UNAVAILABLE",
        "session.delete is not available: no delete capability is wired on the semantic command service",
      );
    }
    if (!isThreadCommandInput(request.input)) {
      throw clientError("INVALID_ARGUMENT", "session.delete threadId must not be empty");
    }
    if (request.input.deleteManagedArtifacts !== undefined && typeof request.input.deleteManagedArtifacts !== "boolean") throw clientError("INVALID_ARGUMENT", "Invalid managed artifact deletion choice");
    const threadId = request.input.threadId;
    return this.#context.commandLocalTask(request, () => service.delete!({ threadId, ...(request.input.deleteManagedArtifacts === undefined ? {} : { deleteManagedArtifacts: request.input.deleteManagedArtifacts }) }));
  }

  async #commandUsage(request: ClientCommandRequest<"usage.openDashboard">): Promise<ClientCommandAccepted> {
    const service = this.#context.options.usage;
    if (service === undefined) {
      throw clientError(
        "CAPABILITY_UNAVAILABLE",
        `${request.commandName} is not available: no usage adapter is wired`,
      );
    }
    return this.#context.commandLocalTask(request, () => service.openDashboard());
  }
}
