import { useEffect, useMemo, useState } from "react";
import type { QueryResult, StudioClient, WorkspaceId } from "@omp-studio/client-contract";
import { useI18n } from "../i18n";
import { useConversationDom } from "../conversationWorkspace/Context";
import { getConnectionCached, invalidateConnectionCached, readConnectionCached } from "../conversationWorkspace/projectReads";

type Context = {
  head?: QueryResult<"git.repository.head">;
  stats?: QueryResult<"git.repository.changesSummary">;
  failed?: boolean;
};

export function useGitContext(client: StudioClient, workspaceId?: WorkspaceId) {
  const { resolvedLanguage: locale } = useI18n();
  const { window } = useConversationDom();
  const initial = useMemo((): Context => {
    if (!workspaceId) return {};
    const head = getConnectionCached<Context["head"]>(client, "git.repository.head", { workspaceId, locale });
    const stats = getConnectionCached<Context["stats"]>(client, "git.repository.changesSummary", { workspaceId });
    return { ...(head && { head }), ...(stats && { stats }) };
  }, [client, workspaceId, locale]);
  const [view, setView] = useState({ initial, value: initial });
  useEffect(() => {
    if (!workspaceId) return;
    const input = { workspaceId };
    let generation = 0;
    function refresh(invalidate?: "head" | "stats") {
      const current = ++generation;
      const merge = (patch: Context) => {
        if (current === generation) setView(previous => ({ initial,
          value: { ...(previous.initial === initial ? previous.value : initial), ...patch } }));
      };
      if (invalidate) {
        invalidateConnectionCached(client, input.workspaceId, invalidate === "stats" ? "git.repository.changesSummary" : "git.repository.");
        setView(previous => {
          const head = previous.initial === initial ? previous.value.head : initial.head;
          return { initial, value: invalidate === "stats" && head ? { head } : {} };
        });
      }
      const read = <K extends "git.repository.head" | "git.repository.changesSummary">(name: K) =>
        readConnectionCached(client, name, name === "git.repository.head" ? { ...input, locale } : input, () => client.query(name, input), 120_000, "revalidate");
      void read("git.repository.head").then(head => merge({ head, failed: false }), () => merge({ failed: true }));
      void read("git.repository.changesSummary").then(stats => merge({ stats }), () => {});
    }
    refresh();
    const focus = () => refresh();
    window.addEventListener("focus", focus);
    const off = client.subscribe({ scope: "all" }, event => {
      if (event.kind === "git.repository.changed" && event.repository.workspaceId === workspaceId) refresh("head");
      if (event.kind === "command.receipt" && event.receipt.status === "completed" &&
          /^(workspace\.(file|directory)\.|fs\.)/.test(event.receipt.commandName)) refresh("stats");
    });
    return () => { generation++; off(); window.removeEventListener("focus", focus); };
  }, [client, workspaceId, initial, locale, window]);
  return view.initial === initial ? view.value : initial;
}
