import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type {
  SessionHistoryEntry,
  SessionId,
  SessionHistoryReadModel,
  StudioClient,
  WorkspaceId,
} from "@omp-studio/client-contract";
import { invalidateProjectHistoryReads } from "../conversationWorkspace/projectReads";
import { sessionHistoryCacheWithPatch, type SessionHistoryMetadataPatch } from "../workbench/historyMetadataSync";
import { unifiedProjectKey } from "../workspaces/unifiedProjects";

export const PROJECT_HISTORY_INITIAL_LIMIT = 6;
export const PROJECT_HISTORY_PAGE_SIZE = 10;
export const PROJECT_HISTORY_QUERY_MAX = 200;

export type ProjectHistoryState = {
  readonly status: "loading" | "ready" | "error";
  readonly requestedLimit: number;
  readonly generation?: number | undefined;
  readonly model?: SessionHistoryReadModel;
  readonly error?: string;
};

export type ProjectHistoryCache = Readonly<Record<string, ProjectHistoryState>>;

export function withoutDeletedSessions(model: SessionHistoryReadModel, deleted: ReadonlySet<string>): SessionHistoryReadModel {
  const entries = model.entries.filter(entry => !deleted.has(entry.historyId) && !deleted.has(entry.sessionId ?? ""));
  return entries.length === model.entries.length ? model : { entries, total: Math.max(0, model.total - (model.entries.length - entries.length)) };
}

/** Stable effect key for the first streaming snapshot of one project/session.
 * Unrelated token snapshots keep the same key, so they cannot retrigger the
 * project history query until streaming stops and a later turn starts. */
export function streamingProjectHistoryRefreshKey(input: {
  readonly preview: boolean;
  readonly isStreaming: boolean | undefined;
  readonly sessionId: SessionId | undefined;
  readonly workspaceId: WorkspaceId | undefined;
}): string | undefined {
  if (input.preview || input.isStreaming !== true || input.sessionId === undefined || input.workspaceId === undefined) {
    return undefined;
  }
  return JSON.stringify([input.workspaceId, input.sessionId]);
}

export function projectHistoryOf(
  cache: ProjectHistoryCache,
  workspaceId: string,
): ProjectHistoryState | undefined {
  return cache[workspaceId];
}

export function projectHistoryEntries(
  cache: ProjectHistoryCache,
  workspaceId: string,
): ReadonlyArray<SessionHistoryReadModel["entries"][number]> {
  return cache[workspaceId]?.model?.entries ?? [];
}

type HistoryClient = Pick<StudioClient, "query">;
type HistorySource = HistoryClient | (() => Promise<HistoryClient>);
type HistoryRequest = {
  readonly generation: number | undefined;
  readonly limit: number;
  result?: Promise<SessionHistoryReadModel | undefined>;
};

// Several page slots can describe one family. Count a shared off-page parent
// once too. The sidebar resolves its row separately using the exact session ID.
function familyCount(entries: readonly SessionHistoryEntry[]): number {
  const roots = new Set<string>();
  const children = new Set<SessionId>();
  for (const entry of entries) {
    const parent = entry.parentSessionId ?? entry.forkedFromSessionId;
    roots.add(parent ?? entry.sessionId ?? entry.historyId);
    if (parent && entry.sessionId) children.add(entry.sessionId);
  }
  for (const child of children) roots.delete(child);
  return roots.size;
}

export class ProjectHistoryStore {
  private cache: ProjectHistoryCache = {};
  private projectedCache: ProjectHistoryCache = {};
  private projectedSource: ProjectHistoryCache | undefined;
  deletedSessions: ReadonlySet<string> = new Set();
  private requests = new Map<string, HistoryRequest>();
  private listeners = new Set<() => void>();

  constructor(readonly targetId: string | null = null) {}

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  getProject = (workspaceId: WorkspaceId) => this.cache[unifiedProjectKey(this.targetId, workspaceId)];

  /** Current-target consumers such as activity notifications already scope by workspace. */
  getWorkspaceSnapshot = (): ProjectHistoryCache => {
    if (this.projectedSource !== this.cache) {
      this.projectedSource = this.cache;
      const prefixLength = unifiedProjectKey(this.targetId, "").length;
      this.projectedCache = Object.fromEntries(Object.entries(this.cache).map(([key, state]) => [key.slice(prefixLength), state]));
    }
    return this.projectedCache;
  };

  private setCache = (action: ProjectHistoryCache | ((previous: ProjectHistoryCache) => ProjectHistoryCache)) => {
    const next = typeof action === "function" ? action(this.cache) : action;
    if (next === this.cache) return;
    this.cache = next;
    for (const listener of this.listeners) listener();
  };
  patchSession = (sessionId: SessionId, patch: SessionHistoryMetadataPatch): void => {
    if (patch.title !== undefined && patch.title.trim().length === 0) return;
    this.setCache(previous => sessionHistoryCacheWithPatch(previous, sessionId, patch));
  };
  evictSessions = (entries: readonly SessionHistoryEntry[]): void => {
    const removed = new Set<string>();
    for (const entry of entries) {
      removed.add(entry.historyId);
      if (entry.sessionId) removed.add(entry.sessionId);
    }
    this.setCache(previous => Object.fromEntries(Object.entries(previous).map(([key, state]) => [
      key, state.model ? { ...state, model: withoutDeletedSessions(state.model, removed) } : state,
    ])));
  };
  removeSessions = (entries: readonly SessionHistoryEntry[]): void => {
    const deleted = new Set(this.deletedSessions);
    for (const entry of entries) {
      deleted.add(entry.historyId);
      if (entry.sessionId) deleted.add(entry.sessionId);
    }
    this.deletedSessions = deleted;
    this.setCache(previous => Object.fromEntries(Object.entries(previous).map(([key, state]) => [
      key, state.model ? { ...state, model: withoutDeletedSessions(state.model, deleted) } : state,
    ])));
  };

  load = async (
    workspaceId: WorkspaceId,
    source: HistorySource,
    requestedLimit = PROJECT_HISTORY_INITIAL_LIMIT,
    { force = false, generation }: { force?: boolean; generation?: number | undefined } = {},
  ): Promise<SessionHistoryReadModel | undefined> => {
    const key = unifiedProjectKey(this.targetId, workspaceId);
    const limit = Math.min(PROJECT_HISTORY_QUERY_MAX, Math.max(1, Math.floor(requestedLimit)));
    const current = this.cache[key];
    const pending = this.requests.get(key);
    if (!force && pending?.result && pending.generation === generation && pending.limit >= limit) return pending.result;
    if (!force && current?.status === "ready" && current.generation === generation && current.requestedLimit >= limit) return current.model;

    const request: HistoryRequest = { generation, limit };
    this.requests.set(key, request);
    const retained = current?.generation === generation ? current?.model : undefined;
    const loading: ProjectHistoryState = { status: "loading", requestedLimit: limit, generation, ...(retained ? { model: retained } : {}) };
    this.setCache(previous => ({ ...previous, [key]: loading }));
    request.result = (async () => {
      try {
        const client = typeof source === "function" ? await source() : source;
        if (this.requests.get(key) !== request) return undefined;
        if (force) invalidateProjectHistoryReads(client as Pick<StudioClient, "query" | "subscribe">, workspaceId);
        // A fork family takes one top-level slot even if several entries share its parent.
        let pageSize = Math.max(limit, retained?.entries.length ?? 0);
        let model: SessionHistoryReadModel;
        for (;;) {
          const result = await client.query("history.list", { workspaceId, limit: pageSize, status: "active" });
          if (this.requests.get(key) !== request) return undefined;
          model = withoutDeletedSessions(result, this.deletedSessions);
          if (result.entries.length < pageSize || result.entries.length >= result.total ||
              pageSize >= PROJECT_HISTORY_QUERY_MAX || familyCount(result.entries) >= limit) break;
          pageSize = Math.min(result.total, PROJECT_HISTORY_QUERY_MAX, Math.max(pageSize * 2, pageSize + PROJECT_HISTORY_PAGE_SIZE));
        }
        this.setCache(previous => ({ ...previous, [key]: { ...loading, status: "ready", model } }));
        return model;
      } catch (cause) {
        if (this.requests.get(key) !== request) return undefined;
        const error = this.targetId === null && cause instanceof Error ? cause.message : undefined;
        this.setCache(previous => ({ ...previous, [key]: { ...previous[key]!, status: "error", ...(error ? { error } : {}) } }));
        return undefined;
      } finally {
        if (this.requests.get(key) === request) this.requests.delete(key);
      }
    })();
    return request.result;
  };

  clear = (workspaceId?: WorkspaceId): void => {
    if (workspaceId === undefined) {
      this.requests.clear();
      this.setCache({});
      return;
    }
    const key = unifiedProjectKey(this.targetId, workspaceId);
    this.requests.delete(key);
    const { [key]: _removed, ...remaining } = this.cache;
    this.setCache(remaining);
  };
}

/**
 * Active history scoped to the current target. Other targets can load their
 * buckets through the same store even when their conversation view is closed.
 *
 * A project is queried only when its row is expanded. Each request updates
 * only its own cache key, so expanding A and B concurrently cannot replace
 * either project's rows with the other's result. Preview callers never query
 * Host; the fixture branch remains entirely in AppSidebar.
 */
export function useProjectHistories({
  client,
  preview,
  shared,
  generation,
}: {
  readonly client: HistoryClient;
  readonly preview: boolean;
  readonly shared?: ProjectHistoryStore | undefined;
  readonly generation?: number | undefined;
}): {
  readonly cache: ProjectHistoryCache;
  readonly load: (workspaceId: WorkspaceId, limit?: number) => Promise<SessionHistoryReadModel | undefined>;
  readonly refresh: (workspaceId: WorkspaceId) => Promise<SessionHistoryReadModel | undefined>;
  readonly patchSession: (sessionId: SessionId, patch: SessionHistoryMetadataPatch) => void;
  readonly deletedSessions: ReadonlySet<string>;
  readonly evictSessions: (entries: readonly SessionHistoryEntry[]) => void;
  readonly removeSessions: (entries: readonly SessionHistoryEntry[]) => void;
  readonly clear: (workspaceId?: WorkspaceId) => void;
} {
  const [own] = useState(() => new ProjectHistoryStore());
  const store = shared ?? own;
  const cache = useSyncExternalStore(store.subscribe, store.getWorkspaceSnapshot);
  const previousPreviewRef = useRef(preview);

  useEffect(() => {
    if (previousPreviewRef.current === preview) return;
    previousPreviewRef.current = preview;
    store.clear();
  }, [preview, store]);

  const load = useCallback(async (
    workspaceId: WorkspaceId,
    requestedLimit = PROJECT_HISTORY_INITIAL_LIMIT,
    force = false,
  ) => preview ? undefined : store.load(workspaceId, client, requestedLimit, { force, generation }), [client, generation, preview, store]);

  const refresh = useCallback(async (workspaceId: WorkspaceId) => {
    if (preview) return undefined;
    const current = store.getProject(workspaceId);
    return await load(workspaceId, current?.requestedLimit ?? PROJECT_HISTORY_INITIAL_LIMIT, true);
  }, [load, preview, store]);

  return { cache, load, refresh, patchSession: store.patchSession, deletedSessions: store.deletedSessions, evictSessions: store.evictSessions, removeSessions: store.removeSessions, clear: store.clear };
}
