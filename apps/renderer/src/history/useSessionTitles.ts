import { useEffect, useRef, useState } from "react";
import type { StudioClient, WorkspaceId } from "@omp-studio/client-contract";
import type {
  SessionTitleRow,
  SessionTitlesResult,
} from "@omp-studio/studio-protocol";
import { translate, useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { waitReceipt, hostErrorMessage } from "../hostError";
import type { NativeHistoryContext } from "./NativeArchivePane";
import { projectReadsFor, readConnectionCached } from "../conversationWorkspace/projectReads";

const TITLE_BATCH_LIMIT = 32;
const TITLE_CACHE_TTL_MS = 5_000;
const TITLE_CACHE_LIMIT = 4 * TITLE_BATCH_LIMIT;
type CachedTitleEntry = { readonly row: SessionTitleRow | undefined; readonly expiresAt: number };
type PendingTitle = ReturnType<typeof Promise.withResolvers<SessionTitleRow | undefined>> & { readonly key: string };
type TitleBatchState = {
  sessionId: string;
  entries: Map<string, CachedTitleEntry>;
  pending: Map<string, Promise<SessionTitleRow | undefined>>;
  queued: Map<string, PendingTitle[]>;
};
const sharedTitleCaches = new WeakMap<StudioClient, TitleBatchState>();

function stateForClient(client: StudioClient, sessionId: string): TitleBatchState {
  let state = sharedTitleCaches.get(client);
  if (!state || state.sessionId !== sessionId) {
    state = { sessionId, entries: new Map(), pending: new Map(), queued: new Map() };
    sharedTitleCaches.set(client, state);
  }
  return state;
}

async function flushTitleBatch(client: StudioClient, state: TitleBatchState) {
  const queued = state.queued;
  state.queued = new Map();
  const ids = [...queued.keys()];
  for (let offset = 0; offset < ids.length; offset += TITLE_BATCH_LIMIT) {
    const batch = ids.slice(offset, offset + TITLE_BATCH_LIMIT);
    try {
      const handle = await client.command("session.titles.inspect", { sessionId: state.sessionId, targetSessionIds: batch });
      const { result } = await waitReceipt<{ result: SessionTitlesResult }>(client, handle.requestId);
      const rows = new Map(result.rows.map(row => [row.sessionId, row]));
      const now = Date.now();
      for (const id of batch) {
        const row = rows.get(id);
        // Do not hold an untitled inspection in cache for the full 5s TTL when
        // the caller already has a non-empty title or the session is still being named.
        const expiresAt = row?.title ? now + TITLE_CACHE_TTL_MS : now + 400;
        for (const request of queued.get(id)!) {
          // Standalone consumers have no shared connection binding. Workspace
          // views retain only DTOs in ConnectionReads, never this client's state.
          if (!projectReadsFor(client)) {
            state.entries.delete(request.key);
            state.entries.set(request.key, { row, expiresAt });
          }
          request.resolve(row);
        }
      }
      while (state.entries.size > TITLE_CACHE_LIMIT) state.entries.delete(state.entries.keys().next().value!);
    } catch (cause) {
      for (const id of batch) for (const request of queued.get(id)!) request.reject(cause);
    } finally {
      for (const id of batch) for (const request of queued.get(id)!) state.pending.delete(request.key);
    }
  }
}

async function inspectSharedTitles(client: StudioClient, sessionId: string, pairs: readonly [string, string | undefined][], force: boolean): Promise<ReadonlyMap<string, SessionTitleRow>> {
  const state = stateForClient(client, sessionId);
  const now = Date.now();
  const entries = new Map(pairs.filter(([id]) => id));
  const rows = await Promise.all([...entries].map(async ([id, title]) => {
    const key = JSON.stringify([id, title]);
    const entry = projectReadsFor(client) ? undefined : state.entries.get(key);
    if (!force && entry && entry.expiresAt > now) return entry.row;
    return readConnectionCached(client, "session.titles.inspect", { sessionId: id, key: title }, () => {
      const inFlight = state.pending.get(key);
      if (inFlight) return inFlight;
      const request = { key, ...Promise.withResolvers<SessionTitleRow | undefined>() };
      if (state.queued.size === 0) queueMicrotask(() => { void flushTitleBatch(client, state); });
      const waiting = state.queued.get(id) ?? [];
      waiting.push(request);
      state.queued.set(id, waiting);
      state.pending.set(key, request.promise);
      return request.promise;
    }, row => row?.title ? TITLE_CACHE_TTL_MS : 400, force);
  }));
  return new Map(rows.flatMap(row => row ? [[row.sessionId, row] as const] : []));
}

export function useSessionTitles(
  client: StudioClient | undefined,
  context: NativeHistoryContext | undefined,
  targets: readonly { id: string; title?: string | undefined }[],
  visible = true,
  workspaceId?: WorkspaceId,
) {
  const { resolvedLanguage } = useI18n();
  const previous = useRef<{ client: StudioClient; scope: string; titles: Map<string, string | undefined> } | undefined>(undefined);
  const { preview } = usePreviewMode();
  const [rows, setRows] = useState<ReadonlyMap<string, SessionTitleRow>>(
      new Map(),
    ),
    [error, setError] = useState("");
  const key = JSON.stringify(
    targets.slice(0, workspaceId ? targets.length : TITLE_BATCH_LIMIT).map((row) => [row.id, row.title]),
  );
  const enabled = !!(
    client &&
    context?.available &&
    context.sessionId &&
    context.capabilities?.capabilities.some(
      (row) =>
        row.id === "session.titles.inspect" && row.grade !== "unavailable",
    )
  );
  useEffect(() => {
    if (preview || !enabled || !client || !context?.sessionId) {
      previous.current = undefined;
      setRows(new Map());
      setError("");
      return;
    }
    if (!visible) return;
    const sessionId = context.sessionId;
    const scope = JSON.stringify([workspaceId, sessionId]);
    const pairs = new Map<string, string | undefined>(JSON.parse(key));
    const prior = previous.current;
    const retained = prior?.client === client && prior.scope === scope ? prior.titles : undefined;
    const titles = new Map<string, string | undefined>();
    const dirty = new Set<string>();
    for (const [id, title] of pairs) {
      if (retained?.has(id) && retained.get(id) === title) titles.set(id, title);
      else if (id) dirty.add(id);
    }
    previous.current = { client, scope, titles };
    setRows(old => new Map([...old].filter(([id]) => titles.has(id))));
    setError("");
    let current = true, inFlight = false, force = false;
    const refresh = async () => {
      if (document.hidden || inFlight || !current || !dirty.size) return;
      inFlight = true;
      const batch = [...dirty].map(id => [id, pairs.get(id)] as [string, string | undefined]);
      const bypass = force;
      dirty.clear();
      force = false;
      try {
        const resolved = await inspectSharedTitles(client, sessionId, batch, bypass);
        if (!current) return;
        for (const [id, title] of batch) titles.set(id, title);
        setRows(old => {
          const next = new Map(old);
          for (const [id] of batch) {
            const row = resolved.get(id);
            if (row) next.set(id, row);
            else next.delete(id);
          }
          return next;
        });
        setError("");
      } catch (cause) {
        // A transient failure cannot revoke metadata we already displayed.
        if (current) setError(hostErrorMessage(cause, translate(resolvedLanguage, "sidebar.titleUnavailable")));
      } finally {
        inFlight = false;
        if (dirty.size) void refresh();
      }
    };
    const unsubscribe = client.subscribe?.({ scope: "all" }, event => {
      if (event.kind !== "history.changed") return;
      const change = event.change;
      if (workspaceId && change.workspaceId && workspaceId !== change.workspaceId) return;
      for (const id of change.sessionIds ?? pairs.keys()) if (pairs.has(id)) dirty.add(id);
      force = true;
      void refresh();
    });
    const onVisible = () => { void refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    void refresh();
    return () => {
      current = false;
      unsubscribe?.();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [client, context?.sessionId, enabled, key, visible, preview, workspaceId, resolvedLanguage]);
  return { rows, error };
}
