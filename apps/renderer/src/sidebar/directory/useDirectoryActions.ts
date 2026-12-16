import { CHAT_WORKSPACE_ID, type SessionHistoryEntry, type StudioClient } from "@omp-studio/client-contract";
import { createDraftId, sessionComposerDraftBook, type NewChatDraftSummary } from "../../composer/draftStore";
import { openReadyConversation } from "../../conversationWorkspace/client";
import type { ConversationRef } from "../../conversationWorkspace/model";
import { useShellProps } from "../../conversationWorkspace/shellBridge";
import type { ConversationWorkspaceStore } from "../../conversationWorkspace/store";
import type { SidebarDirectory } from "../../conversationWorkspace/useDirectory";
import { waitReceipt } from "../../hostError";
import { useI18n } from "../../i18n";
import type { PathAction, Route, ShellChrome } from "../../workbench/types";
import { unifiedProjectKey, type UnifiedProjectItem } from "../../workspaces/unifiedProjects";
import { ConversationDirectoryHub } from "./directoryHub";
import type { DirectoryPathRow, ProjectHeaderRow, TargetId, UnifiedConversationRow } from "./types";
import type { ActionRow, DirectoryActions, RowAction } from "./view";

interface Options {
  directory: SidebarDirectory | undefined;
  workspace: ConversationWorkspaceStore | undefined;
  targetId: TargetId;
  chrome: ShellChrome;
  go(route: Route): void;
  beginNavigation(): () => boolean;
  openRemoteSession(client: StudioClient, row: UnifiedConversationRow | DirectoryPathRow, action: RowAction, current: () => boolean): Promise<boolean>;
  desktopReason: string | undefined;
  localFiles(action: "reveal" | "openEditor", row: ProjectHeaderRow): void;
  rename(row: UnifiedConversationRow): void;
  archive(row: UnifiedConversationRow): void;
  remove(row: UnifiedConversationRow): void;
  discard(draft: NewChatDraftSummary, targetId: TargetId): void;
  pinChanged(row: UnifiedConversationRow): void;
}

function projectItem(row: ProjectHeaderRow): UnifiedProjectItem {
  const { targetId, workspaceId, workspaceName, current, project, capabilities } = row;
  return {
    targetId, workspaceId, key: unifiedProjectKey(targetId, workspaceId), name: workspaceName,
    targetKind: project.targetKind ?? "local", root: project.root ?? "", active: current,
    live: capabilities.connection === "connected", ...(project.badge && { badge: project.badge }),
  };
}

function legacyAction(chrome: ShellChrome, entry: SessionHistoryEntry, row: ActionRow, action: RowAction) {
  if (row.kind === "path") chrome.onSelectThread(entry, row.workspaceId, row.branch, action as PathAction);
  else if (action === "open") chrome.onSelectThread(entry, row.workspaceId);
  else if (action === "archive") chrome.onArchiveThread(entry, row.workspaceId);
  else if (action === "delete") chrome.onDeleteThread(entry, row.workspaceId);
  else if (action === "rename" || action === "fork" || action === "pin" || action === "handoff" || action === "compact" || action === "export") {
    chrome.onThreadRowAction(entry, row.workspaceId, action);
  }
}

/** Only this adapter talks to document-scoped commands. A background target
 * gets its own prepared document, never a callback bound to a different Host. */
export function useDirectoryActions(options: Options): DirectoryActions {
  const { t, resolvedLanguage } = useI18n();
  const { directory, workspace, targetId: documentTarget, chrome } = options;
  const real = directory instanceof ConversationDirectoryHub ? directory : undefined;

  const navigate = async (row: ActionRow, action: RowAction, ref: ConversationRef, title: string) => {
    if (!workspace || !real) return;
    const current = options.beginNavigation();
    if (!current()) return;
    const open = () => {
      if (row.kind === "path") {
        if (row.branch.isActive && action === "switch") return workspace.openFromDirectory(ref, title);
        return workspace.requestPath(ref, { sessionId: row.sessionId, leafId: row.leafId, action: action as PathAction,
          prompt: row.branch.firstPrompt }, title);
      }
      if (action === "open" || action === "newChat") return workspace.openFromDirectory(ref, title);
      return workspace.requestDirectoryAction(ref, title, row, action);
    };
    if (row.targetId === documentTarget && row.capabilities.connection === "connected" && action === "open") {
      // The mounted document owns its scoped client. A local switch need not
      // wait for an extra bootstrap before the selected highlight can move.
      open();
      return;
    }
    const opened = await real.route("open", row, (client, valid) => openReadyConversation(workspace, client, ref, {
      current: () => current() && valid(), open, zh: () => resolvedLanguage === "zh",
    }));
    if (!opened && current()) throw new Error(t("sidebar.openTargetHistoryFailed"));
  };

  function project(row: ProjectHeaderRow, action: RowAction) {
    const { targetId, workspaceId, workspaceName } = row;
    const selected = { id: workspaceId, name: workspaceName };
    if (action === "newChat" && !real) {
      if (workspaceId === CHAT_WORKSPACE_ID) chrome.onNewPureChat?.();
      else chrome.onStartChatInProject(selected);
      return;
    }
    if (!real) return;
    const item = projectItem(row);
    if (action === "forget") { chrome.onForgetRemoteProject?.(item); return; }
    if (action === "open") { chrome.onOpenUnifiedProject?.(item); return; }
    if (action === "reveal" || action === "openEditor") {
      if (row.capabilities.localFiles && targetId === null) options.localFiles(action, row);
      return;
    }
    if (targetId === documentTarget) {
      if (action === "terminal") chrome.onOpenProjectTerminal(selected);
      if (action === "move") chrome.onMoveProject?.(workspaceId);
      if (action === "remove") chrome.onRemoveProject(workspaceId);
      if (action === "newChat") {
        if (workspaceId === CHAT_WORKSPACE_ID) chrome.onNewPureChat?.();
        else chrome.onStartChatInProject(selected);
      }
      return;
    }
    if (!workspace) {
      if (action === "newChat") chrome.onOpenUnifiedProject?.(item, { newChat: true });
      return;
    }
    return navigate(row, action, { targetId, workspaceId, draftId: createDraftId() }, t("conversation.newChat"));
  }

  function preview(row: UnifiedConversationRow | DirectoryPathRow, action: RowAction) {
    const id = row.threadId;
    if (!id) return;
    if (row.kind === "path") chrome.onSelectPreviewThread(id, row.branch, action as PathAction, row.workspaceId);
    else if (action === "open") chrome.onSelectPreviewThread(id, undefined, undefined, row.workspaceId);
    else if (action === "rename") chrome.onRenamePreviewChat?.(id, row.title);
    else if (action === "continue") chrome.onContinueInProject?.(id, row.title);
    else if (action === "fork" && row.active) chrome.onForkThread();
    else if (action === "archive") options.archive(row);
    else if (action === "delete") options.remove(row);
    else if (action === "history") options.go("history");
  }

  return useShellProps<DirectoryActions>({
    workspace, desktopReason: options.desktopReason, loading: !!chrome.projectsLoading, compactPending: !!chrome.compactPending,
    createProject: chrome.onCreateProject, pickProject: chrome.onPickProject,
    run(action, row) {
      if (!directory || !directory.getProject(row.targetId, row.workspaceId)?.getRow(row.rowKey)) return;
      const { targetId, workspaceId, sessionId, historyId, threadId, sessionKind, draftId } = row;
      if (real && (!real.owns(row) || (row.capabilities.connection !== "connected"
        && action !== "open" && action !== "switch" && action !== "forget"))) return;
      if (row.kind === "project-head") return project(row, action);
      if (row.kind === "thread" && draftId && (row.lifecycle === "Draft" || !sessionId)) {
        const draft = sessionComposerDraftBook(real ? targetId : null, !real).getNewChatsSnapshot().find(item => item.key === draftId);
        if (!draft) return;
        if (action === "discard") options.discard(draft, real ? targetId : null);
        else if (action === "open" && (!real || targetId === documentTarget)) chrome.onSelectDraft(draft);
        else if (action === "open") return navigate(row, action, { targetId, workspaceId, sessionId, draftId,
          noContextFiles: draft.noContextFiles, sessionKind, chatSystemPrompt: draft.chatSystemPrompt }, row.title);
        return;
      }
      if (!real) { preview(row, action); return; }
      const store = real.getProject(targetId, workspaceId)!;
      if (!workspace && targetId === documentTarget) {
        if (action === "history") { options.go("history"); return; }
        if (action === "open" && !historyId && row.kind === "thread" && sessionId) {
          chrome.onSelectProvisionalThread({ sessionId, workspaceId, title: row.title, titleState: "stable",
            submitted: true, running: row.running, draftId });
          return;
        }
        if (historyId && action !== "continue") {
          const entry = store.getHistory(historyId);
          if (entry) { legacyAction(chrome, entry, row, action); return; }
          // The single-document shell still consumes a full history DTO.
          // Only an explicit selection on an indexed Host needs this read.
          if (sessionId) return real.route("open", row, async (client, current) => {
            const page = await client.query("history.list", { workspaceId, sessionId, limit: 1 });
            const selected = page.entries.find(item => item.historyId === historyId && item.threadId === threadId);
            if (!current() || !selected) return false;
            legacyAction(chrome, selected, row, action);
            return true;
          }).then(opened => { if (!opened) throw new Error(t("sidebar.actionFailed")); });
        }
      }
      if (row.kind === "thread") {
        if (action === "archive") { options.archive(row); return; }
        if (action === "delete") { options.remove(row); return; }
        if (action === "rename") { options.rename(row); return; }
        if (action === "continue" && sessionId && targetId === documentTarget) {
          chrome.onContinueInProject?.(sessionId, row.title);
          return;
        }
        if (action === "pin" && sessionId) {
          return real.dispatch("pin", row, async (_, scoped) => {
            const handle = await scoped.command("session.history.pin", { sessionId, targetSessionId: sessionId, pinned: !row.pinned });
            await waitReceipt(scoped, handle.requestId);
            options.pinChanged(row);
            await real.getTarget(targetId)?.reconcile(workspaceId);
          }).then(sent => { if (!sent) throw new Error(t("sidebar.actionFailed")); });
        }
      }
      if (!workspace) {
        if (action === "open" || row.kind === "path") {
          const current = options.beginNavigation();
          if (!current()) return;
          return real.route("open", row, (client, valid) =>
            options.openRemoteSession(client, row, action, () => current() && valid())
          ).then(opened => { if (!opened && current()) throw new Error(t("sidebar.openTargetHistoryFailed")); });
        }
        throw new Error(t("history.actionNeedsScopedHost"));
      }
      const title = row.kind === "thread" ? row.title : store.getEntry(row.sessionId)?.title ?? t("conversation.untitledSession");
      return navigate(row, action, { targetId, workspaceId, sessionId, sessionKind, historyId, threadId }, title);
    },
  });
}
