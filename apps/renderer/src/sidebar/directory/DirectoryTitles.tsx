import { useEffect } from "react";
import { useSessionTitles } from "../../history/useSessionTitles";
import type { DirectoryClient } from "./targetController";
import type { ProjectDirectoryStore } from "./projectStore";
import type { UnifiedConversationRow } from "./types";

/** One batch subscription per visible project. Never borrow the selected
 * document's Runtime to inspect an unrelated workspace. */
export function DirectoryTitles({ client, store, rows }: {
  client: DirectoryClient; store: ProjectDirectoryStore; rows: readonly UnifiedConversationRow[];
}) {
  const boot = client.currentBootstrap?.();
  const state = client.getState?.();
  const selection = state?.connection.selected ?? boot?.selected;
  const available = selection?.workspaceId === store.workspaceId
    && (state?.connection.runtime ?? boot?.runtime)?.status === "connected";
  const metadata = useSessionTitles(client, {
    sessionId: state?.entities.snapshot?.sessionId ?? boot?.snapshot?.sessionId ?? selection?.sessionId,
    available, capabilities: state?.connection.capabilityManifest ?? boot?.capabilityManifest,
  }, rows.flatMap(row => row.sessionId ? [{ id: row.sessionId, title: row.title }] : []), true, store.workspaceId);
  useEffect(() => { store.setTitleMarks(metadata.rows); }, [store, metadata.rows]);
  return null;
}
