import type { StudioClientImpl } from "@omp-studio/client";
import type {
  ClientBootstrap, ClientError, ClientEvent, HistoryCatalogChange, OutboxEntry, PublicAuthorityIdentity,
  ResidentSessionRow, SessionHistoryBranchSummary, SessionHistoryEntry, SessionId, StudioClient, Unsubscribe, WorkspaceId,
} from "@omp-studio/client-contract";
import type { ComposerDraftBook } from "../../composer/draftStore";
import type { Outbox } from "../../composer/outbox";
import { sanitizeDraftSnapshot } from "../../composer/draftSanitize";
import { onAuthorityReset } from "../../conversationWorkspace/projectReads";
import type { Locale } from "../../i18n";
import { ForkTreeMemory } from "../forkTree";
import { provisionalThreadTitle } from "../sessionTitle";
import { CompletedTracker } from "./completedTracker";
import { RowIdentityRegistry, sessionKey, type DirectoryDraft } from "./identity";
import { ProjectDirectoryStore } from "./projectStore";
import type {
  DirectoryCapabilities, DirectoryCatalog, DirectoryEntry, DirectoryProject, SessionScopeKey, TargetId,
} from "./types";

export type DirectoryClient = StudioClient & Partial<Pick<StudioClientImpl, "currentBootstrap" | "getState" | "onState" | "onEventsReady">>;

interface Connection {
  readonly client: DirectoryClient;
  readonly boot: ClientBootstrap;
  readonly generation: number;
}

function sameAuthority(a: PublicAuthorityIdentity, b: PublicAuthorityIdentity) {
  return a.authorityId === b.authorityId && a.authorityEpoch === b.authorityEpoch;
}

async function legacyCatalog(client: StudioClient, workspaceId: WorkspaceId, revision: number, signal: AbortSignal): Promise<DirectoryCatalog> {
  const entries: DirectoryEntry[] = [];
  const historyOnly: SessionHistoryEntry[] = [];
  const legacyEntries = new Map<string, SessionHistoryEntry>();
  const details = new Map<SessionId, readonly SessionHistoryBranchSummary[]>();
  let offset = 0;
  do {
    const page = await client.query("history.list", { workspaceId, status: "active", limit: 200, offset }, signal);
    signal.throwIfAborted();
    for (const row of page.entries) {
      legacyEntries.set(row.historyId, row);
      const { sessionId, branches, pinned, ...entry } = row;
      if (!sessionId) { historyOnly.push(row); continue; }
      const local = branches?.filter(branch => branch.leafId && (!branch.sessionId || branch.sessionId === sessionId)) ?? [];
      if (local.length > 1) details.set(sessionId, local);
      entries.push({ ...entry, sessionId, pinned: !!pinned, localBranchCount: local.length > 1 ? local.length : 0 });
    }
    offset += page.entries.length;
    if (!page.entries.length || offset >= page.total) break;
  } while (true);
  return { entries, historyOnly, legacyEntries, details, workspaceRevision: revision, detailsRevision: revision };
}

async function readCatalog(connection: Connection, workspaceId: WorkspaceId, request: number, signal: AbortSignal): Promise<DirectoryCatalog | undefined> {
  const { client, boot } = connection;
  if (!boot.historyDirectory) return legacyCatalog(client, workspaceId, request, signal);
  const first = await client.query("history.directoryIndex", { workspaceId, status: "active" }, signal);
  if (signal.aborted || !sameAuthority(first, boot.authority) || first.workspaceId !== workspaceId) return;
  const { snapshotId, workspaceRevision, detailsRevision } = first;
  const entries = [...first.entries, ...first.extraEntries];
  let cursor = first.nextCursor;
  while (cursor) {
    const page = await client.query("history.directoryIndex", { workspaceId, status: "active", snapshotId: snapshotId!, cursor }, signal);
    if (signal.aborted || !sameAuthority(page, boot.authority) || page.workspaceId !== workspaceId
      || (page.snapshotId !== undefined && page.snapshotId !== snapshotId)
      || page.workspaceRevision !== workspaceRevision || page.detailsRevision !== detailsRevision) return;
    entries.push(...page.entries);
    cursor = page.nextCursor;
  }
  return { workspaceRevision, detailsRevision, entries };
}

function backoff(attempt: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, 100 * 2 ** attempt);
    signal.addEventListener("abort", done, { once: true });
  });
}

type Dirty = { force: boolean; workspace: number; details: number; ids?: ReadonlySet<SessionId> };

/** One reader per project per connection. Disposing it invalidates every outstanding continuation. */
class ProjectReader {
  private readonly lifetime = new AbortController();
  private requestGeneration = 0;
  private pending: Dirty | undefined;
  private flight: Promise<void> | undefined;
  private detailsRevision = -1;
  private readonly loadedPaths = new Set<SessionId>();
  private readonly pathReads = new Map<SessionId, Promise<void>>();
  private readonly unsubscribe: Unsubscribe;
  workspaceRevision = -1;

  constructor(
    private readonly store: ProjectDirectoryStore,
    private readonly connection: Connection,
    private readonly identities: RowIdentityRegistry,
    private readonly now: () => number,
    private readonly isCurrent: () => boolean,
  ) {
    this.unsubscribe = store.subscribe(() => this.loadVisiblePaths());
  }

  /** Two high-water marks cover a full index read. Contiguous session hints
   * also let other expanded paths keep their cached detail pages. */
  reconcile(change?: HistoryCatalogChange): Promise<void> {
    const workspace = change?.workspaceRevision ?? -1;
    const details = change?.detailsRevision ?? -1;
    const force = !change?.workspaceId || (workspace < 0 && details < 0);
    if (!force && workspace <= this.workspaceRevision && details <= this.detailsRevision) return Promise.resolve();
    const covered = Math.max(this.detailsRevision, this.pending?.details ?? -1);
    const targeted = !force && change?.sessionIds?.length && details <= covered + 1 && (!this.pending || this.pending.ids);
    this.pending = {
      force: force || !!this.pending?.force,
      workspace: Math.max(workspace, this.pending?.workspace ?? -1),
      details: Math.max(details, this.pending?.details ?? -1),
      ...(targeted && { ids: new Set([...(this.pending?.ids ?? []), ...change.sessionIds!]) }),
    };
    if (!this.flight) {
      this.flight = Promise.resolve().then(() => this.drain()).finally(() => {
        this.flight = undefined;
        if (this.pending && this.isCurrent()) void this.reconcile();
      });
    }
    return this.flight;
  }

  private async drain() {
    const { signal } = this.lifetime;
    const workspaceId = this.store.workspaceId;
    while (this.pending && !signal.aborted && this.isCurrent()) {
      const dirty = this.pending;
      this.pending = undefined;
      if (!dirty.force && this.workspaceRevision >= 0 && dirty.workspace <= this.workspaceRevision) {
        if (dirty.details > this.detailsRevision) {
          this.invalidateDetails(dirty.details, dirty.ids);
          this.loadVisiblePaths();
        }
        continue;
      }
      for (let attempt = 0; attempt <= 2; attempt++) {
        const request = ++this.requestGeneration;
        const started = this.now();
        try {
          const result = await readCatalog(this.connection, workspaceId, request, signal);
          if (!result || signal.aborted || !this.isCurrent() || request !== this.requestGeneration) return;
          const { workspaceRevision, detailsRevision } = result;
          if (workspaceRevision < this.workspaceRevision || detailsRevision < this.detailsRevision) break;
          const changed = workspaceRevision > this.workspaceRevision;
          this.workspaceRevision = workspaceRevision;
          if (detailsRevision > this.detailsRevision) {
            this.invalidateDetails(detailsRevision, detailsRevision === dirty.details ? dirty.ids : undefined);
          }
          if (changed || this.identities.awaiting.due(started).has(workspaceId)) {
            this.store.replaceCatalog(result, started);
          } else this.store.setFailed(false);
          this.loadVisiblePaths();
          break;
        } catch (error) {
          if (signal.aborted || !this.isCurrent()) return;
          if ((error as ClientError).code !== "CURSOR_STALE" || attempt === 2) {
            this.store.setFailed(true);
            break;
          }
          await backoff(attempt, signal);
          if (signal.aborted) return;
        }
      }
    }
  }

  private invalidateDetails(revision: number, affected?: ReadonlySet<SessionId>) {
    this.detailsRevision = revision;
    if (affected) for (const id of affected) this.loadedPaths.delete(id);
    else this.loadedPaths.clear();
    this.pathReads.clear();
  }

  private loadVisiblePaths() {
    if (!this.connection.boot.historyDirectory || this.detailsRevision < 0 || !this.isCurrent()) return;
    for (const session of this.store.requestedDetails) {
      if (this.loadedPaths.has(session) || this.pathReads.has(session)) continue;
      const task = this.readPaths(session, this.detailsRevision).finally(() => {
        if (this.pathReads.get(session) === task) this.pathReads.delete(session);
      });
      this.pathReads.set(session, task);
    }
  }

  private async readPaths(id: SessionId, revision: number) {
    const workspaceId = this.store.workspaceId;
    const { signal } = this.lifetime;
    const branches: SessionHistoryBranchSummary[] = [];
    let cursor: string | undefined;
    try {
      do {
        const page = await this.connection.client.query("history.directoryDetails", {
          workspaceId, sessionIds: [id], ...(cursor && { branchCursor: cursor }),
        }, signal);
        if (signal.aborted || !this.isCurrent() || this.detailsRevision !== revision || page.workspaceId !== workspaceId) return;
        if (page.detailsRevision !== revision) {
          if (page.detailsRevision > revision) {
            this.invalidateDetails(page.detailsRevision);
            this.loadVisiblePaths();
          }
          return;
        }
        const row = page.rows.find(item => item.sessionId === id);
        if (row) branches.push(...row.branches);
        cursor = row?.nextBranchCursor;
      } while (cursor);
      this.loadedPaths.add(id);
      this.store.setDetails(id, branches);
    } catch {
      // Leave any displayed paths intact. Reopening or reconciling retries the read.
    }
  }

  dispose() {
    this.requestGeneration++;
    this.lifetime.abort();
    this.unsubscribe();
    this.pending = undefined;
    this.pathReads.clear();
    this.loadedPaths.clear();
  }
}

export interface TargetOptions {
  readonly targetKind?: "local" | "ssh" | "wsl";
  readonly language: Locale;
  readonly now?: () => number;
  readonly batch?: (update: () => void) => void;
  readonly memory?: ForkTreeMemory;
  readonly book?: ComposerDraftBook;
  readonly outbox?: Pick<Outbox, "subscribe" | "read">;
  /** A known legacy Runtime may be served by a newer Host. */
  readonly supportsTurnOutcome?: boolean;
}

export class TargetDirectoryController {
  readonly identities: RowIdentityRegistry;
  readonly completed: CompletedTracker;
  readonly memory: ForkTreeMemory;
  private readonly stores = new Map<WorkspaceId, ProjectDirectoryStore>();
  private readonly readers = new Map<WorkspaceId, ProjectReader>();
  private readonly now: () => number;
  private targetKind: "local" | "ssh" | "wsl";
  private language: Locale;
  private target: DirectoryClient | undefined;
  private connection: Connection | undefined;
  private generation = 0;
  private inventoryGeneration = -1;
  private globalRevision = -1;
  private readonly watchers: Unsubscribe[] = [];
  private readonly sessionSubscriptions: Unsubscribe[] = [];
  private readonly localSubscriptions: Unsubscribe[] = [];
  private readonly draftsReady?: Promise<void>;
  private residents = new Map<WorkspaceId, ResidentSessionRow[]>();
  private draftSessions = new Map<WorkspaceId, Set<SessionId>>();
  private focused: SessionScopeKey | undefined;
  private connecting: Promise<void> | undefined;
  private disposed = false;

  constructor(readonly targetId: TargetId, private readonly options: TargetOptions) {
    this.now = options.now ?? Date.now;
    this.targetKind = targetId === null ? "local" : options.targetKind ?? "ssh";
    this.language = options.language;
    this.memory = options.memory ?? new ForkTreeMemory(false);
    this.identities = new RowIdentityRegistry(targetId, this.now, (ws, key) => this.stores.get(ws)?.isVisible(key) ?? false);
    this.completed = new CompletedTracker(targetId, this.now);
    if (options.book) this.draftsReady = this.bindBook(options.book);
    if (options.outbox) this.localSubscriptions.push(this.bindOutbox(options.outbox));
  }

  get connectionGeneration() { return this.generation; }
  get connected() { return !!this.connection; }
  get supportsDirectory() { return !!this.connection?.boot.historyDirectory; }
  get client() { return this.connection?.client; }
  getProject(workspaceId: WorkspaceId) { return this.stores.get(workspaceId); }
  /** A copied session ID is ambiguous until its owning workspace is known. */
  findWorkspace(id: SessionId, preferred?: WorkspaceId) {
    if (preferred && this.stores.get(preferred)?.getEntry(id)) return preferred;
    let found: WorkspaceId | undefined;
    for (const [workspaceId, store] of this.stores) if (store.getEntry(id)) {
      if (found) return undefined;
      found = workspaceId;
    }
    return found;
  }
  get projects(): ReadonlyMap<WorkspaceId, ProjectDirectoryStore> { return this.stores; }

  restoreCached(store: ProjectDirectoryStore, catalog: DirectoryCatalog) {
    store.replaceCatalog(catalog, this.now());
    store.setCapabilities(this.capabilities(true));
  }

  private capabilities(cached: boolean): DirectoryCapabilities {
    const boot = this.connection?.boot;
    return {
      source: "real", generation: this.generation,
      connection: boot ? "connected" : cached ? "offline-cached" : "offline-empty",
      ...(boot && { surface: boot.surface, manifest: boot.capabilityManifest }),
      localFiles: this.targetKind !== "ssh" && !!boot?.surface.fileReveal,
    };
  }

  setTargetKind(kind: "local" | "ssh" | "wsl") {
    const next = this.targetId === null ? "local" : kind;
    if (this.targetKind === next) return;
    this.targetKind = next;
    for (const store of this.stores.values()) store.setCapabilities(this.capabilities(store.hasCatalog));
  }

  project(input: Omit<DirectoryProject, "targetId">) {
    const project = { ...input, targetId: this.targetId };
    const { workspaceId } = project;
    let store = this.stores.get(workspaceId);
    if (!store) {
      store = new ProjectDirectoryStore(project, {
        memory: this.memory, identities: this.identities, language: this.language,
        capabilities: this.capabilities(false), completed: id => this.completed.has(workspaceId, id),
      });
      this.stores.set(workspaceId, store);
      store.setResidents(this.residents.get(workspaceId) ?? []);
      store.setDraftSessions(this.draftSessions.get(workspaceId) ?? new Set());
    } else store.updateProject(project);
    if (project.unavailable) this.stopReader(workspaceId);
    else if (this.connection && !this.readers.has(workspaceId)) void this.startReader(store, this.connection);
    return store;
  }

  removeProject(workspaceId: WorkspaceId) {
    this.stopReader(workspaceId);
    this.stores.get(workspaceId)?.dispose();
    this.stores.delete(workspaceId);
  }

  setLanguage(language: Locale) {
    this.language = language;
    for (const store of this.stores.values()) store.setLanguage(language);
  }

  private startReader(store: ProjectDirectoryStore, connection: Connection) {
    const reader: ProjectReader = new ProjectReader(store, connection, this.identities, this.now,
      () => connection.generation === this.generation && this.readers.get(store.workspaceId) === reader);
    this.readers.set(store.workspaceId, reader);
    return reader.reconcile();
  }

  private stopReader(workspaceId: WorkspaceId) {
    this.readers.get(workspaceId)?.dispose();
    this.readers.delete(workspaceId);
  }

  reconcile(workspaceId: WorkspaceId) {
    return this.readers.get(workspaceId)?.reconcile() ?? Promise.resolve();
  }

  connect(client: DirectoryClient, generation = 0): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (client === this.target && generation === this.inventoryGeneration && (this.connection || this.connecting)) {
      return this.connecting ?? Promise.resolve();
    }
    this.unwatch();
    this.target = client;
    this.inventoryGeneration = generation;
    this.watchers.push(onAuthorityReset(client, change => {
      const baseline = client.currentBootstrap?.();
      if (client === this.target && baseline?.authority.authorityEpoch === change.authorityEpoch) void this.restart(client);
    }));
    const offState = client.onState?.(({ connection }) => {
      if (client !== this.target) return;
      if (connection.resyncRequired || connection.phase === "closed") {
        if (this.connection || this.connecting) this.invalidate();
      } else if (this.connection && connection.authorityId !== this.connection.boot.authority.authorityId) {
        void this.restart(client);
      }
    });
    if (offState) this.watchers.push(offState);
    return this.restart(client);
  }

  private restart(client: DirectoryClient): Promise<void> {
    this.invalidate(false);
    const generation = this.generation;
    const run = this.initialize(client, generation).catch(() => {
      if (generation === this.generation) this.invalidate();
    }).finally(() => {
      if (this.connecting === run) this.connecting = undefined;
    });
    this.connecting = run;
    return run;
  }

  private async initialize(client: DirectoryClient, generation: number) {
    const boot = client.currentBootstrap?.() ?? await client.bootstrap();
    if (generation !== this.generation || this.disposed) return;
    const connection = this.connection = { boot, client, generation };
    let changed: Set<string> | undefined = boot.conversationSubmit && !this.options.outbox ? new Set() : undefined;
    this.sessionSubscriptions.push(client.subscribe({ scope: "all" }, event => {
      if (this.connection !== connection || event.authorityEpoch !== boot.authority.authorityEpoch) return;
      if (event.kind === "conversation.outbox.changed") changed?.add(event.entry.id);
      this.handleEvent(event);
    }));
    const offReady = client.onEventsReady?.(() => {
      if (this.connection === connection) for (const reader of this.readers.values()) void reader.reconcile();
    });
    if (offReady) this.sessionSubscriptions.push(offReady);
    const residentModel = client.getState?.().entities.residents ?? boot.residents;
    this.setResidents(residentModel?.residents ?? []);
    const initial: Promise<void>[] = [];
    for (const store of this.stores.values()) {
      store.setCapabilities(this.capabilities(store.hasCatalog));
      if (!store.getSnapshot().headerRow.project.unavailable) initial.push(this.startReader(store, connection));
    }
    if (changed) {
      // The journal also contains historical terminal receipts. Only an
      // outstanding local copy needs to re-enter the handoff on startup.
      const read = new AbortController();
      this.sessionSubscriptions.push(() => read.abort());
      void Promise.all([client.query("conversation.outbox.get", {}, read.signal), this.draftsReady]).then(([entries]) => {
        if (this.connection !== connection) return;
        for (const entry of entries) {
          if (changed?.has(entry.id)) continue;
          if ((entry.phase === "submitted" || entry.phase === "cancelled" || entry.phase === "removed")
            && !this.options.book?.getRecord(entry.id) && !this.identities.hasSubmission(entry.id)) continue;
          this.observeHostDelivery(entry);
        }
      }).catch(() => {}).finally(() => { changed = undefined; });
    }
    await Promise.all(initial);
  }

  private handleEvent(event: ClientEvent) {
    switch (event.kind) {
      case "history.changed": {
        const change = event.change;
        if (change.workspaceId) void this.readers.get(change.workspaceId)?.reconcile(change);
        else if (change.globalRevision > this.globalRevision) {
          this.globalRevision = change.globalRevision;
          for (const reader of this.readers.values()) void reader.reconcile();
        }
        break;
      }
      case "residents.changed":
        this.setResidents(event.residents.residents);
        break;
      case "conversation.outbox.changed":
        this.observeHostDelivery(event.entry);
        break;
      case "command.receipt":
        if (event.receipt.status === "completed"
          && (event.receipt.commandName === "conversation.submit" || event.receipt.commandName === "conversation.outbox.control")) {
          this.observeHostDelivery(event.receipt.result as OutboxEntry);
        }
        break;
      case "resync.required":
        this.invalidate();
        break;
    }
  }

  private observeHostDelivery(entry: OutboxEntry) {
    // Match Outbox's recovery semantics: an old positional acknowledgement
    // cannot confirm this particular protected copy.
    const uncertain = entry.phase === "submitted" && (!this.connection?.boot.conversationReconcile || !entry.itemId)
      && !!this.options.book?.getRecord(entry.id)?.submission;
    this.observeOutbox(uncertain ? { ...entry, phase: "unknown" } : entry);
  }

  private invalidate(offline = true) {
    this.generation++;
    this.globalRevision = -1;
    this.connection = undefined;
    this.connecting = undefined;
    for (const off of this.sessionSubscriptions.splice(0)) off();
    for (const id of this.readers.keys()) this.stopReader(id);
    this.completed.resetConnection();
    this.identities.resetConnection();
    if (offline) for (const store of this.stores.values()) store.setCapabilities(this.capabilities(store.hasCatalog));
  }

  private unwatch() {
    for (const off of this.watchers.splice(0)) off();
    this.target = undefined;
  }

  disconnect() {
    if (!this.target) return;
    this.unwatch();
    this.invalidate();
  }

  private bindBook(book: ComposerDraftBook) {
    let queued = false;
    let hydrated = false;
    let protectedIds = new Set<string>();
    const sync = () => {
      queued = false;
      if (this.disposed) return;
      // A target may have no mounted composer yet. The protected copy is
      // synchronous, while the first Host progress push can be an SSH RTT away.
      if (!this.options.outbox) {
        const copies = book.pendingSubmissions();
        const current = new Set(copies.map(copy => copy.key));
        for (const copy of copies) {
          if (protectedIds.has(copy.key) || this.identities.hasSubmission(copy.key)) continue;
          const { workspaceId, draftId, sessionId } = copy.submission!;
          const bound = sessionId ?? (copy.promptSessionId !== draftId ? copy.promptSessionId as SessionId : undefined);
          this.observeOutbox({
            id: copy.key, workspaceId: (copy.workspaceId as WorkspaceId | undefined) ?? workspaceId,
            ...(draftId && { draftId }), ...(bound && { sessionId: bound }), phase: hydrated ? "queued" : "unknown",
          }, provisionalThreadTitle(sanitizeDraftSnapshot(copy.snapshot)), copy.updatedAt);
        }
        for (const id of protectedIds) if (!current.has(id)) this.withdraw(id);
        protectedIds = current;
        hydrated = book.hydrated;
      }
      const presence = new Map<WorkspaceId, Set<SessionId>>();
      const owners = book.getPresenceSnapshot();
      for (const key of owners) {
        const record = book.getRecord(key);
        if (!record?.workspaceId || record.kind === "pending-prompt") continue;
        const id = record.kind === "session" ? key : record.boundSessionId;
        if (!id) continue;
        const workspace = record.workspaceId as WorkspaceId;
        const ids = presence.get(workspace) ?? new Set();
        ids.add(id as SessionId);
        presence.set(workspace, ids);
      }
      for (const workspace of new Set([...this.draftSessions.keys(), ...presence.keys()])) {
        this.stores.get(workspace)?.setDraftSessions(presence.get(workspace) ?? new Set());
      }
      this.draftSessions = presence;
      // A pending-prompt recovery copy is not an editable draft after cancellation.
      this.setDrafts(book.getNewChatsSnapshot().filter(row => owners.has(row.key) && book.getRecord(row.key)?.kind === "new-chat"));
    };
    // Outbox.#finish deletes the recovery copy synchronously, sometimes before
    // our event listener receives the same acknowledgement. Read the book last.
    const schedule = () => { if (!queued) { queued = true; queueMicrotask(sync); } };
    this.localSubscriptions.push(book.subscribeNewChats(schedule), book.subscribePresence(schedule));
    sync();
    return book.hydrateMetadata(this.language === "zh").then(schedule);
  }

  bindOutbox(outbox: Pick<Outbox, "subscribe" | "read">): Unsubscribe {
    let previous = new Map<string, ReturnType<Outbox["read"]>[number]>();
    const sync = () => {
      const current = new Map(outbox.read().map(item => [item.entry.id, item]));
      for (const [id, item] of current) {
        if (item === previous.get(id)) continue;
        if (item.returned && item.entry.phase === "failed") this.withdraw(id);
        else this.observeOutbox(item.entry, item.snapshot && provisionalThreadTitle(sanitizeDraftSnapshot(item.snapshot)));
      }
      for (const id of previous.keys()) if (!current.has(id)) {
        queueMicrotask(() => { if (!this.disposed && !previous.has(id)) this.withdraw(id); });
      }
      previous = current;
    };
    sync();
    return outbox.subscribe(sync);
  }

  private publishChanges(changed: Set<WorkspaceId>) {
    const update = () => { for (const workspace of changed) this.stores.get(workspace)?.refresh(); };
    if (changed.size > 1 && this.options.batch) this.options.batch(update);
    else update();
  }

  setDrafts(rows: readonly DirectoryDraft[]) {
    this.publishChanges(this.identities.syncDrafts(rows));
  }

  private withdraw(id: string) {
    if (!this.identities.hasSubmission(id)) return;
    this.publishChanges(this.identities.withdraw(id));
  }

  observeOutbox(entry: OutboxEntry, fallbackTitle?: string, draftTime?: number) {
    const changed = this.identities.observe(entry, fallbackTitle, draftTime);
    const confirmed = changed.size > 0 && entry.phase === "submitted";
    if (entry.phase === "submitted" && entry.sessionId && fallbackTitle
      && this.identities.rememberSubmittedTitle(entry.workspaceId, entry.sessionId, fallbackTitle)) changed.add(entry.workspaceId);
    if (entry.sessionId && changed.size && entry.phase !== "cancelled" && entry.phase !== "removed") {
      this.completed.markViewed(entry.workspaceId, entry.sessionId);
    }
    this.publishChanges(changed);
    if (confirmed && !this.connection?.boot.historyDirectory) void this.reconcile(entry.workspaceId);
  }

  setResidents(rows: readonly ResidentSessionRow[]) {
    if (!this.connection) return;
    const modern = !!this.connection.boot.historyDirectory && this.options.supportsTurnOutcome !== false;
    const changed = this.completed.observe(rows, modern, this.focused);
    const next = new Map<WorkspaceId, ResidentSessionRow[]>();
    for (const row of rows) {
      const group = next.get(row.workspaceId) ?? [];
      group.push(row);
      next.set(row.workspaceId, group);
    }
    for (const workspace of new Set([...this.residents.keys(), ...next.keys()])) {
      const group = next.get(workspace) ?? [];
      this.stores.get(workspace)?.setResidents(group, changed.has(workspace));
      if (!this.connection.boot.historyDirectory && this.residents.get(workspace)?.some(previous =>
        previous.phase !== "idle" && group.find(row => row.sessionId === previous.sessionId)?.phase === "idle")) {
        void this.reconcile(workspace);
      }
    }
    this.residents = next;
  }

  setFocused(workspaceId?: WorkspaceId, sessionId?: SessionId) {
    this.focused = workspaceId && sessionId ? sessionKey(this.targetId, workspaceId, sessionId) : undefined;
    if (workspaceId && sessionId) this.markViewed(workspaceId, sessionId);
  }

  markViewed(workspaceId: WorkspaceId, id: SessionId) {
    if (this.completed.markViewed(workspaceId, id)) this.stores.get(workspaceId)?.clearReadBadges();
  }

  tombstone(workspaceId: WorkspaceId, id: SessionId) {
    const store = this.stores.get(workspaceId);
    this.completed.forget(workspaceId, id);
    this.identities.tombstone(workspaceId, id, this.readers.get(workspaceId)?.workspaceRevision ?? 0);
    store?.setArchiving(id, false);
    store?.refresh();
  }

  restore(workspaceId: WorkspaceId, id: SessionId) {
    this.identities.restore(workspaceId, id);
    this.stores.get(workspaceId)?.refresh();
    return this.reconcile(workspaceId);
  }

  expireCompletions(cutoff: number) {
    for (const workspace of this.completed.expire(cutoff)) this.stores.get(workspace)?.clearReadBadges();
  }

  tick() {
    for (const workspace of this.identities.awaiting.due(this.now())) void this.reconcile(workspace);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.disconnect();
    for (const off of this.localSubscriptions.splice(0)) off();
    for (const store of this.stores.values()) store.dispose();
    this.stores.clear();
    this.identities.clear();
    this.completed.clear();
    this.residents.clear();
    this.draftSessions.clear();
  }
}
