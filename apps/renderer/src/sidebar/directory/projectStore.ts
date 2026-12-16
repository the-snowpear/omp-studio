import type { ResidentSessionRow, SessionHistoryBranchSummary, SessionId } from "@omp-studio/client-contract";
import { translate, type Locale } from "../../i18n";
import { forkKey, ForkTreeMemory, type ForkTreeSnapshot } from "../forkTree";
import { projectKey, RowIdentityRegistry } from "./identity";
import { FAMILY_PAGE_SIZE, INITIAL_FAMILY_LIMIT } from "./sorting";
import { mergeThreads, projectTree } from "./treeProjection";
import type {
  DirectoryBodyRow, DirectoryBranches, DirectoryCapabilities, DirectoryCatalog, DirectoryEntry, DirectoryProject,
  FlatDirectoryItem, ProjectDirectoryProjection, RowKey,
} from "./types";

type Listener = () => void;
type Options = {
  memory: ForkTreeMemory;
  identities: RowIdentityRegistry;
  completed: (id: SessionId) => boolean;
  capabilities: DirectoryCapabilities;
  language: Locale;
  marks?: boolean;
};

function sameArray<T>(a: readonly T[], b: readonly T[]) {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

function sameFields<T extends object>(a: T, b: T) {
  return a === b || (Object.keys(a).length === Object.keys(b).length
    && (Object.keys(a) as (keyof T)[]).every(key => a[key] === b[key]));
}

function sameBodyRow(a: DirectoryBodyRow, b: DirectoryBodyRow) {
  if (a.kind !== b.kind || a.source?.rowKey !== b.source?.rowKey || a.source?.attached !== b.source?.attached
    || !sameArray(a.source?.path ?? [], b.source?.path ?? [])
    || a.wireColumns.length !== b.wireColumns.length || !a.wireColumns.every((wire, i) => sameFields(wire, b.wireColumns[i]!))) return false;
  return sameFields(a, { ...b, wireColumns: a.wireColumns, ...(a.source && { source: a.source }) });
}

export function flatProjectRows(projection: ProjectDirectoryProjection): FlatDirectoryItem[] {
  const { headerRow, offlineBannerRow, bodyRows, loadMoreRow, statusRow } = projection;
  return [headerRow, ...(offlineBannerRow ? [offlineBannerRow] : []), ...bodyRows,
    ...(loadMoreRow ? [loadMoreRow] : []), ...(statusRow ? [statusRow] : [])];
}

/** The sole publication and ordering boundary for one (target, workspace). */
export class ProjectDirectoryStore {
  private readonly listeners = new Set<Listener>();
  private readonly rowListeners = new Map<string, Set<Listener>>();
  private rows = new Map<string, FlatDirectoryItem>();
  private projection!: ProjectDirectoryProjection;
  private entries = new Map<SessionId, DirectoryEntry>();
  private historyOnly: NonNullable<DirectoryCatalog["historyOnly"]> = [];
  private residents = new Map<SessionId, ResidentSessionRow>();
  private details: DirectoryBranches = new Map();
  private archiving = new Set<SessionId>();
  private draftSessions: ReadonlySet<SessionId> = new Set();
  private activeSessionId: SessionId | undefined;
  private activeDraftId: string | undefined;
  private memoryKeys = new Set<string>();
  private readonly unsubscribeMemory: () => void;
  private limit = INITIAL_FAMILY_LIMIT;
  private expanded = true;
  private failed = false;
  private loaded = false;
  private needed: ReadonlySet<SessionId> = new Set();
  private computations = 0;
  private readonly key: string;

  constructor(private project: DirectoryProject, private readonly options: Options) {
    this.key = projectKey(project.targetId, project.workspaceId);
    let previous = options.memory.snapshot();
    this.unsubscribeMemory = options.memory.subscribe(() => {
      const current = options.memory.snapshot();
      const changed = this.layoutChanged(previous, current);
      previous = current;
      if (changed) this.refresh();
    });
    this.refresh();
  }

  get workspaceId() { return this.project.workspaceId; }
  get targetId() { return this.project.targetId; }
  get hasCatalog() { return this.loaded; }
  get recomputations() { return this.computations; }
  get requestedDetails() { return this.needed; }
  get catalogSize() { return this.entries.size + this.historyOnly.length; }
  getSnapshot = () => this.projection;
  getRow = (rowKey: string) => this.rows.get(rowKey);
  isVisible = (key: RowKey) => this.rows.has(key);
  subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  subscribeRow = (key: string, listener: Listener) => {
    const listeners = this.rowListeners.get(key) ?? new Set();
    listeners.add(listener);
    this.rowListeners.set(key, listeners);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.rowListeners.delete(key);
    };
  };

  private layoutChanged(a: ForkTreeSnapshot, b: ForkTreeSnapshot) {
    for (const key of this.memoryKeys) {
      if (a.folded.has(key) !== b.folded.has(key) || a.expanded.has(key) !== b.expanded.has(key)
        || a.detached.has(key) !== b.detached.has(key) || a.sources.get(key) !== b.sources.get(key)) return true;
    }
    return false;
  }

  updateProject(project: DirectoryProject) {
    if (sameFields(this.project, project)) return;
    this.project = project;
    this.refresh();
  }

  setLanguage(language: Locale, marks = this.options.marks ?? false) {
    if (language === this.options.language && marks === !!this.options.marks) return;
    this.options.language = language;
    this.options.marks = marks;
    this.refresh();
  }

  setCapabilities(capabilities: DirectoryCapabilities) {
    if (sameFields(this.options.capabilities, capabilities)) return;
    this.options.capabilities = capabilities;
    this.refresh();
  }

  setActive(sessionId?: SessionId, draftId?: string) {
    if (this.activeSessionId === sessionId && this.activeDraftId === draftId) return;
    this.activeSessionId = sessionId;
    this.activeDraftId = draftId;
    this.refresh();
  }

  setArchiving(id: SessionId, pending: boolean) {
    if (pending === this.archiving.has(id)) return;
    if (pending) this.archiving.add(id);
    else this.archiving.delete(id);
    this.refresh();
  }

  setExpanded(expanded: boolean) {
    if (this.expanded === expanded) return;
    this.expanded = expanded;
    this.refresh();
  }

  loadMore() {
    if (!this.projection.remainingFamilies) return;
    this.limit += FAMILY_PAGE_SIZE;
    this.refresh();
  }

  replaceCatalog(catalog: DirectoryCatalog, readStarted: number) {
    this.entries = new Map(catalog.entries.map(entry => [entry.sessionId, entry]));
    this.historyOnly = catalog.historyOnly ?? [];
    this.options.identities.reconcile(this.workspaceId, this.entries, catalog.workspaceRevision, readStarted);
    this.details = new Map([...(catalog.details ?? this.details)].filter(([id]) => this.entries.get(id)?.localBranchCount));
    this.failed = false;
    this.loaded = true;
    this.refresh();
  }

  setFailed(failed: boolean) {
    if (this.failed === failed) return;
    this.failed = failed;
    this.refresh();
  }

  setDetails(id: SessionId, branches: readonly SessionHistoryBranchSummary[]) {
    this.details = new Map(this.details).set(id, branches);
    this.refresh();
  }

  setResidents(rows: readonly ResidentSessionRow[], force = false) {
    if (!force && rows.length === this.residents.size && rows.every(row => {
      const before = this.residents.get(row.sessionId);
      // A roster push for project A also carries B's latest heartbeat. The
      // catalog owns persisted activity times, so that alone is not a change.
      return before && (before === row || sameFields(before, this.entries.has(row.sessionId)
        ? { ...row, lastActivityAt: before.lastActivityAt } : row));
    })) return;
    this.residents = new Map(rows.map(row => [row.sessionId, row]));
    this.refresh();
  }

  setDraftSessions(ids: ReadonlySet<SessionId>) {
    if (ids.size === this.draftSessions.size && [...ids].every(id => this.draftSessions.has(id))) return;
    this.draftSessions = ids;
    this.refresh();
  }

  /** Viewing and expiry only remove badges. They cannot schedule a sort or
   * change the object identity of unrelated rows, including folded families. */
  clearReadBadges() {
    const previous = this.projection;
    const bodyRows = previous.bodyRows.map(row => row.kind === "thread" && row.completed && row.sessionId
      && !this.options.completed(row.sessionId) ? { ...row, completed: false } : row);
    if (!sameArray(previous.bodyRows, bodyRows)) this.publish({ ...previous, bodyRows, version: previous.version + 1 });
  }

  /** Reuse the previous row even when a complete catalog read allocated fresh DTOs. */
  refresh() {
    this.computations++;
    const { targetId, workspaceId } = this.project;
    const { memory, identities, completed, language, marks, capabilities } = this.options;
    const threads = mergeThreads({
      project: this.project, capabilities, entries: this.entries, historyOnly: this.historyOnly, residents: this.residents,
      transitions: identities.transitions(workspaceId), archiving: this.archiving, draftSessions: this.draftSessions,
      activeSessionId: this.activeSessionId, activeDraftId: this.activeDraftId, completed,
      excluded: id => identities.blocked(workspaceId, id), untitled: translate(language, "conversation.untitledSession"),
    });
    const { connection } = capabilities;
    const show = this.expanded && connection !== "offline-empty";
    const tree = projectTree(show ? threads : [], memory.snapshot(), this.details, this.limit);
    this.needed = tree.requestedDetails;
    this.memoryKeys = new Set(threads.flatMap(row => row.sessionId ? [forkKey(targetId, workspaceId, row.sessionId)] : []));
    for (const row of tree.bodyRows) if (row.kind === "path" && row.foldKey) this.memoryKeys.add(row.foldKey);
    const bodyRows = tree.bodyRows.map(row => {
      const previous = this.rows.get(row.rowKey);
      return previous && (previous.kind === "thread" || previous.kind === "path") && sameBodyRow(previous, row) ? previous : row;
    });
    const scope = { targetId, workspaceId };
    const { remainingFamilies, activeWireKeys } = tree;
    const status = this.project.unavailable ? "unavailable" : this.failed ? "error" : this.loaded ? "empty" : "loading";
    const reuse = <T extends FlatDirectoryItem>(row: T): T => {
      const previous = this.rows.get(row.rowKey);
      return previous && sameFields<FlatDirectoryItem>(previous, row) ? previous as T : row;
    };
    const previous = this.projection;
    const next: ProjectDirectoryProjection = {
      headerRow: reuse({
        kind: "project-head", rowKey: `head:${this.key}`, project: this.project, expanded: this.expanded,
        ...scope, workspaceName: this.project.name, capabilities,
        ...(marks && capabilities.source === "preview" && { demoLabel: translate(language, "common.demo") }),
      }),
      ...(this.expanded && connection !== "connected" && {
        offlineBannerRow: reuse({ kind: "offline", rowKey: `offline:${this.key}`, ...scope, connection }),
      }),
      bodyRows,
      ...(remainingFamilies > 0 && {
        loadMoreRow: reuse({ kind: "more", rowKey: `more:${this.key}`, ...scope, remainingFamilies }),
      }),
      ...(show && !bodyRows.length && connection === "connected" && {
        statusRow: reuse({ kind: "status", rowKey: `status:${this.key}`, ...scope, status }),
      }),
      runningCount: threads.filter(row => row.running).length,
      waitingCount: threads.filter(row => row.wait).length,
      remainingFamilies, activeWireKeys, version: (previous?.version ?? 0) + 1,
    };
    if (previous && previous.headerRow === next.headerRow && previous.offlineBannerRow === next.offlineBannerRow
      && previous.loadMoreRow === next.loadMoreRow && previous.statusRow === next.statusRow
      && previous.runningCount === next.runningCount && previous.waitingCount === next.waitingCount
      && sameArray(previous.bodyRows, bodyRows)) return;
    this.publish(next);
  }

  private publish(next: ProjectDirectoryProjection) {
    const oldRows = this.rows;
    this.rows = new Map(flatProjectRows(next).map(row => [row.rowKey, row]));
    this.projection = next;
    for (const [key, listeners] of this.rowListeners) {
      if (this.rows.get(key) !== oldRows.get(key)) for (const listener of listeners) listener();
    }
    for (const listener of this.listeners) listener();
  }

  dispose() {
    this.unsubscribeMemory();
    this.listeners.clear();
    this.rowListeners.clear();
    this.options.identities.removeProject(this.workspaceId);
  }
}
