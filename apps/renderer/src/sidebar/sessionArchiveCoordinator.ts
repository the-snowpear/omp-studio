import type { SessionId, StudioClient, WorkspaceId } from "@omp-studio/client-contract";
import type { SidebarDirectory } from "../conversationWorkspace/useDirectory";
import type { SessionMutationEntry, SessionScope } from "./directory/types";
import type { ConversationRef } from "../conversationWorkspace/model";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { motionMs } from "../motion";
import { findPreviewThread, previewSessionId } from "../preview/fixtures";
import { pushGlobalToast } from "../ToastHost";
import type { ArchivePending } from "../workbench/types";
import { historyRowKey } from "./directory/identity";

type ArchiveSnapshot = {
  readonly archivingIds: ReadonlySet<string>;
  readonly deletedSessions: ReadonlySet<string>;
  readonly archivedIds: ReadonlySet<string>;
  readonly archivedPreviewThreads: ReadonlySet<string>;
  readonly archiveRevision: number;
};
const EMPTY: ArchiveSnapshot = {
  archivingIds: new Set(), deletedSessions: new Set(), archivedIds: new Set(), archivedPreviewThreads: new Set(), archiveRevision: 0,
};

type ArchiveContext = {
  readonly readyClient: (targetId: string | null) => Promise<StudioClient>;
  readonly activeWorkspaceId: WorkspaceId | undefined;
  readonly marks: boolean;
};

type SessionIdentity = Pick<ConversationRef, "workspaceId" | "threadId" | "historyId" | "sessionId" | "previewThreadId">;

export function isArchiving(ids: ReadonlySet<string>, entry: SessionIdentity) {
  return ids.has(entry.threadId ?? "") || ids.has(entry.historyId ?? "")
    || ids.has(entry.sessionId ?? "") || ids.has(entry.previewThreadId ?? "");
}

function entryIds(entry: SessionMutationEntry): string[] {
  return [entry.threadId, entry.historyId, ...(entry.sessionId ? [entry.sessionId] : [])];
}

export function archiveIds(pending: ArchivePending): string[] {
  if (pending.kind === "preview") return [pending.threadId];
  if (pending.kind === "bound") return [pending.sessionId];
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
  // Copies of the same JSONL can share all three identifiers on one Host.
  private snapshots = new Map<string | undefined, ArchiveSnapshot>();

  constructor(
    private readonly targetId: string | null,
    private readonly surface: () => Document,
    private readonly onArchived?: (workspaceId: WorkspaceId | undefined, ids: ReadonlySet<string>) => void,
    private readonly directory?: () => SidebarDirectory | undefined,
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  getSnapshot = (workspaceId?: string) => this.snapshots.get(workspaceId) ?? EMPTY;

  isPending(entry: SessionIdentity, workspaceId = entry.workspaceId) {
    const snapshot = this.getSnapshot(entry.previewThreadId ? undefined : workspaceId);
    return isArchiving(snapshot.archivingIds, entry);
  }

  private publish(workspaceId: string | undefined, change: Partial<ArchiveSnapshot>) {
    this.snapshots.set(workspaceId, { ...this.getSnapshot(workspaceId), ...change });
    for (const listener of this.listeners) listener();
  }

  start(pending: ArchivePending, context: ArchiveContext): boolean {
    const ids = archiveIds(pending);
    const scope = pending.kind === "preview" ? undefined : pending.workspaceId;
    const { archivingIds } = this.getSnapshot(scope);
    if (ids.some(id => archivingIds.has(id))) return false;
    const ref = this.scope(pending);
    const workspaceId = ref?.workspaceId ?? (pending.kind === "real" ? pending.workspaceId : undefined);
    const project = workspaceId && this.directory?.()?.getProject(ref ? ref.targetId : this.targetId, workspaceId);
    const key = ref?.sessionId ?? (pending.kind === "real" && workspaceId
      ? historyRowKey(this.targetId, workspaceId, pending.entry.historyId) : undefined);
    if (key) project?.setArchiving(key, true);
    this.publish(scope, { archivingIds: new Set([...archivingIds, ...ids]) });
    const leave = async () => {
      const duration = motionMs("fast");
      if (!duration) return;
      if (pending.kind === "preview") await new Promise(resolve => setTimeout(resolve, motionMs("slow") - duration));
      if (key) project?.leave(key);
      await new Promise(resolve => setTimeout(resolve, duration));
    };
    void this.run(pending, ids, context, leave, ref).catch(error => this.failure(error, false)).finally(() => {
      if (key) project?.setArchiving(key, false);
      this.publish(scope, { archivingIds: without(this.getSnapshot(scope).archivingIds, ids) });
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
    const sessionId = pending.kind === "bound" ? pending.sessionId : pending.entry.sessionId;
    if (sessionId && pending.workspaceId) return { targetId: this.targetId, workspaceId: pending.workspaceId, sessionId };
  }

  private removeRow(workspaceId: WorkspaceId | undefined, entry: SessionMutationEntry) {
    if (!workspaceId) return;
    const directory = this.directory?.();
    if (entry.sessionId) directory?.tombstone({ targetId: this.targetId, workspaceId, sessionId: entry.sessionId });
    else directory?.getProject(this.targetId, workspaceId)?.setHistoryRemoved(entry.historyId, true);
  }

  deleted(workspaceId: WorkspaceId | undefined, entries: readonly SessionMutationEntry[]) {
    const snapshot = this.getSnapshot(workspaceId);
    const deletedSessions = new Set(snapshot.deletedSessions);
    for (const entry of entries) {
      this.removeRow(workspaceId, entry);
      for (const id of entryIds(entry)) deletedSessions.add(id);
    }
    this.publish(workspaceId, { deletedSessions, archiveRevision: snapshot.archiveRevision + 1 });
  }

  private async run(pending: ArchivePending, ids: string[], context: ArchiveContext, leave: () => Promise<void>, ref?: SessionScope) {
    if (pending.kind === "preview") {
      const { threadId } = pending;
      await leave();
      if (ref) this.directory?.()?.tombstone(ref);
      this.publish(undefined, { archivedPreviewThreads: new Set([...this.getSnapshot().archivedPreviewThreads, threadId]) });
      if (context.marks) this.success(pending, () => {
        if (ref) void this.directory?.()?.restore(ref);
        this.publish(undefined, { archivedPreviewThreads: without(this.getSnapshot().archivedPreviewThreads, ids) });
      });
      return;
    }

    const workspaceId = pending.workspaceId;
    const target = await context.readyClient(this.targetId);
    const entry = await this.withWorkspace(target, workspaceId, context, async client => {
      let entry: SessionMutationEntry;
      if (pending.kind === "bound") {
        const { sessionId, workspaceId } = pending;
        const result = await client.query("history.list", { sessionId, workspaceId, limit: 1 });
        const found = result.entries.find(row => row.sessionId === sessionId);
        if (!found) throw new ArchiveNotice("history.deleteHistoryPending");
        entry = found;
        ids.push(...entryIds(entry));
        this.publish(workspaceId, { archivingIds: new Set([...this.getSnapshot(workspaceId).archivingIds, ...ids]) });
      } else entry = pending.entry;
      const handle = await client.command("session.archive", { threadId: entry.threadId });
      await waitReceipt(client, handle.requestId);
      return entry;
    });
    await leave();
    this.removeRow(workspaceId, entry);
    this.onArchived?.(workspaceId, new Set(ids));
    const snapshot = this.getSnapshot(workspaceId);
    this.publish(workspaceId, { archivedIds: new Set([...snapshot.archivedIds, ...ids]), archiveRevision: snapshot.archiveRevision + 1 });
    this.success(entry, () => {
      void this.undo(entry, workspaceId, context).catch(error => this.failure(error, true));
    });
  }

  private async undo(entry: SessionMutationEntry, workspaceId: WorkspaceId | undefined, context: ArchiveContext) {
    const target = await context.readyClient(this.targetId);
    await this.withWorkspace(target, workspaceId, context, async client => {
      const handle = await client.command("session.unarchive", { threadId: entry.threadId });
      await waitReceipt(client, handle.requestId);
    });
    this.restored(entry, workspaceId);
  }

  restored(entry: SessionMutationEntry, workspaceId?: WorkspaceId) {
    const directory = this.directory?.();
    if (workspaceId && entry.sessionId) void directory?.restore({ targetId: this.targetId, workspaceId, sessionId: entry.sessionId });
    else if (workspaceId && directory && "getTarget" in directory) {
      directory.getProject(this.targetId, workspaceId)?.setHistoryRemoved(entry.historyId, false);
      void directory.getTarget(this.targetId)?.reconcile(workspaceId);
    }
    const snapshot = this.getSnapshot(workspaceId);
    this.publish(workspaceId, { archivedIds: without(snapshot.archivedIds, entryIds(entry)), archiveRevision: snapshot.archiveRevision + 1 });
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
