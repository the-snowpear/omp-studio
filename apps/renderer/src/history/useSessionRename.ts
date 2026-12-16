import { CHAT_WORKSPACE_ID } from "@omp-studio/client-contract";
import { useRef } from "react";
import { useOwnerRef, useOwnerState, useSessionLifetime } from "../conversationWorkspace/SessionSurface";
import type { Dispatch, SetStateAction } from "react";
import type { OperatorInvokeOutcome, SessionHistoryReadModel, SessionId, StudioClient, ThreadId, WorkspaceId } from "@omp-studio/client-contract";
import type { OperatorStateSnapshot } from "@omp-studio/studio-protocol";
import { type IconName } from "../icons";
import { useI18n } from "../i18n";
import { hostErrorMessage, waitReceipt } from "../hostError";
import type { SessionHistoryMetadataPatch } from "../workbench/historyMetadataSync";
import { renameNeedsSessionResume } from "../sidebar/sessionTitle";
import { type ClientStateSource } from "../workbench/types";
import type { ConversationDirectoryHub } from "../sidebar/directory/directoryHub";
import type { DirectoryActionTarget, SessionMutationEntry } from "../sidebar/directory/types";

interface useSessionRenameInput {
  directory?: ConversationDirectoryHub | undefined;
  renameTargetSessionId: SessionId | undefined;
  selected: SessionMutationEntry | undefined;
  renameTargetWorkspaceId: WorkspaceId | undefined;
  threadTitle: string;
  workspaceActionQueue: { enqueue<T>(task: () => Promise<T>): Promise<T>; };
  snapshot: OperatorStateSnapshot | undefined;
  can: (id: string) => boolean;
  client: ClientStateSource;
  refreshHistoryAfterTitle: (workspaceId?: WorkspaceId) => Promise<SessionHistoryReadModel | undefined>;
  patchSessionHistoryMetadata: (sessionId: SessionId, patch: SessionHistoryMetadataPatch) => void;
  setShellNotice: Dispatch<SetStateAction<{ text: string; icon: IconName; } | null>>;
  renameChat: (sessionId: SessionId, title: string) => Promise<string>;
  ensureWorkspaceActive: (workspaceId?: WorkspaceId) => Promise<void>;
  withWorkspaceClient?: <T>(workspaceId: WorkspaceId | undefined, run: (scoped: StudioClient) => Promise<T>, sessionId?: SessionId) => Promise<T>;
}

export function useSessionRename({ directory, renameTargetSessionId, selected, renameTargetWorkspaceId, threadTitle, workspaceActionQueue, snapshot, can, client, refreshHistoryAfterTitle, patchSessionHistoryMetadata, setShellNotice, ensureWorkspaceActive, withWorkspaceClient, renameChat }: useSessionRenameInput) {
  const { resolvedLanguage, t } = useI18n();
  const { scope, isCurrent } = useSessionLifetime();
  const zhRef = useRef(resolvedLanguage === "zh");
  zhRef.current = resolvedLanguage === "zh";
  /** 顶栏「重命名对话」模态：builtin.rename 持久化到会话标题槽。 */
  const [renameOpen, setRenameOpen] = useOwnerState(scope, false);
  const [renameValue, setRenameValue] = useOwnerState(scope, "");
  const [renameBusy, setRenameBusy] = useOwnerState(scope, false);
  const [renameError, setRenameError] = useOwnerState<string | undefined>(scope, undefined);
  type RenameContext = { sessionId?: SessionId; threadId?: ThreadId; workspaceId?: WorkspaceId; target?: DirectoryActionTarget };
  const renameContextRef = useOwnerRef<RenameContext | undefined>(scope, undefined);
  /** initialTitle：行级菜单显式传入所在行标题；顶栏缺省用当前查看会话标题。 */
  const openRenameDialog = (initialTitle?: string, context?: RenameContext) => {
    renameContextRef.current = context ?? {
      ...(renameTargetSessionId === undefined ? {} : { sessionId: renameTargetSessionId }),
      ...(selected?.threadId === undefined ? {} : { threadId: selected.threadId }),
      ...(renameTargetWorkspaceId === undefined ? {} : { workspaceId: renameTargetWorkspaceId }),
    };
    setRenameValue(initialTitle ?? threadTitle);
    setRenameError(undefined);
    setRenameOpen(true);
  };
  const submitRename = (generate = false) => {
    const next = generate ? "" : renameValue.trim();
    if ((!generate && !next) || renameBusy) return;
    setRenameError(undefined);
    setRenameBusy(true);
    void workspaceActionQueue.enqueue(async () => {
      if (!isCurrent()) return;
      const zh = zhRef.current;
      const finishRename = (title: string) => {
        if (!isCurrent()) return;
        setShellNotice({
          text: zhRef.current ? `已重命名为「${title}」` : `Renamed to "${title}"`,
          icon: "check",
        });
        setRenameOpen(false);
      };
      try {
        const context = renameContextRef.current;
        if (context?.target) {
          const target = context.target;
          let renamed: string | undefined;
          const sent = await directory?.dispatch("rename", target, async ({ sessionId }, scoped) => {
            if (!sessionId) return;
            if (!generate && target.capabilities.manifest?.capabilities.some(cap => cap.id === "session.history.rename" && cap.grade !== "unavailable")) {
              const handle = await scoped.command("session.history.rename", { sessionId, targetSessionId: sessionId, title: next });
              const result = await waitReceipt<{ result: { title: string } }>(scoped, handle.requestId);
              renamed = result.result.title;
            } else {
              const handle = await scoped.command("operator.invoke", { commandId: "builtin.rename", arguments: next });
              const outcome = await waitReceipt<OperatorInvokeOutcome>(scoped, handle.requestId);
              if (outcome.snapshot.sessionId === sessionId) renamed = outcome.snapshot.sessionTitle?.trim();
            }
          });
          if (!sent || !renamed) throw new Error(t("sidebar.actionFailed"));
          await directory?.getTarget(target.targetId)?.reconcile(target.workspaceId);
          finishRename(renamed);
          return;
        }
        const targetSessionId = context?.sessionId ?? renameTargetSessionId;
        const targetThreadId = context?.threadId ?? selected?.threadId;
        const targetWorkspaceId = context?.workspaceId ?? renameTargetWorkspaceId;
        if (targetWorkspaceId === CHAT_WORKSPACE_ID && targetSessionId) {
          const title = await renameChat(targetSessionId, next);
          if (!isCurrent()) return;
          patchSessionHistoryMetadata(targetSessionId, { title });
          await refreshHistoryAfterTitle(targetWorkspaceId);
          finishRename(title);
          return;
        }
        if (!generate && targetSessionId && snapshot?.sessionId && can("session.history.rename")) {
          const handle = await client.command("session.history.rename", { sessionId: snapshot.sessionId, targetSessionId, title: next });
          const outcome = await waitReceipt<{ result: { targetSessionId: string; title: string } }>(client, handle.requestId);
          patchSessionHistoryMetadata(targetSessionId, { title: outcome.result.title });
          await refreshHistoryAfterTitle(targetWorkspaceId);
          finishRename(outcome.result.title);
          return;
        }
        let renamedSessionId = targetSessionId;
        const needsResume = renameNeedsSessionResume({
          hasViewedHistory: context !== undefined || selected !== undefined,
          ...(targetSessionId === undefined ? {} : { viewedSessionId: targetSessionId }),
          ...(snapshot?.sessionId === undefined ? {} : { liveSessionId: snapshot.sessionId }),
        });
        const rename = async (scoped: StudioClient) => {
          if (needsResume || scoped !== client) {
            if (targetThreadId === undefined) {
              throw new Error(zh ? "当前查看会话缺少 threadId，无法重命名" : "Current session is missing threadId and cannot be renamed");
            }
            if (scoped === client) await ensureWorkspaceActive(targetWorkspaceId);
            if (!isCurrent()) return;
            const resume = await scoped.command("session.resume", { threadId: targetThreadId });
            const resumed = await waitReceipt<OperatorStateSnapshot>(scoped, resume.requestId);
            if (targetSessionId !== undefined && resumed.sessionId !== targetSessionId) {
              throw new Error(zh ? "恢复的会话与目标会话不一致" : "Resumed session does not match the target session");
            }
            renamedSessionId = resumed.sessionId;
          }
          if (!isCurrent()) return;
          const handle = await scoped.command("operator.invoke", { commandId: "builtin.rename", arguments: next });
          return waitReceipt<OperatorInvokeOutcome>(scoped, handle.requestId);
        };
        const outcome = withWorkspaceClient
          ? await withWorkspaceClient(targetWorkspaceId, rename, targetSessionId)
          : await rename(client);
        if (!outcome || !isCurrent()) return;
        if (renamedSessionId !== undefined && outcome.snapshot.sessionId !== renamedSessionId) {
          throw new Error(zh ? "重命名回执与目标会话不一致" : "Rename receipt does not match the target session");
        }
        renamedSessionId ??= outcome.snapshot.sessionId;
        const receiptTitle = outcome.snapshot.sessionTitle?.trim();
        const refreshed = await refreshHistoryAfterTitle(targetWorkspaceId);
        const historyTitle = refreshed?.entries.find((entry) => entry.sessionId === renamedSessionId)?.title?.trim();
        const confirmedTitle = generate
          ? receiptTitle
          : receiptTitle === next
          ? receiptTitle
          : historyTitle === next
            ? historyTitle
            : undefined;
        if (confirmedTitle === undefined) {
          throw new Error(zh ? "重命名回执或历史记录未确认目标标题" : "Rename receipt or history did not confirm the target title");
        }
        if (renamedSessionId !== undefined) patchSessionHistoryMetadata(renamedSessionId, { title: confirmedTitle });
        finishRename(confirmedTitle);
      } catch (error) {
        setRenameError(hostErrorMessage(error, zh ? "重命名失败" : "Rename failed"));
      } finally {
        setRenameBusy(false);
      }
    });
  };
  return { openRenameDialog, renameOpen, renameBusy, setRenameOpen, renameValue, setRenameValue, submitRename, renameError };
}
