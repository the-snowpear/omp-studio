import { CHAT_WORKSPACE_ID, type HistoryEntryId, type ResidentSessionRow, type SessionHistoryBranchSummary,
  type SessionId, type ThreadId, type WorkspaceId } from "@omp-studio/client-contract";
import type { Locale } from "../i18n";
import { sessionComposerDraftBook } from "../composer/draftStore";
import { DirectoryCollection, type DirectoryFocus } from "../sidebar/directory/directoryHub";
import { RowIdentityRegistry, sessionKey } from "../sidebar/directory/identity";
import { ProjectDirectoryStore } from "../sidebar/directory/projectStore";
import type { DirectoryEntry, SessionScope, SessionScopeKey, TargetId } from "../sidebar/directory/types";
import { ForkTreeMemory } from "../sidebar/forkTree";
import { getPreviewConversationTree } from "./conversationFixtures";
import { previewProjectHostBadge } from "./remoteProjects";
import { defaultPreviewSelection, getPreviewChatProject, getPreviewHistory, getPreviewProjects, previewSessionId, type PreviewThreadWait } from "./fixtures";

const units: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 };
function previewTimestamp(time: string, origin: number) {
  const relative = /^(\d+)([mhd])/u.exec(time);
  return new Date(origin - (relative ? Number(relative[1]) * units[relative[2]!]! : 0)).toISOString();
}

/** No real targets, persistent layout, draft books or commands enter this source. */
export class PreviewDirectorySource extends DirectoryCollection {
  readonly memory = new ForkTreeMemory(false);
  private readonly registries = new Map<TargetId, RowIdentityRegistry>();
  private readonly completed = new Set<SessionScopeKey>();
  private readonly hidden = new Set<SessionScopeKey>();
  private readonly origin: number;
  private revision = 0;
  private active: DirectoryFocus | undefined;
  private deckWait: PreviewThreadWait | undefined = "plan";
  private tree: ReturnType<typeof getPreviewConversationTree> | undefined;
  private offTree: (() => void) | undefined;
  private readonly book = sessionComposerDraftBook(null, true);
  private readonly offDrafts: (() => void)[];

  constructor(private language: Locale, private marks: boolean, now: () => number = Date.now) {
    super(now);
    this.origin = now();
    const { threadId, projectId } = defaultPreviewSelection();
    this.active = { targetId: null, workspaceId: projectId as WorkspaceId, sessionId: previewSessionId(threadId) as SessionId };
    this.refresh();
    this.offDrafts = [this.book.subscribeNewChats(this.syncDrafts), this.book.subscribePresence(this.syncDrafts)];
    this.syncDrafts();
  }

  private syncDrafts = () => this.batch(() => {
    const owners = this.book.getPresenceSnapshot();
    const drafts = this.book.getNewChatsSnapshot().filter(row => owners.has(row.key));
    const projects = this.getSnapshot();
    const targets = new Map(projects.map(({ headerRow }) => [headerRow.workspaceId, headerRow.targetId]));
    const changed = new Set<WorkspaceId>();
    for (const [targetId, registry] of this.registries) {
      const summaries = drafts.filter(row => targets.get(row.workspaceId as WorkspaceId) === targetId)
        .map(row => row.forkedFromSessionId ? { ...row, forkedFromSessionId: previewSessionId(row.forkedFromSessionId) } : row);
      for (const workspaceId of registry.syncDrafts(summaries)) changed.add(workspaceId);
    }
    for (const { headerRow: { targetId, workspaceId } } of projects) {
      const store = this.getProject(targetId, workspaceId)!;
      const ids = new Set<SessionId>();
      for (const owner of owners) {
        const record = this.book.getRecord(owner);
        if (record?.workspaceId && record.workspaceId !== workspaceId) continue;
        if (record?.kind === "session") ids.add(previewSessionId(owner) as SessionId);
      }
      store.setDraftSessions(ids);
      if (changed.has(workspaceId)) store.refresh();
    }
  });

  setLanguage(language: Locale, marks = this.marks) {
    if (this.language === language && this.marks === marks) return;
    this.language = language;
    this.marks = marks;
    this.refresh();
  }

  setDeckWait(wait: PreviewThreadWait | undefined) {
    if (this.deckWait === wait) return;
    this.deckWait = wait;
    this.refresh();
  }

  setFocused(ref?: DirectoryFocus) {
    if (this.active && (this.active.targetId !== ref?.targetId || this.active.workspaceId !== ref.workspaceId)) {
      this.getProject(this.active.targetId, this.active.workspaceId)?.setActive();
    }
    this.active = ref;
    if (ref) {
      if (ref.sessionId) this.markViewed({ ...ref, sessionId: ref.sessionId });
      this.getProject(ref.targetId, ref.workspaceId)?.setActive(ref.sessionId, ref.draftId, true);
    }
  }

  markViewed(ref: SessionScope) {
    if (this.completed.delete(sessionKey(ref.targetId, ref.workspaceId, ref.sessionId))) {
      this.getProject(ref.targetId, ref.workspaceId)?.clearReadBadges();
    }
  }

  tombstone(ref: SessionScope) {
    this.hidden.add(sessionKey(ref.targetId, ref.workspaceId, ref.sessionId));
    this.markViewed(ref);
    this.refresh();
    this.getProject(ref.targetId, ref.workspaceId)?.setArchiving(ref.sessionId, false);
  }

  restore(ref: SessionScope) {
    this.hidden.delete(sessionKey(ref.targetId, ref.workspaceId, ref.sessionId));
    this.refresh();
  }

  refresh() {
    if (!this.disposed) this.batch(() => this.projectFixtures());
  }

  private projectFixtures() {
    const zh = this.language === "zh";
    const tree = getPreviewConversationTree(defaultPreviewSelection().threadId, zh);
    if (tree !== this.tree) {
      this.offTree?.();
      this.tree = tree;
      this.offTree = tree.subscribe(() => this.refresh());
    }
    const leaf = tree.currentLeaf();
    const history = new Map(getPreviewHistory(zh).map(row => [row.threadId, row]));
    const projects = [getPreviewChatProject(zh), ...getPreviewProjects(zh)];
    const revision = ++this.revision;
    this.arrange(projects.map(fixture => {
      const targetId = fixture.remote?.targetId ?? null;
      const workspaceId = fixture.id as WorkspaceId;
      const project = { targetId, workspaceId, name: fixture.name, root: fixture.path, targetKind: fixture.remote?.kind ?? "local" as const,
        ...(fixture.remote && { badge: previewProjectHostBadge(fixture.remote, zh) }) };
      let identities = this.registries.get(targetId);
      if (!identities) {
        identities = new RowIdentityRegistry(targetId, this.now);
        this.registries.set(targetId, identities);
      }
      const offline = fixture.remote && fixture.remote.state !== "connected";
      const store = this.getProject(targetId, workspaceId) ?? new ProjectDirectoryStore(project, {
        memory: this.memory, identities, language: this.language, marks: this.marks,
        capabilities: {
          source: "preview", generation: 0, localFiles: false,
          connection: offline ? fixture.threads.length ? "offline-cached" : "offline-empty" : "connected",
        },
        completed: id => this.completed.has(sessionKey(targetId, workspaceId, id)),
      });
      store.updateProject(project);
      store.setLanguage(this.language, this.marks);
      const entries: DirectoryEntry[] = [];
      const residents: ResidentSessionRow[] = [];
      const details = new Map<SessionId, readonly SessionHistoryBranchSummary[]>();
      for (const thread of fixture.threads) {
        const sessionId = previewSessionId(thread.id) as SessionId;
        const key = sessionKey(targetId, workspaceId, sessionId);
        if (thread.status === "archived" || !thread.msgs || this.hidden.has(key)) continue;
        const summary = history.get(thread.id);
        const branches = summary?.branches ?? [];
        if (branches.length) {
          const selected = tree.id === thread.id && branches.some(path => path.leafId === leaf);
          details.set(sessionId, selected ? branches.map(path => ({ ...path, isActive: path.leafId === leaf })) : branches);
        }
        const time = previewTimestamp(thread.time, this.origin);
        entries.push({
          sessionId, sessionKind: workspaceId === CHAT_WORKSPACE_ID ? "chat" : "agent",
          threadId: thread.id as ThreadId, historyId: (summary?.id ?? thread.id) as HistoryEntryId,
          status: "active", title: thread.title, startedAt: time, lastActiveAt: time, pinned: !!thread.pinned,
          lastTurnError: !!thread.lastTurnError, localBranchCount: branches.length,
          ...(thread.forkOf && { parentSessionId: previewSessionId(thread.forkOf) as SessionId }),
          ...(thread.originLeafId && { originLeafId: thread.originLeafId }),
        });
        if (revision === 1 && thread.recentlyEnded) this.completed.add(key);
        const wait = thread.id === "t3" ? this.deckWait : thread.wait;
        if (wait || thread.status === "running") residents.push({
          sessionId, workspaceId, lastActivityAt: time, pendingMessages: 0,
          phase: wait ? "waiting" : "running", ...(wait && { waitKind: wait }),
        });
      }
      store.setResidents(residents);
      const current = this.active?.targetId === targetId && this.active.workspaceId === workspaceId ? this.active : undefined;
      store.setActive(current?.sessionId, current?.draftId, !!current);
      store.replaceCatalog({ entries, workspaceRevision: revision, detailsRevision: revision, details }, this.now());
      return store;
    }));
  }

  protected override expireCompletions(cutoff: number) {
    // All demo completions are seeded together at startup.
    if (this.origin > cutoff || !this.completed.size) return;
    this.completed.clear();
    for (const { headerRow } of this.getSnapshot()) {
      this.getProject(headerRow.targetId, headerRow.workspaceId)?.clearReadBadges();
    }
  }

  override dispose() {
    this.offTree?.();
    for (const off of this.offDrafts) off();
    for (const { headerRow } of this.getSnapshot()) this.getProject(headerRow.targetId, headerRow.workspaceId)?.dispose();
    for (const registry of this.registries.values()) registry.clear();
    this.registries.clear();
    this.completed.clear();
    this.hidden.clear();
    super.dispose();
  }
}
