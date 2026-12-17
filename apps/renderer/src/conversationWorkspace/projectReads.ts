import type { ClientState, StudioClientImpl } from "@omp-studio/client";
import { CHAT_WORKSPACE_ID } from "@omp-studio/client-contract";
import type { ClientEvent, ConversationTranscriptReadPage, QueryInput, QueryName, QueryResult, SessionId, StudioClient, TokenUsageReadModel, WorkspaceId } from "@omp-studio/client-contract";
import type { Locale } from "../i18n/types";
import { activeLanguage, pendingDesktopLanguage } from "../i18n";
import { sessionSwitchPerformance } from "../sessionSwitchPerformance";
import { estimateValueBytes } from "../valueBytes";

type ReadClient = Pick<StudioClient, "query" | "subscribe">;
type Entry<T> = { value: T; bytes: number; used: number; expires: number };
const MiB = 1024 * 1024;
export const TRANSCRIPT_PAGE_CACHE_MAX_ENTRIES = 12;
export const TRANSCRIPT_PAGE_CACHE_MAX_BYTES = 16 * MiB;
export const TRANSCRIPT_PAGE_CACHE_MAX_ENTRY_BYTES = 2 * MiB;
export const TRANSCRIPT_PAGE_TTL_MS = 300_000;
export const WARM_HISTORY_SCAN_LIMIT = 8;
export const WARM_SESSION_BUDGET = 5;
const USAGE_TTL_MS = 30_000;

function deepValueEqual(first: unknown, second: unknown): boolean {
  if (Object.is(first, second)) return true;
  if (typeof first !== typeof second || first === null || second === null || typeof first !== "object") return false;
  if (Array.isArray(first)) {
    if (!Array.isArray(second) || first.length !== second.length) return false;
    for (let index = 0; index < first.length; index++) if (!deepValueEqual(first[index], second[index])) return false;
    return true;
  }
  if (Array.isArray(second)) return false;
  const a = first as Record<string, unknown>, b = second as Record<string, unknown>;
  const keysA = Object.keys(a), keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let index = 0; index < keysA.length; index++) {
    const key = keysA[index]!;
    if (!(key in b) || !deepValueEqual(a[key], b[key])) return false;
  }
  return true;
}

/** Display data only. An entry owns no engine, DOM, Runtime state or subscription. */
export class DisplayCache<T> {
  readonly entries = new Map<string, Entry<T>>();
  bytes = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  constructor(readonly maxEntries: number, readonly maxBytes: number, readonly maxEntryBytes = maxBytes) {}
  get(key: string, ttl?: number): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expires <= Date.now()) { this.delete(key); return undefined; }
    this.entries.delete(key); this.entries.set(key, entry); entry.used = Date.now();
    if (ttl) { entry.expires = entry.used + ttl; this.#schedule(); }
    return entry.value;
  }
  set(key: string, value: T, ttl: number): void {
    const bytes = estimateValueBytes(value);
    this.delete(key);
    if (bytes > this.maxEntryBytes) return;
    this.entries.set(key, { value, bytes, used: Date.now(), expires: Date.now() + ttl }); this.bytes += bytes;
    this.prune();
  }
  delete(key: string): void { this.bytes -= this.entries.get(key)?.bytes ?? 0; this.entries.delete(key); }
  clear(): void { this.entries.clear(); this.bytes = 0; clearTimeout(this.#timer); }
  #schedule(): void {
    clearTimeout(this.#timer);
    if (this.entries.size) this.#timer = setTimeout(() => this.prune(), Math.max(1, Math.min(...[...this.entries.values()].map(entry => entry.expires)) - Date.now() + 1));
  }
  prune(): void {
    for (const [key, entry] of this.entries) if (entry.expires <= Date.now()) this.delete(key);
    while (this.entries.size > this.maxEntries || this.bytes > this.maxBytes) this.delete(this.entries.keys().next().value!);
    this.#schedule();
  }
}

const targets = new WeakMap<StudioClient, ConnectionReads>();
const bindings = new WeakMap<ReadClient, ProjectReads>();
const bodySignals = new WeakMap<ReadClient, () => void>();
export function bindProjectReads(client: ReadClient, reads: ProjectReads): void { bindings.set(client, reads); }
export function projectReadsFor(client: ReadClient): ProjectReads | undefined { return bindings.get(client); }
export function cachedProjectReads(target: StudioClient, workspaceId: WorkspaceId): ProjectReads | undefined { return targets.get(target)?.projects.get(workspaceId); }
function connectionReads(target: StudioClient): ConnectionReads {
  let owner = targets.get(target);
  if (!owner) { owner = new ConnectionReads(target); targets.set(target, owner); }
  return owner;
}
/** Connection reads also belong to drafts with no selected project or open context. */
export function bindConnectionReads(client: StudioClient, target: StudioClient): void {
  targets.set(client, connectionReads(target));
}
type CacheScope = { workspaceId?: string | undefined; sessionId?: string | undefined; locale?: string | undefined; key?: unknown };
function cacheOwner(client: object): ConnectionReads | undefined { return bindings.get(client as ReadClient)?.owner ?? targets.get(client as StudioClient); }
const unboundDisplay = { getSnapshot: () => 0, subscribe: (_listener: () => void) => () => {} };
/** One authority observer per connection, shared by all mounted model pickers. */
export function connectionDisplaySource(client?: object) { return (client && cacheOwner(client)?.displaySource) || unboundDisplay; }
export interface AuthorityReset {
  readonly reason: "epoch" | "reconnected";
  readonly authorityEpoch: number;
  readonly generation: number;
}

/** One source per target, shared across drafts, tabs and detached views.
 * Drop opaque references synchronously, then relocate after the new baseline. */
export function onAuthorityReset(client: StudioClient, listener: (change: AuthorityReset) => void): () => void {
  const owner = cacheOwner(client) ?? connectionReads(client);
  return owner.onReset(listener);
}

function connectionKey(owner: ConnectionReads, client: object, name: string, scope: CacheScope): string {
  return `${scope.workspaceId ?? bindings.get(client as ReadClient)?.workspaceId ?? ""}\0${name}\0${JSON.stringify([owner.authorityEpoch, scope.sessionId, scope.locale, scope.key])}`;
}
/** Only immutable display DTOs cross a temporary conversation client's lifetime. */
export function getConnectionCached<T>(client: object, name: string, scope: CacheScope): T | undefined {
  const owner = cacheOwner(client);
  return owner?.metadata.get(connectionKey(owner, client, name, scope)) as T | undefined;
}
/** Only the latest independent read may publish display data. Invalidation also clears pending slots. */
export function beginConnectionDisplay(client: object, name: string, scope: { workspaceId: string; locale: Locale }, read: Promise<unknown>, ttl: number) {
  const owner = cacheOwner(client);
  if (!owner) return;
  // Bootstrap may announce the first authority epoch during this read. Compute the cache key on completion.
  const slot = `${scope.workspaceId}\0${name}\0display:${scope.locale}`;
  owner.pending.set(slot, read);
  return (project?: () => unknown) => {
    if (owner.pending.get(slot) !== read) return;
    owner.pending.delete(slot);
    if (project && cacheOwner(client) === owner) owner.metadata.set(connectionKey(owner, client, name, scope), project(), ttl);
    owner.releaseRoot();
  };
}
export function invalidateConnectionCached(client: object, workspaceId: string, prefix: string): void {
  const owner = cacheOwner(client);
  if (!owner) return;
  owner.epoch++;
  const keyPrefix = `${workspaceId}\0${prefix}`;
  for (const key of owner.metadata.entries.keys()) if (key.startsWith(keyPrefix)) owner.metadata.delete(key);
  for (const key of owner.pending.keys()) if (key.startsWith(keyPrefix)) owner.pending.delete(key);
}
export function readConnectionCached<T>(client: object, name: string, scope: CacheScope, load: () => Promise<T>, ttl: number | ((value: T) => number) = 3_000, force: boolean | "revalidate" = false): Promise<T> {
  const owner = cacheOwner(client);
  if (!owner) return load();
  const key = connectionKey(owner, client, name, scope), epoch = owner.epoch;
  const cached = owner.metadata.get(key) as T | undefined;
  if (!force && cached !== undefined) return Promise.resolve(cached);
  const pending = owner.pending.get(key);
  if (pending && force !== true) return pending as Promise<T>;
  owner.retainRoot();
  const task = load().then(value => {
    if (epoch === owner.epoch && owner.pending.get(key) === task) owner.metadata.set(key, value, typeof ttl === "number" ? ttl : ttl(value));
    return value;
  }).finally(() => {
    if (owner.pending.get(key) === task) owner.pending.delete(key);
    owner.releaseRoot();
  });
  owner.pending.set(key, task);
  return task;
}

type SecondaryName = "models.get" | "skills.get" | "mcp.get" | "history.list" | "settings.registry.read" | "session.lease.read" | "stats.dashboard";
type SecondaryScope = CacheScope & { locale: Locale };

/** The route and its page share a single read, even if it finishes during page exit. */
export function secondaryRead<K extends SecondaryName>(client: StudioClient, name: K, scope: SecondaryScope, input: QueryInput<K>) {
  // A desktop root may open a page before it owns a conversation context.
  if (!cacheOwner(client) && "getState" in client) connectionReads(client);
  const key = { ...scope, key: ["secondary", input, scope.key] };
  type Display = { data: QueryResult<K>; prefetchedUntil: number };
  const cached = () => getConnectionCached<Display>(client, name, key);
  const invalidate = () => {
    const owner = cacheOwner(client);
    if (!owner) return;
    const slot = connectionKey(owner, client, name, key);
    owner.metadata.delete(slot);
    owner.pending.delete(slot);
  };
  const refresh = async (prefetch = false) => {
    const sync = pendingDesktopLanguage(scope.locale);
    if (sync) await sync;
    const hit = cached();
    if (!prefetch && hit && hit.prefetchedUntil > Date.now()) {
      hit.prefetchedUntil = 0;
      return hit.data;
    }
    const result = await readConnectionCached(client, name, key, async () => ({
      data: await client.query(name, input),
      prefetchedUntil: prefetch ? Date.now() + 2_000 : 0,
    }), 300_000, "revalidate");
    if (!prefetch) result.prefetchedUntil = 0;
    return result.data;
  };
  return { peek: () => cached()?.data, invalidate, refresh, preload: () => { void refresh(true).catch(() => {}); } };
}

/** A draft may paint the last full recent page while its scoped client opens.
 * This display cache shares authority, language and invalidation with History. */
export function recentHistoryPage(client: StudioClient, workspaceId: WorkspaceId | undefined, locale: Locale) {
  return secondaryRead(client, "history.list", { workspaceId, locale }, {
    limit: 20, status: "active", ...(workspaceId && { workspaceId }),
  });
}

/** Pointer intent only. Aborting drops queued work and prevents late cache writes. */
export function prefetchConversationPage(client: StudioClient, workspaceId: WorkspaceId, sessionId: SessionId, signal: AbortSignal): void {
  const owner = cacheOwner(client) ?? connectionReads(client);
  if (signal.aborted || owner.foreground || !owner.prefetchSupported || owner.pages.get(`${workspaceId}\0${sessionId}`)) return;
  const timer = setTimeout(() => {
    signal.removeEventListener("abort", cancel);
    if (signal.aborted || owner.foreground || owner.pages.get(`${workspaceId}\0${sessionId}`)) return;
    const shared = acquireProjectReads(owner.target, workspaceId), epoch = owner.epoch;
    void shared.reads.client().then(target => {
      if (signal.aborted || owner.foreground) return undefined;
      return target.query("session.transcript.prefetch", { sessionId });
    }).then(result => {
      if (!signal.aborted && epoch === owner.epoch && result?.status === "ready") shared.reads.savePage(result.page);
    }).catch(error => {
      if (["INVALID_ARGUMENT", "CAPABILITY_UNAVAILABLE"].includes((error as { code?: string }).code ?? "")) owner.prefetchSupported = false;
    }).finally(shared.release);
  }, 0);
  const cancel = () => clearTimeout(timer);
  signal.addEventListener("abort", cancel, { once: true });
}
export function getCachedUsage(client: StudioClient, locale: Locale): TokenUsageReadModel | undefined {
  return (bindings.get(client)?.owner ?? targets.get(client))?.usage.get(locale)?.model;
}
/** Keep showing cached usage while one connection-wide refresh completes. */
export function readCachedUsage(client: StudioClient, locale: Locale): Promise<TokenUsageReadModel> {
  return (bindings.get(client)?.owner ?? connectionReads(client)).readUsage(locale);
}
export function invalidateProjectHistoryReads(client: ReadClient, workspaceId?: WorkspaceId): void {
  const bound = bindings.get(client);
  if (bound) {
    if (workspaceId === undefined || bound.workspaceId === workspaceId) bound.invalidate("history.list");
    else bound.owner.projects.get(workspaceId)?.invalidate("history.list");
    return;
  }
  const root = targets.get(client as StudioClient);
  if (!root) return;
  if (workspaceId !== undefined) {
    root.projects.get(workspaceId)?.invalidate("history.list");
    return;
  }
  for (const project of root.projects.values()) project.invalidate("history.list");
}
export function bindBodyReady(client: ReadClient, ready: () => void): void { bodySignals.set(client, ready); }
export function conversationBodyReady(client: ReadClient): void { bodySignals.get(client)?.(); }

const metadataTtl: Partial<Record<QueryName, number>> = {
  // Authorized model availability belongs to the conversation's Runtime.
  "skills.get": 30_000, "projects.list": 5_000,
  "history.list": 3_000, "history.directoryIndex": 3_000, "workspace.fileTree": 3_000, "git.repository.get": 3_000, "git.repository.summary": 3_000,
};
export function isProjectRead(name: QueryName): boolean { return name in metadataTtl; }
export function isAuxiliaryRead(name: QueryName): boolean {
  return isProjectRead(name) || name === "models.get" || name === "commands.getManifest" || name === "environment.get" || name === "session.telemetry.read" || name === "session.agents.list" || name.startsWith("evaluations.");
}

class ConnectionReads {
  readonly projects = new Map<WorkspaceId, ProjectReads>();
  readonly metadata = new DisplayCache<unknown>(128, 16 * MiB);
  readonly pages = new DisplayCache<ConversationTranscriptReadPage>(TRANSCRIPT_PAGE_CACHE_MAX_ENTRIES, TRANSCRIPT_PAGE_CACHE_MAX_BYTES, TRANSCRIPT_PAGE_CACHE_MAX_ENTRY_BYTES);
  readonly pending = new Map<string, Promise<unknown>>();
  readonly usage = new Map<Locale, { model: TokenUsageReadModel; expires: number }>();
  readonly usagePending = new Map<Locale, Promise<TokenUsageReadModel>>();
  /** Connection lifetime, separate from ordinary project metadata invalidations. */
  generation = 0;
  readonly #displayListeners = new Set<() => void>();
  readonly #resets = new Set<(change: AuthorityReset) => void>();
  onReset(listener: (change: AuthorityReset) => void) {
    this.#resets.add(listener);
    this.retainRoot();
    return () => { this.#resets.delete(listener); this.releaseRoot(); };
  }
  readonly displaySource = {
    getSnapshot: () => this.generation,
    subscribe: (listener: () => void) => {
      this.#displayListeners.add(listener);
      this.retainRoot();
      return () => { this.#displayListeners.delete(listener); this.releaseRoot(); };
    },
  };
  foreground = 0;
  background: Promise<unknown> = Promise.resolve();
  prefetchSupported = true;
  epoch = 0;
  authorityEpoch: string | undefined;
  readonly sessionTitles = new Map<string, string | undefined>();
  #offRoot: (() => void) | undefined;
  #offState: (() => void) | undefined;
  #rootTimer: ReturnType<typeof setTimeout> | undefined;
  #unregister: (() => void) | undefined;
  constructor(readonly target: StudioClient & Partial<Pick<StudioClientImpl, "currentBootstrap">>) {}
  get indexedHistory() { return !!this.target.currentBootstrap?.()?.historyDirectory; }
  retainRoot() {
    clearTimeout(this.#rootTimer);
    if (!this.#offRoot) {
      const target = this.target as StudioClient & {
        getState?(): ClientState;
        onState?(listener: (state: ClientState) => void): () => void;
      };
      let prior = target.getState?.().connection;
      if (prior?.authorityEpoch != null) this.#authority(prior.authorityEpoch);
      this.#offState = target.onState?.(({ connection }) => {
        const lost = prior?.resyncRequired;
        prior = connection;
        if (connection.phase === "bootstrapped" && !connection.resyncRequired && connection.authorityEpoch !== null)
          this.#authority(connection.authorityEpoch, lost);
      });
    }
    this.#offRoot ??= this.target.subscribe({ scope: "all" }, event => {
      if (event.kind === "history.changed") return this.observeAuthority(event);
      if (!this.projects.size) this.observeAuthority(event);
      for (const project of this.projects.values()) project.observe(event);
    });
    this.#unregister ??= sessionSwitchPerformance.register(() => ({
      projectReadConsumers: [...this.projects.values()].reduce((sum, project) => sum + project.users, 0),
      transcriptReadFlights: [...this.projects.values()].reduce((sum, project) => sum + project.pendingPageCount, 0),
      projectMetadataBytes: this.metadata.bytes, transcriptCacheBytes: this.pages.bytes,
      transcriptCacheEntries: this.pages.entries.size, projectReadFlights: this.pending.size,
    }));
  }
  releaseRoot() {
    if (this.#resets.size || this.#displayListeners.size || this.usagePending.size || this.pending.size || [...this.projects.values()].some(project => project.users > 0)) return;
    clearTimeout(this.#rootTimer);
    this.#rootTimer = setTimeout(() => {
      this.#offRoot?.(); this.#offRoot = undefined;
      this.#offState?.(); this.#offState = undefined;
      // A replacement authority cannot be observed while the connection has no listeners.
      this.invalidateMetadata();
      this.#unregister?.(); this.#unregister = undefined;
    }, 30_000);
  }
  invalidateMetadata() { this.epoch++; this.metadata.clear(); this.pending.clear(); this.sessionTitles.clear(); }
  invalidate() {
    this.invalidateMetadata(); this.pages.clear();
    for (const project of this.projects.values()) project.discardPendingPages();
    this.generation++; this.usage.clear(); this.usagePending.clear();
    for (const listener of this.#displayListeners) listener();
  }
  #authority(authorityEpoch: number, restored = false) {
    const prior = this.authorityEpoch;
    this.authorityEpoch = String(authorityEpoch);
    if (prior === undefined || (!restored && prior === this.authorityEpoch)) return;
    this.invalidate();
    const change: AuthorityReset = { generation: this.generation, authorityEpoch,
      reason: prior === this.authorityEpoch ? "reconnected" : "epoch" };
    for (const listener of this.#resets) listener(change);
  }
  observeAuthority(event: ClientEvent) {
    this.#authority(event.authorityEpoch);
    if (event.kind === "history.changed") {
      // Secondary surfaces may be mounted before a document has a project
      // context. Drop only this project's display reads, never other flights.
      const { workspaceId } = event.change;
      const isHistory = (key: string, name: string) => workspaceId ? key.startsWith(`${workspaceId}\0${name}\0`) : key.includes(`\0${name}\0`);
      const matches = (key: string) => isHistory(key, "history.list") || isHistory(key, "history.directoryIndex");
      for (const key of this.metadata.entries.keys()) if (matches(key)) this.metadata.delete(key);
      for (const key of this.pending.keys()) if (matches(key)) this.pending.delete(key);
      return;
    }
    if (event.kind === "resync.required") this.invalidate();
    if (event.kind !== "command.receipt" || event.receipt.status !== "completed") return;
    const name = event.receipt.commandName;
    if (/^(models\.presets\.list|skills\.managed\.(list|provenance)|accounts\.status(\.details)?|settings\.registry\.read|runtime\.settings\.get)$/.test(name)) return;
    const prefixes = /^(models\.|config\.|runtime\.install|accounts\.|(?:runtime\.)?settings\.)/.test(name)
      ? ["models.", "accounts.", "settings.", "agents.definitions."]
      : /^(skills\.|plugins\.)/.test(name) ? ["skills.", "mcp.", "agents.definitions.", "commands."]
      : name.startsWith("mcp.") ? ["mcp."]
      : name.startsWith("agents.definition.") ? ["agents.definitions."]
      : /^(session\.(history\.|archive|unarchive|delete|create)|core\.prompt)/.test(name)
        ? this.indexedHistory ? ["session.lease."] : ["history.list", "session.lease."]
      : [];
    if (!prefixes.length) return;
    // Multiple workspace contexts can share the same configuration files.
    const matches = (key: string) => prefixes.some(prefix => key.includes(`\0${prefix}`));
    for (const key of this.metadata.entries.keys()) if (matches(key)) this.metadata.delete(key);
    for (const key of this.pending.keys()) if (matches(key)) this.pending.delete(key);
  }
  readUsage(locale: Locale): Promise<TokenUsageReadModel> {
    const cached = this.usage.get(locale);
    if (cached && cached.expires > Date.now()) return Promise.resolve(cached.model);
    const pending = this.usagePending.get(locale);
    if (pending) return pending;
    const epoch = this.generation;
    this.retainRoot();
    const task = this.target.query("usage.get", {}).then(model => {
      if (epoch === this.generation) this.usage.set(locale, { model, expires: Date.now() + USAGE_TTL_MS });
      return model;
    }).finally(() => {
      if (this.usagePending.get(locale) === task) this.usagePending.delete(locale);
      this.releaseRoot();
    });
    this.usagePending.set(locale, task);
    return task;
  }
  trim() {
    this.metadata.prune(); this.pages.prune();
    const inactive = [...this.projects.values()].filter(project => project.users === 0).sort((a, b) => a.used - b.used);
    for (const project of inactive) if (inactive.indexOf(project) < inactive.length - 4 || Date.now() - project.used > 300_000) {
      project.dispose(); this.projects.delete(project.workspaceId);
    }
  }
}

export function acquireProjectReads(target: StudioClient, workspaceId: WorkspaceId): { reads: ProjectReads; release: () => void } {
  const owner = connectionReads(target);
  let reads = owner.projects.get(workspaceId);
  if (!reads) { reads = new ProjectReads(owner, workspaceId); owner.projects.set(workspaceId, reads); }
  reads.retain(); owner.trim();
  return { reads, release: () => reads!.release() };
}

export class ProjectReads {
  users = 0;
  used = Date.now();
  #client: Promise<StudioClient> | undefined;
  #off: (() => void) | undefined;
  #closeTimer: ReturnType<typeof setTimeout> | undefined;
  #expiryTimer: ReturnType<typeof setTimeout> | undefined;
  #warm: AbortController | undefined;
  #pageFlights = new Map<SessionId, { readers: number }>();
  get pendingPageCount(): number { return this.#pageFlights.size; }
  constructor(readonly owner: ConnectionReads, readonly workspaceId: WorkspaceId) {}
  retain(): void {
    this.users++; this.used = Date.now(); clearTimeout(this.#closeTimer); clearTimeout(this.#expiryTimer);
    this.owner.retainRoot();
  }
  release(): void {
    this.users--; this.used = Date.now();
    if (this.users) return;
    this.#warm?.abort(); this.#warm = undefined;
    this.owner.releaseRoot();
    this.#closeTimer = setTimeout(() => this.#close(), 30_000);
    this.#expiryTimer = setTimeout(() => this.owner.trim(), 300_001);
    this.owner.trim();
  }
  #close(): void {
    this.#off?.(); this.#off = undefined;
    const client = this.#client; this.#client = undefined;
    if (client) void client.then(value => value.close()).catch(() => {});
  }
  dispose(): void {
    clearTimeout(this.#closeTimer); clearTimeout(this.#expiryTimer); this.#warm?.abort(); this.#close();
    this.discardPendingPages();
    this.owner.epoch++;
    for (const key of this.owner.metadata.entries.keys()) if (key.startsWith(`${this.workspaceId}\0`)) this.owner.metadata.delete(key);
    for (const key of this.owner.pages.entries.keys()) if (key.startsWith(`${this.workspaceId}\0`)) this.owner.pages.delete(key);
  }
  async client(): Promise<StudioClient> {
    if (this.#client) return this.#client;
    const opening = this.owner.target.openContext!({ workspaceId: this.workspaceId }).then(async client => {
      if (this.#client !== opening) {
        await client.close();
        throw new Error("Project context was closed while opening");
      }
      this.#off = client.subscribe({ scope: "all" }, event => this.observe(event));
      return client;
    }).catch(error => { if (this.#client === opening) this.#client = undefined; throw error; });
    this.#client = opening;
    return opening;
  }
  observe(event: ClientEvent, targetSessionId?: SessionId): void {
    this.owner.observeAuthority(event);
    if (event.kind === "git.repository.changed" && event.repository.workspaceId === this.workspaceId) this.invalidate("git.");
    if (event.kind === "conversation.outbox.changed" && event.entry.workspaceId === this.workspaceId &&
        event.entry.phase === "submitted" && event.entry.sessionId) {
      this.invalidatePage(event.entry.sessionId);
      if (!this.owner.indexedHistory) this.invalidate("history.list");
    }
    if (event.kind === "snapshot" && !this.owner.indexedHistory) {
      const sessionId = String(event.snapshot.sessionId);
      const nextTitle = event.snapshot.sessionTitle?.trim() || undefined;
      const hadSession = this.owner.sessionTitles.has(sessionId);
      const previousTitle = this.owner.sessionTitles.get(sessionId);
      this.owner.sessionTitles.set(sessionId, nextTitle);
      if (nextTitle !== previousTitle || (!hadSession && event.snapshot.isStreaming)) {
        this.invalidate("history.list");
      }
    }
    if (
      event.kind === "conversation.changed"
      && event.update.kind === "conversation.message.started"
      && event.update.role === "user"
      && !this.owner.indexedHistory
    ) {
      this.invalidate("history.list");
    }
    if (event.kind === "command.receipt" && event.receipt.status === "completed") {
      const name = event.receipt.commandName;
      if (name !== "session.titles.inspect" && /^(session\.|timeTravel\.|core\.prompt)/.test(name)) {
        if (!this.owner.indexedHistory) this.invalidate("history.list");
        const result = event.receipt.result as { sessionId?: SessionId } | undefined;
        if (targetSessionId) this.invalidatePage(targetSessionId);
        if (result?.sessionId) this.invalidatePage(result.sessionId);
      }
      if (/^(git\.|github\.|workspace\.)/.test(name)) { this.invalidate("git."); this.invalidate("workspace.fileTree"); this.invalidate("projects.list"); }
    }
  }
  invalidatePage(sessionId: SessionId): void {
    this.#pageFlights.delete(sessionId);
    this.owner.pages.delete(`${this.workspaceId}\0${sessionId}`);
  }
  discardPendingPages(): void { this.#pageFlights.clear(); }
  /** An unrelated history or Git refresh must not discard an archive first page. */
  async readFirstPage(sessionId: SessionId, read: () => Promise<ConversationTranscriptReadPage>): Promise<ConversationTranscriptReadPage> {
    const flight = this.#pageFlights.get(sessionId) ?? { readers: 0 };
    this.#pageFlights.set(sessionId, flight);
    flight.readers++;
    try {
      const page = await read();
      return this.#pageFlights.get(sessionId) === flight ? this.savePage(page) : page;
    } finally {
      if (--flight.readers === 0 && this.#pageFlights.get(sessionId) === flight) this.#pageFlights.delete(sessionId);
    }
  }
  invalidate(prefix: string): void {
    this.owner.epoch++;
    for (const key of this.owner.metadata.entries.keys()) if (key.startsWith(`${this.workspaceId}\0${prefix}`)) this.owner.metadata.delete(key);
    for (const key of this.owner.pending.keys()) if (key.startsWith(`${this.workspaceId}\0${prefix}`)) this.owner.pending.delete(key);
  }
  async read<K extends QueryName>(name: K, input: QueryInput<K>, background = false): Promise<QueryResult<K>> {
    const locale = name === "skills.get" || name === "history.list" ? activeLanguage() : undefined;
    const key = `${this.workspaceId}\0${name}\0${JSON.stringify([locale, input])}`, epoch = this.owner.epoch;
    const cached = this.owner.metadata.get(key);
    if (cached !== undefined) { sessionSwitchPerformance.mark("project.cache.hit"); return cached as QueryResult<K>; }
    const pending = this.owner.pending.get(key);
    if (pending) return pending as Promise<QueryResult<K>>;
    if (!background) this.owner.foreground++;
    const task = this.client().then(client => client.query(name, input)).then(result => {
      if (epoch === this.owner.epoch && this.owner.pending.get(key) === task) this.owner.metadata.set(key, result, metadataTtl[name] ?? 3_000);
      return result;
    }).finally(() => {
      if (!background) this.owner.foreground--;
      if (this.owner.pending.get(key) === task) this.owner.pending.delete(key);
    });
    this.owner.pending.set(key, task); return task;
  }
  /** Scheduling only. Checking a selection must not retain a page or renew its timer. */
  hasPage(sessionId: SessionId): boolean {
    const entry = this.owner.pages.entries.get(`${this.workspaceId}\0${sessionId}`);
    return !!entry && entry.expires > Date.now() && entry.value.items.length > 0;
  }
  page(sessionId: SessionId, revision?: string): ConversationTranscriptReadPage | undefined {
    const page = this.owner.pages.get(`${this.workspaceId}\0${sessionId}`, TRANSCRIPT_PAGE_TTL_MS);
    return page && (!revision || page.transcriptRevision === revision) ? page : undefined;
  }
  savePage(page: ConversationTranscriptReadPage): ConversationTranscriptReadPage {
    const key = `${this.workspaceId}\0${page.sessionId}`, previous = this.owner.pages.get(key, TRANSCRIPT_PAGE_TTL_MS);
    if (previous && previous.transcriptRevision !== undefined && previous.transcriptRevision === page.transcriptRevision && previous.headCursor === page.headCursor && previous.olderCursor === page.olderCursor && previous.items.length === page.items.length) {
      return previous;
    }
    // Full-page reconciliation only; streaming deltas never compare full pages.
    const byId = new Map(previous?.items.map(item => [item.itemId, item]));
    const shared = { ...page, items: page.items.map(item => {
      const old = byId.get(item.itemId); return old && deepValueEqual(old, item) ? old : item;
    }) };
    this.owner.pages.set(key, shared, TRANSCRIPT_PAGE_TTL_MS); return shared;
  }
  warm(current?: SessionId): void {
    this.#warm?.abort();
    const controller = new AbortController(); this.#warm = controller;
    const signal = controller.signal;
    let lastInput = performance.now();
    const input = () => { lastInput = performance.now(); };
    for (const name of ["pointerdown", "keydown", "wheel"]) window.addEventListener(name, input, { passive: true, signal });
    const wait = (ms: number) => new Promise<void>(resolve => {
      const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
      const timer = setTimeout(done, ms); signal.addEventListener("abort", done, { once: true });
    });
    const idle = async () => {
      while (!signal.aborted && (this.owner.foreground > 0 || performance.now() - lastInput < 500 || document.visibilityState === "hidden")) await wait(250);
      return !signal.aborted && this.users > 0;
    };
    this.owner.background = this.owner.background.catch(() => {}).then(async () => {
      if (signal.aborted) return;
      await wait(2000);
      if (!await idle()) return;
      if (this.workspaceId !== CHAT_WORKSPACE_ID) await this.read("skills.get", {}, true).catch(() => {});
      if (!await idle()) return;
      const sessionIds = this.owner.indexedHistory
        ? (await this.read("history.directoryIndex", { workspaceId: this.workspaceId, limit: WARM_HISTORY_SCAN_LIMIT, status: "active" }, true)).entries.map(row => row.sessionId)
        : (await this.read("history.list", { workspaceId: this.workspaceId, limit: WARM_HISTORY_SCAN_LIMIT, status: "active" }, true)).entries.flatMap(row => row.sessionId ? [row.sessionId] : []);
      if (!await idle()) return;
      if (this.workspaceId !== CHAT_WORKSPACE_ID) await this.read("git.repository.summary", { workspaceId: this.workspaceId }, true).catch(() => {});
      if (!this.owner.prefetchSupported) return;
      let warmed = 0;
      for (const sessionId of sessionIds.slice(0, WARM_HISTORY_SCAN_LIMIT)) {
        if (sessionId === current || warmed === WARM_SESSION_BUDGET) continue;
        if (this.page(sessionId)) { warmed++; continue; }
        if (!await idle()) return;
        try {
          const epoch = this.owner.epoch;
          const result = await (await this.client()).query("session.transcript.prefetch", { sessionId });
          if (signal.aborted || epoch !== this.owner.epoch) return;
          if (result.status === "ready") { this.savePage(result.page); warmed++; }
        } catch (error) {
          if (["INVALID_ARGUMENT", "CAPABILITY_UNAVAILABLE"].includes((error as { code?: string }).code ?? "")) { this.owner.prefetchSupported = false; return; }
        }
      }
    }).catch(() => {}).finally(() => controller.abort());
  }
}
