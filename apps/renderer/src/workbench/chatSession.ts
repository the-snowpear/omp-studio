import { CHAT_WORKSPACE_ID, type SessionId, type StudioClient } from "@omp-studio/client-contract";
import { ensureSelectedSessionActive } from "../sessionLifecycle";

/** A history row can be cold even though bootstrap already knows its selected ID. */
export async function withLocalChatSession<T>(
  host: StudioClient, sessionId: SessionId, action: (client: StudioClient) => Promise<T>, unavailable: string,
): Promise<T> {
  if (!host.openContext) throw new Error(unavailable);
  const client = await host.openContext({ workspaceId: CHAT_WORKSPACE_ID, sessionId });
  try {
    const boot = await client.bootstrap();
    if (boot.snapshot?.sessionId !== sessionId) {
      const threadId = (boot.selected?.sessionId === sessionId ? boot.selected.threadId : undefined)
        ?? (await client.query("history.locate", { sessionId, workspaceId: CHAT_WORKSPACE_ID }))[0]?.entry.threadId;
      await ensureSelectedSessionActive(client, { selectedSessionId: sessionId, ...(threadId ? { selectedThreadId: threadId } : {}) });
    }
    return await action(client);
  } finally {
    await client.close();
  }
}
