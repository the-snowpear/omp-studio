import type { SessionId, StudioClient, WorkspaceId } from "@omp-studio/client-contract";
import type { SidebarDirectory } from "../conversationWorkspace/useDirectory";
import type { SessionMutationEntry, SessionScope } from "./directory/types";
import type { ConversationRef } from "../conversationWorkspace/model";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { motionMs } from "../motion";
import { findPreviewThread, previewSessionId } from "../preview/fixtures";
import { pushGlobalToast } from "../ToastHost";
import type { ArchivePending } from "../workbench/types";
import type { ProvisionalThreadStore } from "./provisionalThread";
import type { ProjectHistoryStore } from "./useProjectHistories";

type ArchiveSnapshot = {
  readonly archivingIds: ReadonlySet<string>;
  readonly leavingIds: ReadonlySet<string>;
  readonly archivedIds: ReadonlySet<string>;
  readonly archivedPreviewThreads: ReadonlySet<string>;
  readonly archiveRevision: number;
};

type ArchiveContext = {
  readonly readyClient: (targetId: string | null) => Promise<StudioClient>;
  readonly activeWorkspaceId: WorkspaceId | undefined;
  readonly marks: boolean;
};

type SessionIdentity = Pick<ConversationRef, "threadId" | "historyId" | "sessionId" | "previewThreadId">;

export function isArchiving(ids: ReadonlySet<string>, entry: SessionIdentity) {
  return ids.has(entry.threadId ?? "") || ids.has(entry.historyId ?? "")
    || ids.has(entry.sessionId ?? "") || ids.has(entry.previewThreadId ?? "");
}

function entryIds(entry: SessionMutationEntry): string[] {
  return [entry.threadId, entry.historyId, ...(entry.sessionId ? [entry.sessionId] : [])];
}

export function archiveIds(pending: ArchivePending): string[] {
  if (pending.kind === "preview") return [pending.threadId];
  if (pending.kind === "provisional") return [pending.thread.sessionId];
  return entryIds(pending.entry);
}

function without(ids: ReadonlySet<string>, removed: readonly string[]) {
  const next = new Set(ids);
  for (const id of removed) next.delete(id);
  return next;
}

/** A target owns the operation even after every view of the session is gone. */
export class SessionArchiveCoordinator {
  private listeners = new Set<() => void>();
  private snapshot: ArchiveSnapshot = {
    archivingIds: new Set(), leavingIds: new Set(), archivedIds: new Set(), archivedPreviewThreads: new Set(), archiveRevision: 0,
  };

  constructor(
    readonly history: ProjectHistoryStore,
    readonly provisional: ProvisionalThreadStore,
    private readonly surface: () => Document,
    private readonly onArchived?: (workspaceId: WorkspaceId | undefined, ids: ReadonlySet<string>) => void,
    private readonly directory?: () => SidebarDirectory | undefined,
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  getSnapshot = () => this.snapshot;

  isPending(entry: SessionIdentity) {
    return isArchiving(this.snapshot.archivingIds, entry);
  }

  private publish(change: Partial<ArchiveSnapshot>) {
    this.snapshot = { ...this.snapshot, ...change };
    for (const listener of this.listeners) listener();
  }

  start(pending: ArchivePending, context: ArchiveContext): boolean {
    const ids = archiveIds(pending);
    if (ids.some(id => this.snapshot.archivingIds.has(id))) return false;
    const ref = this.scope(pending);
    const project = ref && this.directory?.()?.getProject(ref.targetId, ref.workspaceId);
    if (ref) project?.setArchiving(ref.sessionId, true);
    this.publish({ archivingIds: new Set([...this.snapshot.archivingIds, ...ids]) });
    void this.run(pending, ids, context, ref).catch(error => this.failure(error, false)).finally(() => {
      if (ref) project?.setArchiving(ref.sessionId, false);
      this.publish({ archivingIds: without(this.snapshot.archivingIds, ids), leavingIds: without(this.snapshot.leavingIds, ids) });
    });
    return true;
  }

  private scope(pending: ArchivePending): SessionScope | undefined {
    if (pending.target?.sessionId) return { ...pending.target, sessionId: pending.target.sessionId };
    if (pending.kind === "preview") {
      const project = findPreviewThread(pending.threadId, false)?.project;
      if (!project) return;
      return { targetId: project.remote?.targetId ?? null, workspaceId: project.id as WorkspaceId,
        sessionId: previewSessionId(pending.threadId) as SessionId };
    }
    const sessionId = pending.kind === "provisional" ? pending.thread.sessionId : pending.entry.sessionId;
    if (sessionId && pending.workspaceId) return { targetId: this.history.targetId, workspaceId: pending.workspaceId, sessionId };
  }

  private async run(pending: ArchivePending, ids: string[], context: ArchiveContext, ref?: SessionScope) {
    if (pending.kind === "preview") {
      const { threadId } = pending;
      await this.leave(ids, true, ref);
      if (ref) this.directory?.()?.tombstone(ref);
      this.publish({ archivedPreviewThreads: new Set([...this.snapshot.archivedPreviewThreads, threadId]) });
      if (context.marks) this.success(pending, () => {
        if (ref) void this.directory?.()?.restore(ref);
        this.publish({ archivedPreviewThreads: without(this.snapshot.archivedPreviewThreads, ids) });
      });
      return;
    }

    const workspaceId = pending.workspaceId;
    const target = await context.readyClient(this.history.targetId);
    const entry = await this.withWorkspace(target, workspaceId, context, async client => {
      let entry: SessionMutationEntry;
      if (pending.kind === "provisional") {
        const { sessionId, workspaceId } = pending.thread;
        const result = await client.query("history.list", { sessionId, workspaceId, limit: 1 });
        const found = result.entries.find(row => row.sessionId === sessionId);
        if (!found) throw new ArchiveNotice("history.deleteHistoryPending");
        entry = found;
        ids.push(...entryIds(entry));
        this.publish({ archivingIds: new Set([...this.snapshot.archivingIds, ...ids]) });
      } else entry = pending.entry;
      const handle = await client.command("session.archive", { threadId: entry.threadId });
      await waitReceipt(client, handle.requestId);
      return entry;
    });
    await this.leave(ids, false, ref);
    if (ref) this.directory?.()?.tombstone(ref);
    if (entry.sessionId) {
      const id = entry.sessionId;
      this.provisional.exclude(id);
      this.provisional.setCache(current => {
        if (!current[id]) return current;
        const next = { ...current };
        delete next[id];
        return next;
      });
    }
    // A receipt is authoritative even when the follow-up history read fails.
    this.onArchived?.(workspaceId, new Set(ids));
    this.publish({ archivedIds: new Set([...this.snapshot.archivedIds, ...ids]) });
    const oldEntry = workspaceId && this.history.getProject(workspaceId)?.model?.entries.find(item => item.historyId === entry.historyId);
    if (oldEntry) this.history.evictSessions([oldEntry]);
    this.refresh(target, workspaceId);
    this.success(entry, () => {
      void this.undo(entry, workspaceId, context).catch(error => this.failure(error, true));
    });
  }

  private async leave(ids: string[], preview: boolean, ref?: SessionScope) {
    const duration = motionMs("fast");
    if (!duration) return;
    if (preview) await new Promise(resolve => setTimeout(resolve, motionMs("slow") - duration));
    if (ref) this.directory?.()?.getProject(ref.targetId, ref.workspaceId)?.leave(ref.sessionId);
    this.publish({ leavingIds: new Set([...this.snapshot.leavingIds, ...ids]) });
    await new Promise(resolve => setTimeout(resolve, duration));
  }

  private async undo(entry: SessionMutationEntry, workspaceId: WorkspaceId | undefined, context: ArchiveContext) {
    const target = await context.readyClient(this.history.targetId);
    await this.withWorkspace(target, workspaceId, context, async client => {
      const handle = await client.command("session.unarchive", { threadId: entry.threadId });
      await waitReceipt(client, handle.requestId);
    });
    this.restored(entry, workspaceId);
    this.refresh(target, workspaceId);
  }

  restored(entry: SessionMutationEntry, workspaceId?: WorkspaceId) {
    if (workspaceId && entry.sessionId) void this.directory?.()?.restore({ targetId: this.history.targetId, workspaceId, sessionId: entry.sessionId });
    if (entry.sessionId) this.provisional.unexclude(entry.sessionId);
    this.publish({ archivedIds: without(this.snapshot.archivedIds, entryIds(entry)) });
  }

  private async withWorkspace<T>(target: StudioClient, workspaceId: WorkspaceId | undefined, context: ArchiveContext, run: (client: StudioClient) => Promise<T>) {
    if (!workspaceId) return run(target);
    if (!target.openContext || target.supportsContexts === false) {
      if (workspaceId !== context.activeWorkspaceId) throw new ArchiveNotice("history.archiveNeedsScopedHost");
      return run(target);
    }
    const scoped = await target.openContext({ workspaceId });
    try { return await run(scoped); }
    finally { await scoped.close().catch(() => {}); }
  }

  private refresh(target: StudioClient, workspaceId: WorkspaceId | undefined) {
    if (workspaceId) {
      const current = this.history.getProject(workspaceId);
      void this.history.load(workspaceId, target, current?.requestedLimit, { force: true, generation: current?.generation });
    }
    this.publish({ archiveRevision: this.snapshot.archiveRevision + 1 });
  }

  private success(entry: SessionMutationEntry | Extract<ArchivePending, { kind: "preview" }>, onClick: () => void) {
    pushGlobalToast({
      icon: "archive",
      message: (t, language) => "kind" in entry
        ? t("history.demoArchiveToast", { name: findPreviewThread(entry.threadId, language === "zh", entry.target?.workspaceId)?.thread.title ?? entry.title })
        : t("history.archivedToast", { name: entry.title || t("conversation.untitledSession") }),
      action: { label: t => t("common.undo"), onClick },
    }, this.surface());
  }

  private failure(error: unknown, restoring: boolean) {
    pushGlobalToast({
      icon: "alert",
      message: t => t(restoring ? "history.restoreFailedToast" : "history.archiveFailedToast", {
        reason: error instanceof ArchiveNotice ? t(error.message) : hostErrorMessage(error, t("history.archiveRetry")),
      }),
    }, this.surface());
  }
}

class ArchiveNotice extends Error {}
