import { launchDraftWorktree as launch, type WorktreeLaunchOptions } from "@omp-studio/client";
import type { OutboxWorktreeLaunch, WorktreeLaunchAction, WorkspaceListReadModel } from "@omp-studio/client-contract";
import { resyncConversationClient } from "../conversationWorkspace/client";
import { projectReadsFor } from "../conversationWorkspace/projectReads";
import { waitReceipt } from "../hostError";
import { invoke } from "./SessionWorktreesPane";

export { WorktreeCancelled, type DraftWorktreeChoice } from "@omp-studio/client";

export function worktreeCardProps({ state, actions }: OutboxWorktreeLaunch, send: (action: WorktreeLaunchAction) => void, project: string) {
  return {
    state: { ...state, project },
    ...(actions.includes("cancelWorktree") && { onCancel: () => send("cancelWorktree") }),
    ...(actions.includes("continueHere") && { onContinueHere: () => send("continueHere") }),
    ...(actions.includes("retryOpening") && { onRetry: () => send("retryOpening") }),
    ...(actions.includes("proceed") && { onProceed: () => send("proceed") }),
  };
}

/** Pre-send actions such as dictation and secret paste need a bound projection. */
export function launchDraftWorktree(options: Omit<WorktreeLaunchOptions, "open" | "invoke"> & {
  projects(model: WorkspaceListReadModel): void;
}) {
  const { client } = options;
  return launch({
    ...options,
    invoke: (kind, input) => invoke(client, kind, input),
    invalidateSource: () => {
      const reads = projectReadsFor(client);
      reads?.invalidate("git.repository.head");
      reads?.invalidate("git.repository.summary");
    },
    async open(workspaceId) {
      const handle = await client.command("workspace.open", { workspaceId });
      const projects = await waitReceipt<WorkspaceListReadModel>(client, handle.requestId);
      const selected = (await resyncConversationClient(client)).selected;
      if (selected?.workspaceId !== workspaceId) throw Error(options.zh() ? "工作区已切换，请重试。" : "The workspace changed. Please retry.");
      if (options.current()) options.projects(projects);
    },
  });
}
