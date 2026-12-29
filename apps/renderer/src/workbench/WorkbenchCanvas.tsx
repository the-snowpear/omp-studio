import { useConversationOwner, useSessionLifetime, useOwnerRef, useOwnerState } from "../conversationWorkspace/SessionSurface";
import { InputPreferencesContext, useWorkspaceInputPreferences } from "../composer/InputPreferences";
import { composerMentionScopes, localAgentMentions, mentionScope, mentionSearch, nativeMentionCandidate } from "../composer/mentionScopes";
import { composerAgentAddress } from "../composer/agentAddress";
import { importComposerAttachment } from "../composer/importAttachment";
import { promptImagePlan, submitPromptWithImages } from "../composer/promptImages";
import { ComposerRecipient } from "../composer/ComposerRecipient";
import { PREVIEW_COMPOSER_AGENTS } from "../preview/composerMentionsPreview";
import { useInputConfirmation } from "../composer/useInputConfirmation";
import { previewHintCompression } from "../preview/runtimeQueuePreview";
import { pickProject as chooseHostProject } from "../web/chooseProject";
import { useHostControl } from "../web/controlState";
import "../composer/composerModes.css";
import { WorkspaceEmpty } from "../workspaces/Workspace";
import { AttachmentPlayerProvider } from "../media/AttachmentPlayer";
import { PREVIEW_USAGE_ITEMS } from "../preview/conversationScenarios";
import { InternalResourceRouter, TranscriptContentProvider, forgeUrl, type ResourceRoutes } from "../content";
import { openBrowserLink } from "../browser/browserLinks";
import { armComposerLaunch } from "../conversation/messageMotion";
import { DisassemblerDock } from "../capabilities/DisassemblerPane";
import { useWorkbenchResizers } from "../layout/useWorkbenchResizers";
import { useWorkbenchBranches } from "../git/useWorkbenchBranches";
import { WorkbenchBranchMenu } from "../git/WorkbenchBranchMenu";
import { associationKey, ProjectLanguages } from "../languages/associations";
import { installationKey } from "../files/fileConnection";
import { FileDockInstances } from "../files/FileDockInstances";
import { fileKind } from "../files/formats";
import { parseFileReference } from "../files/references";
import { DiagramDockInstances } from "../diagrams/DiagramDockInstances";
import { TanDockInstances } from "../tan/TanDockInstances";
import { tanPanelId } from "../dock/types";
import type { TanSessionView } from "@omp-studio/studio-protocol";
import { Runtime195Provider } from "../client/Runtime195Context";
import { BranchMapDialog } from "../conversation/rewind/BranchMapDialog";
import { PerfDiagnosticsPane } from "../diagnostics/PerfDiagnosticsPane";
import { R195Dialog } from "../client/R195Dialog";
import { conversationTargets, useConversationPicker } from "../conversation/ConversationPicker";
import { useAnnotationActions } from "../annotations/Annotations";
import { annotationCommand } from "../annotations/annotationCommand";
import { ConversationRequestStall, ConversationTans, usePreviewTans, useRuntime195Value, useTanActions } from "./Runtime195Surfaces";
import { PREVIEW_195_THREAD } from "../preview/runtime195Preview";
import { MoveSessionDialog } from "../conversation/MoveSessionDialog";
import { LocalHandoffDialog } from "../conversation/LocalHandoffDialog";
import { RequestDebugDock } from "../diagnostics/RequestDebugPanel";
import { useTerminalStore } from "../terminalSessions";
import { SharedSurface, useConversationWorkspace, useConversationView, useConversationDom } from "../conversationWorkspace/Context";
import { isDraftInteractiveReady, type DraftSessionPreset } from "../conversationWorkspace/model";
import { browserReferenceSnapshot } from "../composer/browserReference";
import type { BrowserElementReference } from "@omp-studio/studio-protocol";
import { EnvironmentDockCard } from "../environment/EnvironmentCard";
import { ContextDockPanel } from "../conversation/ContextCard";
import { PanelRegistration } from "../dock/PanelRegistration";
import { FileBrowserDock } from "../fileBrowser/FileBrowserDock";
import { revealMainWindow } from "../dock/SurfaceContext";
import { DockPanel, useAgentDockLayout, useDockEngine, usePanelOpened } from "../dock/DockContext";
import { DockGroupRegion, DockRail, DockCapsules, DockKeyboard } from "../dock/DockRegions";
import { useBottomToggleClearance } from "../dock/revealClearance";
import { locatePanel } from "../dock/model";
import { agentPanelId, panelBaseId, type AgentPanelId, type PanelId } from "../dock/types";
import { lazyPanel } from "../DeferredPanel";
import { DictationControl } from "../composer/DictationControl";
import { PendingPromptRecovery } from "../composer/PendingPromptRecovery";
import { PromptHistoryButton } from "../composer/PromptHistory";
import { executionTargetLabel } from "../workspaces/remoteStatus";
import { useExecutionTarget, useTargetMemory } from "../workspaces/ExecutionTargets";
import { ExecutionTargetPicker } from "../workspaces/ExecutionTargetPicker";
import { CreateProjectDialog, type CreatedRemoteProjectResult } from "../workspaces/CreateProjectDialog";
import { RemoteHostPill } from "../workspaces/RemoteHostPill";
import type { UnifiedProjectItem } from "../workspaces/unifiedProjects";
import { buildRemoteHostBadge } from "../workspaces/remoteHostBadge";
import { runtimeCanReconnect, runtimeCanRestart } from "../diagnosticsModel";
import { ensureRuntimeConnection } from "../runtimeEnsure";
import { AppSelect } from "../AppSelect";
import { PlanExecutionPicker, useNativePlanReview } from "../deck/PlanExecutionPicker";
import { usePlanNavigation } from "./usePlanNavigation";
import { WorktreeLaunchGate } from "../workspaces/SessionWorktreesPane";
import { WorktreeLaunchCard } from "../workspaces/WorktreeLaunchCard";
import { worktreeCardProps, type DraftWorktreeChoice } from "../workspaces/draftWorktreeLaunch";
import { PreviewWorktreeLaunch } from "../preview/PreviewWorktreeLaunch";
import { LeavingSlot } from "../conversation/messageMotion";
import { BrowserPane } from "../browser/BrowserPane";
import { BrowserDockInstances } from "../browser/BrowserDockInstances";
import { ComputerLinkProvider } from "../computer/links";
import type { ComputerFrameIntent } from "../computer/types";
import { TokenCounterPane } from "../usage/TokenCounterPane";
import { SelectiveCommitPane, type SelectiveCommitIntent } from "../commit/SelectiveCommitPane";
import { SelectiveCommitLauncherProvider } from "../commit/SelectiveCommitLauncher";
import { setHubIntent, setModelConfigIntent, setSettingsIntent } from "../pageIntents";
import { conversationViewLeases } from "../conversation/conversationViews";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useConversationWidth } from "../settings/ConversationWidthContext";
import { useReadingColumn } from "../layout/useReadingColumn";
import type { ClientInteraction, TurnPreferences, CommandName, CommandState, CommandInput, CommandResultMap, InteractionResponseValue, OutboxEntry, PromptTextInput, SessionHistoryEntry, SessionId, ThreadId, StudioPlanSaveAndQuitResult, WorkspaceId, WorkspaceListReadModel, PromptImageInput, ContinueTurnOutcome } from "@omp-studio/client-contract";
import { CHAT_WORKSPACE_ID, isSystemFilePath } from "@omp-studio/client-contract";
import { RunningSendPicker, useRunningSend } from "../composer/RunningSend";
import { sameDraft, useOutbox, type Delivery, type OutboxPrompt } from "../composer/outbox";
import { SubmissionContext } from "../composer/SubmissionProgress";
import { useTurnSettings } from "../composer/turnSettings";
import { draftSessionInput } from "./draftSession";
import { OutboxTray } from "../composer/OutboxTray";
import { promptInputFromSnapshot } from "../composer/richTextAdapter";
import { type ShellEventLogEntry } from "../shellMemory";
import type { ApprovalMode, ChatSystemPromptConfig, SessionKind, StudioAgentSnapshot } from "@omp-studio/studio-protocol";
import type { OperatorCommandManifest } from "@omp-studio/studio-protocol";
import { Icon } from "../icons";
import { MenuItem } from "../menus";
import { useI18n } from "../i18n";
import { SHORTCUTS, formatShortcut } from "../keyboard/shortcuts";
import { approvalPickerDisabled, ComposerApprovalPicker } from "../ComposerApprovalPicker";
import { ComposerModelPicker } from "../ComposerModelPicker";
import { ServiceTierPicker } from "../composer/ServiceTierPicker";
import { ComposerModePicker } from "../ComposerModePicker";
import { ChipComposer, type ChipComposerHandle } from "../composer/ChipComposer";
import { ChatSystemPromptControl } from "../composer/ChatSystemPromptControl";
import { dragComposerCapsule } from "../composer/capsuleDrag";
import { useOpenFile } from "../files/fileLinks";
import { composerSlashCatalog, composerSlashExecute, isChatSlashCommand, isSessionModeCommand, planComposerSend, visibleManifestCommands, type SlashNativeUi, type StudioSlashCommand } from "../composer/commands";
import { inputMode } from "../composer/inputMode";
import { DialogFiles } from "../composer/DialogFiles";
import { executeSlashCommand } from "../composer/executeSlash";
import { LuxOrbit } from "../lux/LuxOrbit";
import { composerFollowUpEnabled, composerOwnerSessionId, composerOwnsLiveSnapshot, composerRunningForTarget, promptTargetChanged } from "../composer/dispatch";
import { beginQueueEdit, cancelQueueEdit, commitQueueEdit, parkQueueEdit, switchQueueEdit, type QueueEditState } from "../composer/queueEdit";
import { createLocalSessionMentionSearch, createWorkspaceFileIndex, followWorkspaceFileIndex, loadAbsoluteFileMentions, loadDraftModelMentions, loadMentions, loadSkillCandidates, previewAbsoluteFileMentions, previewMentions, previewSessionMentions, previewSkillCandidates, workspaceDirectoryLister } from "../composer/mentions";
import { sideQuestionInput, snapshotFromDoc, snapshotFromText, snapshotIsEmpty } from "../composer/serialize";
import { useComposerDraft } from "../composer/useComposerDraft";
import { flushSync } from "react-dom";
import { emptySnapshot, fileLabel, type ComposerNode, type ComposerSnapshot } from "../composer/types";
import type { FileViewerActions } from "../files/fileActions";
import { skillNamesInText } from "../skills/skillUsage";
import { useRuntimeSkillsRefresh } from "../skills/runtimeSkills";
import type { StudioSpeed } from "@omp-studio/studio-protocol";
import { ComposerSpeedControl } from "../composer/ComposerSpeedControl";
import { SessionModelRecovery } from "../models/SessionModelRecovery";
import { RuntimeQueueBar } from "../composer/RuntimeQueueBar";
import { SessionNotices } from "../composer/SessionNotices";
import { ComposerTray } from "../composer/ComposerTray";
import { HintProgressSection } from "../composer/HintProgressSection";
import { ScheduledPromptsBar, type ScheduledPromptAction, type ScheduledPromptsHandle } from "../composer/ScheduledPromptsBar";
import { DraftModeRegion } from "../composer/DraftModeRegion";
import { MessageQueueBar, type QueuedMessage } from "../MessageQueueBar";
import type { MagicKeyword } from "../composerMode";
import { RuntimeLossBanner } from "../RuntimeLossBanner";
import { useViewedConversation } from "../notifications/useActivityCoordinator";
import { ToastHost } from "../ToastHost";
import { OmpLogsPanel } from "../panels/OmpLogsPanel";
import { OutputPanel } from "../panels/OutputPanel";
import type { LedgerCommandRow } from "../panels/types";
import { compactNoticeFromOutput } from "../compactNotice";
import { toggleBottomBarVisible } from "../bottomPanelChrome";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { asConversationClient } from "../conversation/conversationHost";
import { useActivityRetry, useRunStreaming, useRunWindow } from "../conversation/ActivityLine";
import { deriveActivityStatus, hasLiveActivityProgress, isAbortEligible } from "../conversation/activityStatus";
import { ConversationEmpty } from "../conversation/ConversationEmpty";
import { ConversationPane } from "../conversation/ConversationPane";
import { PtyWaitNotice } from "../conversation/PtyWaitNotice";
import { previewPtyInputWaits } from "../preview/ptyWaitPreview";
import { CommandBlockProvider } from "../conversation/CommandBlock";
import { SubagentHoverProvider } from "../conversation/SubagentHoverPreview";
import { AgentsDock } from "../agents/deck/AgentsDock";
import { agentSwarmScope } from "../agents/deck/swarmScope";
import type { DeckLinks } from "../agents/deck/AgentDeck";
import { BackgroundTasksDock } from "../backgroundTasks/BackgroundTasksDock";
import { AgentDetailPanel } from "../agents/AgentDetailPanel";
import { getPreviewDockAgents } from "../preview/agentDockPreview";
import { nextSubagentBtwIntent, sharedSubagentViewBook, subagentViewKey } from "../conversation/subagentViewState";
import { agentPresentation } from "../agents/agentPresentation";
import { agentDockActions } from "../agents/agentDockActions";
import { collectAgents } from "../conversation/subagentMeta";
import { collectLatestPlanDocument } from "../conversation/planExtraction";
import { SESSION_CHANGE_LAST_ID } from "../conversation/turnChanges";
import { sessionTaskProgress } from "../conversation/todoState";
import { TaskProgressDock } from "../conversation/TaskProgressDock";
import { SessionChanges } from "../conversation/SessionChanges";
import { ChangesDockMeter } from "../conversation/ChangesDockMeter";
import { AgentTestsPane } from "../conversation/AgentTestsPane";
import { projectAgentTestRuns, rerunTestPrompt } from "../conversation/agentTestRuns";
import { revealConversationTarget } from "../conversation/conversationReveal";
import { useConversation } from "../conversation/useConversation";
import type { PendingUser } from "../conversation/conversationViewModel";
import { tailInterrupted, timelineStructureToken } from "../conversation/conversationViewModel";
import { mergeWithdrawnPrompt, snapshotFromEditorFill, userMessageRestoreDisabledReason, type UserMessageEditorFill } from "../conversation/userMessageRestore";
import { editorFillFromOutcome, forkSupportFromManifest, useConversationTreeActions, type ForkDestination } from "../conversation/useConversationTreeActions";
import type { ForkOpenMode } from "../conversation/ForkDialog";
import { claimTransientToast, isTransientStatusNotice, transientStatusFamily } from "../conversation/transientStatusNotice";
import { usePreviewMode } from "../preview/PreviewContext";
import { PREVIEW_LEDGER_COMMANDS, PREVIEW_SHELL_EVENTS, PREVIEW_TODO_FILES, findPreviewProject, getPreviewProjects, getPreviewQueuedMessages, getPreviewRunActivity, getPreviewTodos, previewSessionId, previewUnconfirmedPrompt } from "../preview/fixtures";
import { PreviewChanges, PreviewLogs, PreviewProblems, PreviewTests } from "../preview/surfaces";
import { PreviewDeck } from "../preview/PreviewDeck";
import { ContentGallerySamples } from "../preview/ContentGallerySamples";
import { getPreviewDeckItems } from "../preview/deckFixtures";
import { previewEnvironmentCard } from "../preview/environmentCardPreview";
import { previewChatSystemPrompt, previewTailInterrupted } from "../preview/conversationFixtures";
import { BtwPanel } from "../btw/BtwPanel";
import { type BtwSessionApi } from "../btw/useBtwSession";
import { InteractionDeck } from "../InteractionDeck";
import { respondToInteraction } from "../deck/interactionResponse";
import { InlineBtwContext, InlineBtwNotes, type BtwAnchor } from "../btw/InlineBtwNote";
import { partialFormResponse, useFormInteractionLifecycle } from "../deck/FormSession";
import { ASK_GENIE_HOLD_MS, isAskDeckInteraction } from "../deck/askGenie";
import { motionReduced } from "../motion";
import { interactionDeckDisabled, planReviewDeckDisabled, usableCapabilityManifest } from "../deck/interactionGate";
import type { PlanOperationResult } from "../deck/PlanCard";
import { type PlanActionDetail, type PlanActionId } from "../deck/types";
import { residentForSession } from "../sidebar/threadRunning";
import { sidebarProjectOrder } from "../sidebar/projectOrder";
import { createDraftId, sessionComposerDraftBook, type ComposerDraftRecord } from "../composer/draftStore";
import { draftTitlePreview, localizeDraftSnapshot } from "../composer/draftSanitize";
import { type ThreadWaitKind } from "../sidebar/threadWait";
import { connectedSessionId, ensureSelectedSessionActive, locateHistoryEntry, type NewSessionWaitResult } from "../sessionLifecycle";
import { isNewConversationSurface, shouldShowConversationWelcome } from "../conversation/welcomeGate";
import { useGitContext } from "../git/useGitContext";
import { useGitRepository } from "../git/useGitRepository";
import { type ClientStateSource, type Route, type ViewState } from "./types";
import { type SelectedProject } from "./sessionSelection";
import { ComposerShortcuts } from "../composer/ComposerShortcuts";
import { useComposerCollisionCollapse } from "../composer/useComposerCollisionCollapse";
import { BottomPanelChrome } from "./BottomPanelChrome";
import { BOTTOM_PANEL_LIMITS, SIDE_PANEL_LIMITS } from "../layout/workbenchLayout";
import { snapshotFrom } from "./shellState";
import { canStartPlanSaveAndQuit, isLiveSessionPreferenceCommand, planSaveAndQuitNotice } from "./sessionActions";
import { takeSlashUiIntent, type SlashUiIntent } from "./slashUiIntent";
import { GitWorkbenchPanels } from "../git/GitWorkbenchPanels";

const PlanReviewDeck = lazyPanel(() => import("../deck/PlanCard").then(module => ({ default: module.PlanReviewDeck })));
const PlanViewDialog = lazyPanel(() => import("../deck/PlanCard").then(module => ({ default: module.PlanViewDialog })));
const SpillReader = lazyPanel(() => import("../capabilities/ResourcesPane").then(module => ({ default: module.ResourceReader })));
const LocalFilesPane = lazyPanel(() => import("../capabilities/LocalFilesPane").then(module => ({ default: module.LocalFilesPane })));

const ContextInspector = lazyPanel(() => import("../contextViewer/ContextInspector").then(module => ({ default: module.ContextInspector })));

const ComputerDockPane = lazyPanel(() => import("../computer/ComputerDockPane").then(module => ({ default: module.ComputerDockPane })));

const TerminalPane = lazyPanel(() => import("../TerminalPane").then(module => ({ default: module.TerminalPane })));

/** 已弹过 toast 的通知 id 记忆量。通知本身封顶 100 条，留 4 倍余量。 */
const TOASTED_NOTICE_MEMORY = 400;

function Deferred({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="empty">
      <Icon name="info" extra="lg" />
      <p>{title}</p>
      <p className="muted small">{detail}</p>
    </div>
  );
}

/** Flattens the reducer's command states into the ledger's scan-only view. */
function toLedgerCommand(command: CommandState): LedgerCommandRow {
  const at = "observedAt" in command ? command.observedAt : "acceptedAt" in command ? command.acceptedAt : "issuedAt" in command ? command.issuedAt : undefined;
  const detail = "reason" in command ? command.reason : "error" in command ? command.error.message : undefined;
  return {
    requestId: command.requestId,
    commandName: command.commandName,
    status: command.status,
    ...(at ? { at } : {}),
    ...(detail ? { detail } : {}),
  };
}

/** Manifest-driven operator entry: one command, one JSON argument object. */
function OperatorCommandForm({ manifest, busy, enabled, onInvoke }: { manifest: OperatorCommandManifest; busy: boolean; enabled: boolean; onInvoke: (commandId: string, args?: unknown) => void }) {
  const { scope } = useSessionLifetime();
  const { t } = useI18n();
  const [selected, setSelected] = useOwnerState(scope, "");
  const [args, setArgs] = useOwnerState(scope, "{}");
  const [invalidJson, setInvalidJson] = useOwnerState(scope, false);
  const commands = visibleManifestCommands(manifest).filter(entry => entry.presentation === "generic-form" && entry.availability === "available");
  const command = commands.find((entry) => entry.id === selected);
  return (
    <section>
      <h3 className="dock-group-label">{t("shell.operatorCommandForm")}</h3>
      <p className="dock-group-hint">{t("shell.operatorCommandFormHint")}</p>
      <div className="dock-form-row">
        <AppSelect className="select" value={selected} onChange={(event) => setSelected(event.target.value)}>
          <option value="">{t("shell.operatorCommandSelect")}</option>
          {commands.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
        </AppSelect>
        <input className="input" value={args} onChange={event => {
          setArgs(event.target.value);
          setInvalidJson(false);
        }} aria-label={t("shell.operatorCommandArgsJson")} aria-invalid={invalidJson || undefined} placeholder="{}" />
        <button className="btn primary" disabled={!command || !enabled || busy} onClick={() => {
          let parsed: unknown;
          try { parsed = JSON.parse(args); }
          catch { setInvalidJson(true); return; }
          setInvalidJson(false);
          onInvoke(command!.id, parsed);
        }}>{t("shell.operatorCommandInvoke")}</button>
      </div>
      {invalidJson ? <p role="alert" className="muted small">{t("shell.operatorCommandInvalidJson")}</p> : null}
    </section>
  );
}

function formatDiffCount(value: number): string {
  if (value >= 10_000) return `${Math.round(value / 1000)}k`;
  if (value >= 1_000) return `${(value / 1000).toFixed(1)}k`;
  return String(value);
}

export function WorkbenchCanvas({ sessionKind = "agent", chatSystemPrompt, onChangeSessionKind, onChangeChatSystemPrompt, onNewPureChat, onChooseAgentWorkspace, chatAvailable, workbenchVisible, railMode, state, client, onOpenWorktree, selectedSessionId, viewedSessionName, onSessionView, viewedAgents, selectedThreadId, viewIdentity, previewProjectId, previewThreadId, sessionCreating, waitForNewSession, ensureNewSession, draftWorktree, draftPresetEditable = false, draftPreset, onDraftPresetChange, retryDraftPreset, onSelectProject, unifiedProjects, onOpenUnifiedProject, onCreatedRemoteProject, onSelectPreviewProject, onSelectPreviewThread, onSelectThread, onInspectSkill, onBranchedSession, onForkedSession, forkNonce, pathRequest, onPathConsumed, onTreeChanged, hiddenRecentIds, onPreviewDeckWait, sideOpen, panelWidth, onResizePanel, bottomOpen, onBottomOpenChange, bottomVisible, onBottomVisibleChange, bottomHeight, onResizeBottom, onRoute, onOpenChanges, onOpenGit, composerRef, workspaceId, onSlashUi, onDraftSkillsChange, onUsedSkillsChange, onHistoryMutation, onPinCompleted, btwSession, onBtwDemoNext, onBtwPreviewAsk, createProjectNonce, compactPending, onCompactThread, onCompactPending, isCompactCancelled, onViewedTelemetryRefresh, telemetryRefreshToken, composerDraft, composerDraftOwner, onComposerDraftChange, onComposerDraftPublished, onComposerDraftRestored, onComposerSubmitted, composerInsertion, onComposerInsertionApplied, fileViewerActions }: {
  sessionKind?: SessionKind;
  chatSystemPrompt?: ChatSystemPromptConfig | undefined;
  onChangeSessionKind?: (kind: SessionKind) => void;
  onChangeChatSystemPrompt?: (prompt: ChatSystemPromptConfig) => void;
  onNewPureChat?: (prompt?: ChatSystemPromptConfig) => void;
  onChooseAgentWorkspace?: () => void;
  chatAvailable?: boolean;
  workbenchVisible: boolean;
  railMode: "hidden" | "expanded" | "compact";
  state: ViewState;
  client: ClientStateSource;
  onOpenWorktree?: ((workspaceId: string) => Promise<void>) | undefined;
  selectedSessionId?: string;
  viewedSessionName?: string;
  onSessionView?: (sessionId: string) => (() => void) | undefined;
  viewedAgents?: readonly StudioAgentSnapshot[];
  selectedThreadId?: ThreadId;
  /** Stable renderer view identity; changes even while history entry resolution is pending. */
  viewIdentity?: string;
  /** 后台 session.create 进行中：欢迎区照常显示，发送前再等就绪。 */
  sessionCreating?: boolean;
  waitForNewSession?: () => Promise<NewSessionWaitResult>;
  /** Start session.create when sending from an empty workbench with no live session. */
  ensureNewSession?: (preset?: DraftSessionPreset) => void;
  draftWorktree?: DraftWorktreeChoice | undefined;
  draftPresetEditable?: boolean;
  draftPreset?: DraftSessionPreset;
  onDraftPresetChange?: (preset: DraftSessionPreset) => void;
  retryDraftPreset?: (sessionId: SessionId) => Promise<void>;
  previewProjectId?: string;
  previewThreadId?: string;
  onPreviewDeckWait?: (kind: ThreadWaitKind | undefined) => void;
  onSelectProject: (project: SelectedProject) => void;
  unifiedProjects?: readonly UnifiedProjectItem[] | undefined;
  onOpenUnifiedProject?: ((item: UnifiedProjectItem, options?: { newChat?: boolean }) => void) | undefined;
  onCreatedRemoteProject?: ((created: CreatedRemoteProjectResult) => Promise<void> | void) | undefined;
  onSelectPreviewProject: (id: string) => void;
  onSelectPreviewThread?: (id: string) => void;
  onSelectThread?: (entry: SessionHistoryEntry) => void;
  onInspectSkill?: (name: string) => void;
  onBranchedSession?: (sessionId: string) => Promise<boolean>;
  onForkedSession?: (destination: ForkDestination, mode: ForkOpenMode) => Promise<void>;
  forkNonce?: number;
  pathRequest?: import("./types").PathRequest | undefined;
  onPathConsumed?: () => void;
  onTreeChanged?: () => void;
  hiddenRecentIds?: ReadonlySet<string>;
  sideOpen: boolean;
  /** 右侧面板宽度（px），由 spResizer 拖拽调整，App 持久化到 --panel-w。 */
  panelWidth: number;
  onResizePanel: (width: number) => void;
  bottomOpen: boolean;
  onBottomOpenChange: (open: boolean) => void;
  /** Entire tab strip on screen; independent of `bottomOpen` (tab body). */
  bottomVisible: boolean;
  onBottomVisibleChange: (visible: boolean) => void;
  /** 底部运行面板高度（px），由 bpResizer 拖拽调整，App 持久化到 --bottom-panel-h。 */
  bottomHeight: number;
  onResizeBottom: (height: number) => void;
  onRoute: (route: Route) => void;
  onOpenChanges: () => void;
  /** 打开右侧面板的 Git 页签。 */
  onOpenGit: () => void;
  composerRef: { current: ChipComposerHandle | null };
  workspaceId?: string;
  onSlashUi: (ui: SlashNativeUi, args?: string) => void;
  onDraftSkillsChange?: (names: ReadonlySet<string>, sessionId?: string) => void;
  onUsedSkillsChange?: (identityKey: string, names: ReadonlySet<string>) => void;
  onHistoryMutation?: () => void;
  /** Refresh Host history after Runtime's `/pin` command persists its global pin file. */
  onPinCompleted?: () => Promise<void>;
  /** BTW 浮窗状态由 AppShell 持有，工作台只负责画它与侧栏页。 */
  btwSession: BtwSessionApi;
  onBtwDemoNext: () => void;
  /** Preview `/btw`: reset the fixture round. Local UI only. */
  onBtwPreviewAsk: () => void;
  /** AppMenu「新建项目」：nonce 递增时打开与面包屑相同的创建项目对话框。 */
  createProjectNonce?: number;
  /** 顶栏 / slash Compact 已发出、命令尚未结束。 */
  compactPending?: boolean;
  onCompactThread: () => void;
  onCompactPending?: (pending: boolean, token?: number) => number | void;
  isCompactCancelled?: (token?: number) => boolean;
  onViewedTelemetryRefresh?: () => void;
  telemetryRefreshToken?: number;
  onComposerDraftChange?: (sessionId: string, draft: ComposerSnapshot) => void;
  onComposerDraftPublished?: () => void;
  composerDraft?: ComposerSnapshot;
  composerDraftOwner?: string;
  onComposerDraftRestored?: (record: ComposerDraftRecord) => void;
  onComposerSubmitted?: (entry: OutboxEntry, title?: string) => void;
  composerInsertion?: { owner: string | undefined; text: string } | undefined;
  onComposerInsertionApplied?: () => void;
  fileViewerActions?: FileViewerActions;
}) {
  const { scope, isCurrent: sessionCurrent, wait: sessionWait, run: sessionAction } = useSessionLifetime();
  const owner = useConversationOwner();
  const { document, window } = useConversationDom();
  const pureChat = sessionKind === "chat";
  const mdi = useConversationView();
  const hasConversationView = !mdi || mdi.view !== undefined;
  const openFileInViewer = useOpenFile();
  const { t, resolvedLanguage } = useI18n();
  const localHostWritable = useHostControl();
  const zh = resolvedLanguage === "zh";
  const zhRef = useRef(zh);
  zhRef.current = zh;
  const executionTarget = useExecutionTarget();
  const terminalStore = useTerminalStore();
  const [terminalBindingError, setTerminalBindingError] = useOwnerState<unknown>(scope);
  const hostWritable = executionTarget.id !== null || localHostWritable;
  const [draft, setDraft] = useTargetMemory<ComposerSnapshot>("composer-current-draft", () => composerDraft ?? emptySnapshot());
  const composerDraftRef = useOwnerRef<ComposerSnapshot | undefined>(scope, composerDraft);
  composerDraftRef.current = composerDraft;
  const persistDraftChanges = useRef(true);
  const persistenceOwnerRef = useOwnerRef<string | undefined>(scope, undefined);
  /* 精确草稿不重渲；渲染视图仅在状态边界或停止输入后发布。 */
  const publishDraftView = (next: ComposerSnapshot) => {
    if (persistDraftChanges.current) onComposerDraftPublished?.();
    setDraft(next);
  };
  const { draftLive, publishDraft, commitDraft } = useComposerDraft(draft, publishDraftView,
    mdi ? next => flushSync(() => publishDraftView(next)) : undefined, scope);
  const applyingDraft = useOwnerRef(scope, false);
  const draftEdited = useOwnerRef(scope, false);
  const restoredDraftOwner = useOwnerRef<string | undefined>(scope, undefined);
  const draftBlobLoad = useOwnerRef<Promise<ComposerSnapshot | undefined> | undefined>(scope, undefined);
  const notifyDraftChange = useCallback((next: ComposerSnapshot) => {
    if (!persistDraftChanges.current) return;
    draftEdited.current = true;
    const owner = persistenceOwnerRef.current;
    if (owner !== undefined) {
      onComposerDraftChange?.(owner, next);
    }
  }, [onComposerDraftChange, draftEdited]);
  const replaceDraft = useCallback((next: ComposerSnapshot, { persist = true }: { persist?: boolean } = {}) => {
    if (!sessionCurrent()) return;
    const previousPersistence = persistDraftChanges.current;
    persistDraftChanges.current = persist;
    applyingDraft.current = true;
    try {
      const editor = composerRef.current;
      if (editor === null) {
        notifyDraftChange(next);
        commitDraft(next);
        return;
      }
      // Both methods emit the normalized document once, including image labels.
      if (next.doc.nodes.length === 0) editor.clear();
      else editor.setSnapshot(next);
    } finally {
      applyingDraft.current = false;
      persistDraftChanges.current = previousPersistence;
    }
  }, [composerRef, commitDraft, notifyDraftChange, applyingDraft, sessionCurrent]);
  const [busy, setBusy] = useOwnerState(scope, false);

  const [planSaveBusy, setPlanSaveBusy] = useOwnerState(scope, false);
  const [remotePlanSave, setRemotePlanSave] = useOwnerState<{ resolve(path: string | null): void }>(scope);
  const remotePlanSaveRef = useOwnerRef(scope, remotePlanSave);
  remotePlanSaveRef.current = remotePlanSave;
  useLayoutEffect(() => () => remotePlanSaveRef.current?.resolve(null), [scope]);
  const [remotePlanPath, setRemotePlanPath] = useOwnerState(scope, "PLAN.md");
  const planSaveBusyRef = useOwnerRef(scope, false);
  const [sending, setSending] = useOwnerState(scope, false);
  const [pendingRows, setPendingRows] = useTargetMemory<PendingUser[]>("pending-turns", () => []);
  const composerBarRef = useComposerCollisionCollapse();
  const dock = useDockEngine();
  const agentDockLayout = useAgentDockLayout();
  const { bottomResizing, panelResizerRef, onPanelResizePointerDown, onPanelResizeKeyDown, onBottomResizePointerDown, onBottomResizeKeyDown } = useWorkbenchResizers({ sideOpen, panelWidth, onResizePanel, bottomOpen, onBottomOpenChange, bottomHeight, onResizeBottom });
  const [composerError, setComposerError] = useOwnerState<string | undefined>(scope, undefined);
  const [rejectedSlash, setRejectedSlash] = useOwnerState<ComposerSnapshot | undefined>(scope, undefined);
  const [statusToast, setStatusToast] = useOwnerState<string | null>(scope, null);
  const toastedStatusIds = useOwnerRef(scope, new Set<string>());
  /** 已扫过技能名的 user 行 itemId（按会话重置，跟着可见窗口裁剪）。 */
  const usedSkillScanRef = useOwnerRef<{ identityKey: string; itemIds: Set<string> }>(scope, { identityKey: "", itemIds: new Set() });
  const lastStatusToast = useOwnerRef<{ family: "fast-tier" | "prewalk-noop"; at: number } | undefined>(scope, undefined);
  const [submittedLocally, setComposerSubmitted] = useOwnerState(scope, false);
  const [composerExpanded, setComposerExpanded] = useOwnerState(scope, true);
  const [modeCapsulesPresent, setModeCapsulesPresent] = useState(false);
  const composerInputRef = composerRef;
  const composerActions = {
    onAttachFiles: () => { setComposerExpanded(true); composerInputRef.current?.openFilePicker(); },
    onMention: () => { setComposerExpanded(true); composerInputRef.current?.openMention("@"); },
    onCommands: () => { setComposerExpanded(true); composerInputRef.current?.openCommandMenu(); },
  };
  const draftHandoff = useOwnerRef(scope, { onComposerDraftChange, owner: persistenceOwnerRef.current ?? composerDraftOwner ?? mdi?.document.ref.sessionId ?? mdi?.document.id });
  draftHandoff.current = { onComposerDraftChange, owner: persistenceOwnerRef.current ?? composerDraftOwner ?? mdi?.document.ref.sessionId ?? mdi?.document.id };
  useEffect(() => {
    const restored = composerDraftRef.current ?? draftLive.current;
    if (!snapshotIsEmpty(restored)) replaceDraft(restored, { persist: false });
  }, []);
  const [previewSpeeds, setPreviewSpeeds] = useOwnerState<Record<string, StudioSpeed>>(scope, {});
  const previewSpeedKey = previewThreadId ?? "new";
  const previewSpeed = previewSpeeds[previewSpeedKey] ?? "normal";
  const setPreviewSpeed = (speed: StudioSpeed) => {
    setPreviewSpeeds(values => ({ ...values, [previewSpeedKey]: speed }));
  };
  const [queueEdit, setQueueEdit] = useOwnerState<QueueEditState | undefined>(scope, undefined);
  const [contextProjectMenuOpen, setContextProjectMenuOpen] = useOwnerState(scope, false);
  const [contextProjectQuery, setContextProjectQuery] = useOwnerState(scope, "");
  const [createProjectOpen, setCreateProjectOpen] = useOwnerState(scope, false);
  const [createProjectBusy, setCreateProjectBusy] = useOwnerState(scope, false);
  const [createProjectError, setCreateProjectError] = useOwnerState<string | undefined>(scope, undefined);
  const [previewCreatedProject, setPreviewCreatedProject] = useOwnerState<{ id: string; name: string } | null>(scope, null);
  const [previewApprovalMode, setPreviewApprovalMode] = useOwnerState<ApprovalMode>(scope, "yolo");
  const [magicKeyword, setMagicKeyword] = useOwnerState<MagicKeyword | null>(scope, null);
  const [modelMenuNonce, setModelMenuNonce] = useOwnerState(scope, 0);
  const [scheduleOpen, setScheduleOpen] = useOwnerState<{ view: "add" | "list" }>(scope);
  const scheduleRef = useRef<ScheduledPromptsHandle>(null);
  const [modeMenuNonce, setModeMenuNonce] = useOwnerState(scope, 0);
  const [modeOpenToggles, setModeOpenToggles] = useOwnerState(scope, false);
  const [changesFocus, setChangesFocus] = useOwnerState<{ key: number; path?: string; turnId?: string }>(scope, { key: 0 });
  const [commitIntent, setCommitIntent] = useOwnerState<SelectiveCommitIntent | undefined>(scope, undefined);
  /* Git, Changes and `/commit` all land in the same session-scoped panel. */
  const openSelectiveCommit = (intent: Omit<SelectiveCommitIntent, "key"> = {}) => {
    setCommitIntent(previous => ({ ...intent, key: (previous?.key ?? 0) + 1 }));
    dock.store.dispatch({ type: "open", panel: "commit" });
  };
  const { preview, marks } = usePreviewMode();
  const draftInteractiveReady = isDraftInteractiveReady(mdi?.document, preview, state.model.workspaces !== undefined);
  const agentViewBook = sharedSubagentViewBook;
  const contextInspectorOpened = usePanelOpened("context-viewer");
  const openContextInspector = () => dock.store.dispatch({ type: "open", panel: "context-viewer" });
  const localFilesOpened = usePanelOpened("local-files");
  const spillOpened = usePanelOpened("spill-output");
  const [spill, setSpill] = useOwnerState<{ uri: string; scope: string; serial: number }>(scope);
  const [localRequest, setLocalRequest] = useOwnerState<{
    name: string; scope: string; serial: number; onOpenResult?: (opened: boolean) => void;
  }>(scope);
  const [rememberedPlan, setRememberedPlan] = useOwnerState<{ title: string; body: string } | undefined>(scope, undefined);
  const partialAsk = useOwnerRef<InteractionResponseValue | undefined>(scope, undefined);
  const [previewSkip, setPreviewSkip] = useOwnerState(scope, 0);
  const [previewDeckKind, setPreviewDeckKind] = useOwnerState<"plan" | "ask" | null>(scope, null);
  const lastAskDeckRef = useOwnerRef<ClientInteraction | null>(scope, null);
  const [askDeckLeaving, setAskDeckLeaving] = useOwnerState(scope, false);
  useEffect(() => {
    setRememberedPlan(undefined);
  }, [scope, selectedSessionId, previewThreadId]);
  // 预览模式的排队栏演示：t1「跟踪上游 pi-web 更新到 omp-web」流式中显示 fixture
  // 两条消息；操作只改本地列表，不触 Host（AGENTS.md 预览规则）。
  const previewQueueActive = preview === true && previewThreadId === "t1";
  const [previewQueue, setPreviewQueue] = useTargetMemory<QueuedMessage[]>("composer-preview-queue", () => previewQueueActive ? getPreviewQueuedMessages(zh).map(entry => ({ ...entry })) : []);
  const previewQueueSeqRef = useOwnerRef(scope, 100);
  const previewQueueLanguage = useOwnerRef(scope, zh);
  useEffect(() => {
    const previous = getPreviewQueuedMessages(previewQueueLanguage.current);
    previewQueueLanguage.current = zh;
    if (!previewQueueActive) return;
    const translated = getPreviewQueuedMessages(zh);
    setPreviewQueue(queue => queue.map(entry => {
      const original = previous.find(row => row.id === entry.id);
      const next = translated.find(row => row.id === entry.id);
      return original && next && original.text === entry.text ? { ...entry, text: next.text } : entry;
    }));
  }, [scope, previewQueueActive, zh]);
  const queueEditRef = useOwnerRef(scope, queueEdit);
  queueEditRef.current = queueEdit;
  const previewQueueRef = useOwnerRef(scope, previewQueue);
  previewQueueRef.current = previewQueue;
  useLayoutEffect(() => {
    // React clears useImperativeHandle refs before the parent's handoff cleanup.
    // This handle still owns the editor until the next document restores its draft.
    const editor = composerRef.current;
    return () => {
      let draft = editor?.getSnapshot() ?? draftLive.current;
      const editing = queueEditRef.current;
      if (editing) {
        const parked = parkQueueEdit({ queue: previewQueueRef.current, editing, composer: draft });
        setPreviewQueue([...parked.queue]);
        draft = parked.composer;
      }
      const handoff = draftHandoff.current;
      const handoffOwner = handoff.owner;
      if (handoffOwner && (draftEdited.current || editing !== undefined)) {
        handoff.onComposerDraftChange?.(handoffOwner, draft);
      }
      setDraft(draft);
    };
  }, [scope]);
  const queueViewRef = useOwnerRef(scope, { selectedSessionId, preview });
  useEffect(() => {
    const prev = queueViewRef.current;
    queueViewRef.current = { selectedSessionId, preview };
    if (prev.selectedSessionId === selectedSessionId && prev.preview === preview) return;
    const editing = queueEditRef.current;
    if (editing === undefined) return;
    const composer = composerInputRef.current?.getSnapshot() ?? draftLive.current;
    const result = parkQueueEdit({ queue: previewQueueRef.current, editing, composer });
    setPreviewQueue([...result.queue]);
    setQueueEdit(undefined);
    replaceDraft(result.composer);
  }, [scope, selectedSessionId, preview]);
  // Composer content belongs to the viewed conversation, not to the workbench
  // shell.  Clear the editor when navigation changes the conversation identity
  // so a draft from A can never leak into B (or the fresh-chat surface).
  const composerViewRef = useOwnerRef<{ readonly sessionId: string | undefined; readonly threadId: string | undefined; readonly viewIdentity: string | undefined }>(scope, {
    sessionId: selectedSessionId,
    threadId: selectedThreadId,
    viewIdentity,
  });
  useEffect(() => {
    const previous = composerViewRef.current;
    composerViewRef.current = { sessionId: selectedSessionId, threadId: selectedThreadId, viewIdentity };
    if (previous.sessionId === selectedSessionId && previous.threadId === selectedThreadId && previous.viewIdentity === viewIdentity) return;
    const liveDraft = composerRef.current?.getSnapshot() ?? draftLive.current;
    if (previous.sessionId === undefined && selectedSessionId !== undefined
      && previous.viewIdentity === viewIdentity && snapshotFrom(state)?.sessionId === selectedSessionId) {
      if (draftEdited.current) onComposerDraftChange?.(selectedSessionId, liveDraft);
      // An upload can be the first edit. Its placeholder has no serialized content
      // yet, so restoring the empty draft here would cancel the pending import.
      if (draftEdited.current || mdi?.document.ref.draftId) return;
    }
    draftEdited.current = false;
    restoredDraftOwner.current = undefined;
    const restoredSnapshot = composerDraftRef.current ?? emptySnapshot();
    replaceDraft(restoredSnapshot, { persist: false });
    setComposerError(undefined);
    setQueueEdit(undefined);
  }, [scope, selectedSessionId, selectedThreadId, viewIdentity]);
  const snapshot = snapshotFrom(state);
  const terminalConversationId = mdi?.view && mdi.view.placement !== "main" ? mdi.document.id : undefined;
  const terminalSessionId = !pureChat && (terminalConversationId || !mdi) ? snapshot?.sessionId : undefined;
  const terminalTarget = preview ? null : executionTarget.id;
  const terminalWorkspace = preview ? state.bootstrap?.selected?.workspaceId : workspaceId;
  const terminalBindings = useSyncExternalStore(terminalStore.subscribe, () => terminalStore.snapshot().sessions
    .filter(session => session.kind !== "tmux-pane" && session.targetId === terminalTarget && session.workspaceId === terminalWorkspace
      && (session.conversationId === terminalConversationId || !session.conversationId && session.sessionId === terminalSessionId))
    .map(session => session.id).join(","));
  useEffect(() => {
    if (state.loading || !terminalConversationId || !terminalSessionId) return;
    void sessionAction(() => terminalStore.rebindConversation(terminalConversationId, terminalSessionId, terminalTarget, terminalWorkspace).catch(setTerminalBindingError));
  }, [scope, terminalStore, terminalConversationId, terminalSessionId, terminalTarget, terminalWorkspace, terminalBindings, state.loading]);
  const rosterAgents = viewedAgents ?? (selectedSessionId === undefined || selectedSessionId === snapshot?.sessionId ? snapshot?.agents : undefined);
  const agentParentSessionId = preview ? `preview:${previewThreadId ?? "current"}` : selectedSessionId ?? snapshot?.sessionId;
  const agentScope = agentSwarmScope(executionTarget.id, workspaceId, agentParentSessionId, preview);
  const recentAgentPanel = agentDockLayout.lastAgentPanel;
  const recentAgent = recentAgentPanel ? agentDockLayout.agentPanels[recentAgentPanel] : undefined;
  const inspectTarget = recentAgent?.scope === agentScope && recentAgentPanel && locatePanel(agentDockLayout, recentAgentPanel) ? recentAgent.target : null;
  const dockAgents = useMemo(() => preview ? getPreviewDockAgents(zh) : rosterAgents ?? [], [preview, preview ? zh : false, rosterAgents]);
  const openedAgentIds = Object.entries(agentDockLayout.agentPanels).filter(([id, descriptor]) => descriptor.scope === agentScope && locatePanel(agentDockLayout, id as PanelId)).map(([, descriptor]) => descriptor.target.agentId);
  const { openAgentDetail, openAgentFromCatalog } = useMemo(
    () => agentDockActions(dock.store, agentScope, agentParentSessionId, dockAgents),
    [dock.store, agentScope, agentParentSessionId, dockAgents],
  );
  /** The deck's BTW action opens the agent's tab on its BTW page; the serial lets a repeat request re-apply. */
  const [agentBtwIntent, setAgentBtwIntent] = useOwnerState<{ scope: string; agentId: string; serial: number } | null>(scope, null);
  const connection = state.clientState?.connection;
  const runtime = connection?.runtime ?? state.bootstrap?.runtime;
  const commands = state.clientState?.commands ?? {};
  const pendingInteraction = pureChat ? null : (state.clientState?.interaction.pending ?? null);
  const externalApprovalResolution = preview || pureChat ? null : (state.clientState?.interaction.externalResolution ?? null);
  useFormInteractionLifecycle(pendingInteraction);
  const readForm = useCallback(async (interaction: Extract<ClientInteraction, { kind: "form" }>) => {
    const result = await sessionWait(() => client.query("interaction.form.read", { sessionId: interaction.sessionId, interactionId: interaction.interactionId, leaseGeneration: interaction.leaseGeneration }));
    return result.form;
  }, [client]);
  const askDeckLive = isAskDeckInteraction(pendingInteraction);
  if (askDeckLive && pendingInteraction) lastAskDeckRef.current = pendingInteraction;
  useEffect(() => {
    if (askDeckLive) {
      setAskDeckLeaving(false);
      return;
    }
    if (pendingInteraction !== null) {
      lastAskDeckRef.current = null;
      setAskDeckLeaving(false);
      return;
    }
    if (lastAskDeckRef.current === null) return;
    if (motionReduced()) {
      lastAskDeckRef.current = null;
      setAskDeckLeaving(false);
      return;
    }
    setAskDeckLeaving(true);
    const timer = window.setTimeout(() => {
      lastAskDeckRef.current = null;
      setAskDeckLeaving(false);
    }, ASK_GENIE_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [scope, askDeckLive, pendingInteraction]);
  const askDeckInteraction = askDeckLive
    ? pendingInteraction
    : askDeckLeaving
      ? lastAskDeckRef.current
      : null;
  const deckInteraction = askDeckInteraction ?? pendingInteraction;
  const capabilities = usableCapabilityManifest(
    state.model.capabilities,
    connection?.capabilityManifest,
    state.bootstrap?.capabilityManifest,
  );
  const commandManifest = state.model.commandManifest;
  const runtime195 = useRuntime195Value({ upstreamVersion: runtime?.upstreamVersion, runtimeVersion: runtime?.runtimeVersion, manifest: capabilities, preview });
  const capabilityById = useMemo(() => new Map((capabilities?.capabilities ?? []).map((capability) => [capability.id, capability])), [capabilities]);
  const can = (id: string) => {
    const entry = capabilityById.get(id);
    if (!entry || entry.grade === "unavailable") return false;
    if (connection?.resyncRequired) return false;
    if (runtime?.classification === "limited-system") return false;
    return true;
  };
  const hasSpeedControl = preview || (can("session.speed.get") && can("session.speed.set"));
  const conversationClient = useMemo(() => asConversationClient(client), [client]);
  const runtimeConnected = runtime?.status === "connected";
  const [moveDialog, setMoveDialog] = useState<{ path: string } | null>(null);
  const [handoffDialog, setHandoffDialog] = useState<{ instructions: string } | null>(null);
  const [branchMapOpen, setBranchMapOpen] = useState(false);
  const [branchTarget, setBranchTarget] = useState<string>();
  const [branchMode, setBranchMode] = useState<"compare" | "rewind">();
  useEffect(() => {
    if (!branchMapOpen) { setBranchTarget(undefined); setBranchMode(undefined); }
  }, [branchMapOpen]);
  useEffect(() => { setBranchMapOpen(false); }, [selectedSessionId ?? snapshot?.sessionId, preview, previewThreadId]);
  const [perfDialog, setPerfDialog] = useState<{ days: number } | null>(null);
  // OMP v19.5.0 `/loop`: while the user is writing a draft, ask the Runtime to
  // hold the next loop re-prompt so it doesn't fire under their cursor.
  const loopDraftHolding = !snapshotIsEmpty(draft);
  const loopHoldSession = snapshot?.sessionId;
  const loopHoldSupported = runtime195.has("loop.draftHold");
  const branchMapSupported = preview || runtime195.has("session.tree.graph") && Boolean(selectedSessionId ?? snapshot?.sessionId);
  // Alt+B toggles the branch map wherever focus is in this workbench window.
  useEffect(() => {
    if (!branchMapSupported) return;
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.code !== "KeyB") return;
      event.preventDefault();
      setBranchMapOpen(open => !open);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [branchMapSupported]);
  useEffect(() => {
    if (preview || !runtimeConnected || !loopHoldSupported || !loopHoldSession || !snapshot?.loop) return;
    const timer = window.setTimeout(() => {
      void client.query("loop.draftHold", { sessionId: loopHoldSession, holding: loopDraftHolding }).catch(() => undefined);
    }, loopDraftHolding ? 0 : 400);
    return () => window.clearTimeout(timer);
  }, [client, preview, runtimeConnected, loopHoldSession, loopHoldSupported, loopDraftHolding, Boolean(snapshot?.loop)]);
  useEffect(() => {
    if (preview || !loopHoldSession || !loopHoldSupported || !runtimeConnected || !snapshot?.loop) return;
    return () => { void client.query("loop.draftHold", { sessionId: loopHoldSession, holding: false }).catch(() => undefined); };
  }, [client, preview, runtimeConnected, loopHoldSession, loopHoldSupported, Boolean(snapshot?.loop)]);
  const [jobStripHost, setJobStripHost] = useState<HTMLDivElement | null>(null);
  const previewTanStore = usePreviewTans(preview && previewThreadId === PREVIEW_195_THREAD);
  const tanOwner = !preview && runtimeConnected && runtime195.has("tan.live") ? snapshot?.sessionId : undefined;
  const [restoredTans, setRestoredTans] = useState<{ owner: string; items: Record<string, TanSessionView> }>();
  useEffect(() => {
    setRestoredTans(undefined);
    if (!tanOwner) return;
    let active = true;
    void client.query("tan.list", { sessionId: tanOwner }).then(({ items }) => {
      if (active) setRestoredTans({ owner: tanOwner, items: Object.fromEntries(items.map(tan => [tan.tanId, tan])) });
    }, () => { /* Live events still update the current conversation. */ });
    return () => { active = false; };
  }, [client, tanOwner, snapshot?.runtimeId]);
  const liveTans = useMemo(() => preview ? previewTanStore.tans : !tanOwner ? EMPTY_TANS : {
    ...(restoredTans?.owner === tanOwner ? restoredTans.items : {}), ...state.clientState?.entities.tans,
  }, [preview, previewTanStore.tans, tanOwner, restoredTans, state.clientState?.entities.tans]);
  const tanSessionKey = preview ? `preview:${previewThreadId ?? ""}` : snapshot?.sessionId;
  const popOutTan = useCallback((tan: TanSessionView) => {
    if (tanSessionKey === undefined) return;
    dock.store.dispatch({ type: "tan-open", panel: tanPanelId(tanSessionKey, tan.tanId), descriptor: { sessionId: tanSessionKey, tanId: tan.tanId, name: tan.name } });
  }, [dock.store, tanSessionKey]);
  const realTanActions = useTanActions(preview ? null : client, snapshot?.sessionId, popOutTan);
  const tanActions = useMemo(() => preview ? { ...previewTanStore.actions, popOut: popOutTan } : realTanActions, [preview, previewTanStore.actions, popOutTan, realTanActions]);
  const tanDisabledReason = preview ? undefined : !runtimeConnected ? t("common.unavailable") : !runtime195.has("tan.live") ? t("r195.common.upgradeRequired") : undefined;
  // The viewed chat owns the browser pages, matching the dock layout's scope.
  const browserChatId = preview ? previewThreadId : selectedSessionId ?? snapshot?.sessionId;
  const insertBrowserReferences = useCallback((references: BrowserElementReference[]) => {
    revealMainWindow(); onRoute("workbench"); setComposerExpanded(true);
    for (const element of references) {
      const reference = browserReferenceSnapshot(element);
      composerInputRef.current?.insertChip({ kind: "browser", label: reference.title, reference });
      if (element.screenshot) composerInputRef.current?.insertChip({ kind: "image", label: element.tagName, image: { type: "image", mimeType: element.screenshot.mimeType, data: element.screenshot.data } });
    }
    composerInputRef.current?.focus();
  }, [scope, onRoute]);
  const agentRosterSource = preview ? "live" : selectedSessionId !== undefined && snapshot?.sessionId !== undefined && selectedSessionId !== snapshot.sessionId ? "history" : !runtimeConnected || connection?.resyncRequired ? "offline" : "live";
  useLayoutEffect(() => {
    if (pureChat) { dock.setAgentCatalog(null); return; }
    const zh = resolvedLanguage === "zh";
    dock.setAgentCatalog({ scope: agentScope, open: openAgentFromCatalog, entries: dockAgents.filter(agent => agent.kind !== "main").map(agent => {
      const presentation = agentPresentation(agent, preview, zh);
      return { agentId: agent.agentId, name: agent.displayName, model: presentation.modelTitle,
        status: presentation.status, tone: presentation.tone, stale: agentRosterSource !== "live" };
    }) });
  }, [dock.setAgentCatalog, agentScope, dockAgents, openAgentFromCatalog, preview, resolvedLanguage, agentRosterSource, pureChat]);
  // A resident session is activated asynchronously after history selection.
  // Do not start an archive read for it only to throw that work away when the
  // live epoch arrives a moment later.
  const selectedResident = selectedSessionId === undefined
    ? undefined
    : residentForSession(state.clientState?.entities.residents, selectedSessionId);
  const deferResidentHydrate = selectedResident !== undefined && snapshot?.sessionId !== selectedSessionId;
  const conversationIdentity = selectedSessionId === undefined
    ? sessionCreating === true || draftPresetEditable || snapshot === undefined
      ? null
      : { runtimeEpoch: snapshot.runtimeEpoch, sessionId: snapshot.sessionId }
    : {
        sessionId: selectedSessionId as SessionId,
        ...(snapshot?.sessionId === selectedSessionId ? { runtimeEpoch: snapshot.runtimeEpoch } : {}),
      };
  const convo = useConversation({
    enabled: hasConversationView,
    preview,
    client: conversationClient,
    identity: conversationIdentity,
    // Persistent archive reads are Broker/Host-owned and do not require a
    // currently connected Runtime capability manifest.
    canRead: true,
    runtimeConnected,
    syncRevision: preview ? 0 : executionTarget.syncRevision,
    deferHydrate: deferResidentHydrate,
    ...(previewThreadId === undefined ? {} : { previewThreadId }),
  });
  const cachedBodyReady = selectedSessionId !== undefined && convo.state.identity?.sessionId === selectedSessionId && convo.rows.length > 0;
  const preparationCard = draftWorktree && "state" in draftWorktree ? draftWorktree : undefined;
  const contentLoading = state.loading && !draftInteractiveReady && !cachedBodyReady && !preparationCard;
  const viewedSessionId = !preview && workbenchVisible && state.route === "workbench" && (!mdi || mdi.active)
    && !contentLoading && convo.state.hydrateStatus === "ready" && convo.state.identity?.sessionId === conversationIdentity?.sessionId
    ? conversationIdentity?.sessionId : undefined;
  useViewedConversation(executionTarget.id, viewedSessionId, onSessionView);
  const [compactReloadHold, setCompactReloadHold] = useOwnerState(scope, false);
  const [reconnectingSession, setReconnectingSession] = useOwnerState(scope, false);
  const compactingNow = compactPending === true || snapshot?.isCompacting === true || compactReloadHold;
  const wasCompactPending = useOwnerRef(scope, false);
  const reloadConversation = useOwnerRef(scope, convo.reload);
  reloadConversation.current = convo.reload;
  useEffect(() => {
    if (wasCompactPending.current && compactPending !== true) {
      setCompactReloadHold(true);
      void sessionAction(() => reloadConversation.current().finally(() => setCompactReloadHold(false)));
    }
    wasCompactPending.current = compactPending === true;
  }, [scope, compactPending]);
  useEffect(() => {
    // 增量扫描：`mergeUsedSkills` 做并集，所以只需要交出「这次新看到的」技能名。
    // 原实现每次 rows 换身份就对全部 user 行重跑一遍正则，长会话下是 O(全对话)。
    // 记住已扫过的 itemId 而不是行数：`loadOlder` 会往前插，窗口也会从头裁。
    const scanned = usedSkillScanRef.current;
    if (scanned.identityKey !== convo.identityKey) {
      scanned.identityKey = convo.identityKey;
      scanned.itemIds = new Set();
    }
    const names = new Set<string>();
    const present = new Set<string>();
    for (const row of convo.rows) {
      if (row.type !== "user") continue;
      present.add(row.itemId);
      if (scanned.itemIds.has(row.itemId)) continue;
      scanned.itemIds.add(row.itemId);
      for (const name of skillNamesInText(row.text)) names.add(name);
    }
    // 跟着窗口裁，别让它随会话长度无界增长。
    for (const itemId of scanned.itemIds) if (!present.has(itemId)) scanned.itemIds.delete(itemId);
    if (names.size > 0) onUsedSkillsChange?.(convo.identityKey, names);
  }, [scope, convo.rows, convo.identityKey, onUsedSkillsChange]);
  useEffect(() => {
    toastedStatusIds.current = new Set();
  }, [scope, convo.identityKey]);
  useEffect(() => {
    for (const notice of convo.state.notices) {
      if (!isTransientStatusNotice(notice.message, notice.source)) continue;
      if (toastedStatusIds.current.has(notice.id)) continue;
      toastedStatusIds.current.add(notice.id);
      // 只在切会话时清（见上方），所以单个长会话里它会随通知条数单调增长。
      // 通知本身封顶 100 条（`NOTICE_LIMIT`），去重集合留 4 倍余量足够。
      if (toastedStatusIds.current.size > TOASTED_NOTICE_MEMORY) {
        const oldest = toastedStatusIds.current.values().next().value;
        if (oldest !== undefined) toastedStatusIds.current.delete(oldest);
      }
      const claimed = claimTransientToast(
        transientStatusFamily(notice.message, notice.source),
        lastStatusToast.current,
      );
      lastStatusToast.current = claimed.next;
      if (claimed.show) setStatusToast(notice.message);
    }
  }, [scope, convo.state.notices]);
  /* ConversationPane 内的 minimap 与 transcript 共享同一 scroller。 */
  const convoScrollerRef = useRef<HTMLElement | null>(null);
  const computerApprovalRef = useRef<HTMLDivElement>(null);
  const composerBoxRef = useRef<HTMLDivElement>(null);
  const [computerFrameIntent, setComputerFrameIntent] = useOwnerState<ComputerFrameIntent>(scope);
  const computerSessionId = selectedSessionId ?? snapshot?.sessionId;
  const computerScopeKey = JSON.stringify([executionTarget.id, executionTarget.syncRevision, connection?.authorityEpoch, connection?.runtimeEpoch ?? snapshot?.runtimeEpoch]);
  const openComputerFrame = useCallback((intent: Omit<ComputerFrameIntent, "id">) => {
    setComputerFrameIntent({ ...intent, id: crypto.randomUUID() });
    // Open restores the user's existing Dock location; never force a move to the right rail.
    dock.store.dispatch({ type: "open", panel: "computer" });
  }, [scope, dock.store]);
  useEffect(() => { setComputerFrameIntent(undefined); }, [scope, computerSessionId, computerScopeKey]);
  const revealComputerAction = async (action?: { sessionId: string; toolCallId?: string; agentId?: string }) => {
    onRoute("workbench");
    if (!action) { composerInputRef.current?.focus(); return true; }
    if (!action.toolCallId) return false;
    if (!action.agentId && action.sessionId === computerSessionId) return revealConversationTarget(convoScrollerRef.current, { toolCallId: action.toolCallId });
    const child = action.agentId;
    if (!child) return false;
    openAgentDetail({ agentId: child });
    await sessionWait(() => new Promise<void>(resolve => window.requestAnimationFrame(() => resolve())));
    const host = dock.hosts.get(agentPanelId(agentScope, child));
    return revealConversationTarget(host.element.querySelector<HTMLElement>(".sa-inspect-scroll"), { toolCallId: action.toolCallId });
  };
  const welcomeGate = {
    preview,
    compacting: compactingNow,
    rowCount: convo.rows.length,
    hydrateStatus: convo.state.hydrateStatus,
    demo: convo.demo,
    ...(sessionCreating === undefined ? {} : { sessionCreating }),
    ...(previewThreadId === undefined ? {} : { previewThreadId }),
    ...(selectedSessionId === undefined ? {} : { selectedSessionId }),
  };
  const isNewConversation = isNewConversationSurface(welcomeGate);
  /* 项目 / 分支 / 执行位置 / 变更统计条只属于「新对话且还没发送」的界面；
     已开始的对话整条不显示（项目与分支在顶栏里）。 */
  // A fresh draft of either kind keeps the right-hand tools out of the way until
  // the first message goes out, so Agent and Chat drafts share one layout.
  const { outbox, items: allDeliveries } = useOutbox(client, executionTarget.id, preview);
  // A draft reopened while the Host prepares it still owns the original target.
  const composerSubmitted = submittedLocally || (!selectedSessionId && allDeliveries.some(({ entry }) =>
    entry.phase !== "failed" && entry.phase !== "cancelled" && entry.draftId === (composerDraftOwner ?? mdi?.document.id ?? owner)));
  const freshDraft = isNewConversation && !composerSubmitted;
  const showContextStrip = !pureChat && freshDraft;
  const draftKindEditable = isNewConversation && selectedSessionId === undefined && !composerSubmitted && !sessionCreating && !sending;
  const agentWorkspaceId = (preview ? [previewProjectId] : [
    mdi?.document.ref.workspaceId, workspaceId, state.bootstrap?.selected?.workspaceId, state.model.workspaces?.activeWorkspaceId,
  ]).find(id => id !== undefined && id !== CHAT_WORKSPACE_ID);
  const welcomeWorkspaceId = pureChat ? CHAT_WORKSPACE_ID : agentWorkspaceId;
  const needsAgentWorkspace = !pureChat && isNewConversation && agentWorkspaceId === undefined;
  const hideNewConversationRail = freshDraft && !dock.newConversationRailOpened;
  useLayoutEffect(() => {
    dock.setNewConversation(freshDraft);
  }, [dock.setNewConversation, freshDraft]);
  useLayoutEffect(() => () => dock.setNewConversation(false), [dock.setNewConversation]);
  const showWelcome = shouldShowConversationWelcome(welcomeGate);
  /* 在屏面的欢迎态：由 ConversationPane 上报（leaving 期间保留旧屏）。壳层布局类
     跟它走，避免切换瞬间 minimap 占宽把还在淡出的欢迎页向左顶。 */
  const [surfaceWelcome, setSurfaceWelcome] = useState(showWelcome);
  const [readingColumn, setReadingColumn] = useState<HTMLDivElement | null>(null);
  const readingColumnRef = useMemo(() => ({ current: readingColumn }), [readingColumn]);
  const [bottomReveal, setBottomReveal] = useState<HTMLButtonElement | null>(null);
  const bottomRevealRef = useMemo(() => ({ current: bottomReveal }), [bottomReveal]);
  const conversationWorkspace = useConversationWorkspace();
  const conversationWidth = useConversationWidth();
  useReadingColumn(readingColumnRef, conversationWidth, surfaceWelcome);
  useBottomToggleClearance(readingColumnRef, bottomRevealRef, !mdi || mdi.active, conversationWorkspace?.slots.bottomReveal);
  const [jumpPill, setJumpPill] = useState<{ visible: boolean; jumpToLatest: () => void } | undefined>(undefined);
  const jumpPillRef = useRef<{ visible: boolean; jumpToLatest: () => void } | undefined>(undefined);
  const jumpToLatestSlot = useCallback((slot: { visible: boolean; jumpToLatest: () => void }) => {
    const previous = jumpPillRef.current;
    if (previous !== undefined && previous.visible === slot.visible && previous.jumpToLatest === slot.jumpToLatest) return;
    jumpPillRef.current = slot;
    setJumpPill(slot);
  }, []);
  const taskProgress = useMemo(() => {
    if (preview) {
      if (isNewConversation) return { todos: [], files: [] };
      return { todos: getPreviewTodos(zh), files: PREVIEW_TODO_FILES };
    }
    return sessionTaskProgress(convo.rows);
  }, [convo.rows, isNewConversation, preview, preview ? zh : false]);
  const testRuns = useMemo(() => preview ? [] : projectAgentTestRuns(convo.rows), [convo.rows, preview]);
  const activeWorkspace = state.model.workspaces?.workspaces.find((workspace) => workspace.active);
  const gitWorkspaceId = preview || pureChat ? undefined : agentWorkspaceId as WorkspaceId | undefined;
  const gitContext = useGitContext(client, showContextStrip ? gitWorkspaceId : undefined);
  const environmentOpened = usePanelOpened("environment");
  const [branchMenuWorkspace, requestBranchDetails] = useOwnerState<WorkspaceId>(scope);
  const realGit = useGitRepository(client, environmentOpened || branchMenuWorkspace === gitWorkspaceId || gitContext.failed ? gitWorkspaceId : undefined);
  const contextHead = gitContext.head ?? (gitContext.failed ? realGit.repository : undefined);
  const contextStats = gitContext.stats ?? (gitContext.failed ? realGit.repository : undefined);
  const activePreviewProject = preview ? findPreviewProject(previewProjectId ?? "", zh) : undefined;
  const gitScope = `${preview ? "preview" : "real"}:${executionTarget.id ?? "local"}:${preview ? previewProjectId ?? "none" : activeWorkspace?.workspaceId ?? "none"}`;
  const gitSharedWorkspaceId = preview ? `preview-${previewProjectId ?? "none"}` as WorkspaceId : activeWorkspace?.workspaceId;
  const contextProjectName = preview
    ? (previewCreatedProject?.name ?? activePreviewProject?.name ?? (zh ? "未选择项目" : "No project selected"))
    : (activeWorkspace?.name ?? (zh ? "未选择项目" : "No project selected"));
  const normalizedProjectQuery = contextProjectQuery.trim().toLocaleLowerCase();
  const previewProjectOptions = getPreviewProjects(zh).filter((project) => project.name.toLocaleLowerCase().includes(normalizedProjectQuery));
  // 项目选择器同样按稳定顺序，切换后列表不重排。
  const workspaceOptions = sidebarProjectOrder(state.model.workspaces).filter((workspace) => workspace.name.toLocaleLowerCase().includes(normalizedProjectQuery));
  const unifiedProjectOptions = unifiedProjects?.filter((item) =>
    item.name.toLocaleLowerCase().includes(normalizedProjectQuery)
    || (item.badge?.name.toLocaleLowerCase().includes(normalizedProjectQuery) ?? false),
  );
  const openCreateProject = () => {
    setContextProjectMenuOpen(false);
    setCreateProjectError(undefined);
    setCreateProjectOpen(true);
  };
  useEffect(() => {
    if (!createProjectNonce) return;
    openCreateProject();
  }, [createProjectNonce]);
  const createLocalProject = async (requestedName: string) => {
    if (createProjectBusy) return;
    const name = requestedName.trim();
    setCreateProjectError(undefined);
    if (preview) {
      setPreviewCreatedProject({ id: `preview-created-${Date.now()}`, name: name || (marks ? (zh ? "演示新项目" : "Demo new project") : (zh ? "新项目" : "New project")) });
      setCreateProjectOpen(false);
      return;
    }
    const localClient = executionTarget.localClient ?? client;
    setCreateProjectBusy(true);
    try {
      const handle = await sessionWait(() => chooseHostProject(localClient, name));
      if (!handle) return;
      const model = await sessionWait(() => waitReceipt<WorkspaceListReadModel>(localClient, handle.requestId, null));
      const active = model.workspaces.find((workspace) => workspace.active);
      if (!active) throw new Error(zhRef.current ? "选择的文件夹未注册为项目" : "The selected folder is not registered as a project");
      executionTarget.reportCatalog(null, model);
      if (executionTarget.id !== null && onOpenUnifiedProject) {
        onOpenUnifiedProject({
          key: `local:${active.workspaceId}`,
          targetId: null,
          targetKind: "local",
          workspaceId: active.workspaceId,
          name: active.name,
          root: active.root ?? "",
          active: true,
          live: true,
        });
      } else {
        onSelectProject({ id: active.workspaceId, name: active.name });
      }
      setCreateProjectOpen(false);
    } catch (error) {
      const message = hostErrorMessage(error, "");
      if (
        (error as { readonly code?: string })?.code === "WORKSPACE_PICK_CANCELLED" ||
        (error as { readonly code?: string })?.code === "OPERATION_CANCELLED" ||
        message.toLowerCase().includes("cancel") ||
        message.includes("取消")
      ) {
        return;
      }
      setCreateProjectError(hostErrorMessage(error, zhRef.current ? "创建项目失败" : "Failed to create project"));
    } finally {
      setCreateProjectBusy(false);
    }
  };
  const handleCreatedRemote = async (created: CreatedRemoteProjectResult) => {
    if (preview) {
      setPreviewCreatedProject({ id: created.workspaceId, name: created.name });
      return;
    }
    await onCreatedRemoteProject?.(created);
  };
  useEffect(() => {
    setComposerSubmitted(false);
    setComposerExpanded(true);
  }, [scope, previewThreadId, selectedSessionId, selectedThreadId]);
  const convoRef = useOwnerRef(scope, convo);
  convoRef.current = convo;
  useLayoutEffect(() => {
    for (const row of pendingRows) if (!row.sessionId || row.sessionId === selectedSessionId)
      convoRef.current.trackPending(row);
  }, [scope, convo.engine]);
  const selectedTargetRef = useOwnerRef(scope, { selectedSessionId, selectedThreadId });
  selectedTargetRef.current = { selectedSessionId, selectedThreadId };
  const run = useCallback(async <T extends CommandName>(name: T, input: CommandInput<T>, reportInPlan = false): Promise<boolean> => {
    const concurrent = isLiveSessionPreferenceCommand(name) || name === "interaction.respond";
    if (busy && !concurrent) return false;
    if (!concurrent) setBusy(true);
    try {
      const handle = await sessionWait(() => client.command(name, input));
      const result = await sessionWait(() => waitReceipt<{ readonly syncStatus?: "complete" | "partial"; readonly failedSessions?: number }>(client, handle.requestId));
      if (name === "permissions.mode.set" && result.syncStatus === "partial") {
        setComposerError(zhRef.current ? `权限模式仅同步到部分 Runtime（${result.failedSessions ?? 0} 个失败），请稍后重试。` : `Permission mode synced to only some Runtimes (${result.failedSessions ?? 0} failed); please try again later.`);
        return false;
      }
      setComposerError(undefined);
      return true;
    } catch (error) {
      if (reportInPlan) throw new Error(hostErrorMessage(error, zhRef.current ? "计划操作失败" : "Plan operation failed"));
      const message = hostErrorMessage(error, zhRef.current ? "操作失败" : "Operation failed");
      if (isTransientStatusNotice(message)) {
        const claimed = claimTransientToast(transientStatusFamily(message), lastStatusToast.current);
        lastStatusToast.current = claimed.next;
        if (claimed.show) setStatusToast(message);
        return false;
      }
      setComposerError(message);
      return false;
    } finally {
      if (!concurrent) setBusy(false);
    }
  }, [busy, client]);
  const respondInDeck = useCallback((decision: "submit" | "cancel", value?: InteractionResponseValue): Promise<boolean> => {
    if (!pendingInteraction) return Promise.resolve(false);
    return respondToInteraction(client, pendingInteraction, decision, value);
  }, [pendingInteraction, client]);
  // Composer actions use a boolean outcome; the card receives the original
  // Host error so it can show the cause and offer a fresh snapshot.
  const respond = useCallback(async (decision: "submit" | "cancel", value?: InteractionResponseValue): Promise<boolean> => {
    try {
      return await sessionWait(() => respondInDeck(decision, value));
    } catch (error) {
      setComposerError(hostErrorMessage(error, zhRef.current ? "响应失败" : "Response failed"));
      return false;
    }
  }, [scope, respondInDeck]);
  const refreshInteraction = useCallback(() => client.bootstrap(), [client]);
  const nativePlanEnabled = !preview && runtimeConnected && can("mode.plan.review.details") && can("mode.plan.review.resolve");
  const planExecution = useNativePlanReview(client, snapshot?.sessionId, nativePlanEnabled, snapshot?.plan?.status === "review", snapshot?.stateVersion);
  const submitPlanDecision = useCallback((decision: "execute" | "compact" | "keep" | "refine" | "dismiss", feedback?: string): Promise<boolean> => {
    if (!nativePlanEnabled) return run("mode.plan.review.respond", { decision, ...(feedback ? { feedback } : {}) }, true);
    const reviewId = planExecution.details?.reviewId;
    if (!snapshot?.sessionId || !reviewId || !planExecution.details?.available || planExecution.loading) {
      setStatusToast(planExecution.error || (zhRef.current ? "计划评审已变化，请稍后重试" : "Plan review changed; please try again shortly"));
      return Promise.resolve(false);
    }
    return run("mode.plan.review.resolve", { sessionId: snapshot.sessionId, reviewId, decision,
      ...(["execute", "compact", "keep"].includes(decision) && planExecution.role ? { role: planExecution.role } : {}),
      ...(feedback ? { feedback } : {}) }, true);
  }, [scope, nativePlanEnabled, planExecution.details, planExecution.role, planExecution.loading, planExecution.error, snapshot?.sessionId, run]);
  const respondPlanReview = useCallback(async (id: PlanActionId, detail?: PlanActionDetail): Promise<boolean> => {
    if (id === "refine") {
      const feedback = detail?.feedback?.trim();
      if (feedback) {
        return submitPlanDecision("refine", feedback);
      }
      // Older runtimes require non-empty feedback on refine. They cannot reopen a closed card.
      const decision = snapshot?.plan?.reviewHidden === undefined ? "dismiss" : "refine";
      const ok = await sessionWait(() => submitPlanDecision(decision));
      if (ok) {
        setStatusToast(zhRef.current ? "请在输入框写下修改意见" : "Write your requested changes in the input box");
        queueMicrotask(() => { if (sessionCurrent()) composerInputRef.current?.focus(); });
      }
      return ok;
    }
    if (id === "dismiss") {
      const ok = await sessionWait(() => submitPlanDecision("dismiss"));
      if (ok) queueMicrotask(() => { if (sessionCurrent()) composerInputRef.current?.focus(); });
      return ok;
    }
    // 「压缩后执行」与顶栏「压缩」按钮共用同一套反馈：渲染端主动点亮
    // 「压缩中」行，压缩完成、执行提交（收到回执）后再熄灭——快照的
    // isCompacting 推送在 Plan 审批路径上不保证及时可见（尤其 snapcompact）。
    const compacting = id === "compact";
    const compactToken = compacting ? onCompactPending?.(true) : undefined;
    const token = typeof compactToken === "number" ? compactToken : undefined;
    try {
      return await sessionWait(() => submitPlanDecision(id));
    } finally {
      if (compacting) onCompactPending?.(false, token);
    }
  }, [scope, onCompactPending, submitPlanDecision, snapshot?.plan?.reviewHidden]);
  /** 收集「保存并退出」的目标路径：桌面端经白名单 IPC 走 Main 的原生另存为
      对话框（默认 `<工作区>/PLAN.md`，返回工作区相对路径）；浏览器 dev /
      测试环境回退 window.prompt。Electron 渲染进程不支持 prompt，旧 preload
      没有新通道时保持静默失败而不是抛错。取消 / 空输入 / 工作区外 → null，
      不发起保存。 */
  const pickPlanSaveTarget = useCallback(async (): Promise<string | null> => {
    if (executionTarget.id) {
      setRemotePlanPath("PLAN.md");
      return new Promise(resolve => setRemotePlanSave({ resolve }));
    }
    const chrome = globalThis.ompStudioChrome;
    if (chrome?.pickPlanSavePath !== undefined) {
      if (activeWorkspace === undefined) {
        setStatusToast(zhRef.current ? "没有可用的本地项目，无法选择保存位置" : "No local project is available to choose a save location");
        return null;
      }
      const picked = await sessionWait(() => chrome.pickPlanSavePath({ workspaceId: activeWorkspace.workspaceId }));
      if (picked.status === "cancelled") return null;
      if (picked.status === "outside-workspace") {
        setStatusToast(zhRef.current ? `保存位置在工作区外（${picked.fileName}），已取消保存` : `Save location is outside the workspace (${picked.fileName}); save cancelled`);
        return null;
      }
      return picked.relativePath;
    }
    try {
      const raw = window.prompt(zhRef.current ? "请输入相对于工作区的 PLAN.md 路径：" : "Enter a PLAN.md path relative to the workspace:", "PLAN.md");
      const normalized = raw?.trim();
      if (normalized) return normalized;
    } catch {
      /* Electron 不支持 window.prompt（electron/electron#472）。 */
    }
    return null;
  }, [scope, activeWorkspace, executionTarget.id]);
  const savePlanAndQuit = useCallback(async (): Promise<PlanOperationResult> => {
    if (!canStartPlanSaveAndQuit(can("mode.plan.review.saveAndQuit"), planSaveBusyRef.current)) return false;
    planSaveBusyRef.current = true;
    setPlanSaveBusy(true);
    try {
      const path = await sessionWait(() => pickPlanSaveTarget());
      if (path === null) return { ok: false, cancelled: true };
      const handle = await sessionWait(() => client.command("mode.plan.review.saveAndQuit", { path }));
      const result = await sessionWait(() => waitReceipt<StudioPlanSaveAndQuitResult>(client, handle.requestId));
      let selected = false;
      if (result.newSession === "started") {
        if (result.sessionId !== undefined && onBranchedSession !== undefined) {
          try {
            selected = await sessionWait(() => onBranchedSession(result.sessionId!));
          } catch {
            selected = false;
          }
        }
        if (!selected) onHistoryMutation?.();
      }
      setStatusToast(planSaveAndQuitNotice(result, selected, zhRef.current));
      return true;
    } catch (error) {
      return { ok: false, error: hostErrorMessage(error, zhRef.current ? "保存计划并退出失败" : "Failed to save plan and quit") };
    } finally {
      planSaveBusyRef.current = false;
      setPlanSaveBusy(false);
    }
  }, [can, client, onBranchedSession, onHistoryMutation, pickPlanSaveTarget]);
  const commandRows = useMemo(() => Object.values(commands).slice(-20).reverse(), [commands]);
  // The bottom dock's two ledgers read demo fixtures while preview is on, so a
  // reviewer sees the real row types, counts and statuses without a Runtime.
  const ledgerCommands = useMemo<readonly LedgerCommandRow[]>(
    () => preview ? PREVIEW_LEDGER_COMMANDS : commandRows.map(toLedgerCommand),
    [preview, commandRows],
  );
  const ledgerEvents: readonly ShellEventLogEntry[] = preview ? PREVIEW_SHELL_EVENTS : state.events;
  const snapshotReady = snapshot !== undefined;
  // A fresh-draft surface (`selectedSessionId === undefined`) does not own the
  // Runtime snapshot until its own `session.create` lands: until then the
  // snapshot still describes the session the operator just left, so it must not
  // lend that session's streaming state, queue, approval mode, or prompt target
  // to this surface. `composerOwner` is the same truth in session-id form and is
  // the only fallback drafts/queue rows/active-row marks may use.
  // Preview is a display-layer story (its t1 run has no real session.create) and
  // keeps the old verdict; its queue is a local fixture, never a Host write.
  const composerTarget = { selectedSessionId, sessionCreating: sessionCreating || draftPresetEditable, liveSessionId: snapshot?.sessionId };
  const composerOwner = composerOwnerSessionId(composerTarget) as SessionId | undefined;
  const draftBook = sessionComposerDraftBook(executionTarget.id, preview);
  const draftsHydrated = useSyncExternalStore(draftBook.subscribePresence, () => draftBook.hydrated);
  const persistenceOwner = composerDraftOwner ?? (preview ? previewThreadId : composerOwner ?? mdi?.document.id);
  const outboxDraftId = persistenceOwner ?? mdi?.document.id ?? owner;
  const deliveries = allDeliveries.filter(({ entry }) => entry.sessionId && composerOwner
    ? entry.sessionId === composerOwner && (!welcomeWorkspaceId || entry.workspaceId === welcomeWorkspaceId)
    : entry.draftId === outboxDraftId && (!welcomeWorkspaceId || (entry.sourceWorkspaceId ?? entry.workspaceId) === welcomeWorkspaceId));
  const queuedDeliveries = deliveries.filter(item => item.problem !== "missing" || !item.snapshot);
  const turn = useTurnSettings(executionTarget.id, selectedSessionId ?? composerOwner, outboxDraftId, draftPreset, composerOwner === snapshot?.sessionId ? snapshot?.activeMode : undefined);
  const launching = deliveries.find(item => item.entry.launch)?.entry;
  const launchCard = launching?.launch ? worktreeCardProps(launching.launch, action => {
    void outbox.control(launching.id, action).catch(cause =>
      setComposerError(hostErrorMessage(cause, zh ? "工作树操作失败" : "Worktree action failed")));
  }, contextProjectName) : preparationCard;
  const chooseIntent = (mode: TurnPreferences["mode"]) => {
    turn.setIntent(mode);
    setComposerExpanded(true);
    composerInputRef.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    const active = new Set(allDeliveries.filter(row => !["cancelled", "failed"].includes(row.entry.phase)).map(row => row.entry.id));
    const visible = new Set(convo.engine.getSnapshot().state.pendingUsers.map(row => row.requestId));
    const keep = pendingRows.filter(row => active.has(row.requestId) || visible.has(row.requestId));
    if (keep.length !== pendingRows.length) setPendingRows(keep);
  }, [allDeliveries, convo.state.pendingUsers]);
  persistenceOwnerRef.current = persistenceOwner;
  draftHandoff.current = { onComposerDraftChange, owner: persistenceOwner };
  useEffect(() => {
    if (!draftsHydrated || !persistenceOwner) return;
    let cancelled = false;
    const record = draftBook.getRecord(persistenceOwner);
    if (!record) return;
    if (!draftEdited.current && restoredDraftOwner.current !== persistenceOwner) {
      restoredDraftOwner.current = persistenceOwner;
      replaceDraft(localizeDraftSnapshot(record.snapshot, zhRef.current), { persist: false });
      onComposerDraftRestored?.(record);
    }
    if (!record.pendingBlobIds?.length || !workbenchVisible) return;
    const loading = draftBook.ensureBlobsLoaded(persistenceOwner, zhRef.current).then(loaded => {
      if (cancelled || !loaded) return loaded;
      if (!draftEdited.current) replaceDraft(localizeDraftSnapshot(loaded, zhRef.current), { persist: false });
      else {
        const live = composerRef.current?.getSnapshot() ?? draftLive.current;
        const images = new Map(loaded.doc.nodes.flatMap(node => node.type === "chip" && node.chip.image ? [[node.chip.id, node.chip.image] as const] : []));
        let changed = false;
        const nodes = live.doc.nodes.flatMap((node): typeof live.doc.nodes[number][] => {
          if (node.type !== "chip" || node.chip.image?.data !== "") return [node];
          const image = images.get(node.chip.id);
          changed = true;
          if (!image && !node.chip.path) return [];
          const { image: _image, ...chip } = node.chip;
          return [{ type: "chip", chip: { ...chip, ...(image ? { image } : {}) } }];
        });
        if (changed) replaceDraft(localizeDraftSnapshot(snapshotFromDoc({ nodes }), zhRef.current), { persist: false });
      }
      return loaded;
    }).catch(error => {
      if (!cancelled) setComposerError(hostErrorMessage(error, zhRef.current ? "读取草稿图片失败" : "Could not load draft images"));
      return undefined;
    });
    draftBlobLoad.current = loading;
    return () => { cancelled = true; if (draftBlobLoad.current === loading) draftBlobLoad.current = undefined; };
  }, [scope, draftBook, draftsHydrated, persistenceOwner, workbenchVisible, replaceDraft, onComposerDraftRestored]);
  useEffect(() => {
    if (!workbenchVisible || !composerInsertion || composerInsertion.owner !== composerOwner || !composerInputRef.current) return;
    const current = composerInputRef.current.getSnapshot();
    const addition = (current.doc.nodes.length ? "\n\n" : "") + composerInsertion.text;
    replaceDraft(snapshotFromDoc({ nodes: [...current.doc.nodes, { type: "text", value: addition }] }));
    composerInputRef.current.focus();
    onComposerInsertionApplied?.();
  }, [composerInsertion, composerOwner, onComposerInsertionApplied, workbenchVisible]);
  const snapshotIsViewedSession = preview || composerOwnsLiveSnapshot(composerTarget);
  const executionMatches = snapshotIsViewedSession;
  const voiceStatus = snapshot?.live?.status;
  const voiceWasActive = useOwnerRef(scope, false);
  useEffect(() => {
    if (preview || !executionMatches || !voiceStatus) return;
    if (voiceStatus === "active" || voiceStatus === "stopping") voiceWasActive.current = true;
    if (voiceWasActive.current && (voiceStatus === "off" || voiceStatus === "failed") && !snapshot?.isStreaming) {
      voiceWasActive.current = false;
      void sessionAction(() => reloadConversation.current());
    }
  }, [scope, preview, executionMatches, voiceStatus, snapshot?.isStreaming]);
  const [worktreePending, setWorktreeGated] = useOwnerState(scope, false);
  const worktreeGated = !pureChat && (worktreePending || !!preparationCard && preparationCard.state.phase !== "ready");
  const worktreeWait = useOwnerRef<{ promise: Promise<void>; resolve(): void } | undefined>(scope, undefined);
  useLayoutEffect(() => () => { worktreeWait.current?.resolve(); worktreeWait.current = undefined; }, [scope]);
  const changeWorktreeGate = useCallback((blocked: boolean) => {
    setWorktreeGated(blocked);
    if (blocked && !worktreeWait.current) {
      let resolve!: () => void;
      const promise = new Promise<void>(done => { resolve = done; });
      worktreeWait.current = { promise, resolve };
    } else if (!blocked) {
      worktreeWait.current?.resolve(); worktreeWait.current = undefined;
    }
  }, [scope]);

  const gated = !hostWritable || worktreeGated || busy || Boolean(connection?.resyncRequired) || !runtimeConnected || !snapshotReady || !executionMatches;
  // Composer `gated` / can() flicker while snapshot, capabilities, or the
  // selected session catch up. The ask is already on screen — lock only when
  // the Host cannot take interaction.respond. That is why the card went dead
  // and then unlocked with no click.
  const interactionDisabled = interactionDeckDisabled({
    resyncRequired: Boolean(connection?.resyncRequired),
    runtimeConnected,
  });
  const currentPlan = !pureChat && !preview && executionMatches ? snapshot?.plan : undefined;
  const planReview = currentPlan?.status === "review" ? currentPlan : undefined;
  const planReviewDisabled = planReviewDeckDisabled({
    resyncRequired: Boolean(connection?.resyncRequired),
    runtimeConnected,
    canRespond: can("mode.plan.review.respond"),
  });
  const liveReviewVisible = !pendingInteraction && planReview !== undefined;
  const previewPlanThread = preview === true && previewThreadId === "t3";
  const previewDeckActive = previewPlanThread && previewDeckKind !== null;
  const previewPlanActive = previewDeckActive && previewDeckKind === "plan";
  // Rely on the public fields, not the transient operator snapshot object.
  const reviewTitle = planReview?.title, reviewBody = planReview?.body;
  useEffect(() => {
    if (reviewTitle !== undefined || reviewBody !== undefined) {
      setRememberedPlan({ title: reviewTitle ?? "Plan", body: reviewBody ?? "" });
    }
  }, [scope, reviewTitle, reviewBody]);
  const previewPlanFixture = useMemo(() => {
    const item = getPreviewDeckItems(zh).find((entry) => entry.kind === "plan");
    return item?.kind === "plan" ? { title: item.title, body: item.body } : undefined;
  }, [zh]);
  const planStructure = timelineStructureToken(convo.rows);
  const transcriptPlan = useMemo(() => collectLatestPlanDocument(convo.rows), [planStructure]);
  const planView = preview
    ? (previewPlanThread ? previewPlanFixture : transcriptPlan)
    : planReview === undefined
      ? (rememberedPlan ?? transcriptPlan)
      : { title: planReview.title ?? "Plan", body: planReview.body ?? "" };
  const textReady = !snapshotIsEmpty(draft);
  const conversationLive = executionMatches && (
    hasLiveActivityProgress(convo.state) ||
    Object.keys(convo.state.liveMessages).length > 0 ||
    Object.keys(convo.state.liveTools).length > 0 ||
    Object.keys(convo.state.openTurnItems).length > 0
  );
  // Live conversation state leads the snapshot at the start of a run, but it is
  // NOT allowed to outlive the Runtime's own idle verdict: a turn whose close
  // event never arrives would otherwise pin `working` forever. See
  // `reduceRunStreaming`. Queued messages count as Runtime work in flight — a
  // follow-up drain briefly reports `isStreaming: false` between the two turns,
  // and every other surface here already reads a non-empty queue as "not idle".
  const runStreaming = useRunStreaming({
    identityKey: convo.identityKey,
    runtimeStreaming: executionMatches && (Boolean(snapshot?.isStreaming) || (snapshot?.pendingMessages ?? 0) > 0),
    conversationLive,
  });
  const sessionStreaming = runStreaming.streaming;
  const pendingPrompt = convo.state.pendingUsers.some((entry) => entry.status === "pending");
  const promptFailed = convo.state.pendingUsers.some((entry) => entry.status === "failed") && !pendingPrompt;
  // Bumped on an accepted `core.abort`. Both run latches need it: neither can
  // rely on a streaming falling edge that a Runtime already idle will never emit.
  const [abortGeneration, setAbortGeneration] = useOwnerState(scope, 0);
  useEffect(() => {
    setAbortGeneration(0);
  }, [scope, convo.identityKey]);
  const activityRetry = useActivityRetry({
    notices: convo.state.notices,
    ...(!preview && executionMatches && snapshot?.retry !== undefined ? { runtimeRetry: snapshot.retry } : {}),
    streaming: sessionStreaming,
    failed: promptFailed,
    identityKey: convo.identityKey,
    cancelGeneration: abortGeneration,
  });
  // Reconcile a turn the client still holds open once the Runtime reports idle —
  // either because it just settled this run, or because the operator pressed stop
  // (which on an already-idle Runtime is a no-op that emits nothing). The
  // `turn.completed` / `turn.aborted` that would have closed it is never coming.
  // Only inert residue is settled: a still-running tool or an open live block
  // means events are in flight, and a mid-run idle snapshot must not abort them.
  // Idempotent: a no-op as soon as the store has nothing open.
  useEffect(() => {
    if (!executionMatches || snapshot?.isStreaming !== false) return;
    if (snapshot.isCompacting) return;
    // OMP 18.12: the run ended only to wait for background jobs; their result resumes it.
    if (snapshot?.awaitingAsyncWork === true) return;
    if (!runStreaming.settled && abortGeneration === 0) return;
    if (hasLiveActivityProgress(convoRef.current.state)) return;
    convoRef.current.settleOpenTurns();
  }, [scope, abortGeneration, executionMatches, runStreaming.settled, snapshot?.isStreaming, snapshot?.isCompacting, snapshot?.awaitingAsyncWork]);
  // Composer / abort / queue flush are write surfaces: follow the live Runtime,
  // including the send → isStreaming snapshot gap. Preview must not replace this
  // with the t1 demo story or the stop button appears while core.abort stays gated.
  const retrying = executionMatches && activityRetry !== undefined;
  const running = sessionStreaming || retrying;
  // Enter / the send button only queue locally while the conversation on screen
  // is the one streaming. On a fresh-draft surface whose `session.create` is
  // still in flight this is false even though the live session streams, so the
  // draft goes through dispatchPrompt and waits for its own session instead of
  // being filed against the session the operator just left. Preview keeps its
  // fixture story (the local demo queue is not a Host target).
  const composerRunning = preview ? running : composerRunningForTarget({ ...composerTarget, running });
  const composerLightState = pendingInteraction !== null || planReview !== undefined || previewDeckActive
    ? "waiting"
    : composerRunning ? "running" : "idle";
  useEffect(() => {
    if (preview || !snapshot || !composerOwner || executionTarget.id) return;
    conversationViewLeases.setOwnerKnown();
    const blocked = !snapshotIsEmpty(draft) || sending || pendingPrompt || deliveries.length > 0 || pendingInteraction !== null || worktreeGated;
    return blocked ? conversationViewLeases.block(Number(snapshot.runtimeEpoch), composerOwner) : undefined;
  }, [preview, snapshot?.runtimeEpoch, composerOwner, draft, sending, pendingPrompt, deliveries.length, pendingInteraction, worktreeGated, executionTarget.id]);
  const abortEligible = isAbortEligible({
    executionMatches,
    streaming: sessionStreaming,
    pendingMessages: snapshot?.pendingMessages ?? 0,
    awaiting: false,
    retrying,
  });
  const abortAllowed = !gated && abortEligible && can("core.abort");
  const activityStatus = useMemo(
    () => (preview
      ? (previewThreadId === "t1" ? getPreviewRunActivity(zh).status : null)
      : snapshot?.pause?.paused
        ? { phase: "waiting" as const, glyph: "working" as const, label: snapshot.pause.unsettledTurns || snapshot.pause.unfinishedJobs ? (zh ? `暂停收尾 / Draining · ${snapshot.pause.unsettledTurns ?? 0} turns · ${snapshot.pause.unfinishedJobs ?? 0} jobs` : `Draining · ${snapshot.pause.unsettledTurns ?? 0} turns · ${snapshot.pause.unfinishedJobs ?? 0} jobs`) : (zh ? "已停稳 / Safely paused" : "Safely paused") }
      : executionMatches && snapshot?.awaitingAsyncWork === true && !sessionStreaming
          ? { phase: "waiting" as const, glyph: "working" as const, label: zh ? "等待后台任务 / Waiting for background jobs" : "Waiting for background jobs" }
          : deriveActivityStatus({
          state: convo.state,
          streaming: sessionStreaming,
          pendingMessages: snapshot?.pendingMessages ?? 0,
          awaiting: false,
          zh,
          ...(activityRetry === undefined ? {} : { retry: activityRetry }),
        })),
    [activityRetry, convo.state, executionMatches, preview, previewThreadId, sessionStreaming, snapshot?.pendingMessages, snapshot?.awaitingAsyncWork, snapshot?.pause, zh],
  );
  const runWindowKey = preview ? `preview:${previewThreadId ?? ""}` : convo.identityKey;
  const resourceSessionId = preview ? previewThreadId : composerOwner;
  const resourceScope = JSON.stringify([executionTarget.id, preview, preview ? previewProjectId : workspaceId, resourceSessionId]);
  const resourceAvailable = preview || (runtimeConnected && executionMatches && !connection?.resyncRequired);
  const localTarget = localRequest?.scope === resourceScope ? localRequest : undefined;
  const spillTarget = spill?.scope === resourceScope ? spill : undefined;
  const openSpill = useCallback((uri: string) => {
    setSpill(previous => ({ uri, scope: resourceScope, serial: (previous?.serial ?? 0) + 1 }));
    dock.store.dispatch({ type: "open", panel: "spill-output" });
  }, [scope, dock.store, resourceScope]);
  const openLocalFiles = useCallback((name = "", onUnavailable?: () => void) => {
    const onOpenResult = (opened: boolean) => {
      const fallback = onUnavailable;
      onUnavailable = undefined;
      if (opened || !fallback) return;
      if (!localFilesOpened) dock.store.dispatch({ type: "hide", panels: ["local-files"] });
      fallback();
    };
    setLocalRequest(previous => ({ name, scope: resourceScope, serial: (previous?.serial ?? 0) + 1,
      ...(onUnavailable && { onOpenResult }) }));
    dock.store.dispatch({ type: "open", panel: "local-files" });
  }, [scope, dock.store, resourceScope, localFilesOpened]);
  const runWindow = useRunWindow(activityStatus !== null, runWindowKey);
  const activity = activityStatus === null
    ? undefined
    : {
        status: activityStatus,
        ...(runWindow.startedAt === null ? {} : { startedAt: runWindow.startedAt }),
        ...(preview ? { demo: true } : {}),
      };
  const hasStatusCapsules =
    (!pureChat && (modeCapsulesPresent || Boolean(magicKeyword))) ||
    Boolean(snapshot?.activeMode) ||
    Boolean(snapshot?.loop) ||
    Boolean(snapshot?.fast?.enabled) ||
    Boolean(snapshot?.prewalk && snapshot.prewalk.status !== "off") ||
    draft.doc.nodes.some((node) => node.type === "chip") ||
    draft.images.length > 0 ||
    queueEdit !== undefined;
  const hasDraftContent = draft.text.trim().length > 0 || !snapshotIsEmpty(draft) || hasStatusCapsules;
  useEffect(() => {
    if (composerRunning) {
      if (hasStatusCapsules || hasDraftContent) {
        setComposerExpanded(true);
      } else {
        setComposerExpanded(false);
      }
    }
  }, [scope, composerRunning]);
  useEffect(() => {
    if (hasStatusCapsules) {
      setComposerExpanded(true);
    }
  }, [scope, hasStatusCapsules]);
  useLayoutEffect(() => {
    if (composerRunning && !composerExpanded) {
      document.getElementById("composerInput")?.scrollTo({ top: 0 });
    }
  }, [composerExpanded, composerRunning]);
  const branchScope = useMemo(() => ({}), [scope, gitScope, previewCreatedProject?.id, previewThreadId, pureChat]);
  const [previewWorktreeIntent, setPreviewWorktreeIntent] = useOwnerState<DraftSessionPreset["worktree"]>(branchScope, undefined);
  const workbenchBranches = useWorkbenchBranches({ client, gitWorkspaceId, realGit, preview, running, interactionPending: pendingInteraction !== null,
    sessionId: snapshot?.sessionId, scope: branchScope, visible: showContextStrip && workbenchVisible && (mdi?.active ?? true) });
  const { contextBranchMenuOpen, setContextBranchMenuOpen, branchNotice, switchBlock, switchCommitMessage, setSwitchCommitMessage,
    switchCommitBusy, switchCommitError, cancelSwitchBlock, submitSwitchCommit } = workbenchBranches;
  // Approval mode pill (plan §5.5): preview is local chrome (same as the
  // mode picker). Live matching session is a read-only view of the Runtime
  // snapshot — never optimistic. History threads that are not the live
  // Runtime yet stay clickable: selecting a mode resumes then sets.
  // A live turn stays clickable; Runtime applies the write on the next prompt.
  const approvalMode: ApprovalMode = preview
    ? previewApprovalMode
    : (draftPresetEditable ? draftPreset?.approvalMode : undefined)
      ?? (executionMatches ? snapshot?.approvalMode : undefined)
      ?? "yolo";
  const approvalIndeterminate = !preview && (!executionMatches || snapshot === undefined)
    && (!draftPresetEditable || draftPreset?.approvalMode === undefined);
  const approvalNextTurnOnly =
    !preview &&
    executionMatches &&
    (snapshot?.isStreaming === true || snapshot?.isCompacting === true || pendingInteraction !== null);
  const approvalDisabled = approvalPickerDisabled({
    preview,
    executionMatches,
    runtimeConnected,
    snapshotReady,
    canSet: can("permissions.mode.set"),
    resyncRequired: Boolean(connection?.resyncRequired),
    ...(selectedSessionId === undefined ? {} : { selectedSessionId }),
    ...(selectedThreadId === undefined ? {} : { selectedThreadId }),
  });
  const boundSessionId = connectedSessionId(runtime, snapshot);
  const knownRuntimeLoss = runtime?.status === "disconnected"
    || (runtime?.status === "unavailable" && (runtime.unavailableCode !== undefined || runtime.unavailableReason !== undefined));
  const promptTargetReady = !knownRuntimeLoss && ((executionMatches && boundSessionId !== undefined)
    || (!preview && selectedSessionId !== undefined && selectedThreadId !== undefined));
  // prompt 通道可用性（与会话目标、连接、能力相关，与是否流式无关）：
  // 直接发送与流式期间的本地排队共用同一组闸门。
  const executionStatus = executionTarget.inventory.statuses.find(value => value.id === executionTarget.id);
  const targetOffline = !preview && (Boolean(connection?.resyncRequired) ||
    (executionTarget.id !== null && (executionStatus?.state !== "connected" || Boolean(executionStatus.operation))));
  const canPrepareSession = !preview && !targetOffline && !worktreeGated && !connection?.resyncRequired
    && runtime?.classification !== "limited-system" && (!runtimeConnected || !executionMatches);
  const canPrepareModel = canPrepareSession && workspaceId !== undefined;
  const unboundDraft = !preview && selectedSessionId === undefined && Boolean(draftPresetEditable || sessionCreating);
  const draftCanStart = unboundDraft ? !pureChat : undefined;
  const slashCatalog = useMemo(() => {
    const catalog = composerSlashCatalog(preview ? undefined : commandManifest, resolvedLanguage === "zh", draftCanStart, runtime195.runtime195);
    return catalog.filter(command => {
      if (pureChat && !isChatSlashCommand(command)) return false;
      if (command.ui === "session-move") return runtime195.has("session.move");
      if (command.ui === "perf-diagnostics") return runtime195.has("diagnostics.perf.read");
      if (command.ui === "request-debug") return runtime195.has("diagnostics.request.read");
      if (command.typed?.name === "secrets.session.remove") return runtime195.has("secrets.session.remove");
      return true;
    });
  }, [commandManifest, preview, resolvedLanguage, draftCanStart, pureChat, runtime195]);
  const promptChannelReady = hostWritable && !targetOffline && !worktreeGated && !needsAgentWorkspace && !busy;
  const promptEnabled = textReady && (!pendingInteraction || composerRunning);
  const slashExecuteReady = composerSlashExecute(draft, slashCatalog, zh, draftCanStart) !== undefined;
  const rejected = rejectedSlash && planComposerSend(rejectedSlash, slashCatalog, zh, draftCanStart);
  const slashIssue = rejected?.kind === "blocked" ? rejected.reason : undefined;
  const testRerunDisabled = !promptChannelReady || running || pendingInteraction !== null;
  const testRerunTitle = running
    ? (zh ? "进行中" : "In progress")
    : pendingInteraction !== null
      ? (zh ? "先处理询问" : "Resolve prompt first")
      : promptChannelReady
        ? (zh ? "重跑" : "Rerun")
        : (zh ? "未就绪" : "Not ready");
  // Ordinary Enter can reach the Host while a turn is running. Explicit follow-ups use the live session.
  const followUpChannelReady =
    !targetOffline &&
    !busy &&
    !worktreeGated &&
    !connection?.resyncRequired &&
    !sending &&
    sessionCreating !== true &&
    promptTargetReady &&
    can("core.followUp");
  const followUpEnabled = composerFollowUpEnabled({
    textReady,
    running: composerRunning,
    pendingInteraction: pendingInteraction !== null,
    followUpChannelReady,
  });
  const steerNowEnabled =
    !targetOffline && !sending && !worktreeGated && sessionCreating !== true && promptTargetReady && !connection?.resyncRequired && can("core.steer");
  const restorePending = (requestId: string) => {
    const pending = convo.state.pendingUsers.find((entry) => entry.requestId === requestId);
    if (!pending) return;
    const restored = pending.doc !== undefined ? snapshotFromDoc(pending.doc) : snapshotFromText(pending.draft);
    replaceDraft(restored);
    setComposerError(undefined);
    convo.dropPending(requestId);
  };
  const applyComposerFill = (fill: UserMessageEditorFill) => {
    const restored = snapshotFromEditorFill(fill, preview ? previewThreadId : composerOwner, zhRef.current);
    replaceDraft(restored);
    setComposerError(undefined);
    queueMicrotask(() => { if (sessionCurrent()) composerInputRef.current?.focus(); });
  };
  const clearTreeQueued = () => {
    if (!sessionCurrent()) return;
    setQueueEdit(undefined);
    if (preview) {
      setPreviewQueue([]);
      return;
    }
    for (const { entry, transfer } of deliveries) {
      if (transfer === "flight" || (entry.phase !== "queued" && entry.phase !== "paused")) continue;
      void outbox.control(entry.id, "remove").catch(error => setComposerError(hostErrorMessage(error, t("conversationTree.working"))));
    }
  };
  const prepareTreeSession = async (): Promise<void> => {
    if (busy) throw new Error(t("conversationTree.working"));
    const targetSessionId = selectedSessionId as SessionId | undefined;
    const targetThreadId = selectedThreadId;
    const viewingHistory = viewIdentity?.startsWith("history:") === true;
    if (viewingHistory && targetSessionId === undefined) {
      throw new Error(zhRef.current ? "当前历史会话缺少 sessionId，无法安全执行会话树操作。" : "The current historical session is missing sessionId, so session tree operations cannot safely proceed.");
    }
    const needsResume =
      viewingHistory
      && targetSessionId !== undefined
      && snapshot?.sessionId !== targetSessionId;
    setBusy(true);
    try {
      await sessionWait(() => ensureSelectedSessionActive(client, {
        ...(targetSessionId === undefined ? {} : { selectedSessionId: targetSessionId }),
        ...(targetThreadId === undefined ? {} : { selectedThreadId: targetThreadId }),
      }));
      const currentTarget = selectedTargetRef.current;
      if (
        currentTarget.selectedSessionId !== targetSessionId
        || currentTarget.selectedThreadId !== targetThreadId
      ) {
        throw { code: "STATE_VERSION_CONFLICT", message: zhRef.current ? "操作期间已切换会话，本次操作已取消。" : "Session switched during the operation; operation cancelled." };
      }
      if (needsResume) {
        await sessionWait(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
      }
      setComposerError(undefined);
    } finally {
      setBusy(false);
    }
  };
  const viewingHistory = viewIdentity?.startsWith("history:") === true;
  const treeTargetMatches =
    !viewingHistory
    || (selectedSessionId !== undefined && snapshot?.sessionId === selectedSessionId);
  const canResumeViewedHistory =
    !preview
    && viewingHistory
    && !treeTargetMatches
    && selectedSessionId !== undefined
    && selectedThreadId !== undefined
    && runtime?.classification !== "limited-system";
  const treeActionGated =
    busy
    || (!treeTargetMatches && !canResumeViewedHistory)
    || (treeTargetMatches && (!runtimeConnected || !snapshotReady));
  // The preview's simulated streaming job does not own a live conversation.
  const userRestoreDisabledReason = preview ? undefined : running ? t("conversationTree.busy") : userMessageRestoreDisabledReason({
    preview,
    running,
    compacting: treeTargetMatches && snapshot?.isCompacting === true,
    resyncRequired: Boolean(connection?.resyncRequired) || convo.state.resyncRequired,
    sessionCreating: sessionCreating === true,
    gated: !preview && treeActionGated,
    canNavigateTree: can("session.rewind") || can("session.tree.navigate") || can("session.tree") || canResumeViewedHistory,
  }, zh);
  const forkSessionId = selectedSessionId ?? snapshot?.sessionId;
  // A branch-map link points to an existing session. The source Worker has
  // not changed identity, so use the same navigation as a history row.
  const openBranchOwner = useCallback(async (id: string) => {
    try {
      const entry = await sessionWait(() => locateHistoryEntry(client, id, workspaceId as WorkspaceId | undefined));
      if (!sessionCurrent()) return;
      if (!entry || entry.status === "archived") {
        setStatusToast(entry ? t("history.unarchiveFirst") : t("conversationTree.failed"));
        return;
      }
      onSelectThread?.(entry);
    } catch (error) {
      if (sessionCurrent()) setStatusToast(hostErrorMessage(error, t("conversationTree.failed")));
    }
  }, [sessionWait, client, workspaceId, onSelectThread, sessionCurrent, setStatusToast, t]);
  const canReadResources = preview || (resourceAvailable && !!resourceSessionId && can("resource.read"));
  const canOpenLocal = preview || (resourceAvailable && !!resourceSessionId && can("resource.local.open") && can("resource.local.list"));
  const navigation = usePlanNavigation(scope, resourceScope, convo.state.generation, {
    plan: currentPlan,
    previewReview: previewPlanActive,
    reopen: !preview && resourceAvailable && can("mode.plan.review.open") ? () => run("mode.plan.review.open", {}) : undefined,
    openFile(path, onUnavailable) {
      if (preview || fileKind(path) !== "markdown") return false;
      if (path.startsWith("local://")) {
        if (!canOpenLocal) return false;
        openLocalFiles(path, onUnavailable);
        return true;
      }
      const file = parseFileReference(path);
      if (!workspaceId || pureChat || !file) return false;
      return openFileInViewer({ ...file, workspaceId, targetId: executionTarget.id, onUnavailable });
    },
  });
  const { expanded: planDialogOpen, setExpanded: setPlanDialogOpen, originRef: planDialogOriginRef } = navigation;
  useEffect(() => {
    if (!liveReviewVisible && !previewPlanActive) setPlanDialogOpen(false);
  }, [liveReviewVisible, previewPlanActive, setPlanDialogOpen]);
  const recoverable = currentPlan?.reviewHidden ? currentPlan : planReview;
  const hasPlanReview = recoverable !== undefined;
  const activePlanReviewTitle = recoverable?.title;
  const planLink = useMemo(() => ({
    onOpen: navigation.openHistory, onSelect: navigation.select,
    liveBody: planReview?.bodyRef, planFilePath: recoverable?.planReference,
    ...(activePlanReviewTitle ? { title: activePlanReviewTitle } : previewPlanThread ? previewPlanFixture : {}),
    ...(previewPlanThread ? { demo: true as const } : {}),
    ...((hasPlanReview || previewPlanThread) ? { attachEvenWithoutPropose: true as const } : {}),
  }), [activePlanReviewTitle, hasPlanReview, navigation.openHistory, navigation.select, planReview?.bodyRef?.ref,
    recoverable?.planReference, previewPlanFixture, previewPlanThread]);
  const resources = useMemo<ResourceRoutes>(() => ({
    preview,
    read: canReadResources ? openSpill : undefined,
    local: canOpenLocal ? openLocalFiles : undefined,
    file: !preview && workspaceId && !pureChat ? path => openFileInViewer({ path, workspaceId, targetId: executionTarget.id }) : undefined,
    session: !preview && onSelectThread ? openBranchOwner : undefined,
    agent: pureChat ? undefined : openAgentFromCatalog,
    hasAgent: id => dockAgents.some(agent => agent.agentId === id),
    skill: !pureChat ? onInspectSkill : undefined,
    forge: gitWorkspaceId ? async ref => {
      try {
        const { repositories } = await sessionWait(() => client.query("github.repositories.list", { workspaceId: gitWorkspaceId }));
        const repository = repositories.find(entry => entry.remote === "origin") ?? repositories[0];
        const url = forgeUrl(ref, repository);
        if (!sessionCurrent()) return;
        if (url) openBrowserLink(url);
        else setStatusToast(zh ? "找不到当前项目的 GitHub 远端" : "No GitHub remote for this project");
      } catch (error) {
        if (sessionCurrent()) setStatusToast(hostErrorMessage(error, zh ? "无法打开仓库引用" : "Could not open the repository reference"));
      }
    } : undefined,
  }), [preview, canReadResources, openSpill, canOpenLocal, openLocalFiles, workspaceId, pureChat, openFileInViewer, executionTarget.id,
    onSelectThread, openBranchOwner, openAgentFromCatalog, dockAgents, onInspectSkill, gitWorkspaceId, sessionWait, client, sessionCurrent, setStatusToast, zh]);
  const bootstrapSnapshot = state.bootstrap?.snapshot;
  // The shell model can still describe a previous Runtime. Only skip the probe
  // when the bootstrap manifest describes this target and Runtime generation.
  const forkManifest = snapshot && bootstrapSnapshot && snapshot.sessionId === forkSessionId
    && bootstrapSnapshot.sessionId === forkSessionId && bootstrapSnapshot.runtimeId === snapshot.runtimeId
    && bootstrapSnapshot.runtimeEpoch === snapshot.runtimeEpoch
    ? state.bootstrap?.capabilityManifest : undefined;
  const forkSupport = forkSupportFromManifest(forkManifest);
  const userBranchDisabledReason = preview ? undefined : userMessageRestoreDisabledReason({
    preview,
    running: retrying,
    compacting: treeTargetMatches && snapshot?.isCompacting === true,
    resyncRequired: Boolean(connection?.resyncRequired) || convo.state.resyncRequired,
    sessionCreating: sessionCreating === true,
    gated: !preview && treeActionGated,
    canNavigateTree: runtime?.classification !== "limited-system"
      && (canResumeViewedHistory || forkSupport !== undefined || !forkManifest?.capabilities.length),
  }, zh);
  const treeActions = useConversationTreeActions({ client, sessionId: forkSessionId, preview, marks, previewThreadId,
    conversationOnly: pureChat, engine: convo.engine, mdi: mdi?.store.isWindowed() === true, streaming: running,
    rewindSupported: can("session.rewind"), forkSupport,
    onOpenMap: branchMapSupported ? targetId => { setBranchTarget(targetId); setBranchMapOpen(true); } : undefined,
    rewindDisabledReason: userRestoreDisabledReason, forkDisabledReason: userBranchDisabledReason,
    prepare: prepareTreeSession, onTreeChanged, fillComposer: applyComposerFill, clearQueued: clearTreeQueued,
    onForked: async (destination, mode) => { if (!onForkedSession) throw new Error(t("conversationTree.failed")); await onForkedSession(destination, mode); },
  });
  // The destination document owns the operation, including cold history views.
  // Consume once, only after that view has adopted the requested session.
  const handledPath = useRef<typeof pathRequest>(undefined);
  useEffect(() => {
    if (!pathRequest || handledPath.current === pathRequest || state.loading || !workbenchVisible) return;
    const session = preview ? previewThreadId : forkSessionId;
    if (!session || session !== pathRequest.sessionId) return;
    handledPath.current = pathRequest;
    onPathConsumed?.();
    const { action, leafId, prompt } = pathRequest;
    if (action === "switch") {
      if (userRestoreDisabledReason) setComposerError(userRestoreDisabledReason);
      else treeActions.navigate(leafId);
    } else if (action === "fork") {
      if (userBranchDisabledReason) setComposerError(userBranchDisabledReason);
      else treeActions.forkPath(leafId, prompt);
    } else {
      const open = () => { setBranchTarget(leafId); setBranchMode(action); setBranchMapOpen(true); };
      if (preview) open();
      else void prepareTreeSession().then(open, error => setComposerError(hostErrorMessage(error, t("conversationTree.failed"))));
    }
  }, [pathRequest, state.loading, workbenchVisible, preview, previewThreadId, forkSessionId]);
  const previousForkNonce = useOwnerRef(scope, forkNonce);
  useEffect(() => { if (forkNonce !== previousForkNonce.current) { previousForkNonce.current = forkNonce; treeActions.forkHead(); } }, [forkNonce, treeActions.forkHead, previousForkNonce]);
  const restoreUserMessage = treeActions.rewind;
  const branchUserMessage = treeActions.forkUser;
  // 「重试上一轮」：与 restore/branch 同一套门控习惯；busy 置位让按钮在回执
  // 落地前立即禁用（Runtime 的 retry() 是排程即返回，isStreaming 翻转有间隙）。
  const retryTurnDisabledReason = (() => {
    if (sessionCreating === true) return zh ? "创建中" : "Creating";
    if (Boolean(connection?.resyncRequired) || convo.state.resyncRequired) return zh ? "同步中" : "Syncing";
    if (busy) return zh ? "进行中" : "In progress";
    if (running) return zh ? "进行中" : "In progress";
    if (snapshot?.isCompacting === true) return zh ? "压缩中" : "Compacting";
    if (!preview && (!runtimeConnected || !snapshotReady)) return zh ? "未连接" : "Disconnected";
    if (!executionMatches) return zh ? "无法操作" : "Unavailable";
    if (!preview && !can("turn.retry")) return zh ? "当前 Runtime 不支持重试" : "Current Runtime does not support retry";
    return undefined;
  })();
  const hasActiveDelivery = deliveries.some((row) => !["cancelled", "failed"].includes(row.entry.phase));
  const reconnectSessionDisabledReason = preview
    ? undefined
    : !hostWritable
      ? t("conversationReplay.reconnectBlockedReadOnly")
      : running || compactingNow || snapshot?.awaitingAsyncWork === true || pendingInteraction !== null || sending || busy || sessionCreating === true || hasActiveDelivery
        ? t("conversationReplay.reconnectBlockedBusy")
        : !(runtimeCanRestart(runtime) || runtimeCanReconnect(runtime)) || (!executionMatches && selectedSessionId !== undefined && snapshot?.sessionId !== selectedSessionId)
          ? t("common.unavailable")
          : undefined;
  const reconnectCurrentSession = useCallback(async () => {
    if (preview) {
      await convo.reload();
      setStatusToast(marks ? t("conversationReplay.demoReconnected") : t("conversationReplay.reconnected"));
      return;
    }
    if (reconnectingSession || reconnectSessionDisabledReason !== undefined) return;
    setReconnectingSession(true);
    try {
      const result = await sessionWait(() => ensureRuntimeConnection(client, { force: true }));
      if (!sessionCurrent()) return;
      if (result.ok) {
        await sessionWait(() => convo.reload());
        if (sessionCurrent()) setStatusToast(t("conversationReplay.reconnected"));
      } else {
        setStatusToast(t("conversationReplay.reconnectFailed", { message: result.message }));
      }
    } catch (error) {
      if (sessionCurrent()) {
        setStatusToast(t("conversationReplay.reconnectFailed", { message: hostErrorMessage(error, t("common.unavailable")) }));
      }
    } finally {
      if (sessionCurrent()) setReconnectingSession(false);
    }
  }, [preview, convo, marks, t, setStatusToast, reconnectingSession, reconnectSessionDisabledReason, setReconnectingSession, sessionWait, client, sessionCurrent]);
  const retryLastTurn = () => {
    if (!sessionCurrent()) return;
    if (preview || retryTurnDisabledReason !== undefined) return;
    setBusy(true);
    client
      .command("turn.retry", {})
      .then((handle) =>
        waitReceipt<{ readonly retried: boolean; readonly reason?: "nothing_to_retry" }>(client, handle.requestId),
      )
      .then((result) => {
        if (result.retried === true) {
          setComposerError(undefined);
          return;
        }
        setStatusToast(result.reason === "nothing_to_retry" ? (zhRef.current ? "没有可重试的上一轮" : "No previous turn to retry") : (zhRef.current ? "未重试" : "Not retried"));
      })
      .catch((error: unknown) => {
        setComposerError(hostErrorMessage(error, zhRef.current ? "重试上一轮失败" : "Failed to retry last turn"));
      })
      .finally(() => setBusy(false));
  };
  // 「继续」：会话停在「没有最终汇报」的尾巴上、输入框又为空时，发送位换成播放键。
  // 判定分两层：可见性看尾行/快照，可用性直接复用 retryTurnDisabledReason（九项门禁），
  // 预览下按 fixture 的暂停线程走演示分支。`core.continue` 只在能持续时出现，
  // 旧 Runtime 上没有该能力就退回 turn.retry 的重跑语义。
  const continueInterrupted = preview
    ? previewTailInterrupted(previewThreadId)
    : snapshot?.lastTurnOutcome === "interrupted"
      || convo.state.lastTurnInterrupted
      || tailInterrupted(convo.rows);
  const continueSlot =
    continueInterrupted
    && !textReady
    && !composerRunning
    && queueEdit === undefined
    && pendingInteraction === null;
  const continueEnabled = preview ? true : !worktreeGated && retryTurnDisabledReason === undefined;
  const continueTurn = () => {
    if (!sessionCurrent()) return;
    if (!continueEnabled) return;
    if (preview) {
      if (marks) setStatusToast(zhRef.current ? "预览模式：继续仅演示，不会调用 Runtime" : "Preview mode: Continue is demo-only and does not invoke Runtime");
      return;
    }
    if (!can("core.continue")) {
      retryLastTurn();
      return;
    }
    setBusy(true);
    client
      .command("core.continue", {})
      .then((handle) => waitReceipt<ContinueTurnOutcome>(client, handle.requestId))
      .then((result) => {
        if (result.started === true) {
          setComposerError(undefined);
          return;
        }
        setStatusToast(result.mode === "none" ? (zhRef.current ? "没有可继续的上一轮" : "No previous turn to continue") : (zhRef.current ? "未继续" : "Not continued"));
      })
      .catch((error: unknown) => {
        setComposerError(hostErrorMessage(error, t("composer.continueUnavailable")));
      })
      .finally(() => setBusy(false));
  };
  const promptInputOf = (payload: ComposerSnapshot): PromptTextInput => promptInputFromSnapshot(payload, pureChat ? null : magicKeyword);
  const imageWarningFor = (payload: ComposerSnapshot) => payload.images.length
    ? promptImagePlan(promptInputOf(payload), true, zh).warning : undefined;
  const imageWarning = useMemo(() => imageWarningFor(draft), [draft, zh, pureChat, magicKeyword]);
  const uploadSession = (expected?: string) => {
    const live = client.getState ? client.getState().entities.snapshot?.sessionId : composerOwner;
    return sessionCurrent() && (!expected || expected === live) ? live : undefined;
  };
  const differentLiveSession = (id: string | undefined) => id !== undefined && client.getState !== undefined && client.getState()?.entities.snapshot?.sessionId !== id;
  const prepareComposerSession = async (signal: AbortSignal, beforeSend = false): Promise<string> => {
    const expected = selectedTargetRef.current;
    signal.throwIfAborted();
    let readySessionId: SessionId | undefined;
    let worktreeWorkspaceId: string | undefined;
    if (expected.selectedSessionId === undefined) {
      if (beforeSend && draftPreset?.worktree?.mode === "create" && !sessionCreating) {
        const allowed = await sessionWait(() => inputConfirmation.request("worktree", "confirm"));
        signal.throwIfAborted();
        if (!allowed) throw new DOMException(zhRef.current ? "已取消准备工作树" : "Worktree preparation cancelled", "AbortError");
      }
      if (outbox.read().some(item => item.entry.draftId === outboxDraftId)) {
        throw new Error(zhRef.current ? "首条消息正在准备会话，请稍后重试此操作。" : "The first message is setting up this conversation. Retry this action shortly.");
      }
      if (!snapshot || draftPresetEditable) ensureNewSession?.(draftPreset);
      const ready = await sessionWait(() => waitForNewSession?.());
      signal.throwIfAborted();
      if (ready && !ready.ok) {
        if (ready.cancelled) throw new DOMException(ready.error, "AbortError");
        throw new Error(ready.error);
      }
      worktreeWorkspaceId = ready?.worktreeWorkspaceId;
      readySessionId = ready?.sessionId;
    } else if (retryDraftPreset) {
      await sessionWait(() => retryDraftPreset(expected.selectedSessionId as SessionId));
      signal.throwIfAborted();
    }
    if (worktreeWait.current) await sessionWait(() => worktreeWait.current!.promise);
    signal.throwIfAborted();
    await sessionWait(() => ensureSelectedSessionActive(client, {
      ...(expected.selectedSessionId ? { selectedSessionId: expected.selectedSessionId as SessionId } : {}),
      ...(expected.selectedThreadId ? { selectedThreadId: expected.selectedThreadId } : {}),
    }));
    signal.throwIfAborted();
    if (promptTargetChanged({ sent: expected, current: selectedTargetRef.current, createdSessionId: readySessionId })
      || (worktreeWorkspaceId && client.getState && client.getState().connection.selected?.workspaceId !== worktreeWorkspaceId)) {
      throw new DOMException(zhRef.current ? "输入准备期间已切换会话" : "The session changed while preparing input", "AbortError");
    }
    const id = expected.selectedSessionId ?? readySessionId ?? client.getState?.()?.entities.snapshot?.sessionId;
    if (!id) throw new Error(zhRef.current ? "没有可用于输入的会话" : "No session is ready for input");
    return id;
  };
  const prepareDictationSession = (signal: AbortSignal): Promise<string> => {
    if (executionTarget.id) return Promise.reject(new Error(zhRef.current ? "远程工作区暂不支持本机听写" : "Local dictation is unavailable for remote workspaces"));
    return prepareComposerSession(signal, true);
  };
  const returnDelivery = (item: Delivery) => {
    if (!item.snapshot || !sessionCurrent() || !snapshotIsEmpty(takeComposerSnapshot())) return;
    replaceDraft(item.snapshot);
    const mode = item.input?.preferences.mode;
    if (mode) turn.setIntent(current => current ?? mode);
    outbox.returned(item.entry.id);
  };
  const handledReturns = useOwnerRef(scope, new Set<string>());
  useLayoutEffect(() => {
    if (preview || !mdi || !welcomeWorkspaceId) return;
    const recovered = outbox.recoveredBinding(welcomeWorkspaceId, outboxDraftId);
    const current = mdi.store.getSnapshot().documents.find(doc => doc.id === mdi.document.id);
    if (!recovered?.sessionId || !current?.ref.draftId || current.ref.targetId !== executionTarget.id ||
        current.ref.sessionId && current.ref.sessionId !== recovered.sessionId) return;
    const submitted = recovered.phase === "submitted";
    if (current.ref.sessionId === recovered.sessionId && !submitted) return;
    mdi.store.updateDocument(current.id, { ref: { ...current.ref, sessionId: recovered.sessionId,
      workspaceId: recovered.workspaceId, ...(submitted && { draftId: undefined, noContextFiles: undefined }) } });
  }, [allDeliveries, outboxDraftId, welcomeWorkspaceId, preview, scope]);
  useLayoutEffect(() => {
    const current = convo.engine.getSnapshot().state;
    for (const { entry, snapshot, input, problem } of deliveries) {
      if (!snapshot) continue;
      if (draftBook.getRecord(entry.id)?.pendingBlobIds?.length && problem !== "attachment")
        void outbox.load(entry.id, zh);
      const pending = current.pendingUsers.find(row => row.requestId === entry.id);
      if (entry.phase === "failed" || entry.phase === "cancelled") {
        if (pending) convo.dropPending(entry.id);
      } else if ((!pending || pending.doc?.nodes.some(node => node.type === "chip" && node.chip.image?.data === "") &&
          snapshot.images.every(image => image.data)) &&
          !current.items.some(row => row.kind === "message" && row.clientSubmissionId === entry.id)) {
        convo.trackPending({ requestId: entry.id, text: input?.prompt.text ?? snapshot.text, draft: snapshot.text,
          doc: snapshot.doc, status: "pending", ...(entry.sessionId && { sessionId: entry.sessionId }) });
      }
    }
  }, [allDeliveries, convo.engine, composerOwner, outboxDraftId, scope, zh]);
  useEffect(() => {
    if (!workbenchVisible || !draftsHydrated || !sessionCurrent()) return;
    for (const item of deliveries) {
      const { id, phase } = item.entry;
      if (phase !== "failed" && phase !== "cancelled") { handledReturns.current.delete(id); continue; }
      if (!item.snapshot || item.returned || handledReturns.current.has(id) || item.problem === "secret" ||
          item.problem === "attachment" || draftBook.getRecord(id)?.pendingBlobIds?.length) continue;
      handledReturns.current.add(id);
      const stored = draftBook.get(persistenceOwner);
      if (stored && !snapshotIsEmpty(stored)) {
        if (sameDraft(stored, item.snapshot)) outbox.returned(id);
        continue;
      }
      returnDelivery(item);
    }
  }, [allDeliveries, workbenchVisible, draftsHydrated, composerOwner, outboxDraftId, scope]);

  const queueSubmission = (input: OutboxPrompt, recovery: ComposerSnapshot, body: ComposerSnapshot,
    clear?: () => void, replaceId?: string) => {
    const { id, sessionId, prompt } = input;
    const source = input.draftId ?? outboxDraftId;
    const title = draftTitlePreview(body);
    handledReturns.current.delete(id);
    outbox.submit(client, input, recovery, entry => {
      if (entry.phase === "cancelled" || entry.phase === "failed" || entry.phase === "removed") {
        setPendingRows(rows => rows.filter(row => row.requestId !== id));
        if (sessionCurrent()) {
          convoRef.current.dropPending(id);
          setComposerSubmitted(false);
          if (entry.phase === "cancelled" && entry.error) setStatusToast(entry.error);
        }
      }
      if (!entry.sessionId || entry.phase === "removed" || entry.phase === "cancelled") return;
      const bound = entry.sessionId;
      if (!sessionId) {
        turn.bind(bound);
        const document = mdi?.store.getSnapshot().documents.find(doc => doc.id === mdi.document.id);
        if (mdi && document && !document.ref.sessionId && document.ref.draftId === mdi.document.ref.draftId) {
          draftBook.bindSession(source, bound);
          draftBook.attachWorkspace(source, entry.workspaceId);
          mdi.store.updateDocument(document.id, { ref: { ...document.ref, sessionId: bound, workspaceId: entry.workspaceId } });
        }
      }
      if (entry.phase === "submitted") {
        if (sessionCurrent()) {
          onComposerSubmitted?.(entry, title);
        } else draftBook.promoteToHistory(bound);
      }
    }, zh, replaceId);
    // Interactive submissions settle at full opacity in the actual row.
    // The legacy flight hides that row until the editor clone lands.
    if (clear && sessionId && runtimeConnected && executionMatches && !outbox.canCancel)
      armComposerLaunch(composerBoxRef.current);
    clear?.();
    if (clear && !input.steer) turn.setIntent(undefined);
    setComposerSubmitted(true);
    setSurfaceWelcome(false);
    const pending: PendingUser = {
      requestId: id, text: prompt.text, draft: recovery.text, doc: body.doc, status: "pending",
      ...(sessionId && { sessionId }),
    };
    convoRef.current.trackPending(pending);
    setPendingRows(rows => [...rows.filter(row => row.requestId !== id), pending]);
  };

  const retryDelivery = (item: Delivery) => {
    if (!item.snapshot || !item.input || item.cancelling || !hostWritable || targetOffline) return;
    if (item.transfer !== "local" && (!outbox.canReconcile || item.entry.phase !== "failed")) return;
    const clear = item.returned && sameDraft(item.snapshot, takeComposerSnapshot()) ? () => replaceDraft(emptySnapshot()) : undefined;
    queueSubmission({ ...item.input, ...(item.transfer !== "local" && { retry: true }) }, item.snapshot, item.snapshot, clear);
  };

  const dispatchPrompt = async (payload: ComposerSnapshot, options?: {
    readonly asFollowUp?: boolean;
    readonly steer?: boolean;
    readonly clearComposer?: boolean;
    readonly literal?: boolean;
  }): Promise<boolean> => {
    const revision = draftLive.current;
    const clearSubmitted = () => {
      if (options?.clearComposer && sessionCurrent() && revision === draftLive.current) replaceDraft(emptySnapshot());
    };
    const warning = imageWarningFor(payload);
    if (warning) { setComposerError(warning); return false; }
    const plan = options?.literal ? { kind: "prompt" as const, snapshot: payload }
      : planComposerSend(payload, slashCatalog, zh, draftCanStart);
    if (plan.kind === "blocked") { setRejectedSlash(payload); return false; }
    if (plan.kind === "execute") {
      if (plan.command.availability === "disabled") return unavailableSlash(plan.command);
      if (plan.command.ui === "annotations" && plan.prompt) {
        const intent = openAnnotations(plan.prompt);
        if (!intent) return false;
        if (options?.clearComposer && revision === draftLive.current) replaceDraft(intent.draft);
        return true;
      }
      if (isSessionModeCommand(plan.command) && !plan.args.trim()) {
        chooseIntent(plan.command.name as TurnPreferences["mode"]);
      } else if (!await runSlashCommand(plan.command, plan.args, plan.images ?? payload.images, plan.prompt, options?.asFollowUp)) return false;
      clearSubmitted();
      return true;
    }
    let intent = turn.intent;
    const setGoal = plan.kind === "apply-then-prompt" && plan.setGoal;
    if (plan.kind === "apply-then-prompt") {
      for (const step of plan.apply) {
        if (isSessionModeCommand(step.command)) intent = step.command.name as TurnPreferences["mode"];
        else if (!await runSlashCommand(step.command, step.args)) return false;
      }
    }
    const body = plan.kind === "prompt" ? payload : plan.snapshot;
    if (snapshotIsEmpty(body)) return false;
    const prompt = options?.literal ? { ...promptInputFromSnapshot(body), text: body.text } : promptInputOf(body);
    if ((options?.asFollowUp && !setGoal) || plan.kind === "follow-up") {
      try {
        const handle = await submitPromptWithImages(client, prompt, () => uploadSession(composerOwner), zh,
          input => client.command("core.followUp", input));
        await waitReceipt(client, handle.requestId);
        clearSubmitted();
        return true;
      } catch (cause) {
        setComposerError(hostErrorMessage(cause, zh ? "追加失败" : "Follow-up failed"));
        return false;
      }
    }
    if (!welcomeWorkspaceId || !hostWritable) return false;
    if (targetOffline) {
      setComposerError(zh ? "连接已断开。请重连后发送，草稿已保留。" : "Reconnect to send. Your draft is saved.");
      return false;
    }
    const worktree = !pureChat && !preview && !selectedSessionId && !composerOwner ? draftPreset?.worktree : undefined;
    if (state.bootstrap && (!state.bootstrap.conversationSubmit || (worktree && !state.bootstrap.worktreeLaunch))) {
      setComposerError(zh ? "请升级 Host 后发送。草稿已保留。" : "Upgrade the Host to send. Draft preserved.");
      return false;
    }
    if (options?.literal && (!state.bootstrap?.literalPrompt ||
        (runtimeConnected && composerOwner && (capabilityById.get("turn.submit")?.version ?? 0) < 2))) {
      setComposerError(zh ? "请升级 Host 和 Runtime 后再作为正文发送。草稿已保留。" : "Upgrade the Host and Runtime to send as text. Draft preserved.");
      return false;
    }
    const recovery = options?.literal ? { ...payload, doc: { ...payload.doc, literal: true as const } } : payload;
    const steer = options?.steer === true;
    const previous = deliveries.find(item => item.returned && item.entry.phase === "failed" && !!item.input?.steer === steer);
    if (previous?.snapshot && previous.input && sameDraft(previous.snapshot, recovery)) {
      if (previous.transfer !== "local" && !outbox.canReconcile) {
        setComposerError(zh ? "旧版 Host 无法核对原消息，请先处理待发记录。" : "This Host cannot verify the original message. Resolve it before retrying.");
        return false;
      }
      retryDelivery(previous);
      return true;
    }
    const id = (steer ? "steer-" : "prompt-") + createDraftId();
    const sessionId = (selectedSessionId ?? composerOwner) as SessionId | undefined;
    const preferences = steer ? {} : { ...turn.freeze(intent), ...(setGoal && { setGoal: true as const }) };
    const input = {
      id, workspaceId: welcomeWorkspaceId as WorkspaceId, prompt, preferences, ...(worktree && { worktree }),
      ...(steer && { steer: true as const }),
      ...(options?.literal && { literal: true as const }),
      ...(sessionId ? { sessionId, ...(selectedThreadId && { threadId: selectedThreadId as ThreadId }) }
        : { draftId: outboxDraftId, create: draftSessionInput(draftPreset, mdi?.document.ref) }),
    };
    queueSubmission(input, recovery, body, options?.clearComposer ? clearSubmitted : undefined, previous?.entry.id);
    return true;
  };
  const hintCompression = preview ? (previewThreadId === "t1" ? previewHintCompression : undefined) : snapshot?.hintCompression;
  const [btwAnchors, setBtwAnchors] = useOwnerState<BtwAnchor[]>(scope, []);
  const mode = draft.doc.literal ? undefined : inputMode(draft.text, sessionKind);
  const btwMode = mode?.kind === "btw";
  const runningSend = useRunningSend({
    owner: runWindowKey, btw: btwSession,
    active: !pureChat && !pendingInteraction && !queueEdit && (preview ? previewQueueActive :
      composerRunning && executionMatches && !!snapshot?.isStreaming && !snapshot.isCompacting),
    steeringTarget: preview ? "steer" : snapshot?.sessionCapabilities?.steeringTarget,
    canSteer: preview || (can("core.steer") && !!state.bootstrap?.conversationReconcile && (capabilityById.get("turn.submit")?.version ?? 0) >= 3),
    asideVersion: preview ? 2 : can("btw.aside") && can("btw.ask") ? (capabilityById.get("btw.aside")?.version ?? 0) : 0,
  });
  const execution = mode && mode.kind !== "btw" ? mode : undefined;
  const [executing, setExecuting] = useOwnerState(scope, false);
  const executeDraft = async (payload: ComposerSnapshot, cell: NonNullable<typeof execution>) => {
    if (executing || !cell.body || sending) return;
    if (!preview && runtimeConnected && executionMatches && capabilities && !can("session.execute")) {
      setComposerError(zh ? "当前 Runtime 不支持原生命令，请升级后重试。" : "Upgrade this Runtime to run native commands.");
      return;
    }
    if (busy || sending || composerRunning || pendingInteraction || queueEdit) {
      setComposerError(zh ? "请在会话空闲时执行，草稿已保留。" : "Run this when the session is idle. Your draft is preserved.");
      return;
    }
    if (payload.images.length || payload.doc.nodes.some(node => node.type === "chip")) {
      setComposerError(zh ? "命令只接受纯文本，请先移除附件和引用。" : "Commands require plain text. Remove attachments and references first.");
      return;
    }
    if (preview) {
      if (marks) setStatusToast(t("r195.common.demoLocal"));
      return;
    }
    setExecuting(true);
    setComposerError(undefined);
    try {
      const sessionId = await sessionWait(() => prepareComposerSession(new AbortController().signal));
      const handle = await sessionWait(() => client.command("session.execute", {
        sessionId, code: cell.body, language: cell.kind, excludeFromContext: cell.prefix.length === 2,
      }));
      await sessionWait(() => waitReceipt(client, handle.requestId, null));
      if (JSON.stringify(takeComposerSnapshot().doc) === JSON.stringify(payload.doc)) replaceDraft(emptySnapshot());
      await sessionWait(() => reloadConversation.current());
      onHistoryMutation?.();
    } catch (error) {
      setComposerError(hostErrorMessage(error, zh ? "执行失败，草稿已保留。" : "Execution failed. Your draft is preserved."));
    } finally { setExecuting(false); }
  };
  const skipAsk = preview ? previewDeckActive && previewDeckKind === "ask" : pendingInteraction?.kind === "form" || pendingInteraction?.kind === "ask";
  const skipLabel = zh ? "跳过并发送" : "Skip & send";
  const sendPrompt = async (literal = false) => {
    if (needsAgentWorkspace) return;
    if (draftBlobLoad.current && await sessionWait(() => draftBlobLoad.current) === undefined) return;
    const editor = composerInputRef.current;
    if (editor?.attachmentsPending?.() !== false && await sessionWait(() => editor?.waitForAttachments?.()) === false) return;
    const payload = composerInputRef.current?.getSnapshot() ?? draftLive.current;
    if (imageWarningFor(payload)) return;
    if (literal || payload.doc.literal) {
      setComposerError(undefined);
      await sessionWait(() => dispatchPrompt(payload, { clearComposer: true, literal: true }));
      return;
    }
    if (continueEnabled && !composerRunning && !pendingInteraction && !payload.images.length && !hasStatusCapsules &&
      payload.doc.nodes.every(node => node.type === "text") && inputPreferences["input.continueShortcuts"]?.includes(payload.text.trim()) &&
      (preview || (snapshot?.sessionId && can("core.continue")))) {
      replaceDraft(emptySnapshot());
      continueTurn();
      return;
    }
    const input = inputMode(payload.text, sessionKind);
    if (input && input.kind !== "btw") return executeDraft(payload, input);
    const plan = planComposerSend(payload, slashCatalog, zh, draftCanStart);
    if (plan.kind === "blocked") { setRejectedSlash(payload); return; }
    const slash = plan.kind === "execute" ? plan : undefined;
    const address = !pureChat && composerAgentAddress(payload, preview ? PREVIEW_COMPOSER_AGENTS : snapshot?.agents ?? []);
    if (address) {
      if (!address.agent || (!preview && !can("agent.send"))) {
        setComposerError(zh ? "收件 Agent 已不可用，请刷新或取消收件人。" : "The recipient is unavailable. Refresh or remove the recipient.");
        return;
      }
      if (snapshotIsEmpty(address.body) || sending) return;
      const agent = address.agent;
      setSending(true); setComposerError(undefined);
      try {
        if (!preview) {
          const handle = await sessionWait(() => submitPromptWithImages(client, promptInputOf(address.body), () => uploadSession(composerOwner), zh, input => client.command("agent.send", {
            agentId: agent.agentId, expectedGeneration: agent.generation,
            mode: agent.status === "running" ? "followUp" : "prompt", ...input,
          })));
          await sessionWait(() => waitReceipt(client, handle.requestId));
        }
        if (JSON.stringify(takeComposerSnapshot().doc) === JSON.stringify(payload.doc)) replaceDraft(emptySnapshot());
        setStatusToast(zh ? `已发送给 ${address.label}` : `Sent to ${address.label}`);
      } catch (error) { setComposerError(hostErrorMessage(error, zh ? "私发失败" : "Message failed")); }
      finally { setSending(false); }
      return;
    }
    // A command never implicitly cancels a pending question or tool approval.
    if (slash) {
      await sessionWait(() => dispatchPrompt(payload, { clearComposer: true }));
      return;
    }
    if (input?.kind === "btw") {
      const side = sideQuestionInput(payload.doc, zh);
      if ("error" in side) { setComposerError(side.error); return; }
      const question = side.text.slice(input.prefix.length).trim();
      if (!question) return;
      if (!preview && selectedSessionId === undefined && (snapshot === undefined || draftPresetEditable)) {
        ensureNewSession?.(draftPreset);
        const ready = await sessionWait(() => waitForNewSession?.());
        if (ready?.ok === false) {
          if (!ready.cancelled) setComposerError(ready.error);
          return;
        }
      } else if (!preview && selectedSessionId !== undefined && retryDraftPreset) {
        try {
          await sessionWait(() => retryDraftPreset(selectedSessionId as SessionId));
        } catch (error) {
          setComposerError(hostErrorMessage(error, zhRef.current ? "发送失败" : "Send failed"));
          return;
        }
      }
      const anchorItemId = convoRef.current.state.items.at(-1)?.itemId ?? "";
      const scope = runWindowKey;
      const ok = await sessionWait(() => btwSession.ask(question, true, side.images, undefined, topicId => {
        setBtwAnchors(old => [...old, { topicId, question, anchorItemId, scope }]);
      }));
      if (ok && sameDraft(draftLive.current, payload)) replaceDraft(emptySnapshot());
      return;
    }
    if (runningSend.target && plan.kind === "prompt" && !snapshotIsEmpty(payload)) {
      if (sending || !hostWritable || targetOffline) return;
      setComposerError(runningSend.error);
      if (runningSend.error) return;
      if (runningSend.target === "aside") {
        const anchor = preview ? "" : convoRef.current.state.items.at(-1)?.itemId ?? "";
        const result = await sessionWait(() => runningSend.ask(payload, anchor, note =>
          setBtwAnchors(old => old.some(item => item.topicId === note.topicId) ? old : [...old, note])));
        if (result !== true) { if (result) setComposerError(result); return; }
        if (sameDraft(takeComposerSnapshot(), payload)) replaceDraft(emptySnapshot());
      } else if (preview) {
        if (runningSend.target === "queue") enqueuePreview(payload);
        else { replaceDraft(emptySnapshot()); if (marks) setStatusToast(t("r195.common.demoLocal")); }
      } else if (!await dispatchPrompt(payload, { clearComposer: true, steer: runningSend.target === "steer" })) return;
      runningSend.reset();
      return;
    }
    if (skipAsk && preview && !snapshotIsEmpty(payload)) {
      setPreviewSkip(value => value + 1);
      previewQueueSeqRef.current++;
      setPreviewQueue(old => [...old, queueEntryOf(payload, previewQueueSeqRef.current)]);
      replaceDraft(emptySnapshot());
      return;
    }
    if (skipAsk && !snapshotIsEmpty(payload) && !preview && pendingInteraction) {
      const revision = draftLive.current;
      const value = pendingInteraction.kind === "form"
        ? await sessionWait(() => partialFormResponse(pendingInteraction)) : partialAsk.current;
      if (value === null) return;
      if (!await sessionWait(() => respond("cancel", value))) return;
      await sessionWait(() => dispatchPrompt(payload, { asFollowUp: composerRunning, clearComposer: revision === draftLive.current }));
      return;
    }
    // OMP 18.11: typing while a tool approval waits denies that call and steers the turn.
    if (
      composerRunning &&
      pendingInteraction?.kind === "approval" &&
      steerNowEnabled &&
      !snapshotIsEmpty(payload) &&
      plan.kind === "prompt"
    ) {
      void sessionAction(() => steerPastApproval(payload));
      return;
    }
    if (preview && composerRunning && slash === undefined) {
      enqueuePreview(payload);
      return;
    }
    if (snapshotIsEmpty(payload) || (pendingInteraction && !slash)) return;
    setComposerError(undefined);
    await sessionWait(() => dispatchPrompt(payload, { clearComposer: true }));
  };
  const steerPastApproval = async (payload: ComposerSnapshot) => {
    if (sending || !hostWritable || targetOffline) return;
    const original = draftLive.current;
    const clear = () => {
      if (sessionCurrent() && draftLive.current === original) replaceDraft(emptySnapshot());
    };
    setComposerError(undefined);
    setSending(true);
    try {
      if (!(await sessionWait(() => respond("cancel"))))
        throw new Error(zhRef.current ? "拒绝审批失败" : "Could not deny the approval");
      const prompt = promptInputOf(payload);
      if (outbox.canReconcile && composerOwner && welcomeWorkspaceId) {
        queueSubmission({ id: "steer-" + createDraftId(), steer: true, prompt, preferences: {},
          workspaceId: welcomeWorkspaceId as WorkspaceId, sessionId: composerOwner as SessionId }, payload, payload, clear);
        return;
      }
      // Old Hosts have only a direct command receipt. Keep the draft in
      // place until acknowledgement, without claiming a durable user row.
      const clientSubmissionId = (capabilityById.get("turn.submit")?.version ?? 0) >= 3 ? "steer-" + createDraftId() : undefined;
      const handle = await sessionWait(() => submitPromptWithImages(client, prompt, () => uploadSession(composerOwner), zh,
        input => client.command("core.steer", { ...input, ...(clientSubmissionId && { clientSubmissionId }) })));
      await sessionWait(() => waitReceipt(client, handle.requestId));
      clear();
    } catch (error) {
      setComposerError(hostErrorMessage(error, zhRef.current ? "纠偏失败" : "Steer failed"));
    } finally {
      setSending(false);
    }
  };
  const dispatchFollowUpNow = async () => {
    if (!followUpEnabled || sending) return;
    const owner = persistenceOwnerRef.current;
    if (draftBlobLoad.current && await draftBlobLoad.current === undefined) return;
    if (await composerInputRef.current?.waitForAttachments?.() === false || persistenceOwnerRef.current !== owner) return;
    const payload = takeComposerSnapshot();
    if (snapshotIsEmpty(payload)) return;
    setComposerError(undefined);
    await sessionWait(() => dispatchPrompt(payload, { asFollowUp: true, clearComposer: true }));
  };
  const takeComposerSnapshot = (): ComposerSnapshot => composerInputRef.current?.getSnapshot() ?? draftLive.current;
  const queueEntryOf = (payload: ComposerSnapshot, id: number): QueuedMessage => {
    const ownerSessionId = composerOwner;
    return {
      id,
      text: payload.text,
      ...(payload.images.length > 0 ? { images: payload.images } : {}),
      doc: payload.doc,
      ...(payload.richText === undefined ? {} : { richText: payload.richText }),
      ...(ownerSessionId === undefined ? {} : { sessionId: ownerSessionId }),
    };
  };
  const activeQueue = () => previewQueueRef.current;
  const applyQueueEditResult = (result: {
    readonly queue: readonly QueuedMessage[];
    readonly editing: QueueEditState | undefined;
    readonly composer: ComposerSnapshot;
  }) => {
    const nextQueue = [...result.queue];
    previewQueueRef.current = nextQueue;
    setPreviewQueue(nextQueue);
    queueEditRef.current = result.editing;
    setQueueEdit(result.editing);
    replaceDraft(result.composer);
    setComposerError(undefined);
  };
  const commitQueuedEditNow = () => {
    const editing = queueEditRef.current;
    if (editing === undefined) return;
    applyQueueEditResult(commitQueueEdit({
      queue: activeQueue(),
      editing,
      composer: takeComposerSnapshot(),
    }));
  };
  const cancelQueuedEdit = () => {
    if (queueEditRef.current === undefined) return;
    applyQueueEditResult(cancelQueueEdit({ queue: activeQueue(), editing: queueEditRef.current }));
    composerInputRef.current?.focus();
  };
  const enqueuePreview = (payload: ComposerSnapshot) => {
    if (snapshotIsEmpty(payload)) return;
    const entry = queueEntryOf(payload, ++previewQueueSeqRef.current);
    setPreviewQueue(queue => [...queue, entry]);
    replaceDraft(emptySnapshot());
    setComposerError(undefined);
  };
  const composerReadyActionRef = useRef({
    dispatchFollowUpNow, commitQueuedEditNow, sendPrompt, route: runningSend.target,
    preview, selectedSessionId, selectedThreadId, executionTargetId: executionTarget.id, workbenchVisible,
  });
  composerReadyActionRef.current = {
    dispatchFollowUpNow, commitQueuedEditNow, sendPrompt, route: runningSend.target,
    preview, selectedSessionId, selectedThreadId, executionTargetId: executionTarget.id, workbenchVisible,
  };
  const afterAttachments = async (run: (latest: typeof composerReadyActionRef.current) => void | Promise<void>) => {
    const editing = queueEditRef.current;
    const before = composerReadyActionRef.current;
    if (await composerInputRef.current?.waitForAttachments?.() === false) return;
    const latest = composerReadyActionRef.current;
    if (queueEditRef.current !== editing || latest.preview !== before.preview ||
      latest.selectedSessionId !== before.selectedSessionId || latest.selectedThreadId !== before.selectedThreadId ||
      latest.executionTargetId !== before.executionTargetId || !latest.workbenchVisible) return;
    await run(latest);
  };
  const sendFollowUp = () => afterAttachments(latest => latest.dispatchFollowUpNow());
  const commitQueuedEdit = () => {
    if (queueEditRef.current === undefined) return Promise.resolve();
    return afterAttachments(latest => latest.commitQueuedEditNow());
  };
  const submitComposer = () => {
    if (queueEdit !== undefined) { void commitQueuedEdit(); return; }
    void sessionAction(() => afterAttachments(latest => {
      if (latest.route !== runningSend.target) {
        setComposerError(zhRef.current ? "发送方式已改变，请确认后重新发送。" : "The destination changed. Check it before sending again.");
        return;
      }
      return latest.sendPrompt();
    }));
  };
  const editQueuedMessage = (entry: QueuedMessage) => {
    const composer = takeComposerSnapshot();
    const queue = activeQueue();
    if (queueEdit?.entryId === entry.id) {
      composerInputRef.current?.focus();
      return;
    }
    const result = queueEdit === undefined
      ? beginQueueEdit({ queue, composer, entry })
      : switchQueueEdit({ queue, editing: queueEdit, composer, entry });
    applyQueueEditResult(result);
    composerInputRef.current?.focus();
  };
  const removeQueuedMessage = (entry: QueuedMessage) => {
    if (queueEdit?.entryId === entry.id) {
      applyQueueEditResult(cancelQueueEdit({ queue: activeQueue(), editing: queueEdit }));
    }
    setPreviewQueue(queue => queue.filter(item => item.id !== entry.id));
  };
  // 一次有界遍历后本地过滤；Git 变更立即失效，非 Git 目录短期到期后重读。
  const fileIndex = useMemo(
    () => (pureChat || preview || workspaceId === undefined
      ? undefined
      : createWorkspaceFileIndex(workspaceDirectoryLister(client, workspaceId as WorkspaceId))),
    [pureChat, preview, client, workspaceId],
  );
  useEffect(() => {
    if (fileIndex === undefined || workspaceId === undefined) return;
    return followWorkspaceFileIndex(client, workspaceId as WorkspaceId, fileIndex);
  }, [client, workspaceId, fileIndex]);
  const mentionSessionId = !connection?.resyncRequired && boundSessionId === composerOwner ? boundSessionId : undefined;
  const skillSessionId = can("session.skills.list") ? mentionSessionId : undefined;
  const reportDraftSkills = useCallback((names: ReadonlySet<string>) => {
    onDraftSkillsChange?.(names, skillSessionId);
  }, [onDraftSkillsChange, skillSessionId]);
  const [skillRevision, setSkillRevision] = useState(0);
  useRuntimeSkillsRefresh(client, useCallback(() => setSkillRevision(n => n + 1), []));
  const fetchSkills = useCallback(async () => preview ? previewSkillCandidates(zh)
    : sessionWait(() => loadSkillCandidates(client, skillSessionId, zh)),
  [client, preview, zh, skillSessionId, skillRevision, composerOwner, workspaceId]);
  const sessionMentionSearch = useMemo(() => !preview && executionTarget.id === null && (chatAvailable || pureChat)
    ? createLocalSessionMentionSearch(client, zh, sessionKind) : undefined, [client, preview, executionTarget.id, chatAvailable, pureChat, zh, sessionKind]);
  const fetchReferences = useCallback(async (query: string) => {
    const scope = mentionScope(query);
    const search = mentionSearch(query);
    if (pureChat && scope && !composerMentionScopes(sessionKind).includes(scope)) return [];
    const localAgents = !pureChat && (!scope || scope === "agents" || scope === "chat")
      ? localAgentMentions(preview ? PREVIEW_COMPOSER_AGENTS : mentionSessionId ? snapshot?.agents ?? [] : [], query)
      : [];
    if (preview) {
      const recent = scope === "chat" ? previewSessionMentions(search, zh, sessionKind)
        .filter(item => item.sessionReference?.source?.previewThreadId !== previewThreadId) : [];
      if (pureChat) {
        if (scope === "chat") return recent;
        if (!scope) return previewAbsoluteFileMentions(search, zh);
      }
      const items = await previewMentions("@", query, zh);
      return scope === "chat" ? [...items, ...recent] : [...items, ...localAgents];
    }
    try {
      if (scope === "agents") return [...await sessionWait(() => loadMentions(client, "@", query)), ...localAgents];
      if (scope === "skills") return await sessionWait(() => loadMentions(client, "@", query, fileIndex, skillSessionId, zh));
      const history = scope === "chat" && sessionMentionSearch
        ? sessionWait(() => sessionMentionSearch(search)).then(items => items.filter(item => item.sessionReference?.sessionId !== composerOwner))
        : Promise.resolve([]);
      if (pureChat) {
        if (scope === "chat") return await history;
        // ChipComposer handles named secrets over the session's private metadata channel.
        if (scope && scope !== "files") return [];
        return await sessionWait(() => loadAbsoluteFileMentions(search, async path => (await client.query("fs.list", { path })).entries));
      }
      if (mentionSessionId && can("composer.mentions.read")) {
        const [native, extra, recent] = await sessionWait(() => Promise.all([
          client.query("composer.mentions.read", {
            sessionId: mentionSessionId,
            ...(scope === "files" ? { scope, query: search } : { query: !runtime195.runtime195 && scope === "int" ? "mcp:" + search : query }),
          }).catch(() => ({ items: [] })),
          scope && scope !== "files" ? Promise.resolve([]) : loadMentions(client, "@", query, fileIndex, skillSessionId, zh),
          history,
        ]));
        const items = [...localAgents, ...native.items.map(nativeMentionCandidate), ...extra, ...recent];
        const keyOf = (item: typeof items[number]) => item.insertText ?? item.path ?? item.id;
        return items.filter((item, index) => items.findIndex(row => keyOf(row) === keyOf(item)) === index);
      }
      if (scope === "chat") return [...localAgents, ...await history];
      if (scope && scope !== "files") return [];
      return [...await sessionWait(() => loadMentions(client, "@", query, fileIndex, skillSessionId, zh)), ...localAgents];
    } catch {
      return [];
    }
  }, [preview, previewThreadId, client, fileIndex, composerOwner, mentionSessionId, skillSessionId, capabilities, zh, snapshot?.agents, pureChat, sessionKind, sessionMentionSearch, runtime195.runtime195]);
  const fetchMentions = useCallback(async (trigger: "@" | "/" | "^", query: string) => {
    if (trigger === "/") return [];
    const scope = trigger === "^" ? "models" : mentionScope(query);
    if (scope && scope !== "models") return fetchReferences(query);
    const search = mentionSearch(query);
    if (!scope && (pureChat || isSystemFilePath(search))) return fetchReferences(query);
    const models = preview ? previewMentions("^", search, zh)
      : sessionWait(() => mentionSessionId
        ? loadMentions(client, "^", search)
        : loadDraftModelMentions(client, search, workspaceId, zh));
    if (scope === "models") return models;
    const [references, matches] = await Promise.all([fetchReferences(query), models.catch(() => [])]);
    return [...references, ...matches];
  }, [fetchReferences, preview, pureChat, client, mentionSessionId, workspaceId, zh, sessionWait]);
  function openChanges(focus?: { path?: string; turnId?: string }): void {
    if (focus !== undefined) {
      setChangesFocus((prev) => ({
        key: prev.key + 1,
        ...(focus.path === undefined ? {} : { path: focus.path }),
        ...(focus.turnId === undefined ? {} : { turnId: focus.turnId }),
      }));
    }
    onOpenChanges();
  }
  const annotations = useAnnotationActions();
  function openAnnotations(prompt: ComposerSnapshot) {
    if (!annotations) return false;
    const intent = annotationCommand(prompt, () => conversationTargets(convo.rows, "answer")[0]?.value, zh);
    if ("error" in intent) { setComposerError(intent.error); return false; }
    if (intent.pickSession) conversationPicker.annotate();
    else if (intent.source) annotations.capture(intent.source);
    else annotations.open();
    return intent;
  }
  const conversationPicker = useConversationPicker({
    client, sessionId: resourceSessionId, canEnsureLocal: resourceAvailable && can("resource.local.ensureDir"),
    rows: convo.rows, onStatus: setStatusToast, onAnnotate: source => annotations?.capture(source),
  });
  function openSlashUi(ui: SlashNativeUi, args?: string): void {
    if (ui === "annotations") { openAnnotations(snapshotFromText(args ?? "")); return; }
    if (ui === "conversation-copy" || ui === "conversation-open") {
      void conversationPicker.run(ui, args);
      return;
    }
    if (ui === "context-viewer") { openContextInspector(); return; }
    if (ui === "local-files") { openLocalFiles(args); return; }
    if (ui === "scheduled-prompts") {
      setScheduleOpen({ view: args?.toLowerCase() === "list" ? "list" : "add" });
      return;
    }
    if (ui === "model-picker") {
      setModelMenuNonce((value) => value + 1);
      return;
    }
    if (ui === "mode-picker") {
      setModeOpenToggles(false);
      setModeMenuNonce((value) => value + 1);
      return;
    }
    if (ui === "mode-toggles") {
      setModeOpenToggles(true);
      setModeMenuNonce((value) => value + 1);
      return;
    }
    if (ui === "plan-review") {
      if (preview || planReview) {
        if (preview && !previewPlanActive) navigation.openHistory(null, planView);
        else setPlanDialogOpen(true);
        return;
      }
      if (snapshot?.plan?.status === "active" || snapshot?.plan?.status === "paused") {
        void sessionAction(() => run("mode.plan.review.open", {}));
        return;
      }
      if (planView !== undefined) {
        navigation.openHistory(null, planView);
        return;
      }
      void sessionAction(() => run("mode.plan.review.open", {}));
      return;
    }
    if (ui === "session-tree") {
      // v19.5.0 Runtimes answer `session.tree.graph`; older ones keep the previous tree view.
      if (branchMapSupported) setBranchMapOpen(true);
      else openChanges();
      return;
    }
    if (ui === "request-debug") { dock.store.dispatch({ type: "open", panel: "request-debug" }); return; }
    if (ui === "session-move") { setMoveDialog({ path: args ?? "" }); return; }
    if (ui === "local-handoff") { setHandoffDialog({ instructions: args ?? "" }); return; }
    if (ui === "perf-diagnostics") { const days = Number.parseInt(args ?? "", 10); setPerfDialog({ days: Number.isFinite(days) && days > 0 ? days : 7 }); return; }
    if (ui === "user-message-branch") { treeActions.latestUser("fork"); return; }
    if (ui === "session-fork") { treeActions.forkHead(); return; }
    if (ui === "session-rewind") { treeActions.latestUser("rewind"); return; }
    onSlashUi(ui, args);
  }
  const openSlashIntent = (intent: SlashUiIntent) => {
    if (typeof intent === "string") openSlashUi(intent);
    else if (intent.ui === "local-files") openLocalFiles(intent.name);
    else if ("args" in intent) openSlashUi(intent.ui, intent.args);
    else openSelectiveCommit(intent.intent);
  };
  const openSlashUiRef = useRef(openSlashIntent);
  openSlashUiRef.current = openSlashIntent;
  useEffect(() => {
    if (mdi && !mdi.active) return;
    const ui = takeSlashUiIntent(window);
    if (ui !== undefined) openSlashUiRef.current(ui);
    const receive = (event: Event) => {
      if (mdi && !mdi.active) return;
      const intent = takeSlashUiIntent(window) ?? (event as CustomEvent<SlashUiIntent>).detail;
      openSlashUiRef.current(intent);
    };
    window.addEventListener("omp-studio-slash-ui", receive);
    return () => window.removeEventListener("omp-studio-slash-ui", receive);
  }, [mdi?.active, window]);
  function unavailableSlash(command: StudioSlashCommand): false {
    setComposerError(command.disabledReason ?? (zhRef.current ? `/${command.name} 暂不可用` : `/${command.name} is unavailable`));
    return false;
  }
  async function runSlashCommand(command: StudioSlashCommand, args: string, images?: readonly PromptImageInput[], prompt?: ComposerSnapshot, followUp = false): Promise<boolean> {
    if (isSessionModeCommand(command) && !args.trim()) {
      chooseIntent(command.name as TurnPreferences["mode"]);
      return true;
    }
    const expected = selectedTargetRef.current;
    let preparedSessionId: string | undefined;
    if (pureChat && !preview && !composerOwner && selectedSessionId === undefined && ["clear", "compact", "delete", "drop", "export"].includes(command.name)) {
      setComposerError(t("chatComposer.commandNeedsSession", { name: command.name }));
      return false;
    }
    let ok = false;
    try {
      ok = await sessionWait(() => executeSlashCommand(command, args, {
        client,
        preview,
        sessionId: composerOwner,
        get zh() { return zhRef.current; },
        ...(selectedThreadId === undefined ? {} : { threadId: selectedThreadId }),
        ...(images === undefined ? {} : { images }),
        ...(prompt && { commandPrompt: {
          input: promptInputFromSnapshot(prompt),
          streamingBehavior: followUp ? "followUp" as const : "steer" as const,
          session: () => uploadSession(preparedSessionId ?? composerOwner),
        } }),
        fromUnboundDraft: unboundDraft,
        prepareSession: async () => preparedSessionId = await prepareComposerSession(new AbortController().signal),
        onConfirmDestructive: (row, value) => window.confirm(zhRef.current ? `确定执行 /${row.name}${value ? ` ${value}` : ""}？此操作会改会话状态。` : `Run /${row.name}${value ? ` ${value}` : ""}? This modifies session state.`),
        onUnavailable: unavailableSlash,
        onNativeUi: openSlashUi,
        onBtw: async (question, row, value, attachedImages) => {
          dock.store.dispatch({ type: "open", panel: "btw" });
          if (preview) {
            onBtwPreviewAsk();
            if (row.side || question.length === 0) return true;
          }
          if (!row.side && question.length === 0) { await sessionWait(() => btwSession.refreshHistory?.()); return true; }
          return btwSession.ask(question, true, attachedImages ? [...attachedImages] : undefined,
            row.side ? { name: row.name, arguments: value } : undefined);
        },
        onPreview: (row, value) => {
          if (marks) setStatusToast(zhRef.current ? `演示：/${row.name}${value ? ` ${value}` : ""}` : `Demo: /${row.name}${value ? ` ${value}` : ""}`);
          return true;
        },
        onTyped: bound => {
          if ((unboundDraft && promptTargetChanged({ sent: expected, current: selectedTargetRef.current, createdSessionId: preparedSessionId }))
            || (isSessionModeCommand(command) && differentLiveSession(preparedSessionId))) {
            throw new Error(zhRef.current ? "输入准备期间已切换会话" : "The session changed while preparing input");
          }
          return run(bound.name, bound.input as CommandInput<CommandName>);
        },
        onSchedule: bound => scheduleRef.current?.run({ ...bound.input, kind: bound.name } as ScheduledPromptAction) ?? Promise.resolve(false),
        onCommit: openSelectiveCommit,
        onPinCompleted: () => onPinCompleted?.(),
        onCompactPending: (pending, token) => onCompactPending?.(pending, token),
        isCompactCancelled: token => isCompactCancelled?.(token) ?? false,
        onCompactCancelled: () => setStatusToast(zhRef.current ? "已取消压缩" : "Compaction cancelled"),
        onCompactComplete: output => {
          const notice = compactNoticeFromOutput(output, { successText: zhRef.current ? "已压缩上下文" : "Context compacted" });
          setStatusToast(notice.text);
          if (notice.ok) onViewedTelemetryRefresh?.();
        },
        onStatus: setStatusToast,
        onInvokeError: (row, error) => setComposerError(hostErrorMessage(error, zhRef.current ? `/${row.name} 失败` : `/${row.name} failed`)),
        onBindError: setComposerError,
      }));
    } catch (error) {
      setComposerError(hostErrorMessage(error, zhRef.current ? `/${command.name} 失败` : `/${command.name} failed`));
      return false;
    }
    if (ok) setComposerError(undefined);
    return ok;
  }
  const commitBlocked = preview ? undefined
    : !runtimeConnected || !executionMatches || !snapshot?.sessionId ? (zh ? "连接 Runtime 并打开会话后可用" : "Available once a Runtime session is open")
      : !can("commit.draft.prepare") ? (zh ? "当前 Runtime 不支持原生选择性提交" : "This Runtime has no native selective commit") : undefined;
  const revealDeckDestination = (panel?: PanelId) => {
    revealMainWindow();
    for (const group of dock.store.getSnapshot().layout.floats) {
      if (group.maximized && group.panels.some(id => panelBaseId(id) === "agents") && (!panel || !group.panels.includes(panel))) {
        dock.store.dispatch({ type: "float", groupId: group.id, maximized: false });
      }
    }
  };
  const goMainAgent = () => { revealDeckDestination(); onRoute("workbench"); composerInputRef.current?.focus(); };
  const openRosterAgent = (agent: StudioAgentSnapshot) => {
    revealDeckDestination(agentPanelId(agentScope, agent.agentId));
    openAgentDetail({ agentId: agent.agentId, displayName: agent.displayName, ...(agent.assignment === undefined ? {} : { task: agent.assignment }) });
  };
  /** The delegation that spawned an agent, when its card is among the loaded conversation rows. */
  const agentSourceCall = (agentId: string) => {
    for (const row of convo.rows) {
      if (row.type !== "assistant") continue;
      for (const segment of row.segments) {
        if (segment.type !== "batch") continue;
        const found = collectAgents(segment.tools).find(agent => agent.agentId === agentId);
        if (found) return { itemId: found.itemId ?? row.itemId, toolCallId: found.toolCallId };
      }
    }
    return undefined;
  };
  const agentDeckLinks: DeckLinks = {
    onOpen: row => openRosterAgent(row.agent),
    onMain: goMainAgent,
    onHub: row => { setHubIntent(row.id, "chat"); onRoute("agent-hub"); },
    onBtw: preview || can("agent.btw.read") ? row => {
      const serial = nextSubagentBtwIntent(agentViewBook.get(subagentViewKey(agentScope, row.id)));
      setAgentBtwIntent({ scope: agentScope, agentId: row.id, serial });
      openRosterAgent(row.agent);
    } : undefined,
    canLocate: row => agentSourceCall(row.id) !== undefined,
    onLocate: row => {
      const source = agentSourceCall(row.id);
      if (!source) return Promise.resolve(false);
      revealDeckDestination(); onRoute("workbench");
      return revealConversationTarget(convoScrollerRef.current, source);
    },
  };
  const inputPreferences = useWorkspaceInputPreferences(client, executionMatches ? snapshot?.runtimeSettings : undefined,
    workbenchVisible, preview, JSON.stringify([executionTarget.id, workspaceId, composerOwner]));
  const inputConfirmation = useInputConfirmation(viewIdentity);
  const changeSessionKind = (kind: SessionKind) => {
    if (kind === sessionKind) return;
    if (kind === "chat") {
      const editor = composerInputRef.current;
      const projectRoot = preview ? activePreviewProject?.path
        : state.model.workspaces?.workspaces.find(project => project.workspaceId === agentWorkspaceId)?.root;
      const draft = editor?.getSnapshot() ?? draftLive.current;
      const toAbsolute = (path: string) => projectRoot && !isSystemFilePath(path) && !path.includes("://")
        ? projectRoot.replaceAll("\\", "/").replace(/\/+$/u, "") + "/" + path : path;
      const nodes = draft.doc.nodes.flatMap<ComposerNode>(node => {
        if (node.type === "text") return [node];
        const chip = node.chip;
        if (chip.kind === "mode" || chip.kind === "skill" || chip.kind === "agent") return [];
        if (chip.atom?.type === "mention" && (chip.atom.category === "vcs" || chip.atom.category === "mcp" || chip.atom.category === "ssh")) return [];
        if (!chip.path) return [node];
        if (chip.kind === "image" && chip.image) {
          const { path: _path, atom: _atom, sessionRef: _sessionRef, ...image } = chip;
          return [{ type: "chip", chip: image }];
        }
        const path = toAbsolute(chip.path);
        if (chip.kind === "video" && isSystemFilePath(path)) return [{ type: "chip", chip: { id: chip.id, kind: "file", label: fileLabel(path), path } }];
        return path === chip.path ? [node] : [{ type: "chip", chip: { ...chip, path } }];
      });
      if (nodes.length !== draft.doc.nodes.length || nodes.some((node, index) => node !== draft.doc.nodes[index])) {
        editor?.setSnapshot(snapshotFromDoc({ nodes }), { preserveFocus: true });
      }
    }
    onChangeSessionKind?.(kind);
  };
  const secretsSessionId = pureChat ? composerOwner : snapshot?.sessionId;
  const secrets = useMemo(() => !preview && runtimeConnected && executionMatches && secretsSessionId
    ? { client, sessionId: secretsSessionId } : null, [preview, runtimeConnected, executionMatches, secretsSessionId, client]);
  const addressee = !pureChat && composerAgentAddress(draft, preview ? PREVIEW_COMPOSER_AGENTS : snapshot?.agents ?? []);
  const showRoute = runningSend.target && !addressee && !mode && !draft.doc.literal &&
    planComposerSend(draft, slashCatalog, zh, draftCanStart).kind === "prompt";
  const sendLabel = addressee ? (zh ? `发送给 ${addressee.label}` : `Send to ${addressee.label}`)
    : showRoute ? runningSend.label : btwMode ? "BTW" : skipAsk ? skipLabel : t("composer.send");
  const stopTurn = async (withdrawIfUnanswered = false) => {
    if (preview || busy || !abortAllowed || !snapshot) return;
    const assistant = convo.engine.getSnapshot().rows.findLast(row => row.type === "assistant");
    const stoppedTurnId = assistant?.turnOpen === true ? assistant.turnId : undefined;
    const promptId = withdrawIfUnanswered && snapshot.sessionCapabilities?.withdrawablePromptId;
    const sessionId = snapshot.sessionId;
    setBusy(true);
    try {
      const handle = await client.command("core.abort", promptId ? { withdraw: { sessionId, promptId } } : {});
      const outcome = await waitReceipt<CommandResultMap["core.abort"]>(client, handle.requestId);
      const active = sessionCurrent() && persistenceOwnerRef.current === persistenceOwner;
      if (active) {
        if (stoppedTurnId !== undefined) convo.engine.settleOpenTurns(stoppedTurnId);
        setAbortGeneration(generation => generation + 1);
        setComposerError(undefined);
      }
      if (!outcome || !("withdrawn" in outcome)) return;
      const restored = snapshotFromEditorFill(editorFillFromOutcome(outcome.withdrawn), sessionId, zhRef.current);
      if (!active) {
        // The reply can arrive after the operator switched documents. Never replace the new document's draft.
        if (persistenceOwner) draftBook.set(persistenceOwner, mergeWithdrawnPrompt(restored, draftBook.get(persistenceOwner) ?? emptySnapshot()));
        return;
      }
      replaceDraft(mergeWithdrawnPrompt(restored, takeComposerSnapshot()));
      composerInputRef.current?.focus();
      await sessionWait(() => convo.engine.reload());
      onTreeChanged?.();
    } catch (cause) {
      if (sessionCurrent()) setComposerError(hostErrorMessage(cause, zhRef.current ? "停止失败" : "Could not stop the turn"));
    } finally {
      if (sessionCurrent()) setBusy(false);
    }
  };
  const controlDelivery = async (id: string, action: Parameters<typeof outbox.control>[1] | "stop") => {
    try {
      const current = deliveries.find(item => item.entry.id === id)?.entry;
      const result = action === "stop" ? current : await outbox.control(id, action);
      if (result?.phase === "removed") {
        convo.dropPending(id);
        setPendingRows(rows => rows.filter(row => row.requestId !== id));
        if (!result.sessionId) setComposerSubmitted(false);
      }
      if (action === "stop" && result?.phase === "dispatching" && result.sessionId &&
          result.sessionId === composerOwner && sessionCurrent() && abortAllowed) await stopTurn();
      if (action === "cancel" && (result?.phase === "dispatching" || result?.phase === "submitted") && sessionCurrent()) {
        // The old cancel may return during a later turn. Only an explicit
        // stop on the live conversation may abort its current generation.
        setStatusToast(zh ? "消息已派发。如仍在运行，可在会话中停止生成。" : "Message dispatched. If still running, stop generation in the conversation.");
      }
      if (action === "reconcile" && result?.phase === "unknown" && sessionCurrent())
        setStatusToast(zh ? "仍无法确认送达，请核对会话记录。" : "Delivery is still uncertain. Check the conversation.");
      return result?.phase === "removed";
    } catch (cause) {
      setComposerError(hostErrorMessage(cause, zh ? "队列操作失败" : "Outbox action failed"));
      return false;
    }
  };
  const escapeComposer = async () => {
    if (queueEdit !== undefined) { cancelQueuedEdit(); return; }
    if (addressee) { replaceDraft(addressee.body); return; }
    if (pendingInteraction?.kind === "approval") { await sessionWait(() => respond("cancel")); return; }
    if (abortAllowed && await sessionWait(() => inputConfirmation.request("interrupt", inputPreferences["input.confirmInterrupt"] ? "confirm" : "off"))) await sessionWait(() => stopTurn(true));
  };
  const clearComposer = async () => {
    const allowed = await inputConfirmation.request("clear", inputPreferences["input.confirmClear"]);
    if (!sessionCurrent()) return;
    if (allowed) composerInputRef.current?.clear();
    composerInputRef.current?.focus();
  };

  return (
    <Runtime195Provider value={runtime195}>
    <InputPreferencesContext.Provider value={inputPreferences}>
    <DialogFiles.Provider value={fetchReferences}>
    <InternalResourceRouter.Provider value={resources}>
    <AttachmentPlayerProvider client={client} owner={owner}
      sessionId={!preview && executionMatches && can("composer.attachment.read") ? snapshot?.sessionId : undefined}>
    <ComputerLinkProvider onOpen={openComputerFrame}>
    <SelectiveCommitLauncherProvider value={{ open: () => openSelectiveCommit(), blocked: commitBlocked }}>
    <ProjectLanguages scope={associationKey(installationKey(executionTarget.id, state.bootstrap?.fileInstallationId), executionTarget.id,
      preview ? previewProjectId : !connection?.resyncRequired && executionMatches ? workspaceId : undefined, preview)}
      insensitive={executionTarget.id ? executionStatus?.platform === "win32" : !globalThis.OMP_STUDIO_WEB_ENTRY && navigator.platform.startsWith("Win")}>
    <SubagentHoverProvider scope={JSON.stringify([agentScope, viewIdentity, snapshot?.runtimeEpoch])}
      enabled={!pureChat && workbenchVisible && !sessionCreating} client={conversationClient} agents={dockAgents}
      runtimeConnected={runtimeConnected && !connection?.resyncRequired}
      {...(agentParentSessionId === undefined ? {} : { parentSessionId: agentParentSessionId as SessionId })}
      {...(snapshot?.sessionId === undefined ? {} : { liveSessionId: snapshot.sessionId })}>
      {conversationPicker.dialog}
      {remotePlanSave ? <div className="modal-backdrop" onKeyDown={event => { if (event.key === "Escape") { remotePlanSave.resolve(null); setRemotePlanSave(undefined); } }}>
        <section className="modal" role="dialog" aria-modal="true" aria-label={zh ? "保存远端计划" : "Save remote plan"}>
          <form onSubmit={event => { event.preventDefault(); remotePlanSave.resolve(remotePlanPath.trim()); setRemotePlanSave(undefined); }}>
            <h2>{zh ? "保存远端计划" : "Save remote plan"}</h2><p>{zh ? `保存到 ${executionTargetLabel(executionTarget.kind, executionTarget.name)} 的当前项目中。` : `Save to the current project on ${executionTargetLabel(executionTarget.kind, executionTarget.name)}.`}</p>
            <label>{zh ? "项目内相对路径" : "Project-relative path"}<input autoFocus required value={remotePlanPath} onChange={event => setRemotePlanPath(event.target.value)} /></label>
            <div className="ssh-dialog-actions"><button type="button" className="btn outline" onClick={() => { remotePlanSave.resolve(null); setRemotePlanSave(undefined); }}>{zh ? "取消" : "Cancel"}</button><button className="btn primary" disabled={!remotePlanPath.trim()}>{zh ? "保存并退出" : "Save & Quit"}</button></div>
          </form>
        </section>
      </div> : null}
      {!pureChat && !launchCard && (draftWorktree || !unboundDraft && !sessionCreating && deliveries.length === 0) ? <WorktreeLaunchGate key={owner + ":WorktreeLaunchGate"} client={client} visible={state.route === "workbench" && hostWritable} onGateChange={changeWorktreeGate}
        {...(draftWorktree && "onChoice" in draftWorktree ? draftWorktree : {
          context: { sessionId: snapshot?.sessionId, available: hostWritable && runtimeConnected && executionMatches && !connection?.resyncRequired, capabilities },
          onOpenWorkspace: onOpenWorktree,
        })} /> : null}
      <div className={`workbench${!mdi && sideOpen ? " split-right" : ""}`} id="workbench">
        <div ref={setReadingColumn} className={`convo-wrap${surfaceWelcome ? " is-empty" : ""}`}>
          {hasConversationView ? <>
          {contentLoading && <div className="cw-content-loading" role="status"><span className="spinner" />{zh ? "正在打开对话…" : "Opening conversation…"}</div>}
          {!state.loading && runtime?.status !== "connecting" && !freshDraft && <RuntimeLossBanner
            {...(runtime === undefined ? {} : { runtime })}
            client={client}
            preview={preview}
            placement="float"
            onOpenDiagnostics={() => onRoute("diagnostics")}
          />}
          <DockRail mode={hideNewConversationRail ? "hidden" : railMode} />
          <DockCapsules />
          <SessionModelRecovery demo={previewThreadId === "t5"} client={client} currentSessionId={snapshot?.sessionId} targetSessionId={selectedSessionId} threadId={selectedThreadId} available={runtimeConnected && !connection?.resyncRequired} capabilities={capabilities} onOpenModels={() => onRoute("model-config")} />
          <InlineBtwContext.Provider value={{ anchors: btwAnchors.filter(note => note.scope === runWindowKey), session: btwSession, openPanel: () => dock.store.dispatch({ type: "open", panel: "btw" }) }}>
          <CommandBlockProvider terminalAllowed={!pureChat} workspaceId={workspaceId} sessionId={terminalSessionId} conversationId={terminalConversationId}>
          <TranscriptContentProvider client={preview ? null : client} sessionId={conversationIdentity?.sessionId} rows={convo.rows} generation={convo.state.generation}
            live={runtimeConnected && executionMatches} visible={workbenchVisible} loadContent={convo.engine.loadContent}>
          <SubmissionContext.Provider value={{ items: deliveries, canCancel: outbox.canCancel && hostWritable, canReconcile: outbox.canReconcile,
            canStop: abortAllowed, onAction: (id, action) => { void controlDelivery(id, action); } }}>
          <ConversationPane
            usageItems={preview ? PREVIEW_USAGE_ITEMS : snapshot?.sessionCapabilities?.usageItems}
            {...(preview && previewThreadId === "t15" ? { supplement: <ContentGallerySamples /> } : Object.keys(liveTans).length > 0 ? {
              supplement: <ConversationTans tans={liveTans} actions={tanActions} demo={preview} marks={marks} disabledReason={tanDisabledReason} />,
            } : {})}
            afterActivity={<>
              <LeavingSlot value={launchCard} className="msg-leaving">{props => <WorktreeLaunchCard {...props} />}</LeavingSlot>
              {preview && previewWorktreeIntent?.mode === "create" && <PreviewWorktreeLaunch intent={previewWorktreeIntent} />}
              {(!preview || previewThreadId === PREVIEW_195_THREAD) && <div ref={setJobStripHost} style={{ display: "contents" }} />}
              <ConversationRequestStall client={client} snapshot={snapshot} sessionId={snapshot?.sessionId} preview={preview} marks={marks}
                previewThreadId={previewThreadId} available={runtimeConnected && executionMatches && !connection?.resyncRequired}
                canRetry={runtime195.has("diagnostics.request.read")}
                onOpenRequestDebug={() => dock.store.dispatch({ type: "open", panel: "request-debug" })} />
            </>}
            {...(preview && previewThreadId !== undefined ? { previewThreadId } : {})}
            runtimeTools={{ client, actions: client, sessionId: snapshot?.sessionId, enabled: preview || runtimeConnected && executionMatches && can("shell.view.read") }}
            snapshot={convo}
            liveEngine={convo.engine}
            {...(jumpToLatestSlot === undefined ? {} : { jumpToLatestSlot })}
            onLoadOlder={convo.loadOlder}
            onResync={() => { void convo.reload(); }}
            onViewSavedHistory={() => { void convo.viewSavedHistory(); }}
            onReconnectSession={() => { void reconnectCurrentSession(); }}
            reconnectingSession={reconnectingSession}
            {...(reconnectSessionDisabledReason === undefined ? {} : { reconnectSessionDisabledReason })}
            onRestore={restorePending}
            onRestoreUserMessage={restoreUserMessage}
            onBranchUserMessage={branchUserMessage}
            onForkAssistant={treeActions.forkAssistant}
            assistantForkDisabledReason={treeActions.navigating ? t("conversationTree.working") : userBranchDisabledReason}
            onNavigateBranch={treeActions.navigate}
            branchNavigateDisabledReason={treeActions.navigating ? t("conversationTree.working") : userRestoreDisabledReason}
            {...(userRestoreDisabledReason === undefined ? {} : { userRestoreDisabledReason })}
            {...(userBranchDisabledReason === undefined ? {} : { userBranchDisabledReason })}
            {...(treeActions.navigating ? { userRestoreDisabledReason: t("conversationTree.working"), userBranchDisabledReason: t("conversationTree.working") } : {})}
            scrollerRef={convoScrollerRef}
            onSurfaceWelcomeChange={setSurfaceWelcome}
            {...(!pureChat ? { onReviewChanges: (turnId: string) => openChanges({ turnId }) } : {})}
            planLink={planLink}
            compacting={compactingNow}
            {...(preview ? {} : { onRetryTurn: retryLastTurn })}
            {...(preview || retryTurnDisabledReason === undefined ? {} : { retryTurnDisabledReason })}
            onInspectSubagent={openAgentDetail}
            liveAgents={dockAgents}
            {...(activity === undefined || launchCard ? {} : { activity })}
            {...(showWelcome && !composerSubmitted && convo.state.pendingUsers.length === 0 ? { forceWelcome: true } : {})}
            {...(showWelcome ? {
              welcome: (
                <ConversationEmpty
                  client={client}
                  sessionKind={sessionKind}
                  chatAvailable={chatAvailable ?? preview}
                  ssh={executionTarget.kind === "ssh"}
                  canChangeKind={draftKindEditable && onChangeSessionKind !== undefined}
                  onChangeSessionKind={changeSessionKind}
                  onChooseAgentWorkspace={onChooseAgentWorkspace}
                  {...(welcomeWorkspaceId === undefined ? {} : { workspaceId: welcomeWorkspaceId as WorkspaceId })}
                  {...(state.model.history === undefined ? {} : { history: state.model.history })}
                  projectName={contextProjectName}
                  {...(snapshot?.isStreaming === true && snapshot.sessionId !== undefined ? { runningSessionId: snapshot.sessionId } : {})}
                  {...(pendingInteraction?.sessionId === undefined ? {} : { waitingSessionId: pendingInteraction.sessionId })}
                  {...(hiddenRecentIds === undefined ? {} : { hiddenRecentIds: hiddenRecentIds })}
                  {...(onSelectThread === undefined ? {} : { onSelectThread })}
                  {...(onSelectPreviewThread === undefined ? {} : { onSelectPreviewThread })}
                  onOpenHistory={() => onRoute("history")}
                  runtimeConnected={runtimeConnected}
                />
              ),
            } : {})}
          />
          <InlineBtwNotes itemIds={[""]} />
          </SubmissionContext.Provider>
          </TranscriptContentProvider>
          </CommandBlockProvider>
          </InlineBtwContext.Provider>
          <div className="composer-region" ref={computerApprovalRef}>
            {!pureChat ? <PtyWaitNotice client={client} available={runtimeConnected && executionMatches && !connection?.resyncRequired} sessionId={preview ? "preview-session" : snapshot?.sessionId}
              waits={preview ? previewPtyInputWaits(previewThreadId) : runtimeConnected && executionMatches && !connection?.resyncRequired ? snapshot?.ptyInputWaits : undefined}
              onReveal={(toolCallId, wait) => preview ? revealConversationTarget(convoScrollerRef.current, { toolCallId }) : revealComputerAction({ sessionId: wait.sourceSessionId ?? wait.sessionId, toolCallId, ...(wait.sourceSessionId && wait.sourceSessionId !== wait.sessionId && wait.ownerAgentId ? { agentId: wait.ownerAgentId } : {}) })} /> : null}
            {/* 真实 pending Interaction 永远优先；预览关时 Plan Review 走 snapshot；预览开才用演示 Deck。 */}
            {deckInteraction ? (
              <InteractionDeck client={client} partialAsk={partialAsk} visible={workbenchVisible}
                interaction={deckInteraction}
                externalResolution={externalApprovalResolution}
                onRespond={respondInDeck}
                onRefresh={refreshInteraction}
                readForm={readForm}
                disabled={interactionDisabled}
                {...(askDeckLeaving ? { leaving: true } : {})}
              />
            ) : planReview ? (
              <PlanReviewDeck key={planExecution.details?.reviewId ?? snapshot?.sessionId}
                options={planExecution.details?.options}
                onSaveMarkdown={navigation.complete && !preview && snapshot?.sessionId && planExecution.details?.reviewId && can("mode.plan.review.save")
                  ? async markdown => {
                    const saved = await run("mode.plan.review.save", { sessionId: snapshot.sessionId, reviewId: planExecution.details!.reviewId!, markdown }, true);
                    if (saved) navigation.saved(markdown);
                    return saved;
                  } : undefined}
                executionControl={nativePlanEnabled ? <PlanExecutionPicker details={planExecution.details} role={planExecution.role} onChange={planExecution.setRole} loading={planExecution.loading} error={planExecution.error} disabled={planSaveBusy || !planExecution.details?.available} /> : undefined}
                title={planReview.title ?? "Plan"}
                body={navigation.reviewBody}
                expanded={planDialogOpen}
                onExpandedChange={setPlanDialogOpen}
                originRef={planDialogOriginRef}
                {...(planReviewDisabled || planSaveBusy || nativePlanEnabled && (planExecution.loading || !planExecution.details?.available) ? { disabled: true } : {})}
                onAction={respondPlanReview}
                {...(can("mode.plan.review.saveAndQuit") ? { onSaveAndQuit: savePlanAndQuit } : {})}
              />
            ) : preview && previewThreadId === "t3" ? (
              <PreviewDeck skipSignal={previewSkip}
                onCurrentKind={(kind) => {
                  setPreviewDeckKind(kind);
                  onPreviewDeckWait?.(kind ?? undefined);
                }}
                planExpanded={planDialogOpen}
                onPlanExpandedChange={setPlanDialogOpen}
                planOriginRef={planDialogOriginRef}
              />
            ) : externalApprovalResolution ? (
              <InteractionDeck
                interaction={null}
                externalResolution={externalApprovalResolution}
                onRespond={respondInDeck}
                disabled={interactionDisabled}
              />
            ) : null}
            {navigation.history ? (
              <PlanViewDialog
                {...navigation.history}
                historical
                originRef={planDialogOriginRef}
                onClose={() => setPlanDialogOpen(false)}
              />
            ) : null}
            {!pureChat && sessionCreating !== true && (taskProgress.todos.length > 0 || taskProgress.files.length > 0) ? (
              <TaskProgressDock
                todos={taskProgress.todos}
                files={taskProgress.files}
                workspaceRoot={preview ? undefined : activeWorkspace?.root}
                {...(preview ? { demo: true } : {})}
                onReview={() => openChanges({ turnId: SESSION_CHANGE_LAST_ID })}
                onOpen={(path) => openChanges({ path })}
              />
            ) : null}
            <CreateProjectDialog
              open={createProjectOpen}
              localBusy={createProjectBusy}
              localError={createProjectError}
              onClose={() => { if (!createProjectBusy) setCreateProjectOpen(false); }}
              onCreateLocal={(name) => { void sessionAction(() => createLocalProject(name)); }}
              onCreatedRemote={handleCreatedRemote}
            />
            {switchBlock ? (
              <div className="modal-backdrop create-project-backdrop" role="presentation" onMouseDown={() => { if (!switchCommitBusy) cancelSwitchBlock(); }}>
                <section className="modal create-project-modal create-branch-modal switch-block-modal" role="dialog" aria-modal="true" aria-labelledby="switchBlockTitle" onMouseDown={(event) => event.stopPropagation()}>
                  <div className="create-project-head">
                    <div>
                      <span className="create-project-kicker">SWITCH BRANCH</span>
                      <h2 id="switchBlockTitle">{t("shell.switchBlockTitle", { branch: switchBlock.branch })}</h2>
                      <p className="create-branch-sub">{t("shell.switchBlockSub")}</p>
                    </div>
                    <button type="button" className="icon-btn" aria-label={t("common.close")} disabled={switchCommitBusy} onClick={cancelSwitchBlock}><Icon name="x" /></button>
                  </div>
                  <div className="create-project-body">
                    <ul className="switch-block-files" aria-label={t("shell.switchBlockFilesAria")}>
                      {switchBlock.files.map((file) => (
                        <li key={file.path}>
                          <span className="mono">{file.path}</span>
                          {file.insertions !== undefined && file.deletions !== undefined ? (
                            <span className="ctx-diffstat mono" data-tip={t("shell.uncommitted")}>
                              <b className="ds-add">+{formatDiffCount(file.insertions)}</b>
                              <b className="ds-del">-{formatDiffCount(file.deletions)}</b>
                            </span>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                    <label className="create-project-name">
                      <span className="sr-only">{t("shell.createCommit")}</span>
                      <Icon name="commit" />
                      <input
                        autoFocus
                        value={switchCommitMessage}
                        placeholder={t("shell.switchCommitPlaceholder")}
                        maxLength={200}
                        aria-describedby="switchBlockHint"
                        onChange={(event) => setSwitchCommitMessage(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
                          if (!switchCommitBusy && switchCommitMessage.trim()) {
                            event.preventDefault();
                            void sessionAction(() => submitSwitchCommit());
                          }
                        }}
                      />
                    </label>
                    <p className="create-branch-hint" id="switchBlockHint">{t("shell.switchBlockHint", { count: switchBlock.files.length })}</p>
                    {switchCommitError ? <div className="create-project-error" role="alert"><Icon name="alert" extra="sm" />{switchCommitError}</div> : null}
                  </div>
                  <div className="create-project-foot">
                    <button type="button" className="btn outline" disabled={switchCommitBusy} onClick={cancelSwitchBlock}>{t("common.cancel")}</button>
                    <button type="button" className="btn primary" disabled={!switchCommitMessage.trim() || switchCommitBusy} onClick={() => void sessionAction(() => submitSwitchCommit())}>
                      {switchCommitBusy ? <><span className="spinner" aria-hidden="true" />{t("shell.committing")}</> : t("shell.commitAndSwitch")}
                    </button>
                  </div>
                </section>
              </div>
            ) : null}
            {/* 「回到最新」浮在托盘和输入框的右上方，独立于可滚动面板。 */}
            <div className="composer-queues">
            {jumpPill?.visible ? (
              <button
                type="button"
                className="new-content-pill composer-jump-latest"
                onClick={jumpPill.jumpToLatest}
                aria-label={zh ? "回到最新" : "Jump to latest"}
                data-tip={zh ? "回到最新" : "Jump to latest"}
              >
                <Icon name="chevron-d" />
              </button>
            ) : null}
            <ComposerTray demo={preview && marks}>
            <OutboxTray items={queuedDeliveries} canSteer={steerNowEnabled && composerRunning && !pendingInteraction}
              canCancel={outbox.canCancel && hostWritable} canReconcile={outbox.canReconcile} onControl={controlDelivery} onRetry={retryDelivery}
              onReload={id => { void outbox.load(id, zh); }} onEdit={item => {
                if (item.entry.phase === "failed" || item.entry.phase === "cancelled") returnDelivery(item);
                else void controlDelivery(item.entry.id, "cancel");
                composerInputRef.current?.focus();
              }} hasDraft={textReady} />
            {(preview ? previewThreadId : composerOwner ?? outboxDraftId) && <PendingPromptRecovery key={preview ? previewThreadId : composerOwner} book={draftBook}
              owner={preview ? previewThreadId! : composerOwner ?? outboxDraftId} commands={commands} active={new Set(queuedDeliveries.map(row => row.entry.id))}
              onDismiss={id => {
                if (deliveries.some(item => item.entry.id === id)) void controlDelivery(id, "remove");
                else draftBook.deleteDraft(id);
              }}
              previewText={preview ? previewUnconfirmedPrompt(previewThreadId, zh) : undefined} demoMark={preview && marks}
              sending={sending} hasDraft={textReady} onRestore={value => {
                if (!sessionCurrent() || (!preview && selectedTargetRef.current.selectedSessionId !== composerOwner)) return false;
                const current = takeComposerSnapshot();
                replaceDraft(snapshotIsEmpty(current) ? value : snapshotFromDoc({ nodes: [
                  ...current.doc.nodes, { type: "text", value: "\n\n" },
                  ...value.doc.nodes.map(node => node.type === "chip" ? { ...node, chip: { ...node.chip, id: createDraftId() } } : node),
                ] }));
                composerInputRef.current?.focus();
                return true;
              }} />}
            {!pureChat && hintCompression ? <HintProgressSection skills={hintCompression.skills} mcp={hintCompression.mcp} /> : null}
            <SessionNotices
              key={preview ? `notices:${previewThreadId}` : `notices:${snapshot?.sessionId}/${snapshot?.sessionCapabilities?.pendingCompaction?.id}`}
              client={client} sessionId={snapshot?.sessionId} state={executionMatches ? snapshot?.sessionCapabilities : undefined}
              canCancel={runtimeConnected && executionMatches && can("session.compaction.cancel")} showDemo={previewThreadId === "t8"}
              onPresets={() => { setModelConfigIntent({ tab: "presets" }); onRoute("model-config"); }}
            />
            {(preview || can("session.queue.get")) ? (<RuntimeQueueBar client={client} sessionId={snapshot?.sessionId} capabilities={capabilities} available={runtimeConnected && executionMatches && !connection?.resyncRequired} pending={snapshot?.pendingMessages ?? 0} running={Boolean(snapshot?.isStreaming || snapshot?.isCompacting || snapshot?.compactionMode === "handoff")} showDemo={previewThreadId === "t1"} />) : null}
            {!pureChat && (preview || can("session.schedule.list") || scheduleOpen) ? <ScheduledPromptsBar
              ref={scheduleRef}
              openRequest={scheduleOpen}
              client={client}
              sessionId={executionMatches ? snapshot?.sessionId : undefined}
              capabilities={capabilities}
              available={workbenchVisible && runtimeConnected && executionMatches && !connection?.resyncRequired}
              pending={snapshot?.scheduledPromptsCount ?? 0}
              running={Boolean(snapshot?.isStreaming || snapshot?.isCompacting || snapshot?.compactionMode === "handoff")}
              showDemo={previewThreadId === "t1"}
            /> : null}
            {preview && <MessageQueueBar
              messages={previewQueue}
              running={previewThreadId === "t1"}
              sendEnabled
              demo
              {...(queueEdit === undefined ? {} : { editingId: queueEdit.entryId })}
              onEdit={editQueuedMessage}
              onSendNow={removeQueuedMessage}
              onRemove={removeQueuedMessage}
            />}
            </ComposerTray>
            </div>
            {/* 项目 / 分支 / 执行位置 / Git 增删统计：只给还没发送过消息的新对话，贴在
                Composer 上沿。已开始的对话整条不显示——项目与分支在顶栏里，这一条
                只服务于「开新对话前先确认上下文」。 */}
            <DraftModeRegion agent={!pureChat}>{showContextStrip ? <div className="ctx-strip" role="status" aria-live="polite">
              <span className="ctx-project-wrap">
                <button
                  type="button"
                  className="ctx-item ctx-project-switch"
                  aria-haspopup="menu"
                  aria-expanded={contextProjectMenuOpen}
                  onClick={() => setContextProjectMenuOpen((open) => { if (!open) setContextBranchMenuOpen(false); return !open; })}
                  data-tip={t("shell.project")}
                >
                  <Icon name="folder-open" extra="sm" />
                  <span>{contextProjectName}</span>
                  <Icon name="chevron-d" extra="sm" />
                </button>
                {contextProjectMenuOpen ? (
                  <>
                    <button className="ctx-project-backdrop" aria-label={zh ? "关闭项目菜单" : "Close project menu"} onClick={() => setContextProjectMenuOpen(false)} />
                    <div className="menu ctx-project-menu" role="menu" aria-label={zh ? "切换项目" : "Switch project"}>
                      <label className="ctx-project-search">
                        <Icon name="search" extra="sm" />
                        <span className="sr-only">{t("shell.searchProject")}</span>
                        <input
                          autoFocus
                          value={contextProjectQuery}
                          placeholder={t("shell.searchProject")}
                          onChange={(event) => setContextProjectQuery(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Escape") setContextProjectMenuOpen(false);
                          }}
                        />
                      </label>
                      <div className="ctx-project-list">
                      {previewCreatedProject && previewCreatedProject.name.toLocaleLowerCase().includes(normalizedProjectQuery) ? (
                        <MenuItem icon="folder-open" current {...(marks ? { hint: t("common.demo") } : {})}>{previewCreatedProject.name}</MenuItem>
                      ) : null}
                      {preview ? previewProjectOptions.map((project) => (
                        <MenuItem
                          key={project.id}
                          icon={project.remote ? (project.remote.kind === "wsl" ? "layers" : "server") : "folder-open"}
                          current={!previewCreatedProject && project.id === previewProjectId}
                          hint={!previewCreatedProject && project.id === previewProjectId ? t("common.current") : project.branch}
                          onClick={() => {
                            setContextProjectMenuOpen(false);
                            setPreviewCreatedProject(null);
                            onSelectPreviewProject(project.id);
                          }}
                        >
                          <span>{project.name}</span>
                          {project.remote ? (
                            <RemoteHostPill
                              size="compact"
                              className="menu-item-remote-pill"
                              badge={buildRemoteHostBadge(
                                {
                                  id: project.remote.targetId,
                                  kind: project.remote.kind,
                                  distro: project.remote.distro,
                                  name: project.remote.name,
                                  host: project.remote.host,
                                  user: project.remote.user,
                                  port: project.remote.port,
                                  platform: project.remote.platform,
                                  arch: project.remote.arch,
                                },
                                { id: project.remote.targetId, state: project.remote.state, platform: project.remote.platform, arch: project.remote.arch, message: project.remote.message },
                                zh,
                                { isPreview: true },
                              )}
                            />
                          ) : null}
                        </MenuItem>
                      )) : unifiedProjectOptions && onOpenUnifiedProject ? unifiedProjectOptions.map((item) => (
                        <MenuItem
                          key={item.key}
                          icon={item.targetKind === "ssh" ? "server" : item.targetKind === "wsl" ? "layers" : "folder-open"}
                          current={item.active}
                          {...(item.active ? { hint: t("common.current") } : {})}
                          onClick={() => {
                            setContextProjectMenuOpen(false);
                            onOpenUnifiedProject(item);
                          }}
                        >
                          <span>{item.name}</span>
                          {item.badge ? <RemoteHostPill badge={item.badge} size="compact" className="menu-item-remote-pill" /> : null}
                        </MenuItem>
                      )) : workspaceOptions.map((workspace) => (
                        <MenuItem
                          key={workspace.workspaceId}
                          icon="folder-open"
                          current={workspace.active}
                          {...(workspace.active ? { hint: t("common.current") } : {})}
                          onClick={() => {
                            setContextProjectMenuOpen(false);
                            onSelectProject({ id: workspace.workspaceId, name: workspace.name });
                          }}
                        >{workspace.name}</MenuItem>
                      ))}
                      {!preview && !(unifiedProjects ? unifiedProjects.length : state.model.workspaces?.workspaces.length) ? (
                        <MenuItem icon="folder-open" disabled>{t("shell.noProjects")}</MenuItem>
                      ) : null}
                      {normalizedProjectQuery && (preview ? previewProjectOptions.length === 0 && !previewCreatedProject : (unifiedProjectOptions ? unifiedProjectOptions.length === 0 : workspaceOptions.length === 0)) ? (
                        <div className="ctx-project-empty">{t("shell.noMatchingProjects")}</div>
                      ) : null}
                      </div>
                      <div className="menu-sep" />
                      <MenuItem icon="plus" onClick={openCreateProject}>{t("shell.newProject")}</MenuItem>
                      <MenuItem icon="x" disabled title={t("shell.needsWorkspace")}>{t("shell.notInProject")}</MenuItem>
                    </div>
                  </>
                ) : null}
              </span>
              <WorkbenchBranchMenu
                key={previewCreatedProject?.id ?? gitScope}
                branches={workbenchBranches}
                git={realGit}
                contextHead={contextHead}
                previewBranch={preview ? (previewCreatedProject ? "main" : activePreviewProject?.branch) : undefined}
                hasProject={preview ? Boolean(previewCreatedProject || activePreviewProject) : gitWorkspaceId !== undefined}
                intent={preview ? previewWorktreeIntent : draftPreset?.worktree}
                onIntentChange={preview ? setPreviewWorktreeIntent : unboundDraft && onDraftPresetChange
                  ? worktree => onDraftPresetChange({ ...draftPreset, worktree }) : undefined}
                offline={!preview && (targetOffline || knownRuntimeLoss || connection?.phase === "closed" || !!connection?.resyncRequired)}
                starting={!!sessionCreating || sending || worktreeGated}
                onOpen={() => {
                  setContextProjectMenuOpen(false);
                  if (gitWorkspaceId) requestBranchDetails(gitWorkspaceId);
                }}
                onOpenGit={onOpenGit}
              />
              <ExecutionTargetPicker onOpen={() => { setContextProjectMenuOpen(false); setContextBranchMenuOpen(false); }} otherMenuOpen={contextProjectMenuOpen || contextBranchMenuOpen} />
              {branchNotice ? (
                <span className={`ctx-item ctx-notice-${branchNotice.tone}`} role="status">
                  <Icon name={branchNotice.tone === "ok" ? "check" : "alert"} extra="sm" />
                  <span>{branchNotice.text}</span>
                </span>
              ) : null}
              <button
                type="button"
                className="ctx-item ctx-git-summary muted"
                data-tip={t("git.uncommitted")}
                aria-label={t("shell.uncommittedChanges")}
                aria-controls="dock-tab-git"
                onClick={onOpenGit}
              >
                <Icon name="commit" extra="sm" />
                {preview ? (
                  previewCreatedProject ? (
                    <span className="ctx-diffstat mono"><b className="ds-add">+0</b><b className="ds-del">-0</b></span>
                  ) : (
                    <span className="ctx-diffstat mono"><b className="ds-add">+{formatDiffCount(activePreviewProject?.insertions ?? 0)}</b><b className="ds-del">-{formatDiffCount(activePreviewProject?.deletions ?? 0)}</b></span>
                  )
                ) : contextHead?.isRepository && contextStats?.insertions !== undefined && contextStats.deletions !== undefined ? (
                  <span className="ctx-diffstat mono"><b className="ds-add">+{formatDiffCount(contextStats.insertions)}</b><b className="ds-del">-{formatDiffCount(contextStats.deletions)}</b></span>
                ) : (
                  <span>—</span>
                )}
              </button>
            </div> : null}</DraftModeRegion>
            <div ref={composerBoxRef} className={`composer${btwMode ? " btw-mode" : ""}${composerRunning ? ` running ${composerExpanded ? "expanded" : "compact"}` : ""}`} id="composer">
              {addressee ? <ComposerRecipient label={addressee.label} agent={addressee.agent} onRemove={() => replaceDraft(addressee.body)} /> : null}
              {execution ? <div className="composer-mode-hint" data-mode={execution.kind} role="status">
                <span className="composer-mode-badge"><Icon name="terminal" extra="sm" />{execution.kind === "bash" ? "Bash" : "Python"}</span>
                <span className="composer-mode-text">{executing ? (zh ? "等待确认或执行中…" : "Awaiting confirmation or running…")
                  : !execution.body && execution.kind === "python" ? (zh ? "在 $ 后输入空格和 Python 代码" : "Type a space and Python code after $")
                  : execution.prefix.length === 2 ? (zh ? "确认后执行 · 不加入模型上下文" : "Confirm to run · excluded from model context")
                  : (zh ? "确认后执行 · 结果加入模型上下文" : "Confirm to run · result included in model context")}</span>
                <span className="composer-mode-key">{zh ? "行首退格退出" : "Backspace at start to exit"}</span>
              </div> : btwMode ? <div className="composer-mode-hint" data-mode="btw">
                <span className="composer-mode-badge"><Icon name="sparkles" extra="sm" />BTW</span>
                <span className="composer-mode-text">{zh ? "旁路提问 · 不打断当前对话" : "Side question · the main chat keeps going"}</span>
                <span className="composer-mode-key">{zh ? "删除开头的 ? 退出" : "Remove the leading ? to exit"}</span>
              </div>
                : showRoute && (composerExpanded || textReady) ? <RunningSendPicker route={runningSend} focus={() => composerInputRef.current?.focus()} />
                : skipAsk && <div className="composer-mode-hint" data-mode="skip" data-ready={textReady || undefined}>
                <span className="composer-mode-badge"><Icon name="arrow-r" extra="sm" />{textReady ? skipLabel : (zh ? "提问等待中" : "Question waiting")}</span>
                <span className="composer-mode-text">{textReady
                  ? (zh ? "发送后跳过当前提问，已填写的答案会一并带回" : "Sending skips the question and returns the answers you filled in")
                  : (zh ? "在这里输入消息即可跳过当前提问" : "Type here to skip the question and send a message instead")}</span>
              </div>}
              <LuxOrbit state={composerLightState} />
              <div className="composer-ctx" aria-label={zh ? "已引用的上下文" : "Referenced context"} role="group" />
              <label className="sr-only" htmlFor="composerInput">{zh ? "消息输入框。发送给 Runtime 的文本。" : "Message input box. Text to send to the Runtime."}</label>
              <ChipComposer
                ownerKey={owner}
                focusDestination={workbenchVisible && (!mdi || mdi.active) ? (freshDraft && !selectedSessionId ? "draft" : "history") : undefined}
                ownerDraft={composerDraftRef.current ?? draftLive.current}
                nativeMentionsAvailable={preview || can("richText.submit")}
                mentionCatalogAvailable={preview || can("composer.mentions.read")}
                {...(!preview && (!composerOwner || can("composer.audio")) ? {
                  importAudio: async (name, data, options) => {
                    const signal = options?.signal ?? new AbortController().signal;
                    const supportsAudio = (m: typeof capabilities) =>
                      !!m?.capabilities.some(row => row.id === "composer.audio" && row.grade !== "unavailable");
                    // An unbound draft can have an empty placeholder manifest until its session starts.
                    if (!composerOwner && capabilities?.capabilities.length && !supportsAudio(capabilities))
                      throw new Error(zhRef.current ? "请升级 Runtime 后再添加音频。" : "Upgrade the Runtime to attach audio.");
                    const sessionId = composerOwner ?? await sessionWait(() => prepareComposerSession(signal, true));
                    const manifest = composerOwner ? capabilities : await client.query("capabilities.get", {});
                    signal.throwIfAborted();
                    if (!supportsAudio(manifest))
                      throw new Error(zhRef.current ? "请升级 Runtime 后再添加音频。" : "Upgrade the Runtime to attach audio.");
                    return importComposerAttachment(client, sessionId, name, data, options);
                  },
                } : {})}
                {...(!preview && composerOwner && can("composer.attachment.import") ? {
                  importAttachment: (name: string, data: string, options?: { onProgress?: (percent: number) => void; signal?: AbortSignal }) =>
                    importComposerAttachment(client, composerOwner, name, data, options),
                } : {})}
                worktreeReady={preparationCard?.state.phase === "ready" && !!mdi?.document.ref.draftId
                  && mdi.document.ref.workspaceId === workspaceId && mdi.document.ref.sessionId === composerOwner}
                importPaste={!preview && !pureChat && promptChannelReady && runtime?.classification !== "limited-system" &&
                  (can("composer.attachment.import") || (canPrepareSession && !capabilities?.capabilities.length)) ? async (name, data, options) => {
                    const signal = options?.signal ?? new AbortController().signal;
                    const active = runtimeConnected && executionMatches ? composerOwner : undefined;
                    const sessionId = active ?? await sessionWait(() => prepareComposerSession(signal, true));
                    if (!active) {
                      const manifest = await sessionWait(() => client.query("capabilities.get", {}));
                      if (!manifest.capabilities.some(row => row.id === "composer.attachment.import" && row.grade !== "unavailable"))
                        throw new Error(zhRef.current ? "请升级 Runtime 后再保存会话文件。" : "Upgrade the Runtime to save session files.");
                    }
                    signal.throwIfAborted();
                    if (!sessionCurrent() || differentLiveSession(sessionId)) throw new DOMException("Session changed", "AbortError");
                    options?.onProgress?.(0);
                    return importComposerAttachment(client, sessionId, name, data, options);
                  } : null}
                secrets={secrets}
                {...(!pureChat || composerOwner ? {
                  prepareSecrets: async (signal = new AbortController().signal) => ({ client, sessionId: await sessionWait(() => prepareComposerSession(signal, true)) }),
                } : {})}
                prediction={{client,sessionId:snapshot?.sessionId,available:runtimeConnected&&executionMatches&&can("prediction.prepare"),nextMessageAvailable:can("composer.predictions")}}
                ref={composerInputRef}
                id="composerInput"
                dropTarget={{ documentId: mdi?.document.id, sessionId: mdi?.document.ref.sessionId ?? (preview && previewThreadId ? previewSessionId(previewThreadId) : selectedSessionId), fileScope: { targetId: preview ? null : executionTarget.id, workspaceId: preview ? previewProjectId : workspaceId } }}
                onCapsuleDrag={(event, chip, target) => dragComposerCapsule(event, chip, target, { store: mdi?.store, zh, openFile: (path, rect, onOpened) => {
                  const fileWorkspace = preview ? previewProjectId : workspaceId;
                  openFileInViewer({ path, rect, ...(fileWorkspace === undefined ? {} : { workspaceId: fileWorkspace }), ...(onOpened ? { onOpened } : {}) });
                } })}
                submitDisabled={!!imageWarning || worktreeGated || needsAgentWorkspace || !hostWritable}
                compact={composerRunning && !composerExpanded}
                sessionReferences
                sessionKind={sessionKind}
                placeholder={queueEdit === undefined ? t(pureChat ? "chatComposer.draftPlaceholder" : "conversation.composerPlaceholder") : t("conversation.editingQueuedMessage")}
                describedBy="composerHint"
                {...(workspaceId === undefined ? {} : { workspaceId })}
                loadMentions={fetchMentions}
                {...(!pureChat && { loadSkills: fetchSkills })}
                onDraftSkillsChange={reportDraftSkills}
                slashCatalog={slashCatalog}
                onRunCommand={runSlashCommand}
                slashIssue={slashIssue}
                catalogPending={!preview && !unboundDraft && !commandManifest}
                {...(queueEdit === undefined && !pendingInteraction && {
                  onSubmitAsText: () => void sessionAction(() => sendPrompt(true)),
                })}
                onChange={(next) => {
                  if (rejectedSlash) setRejectedSlash(undefined);
                  // Draft ownership follows the same truth as the queue: on a
                  // fresh-draft surface whose session is still being created the
                  // snapshot's session must not receive this draft.
                  notifyDraftChange(next);
                  // Keystrokes land in the live ref first; the render-visible
                  // `draft` follows only at a status boundary or a typing pause.
                  publishDraft(next, applyingDraft.current);
                }}
                onSubmit={submitComposer}
                onQueue={submitComposer}
                onFollowUp={() => {
                  const payload = takeComposerSnapshot();
                  if (payload.doc.literal || inputMode(payload.text, sessionKind) || (!pureChat && composerAgentAddress(payload, preview ? PREVIEW_COMPOSER_AGENTS : snapshot?.agents ?? []))) {
                    void sessionAction(() => sendPrompt());
                    return;
                  }
                  if (queueEdit !== undefined) {
                    commitQueuedEdit();
                    return;
                  }
                  if (followUpEnabled) void sessionAction(() => sendFollowUp());
                }}
                onEscape={() => void sessionAction(() => escapeComposer())}
                onClearRequest={() => void sessionAction(() => clearComposer())}
                approvalPending={pendingInteraction?.kind === "approval"}
                onApprove={() => { if (pendingInteraction?.kind === "approval" && pendingInteraction.approvalType !== "text-tool-calls") void sessionAction(() => respond("submit", pendingInteraction.approvalType === "configuration" ? "once" : true)); }}
                running={composerRunning}
                onFocus={() => setComposerExpanded(true)}
                onPointerDown={(event) => {
                  if (!composerRunning || composerExpanded) return;
                  event.preventDefault();
                  setComposerExpanded(true);
                  window.requestAnimationFrame(() => {
                    composerInputRef.current?.focus();
                  });
                }}
                onBlur={() => {
                  if (composerRunning && !hasStatusCapsules && !hasDraftContent) setComposerExpanded(false);
                }}
                onError={setComposerError}
              />
              <p className="sr-only" id="composerHint">{
                queueEdit !== undefined
                  ? t("composer.editingQueuedMessageHint")
                  : showRoute ? `${sendLabel} · ${runningSend.hint}`
                  : composerRunning
                    ? t("composer.runningHint", { shortcut: formatShortcut(SHORTCUTS.followUp, "hint") })
                    : pendingInteraction
                      ? t("composer.pendingInteractionHint")
                      : t("composer.idleHint", { shortcut: formatShortcut(SHORTCUTS.followUp, "hint") })
              }</p>
              {imageWarning ? (
                <div className="composer-error" role="alert">
                  <Icon name="alert" extra="sm" />
                  <span>{imageWarning}</span>
                </div>
              ) : composerError ? (
                <div className="composer-error" role="alert">
                  <Icon name="alert" extra="sm" />
                  <span>{composerError}</span>
                  <button
                    type="button"
                    className="composer-error-x"
                    aria-label={t("common.close")}
                    data-tip={t("common.close")}
                    onClick={() => setComposerError(undefined)}
                  >
                    <Icon name="x" extra="sm" />
                  </button>
                </div>
              ) : null}
              <div className="composer-bar" data-session-kind={sessionKind} data-collapse="full" ref={composerBarRef}>
                <ComposerShortcuts key={sessionKind} actions={composerActions} chat={pureChat} />
                {queueEdit !== undefined ? (
                  <span className="pill-btn queue-edit" role="status">
                    <Icon name="pencil" extra="sm" />
                    <span className="qe-label">{t("composer.editQueued")}</span>
                    <button
                      type="button"
                      className="qe-x"
                      aria-label={t("composer.cancelEditQueued")}
                      data-tip={t("composer.cancelEdit")}
                      onClick={cancelQueuedEdit}
                    >
                      <Icon name="x" extra="sm" />
                    </button>
                  </span>
                ) : null}
                {pureChat ? (
                  <ChatSystemPromptControl config={chatSystemPrompt ?? (preview ? previewChatSystemPrompt(previewThreadId, zh) : undefined)} locked={!isNewConversation || composerSubmitted || selectedSessionId !== undefined}
                    disabled={sessionCreating || sending} onChange={onChangeChatSystemPrompt} onNewChat={onNewPureChat} />
                ) : <>
                <ComposerApprovalPicker
                  preview={preview}
                  mode={approvalMode}
                  {...(approvalIndeterminate ? { indeterminate: true } : {})}
                  disabled={draftPresetEditable ? sending : approvalDisabled}
                  nextTurnOnly={approvalNextTurnOnly}
                  onInteract={() => setComposerExpanded(true)}
                  onChange={(mode) => {
                    if (preview) {
                      setPreviewApprovalMode(mode);
                      return;
                    }
                    if (draftPresetEditable) {
                      onDraftPresetChange?.({ ...draftPreset, approvalMode: mode });
                      return;
                    }
                    void sessionAction(() => (async () => {
                      const targetSessionId = selectedSessionId as SessionId | undefined;
                      const targetThreadId = selectedThreadId;
                      const needsResume =
                        targetSessionId !== undefined && snapshot?.sessionId !== targetSessionId;
                      try {
                        await sessionWait(() => ensureSelectedSessionActive(client, {
                          ...(targetSessionId === undefined ? {} : { selectedSessionId: targetSessionId }),
                          ...(targetThreadId === undefined ? {} : { selectedThreadId: targetThreadId }),
                        }));
                        const currentTarget = selectedTargetRef.current;
                        if (
                          currentTarget.selectedSessionId !== targetSessionId ||
                          currentTarget.selectedThreadId !== targetThreadId
                        ) {
                          setComposerError(t("composer.permissionSwitchConflict"));
                          return;
                        }
                        if (needsResume) {
                          await sessionWait(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
                        }
                        await sessionWait(() => run("permissions.mode.set", { mode }));
                      } catch (error) {
                        setComposerError(hostErrorMessage(error, t("composer.permissionSwitchFailed")));
                      }
                    })());
                  }}
                />
                <ComposerModePicker
                  composerActions={composerActions}
                  {...(hasSpeedControl ? { speedControl: <ComposerSpeedControl previewSelected={previewSpeed} onPreviewChange={setPreviewSpeed} client={client} sessionId={snapshot?.sessionId} modelSelector={snapshot?.model?.selector} available={runtimeConnected && executionMatches && !connection?.resyncRequired} /> } : {})}
                  preview={preview}
                  {...(executionMatches && snapshot ? { snapshot } : {})}
                  intent={turn.intent}
                  onIntent={chooseIntent}
                  can={can}
                  busy={busy}
                  disabled={approvalDisabled}
                  keyword={magicKeyword}
                  onKeywordChange={setMagicKeyword}
                  onRun={run}
                  openNonce={modeMenuNonce}
                  openToggles={modeOpenToggles}
                  onInteract={() => setComposerExpanded(true)}
                  onCapsulesChange={setModeCapsulesPresent}
                />
                </>}
                <span className="spacer" aria-hidden="true"><i className="cmp-bar-metrics" /></span>
                <ComposerModelPicker
                  onOpenModels={() => { setModelConfigIntent({ tab: "providers" }); onRoute("model-config"); }}
                  onOpenFrontier={runtime195.runtime195 ? () => {
                    setModelConfigIntent({ tab: "providers", frontier: true });
                    onRoute("model-config");
                  } : undefined}
                  preview={preview}
                  previewSpeed={previewSpeed}
                  onPreviewSpeedChange={setPreviewSpeed}
                  client={client}
                  refreshKey={`${selectedSessionId ?? ""}·${(preview ? previewThreadId : selectedThreadId) ?? ""}`}
                  {...(executionMatches && snapshot !== undefined && (!draftPresetEditable || selectedSessionId !== undefined) ? { snapshot } : {})}
                  can={can}
                  canStartSession={canPrepareModel}
                  workspaceId={workspaceId}
                  draftEditable={!preview}
                  draftPreset={turn.manual}
                  onDraftPresetChange={preset => {
                    turn.change(preset);
                    if (draftPresetEditable) onDraftPresetChange?.({ ...preset,
                      ...(draftPreset?.approvalMode && { approvalMode: draftPreset.approvalMode }),
                      ...(draftPreset?.worktree && { worktree: draftPreset.worktree }) });
                  }}
                  planSelected={turn.planSelected}
                  onPlanModel={turn.receivePlan}
                  busy={false}
                  onRun={run}
                  openNonce={modelMenuNonce}
                />
                {hasSpeedControl ? <ComposerSpeedControl
                  toolbar previewSelected={previewSpeed} onPreviewChange={setPreviewSpeed} client={client}
                  sessionId={composerOwner} modelSelector={snapshot?.model?.selector}
                  available={runtimeConnected && executionMatches && !connection?.resyncRequired} />
                  : !can("session.speed.get") ? <ServiceTierPicker client={client} sessionId={composerOwner} available={can("session.tier.get")} modelKey={JSON.stringify(snapshot?.model)} /> : null}
                <div className="cb-group">
                  <PromptHistoryButton client={client} sessionId={composerOwner ?? snapshot?.sessionId} ownSession={composerOwner !== undefined}
                    available={can("history.prompts.list") && can("history.prompts.read") && runtimeConnected && !worktreeGated}
                    canDelete={can("history.prompts.delete")} composerRef={composerInputRef} />
                  <DictationControl client={client} sessionId={composerOwner} draftId="composer" label={zh ? "工作台 / Composer" : "Workbench / Composer"} available={can("dictation.inspect") && runtimeConnected && !worktreeGated && (!pureChat || Boolean(composerOwner))} visible={workbenchVisible} composerRef={composerInputRef} ensureSession={prepareDictationSession} onSubmit={submitComposer} onSettings={() => { setSettingsIntent("voice", "dictation"); onRoute("settings"); }} onModels={() => { setModelConfigIntent({ tab: "roles", role: "dictation" }); onRoute("model-config"); }} />
                  {/* Empty drafts keep stop/continue. A populated draft uses the same route as Enter. */}
                  {composerRunning && !textReady && queueEdit === undefined ? (
                    <button
                      className="send-btn abort"
                      disabled={!abortAllowed}
                      onClick={() => void sessionAction(() => stopTurn())}
                      data-tip={t("composer.stop")}
                      aria-label={t("composer.stopRunning")}
                    >
                      <Icon name="stop" extra="sm" />
                    </button>
                  ) : continueSlot ? (
                    <button
                      className="send-btn"
                      disabled={!continueEnabled}
                      onClick={continueTurn}
                      data-tip={continueEnabled ? [t("composer.continueTurnAria"), inputPreferences["input.continueShortcuts"]?.join(" / ")].filter(Boolean).join(" · ") : retryTurnDisabledReason ?? t("composer.continueUnavailable")}
                      aria-label={t("composer.continueTurnAria")}
                    >
                      <Icon name="play" extra="sm" />
                    </button>
                  ) : (
                    <button
                      className="send-btn"
                      disabled={!!imageWarning || !hostWritable || worktreeGated || needsAgentWorkspace || (execution ? !execution.body || executing || !!queueEdit || composerRunning || !!pendingInteraction : queueEdit === undefined && !((btwMode || skipAsk) && textReady || promptEnabled || slashExecuteReady || (preview && running)))}
                      onClick={() => { setComposerExpanded(true); submitComposer(); }}
                      data-tip={queueEdit !== undefined ? t("composer.commitQueue") : showRoute || addressee || btwMode || skipAsk ? sendLabel
                        : composerRunning ? t("composer.enqueue") : pendingInteraction ? t("composer.resolvePendingFirst") : t("composer.send")}
                      aria-label={execution ? (zh ? "确认并执行" : "Confirm and run") : queueEdit !== undefined ? t("composer.commitQueueAria") : sendLabel}
                    >
                      <Icon name="arrow-u" extra="sm" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
          </> : null}
          <SharedSurface region="bottomReveal"><button
            ref={setBottomReveal}
            className="icon-btn small bp-reveal"
            data-tip={bottomVisible ? t("shell.collapseBottomBar") : t("shell.expandBottomBar")}
            aria-label={bottomVisible ? t("shell.collapseBottomBar") : t("shell.expandBottomBar")}
            aria-expanded={bottomVisible}
            aria-controls="bottomPanel"
            data-dock-entry="bottom"
            onClick={() => onBottomVisibleChange(toggleBottomBarVisible({ visible: bottomVisible, open: bottomOpen }).visible)}
          >
            <Icon name="panel-bottom" extra="sm" />
          </button></SharedSurface>
        </div>
        <SharedSurface region="right">
        <aside className={`side-panel${sideOpen ? " open" : ""}`} id="sidePanel" inert={!sideOpen} aria-label={t("shell.rightPanel")}>
          <div ref={panelResizerRef} className="sp-resizer" id="spResizer" role="separator" tabIndex={0} aria-orientation="vertical" aria-label={t("shell.adjustPanelWidth")} aria-valuenow={panelWidth} onPointerDown={onPanelResizePointerDown} onKeyDown={onPanelResizeKeyDown} onDoubleClick={() => onResizePanel(SIDE_PANEL_LIMITS.initial)} />
          <DockGroupRegion region="right" visible={sideOpen} />
        </aside>
        </SharedSurface>
      </div>
      <SharedSurface region="bottom">
      <BottomPanelChrome
        visible={bottomVisible}
        expanded={bottomOpen}
        resizing={bottomResizing}
        height={bottomHeight}
        onResizePointerDown={onBottomResizePointerDown}
        onResizeDoubleClick={() => { onBottomOpenChange(true); onResizeBottom(BOTTOM_PANEL_LIMITS.initial); }}
        onResizeKeyDown={onBottomResizeKeyDown}
      />
      </SharedSurface>
      <DockKeyboard />
      {!pureChat ? <>
      <AgentsDock agents={dockAgents} ready={preview || rosterAgents !== undefined} source={agentRosterSource} scope={agentScope}
        openedIds={openedAgentIds} {...(inspectTarget === null ? {} : { selectedId: inspectTarget.agentId })}
        onMain={goMainAgent} onOpenRoster={openRosterAgent} links={agentDeckLinks}
        commandContext={{ client, capabilities, preview, viewingLive: preview || agentRosterSource === "live", online: runtimeConnected && !connection?.resyncRequired, sessionId: snapshot?.sessionId }} />
      <ChangesDockMeter rows={convo.rows} />
      <BackgroundTasksDock stripHost={jobStripHost} onStatus={setStatusToast} client={client} snapshot={snapshot} sessionId={selectedSessionId ?? snapshot?.sessionId}
        workspaceName={activeWorkspace?.name}
        scopeKey={`${executionTarget.id ?? "local"}:${workspaceId ?? ""}:${selectedSessionId ?? snapshot?.sessionId ?? ""}:${connection?.runtimeEpoch ?? ""}:${preview ? previewThreadId ?? "preview" : "real"}`}
        available={runtimeConnected && executionMatches && !connection?.resyncRequired && !sessionCreating}
        jobsReady={preview || (executionMatches && !!snapshot)} workbenchVisible={workbenchVisible && !hideNewConversationRail}
        canListServices={can("services.list")} canStopServices={can("services.stop")} canCancelJobs={can("job.cancel")} />
      </> : null}
      <ContextDockPanel chat={pureChat} client={client} viewedSessionId={selectedSessionId as SessionId | undefined} liveSessionId={snapshot?.sessionId}
        liveTelemetry={state.clientState?.entities.telemetry ?? undefined} refreshToken={telemetryRefreshToken}
        viewedThreadId={selectedThreadId} previewSessionId={previewThreadId}
        compactionAvailable={runtimeConnected && !connection?.resyncRequired && !sessionCreating && (executionMatches || selectedSessionId !== undefined) && can("session.compaction.get") && can("session.compaction.set")}
        compactionRefreshKey={`${snapshot?.model?.selector ?? ""}:${connection?.runtimeEpoch ?? ""}`}
        onOpenDetails={openContextInspector} onCompact={onCompactThread} compacting={compactingNow}
        queueInstead={snapshot?.isStreaming === true && can("session.compaction.enqueue")}
        compactDisabled={!runtimeConnected || !snapshot || connection?.resyncRequired === true || snapshot.isStreaming && !can("session.compaction.enqueue") || sessionCreating === true} />
      {!pureChat ? <>
      <GitWorkbenchPanels capabilities={capabilities} gitScope={gitScope} client={client} gitSharedWorkspaceId={gitSharedWorkspaceId} composerOwner={composerOwner} activeWorkspace={activeWorkspace} onOpenWorktree={onOpenWorktree} sessionId={snapshot?.sessionId} available={runtimeConnected && executionMatches && !connection?.resyncRequired} onRoute={onRoute} composerInputRef={composerInputRef} onOpenGit={onOpenGit} />
      <DisassemblerDock client={client} sessionId={snapshot?.sessionId} available={runtimeConnected && executionMatches && !connection?.resyncRequired} capabilities={capabilities} />
      </> : null}
      <PanelRegistration panels={{
        "local-files": localFilesOpened && <LocalFilesPane key={resourceScope} client={client} sessionId={resourceSessionId} available={resourceAvailable} windowed initialName={localTarget?.name} requestId={localTarget?.serial} onOpenResult={localTarget?.onOpenResult} />,
        "spill-output": spillOpened && (spillTarget
          ? <SpillReader key={spillTarget.serial} client={client} sessionId={resourceSessionId} available={resourceAvailable} initialUri={spillTarget.uri} />
          : <WorkspaceEmpty icon="console" title={zh ? "尚未选择日志" : "No log selected"}>{zh ? "点击当前对话中的日志链接，查看完整输出。" : "Open a log link in this conversation to read its full output."}</WorkspaceEmpty>),
        "context-viewer": visibility => <ContextInspector client={client} sessionId={selectedSessionId ?? snapshot?.sessionId} sessionName={viewedSessionName} sourceKey={preview ? previewThreadId : selectedSessionId} opened={contextInspectorOpened} available={runtimeConnected && executionMatches && !connection?.resyncRequired} width={visibility.width} height={visibility.height} />,
        "token-counter": <TokenCounterPane key={String(preview)} client={client} />,
        commit: visibility => <SelectiveCommitPane client={client} sessionId={snapshot?.sessionId} runtimeEpoch={connection?.runtimeEpoch ?? undefined}
          available={runtimeConnected && executionMatches && !connection?.resyncRequired && !sessionCreating}
          supported={can("commit.draft.prepare") && can("commit.draft.select") && can("commit.draft.preview") && can("commit.draft.execute")}
          visible={visibility.visible} intent={commitIntent}
          onOpenSettings={() => { setSettingsIntent("tasks", "commit.enabled"); onRoute("settings"); }} />,
        changes: <>{preview ? <PreviewChanges {...(changesFocus.path === undefined ? {} : { focusPath: changesFocus.path })} {...(changesFocus.turnId === undefined ? {} : { focusTurnId: changesFocus.turnId })} focusKey={changesFocus.key} /> : <SessionChanges rows={convo.rows} {...(changesFocus.path === undefined ? {} : { focusPath: changesFocus.path })} {...(changesFocus.turnId === undefined ? {} : { focusTurnId: changesFocus.turnId })} focusKey={changesFocus.key} />}</>,
        environment: <EnvironmentDockCard {...(preview
          ? previewEnvironmentCard(activePreviewProject === undefined ? undefined : { name: activePreviewProject.name, root: activePreviewProject.path })
          : {
              target: { remote: executionTarget.id !== null, kind: executionTarget.kind, ...(executionTarget.id === null ? {} : { name: executionTarget.name }) },
              runtimeStatus: runtime?.status ?? "unavailable",
              ...(runtime?.runtimeVersion === undefined ? {} : { version: runtime.runtimeVersion }),
              ...(activeWorkspace === undefined ? {} : { project: { name: activeWorkspace.name, ...(activeWorkspace.root === undefined ? {} : { root: activeWorkspace.root }) } }),
              repository: realGit,
            })} />,
        browser: visibility => <BrowserPane client={client} sessionId={snapshot?.sessionId} chatId={browserChatId} remote={executionTarget.id !== null} available={runtimeConnected && executionMatches && !connection?.resyncRequired} visible={visibility.visible} capabilities={capabilities} />,
        computer: visibility => <ComputerDockPane client={client} sessionId={computerSessionId} sessionName={viewedSessionName}
          scopeKey={computerScopeKey} available={runtimeConnected && executionMatches && !connection?.resyncRequired}
          visible={visibility.visible} width={visibility.width} height={visibility.height} capabilities={capabilities}
          executionTarget={{ kind: executionTarget.id === null ? "local" : "remote", id: executionTarget.id ?? "local", name: executionTarget.name }}
          frameIntent={computerFrameIntent} onRevealConversation={revealComputerAction}
          onRevealApproval={pendingInteraction ? () => { onRoute("workbench"); const deck = computerApprovalRef.current?.querySelector<HTMLElement>(".deck"); deck?.scrollIntoView({ block: "nearest" }); deck?.querySelector<HTMLElement>("button, input, [tabindex]")?.focus(); } : undefined}
          onOpenSettings={() => { setSettingsIntent("tasks", "computer.enabled"); onRoute("settings"); }} />,
        "agent-detail": visibility => <AgentDetailPanel target={null} scope={agentScope} agents={dockAgents}
          visible={visibility.visible} client={client} conversationClient={conversationClient}
          runtimeConnected={runtimeConnected} canSend={can("agent.send")} canBtw={can("agent.btw.read")}
          {...(agentParentSessionId === undefined ? {} : { parentSessionId: agentParentSessionId as SessionId })}
          {...(snapshot?.sessionId === undefined ? {} : { liveSessionId: snapshot.sessionId })}
          {...(pendingInteraction?.sessionId === undefined ? {} : { pendingInteractionSessionId: pendingInteraction.sessionId })}
          {...(workspaceId === undefined ? {} : { workspaceId })} loadMentions={fetchMentions}
          onMain={() => { revealMainWindow(); onRoute("workbench"); composerInputRef.current?.focus(); }}
          onOpenHub={agentId => { setHubIntent(agentId, "chat"); onRoute("agent-hub"); }}
          onRevealSource={target => target.toolCallId === undefined ? Promise.resolve(false) : revealConversationTarget(convoScrollerRef.current, { toolCallId: target.toolCallId, ...(target.itemId && { itemId: target.itemId }) })} />,
        btw: visibility => <><BtwPanel session={btwSession} onClose={() => dock.store.dispatch({ type: "hide", panels: ["btw"] })} visible={visibility.visible} {...(preview ? { demo: true, onDemoNext: onBtwDemoNext } : {})} /></>,
        terminal: visibility => <><TerminalPane workspaceId={preview ? state.bootstrap?.selected?.workspaceId : workspaceId} sessionId={terminalSessionId} conversationId={terminalConversationId} visible={visibility.visible} /></>,
        problems: <>{preview ? <div className="dock-pad"><PreviewProblems /></div> : <Deferred title={t("shell.problemsUnavailableTitle")} detail={t("shell.problemsUnavailableDetail")} />}</>,
        tests: <div className="dock-pad">{preview ? <PreviewTests /> : (
              <AgentTestsPane
                runs={testRuns}
                rerunDisabled={testRerunDisabled}
                rerunTitle={testRerunTitle}
                onRerun={(command) => { void sessionAction(() => dispatchPrompt(snapshotFromText(rerunTestPrompt(command, zh)))); }}
                onReveal={({ itemId, toolCallId }) => { void revealConversationTarget(convoScrollerRef.current, { itemId, toolCallId }); }}
              />
            )}</div>,
        output: (
          <OutputPanel
            commands={ledgerCommands}
            preview={preview}
            operator={(preview || commandManifest) ? (
              <>
                {preview ? (
                  <>
                    <section>
                      <h3 className="dock-group-label">{t("shell.operatorModes")}</h3>
                      <div className="actions">
                        <button className="btn outline" disabled={!can("mode.plan") || busy} onClick={() => void sessionAction(() => run("mode.plan.enter", {}))}>Plan</button>
                        <button className="btn outline" disabled={!can("mode.vibe") || busy} onClick={() => void sessionAction(() => run("mode.vibe.enter", {}))}>Vibe</button>
                        <button className="btn outline" disabled={!can("mode.plan") || busy} onClick={() => void sessionAction(() => run("mode.plan.exit", {}))}>Exit plan</button>
                        <button className="btn outline" disabled={!can("mode.vibe") || busy} onClick={() => void sessionAction(() => run("mode.vibe.exit", {}))}>Exit vibe</button>
                      </div>
                    </section>
                    <section>
                      <h3 className="dock-group-label">{t("shell.operatorGoalLoop")}</h3>
                      <div className="actions">
                        <button className="btn outline" disabled={!can("goal.create") || busy} onClick={() => void sessionAction(() => run("goal.create", { objective: "Continue current work" }))}>Create goal</button>
                        <button className="btn outline" disabled={!can("goal.pause") || busy} onClick={() => void sessionAction(() => run("goal.pause", {}))}>Pause goal</button>
                        <button className="btn outline" disabled={!can("goal.resume") || busy} onClick={() => void sessionAction(() => run("goal.resume", {}))}>Resume goal</button>
                        <button className="btn outline" disabled={!can("loop.enable") || busy} onClick={() => void sessionAction(() => run("loop.enable", {}))}>Start loop</button>
                        <button className="btn outline" disabled={!can("loop.pause") || busy} onClick={() => void sessionAction(() => run("loop.pause", {}))}>Pause loop</button>
                        <button className="btn outline" disabled={!can("loop.disable") || busy} onClick={() => void sessionAction(() => run("loop.disable", {}))}>Stop loop</button>
                      </div>
                    </section>
                    {runtime?.classification === "limited-system" && <p className="capability-note">Runtime is Limited. P4 mutations are disabled until the capability manifest grants them.</p>}
                  </>
                ) : null}
                {commandManifest && <OperatorCommandForm manifest={commandManifest} busy={busy} enabled={can("operator.invoke")} onInvoke={(commandId, args) => void sessionAction(() => run("operator.invoke", { commandId, ...(args === undefined ? {} : { arguments: args }) }))} />}
              </>
            ) : undefined}
          />
        ),
        logs: <OmpLogsPanel events={ledgerEvents} preview={preview} />,
        pvlogs: <>{preview ? <div className="dock-pad"><PreviewLogs /></div> : <Deferred title={t("shell.previewLogsUnavailableTitle")} detail={t("shell.previewLogsUnavailableDetail")} />}</>,
      }} />
      {!pureChat && Object.entries(agentDockLayout.agentPanels).filter(([id, descriptor]) => (descriptor.scope === agentScope || agentDockLayout.floats.some(group => group.pin && group.panels.includes(id as PanelId))) && locatePanel(agentDockLayout, id as PanelId)).map(([id, descriptor]) =>
        <DockPanel key={id} id={id as AgentPanelId}>{visibility => <AgentDetailPanel target={descriptor.target} scope={descriptor.scope} agents={descriptor.scope === agentScope ? dockAgents : []}
          contextAvailable={descriptor.scope === agentScope}
          visible={visibility.visible} client={client} conversationClient={descriptor.scope === agentScope ? conversationClient : null}
          runtimeConnected={runtimeConnected && descriptor.scope === agentScope} canSend={can("agent.send") && descriptor.scope === agentScope} canBtw={can("agent.btw.read") && descriptor.scope === agentScope}
          {...((descriptor.target.parentSessionId ?? agentParentSessionId) === undefined ? {} : { parentSessionId: (descriptor.target.parentSessionId ?? agentParentSessionId) as SessionId })}
          {...(snapshot?.sessionId === undefined ? {} : { liveSessionId: snapshot.sessionId })}
          {...(pendingInteraction?.sessionId === undefined ? {} : { pendingInteractionSessionId: pendingInteraction.sessionId })}
          {...(workspaceId === undefined ? {} : { workspaceId })} loadMentions={fetchMentions}
          viewState={agentViewBook.get(subagentViewKey(descriptor.scope, descriptor.target.agentId))}
          {...(agentBtwIntent !== null && agentBtwIntent.scope === descriptor.scope && agentBtwIntent.agentId === descriptor.target.agentId && descriptor.scope === agentScope ? { btwIntent: agentBtwIntent.serial } : {})}
          onActivate={() => dock.store.dispatch({ type: "agent-focus", panel: id as AgentPanelId })}
          {...(descriptor.scope === agentScope ? { onSwitchAgent: (agentId: string) => {
            // The new tab joins this one's group, the place the user is switching from.
            dock.store.dispatch({ type: "agent-focus", panel: id as AgentPanelId });
            openAgentFromCatalog(agentId);
          } } : {})}
          onMain={() => { revealMainWindow(); onRoute("workbench"); composerInputRef.current?.focus(); }}
          onOpenHub={agentId => { setHubIntent(agentId, "chat"); onRoute("agent-hub"); }}
          onRevealSource={target => target.toolCallId === undefined ? Promise.resolve(false) : revealConversationTarget(convoScrollerRef.current, { toolCallId: target.toolCallId, ...(target.itemId && { itemId: target.itemId }) })} />}</DockPanel>)}
      <FileDockInstances client={client} workspaceId={workspaceId ? String(workspaceId) : undefined} targetId={executionTarget.id} onSettings={() => { setSettingsIntent("maintenance", "office-preview"); onRoute("settings"); }} actions={fileViewerActions} />
      <FileBrowserDock workspaceId={workspaceId ? String(workspaceId) : undefined} targetId={executionTarget.id} targetName={executionTarget.name} actions={fileViewerActions} />
      <BrowserDockInstances client={client} sessionId={browserChatId} available={runtimeConnected && executionMatches && !connection?.resyncRequired} capabilities={capabilities} remote={!!executionTarget.id} watching={sessionStreaming} onReferences={insertBrowserReferences} />
      <ToastHost message={statusToast} icon="info" onDismiss={() => setStatusToast(null)} />
      <DiagramDockInstances />
      <TanDockInstances tans={liveTans} owner={tanSessionKey} actions={tanActions} demo={preview} marks={marks} disabledReason={tanDisabledReason}
        />
      <RequestDebugDock agentId={snapshot?.requestStall?.agentId ?? inspectTarget?.agentId} client={client} sessionId={snapshot?.sessionId} preview={preview} marks={marks} available={runtimeConnected && !connection?.resyncRequired} />
      <ToastHost message={terminalBindingError ? hostErrorMessage(terminalBindingError, zh ? "无法更新终端所属会话，原进程仍保留" : "Could not update the terminal's conversation; its process is preserved") : null} icon="terminal" onDismiss={() => setTerminalBindingError(undefined)} />
      {treeActions.dialog}
      {moveDialog ? <MoveSessionDialog client={client} sessionId={snapshot?.sessionId} initialPath={moveDialog.path} preview={preview} marks={marks}
        onClose={() => setMoveDialog(null)}
        onMoved={(cwd, silent) => { if (!silent && (!preview || marks)) setStatusToast(t("r195.move.done", { cwd })); }} /> : null}
      {handoffDialog ? <LocalHandoffDialog client={client} sessionId={snapshot?.sessionId} instructions={handoffDialog.instructions} preview={preview} marks={marks}
        onClose={() => setHandoffDialog(null)}
        onHandedOff={newSessionId => {
          setStatusToast(t("r195.handoff.done"));
          if (!preview && onBranchedSession) void sessionWait(() => onBranchedSession(newSessionId));
        }} /> : null}
      {perfDialog ? <R195Dialog wide kicker="/perf" title={t("r195.perf.title")} onClose={() => setPerfDialog(null)}>
        <PerfDiagnosticsPane client={client} sessionId={snapshot?.sessionId} initialDays={perfDialog.days} framed={false} />
      </R195Dialog> : null}
      {branchMapOpen ? <BranchMapDialog client={client} sessionId={forkSessionId} preview={preview} marks={marks} streaming={sessionStreaming}
        onClose={() => setBranchMapOpen(false)}
        initialTargetId={branchTarget} initialMode={branchMode} onExecute={treeActions.confirmRewind}
        onRewound={() => { if (preview && marks) setStatusToast(t("r195.branch.rewound")); }}
        {...(!preview && onSelectThread ? { onOpenSession: (id: string) => { setBranchMapOpen(false); void openBranchOwner(id); } } : {})} /> : null}
      {inputConfirmation.dialog}
      {inputConfirmation.repeatHint ? <ToastHost message={inputConfirmation.repeatHint} icon="info" onDismiss={inputConfirmation.dismissRepeatHint} /> : null}
    </SubagentHoverProvider>
    </ProjectLanguages>
    </SelectiveCommitLauncherProvider>
    </ComputerLinkProvider>
    </AttachmentPlayerProvider>
    </InternalResourceRouter.Provider>
    </DialogFiles.Provider>
    </InputPreferencesContext.Provider>
    </Runtime195Provider>
  );
}

const EMPTY_TANS: Readonly<Record<string, TanSessionView>> = {};
