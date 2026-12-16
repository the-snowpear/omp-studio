import type { HistoryEntryId, OutboxEntry, SessionId, WorkspaceId } from "@omp-studio/client-contract";
import type { NewChatDraftSummary } from "../../composer/draftStore";
import { isPlaceholderSessionTitle } from "../sessionTitle";
import { compareId, deliveryActivity, submissionTime } from "./sorting";
import type {
  DirectoryTransition, DraftScopeKey, PathScopeKey, RowKey, SessionScopeKey, SubmissionScopeKey, TargetId,
} from "./types";

const targetKey = (id: TargetId) => id === null ? "local" : `remote:${id}`;
export const projectKey = (target: TargetId, workspace: WorkspaceId) => `${targetKey(target)}\0${workspace}`;
export const sessionKey = (target: TargetId, workspace: WorkspaceId, id: SessionId): SessionScopeKey =>
  `s:${projectKey(target, workspace)}\0${id}` as SessionScopeKey;
export const draftKey = (target: TargetId, id: string): DraftScopeKey => `d:${targetKey(target)}\0${id}`;
export const submissionKey = (target: TargetId, id: string): SubmissionScopeKey => `sub:${targetKey(target)}\0${id}`;
export const pathKey = (session: SessionScopeKey, leafId: string): PathScopeKey => `p:${session}\0${leafId}`;
export const sessionRowKey = (key: SessionScopeKey): RowKey => `row:s:${key}`;
export const draftRowKey = (key: DraftScopeKey): RowKey => `row:d:${key}`;
export const historyRowKey = (target: TargetId, workspace: WorkspaceId, id: HistoryEntryId): RowKey =>
  `row:s:history:${projectKey(target, workspace)}\0${id}`;

const MAX_ALIASES = 16_384;
const HANDOFF_MS = 30_000;

export type DirectoryDraft = Pick<NewChatDraftSummary,
  "key" | "updatedAt" | "workspaceId" | "titlePreview" | "boundSessionId" | "forkedFromSessionId" | "sessionKind">;

interface Identity {
  readonly rowKey: RowKey;
  workspaceId: WorkspaceId;
  sessionId?: SessionId;
  draftId?: string;
  draft?: DirectoryDraft;
  title?: string;
  forkedFromSessionId?: SessionId;
  sessionKind?: DirectoryDraft["sessionKind"];
  anchor: number;
  observedAnchor?: boolean;
  persisted: boolean;
  readonly pending: Map<SubmissionScopeKey, Submission>;
}
interface Submission {
  readonly owner: Identity;
  readonly entry: OutboxEntry;
  activeAt: number;
  observedTime: boolean;
}

export class AwaitingCatalogStore {
  private readonly pending = new Map<RowKey, { workspaceId: WorkspaceId; checkAfter: number }>();

  hold(rowKey: RowKey, workspaceId: WorkspaceId, now: number) {
    this.pending.set(rowKey, { workspaceId, checkAfter: now + HANDOFF_MS });
  }
  has(key: RowKey) { return this.pending.has(key); }
  release(key: RowKey) { this.pending.delete(key); }
  due(now: number) {
    const workspaces = new Set<WorkspaceId>();
    for (const item of this.pending.values()) if (item.checkAfter <= now) workspaces.add(item.workspaceId);
    return workspaces;
  }
  /** Only a successful read *started* after the grace period establishes absence. */
  checked(key: RowKey, readStarted: number) {
    return (this.pending.get(key)?.checkAfter ?? Infinity) <= readStarted;
  }
  clear() { this.pending.clear(); }
}

/**
 * Per target. Plain catalog rows have a deterministic key and need no retained
 * alias. The three maps only bridge rows that acquired another identity.
 */
export class RowIdentityRegistry {
  private readonly drafts = new Map<DraftScopeKey, Identity>();
  private readonly submissions = new Map<SubmissionScopeKey, Submission>();
  private readonly sessions = new Map<SessionScopeKey, Identity>();
  private readonly rows = new Map<RowKey, Identity>();
  private readonly projects = new Map<WorkspaceId, Set<Identity>>();
  private readonly listed = new Map<WorkspaceId, ReadonlyMap<SessionId, { readonly title?: string }>>();
  private readonly tombstones = new Map<WorkspaceId, Map<SessionId, number>>();
  private readonly retired = new Map<SubmissionScopeKey, number>();
  readonly awaiting = new AwaitingCatalogStore();

  constructor(
    readonly targetId: TargetId,
    private readonly now: () => number = Date.now,
    private readonly visible: (workspaceId: WorkspaceId, rowKey: RowKey) => boolean = () => false,
  ) {}

  private session(workspaceId: WorkspaceId, id: SessionId) { return sessionKey(this.targetId, workspaceId, id); }

  submittedTitle(workspaceId: WorkspaceId, id: SessionId) {
    return this.sessions.get(this.session(workspaceId, id))?.title;
  }

  private bucket(workspace: WorkspaceId) {
    let bucket = this.projects.get(workspace);
    if (!bucket) this.projects.set(workspace, bucket = new Set());
    return bucket;
  }

  private create(workspaceId: WorkspaceId, draftId: string | undefined, sessionId: SessionId | undefined, anchor: number) {
    const draft = draftId && draftKey(this.targetId, draftId);
    const key = draft ? draftRowKey(draft) : sessionRowKey(this.session(workspaceId, sessionId!));
    const row: Identity = { rowKey: key, workspaceId, anchor, persisted: false, pending: new Map() };
    this.rows.set(key, row);
    this.bucket(workspaceId).add(row);
    if (draft) {
      row.draftId = draftId!;
      this.drafts.set(draft, row);
    }
    if (sessionId) this.bind(row, workspaceId, sessionId);
    return row;
  }

  private bind(row: Identity, workspaceId: WorkspaceId, sessionId?: SessionId) {
    if (row.sessionId) this.sessions.delete(this.session(row.workspaceId, row.sessionId));
    if (row.workspaceId !== workspaceId) {
      this.projects.get(row.workspaceId)?.delete(row);
      row.workspaceId = workspaceId;
      this.bucket(workspaceId).add(row);
    }
    if (sessionId) {
      const key = this.session(workspaceId, sessionId);
      const previous = this.sessions.get(key);
      if (previous && previous !== row) {
        for (const [id, delivery] of previous.pending) {
          const moved = { ...delivery, owner: row };
          this.submissions.set(id, moved);
          row.pending.set(id, moved);
        }
        previous.pending.clear();
        this.drop(previous);
      }
      row.sessionId = sessionId;
      this.sessions.set(key, row);
    } else delete row.sessionId;
    row.persisted = !!sessionId && !!this.listed.get(workspaceId)?.has(sessionId);
    if (row.persisted) this.awaiting.release(row.rowKey);
  }

  private finish(key: SubmissionScopeKey, revision: number) {
    this.submissions.get(key)?.owner.pending.delete(key);
    this.submissions.delete(key);
    this.retired.set(key, revision);
    if (this.retired.size > MAX_ALIASES) this.retired.delete(this.retired.keys().next().value!);
  }

  private drop(row: Identity) {
    if (row.sessionId) this.sessions.delete(this.session(row.workspaceId, row.sessionId));
    if (row.draftId) this.drafts.delete(draftKey(this.targetId, row.draftId));
    for (const id of row.pending.keys()) this.finish(id, Infinity);
    this.rows.delete(row.rowKey);
    this.projects.get(row.workspaceId)?.delete(row);
    this.awaiting.release(row.rowKey);
  }

  private touch(row: Identity) {
    this.rows.delete(row.rowKey);
    this.rows.set(row.rowKey, row);
  }

  private trim() {
    if (this.rows.size <= MAX_ALIASES) return;
    for (const row of this.rows.values()) {
      if (!row.persisted || row.draft || row.pending.size || this.visible(row.workspaceId, row.rowKey)) continue;
      this.drop(row);
      if (this.rows.size <= MAX_ALIASES) break;
    }
  }

  /** DraftBook summaries include image-only drafts but omit empty editors. */
  syncDrafts(summaries: readonly DirectoryDraft[]): Set<WorkspaceId> {
    const changed = new Set<WorkspaceId>();
    const missing = new Set(this.drafts.keys());
    for (const draft of summaries) {
      if (!draft.workspaceId) continue;
      const workspace = draft.workspaceId as WorkspaceId;
      const session = draft.boundSessionId as SessionId | undefined;
      const key = draftKey(this.targetId, draft.key);
      if (session && this.blocked(workspace, session)) continue;
      missing.delete(key);
      const row = this.drafts.get(key) ?? (session && this.sessions.get(this.session(workspace, session)))
        ?? this.create(workspace, draft.key, session, draft.updatedAt);
      if (row.draft?.updatedAt === draft.updatedAt && row.draft.titlePreview === draft.titlePreview
        && row.draft.boundSessionId === session && row.draft.workspaceId === workspace
        && row.draft.forkedFromSessionId === draft.forkedFromSessionId && row.draft.sessionKind === draft.sessionKind) continue;
      changed.add(row.workspaceId);
      this.touch(row);
      row.draft = draft;
      row.draftId = draft.key;
      this.drafts.set(key, row);
      if (draft.sessionKind) row.sessionKind = draft.sessionKind;
      if (draft.forkedFromSessionId) row.forkedFromSessionId = draft.forkedFromSessionId as SessionId;
      // Hydration may trail the first push. Replace a provisional observation
      // time once, without letting subsequent edits move an admitted message.
      for (const pending of row.pending.values()) if (pending.observedTime) {
        pending.activeAt = draft.updatedAt;
        pending.observedTime = false;
      }
      if (row.observedAnchor) {
        row.anchor = draft.updatedAt;
        delete row.observedAnchor;
      }
      if (!row.title && draft.titlePreview) row.title = draft.titlePreview;
      if (session && !row.sessionId && row.workspaceId === workspace) this.bind(row, workspace, session);
      // A stale source-workspace summary cannot undo an authoritative worktree binding.
      if (!row.pending.size && !this.awaiting.has(row.rowKey) && !row.persisted) {
        this.bind(row, workspace, session);
        if (draft.titlePreview) row.title = draft.titlePreview;
        else delete row.title;
      }
      changed.add(row.workspaceId);
    }
    for (const key of missing) {
      const row = this.drafts.get(key);
      if (!row?.draft) continue;
      delete row.draft;
      changed.add(row.workspaceId);
      if (!row.persisted && !row.pending.size && !this.awaiting.has(row.rowKey)) this.drop(row);
    }
    this.trim();
    return changed;
  }

  hasSubmission(id: string) {
    return this.submissions.has(submissionKey(this.targetId, id));
  }

  withdraw(id: string) {
    const key = submissionKey(this.targetId, id);
    const current = this.submissions.get(key);
    return this.release(key, current?.owner, current?.entry.revision);
  }

  private release(key: SubmissionScopeKey, row: Identity | undefined, revision: number | undefined) {
    const changed = new Set<WorkspaceId>();
    this.finish(key, revision ?? Infinity);
    if (!row) return changed;
    changed.add(row.workspaceId);
    if (!row.pending.size && !row.persisted && !this.awaiting.has(row.rowKey)) {
      if (row.draft) {
        this.bind(row, row.draft.workspaceId as WorkspaceId, row.draft.boundSessionId as SessionId | undefined);
        row.anchor = row.draft.updatedAt;
        if (row.draft.titlePreview) row.title = row.draft.titlePreview;
        else delete row.title;
        changed.add(row.workspaceId);
      } else this.drop(row);
    }
    return changed;
  }

  observe(entry: OutboxEntry, fallbackTitle?: string, draftTime?: number): Set<WorkspaceId> {
    const changed = new Set<WorkspaceId>();
    const key = submissionKey(this.targetId, entry.id);
    const previous = this.submissions.get(key);
    const priorRevision = this.retired.get(key) ?? previous?.entry.revision;
    if (priorRevision !== undefined && (entry.revision ?? -1) <= priorRevision) return changed;
    if (entry.sessionId && this.blocked(entry.workspaceId, entry.sessionId)) return changed;
    const state = deliveryActivity(entry);
    let row = previous?.owner ?? (entry.draftId ? this.drafts.get(draftKey(this.targetId, entry.draftId)) : undefined)
      ?? (entry.sessionId ? this.sessions.get(this.session(entry.workspaceId, entry.sessionId)) : undefined);
    if (state === "withdrawn") return this.release(key, row, entry.revision);

    if (!row && !entry.draftId && !entry.sessionId) return changed;
    const now = this.now();
    row ??= this.create(entry.workspaceId, entry.draftId, entry.sessionId, now);
    this.touch(row);
    changed.add(row.workspaceId);
    const fallback = row.draft?.updatedAt ?? draftTime;
    const observedTime = !entry.submittedAt && (previous?.observedTime ?? (fallback === undefined));
    const activeAt = submissionTime(entry, previous?.activeAt ?? fallback, now);
    if (entry.sessionId || entry.workspaceId !== row.workspaceId) this.bind(row, entry.workspaceId, entry.sessionId ?? row.sessionId);
    if (fallbackTitle && !row.persisted && !previous && !this.awaiting.has(row.rowKey)) row.title = fallbackTitle;
    changed.add(row.workspaceId);
    if (state === "confirmed") {
      this.finish(key, entry.revision ?? Infinity);
      row.anchor = activeAt;
      row.observedAnchor = observedTime;
      if (!row.persisted) this.awaiting.hold(row.rowKey, row.workspaceId, now);
      else if (!row.draftId && !row.title && !row.pending.size) this.drop(row);
    } else {
      const delivery = { entry, owner: row, activeAt, observedTime };
      row.pending.set(key, delivery);
      this.submissions.set(key, delivery);
    }
    this.trim();
    return changed;
  }

  /** A receipt can reach a document after the same acknowledgement arrived
   * on the root connection. Keep only the first title until the Host names it. */
  rememberSubmittedTitle(workspaceId: WorkspaceId, id: SessionId, title: string) {
    if (this.blocked(workspaceId, id)) return false;
    const entry = this.listed.get(workspaceId)?.get(id);
    const existing = this.sessions.get(this.session(workspaceId, id));
    if (existing?.title || (!existing && !entry) || !isPlaceholderSessionTitle(entry?.title)) return false;
    const row = existing ?? this.create(workspaceId, undefined, id, this.now());
    row.title = title;
    this.trim();
    return true;
  }

  /** Reconcile only the project that completed a full, fenced catalog read. */
  reconcile(workspaceId: WorkspaceId, entries: ReadonlyMap<SessionId, { readonly title?: string }>, revision: number, readStarted: number) {
    this.listed.set(workspaceId, entries);
    // A snapshot started before the receipt can have a higher revision than
    // the last displayed page. Only a newer confirmed absence retires the fence.
    const removed = this.tombstones.get(workspaceId);
    if (removed) for (const [id, until] of removed) {
      if (revision <= until || entries.has(id)) continue;
      removed.delete(id);
      const row = this.sessions.get(this.session(workspaceId, id));
      if (row) this.drop(row);
    }
    for (const row of this.projects.get(workspaceId) ?? []) {
      if (row.sessionId && this.blocked(workspaceId, row.sessionId)) continue;
      if (row.sessionId && entries.has(row.sessionId)) {
        row.persisted = true;
        this.awaiting.release(row.rowKey);
        if (!isPlaceholderSessionTitle(entries.get(row.sessionId)?.title)) delete row.title;
        if (!row.draftId && !row.title && !row.pending.size) this.drop(row);
      } else if (row.persisted || this.awaiting.checked(row.rowKey, readStarted)) {
        row.persisted = false;
        this.awaiting.release(row.rowKey);
        if (!row.pending.size && !row.draft) this.drop(row);
      }
    }
    this.trim();
  }

  blocked(workspaceId: WorkspaceId, id: SessionId) {
    return this.tombstones.get(workspaceId)?.has(id) ?? false;
  }

  tombstone(workspaceId: WorkspaceId, id: SessionId, revision: number) {
    const removed = this.tombstones.get(workspaceId) ?? new Map<SessionId, number>();
    removed.set(id, Math.max(revision, removed.get(id) ?? -1));
    this.tombstones.set(workspaceId, removed);
    const row = this.sessions.get(this.session(workspaceId, id));
    if (row) {
      // Keep the alias for undo until the new revision confirms removal.
      this.awaiting.release(row.rowKey);
      for (const key of row.pending.keys()) this.finish(key, Infinity);
      delete row.draft;
      row.persisted = true;
    }
  }

  restore(workspaceId: WorkspaceId, id: SessionId) {
    this.tombstones.get(workspaceId)?.delete(id);
  }

  resetConnection() {
    this.retired.clear();
    // Old revisions have no meaning in the new authority. Keep the exclusion
    // until a complete snapshot from that authority has actually arrived.
    for (const removed of this.tombstones.values()) for (const id of removed.keys()) removed.set(id, -1);
  }

  transitions(workspaceId: WorkspaceId): DirectoryTransition[] {
    const result: DirectoryTransition[] = [];
    for (const row of this.projects.get(workspaceId) ?? []) {
      const delivery = [...row.pending.values()].sort((a, b) =>
        b.activeAt - a.activeAt || compareId(a.entry.id, b.entry.id))[0];
      const lifecycle = row.persisted ? "Persisted" : delivery ? row.sessionId ? "Bound" : "Submitting"
        : this.awaiting.has(row.rowKey) ? "AwaitingCatalog" : "Draft";
      result.push({
        rowKey: row.rowKey, workspaceId, lifecycle, activeAt: delivery?.activeAt ?? row.anchor,
        ...(row.title && { title: row.title }),
        ...(row.sessionId && { sessionId: row.sessionId }),
        ...(row.draftId && { draftId: row.draftId }),
        ...(row.forkedFromSessionId && { forkedFromSessionId: row.forkedFromSessionId }),
        ...(row.sessionKind && { sessionKind: row.sessionKind }),
        ...(delivery && { delivery: delivery.entry }),
      });
    }
    return result;
  }

  removeProject(workspaceId: WorkspaceId) {
    this.listed.delete(workspaceId);
    for (const row of this.projects.get(workspaceId) ?? []) this.drop(row);
    this.projects.delete(workspaceId);
    this.tombstones.delete(workspaceId);
  }

  clear() {
    this.drafts.clear();
    this.submissions.clear();
    this.sessions.clear();
    this.rows.clear();
    this.projects.clear();
    this.listed.clear();
    this.awaiting.clear();
    this.tombstones.clear();
    this.retired.clear();
  }
}
