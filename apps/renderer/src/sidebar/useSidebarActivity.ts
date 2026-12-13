import { useEffect, useRef, useState } from "react";
import type { ResidentSessionRow, SessionHistoryEntry, SessionId, StudioClient, WorkspaceId } from "@omp-studio/client-contract";
import type { ProjectHistoryCache } from "./useProjectHistories";

const RECENT_TURN_MS = 10 * 60_000;
type Ended = { workspaceId: WorkspaceId; expires: number };
type Located = { workspaceId: WorkspaceId; entry: SessionHistoryEntry };
type PendingSource = { workspaceId: string | undefined; sessionId: string | undefined };
type Lookup = { workspaceId: WorkspaceId; missing: SessionId[]; listed: SessionId[] };

export function useSidebarActivity(client: StudioClient, residents: readonly ResidentSessionRow[] | undefined,
  histories: ProjectHistoryCache | undefined, expanded: ReadonlySet<string>, preview: boolean, pendingSources: readonly PendingSource[]) {
  const previous = useRef(new Map<SessionId, ResidentSessionRow["phase"]>());
  const [ended, setEnded] = useState(() => new Map<SessionId, Ended>());
  useEffect(() => {
    previous.current.clear();
    setEnded(new Map());
  }, [client, preview]);
  useEffect(() => {
    if (preview || !residents) return;
    const before = previous.current;
    previous.current = new Map(residents.map(row => [row.sessionId, row.phase]));
    const now = Date.now();
    setEnded(current => {
      let next = current;
      for (const row of residents) {
        const last = before.get(row.sessionId);
        if (row.phase === "idle" && last && last !== "idle") {
          if (row.lastTurnError === true) {
            if (next.has(row.sessionId)) {
              if (current === next) next = new Map(current);
              next.delete(row.sessionId);
            }
          } else {
            if (current === next) next = new Map(current);
            next.set(row.sessionId, { workspaceId: row.workspaceId, expires: now + RECENT_TURN_MS });
          }
        } else if ((row.phase !== "idle" || row.lastTurnError === true) && next.has(row.sessionId)) {
          if (current === next) next = new Map(current);
          next.delete(row.sessionId);
        }
      }
      return next;
    });
  }, [client, residents, preview]);
  useEffect(() => {
    if (!ended.size) return;
    const until = Math.min(...Array.from(ended.values(), row => row.expires));
    const timer = setTimeout(() => setEnded(current => new Map([...current].filter(([, row]) => row.expires > Date.now()))), Math.max(0, until - Date.now()));
    return () => clearTimeout(timer);
  }, [ended]);

  const extra = useOffPageSessions(client, preview ? undefined : histories, expanded, { pendingSources, ended, residents });
  return { ended, extra };
}

/** Read missing ancestors on the client that owns the page, without moving its cursor. */
export function useOffPageSessions(source: StudioClient | (() => Promise<StudioClient>),
  histories: ProjectHistoryCache | undefined, expanded: ReadonlySet<string>,
  activity?: {
    pendingSources: readonly PendingSource[];
    ended: ReadonlyMap<SessionId, Ended>;
    residents: readonly ResidentSessionRow[] | undefined;
  }) {
  // Resolve off-page residents and fork ancestors through the same scoped lookup.
  // Keep these rows separate from the page so they never advance its cursor.
  const requests: Lookup[] = [];
  if (histories) {
    for (const workspace of expanded) {
      const history = histories[workspace];
      if (!history?.model) continue;
      const wanted = new Set<SessionId>();
      const listed = new Set<SessionId>();
      for (const entry of history.model.entries) {
        if (entry.sessionId) listed.add(entry.sessionId);
        const parent = entry.parentSessionId ?? entry.forkedFromSessionId;
        if (parent) wanted.add(parent);
      }
      for (const { workspaceId, sessionId } of activity?.pendingSources ?? []) {
        if (workspaceId === workspace && sessionId) wanted.add(sessionId as SessionId);
      }
      for (const [id, row] of activity?.ended ?? []) if (row.workspaceId === workspace) wanted.add(id);
      for (const row of activity?.residents ?? []) {
        if (row.workspaceId === workspace && (row.phase === "running" || row.phase === "compacting" || row.lastTurnError)) wanted.add(row.sessionId);
      }
      const missing = [...wanted].filter(id => !listed.has(id));
      if (missing.length) requests.push({ workspaceId: workspace as WorkspaceId, missing, listed: [...listed] });
    }
  }
  const missingKey = JSON.stringify(requests);
  const [located, setLocated] = useState<{ owner: typeof source; key: string; rows: Located[] }>();
  const current = located?.owner === source && located.key === missingKey ? located.rows : undefined;
  const refreshing = current !== undefined && requests.some(({ workspaceId }) => histories?.[workspaceId]?.status === "loading");
  useEffect(() => {
    // The page stays mounted during refresh. Keep its ancestors visible too,
    // then recheck them when the new page arrives (a source may be archived).
    if (refreshing) return;
    let live = true;
    const lookups: Lookup[] = JSON.parse(missingKey);
    if (!lookups.length) { setLocated(undefined); return; }
    const resolve = async (client: StudioClient, { workspaceId, missing, listed }: Lookup) => {
      const seen = new Set(listed);
      const rows: Located[] = [];
      async function visit(sessionId: SessionId): Promise<void> {
        if (!live || seen.has(sessionId)) return;
        seen.add(sessionId);
        try {
          const model = await client.query("history.list", { workspaceId, sessionId, status: "active", limit: 1 });
          const entry = model.entries.find(row => row.sessionId === sessionId);
          if (!entry) return;
          rows.push({ workspaceId, entry });
          const parent = entry.parentSessionId ?? entry.forkedFromSessionId;
          if (parent) await visit(parent);
        } catch { /* Keep the available rows when a source cannot be read. */ }
      }
      await Promise.all(missing.map(visit));
      return rows;
    };
    void (async () => {
      let client: StudioClient;
      try { client = typeof source === "function" ? await source() : source; }
      catch { return; }
      const groups = await Promise.all(lookups.map(lookup => resolve(client, lookup)));
      if (live) setLocated({ owner: source, key: missingKey, rows: groups.flat() });
    })();
    return () => { live = false; };
  }, [source, missingKey, refreshing]);
  return current ?? [];
}
