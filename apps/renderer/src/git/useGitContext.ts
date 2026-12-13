import { useEffect, useMemo, useState } from "react";
import type { QueryResult, StudioClient, WorkspaceId } from "@omp-studio/client-contract";
import { getConnectionCached, invalidateConnectionCached, readConnectionCached } from "../conversationWorkspace/projectReads";

type Context = {
  head?: QueryResult<"git.repository.head">;
  stats?: QueryResult<"git.repository.changesSummary">;
  failed?: boolean;
};

export function useGitContext(client: StudioClient, workspaceId?: WorkspaceId) {
  const initial = useMemo((): Context => {
    if (!workspaceId) return {};
    const head = getConnectionCached<Context["head"]>(client, "git.repository.head", { workspaceId });
    const stats = getConnectionCached<Context["stats"]>(client, "git.repository.changesSummary", { workspaceId });
    return { ...(head && { head }), ...(stats && { stats }) };
  }, [client, workspaceId]);
  const [view, setView] = useState({ initial, value: initial });
  useEffect(() => {
    if (!workspaceId) return;
    let generation = 0;
    function refresh(invalidate: boolean) {
      const current = ++generation;
      const merge = (patch: Context) => {
        if (current === generation) setView(previous => ({ initial,
          value: { ...(previous.initial === initial ? previous.value : initial), ...patch } }));
      };
      const input = { workspaceId: workspaceId! };
      if (invalidate) {
        invalidateConnectionCached(client, input.workspaceId, "git.repository.");
        setView({ initial, value: {} });
      }
      const read = <K extends "git.repository.head" | "git.repository.changesSummary">(name: K) =>
        readConnectionCached(client, name, input, () => client.query(name, input), 120_000, "revalidate");
      void read("git.repository.head").then(head => merge({ head, failed: false }), () => merge({ failed: true }));
      void read("git.repository.changesSummary").then(stats => merge({ stats }), () => {});
    }
    refresh(false);
    const focus = () => refresh(false);
    window.addEventListener("focus", focus);
    const off = client.subscribe({ scope: "all" }, event => {
      if (event.kind === "git.repository.changed" && event.repository.workspaceId === workspaceId) refresh(true);
    });
    return () => { generation++; off(); window.removeEventListener("focus", focus); };
  }, [client, workspaceId, initial]);
  return view.initial === initial ? view.value : initial;
}
