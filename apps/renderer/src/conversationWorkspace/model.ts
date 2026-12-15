import type { DockPinMode, DockRect, DockScope } from "../dock/types";
import type { ApprovalMode, ChatSystemPromptConfig, SessionKind, SessionThinkingSelector } from "@omp-studio/studio-protocol";
import type { ConversationSnapLayout, SnapTemplate } from "./snap";
export type WorkspaceRoute = "home" | "workbench" | "canvas" | "history" | "agent-hub" | "capabilities" | "model-config" | "settings" | "diagnostics" | "media" | "evaluation" | "statistics";
export type ConversationRef = {
  targetId: string | null;
  workspaceId?: string | undefined;
  sessionId?: string | undefined;
  draftId?: string | undefined;
  threadId?: string | undefined;
  historyId?: string | undefined;
  previewThreadId?: string | undefined;
  previewProjectId?: string | undefined;
  noContextFiles?: boolean | undefined;
  sessionKind?: SessionKind | undefined;
  chatSystemPrompt?: ChatSystemPromptConfig | undefined;
  /** The project to return to when a Chat draft switches back to Agent. */
  agentWorkspaceId?: string | undefined;
};
export type DraftSessionPreset = {
  model?: { selector: string; roleId: string | null };
  thinking?: SessionThinkingSelector;
  approvalMode?: ApprovalMode;
  /** Omitted inherits the start policy. Explicit choices belong only to this draft's project. */
  worktree?: import("@omp-studio/client-contract").DraftWorktreeIntent;
};
export function withoutDraftWorktree(preset: DraftSessionPreset | undefined): DraftSessionPreset | undefined {
  if (!preset?.worktree) return preset;
  const { worktree: _worktree, ...rest } = preset;
  return Object.keys(rest).length ? rest : undefined;
}
export const isUnboundDraftRef = (ref: ConversationRef | undefined): boolean =>
  ref !== undefined && ref.sessionId === undefined && ref.historyId === undefined;
export const isDraftInteractiveReady = (document: ConversationDocument | undefined, preview: boolean, hasWorkspaces: boolean): boolean =>
  document !== undefined && isUnboundDraftRef(document.ref) && (preview || hasWorkspaces);
export type ConversationViewId = string;
export type Rect = DockRect;
export type ConversationView = {
  id: ConversationViewId; documentId: string; placement: "main" | "float" | "native" | "docked";
  rect: Rect; minimized: boolean; maximized: boolean; pin: DockPinMode;
  nativeRect?: Rect;
  restoreSnap?: { template: SnapTemplate; cell: number } | undefined;
};
/** These conversations share the canvas. Maximizing keeps the window's placement and restore geometry. */
export function isCanvasView(view: ConversationView) {
  return view.placement === "main" || (view.placement === "float" && view.maximized);
}
export type ConversationDocument = { id: string; ref: ConversationRef; title: string; projectName?: string | undefined; route?: WorkspaceRoute | undefined; page?: boolean; pagePhase?: "in" | "out"; toolsTransferred?: boolean; initialWorkspaceId?: string };
/** The original project adopts the unbound draft's slot. Moved documents keep one slot per other project. */
export function conversationDocumentMemoryKey(document: ConversationDocument): string {
  return document.initialWorkspaceId === undefined || document.ref.workspaceId === document.initialWorkspaceId
    ? document.id : JSON.stringify([document.id, document.ref.workspaceId]);
}
/** The view owns mounted UI; the document owns its conversation and draft data. */
export type MountedConversationView = { key: string; document: ConversationDocument; view?: ConversationView };
export type ConversationWorkspaceLayout = {
  version: 4; coordinateVersion: 0 | 1; views: ConversationView[]; documents: ConversationDocument[];
  snap: ConversationSnapLayout | null; snapAssistCell: number | null;
  activeViewId: string | null; activeDocumentId: string | null; sidebarWidth: number; sidebarVisible: boolean; panelWidth: number; bottomHeight: number; railCollapsed: boolean;
};
export const MIN_VIEW = { width: 360, height: 280 };
export const conversationKey = (ref: ConversationRef) => JSON.stringify([ref.targetId, ref.workspaceId, ref.previewThreadId ? ref.draftId && ref.draftId !== "initial" ? ref.draftId : ref.previewThreadId : ref.sessionId ?? ref.historyId ?? ref.draftId ?? "initial"]);

export function conversationDockScope(ref: ConversationRef, documentId: string, preview: boolean): DockScope {
  const previewDraft = preview && !!ref.draftId && ref.draftId !== "initial";
  return {
    target: preview ? "preview" : ref.targetId ?? "local",
    project: (preview ? ref.previewProjectId : undefined) ?? ref.workspaceId ?? null,
    session: preview ? (previewDraft ? ref.draftId! : ref.previewThreadId ?? ref.draftId ?? documentId) : ref.sessionId ?? ref.draftId ?? documentId,
    ...((preview ? previewDraft || !ref.previewThreadId : !ref.sessionId) ? { draft: true } : {}),
  };
}

export function conversationVisible(view: ConversationView, state: ConversationWorkspaceLayout): boolean {
  if (view.minimized) return false;
  if (view.placement === "native") return true;
  const active = state.documents.find(doc => doc.id === state.activeDocumentId);
  const own = state.documents.find(doc => doc.id === view.documentId);
  if (view.pin === "workspace") return own?.ref.targetId === active?.ref.targetId && own?.ref.workspaceId === active?.ref.workspaceId;
  return view.pin === "application" || !active?.page;
}
