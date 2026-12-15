import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { SessionId, StudioClient, ThreadId, WorkspaceId } from "@omp-studio/client-contract";
import { contractFixtures } from "@omp-studio/testkit";
import { useSessionRename } from "./useSessionRename";

it("generates a title on the requested history row without replacing the active session", async () => {
  const history = contractFixtures.queryResponses["history.list"];
  if (!history.ok) throw new Error("Expected session history");
  const selected = history.result.entries[0]!;
  const row = { sessionId: "other" as SessionId, threadId: "other-thread" as ThreadId, workspaceId: "other-project" as WorkspaceId };
  const active = { command: vi.fn() } as unknown as StudioClient;
  const command = vi.fn(async (name: string) => ({ requestId: name }));
  const scoped = {
    command,
    getState: () => ({ commands: {
      "session.resume": { status: "completed", result: { sessionId: row.sessionId } },
      "operator.invoke": { status: "completed", result: { snapshot: { sessionId: row.sessionId, sessionTitle: "Generated" } } },
    } }),
  } as unknown as StudioClient;
  const patch = vi.fn(), ensureWorkspaceActive = vi.fn();
  const { result } = renderHook(() => useSessionRename({
    renameTargetSessionId: selected.sessionId, selected, renameTargetWorkspaceId: contractFixtures.bootstrap.residents!.residents[0]!.workspaceId,
    threadTitle: selected.title!, workspaceActionQueue: { enqueue: task => task() }, snapshot: contractFixtures.bootstrap.snapshot,
    can: () => true, client: active, refreshHistoryAfterTitle: async () => undefined, patchSessionHistoryMetadata: patch,
    setShellNotice: vi.fn(), renameChat: vi.fn(), ensureWorkspaceActive,
    withWorkspaceClient: (workspace, run, id) => {
      expect([workspace, id]).toEqual([row.workspaceId, row.sessionId]);
      return run(scoped);
    },
  }));
  act(() => result.current.openRenameDialog("Other", row));
  act(() => result.current.submitRename(true));
  await waitFor(() => expect(patch).toHaveBeenCalledWith(row.sessionId, { title: "Generated" }));
  expect(command).toHaveBeenCalledWith("session.resume", { threadId: row.threadId });
  expect(command).toHaveBeenCalledWith("operator.invoke", { commandId: "builtin.rename", arguments: "" });
  expect(ensureWorkspaceActive).not.toHaveBeenCalled();
  expect(active.command).not.toHaveBeenCalled();
});
