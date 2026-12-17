import { MemoryClientTransport, StudioClientImpl } from "@omp-studio/client";
import type {
  ClientBootstrap, ClientEvent, ClientQueryResponse, EventCursor, HistoryCatalogChange, HistoryEntryId,
  OutboxEntry, QueryInput, QueryName, QueryResult, ResidentSessionRow, SessionDirectoryIndexEntry,
  SessionDirectoryIndexResult, SessionHistoryBranchSummary, SessionId, ThreadId, WorkspaceId,
} from "@omp-studio/client-contract";
import { contractFixtures } from "@omp-studio/testkit";
import { afterEach, vi } from "vitest";
import type { ProjectDirectoryStore } from "../projectStore";
import { TargetDirectoryController, type TargetOptions } from "../targetController";
import type { TargetId } from "../types";

export const A = "project-a" as WorkspaceId;
export const B = "project-b" as WorkspaceId;
export const id = (value: string) => value as SessionId;
export const time = (n: number) => new Date(n).toISOString();
export const entry = (name: string, at = 1000, patch: Partial<SessionDirectoryIndexEntry> = {}): SessionDirectoryIndexEntry => ({
  sessionId: id(name), historyId: `h:${name}` as HistoryEntryId, threadId: `t:${name}` as ThreadId,
  title: name, startedAt: time(0), lastActiveAt: time(at), status: "active", localBranchCount: 0, pinned: false, ...patch,
});
export const resident = (name: string, phase: ResidentSessionRow["phase"], patch: Partial<ResidentSessionRow> = {}): ResidentSessionRow =>
  ({ sessionId: id(name), workspaceId: A, phase, pendingMessages: 0, lastActivityAt: time(1000), ...patch });
export const branch = (leafId: string, firstPrompt = leafId): SessionHistoryBranchSummary =>
  ({ branchId: leafId, leafId, firstPrompt, depth: 1, lastActiveAt: time(1000), isActive: false });
export const page = (workspaceId: WorkspaceId, revision: number, entries: readonly SessionDirectoryIndexEntry[],
  patch: Partial<SessionDirectoryIndexResult> = {}): SessionDirectoryIndexResult => ({
  ...contractFixtures.bootstrap.authority, workspaceId, workspaceRevision: revision, detailsRevision: revision,
  entries, totalSessions: entries.length, extraEntries: [], ...patch,
});
export const threads = (store: ProjectDirectoryStore) => store.getSnapshot().bodyRows.filter(row => row.kind === "thread");
export const titles = (store: ProjectDirectoryStore) => threads(store).map(row => row.title);
export const draft = (key: string, updatedAt = 500, workspaceId = A) => ({ key, workspaceId, titlePreview: key, updatedAt });
export const delivery = (phase: OutboxEntry["phase"], patch: Partial<OutboxEntry> = {}): OutboxEntry =>
  ({ workspaceId: A, draftId: "draft", id: "submit", phase, ...patch });

const disposals: (() => void | Promise<void>)[] = [];
export function track<T extends { dispose(): void }>(item: T): T {
  disposals.push(() => item.dispose());
  return item;
}
afterEach(async () => {
  for (const dispose of disposals.splice(0).reverse()) await dispose();
  vi.useRealTimers();
});

export function target(targetId: TargetId = null, options: Partial<TargetOptions> = {}) {
  return track(new TargetDirectoryController(targetId, { language: "en", ...options }));
}

type Read<K extends QueryName> = (input: QueryInput<K>) => QueryResult<K> | Promise<QueryResult<K>>;
export function host(modern = true) {
  let cursor = 0;
  const boot: ClientBootstrap = {
    ...contractFixtures.bootstrap, ...(modern && { historyDirectory: true }),
    residents: { residents: [], generatedAt: time(0) },
  };
  const reads = {
    "history.directoryIndex": vi.fn<Read<"history.directoryIndex">>(input => page(input.workspaceId, 1, [])),
    "history.directoryDetails": vi.fn<Read<"history.directoryDetails">>(input => ({ workspaceId: input.workspaceId, detailsRevision: 1, rows: [] })),
    "history.list": vi.fn<Read<"history.list">>(() => ({ entries: [], total: 0 })),
    "history.locate": vi.fn<Read<"history.locate">>(() => []),
    "conversation.outbox.get": vi.fn<Read<"conversation.outbox.get">>(() => []),
  };
  const ready = new Set<() => void>();
  let baseline = boot;
  const transport = new MemoryClientTransport({
    bootstrap: () => ({ ...baseline, cursor: String(cursor) as EventCursor }),
    query: async ({ queryName, input }) => {
      const read = reads[queryName as keyof typeof reads];
      const result = await read(input as never);
      return { ok: true, queryName, result } as ClientQueryResponse<typeof queryName>;
    },
  });
  const client = new StudioClientImpl(Object.assign(transport, {
    onEventsReady: (listener: () => void) => {
      ready.add(listener);
      return () => { ready.delete(listener); };
    },
  }));
  disposals.push(() => client.close());
  function emit(payload: object) {
    transport.emit({ stateVersion: baseline.stateVersion, authorityEpoch: baseline.authority.authorityEpoch,
      occurredAt: time(0), cursor: String(++cursor), ...payload } as ClientEvent);
  }
  return {
    client, reads, index: reads["history.directoryIndex"], details: reads["history.directoryDetails"], boot,
    bootstrap(value: ClientBootstrap) { baseline = value; },
    ready: () => { for (const listener of ready) listener(); },
    change(workspaceId: WorkspaceId, revision: number, patch: Partial<HistoryCatalogChange> = {}) {
      const change: HistoryCatalogChange = { globalRevision: revision, workspaceId, workspaceRevision: revision,
        detailsRevision: revision, reason: "updated", ...patch };
      emit({ kind: "history.changed", change });
    },
    emit,
  };
}
