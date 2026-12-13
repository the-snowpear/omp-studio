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
import { SpillViewer } from "../conversation/SpillLink";
import { armComposerLaunch } from "../conversation/messageMotion";
import { DisassemblerDock } from "../capabilities/DisassemblerPane";
import { useWorkbenchResizers } from "../layout/useWorkbenchResizers";
import { useWorkbenchBranches } from "../git/useWorkbenchBranches";
import { FileDockInstances } from "../files/FileDockInstances";
import { DiagramDockInstances } from "../diagrams/DiagramDockInstances";
import { TanDockInstances } from "../tan/TanDockInstances";
import { tanPanelId } from "../dock/types";
import type { TanSessionView } from "@omp-studio/studio-protocol";
import { Runtime195Provider } from "../client/Runtime195Context";
import { BranchMapDialog } from "../conversation/rewind/BranchMapDialog";
import { PerfDiagnosticsPane } from "../diagnostics/PerfDiagnosticsPane";
import { R195Dialog } from "../client/R195Dialog";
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
import { AppSelect } from "../AppSelect";
import { PlanExecutionPicker, useNativePlanReview } from "../deck/PlanExecutionPicker";
import { WorktreeLaunchGate, type DraftWorktreeChoice } from "../workspaces/SessionWorktreesPane";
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
import type { ClientInteraction, CommandRequestId, CommandName, CommandState, CommandInput, InteractionResponseValue, OperatorInvokeOutcome, PromptTextInput, SessionHistoryEntry, SessionId, ThreadId, StudioPlanSaveAndQuitResult, Unsubscribe, WorkspaceId, WorkspaceListReadModel, PromptImageInput, ContinueTurnOutcome } from "@omp-studio/client-contract";
import { CHAT_WORKSPACE_ID, isSystemFilePath } from "@omp-studio/client-contract";
import { selectComposerReceipt, selectComposerTerminal } from "@omp-studio/client";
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
import { RuntimeQueue } from "../composer/RuntimeQueue";
import { ComposerModePicker } from "../ComposerModePicker";
import { ChipComposer, type ChipComposerHandle } from "../composer/ChipComposer";
import { ChatSystemPromptControl } from "../composer/ChatSystemPromptControl";
import { dragComposerCapsule } from "../composer/capsuleDrag";
import { useOpenFile } from "../files/fileLinks";
import { composerSlashCatalog, composerSlashExecute, isChatSlashCommand, isSessionModeCommand, planComposerSend, type SlashNativeUi, type StudioSlashCommand } from "../composer/commands";
import { inputMode } from "../composer/inputMode";
import { executeSlashCommand } from "../composer/executeSlash";
import { LuxOrbit } from "../lux/LuxOrbit";
import { composerFollowUpEnabled, composerOwnerSessionId, composerOwnsLiveSnapshot, composerPromptEnabled, composerQueueEnabled, composerRunningForTarget, createComposerDispatchGate, promptTargetChanged, visibleQueuedMessages } from "../composer/dispatch";
import { beginQueueEdit, cancelQueueEdit, commitQueueEdit, parkQueueEdit, snapshotOfQueued, switchQueueEdit, type QueueEditState } from "../composer/queueEdit";
import { createLocalSessionMentionSearch, createWorkspaceFileIndex, followWorkspaceFileIndex, loadAbsoluteFileMentions, loadMentions, previewAbsoluteFileMentions, previewMentions, previewSessionMentions, workspaceDirectoryLister } from "../composer/mentions";
import { snapshotFromDoc, snapshotFromText, snapshotIsEmpty } from "../composer/serialize";
import { useComposerDraft } from "../composer/useComposerDraft";
import { flushSync } from "react-dom";
import { emptySnapshot, fileLabel, type ComposerNode, type ComposerSnapshot } from "../composer/types";
import type { FileViewerActions } from "../files/fileActions";
import { skillNamesInDoc, skillNamesInText } from "../skills/skillUsage";
import type { StudioSpeed } from "@omp-studio/studio-protocol";
import { ComposerSpeedControl } from "../composer/ComposerSpeedControl";
import { SessionModelRecovery } from "../models/SessionModelRecovery";
import { RuntimeQueueBar } from "../composer/RuntimeQueueBar";
import { ComposerTray } from "../composer/ComposerTray";
import { HintProgressSection } from "../composer/HintProgressSection";
import { ScheduledPromptsBar, type ScheduledPromptAction, type ScheduledPromptsHandle } from "../composer/ScheduledPromptsBar";
import { DraftModeRegion } from "../composer/DraftModeRegion";
import { MessageQueueBar, type QueuedMessage } from "../MessageQueueBar";
import type { MagicKeyword } from "../composerMode";
import { RuntimeLossBanner } from "../RuntimeLossBanner";
import { ToastHost } from "../ToastHost";
import { OmpLogsPanel } from "../panels/OmpLogsPanel";
import { OutputPanel } from "../panels/OutputPanel";
import type { LedgerCommandRow } from "../panels/types";
import { compactNoticeFromOutput } from "../compactNotice";
import { toggleBottomBarVisible } from "../bottomPanelChrome";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { asConversationClient } from "../conversation/conversationHost";
import { useActivityRetry, useAwaitingTurn, useRunStreaming, useRunWindow } from "../conversation/ActivityLine";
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
import { collectAgents, collectLatestPlanDocument, SESSION_CHANGE_LAST_ID, sessionTaskProgress } from "../conversation/toolMeta";
import { TaskProgressDock } from "../conversation/TaskProgressDock";
import { SessionChanges } from "../conversation/SessionChanges";
import { ChangesDockMeter } from "../conversation/ChangesDockMeter";
import { AgentTestsPane } from "../conversation/AgentTestsPane";
import { projectAgentTestRuns, rerunTestPrompt } from "../conversation/agentTestRuns";
import { revealConversationTool, revealConversationTarget } from "../conversation/conversationReveal";
import { useConversation } from "../conversation/useConversation";
import type { PendingUser } from "../conversation/conversationViewModel";
import { tailInterrupted } from "../conversation/conversationViewModel";
import { snapshotFromEditorFill, userMessageRestoreDisabledReason, type UserMessageEditorFill } from "../conversation/userMessageRestore";
import { forkSupportFromManifest, useConversationTreeActions, type ForkDestination } from "../conversation/useConversationTreeActions";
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
import { provisionalThreadTitle } from "../sidebar/provisionalThread";
import { createDraftId, sessionComposerDraftBook, type ComposerDraftRecord } from "../composer/draftStore";
import { hasPersistableDraft, localizeDraftSnapshot } from "../composer/draftSanitize";
import { type ThreadWaitKind } from "../sidebar/threadWait";
import { connectedSessionId, ensureSelectedSessionActive, type NewSessionWaitResult } from "../sessionLifecycle";
import { isNewConversationSurface, shouldShowConversationWelcome } from "../conversation/welcomeGate";
import { useGitRepository } from "../git/useGitRepository";
import { type ClientStateSource, type Route, type ViewState } from "./types";
import { type SelectedProject } from "./sessionSelection";
import { ComposerShortcuts } from "../composer/ComposerShortcuts";
import { useComposerCollisionCollapse } from "../composer/useComposerCollisionCollapse";
import { BOTTOM_PANEL_DEFAULT, BottomPanelChrome } from "./BottomPanelChrome";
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
  const command = manifest.commands.find((entry) => entry.id === selected);
  return (
    <section>
      <h3 className="dock-group-label">{t("shell.operatorCommandForm")}</h3>
      <p className="dock-group-hint">{t("shell.operatorCommandFormHint")}</p>
      <div className="dock-form-row">
        <AppSelect className="select" value={selected} onChange={(event) => setSelected(event.target.value)}>
          <option value="">{t("shell.operatorCommandSelect")}</option>
          {manifest.commands.filter((entry) => entry.presentation === "generic-form" && entry.availability === "available").map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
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

type PromptSendPhase = "starting" | "sending" | "initiating";

type OptimisticPrompt = { readonly pending: PendingUser; readonly phase: PromptSendPhase };

let nextOptimisticPromptId = 1;

const PROMPT_SEND_PHASE_LABEL: Record<PromptSendPhase, string> = {
  starting: "Starting OMP",
  sending: "Sending",
  initiating: "Initiating",
};

export function WorkbenchCanvas({ sessionKind = "agent", chatSystemPrompt, onChangeSessionKind, onChangeChatSystemPrompt, onNewPureChat, onChooseAgentWorkspace, chatAvailable, workbenchVisible, railMode, layoutOverlayDismiss, state, client, onOpenWorktree, selectedSessionId, viewedSessionName, viewedAgents, selectedThreadId, viewIdentity, previewProjectId, previewThreadId, sessionCreating, waitForNewSession, ensureNewSession, draftWorktree, draftPresetEditable = false, draftPreset, onDraftPresetChange, retryDraftPreset, onSelectProject, unifiedProjects, onOpenUnifiedProject, onCreatedRemoteProject, onSelectPreviewProject, onSelectPreviewThread, onSelectThread, onBranchedSession, onForkedSession, forkNonce, pathRequest, onPathConsumed, onTreeChanged, hiddenRecentIds, onPreviewDeckWait, sideOpen, panelWidth, onResizePanel, bottomOpen, onBottomOpenChange, bottomVisible, onBottomVisibleChange, bottomHeight, onResizeBottom, onRoute, onOpenChanges, onOpenGit, composerRef, workspaceId, onSlashUi, onDraftSkillsChange, onUsedSkillsChange, onSessionTitleMaybeChanged, onProvisionalSessionChange, onPinCompleted, btwSession, onBtwDemoNext, onBtwPreviewAsk, createProjectNonce, compactPending, onCompactThread, onCompactPending, isCompactCancelled, onViewedTelemetryRefresh, telemetryRefreshToken, composerDraft, composerDraftOwner, onComposerDraftChange, onComposerDraftPublished, onComposerDraftRestored, onComposerSubmitted, composerInsertion, onComposerInsertionApplied, fileViewerActions }: {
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
  onBranchedSession?: (sessionId: string) => Promise<boolean>;
  onForkedSession?: (destination: ForkDestination, mode: ForkOpenMode) => Promise<void>;
  forkNonce?: number;
  pathRequest?: import("./types").PathRequest | undefined;
  onPathConsumed?: () => void;
  onTreeChanged?: () => void;
  hiddenRecentIds?: ReadonlySet<string>;
  sideOpen: boolean;
  layoutOverlayDismiss?: () => void;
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
  onSlashUi: (ui: SlashNativeUi) => void;
  onDraftSkillsChange?: (names: ReadonlySet<string>) => void;
  onUsedSkillsChange?: (identityKey: string, names: ReadonlySet<string>) => void;
  onSessionTitleMaybeChanged?: () => void;
  onProvisionalSessionChange?: (state: {
    readonly sessionId?: SessionId;
    readonly workspaceId?: WorkspaceId;
    readonly visible: boolean;
    readonly title?: string;
    readonly running: boolean;
    readonly submitted: boolean;
    /** The surface stopped owning this session; its unsent draft row is removed. */
    readonly final?: boolean;
  }) => void;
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
  onComposerSubmitted?: (sessionId: string, title?: string) => void;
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
  // Optimistic clearing must not erase a prompt still waiting for Runtime acceptance.
  const pendingDraftPersistence = useOwnerRef<{ owner: string; snapshot: ComposerSnapshot } | undefined>(scope, undefined);
  const notifyDraftChange = useCallback((next: ComposerSnapshot) => {
    if (!persistDraftChanges.current) return;
    draftEdited.current = true;
    const owner = persistenceOwnerRef.current;
    if (owner !== undefined) {
      const pending = pendingDraftPersistence.current;
      onComposerDraftChange?.(owner, pending?.owner === owner && snapshotIsEmpty(next) ? pending.snapshot : next);
    }
  }, [onComposerDraftChange, draftEdited, pendingDraftPersistence]);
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
  const [submittedPrompt, setSubmittedPrompt] = useOwnerState<{ readonly sessionId?: SessionId; readonly title: string; readonly submitted?: boolean } | undefined>(scope, undefined);
  const [busy, setBusy] = useOwnerState(scope, false);

  const [planSaveBusy, setPlanSaveBusy] = useOwnerState(scope, false);
  const [remotePlanSave, setRemotePlanSave] = useOwnerState<{ resolve(path: string | null): void }>(scope);
  const remotePlanSaveRef = useOwnerRef(scope, remotePlanSave);
  remotePlanSaveRef.current = remotePlanSave;
  useLayoutEffect(() => () => remotePlanSaveRef.current?.resolve(null), [scope]);
  const [remotePlanPath, setRemotePlanPath] = useOwnerState(scope, "PLAN.md");
  const planSaveBusyRef = useOwnerRef(scope, false);
  const [sending, setSending] = useOwnerState(scope, false);
  const [optimisticPrompt, setOptimisticPrompt] = useOwnerState<OptimisticPrompt | undefined>(scope, undefined);
  const optimisticPromptRef = useOwnerRef(scope, optimisticPrompt);
  optimisticPromptRef.current = optimisticPrompt;
  const composerBarRef = useComposerCollisionCollapse();
  const dock = useDockEngine();
  const agentDockLayout = useAgentDockLayout();
  const { bottomResizing, panelResizerRef, onPanelResizePointerDown, onPanelResizeKeyDown, onBottomResizePointerDown, onBottomResizeKeyDown } = useWorkbenchResizers({ sideOpen, panelWidth, onResizePanel, bottomOpen, onBottomOpenChange, bottomHeight, onResizeBottom });
  const [composerError, setComposerError] = useOwnerState<string | undefined>(scope, undefined);
  const [statusToast, setStatusToast] = useOwnerState<string | null>(scope, null);
  const toastedStatusIds = useOwnerRef(scope, new Set<string>());
  /** 已扫过技能名的 user 行 itemId（按会话重置，跟着可见窗口裁剪）。 */
  const usedSkillScanRef = useOwnerRef<{ identityKey: string; itemIds: Set<string> }>(scope, { identityKey: "", itemIds: new Set() });
  const lastStatusToast = useOwnerRef<{ family: "fast-tier" | "prewalk-noop"; at: number } | undefined>(scope, undefined);
  const [composerSubmitted, setComposerSubmitted] = useOwnerState(scope, false);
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
  // 流式期间按 Enter 的消息先排本地队列，本轮 run 结束后由 flush effect 按序发送。
  const [queuedMessages, setQueuedMessages] = useTargetMemory<QueuedMessage[]>("composer-queue", () => []);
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
  const promptUnsub = useOwnerRef<Unsubscribe | undefined>(scope, undefined);
  const promptDispatchGate = useMemo(createComposerDispatchGate, [scope]);
  useEffect(() => () => promptUnsub.current?.(), [scope]);
  const { preview, marks } = usePreviewMode();
  const draftInteractiveReady = isDraftInteractiveReady(mdi?.document, preview, state.model.workspaces !== undefined);
  const agentViewBook = sharedSubagentViewBook;
  const contextInspectorOpened = usePanelOpened("context-viewer");
  const openContextInspector = () => dock.store.dispatch({ type: "open", panel: "context-viewer" });
  const localFilesOpened = usePanelOpened("local-files");
  const spillOpened = usePanelOpened("spill-output");
  const [spill, setSpill] = useOwnerState<{ uri: string; scope: string; serial: number }>(scope);
  const [localRequest, setLocalRequest] = useOwnerState<{ name: string; scope: string; serial: number }>(scope);
  const [planDialogOpen, setPlanDialogOpen] = useOwnerState(scope, false);
  const [rememberedPlan, setRememberedPlan] = useOwnerState<{ title: string; body: string } | undefined>(scope, undefined);
  const [selectedPlanDoc, setSelectedPlanDoc] = useOwnerState<{ title: string; body: string } | undefined>(scope, undefined);
  const planDialogOriginRef = useOwnerRef<HTMLElement | null>(scope, null);
  const partialAsk = useOwnerRef<InteractionResponseValue | undefined>(scope, undefined);
  const [previewSkip, setPreviewSkip] = useOwnerState(scope, 0);
  const [previewDeckKind, setPreviewDeckKind] = useOwnerState<"plan" | "ask" | null>(scope, null);
  const lastAskDeckRef = useOwnerRef<ClientInteraction | null>(scope, null);
  const [askDeckLeaving, setAskDeckLeaving] = useOwnerState(scope, false);
  useEffect(() => {
    setRememberedPlan(undefined);
    setSelectedPlanDoc(undefined);
    setPlanDialogOpen(false);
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
  const queuedMessagesRef = useOwnerRef(scope, queuedMessages);
  queuedMessagesRef.current = queuedMessages;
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
        const inPreview = previewQueueRef.current.some(item => item.id === editing.entryId);
        const parked = parkQueueEdit({ queue: inPreview ? previewQueueRef.current : queuedMessagesRef.current, editing, composer: draft });
        if (inPreview) setPreviewQueue([...parked.queue]); else setQueuedMessages([...parked.queue]);
        draft = parked.composer;
      }
      const handoff = draftHandoff.current;
      const handoffOwner = handoff.owner;
      if (handoffOwner && (draftEdited.current || editing !== undefined)) {
        const pending = pendingDraftPersistence.current;
        handoff.onComposerDraftChange?.(handoffOwner, pending?.owner === handoffOwner && snapshotIsEmpty(draft) ? pending.snapshot : draft);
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
    const realQueue = queuedMessagesRef.current;
    const demoQueue = previewQueueRef.current;
    const inPreview = demoQueue.some((item) => item.id === editing.entryId);
    const result = parkQueueEdit({
      queue: inPreview ? demoQueue : realQueue,
      editing,
      composer,
    });
    if (inPreview) setPreviewQueue([...result.queue]);
    else setQueuedMessages([...result.queue]);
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
      if (pendingDraftPersistence.current) return;
      if (draftEdited.current) {
        onComposerDraftChange?.(selectedSessionId, liveDraft);
        return;
      }
    }
    draftEdited.current = false;
    restoredDraftOwner.current = undefined;
    const restoredSnapshot = composerDraftRef.current ?? emptySnapshot();
    replaceDraft(restoredSnapshot, { persist: false });
    setSubmittedPrompt((current) => current !== undefined && selectedSessionId !== undefined && current.sessionId === selectedSessionId ? current : undefined);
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
  const submittedPromptTitle = submittedPrompt !== undefined
    && (
      submittedPrompt.sessionId === undefined
      || submittedPrompt.sessionId === snapshot?.sessionId
      || (selectedSessionId !== undefined && submittedPrompt.sessionId === selectedSessionId)
    )
    ? submittedPrompt.title
    : undefined;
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
      return { agentId: agent.agentId, name: agent.displayName, model: `${zh ? "模型" : "Model"}: ${presentation.model ?? presentation.modelLabel}`,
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
  const contentLoading = state.loading && !draftInteractiveReady && !cachedBodyReady;
  const [compactReloadHold, setCompactReloadHold] = useOwnerState(scope, false);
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
  /* 技能集合是内容而不是身份：草稿每换一次快照都重新 `new Set(...)` 会让
     AppShell 跟着重渲（击键 → 标题/侧栏）。只有名字真的变了才上报。 */
  const draftSkillKeyRef = useOwnerRef<string | undefined>(scope, undefined);
  useEffect(() => {
    const names = skillNamesInDoc(draft.doc);
    const key = [...names].sort().join("\u0000");
    if (draftSkillKeyRef.current === key) return;
    draftSkillKeyRef.current = key;
    onDraftSkillsChange?.(names);
  }, [scope, draft.doc, onDraftSkillsChange]);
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
  const editorBlurredByLoading = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!readingColumn) return;
    const surface = readingColumn.ownerDocument;
    if (!contentLoading) {
      const editor = editorBlurredByLoading.current;
      editorBlurredByLoading.current = null;
      if (editor && readingColumn.contains(editor) && surface.activeElement === surface.body && surface.hasFocus() && !editor.closest("[hidden], [inert]")) {
        editor.focus({ preventScroll: true });
      }
      return;
    }
    // Chromium blurs a focused editor when its loading ancestor becomes inert.
    // A subsequent user action anywhere on this surface takes precedence over resuming it.
    const cancel = () => { editorBlurredByLoading.current = null; };
    for (const event of ["pointerdown", "keydown", "focusin"]) surface.addEventListener(event, cancel, true);
    surface.defaultView?.addEventListener("blur", cancel);
    return () => {
      for (const event of ["pointerdown", "keydown", "focusin"]) surface.removeEventListener(event, cancel, true);
      surface.defaultView?.removeEventListener("blur", cancel);
    };
  }, [readingColumn, contentLoading]);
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
  const gitWorkspaceId = preview || pureChat ? undefined : activeWorkspace?.workspaceId;
  const realGit = useGitRepository(client, gitWorkspaceId);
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
  // A cold start/new session remounts the conversation engine while the prompt
  // is in flight. Re-attach the same local row to the new engine; the store
  // reconciles it immediately if the authoritative user item already arrived.
  useEffect(() => {
    const optimistic = optimisticPromptRef.current;
    if (optimistic === undefined) return;
    convoRef.current.trackPending(optimistic.pending);
  }, [scope, convo.engine, optimisticPrompt?.pending.requestId]);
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
      const ok = await sessionWait(() => submitPlanDecision("dismiss"));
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
  }, [scope, onCompactPending, submitPlanDecision]);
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
        // selectBranchedSession refreshes immediately; retain the existing delayed
        // title/history refresh path for runtimes that omit a session id.
        onSessionTitleMaybeChanged?.();
      }
      setStatusToast(planSaveAndQuitNotice(result, selected, zhRef.current));
      return true;
    } catch (error) {
      return { ok: false, error: hostErrorMessage(error, zhRef.current ? "保存计划并退出失败" : "Failed to save plan and quit") };
    } finally {
      planSaveBusyRef.current = false;
      setPlanSaveBusy(false);
    }
  }, [can, client, onBranchedSession, onSessionTitleMaybeChanged, pickPlanSaveTarget]);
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
  useEffect(() => {
    if (submittedPrompt === undefined || submittedPrompt.sessionId !== undefined || composerOwner === undefined) return;
    setSubmittedPrompt({ ...submittedPrompt, sessionId: composerOwner });
  }, [scope, composerOwner, submittedPrompt]);
  const draftBook = sessionComposerDraftBook(executionTarget.id, preview);
  const draftsHydrated = useSyncExternalStore(draftBook.subscribePresence, () => draftBook.hydrated);
  const persistenceOwner = composerDraftOwner ?? (preview ? previewThreadId : composerOwner ?? mdi?.document.id);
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
  const [worktreePending, setWorktreeGated] = useOwnerState(scope, false);
  const worktreeGated = !pureChat && worktreePending;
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
  const planReview = !pureChat && !preview && snapshot?.plan?.status === "review" ? snapshot.plan : undefined;
  const planReviewDisabled = planReviewDeckDisabled({
    resyncRequired: Boolean(connection?.resyncRequired),
    runtimeConnected,
    canRespond: can("mode.plan.review.respond"),
  });
  const liveReviewKey = pendingInteraction || planReview === undefined
    ? ""
    : `${planReview.planReference ?? ""}:${planReview.title ?? ""}:${planReview.body ?? ""}`;
  const previewPlanThread = preview === true && previewThreadId === "t3";
  const previewDeckActive = previewPlanThread && previewDeckKind !== null;
  const previewPlanActive = previewDeckActive && previewDeckKind === "plan";
  // `planReview` 是 `snapshot.plan`，每次 operator 状态更新都是新对象，所以直接
  // 依赖它会在整个评审期间每帧往 state 写一个全新对象，React 永远无法 bail out。
  // 按内容签名依赖，值真的变了才写；对象本身从 ref 读，不参与依赖比较。
  const planReviewRef = useOwnerRef(scope, planReview);
  planReviewRef.current = planReview;
  const planReviewContentKey = planReview === undefined
    ? ""
    : `${planReview.title ?? "Plan"}|${planReview.body ?? ""}`;
  useEffect(() => {
    if (planReviewContentKey === "") return;
    const current = planReviewRef.current;
    if (current === undefined) return;
    setRememberedPlan({ title: current.title ?? "Plan", body: current.body ?? "" });
  }, [scope, planReviewContentKey]);
  const previewPlanFixture = useMemo(() => {
    const item = getPreviewDeckItems(zh).find((entry) => entry.kind === "plan");
    return item?.kind === "plan" ? { title: item.title, body: item.body } : undefined;
  }, [zh]);
  const transcriptPlan = useMemo(() => collectLatestPlanDocument(convo.rows), [convo.rows]);
  const planView = preview
    ? (previewPlanThread ? previewPlanFixture : transcriptPlan)
    : planReview === undefined
      ? (selectedPlanDoc ?? rememberedPlan ?? transcriptPlan)
      : { title: planReview.title ?? "Plan", body: planReview.body ?? "" };
  useEffect(() => {
    if (liveReviewKey.length > 0) return;
    if (!previewPlanActive) setPlanDialogOpen(false);
  }, [scope, liveReviewKey, previewPlanActive]);
  const planViewRef = useOwnerRef(scope, planView);
  planViewRef.current = planView;
  const planStatus = snapshot?.plan?.status;
  const openPlanFromConversation = useCallback((origin: HTMLElement, doc?: { readonly title: string; readonly body: string }) => {
    planDialogOriginRef.current = origin;
    setSelectedPlanDoc(doc ? { title: doc.title, body: doc.body } : undefined);
    if (preview || planStatus === "review") {
      setPlanDialogOpen(true);
      return;
    }
    if (doc !== undefined) {
      setPlanDialogOpen(true);
      return;
    }
    if (planStatus === "active" || planStatus === "paused") {
      void sessionAction(() => run("mode.plan.review.open", {}));
      return;
    }
    if (planViewRef.current !== undefined) {
      setPlanDialogOpen(true);
      return;
    }
    void sessionAction(() => run("mode.plan.review.open", {}));
  }, [scope, planStatus, preview, run]);
  const previewPlanTitle = previewPlanFixture?.title ?? "Plan";
  const hasPlanReview = planReview !== undefined;
  const activePlanReviewTitle = planReview?.title;
  const planLink = useMemo(
    () => ({
      onOpen: openPlanFromConversation,
      ...(activePlanReviewTitle
        ? { title: activePlanReviewTitle }
        : previewPlanThread
          ? { title: previewPlanTitle, ...(previewPlanFixture?.body ? { body: previewPlanFixture.body } : {}) }
          : {}),
      ...(previewPlanThread ? { demo: true as const } : {}),
      ...((hasPlanReview || previewPlanThread) ? { attachEvenWithoutPropose: true as const } : {}),
    }),
    [activePlanReviewTitle, hasPlanReview, openPlanFromConversation, previewPlanFixture?.body, previewPlanThread, previewPlanTitle],
  );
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
  useEffect(() => {
    if (optimisticPrompt?.phase !== "initiating") return;
    const pendingStillVisible = convo.state.pendingUsers.some(
      (entry) => entry.requestId === optimisticPrompt.pending.requestId,
    );
    if (pendingStillVisible) return;
    // `isStreaming` flips before the first authoritative conversation item,
    // so it is too early to drop the transport phase there. Keep Initiating
    // until the optimistic user row is actually reconciled by the store.
    setOptimisticPrompt((current) => current?.pending.requestId === optimisticPrompt.pending.requestId
      ? undefined
      : current);
  }, [scope, convo.state.pendingUsers, optimisticPrompt]);
  const pendingPrompt = convo.state.pendingUsers.some((entry) => entry.status === "pending");
  const promptFailed = convo.state.pendingUsers.some((entry) => entry.status === "failed") && !pendingPrompt;
  // Bumped on an accepted `core.abort`. Both run latches need it: neither can
  // rely on a streaming falling edge that a Runtime already idle will never emit.
  const [abortGeneration, setAbortGeneration] = useOwnerState(scope, 0);
  useEffect(() => {
    setAbortGeneration(0);
  }, [scope, convo.identityKey]);
  const awaitingTurn = useAwaitingTurn({
    sending,
    pending: pendingPrompt,
    streaming: sessionStreaming,
    failed: promptFailed,
    identityKey: convo.identityKey,
    cancelGeneration: abortGeneration,
  });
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
  const running = sessionStreaming || optimisticPrompt !== undefined || (executionMatches && awaitingTurn) || retrying;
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
  // Title freezes on the first accepted prompt; later drafts never override it.
  const provisionalTitle = submittedPromptTitle ?? provisionalThreadTitle(draft.text);
  const provisionalOwner = composerOwner ?? (!preview ? mdi?.document.id as SessionId | undefined : undefined);
  const lastComposerOwnerRef = useOwnerRef<SessionId | undefined>(scope, undefined);
  useEffect(() => {
    // The surface stopped owning the previous session (session switch or new
    // chat): report it as hidden one last time. Without this final report an
    // unsent draft row stays in the sidebar forever — it has no history entry
    // and no row menu, so only a restart could remove it. Sent conversations
    // keep their row; the reconciler decides that.
    const previousOwner = lastComposerOwnerRef.current;
    lastComposerOwnerRef.current = provisionalOwner;
    if (!preview && previousOwner !== undefined && previousOwner !== provisionalOwner) {
      onProvisionalSessionChange?.({ sessionId: previousOwner, visible: false, running: false, submitted: false, final: true });
    }
    const visible = textReady || provisionalTitle !== undefined || running;
    onProvisionalSessionChange?.({
      ...(provisionalOwner === undefined ? {} : { sessionId: provisionalOwner }),
      ...(workspaceId === undefined ? {} : { workspaceId: workspaceId as WorkspaceId }),
      visible,
      ...(provisionalTitle === undefined ? {} : { title: provisionalTitle }),
      running,
      submitted: submittedPrompt?.submitted === true || sessionStreaming,
    });
  }, [scope, onProvisionalSessionChange, provisionalTitle, running, provisionalOwner, submittedPromptTitle, submittedPrompt?.submitted, sessionStreaming, textReady, workspaceId, preview]);
  useEffect(() => {
    if (preview || !snapshot || !composerOwner || executionTarget.id) return;
    conversationViewLeases.setOwnerKnown();
    const blocked = !snapshotIsEmpty(draft) || sending || optimisticPrompt !== undefined || queuedMessages.length > 0 || pendingInteraction !== null || worktreeGated;
    return blocked ? conversationViewLeases.block(Number(snapshot.runtimeEpoch), composerOwner) : undefined;
  }, [preview, snapshot?.runtimeEpoch, composerOwner, draft, sending, optimisticPrompt, queuedMessages.length, pendingInteraction, worktreeGated, executionTarget.id]);
  const abortEligible = isAbortEligible({
    executionMatches,
    streaming: sessionStreaming,
    pendingMessages: snapshot?.pendingMessages ?? 0,
    awaiting: awaitingTurn,
    retrying,
  });
  const abortAllowed = !gated && abortEligible && can("core.abort");
  const activityStatus = useMemo(
    () => (preview
      ? (previewThreadId === "t1" ? getPreviewRunActivity(zh).status : null)
      : snapshot?.pause?.paused
        ? { phase: "waiting" as const, glyph: "working" as const, label: snapshot.pause.unsettledTurns || snapshot.pause.unfinishedJobs ? (zh ? `暂停收尾 / Draining · ${snapshot.pause.unsettledTurns ?? 0} turns · ${snapshot.pause.unfinishedJobs ?? 0} jobs` : `Draining · ${snapshot.pause.unsettledTurns ?? 0} turns · ${snapshot.pause.unfinishedJobs ?? 0} jobs`) : (zh ? "已停稳 / Safely paused" : "Safely paused") }
      : optimisticPrompt !== undefined
        ? { phase: "waiting" as const, glyph: "working" as const, label: PROMPT_SEND_PHASE_LABEL[optimisticPrompt.phase] }
        : executionMatches && snapshot?.awaitingAsyncWork === true && !sessionStreaming
          ? { phase: "waiting" as const, glyph: "working" as const, label: zh ? "等待后台任务 / Waiting for background jobs" : "Waiting for background jobs" }
          : deriveActivityStatus({
          state: convo.state,
          streaming: sessionStreaming,
          pendingMessages: snapshot?.pendingMessages ?? 0,
          awaiting: executionMatches && awaitingTurn,
          zh,
          ...(activityRetry === undefined ? {} : { retry: activityRetry }),
        })),
    [activityRetry, awaitingTurn, convo.state, executionMatches, optimisticPrompt, preview, previewThreadId, sessionStreaming, snapshot?.pendingMessages, snapshot?.awaitingAsyncWork, snapshot?.pause, zh],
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
  function openLocalFiles(name = "") {
    setLocalRequest(previous => ({ name, scope: resourceScope, serial: (previous?.serial ?? 0) + 1 }));
    dock.store.dispatch({ type: "open", panel: "local-files" });
  }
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
  const { contextBranchMenuOpen, setContextBranchMenuOpen, branchListState, branchSwitchName, branchNotice, pendingBranchAction, createBranchOpen, setCreateBranchOpen, createBranchName, setCreateBranchName, createBranchBusy, createBranchError, switchBlock, switchCommitMessage, setSwitchCommitMessage, switchCommitBusy, switchCommitError, loadBranches, openCreateBranch, localBranches, remoteBranches, branchActionDeferred, requestBranchSwitch, createBranch, cancelSwitchBlock, submitSwitchCommit } = useWorkbenchBranches({ client, gitWorkspaceId, realGit, preview, running, interactionPending: pendingInteraction !== null });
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
  const targetOffline = !preview && executionTarget.id !== null && (executionStatus?.state !== "connected" || Boolean(executionStatus.operation));
  const canPrepareSession = !preview && !targetOffline && !worktreeGated && !connection?.resyncRequired
    && runtime?.classification !== "limited-system" && (!runtimeConnected || !executionMatches);
  const canPrepareModel = canPrepareSession && workspaceId !== undefined;
  const unboundDraft = !preview && selectedSessionId === undefined && Boolean(draftPresetEditable || sessionCreating);
  const draftCanStart = unboundDraft ? canPrepareSession && hostWritable && ensureNewSession !== undefined : undefined;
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
  const draftModes = unboundDraft ? new Map<string, () => void>() : undefined;
  if (draftModes && draftCanStart && !sessionCreating && !busy && !sending) {
    for (const row of slashCatalog) {
      if (isSessionModeCommand(row) && row.availability === "available") draftModes.set(row.name, () => void enterDraftMode(row));
    }
  }
  const runModelPreference = async <T extends CommandName>(name: T, input: CommandInput<T>): Promise<boolean> => {
    const expected = selectedTargetRef.current;
    let createdSessionId: SessionId | undefined;
    try {
      if (!runtimeConnected || !executionMatches) {
        const model = name === "session.model.set" ? (input as CommandInput<"session.model.set">).selector : undefined;
        if (expected.selectedSessionId === undefined) {
          ensureNewSession?.(model === undefined ? undefined : { model: { selector: model, roleId: null } });
          const ready = await sessionWait(() => waitForNewSession?.());
          if (ready && !ready.ok) throw new Error(ready.error);
          createdSessionId = ready?.sessionId;
        } else {
          await sessionWait(() => ensureSelectedSessionActive(client, {
            selectedSessionId: expected.selectedSessionId as SessionId,
            ...(expected.selectedThreadId === undefined ? {} : { selectedThreadId: expected.selectedThreadId }),
            ...(model === undefined ? {} : { model }),
          }));
        }
        const manifest = await sessionWait(() => client.query("capabilities.get", {}));
        if (!manifest.capabilities.some(entry => entry.id === name && entry.grade !== "unavailable")) {
          throw new Error(t("composer.runtimeNotExposedModelSet"));
        }
      }
      if (promptTargetChanged({ sent: expected, current: selectedTargetRef.current, createdSessionId })) {
        throw new Error(zhRef.current ? "模型选择期间已切换会话，本次选择已取消。" : "Session switched while selecting model; selection cancelled.");
      }
      return await sessionWait(() => run(name, input));
    } catch (error) {
      setComposerError(hostErrorMessage(error, zhRef.current ? "模型选择失败" : "Failed to select model"));
      return false;
    }
  };
  const promptChannelReady =
    !targetOffline &&
    !busy &&
    !worktreeGated &&
    !connection?.resyncRequired &&
    !sending &&
    sessionCreating !== true &&
    promptTargetReady &&
    (can("core.prompt") || (!!mdi && !boundSessionId && selectedSessionId !== undefined && selectedThreadId !== undefined));
  const promptEnabled = composerPromptEnabled({
    textReady,
    sending,
    running: composerRunning,
    pendingInteraction: pendingInteraction !== null,
    promptChannelReady,
    sessionCreating,
    newConversation: !preview && isNewConversation,
  });
  const slashExecuteReady = composerSlashExecute(draft, slashCatalog, zh, draftCanStart) !== undefined;
  const testRerunDisabled = !promptChannelReady || running || pendingInteraction !== null;
  const testRerunTitle = running
    ? (zh ? "进行中" : "In progress")
    : pendingInteraction !== null
      ? (zh ? "先处理询问" : "Resolve prompt first")
      : promptChannelReady
        ? (zh ? "重跑" : "Rerun")
        : (zh ? "未就绪" : "Not ready");
  // 流式期间 Enter 不再禁用：消息进本地排队栏，本轮结束后自动发送。
  // 想纠偏就在排队栏里点「插入纠偏」，走 core.steer 打断当前回合。
  const queueEnabled = composerQueueEnabled({ textReady, running: composerRunning, promptChannelReady });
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
    const sessionId = selectedTargetRef.current.selectedSessionId;
    setQueuedMessages((queue) =>
      queue.filter((entry) => visibleQueuedMessages([entry], sessionId).length === 0),
    );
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
  const openBranchOwner = async (id: string) => {
    try {
      const history = await sessionWait(() => client.query("history.list", {
        ...(workspaceId ? { workspaceId: workspaceId as WorkspaceId } : {}),
        sessionId: id as SessionId, limit: 1,
      }));
      const entry = history.entries.find(row => row.sessionId === id);
      if (!entry || entry.status === "archived") {
        setStatusToast(entry ? t("history.unarchiveFirst") : t("conversationTree.failed"));
        return;
      }
      onSelectThread?.(entry);
    } catch (error) {
      if (sessionCurrent()) setStatusToast(hostErrorMessage(error, t("conversationTree.failed")));
    }
  };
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
  const legacyImages = runtimeConnected && !!capabilities && !connection?.resyncRequired &&
    composerOwnsLiveSnapshot(composerTarget) && !can("composer.image.stage");
  const imageWarningFor = (payload: ComposerSnapshot) => payload.images.length
    ? promptImagePlan(promptInputOf(payload), !legacyImages, zh).warning : undefined;
  const imageWarning = useMemo(() => imageWarningFor(draft), [draft, legacyImages, zh, pureChat, magicKeyword]);
  const uploadSession = (expected?: string) => {
    const live = client.getState ? client.getState().entities.snapshot?.sessionId : composerOwner;
    return sessionCurrent() && (!expected || expected === live) ? live : undefined;
  };
  const differentLiveSession = (id: string | undefined) => id !== undefined && client.getState !== undefined && client.getState()?.entities.snapshot?.sessionId !== id;
  const prepareComposerSession = async (signal: AbortSignal): Promise<string> => {
    const expected = selectedTargetRef.current;
    signal.throwIfAborted();
    let readySessionId: SessionId | undefined;
    if (expected.selectedSessionId === undefined) {
      if (!snapshot || draftPresetEditable) ensureNewSession?.(draftPreset);
      const ready = await sessionWait(() => waitForNewSession?.());
      signal.throwIfAborted();
      if (ready && !ready.ok) throw new Error(ready.error);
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
    if (promptTargetChanged({ sent: expected, current: selectedTargetRef.current, createdSessionId: readySessionId })) throw new Error(zhRef.current ? "输入准备期间已切换会话" : "The session changed while preparing input");
    const id = expected.selectedSessionId ?? readySessionId ?? client.getState?.()?.entities.snapshot?.sessionId;
    if (!id) throw new Error(zhRef.current ? "没有可用于输入的会话" : "No session is ready for input");
    return id;
  };
  const prepareDictationSession = (signal: AbortSignal): Promise<string> => {
    if (executionTarget.id) return Promise.reject(new Error(zhRef.current ? "远程工作区暂不支持本机听写" : "Local dictation is unavailable for remote workspaces"));
    return prepareComposerSession(signal);
  };
  // Direct submissions own draft recovery; a queued caller requeues its own failed item.
  const dispatchPrompt = async (payload: ComposerSnapshot, options?: { readonly asFollowUp?: boolean; readonly waitForReady?: boolean; readonly clearComposer?: boolean }): Promise<boolean> => {
    const warning = imageWarningFor(payload);
    if (warning) {
      if (!options?.clearComposer) setComposerError(warning);
      return false;
    }
    const plan = planComposerSend(payload, slashCatalog, zh, draftCanStart);
    if (plan.kind === "execute" && plan.command.availability === "disabled") return unavailableSlash(plan.command);
    if (!promptDispatchGate.tryEnter()) return false;
    const pendingDraft = options?.clearComposer && plan.kind !== "execute" && persistenceOwner
      ? { owner: persistenceOwner, snapshot: payload } : undefined;
    if (pendingDraft) pendingDraftPersistence.current = pendingDraft;
    const outboundPayload = plan.kind === "execute" ? undefined : plan.kind === "prompt" ? payload : plan.snapshot;
    const hasRichAtoms = outboundPayload?.richText?.some(part => typeof part !== "string") === true;
    const hasPrompt = outboundPayload !== undefined && (outboundPayload.text.trim() !== "" || outboundPayload.images.length > 0 || hasRichAtoms);
    const commandName = options?.asFollowUp === true || plan.kind === "follow-up" ? "core.followUp" : "core.prompt";
    let cancelLaunch = () => {};
    if (options?.clearComposer) {
      // A prompt leaves the composer as a message flying to its bubble.
      // Only arm when a pending user row will actually mount (skip follow-ups and mode-only commands).
      if (plan.kind !== "execute" && hasPrompt && commandName === "core.prompt") {
        cancelLaunch = armComposerLaunch(composerBoxRef.current);
      }
      replaceDraft(emptySnapshot());
    }
    const settlePendingDraft = () => {
      if (!pendingDraft || pendingDraftPersistence.current !== pendingDraft) return;
      pendingDraftPersistence.current = undefined;
      if (persistenceOwnerRef.current === pendingDraft.owner) {
        onComposerDraftChange?.(pendingDraft.owner, takeComposerSnapshot());
      }
    };
    let awaitingReceipt = false;
    let recoveryRequestId: CommandRequestId | undefined;
    let userMessageCommitted = false;
    let stopWatchingMessage: Unsubscribe | undefined;
    let handled = false;
    let retryPayload = payload;
    let pendingMessage: PendingUser | undefined;
    let pendingEngine = convoRef.current.engine;
    let readySessionId: SessionId | undefined;
    const targetSessionId = selectedSessionId as SessionId | undefined;
    const targetThreadId = selectedThreadId;
    const targetChanged = (createdSessionId?: string) => promptTargetChanged({
      sent: { selectedSessionId, selectedThreadId }, current: selectedTargetRef.current, createdSessionId,
    });
    const restoreClearedDraft = (createdSessionId?: string) => {
      cancelLaunch();
      if (userMessageCommitted) return;
      // A failed legacy preset can adopt the session without returning its ID. The draft owner still identifies its editor.
      const sameUnboundOwner = targetSessionId === undefined && createdSessionId === undefined && persistenceOwner !== undefined;
      if (options?.clearComposer && sessionCurrent() && persistenceOwnerRef.current === persistenceOwner
        && (sameUnboundOwner || !targetChanged(createdSessionId)) && snapshotIsEmpty(takeComposerSnapshot())) {
        replaceDraft(retryPayload);
        if (recoveryRequestId) draftBook.deleteDraft(recoveryRequestId);
      }
    };
    const failPending = (error: string) => {
      if (userMessageCommitted) return;
      if (pendingMessage) {
        const failed: PendingUser = { ...pendingMessage, status: "failed", error, draft: retryPayload.text, doc: retryPayload.doc };
        // Draft adoption may already have reattached this row to a new engine, even if applying its preset failed.
        const active = convoRef.current.engine;
        const activeState = active.getSnapshot().state;
        if (active !== pendingEngine && activeState.pendingUsers.some(row => row.requestId === failed.requestId)) {
          const expectedId = readySessionId ?? targetSessionId;
          if (expectedId && activeState.identity?.sessionId !== expectedId) active.dropPending(failed.requestId);
          else { pendingEngine.dropPending(failed.requestId); pendingEngine = active; }
        }
        pendingEngine.trackPending(failed);
        setOptimisticPrompt(current => current?.pending.requestId === failed.requestId ? undefined : current);
      }
      setSubmittedPrompt(current => current?.submitted ? current : undefined);
    };
    const startingDraft = options?.waitForReady && !preview && targetSessionId === undefined &&
      (snapshot === undefined || draftPresetEditable);
    try {
      if (plan.kind === "execute") {
        if (options?.asFollowUp === true && composerRunning) {
          setComposerError(zhRef.current ? "当前回合进行中，斜杠指令请等结束后再发。" : "A turn is running; wait until it finishes before sending slash commands.");
          return false;
        }
        const prepare = async () => readySessionId = await prepareComposerSession(new AbortController().signal) as SessionId;
        handled = await sessionWait(() => runSlashCommand(plan.command, plan.args, payload.images, prepare));
        return handled;
      }
      if (outboundPayload === undefined) return false;
      if (!hasPrompt && plan.kind !== "apply-then-prompt") return false;
      // A restored conversation can outlive its worker. Keep an independent copy
      // so typing the next draft cannot overwrite an unconfirmed submission.
      if (!preview && pendingDraft && targetSessionId && hasPrompt && hasPersistableDraft(payload)) {
        recoveryRequestId = `prompt-${createDraftId()}` as CommandRequestId;
        draftBook.set(recoveryRequestId, payload, { kind: "pending-prompt", promptSessionId: targetSessionId, workspaceId });
        setSending(true);
        await sessionWait(() => draftBook.flush());
        if (promptTargetChanged({ sent: { selectedSessionId: targetSessionId, selectedThreadId: targetThreadId }, current: selectedTargetRef.current })) {
          throw new Error(zhRef.current ? "已切换会话，消息保留在原会话。" : "The session changed. Your message was kept in the original conversation.");
        }
        settlePendingDraft();
      }
      setComposerSubmitted(true);
      if (startingDraft) {
        ensureNewSession?.(draftPreset);
      }
      const acceptedPromptTitle = provisionalThreadTitle(outboundPayload.text);
      const rememberSubmittedPrompt = (sessionId: SessionId | undefined) => {
        if (acceptedPromptTitle === undefined) return;
        setSubmittedPrompt((current) =>
          current !== undefined && current.sessionId === sessionId && current.title === acceptedPromptTitle
            ? current
            : {
                ...(sessionId === undefined ? {} : { sessionId }),
                title: acceptedPromptTitle,
                submitted: current?.submitted === true && current.sessionId === sessionId,
              },
        );
      };
      // Freeze the first prompt before the first await. Clearing the composer
      // and entering the transport phases must never expose an Untitled row.
      // The fallback is the composer's own session, never a stale snapshot: on a
      // fresh-draft surface the new prompt belongs to the session being created.
      rememberSubmittedPrompt(targetSessionId ?? composerOwner);
      const resumed = targetSessionId !== undefined && snapshot?.sessionId !== targetSessionId;
      const outbound = promptInputOf(outboundPayload);
      if (hasPrompt && commandName === "core.prompt") {
        pendingMessage = {
          requestId: `optimistic:${Date.now()}:${nextOptimisticPromptId++}`,
          text: outbound.text,
          draft: payload.text,
          status: "pending",
          knownItemIds: convoRef.current.state.items.map((item) => item.itemId),
          doc: outboundPayload.doc,
        };
        const initialPhase: PromptSendPhase = sessionCreating === true || startingDraft || resumed
          ? "starting"
          : "sending";
        pendingEngine.trackPending(pendingMessage);
        setOptimisticPrompt({ pending: pendingMessage, phase: initialPhase });
      }
      const optimisticRequestId = pendingMessage?.requestId;
      setSending(true);
      if (options?.waitForReady === true && waitForNewSession !== undefined) {
        const ready = await sessionWait(() => waitForNewSession());
        if (!ready.ok) throw { code: "SESSION_CREATE_FAILED", message: ready.error };
        readySessionId = ready.sessionId;
        if (readySessionId !== undefined) {
          rememberSubmittedPrompt(readySessionId);
          await sessionWait(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
        }
      }
      if (worktreeWait.current) {
        await sessionWait(() => worktreeWait.current!.promise);
        await sessionWait(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
        const prepared = client.getState?.()?.entities.snapshot;
        if (prepared?.sessionId !== undefined && targetSessionId === undefined) {
          readySessionId = prepared.sessionId as SessionId;
          rememberSubmittedPrompt(readySessionId);
        }
      }
      await sessionWait(() => ensureSelectedSessionActive(client, {
        ...(targetSessionId === undefined ? {} : { selectedSessionId: targetSessionId }),
        ...(targetThreadId === undefined ? {} : { selectedThreadId: targetThreadId }),
      }));
      if (targetSessionId !== undefined && retryDraftPreset) await sessionWait(() => retryDraftPreset(targetSessionId));
      const preparedId = targetSessionId ?? readySessionId ?? snapshot?.sessionId;
      const checkTarget = () => {
        if (targetChanged(preparedId) || (plan.kind === "apply-then-prompt" && differentLiveSession(preparedId))) {
          throw new Error(zhRef.current ? "发送期间已切换会话，本次发送已取消。" : "The session changed while sending; send cancelled.");
        }
      };
      if (plan.kind === "apply-then-prompt") {
        const prepare = preparedId ? async () => preparedId : undefined;
        for (const step of plan.apply) {
          checkTarget();
          pendingEngine = convoRef.current.engine;
          if (await sessionWait(() => runSlashCommand(step.command, step.args, undefined, prepare))) continue;
          failPending(zhRef.current ? `未能应用 /${step.command.name}，消息未发送。` : `Could not apply /${step.command.name}; message not sent.`);
          return false;
        }
        retryPayload = plan.snapshot;
        if (!hasPrompt) { handled = true; return true; }
      }
      if (resumed) {
        await sessionWait(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
      }
      if (optimisticRequestId !== undefined) {
        setOptimisticPrompt((current) => current !== undefined && current.pending.requestId === optimisticRequestId
          ? { pending: current.pending, phase: "sending" }
          : current);
      }
      // A row action can rebind this client while the mode receipt (or a frame) is pending.
      checkTarget();
      pendingEngine = convoRef.current.engine;
      const handle = await sessionWait(() => submitPromptWithImages(client, outbound, () => {
        checkTarget();
        return uploadSession(targetSessionId ?? readySessionId);
      }, zh, input => {
        const requestId = recoveryRequestId;
        if (!requestId) return client.command(commandName, input);
        if (commandName === "core.prompt" && targetSessionId && pendingMessage) {
          // core.prompt can outlive the view for the entire assistant turn. Listen
          // before dispatch: the committed user item can beat the command handle.
          const knownIds = pendingMessage.knownItemIds;
          stopWatchingMessage = client.subscribe({ scope: "all" }, event => {
            if (event.kind !== "conversation.changed" || event.sessionId !== targetSessionId) return;
            const { update } = event;
            if (update.kind !== "conversation.message.completed" || update.item.role !== "user" || knownIds.includes(update.messageId)) return;
            const status = client.getState?.().commands[requestId]?.status;
            if (status !== "accepted" && status !== "interaction_required") return;
            userMessageCommitted = true;
            stopWatchingMessage?.();
            draftBook.deleteDraft(requestId);
          });
        }
        return client.command(commandName, input, { requestId });
      }));
      const boundSessionId = (readySessionId ?? targetSessionId ?? client.getState?.()?.entities.snapshot?.sessionId) as SessionId | undefined;
      if (boundSessionId !== undefined) rememberSubmittedPrompt(boundSessionId);
      if (optimisticRequestId !== undefined) {
        setOptimisticPrompt((current) => current !== undefined && current.pending.requestId === optimisticRequestId
          ? { pending: current.pending, phase: "initiating" }
          : current);
      }
      promptUnsub.current?.();
      awaitingReceipt = true;
      const watchReceipt = () => {
        const commands = client.getState?.()?.commands;
        if (commands === undefined) return;
        const receipt = selectComposerReceipt(commands, handle.requestId);
        if (
          receipt.phase === "pending" ||
          receipt.phase === "accepted" ||
          receipt.phase === "unknown" ||
          receipt.phase === "interaction_required"
        ) {
          return;
        }
        promptUnsub.current?.();
        promptUnsub.current = undefined;
        if (receipt.phase === "completed") {
          if (recoveryRequestId && !userMessageCommitted) draftBook.deleteDraft(recoveryRequestId);
          settlePendingDraft();
          const terminal = selectComposerTerminal(commands, handle.requestId);
          const result = terminal?.status === "completed" ? terminal.result : undefined;
          const started = result && typeof result === "object" && "started" in result ? result.started : undefined;
          if (started !== false && boundSessionId !== undefined) {
            setSubmittedPrompt(current => current ? { ...current, submitted: true } : current);
            onComposerSubmitted?.(boundSessionId, acceptedPromptTitle);
          }
          if (started === false && optimisticRequestId !== undefined) {
            convoRef.current.dropPending(optimisticRequestId);
            setOptimisticPrompt(current => current?.pending.requestId === optimisticRequestId ? undefined : current);
          }
          return;
        }
        const message = receipt.phase === "failed" ? receipt.error.message : receipt.reason;
        if (!recoveryRequestId || receipt.phase !== "outcome_unknown") restoreClearedDraft(boundSessionId);
        settlePendingDraft();
        failPending(message);
        if (!pendingMessage || userMessageCommitted) setComposerError(message);
      };
      const stopWatchingReceipt = client.onState
        ? client.onState(() => watchReceipt())
        : client.subscribe({ scope: "command", requestId: handle.requestId }, () => watchReceipt());
      promptUnsub.current = () => {
        stopWatchingMessage?.();
        stopWatchingReceipt();
      };
      watchReceipt();
      if (!preview) onSessionTitleMaybeChanged?.();
      return true;
    } catch (error) {
      const message = hostErrorMessage(error, zhRef.current ? "发送失败" : "Send failed");
      setComposerError(message);
      // Leave an uncertain send in recovery until the user has checked the conversation.
      if (recoveryRequestId && (error as { code?: string } | null)?.code === "OUTCOME_UNKNOWN") handled = true;
      failPending(message);
      if (pureChat && targetSessionId === undefined && readySessionId === undefined) setComposerSubmitted(false);
      return false;
    } finally {
      if (!pendingMessage) cancelLaunch();
      if (!awaitingReceipt) {
        stopWatchingMessage?.();
        if (!handled) restoreClearedDraft(readySessionId);
        settlePendingDraft();
      }
      promptDispatchGate.leave();
      setSending(false);
    }
  };
  const hintCompression = preview ? (previewThreadId === "t1" ? previewHintCompression : undefined) : snapshot?.hintCompression;
  const [btwAnchors, setBtwAnchors] = useOwnerState<BtwAnchor[]>(scope, []);
  const mode = inputMode(draft.text, sessionKind);
  const btwMode = mode?.kind === "btw";
  const execution = mode && mode.kind !== "btw" ? mode : undefined;
  const [executing, setExecuting] = useOwnerState(scope, false);
  const executeDraft = async (payload: ComposerSnapshot, cell: NonNullable<typeof execution>) => {
    if (executing || !cell.body || promptDispatchGate.busy) return;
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
      onSessionTitleMaybeChanged?.();
    } catch (error) {
      setComposerError(hostErrorMessage(error, zh ? "执行失败，草稿已保留。" : "Execution failed. Your draft is preserved."));
    } finally { setExecuting(false); }
  };
  const skipAsk = preview ? previewDeckActive && previewDeckKind === "ask" : pendingInteraction?.kind === "form" || pendingInteraction?.kind === "ask";
  const skipLabel = zh ? "跳过并发送" : "Skip & send";
  const sendPrompt = async () => {
    // A pending create has no queue owner yet. Keep the second draft in the
    // editor until the first dispatch completes, including same-frame Enter.
    if (needsAgentWorkspace || (promptDispatchGate.busy && !composerRunning)) return;
    if (draftBlobLoad.current && await sessionWait(() => draftBlobLoad.current) === undefined) return;
    if (await sessionWait(() => composerInputRef.current?.waitForAttachments?.()) === false) return;
    const payload = composerInputRef.current?.getSnapshot() ?? draftLive.current;
    if (imageWarningFor(payload)) return;
    if (continueEnabled && !composerRunning && !pendingInteraction && !payload.images.length && !hasStatusCapsules &&
      payload.doc.nodes.every(node => node.type === "text") && inputPreferences["input.continueShortcuts"]?.includes(payload.text.trim()) &&
      (preview || (snapshot?.sessionId && can("core.continue")))) {
      replaceDraft(emptySnapshot());
      continueTurn();
      return;
    }
    const input = inputMode(payload.text, sessionKind);
    if (input && input.kind !== "btw") return executeDraft(payload, input);
    const slash = composerSlashExecute(payload, slashCatalog, zh, draftCanStart);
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
    // Opening the file window is local UI, including while the Runtime is awaiting an answer.
    if (slash?.command.ui === "local-files") {
      replaceDraft(emptySnapshot());
      openLocalFiles(slash.args);
      return;
    }
    if (input?.kind === "btw") {
      const question = input.body;
      if (!question) return;
      if (!preview && selectedSessionId === undefined && (snapshot === undefined || draftPresetEditable)) {
        ensureNewSession?.(draftPreset);
        const ready = await sessionWait(() => waitForNewSession?.());
        if (ready?.ok === false) {
          setComposerError(ready.error);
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
      const ok = await sessionWait(() => btwSession.ask(question, true, [...payload.images], undefined, topicId => {
        setBtwAnchors(old => [...old, { topicId, question, anchorItemId, scope }]);
      }));
      if (ok && draftLive.current.text === payload.text) replaceDraft(emptySnapshot());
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
      const value = pendingInteraction.kind === "form" ? partialFormResponse(pendingInteraction) : partialAsk.current;
      if (!await sessionWait(() => respond("cancel", value))) return;
      await sessionWait(() => dispatchPrompt(payload, { asFollowUp: composerRunning, clearComposer: true }));
      return;
    }
    // OMP 18.11: typing while a tool approval waits denies that call and steers the turn.
    if (
      composerRunning &&
      pendingInteraction?.kind === "approval" &&
      steerNowEnabled &&
      !snapshotIsEmpty(payload) &&
      slash === undefined
    ) {
      void sessionAction(() => steerPastApproval(payload));
      return;
    }
    if (composerRunning && slash === undefined) {
      enqueueDraft();
      return;
    }
    const ready = composerPromptEnabled({ textReady: !snapshotIsEmpty(payload), sending, running: composerRunning, pendingInteraction: pendingInteraction !== null, promptChannelReady, sessionCreating, newConversation: !preview && isNewConversation });
    if (!ready && slash === undefined) return;
    setComposerError(undefined);
    await sessionWait(() => dispatchPrompt(payload, { waitForReady: waitForNewSession !== undefined, clearComposer: true }));
  };
  const steerPastApproval = async (payload: ComposerSnapshot) => {
    if (sending) return;
    setComposerError(undefined);
    replaceDraft(emptySnapshot());
    setSending(true);
    try {
      if (!(await sessionWait(() => respond("cancel")))) throw new Error(zhRef.current ? "拒绝审批失败 / Could not deny the approval" : "Could not deny the approval");
      const outbound = promptInputOf(payload);
      const handle = await sessionWait(() => submitPromptWithImages(client, outbound, () => uploadSession(composerOwner), zh,
        input => client.command("core.steer", input)));
      convoRef.current.trackPending({
        requestId: handle.requestId,
        text: outbound.text,
        draft: payload.text,
        status: "pending",
        knownItemIds: convoRef.current.state.items.map((item) => item.itemId),
        doc: payload.doc,
      });
      await sessionWait(() => waitReceipt(client, handle.requestId));
    } catch (error) {
      replaceDraft(payload);
      setComposerError(hostErrorMessage(error, zhRef.current ? "纠偏失败" : "Steer failed"));
    } finally {
      setSending(false);
    }
  };
  const dispatchFollowUpNow = async () => {
    if (!followUpEnabled || promptDispatchGate.busy) return;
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
  const snapshotOfEntry = (entry: QueuedMessage): ComposerSnapshot => snapshotOfQueued(entry);
  const activeQueue = (): QueuedMessage[] => (preview ? previewQueueRef.current : queuedMessagesRef.current);
  /** 排队栏当前要显示的条目（本会话的本地草稿；预览时为演示队列）。 */
  const sessionQueue = preview ? previewQueue : visibleQueuedMessages(queuedMessages, composerOwner);
  const applyQueueEditResult = (result: {
    readonly queue: readonly QueuedMessage[];
    readonly editing: QueueEditState | undefined;
    readonly composer: ComposerSnapshot;
  }) => {
    const nextQueue = [...result.queue];
    if (preview) { previewQueueRef.current = nextQueue; setPreviewQueue(nextQueue); }
    else { queuedMessagesRef.current = nextQueue; setQueuedMessages(nextQueue); }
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
  // ---- 流式期间 Enter 的本地排队栏：编辑留在原位、Composer 内改、立刻发送 / 删除；run 结束后自动 flush ----
  const enqueueDraftNow = () => {
    if (queueEditRef.current !== undefined) {
      commitQueuedEditNow();
      return;
    }
    const payload = takeComposerSnapshot();
    if (snapshotIsEmpty(payload) || imageWarningFor(payload)) return;
    if (preview) {
      previewQueueSeqRef.current += 1;
      setPreviewQueue((queue) => [...queue, queueEntryOf(payload, previewQueueSeqRef.current)]);
      replaceDraft(emptySnapshot());
      setComposerError(undefined);
      return;
    }
    if (!composerRunning) return;
    if (!can("core.followUp")) { setComposerError(zhRef.current ? "当前 Runtime 不支持消息队列，输入已保留为草稿。" : "Queue unavailable; input kept as a draft."); return; }
    void sessionAction(() => dispatchFollowUpNow());
  };
  const composerReadyActionRef = useRef({
    dispatchFollowUpNow, commitQueuedEditNow, enqueueDraftNow,
    preview, selectedSessionId, selectedThreadId, executionTargetId: executionTarget.id, workbenchVisible,
  });
  composerReadyActionRef.current = {
    dispatchFollowUpNow, commitQueuedEditNow, enqueueDraftNow,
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
  const enqueueDraft = () => afterAttachments(latest => latest.enqueueDraftNow());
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
    if (preview) setPreviewQueue((queue) => queue.filter((item) => item.id !== entry.id));
    else setQueuedMessages((queue) => queue.filter((item) => item.id !== entry.id));
  };
  // 「插入纠偏」：流式走 core.steer，打断当前回合（当前工具跑完后跳过尚未开始的
  // 调用，立刻处理这条）。空闲时等价于直接 prompt。预览模式只从本地列表移除。
  const dispatchQueuedNow = async (entry: QueuedMessage) => {
    if (!preview && (sending || (running ? !steerNowEnabled : busy))) return;
    let target = entry;
    const editing = queueEditRef.current;
    if (editing?.entryId === entry.id) {
      const queue = preview ? previewQueueRef.current : queuedMessagesRef.current;
      if (!queue.some(item => item.id === entry.id)) return;
      const result = commitQueueEdit({
        queue,
        editing,
        composer: takeComposerSnapshot(),
      });
      applyQueueEditResult(result);
      const updated = result.queue.find((item) => item.id === entry.id);
      if (updated === undefined) return;
      target = updated;
    }
    const queueAfterEdit = preview ? previewQueueRef.current : queuedMessagesRef.current;
    if (!queueAfterEdit.some(item => item.id === target.id)) return;
    if (preview) {
      setPreviewQueue((queue) => queue.filter((item) => item.id !== target.id));
      return;
    }
    if (sending) return;
    setComposerError(undefined);
    if (!running) {
      if (busy) return;
      setQueuedMessages((queue) => queue.filter((item) => item.id !== target.id));
      if (!(await sessionWait(() => dispatchPrompt(snapshotOfEntry(target))))) {
        setQueuedMessages((queue) => [{ ...target }, ...queue]);
      }
      return;
    }
    if (!steerNowEnabled) return;
    setSending(true);
    try {
      const planned = planComposerSend(snapshotOfEntry(target), slashCatalog, zh, draftCanStart);
      if (planned.kind === "execute") {
        setComposerError(zhRef.current ? "当前回合进行中，斜杠指令请等结束后再发。" : "A turn is running; wait until it finishes before sending slash commands.");
        return;
      }
      if (planned.kind === "apply-then-prompt") {
        for (const step of planned.apply) {
          const ok = await sessionWait(() => runSlashCommand(step.command, step.args));
          if (!ok) return;
        }
      }
      const outboundPayload = planned.snapshot;
      const outbound = promptInputOf(outboundPayload);
      // A waiting approval would hold the steer; deny it first, as OMP does when the user types.
      if (pendingInteraction?.kind === "approval" && !(await sessionWait(() => respond("cancel")))) return;
      const handle = await sessionWait(() => submitPromptWithImages(client, outbound, () => uploadSession(composerOwner), zh,
        input => client.command("core.steer", input)));
      const pendingConvo = convoRef.current;
      pendingConvo.trackPending({
        requestId: handle.requestId,
        text: outbound.text,
        draft: target.text,
        status: "pending",
        knownItemIds: pendingConvo.state.items.map((item) => item.itemId),
        doc: outboundPayload.doc,
      });
      await sessionWait(() => waitReceipt(client, handle.requestId));
      setQueuedMessages((queue) => queue.filter((item) => item.id !== target.id));
      if (!preview) onSessionTitleMaybeChanged?.();
    } catch (error) {
      setComposerError(hostErrorMessage(error, zhRef.current ? "纠偏失败" : "Steer failed"));
    } finally {
      setSending(false);
    }
  };
  const queuedDispatchRef = useRef({ dispatch: dispatchQueuedNow, preview, selectedSessionId, selectedThreadId, executionTargetId: executionTarget.id, workbenchVisible });
  queuedDispatchRef.current = { dispatch: dispatchQueuedNow, preview, selectedSessionId, selectedThreadId, executionTargetId: executionTarget.id, workbenchVisible };
  const sendQueuedNow = async (entry: QueuedMessage) => {
    const editing = queueEditRef.current;
    const before = queuedDispatchRef.current;
    if (editing?.entryId === entry.id) {
      if (await composerInputRef.current?.waitForAttachments?.() === false) return;
      const current = queuedDispatchRef.current;
      if (!composerInputRef.current || queueEditRef.current !== editing || current.preview !== before.preview ||
        current.selectedSessionId !== before.selectedSessionId || current.selectedThreadId !== before.selectedThreadId ||
        current.executionTargetId !== before.executionTargetId ||
        !current.workbenchVisible) return;
    }
    await queuedDispatchRef.current.dispatch(entry);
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
  const sessionMentionSearch = useMemo(() => !preview && executionTarget.id === null && (chatAvailable || pureChat)
    ? createLocalSessionMentionSearch(client, zh, sessionKind) : undefined, [client, preview, executionTarget.id, chatAvailable, pureChat, zh, sessionKind]);
  const fetchMentions = useCallback(async (trigger: "@" | "/" | "^", query: string) => {
    if (trigger === "/") return [];
    const scope = trigger === "^" ? "models" : mentionScope(query);
    const search = mentionSearch(query);
    if (pureChat && scope && !composerMentionScopes(sessionKind).includes(scope)) return [];
    if (preview) {
      const recent = scope === "chat" ? previewSessionMentions(search, zh, sessionKind)
        .filter(item => item.sessionReference?.source?.previewThreadId !== previewThreadId) : [];
      if (pureChat) {
        if (scope === "chat") return recent;
        if (!scope) return previewAbsoluteFileMentions(search, zh);
      }
      return [...await previewMentions(trigger, query, zh), ...recent];
    }
    try {
      if (scope === "models") return await sessionWait(() => loadMentions(client, "^", search, fileIndex));
      const history = scope === "chat" && sessionMentionSearch
        ? sessionWait(() => sessionMentionSearch(search)).then(items => items.filter(item => item.sessionReference?.sessionId !== composerOwner))
        : Promise.resolve([]);
      if (pureChat) {
        if (scope === "chat") return await history;
        // ChipComposer handles named secrets over the session's private metadata channel.
        if (scope) return [];
        return await sessionWait(() => loadAbsoluteFileMentions(search, async path => (await client.query("fs.list", { path })).entries));
      }
      const localAgents = scope === "chat" || (!scope && search) ? localAgentMentions(snapshot?.agents ?? [], query) : [];
      if (trigger === "@" && mentionSessionId && can("composer.mentions.read")) {
        const [native, extra, recent] = await sessionWait(() => Promise.all([
          client.query("composer.mentions.read", { sessionId: mentionSessionId, query: !runtime195.runtime195 && scope === "int" ? "mcp:" + search : query }).catch(() => ({ items: [] })),
          scope ? Promise.resolve([]) : loadMentions(client, trigger, query, fileIndex, can("session.skills.list") ? mentionSessionId : undefined, zh),
          history,
        ]));
        const items = [...localAgents, ...native.items.map(nativeMentionCandidate), ...extra, ...recent];
        const keyOf = (item: typeof items[number]) => item.insertText ?? item.path ?? item.id;
        return items.filter((item, index) => items.findIndex(row => keyOf(row) === keyOf(item)) === index);
      }
      if (scope === "chat") return [...localAgents, ...await history];
      if (scope) return [];
      return await sessionWait(() => loadMentions(client, trigger, query, fileIndex, can("session.skills.list") ? mentionSessionId : undefined, zh));
    } catch {
      return [];
    }
  }, [preview, previewThreadId, client, fileIndex, composerOwner, mentionSessionId, capabilities, zh, snapshot?.agents, pureChat, sessionKind, sessionMentionSearch, runtime195.runtime195]);
  const predictDraft = useCallback(async (before:string,prefix:string,version:number) => {
    if(preview||!composerOwner||!can("prediction.query"))return {version,suffix:null,engine:"off" as const};
    return client.query("prediction.query",{sessionId:composerOwner,version,before,prefix});
  },[client,composerOwner,preview,capabilities]);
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
  function openSlashUi(ui: SlashNativeUi, args?: string): void {
    if (ui === "context-viewer") { openContextInspector(); return; }
    if (ui === "local-files") { openLocalFiles(args); return; }
    if (ui === "scheduled-prompts") {
      setScheduleOpen({ view: args === "list" ? "list" : "add" });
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
      if (preview || snapshot?.plan?.status === "review") {
        setPlanDialogOpen(true);
        return;
      }
      if (snapshot?.plan?.status === "active" || snapshot?.plan?.status === "paused") {
        void sessionAction(() => run("mode.plan.review.open", {}));
        return;
      }
      if (planView !== undefined) {
        setPlanDialogOpen(true);
        return;
      }
      if (!preview) void sessionAction(() => run("mode.plan.review.open", {}));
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
    onSlashUi(ui);
  }
  const openSlashIntent = (intent: SlashUiIntent) => {
    if (typeof intent === "string") openSlashUi(intent);
    else if (intent.ui === "local-files") openLocalFiles(intent.name);
    else if (intent.ui === "scheduled-prompts") openSlashUi(intent.ui, intent.args);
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
  async function enterDraftMode(command: StudioSlashCommand): Promise<void> {
    if (!promptDispatchGate.tryEnter()) return;
    setSending(true);
    try { await runSlashCommand(command, ""); }
    finally { promptDispatchGate.leave(); setSending(false); }
  }
  function unavailableSlash(command: StudioSlashCommand): false {
    setComposerError(command.disabledReason ?? (zhRef.current ? `/${command.name} 暂不可用` : `/${command.name} is unavailable`));
    return false;
  }
  async function runSlashCommand(command: StudioSlashCommand, args: string, images?: readonly PromptImageInput[], prepare = () => prepareComposerSession(new AbortController().signal)): Promise<boolean> {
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
        zh: zhRef.current,
        ...(selectedThreadId === undefined ? {} : { threadId: selectedThreadId }),
        ...(images === undefined ? {} : { images }),
        fromUnboundDraft: unboundDraft,
        prepareSession: async () => preparedSessionId = await prepare(),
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
        onInvokeOutcome: (row, outcome) => {
          const line = outcome.output.find(item => item.trim().length > 0);
          setStatusToast(line ?? (zhRef.current ? `已执行 /${row.name}` : `Executed /${row.name}`));
          return true;
        },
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
  const agentSourceCall = (agentId: string): string | undefined => {
    for (const row of convo.rows) {
      if (row.type !== "assistant") continue;
      for (const segment of row.segments) {
        if (segment.type !== "batch") continue;
        const found = collectAgents(segment.tools).find(agent => agent.agentId === agentId);
        if (found) return found.toolCallId;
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
      const toolCallId = agentSourceCall(row.id);
      if (toolCallId === undefined) return Promise.resolve(false);
      revealDeckDestination(); onRoute("workbench");
      return revealConversationTarget(convoScrollerRef.current, { toolCallId });
    },
  };
  const inputPreferences = useWorkspaceInputPreferences(client, snapshot?.runtimeSettings, workbenchVisible, preview, `${workspaceId ?? ""}:${selectedSessionId ?? ""}`);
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
  const stopTurn = async () => {
    if (preview || !abortAllowed) return;
    const assistant = convo.engine.getSnapshot().rows.findLast(row => row.type === "assistant");
    const stoppedTurnId = assistant?.turnOpen === true ? assistant.turnId : undefined;
    if (await sessionWait(() => run("core.abort", {}))) {
      if (stoppedTurnId !== undefined) convo.engine.settleOpenTurns(stoppedTurnId);
      setAbortGeneration(generation => generation + 1);
    }
  };
  const escapeComposer = async () => {
    if (queueEdit !== undefined) { cancelQueuedEdit(); return; }
    if (addressee) { replaceDraft(addressee.body); return; }
    if (pendingInteraction?.kind === "approval") { await sessionWait(() => respond("cancel")); return; }
    if (abortAllowed && await sessionWait(() => inputConfirmation.request("interrupt", inputPreferences["input.confirmInterrupt"] ? "confirm" : "off"))) await sessionWait(() => stopTurn());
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
    <ComputerLinkProvider onOpen={openComputerFrame}>
    <SelectiveCommitLauncherProvider value={{ open: () => openSelectiveCommit(), blocked: commitBlocked }}>
    <SubagentHoverProvider scope={JSON.stringify([agentScope, viewIdentity, snapshot?.runtimeEpoch])}
      enabled={!pureChat && workbenchVisible && !sessionCreating} client={conversationClient} agents={dockAgents}
      runtimeConnected={runtimeConnected && !connection?.resyncRequired}
      {...(agentParentSessionId === undefined ? {} : { parentSessionId: agentParentSessionId as SessionId })}
      {...(snapshot?.sessionId === undefined ? {} : { liveSessionId: snapshot.sessionId })}>
      {remotePlanSave ? <div className="modal-backdrop" onKeyDown={event => { if (event.key === "Escape") { remotePlanSave.resolve(null); setRemotePlanSave(undefined); } }}>
        <section className="modal" role="dialog" aria-modal="true" aria-label={zh ? "保存远端计划" : "Save remote plan"}>
          <form onSubmit={event => { event.preventDefault(); remotePlanSave.resolve(remotePlanPath.trim()); setRemotePlanSave(undefined); }}>
            <h2>{zh ? "保存远端计划" : "Save remote plan"}</h2><p>{zh ? `保存到 ${executionTargetLabel(executionTarget.kind, executionTarget.name)} 的当前项目中。` : `Save to the current project on ${executionTargetLabel(executionTarget.kind, executionTarget.name)}.`}</p>
            <label>{zh ? "项目内相对路径" : "Project-relative path"}<input autoFocus required value={remotePlanPath} onChange={event => setRemotePlanPath(event.target.value)} /></label>
            <div className="ssh-dialog-actions"><button type="button" className="btn outline" onClick={() => { remotePlanSave.resolve(null); setRemotePlanSave(undefined); }}>{zh ? "取消" : "Cancel"}</button><button className="btn primary" disabled={!remotePlanPath.trim()}>{zh ? "保存并退出" : "Save & Quit"}</button></div>
          </form>
        </section>
      </div> : null}
      {!pureChat ? <WorktreeLaunchGate key={owner + ":WorktreeLaunchGate"} client={client} visible={state.route === "workbench" && hostWritable} onGateChange={changeWorktreeGate}
        {...(draftWorktree ?? {
          context: { sessionId: snapshot?.sessionId, available: hostWritable && runtimeConnected && executionMatches && !connection?.resyncRequired, capabilities },
          onOpenWorkspace: onOpenWorktree,
        })} /> : null}
      <div className={`workbench${!mdi && sideOpen ? " split-right" : ""}`} id="workbench">
        <div ref={setReadingColumn} className={`convo-wrap${surfaceWelcome ? " is-empty" : ""}`} inert={contentLoading} onBlurCapture={event => {
          if (contentLoading && event.relatedTarget === null && event.target.id === "composerInput") editorBlurredByLoading.current = event.target;
        }}>
          {hasConversationView ? <>
          {contentLoading && <div className="cw-content-loading" role="status"><span className="spinner" />{zh ? "正在打开对话…" : "Opening conversation…"}</div>}
          {!state.loading && <RuntimeLossBanner
            {...(runtime === undefined ? {} : { runtime })}
            client={client}
            preview={preview}
            placement="float"
            onOpenDiagnostics={() => onRoute("diagnostics")}
          />}
          <DockRail mode={hideNewConversationRail ? "hidden" : railMode} />
          <DockCapsules />
          <SessionModelRecovery demo={previewThreadId === "t5"} client={client} currentSessionId={snapshot?.sessionId} targetSessionId={selectedSessionId} threadId={selectedThreadId} available={runtimeConnected && !connection?.resyncRequired} capabilities={capabilities} onOpenModels={() => onRoute("model-config")} />
          <SpillViewer.Provider value={openSpill}><InlineBtwContext.Provider value={{ anchors: btwAnchors.filter(note => note.scope === runWindowKey), session: btwSession, openPanel: () => dock.store.dispatch({ type: "open", panel: "btw" }) }}>
          <CommandBlockProvider terminalAllowed={!pureChat} workspaceId={workspaceId} sessionId={terminalSessionId} conversationId={terminalConversationId}>
          <ConversationPane
            {...(preview && previewThreadId === "t15" ? { supplement: <ContentGallerySamples /> } : Object.keys(liveTans).length > 0 ? {
              supplement: <ConversationTans tans={liveTans} actions={tanActions} demo={preview} marks={marks} disabledReason={tanDisabledReason} />,
            } : {})}
            afterActivity={<>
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
            onRestore={restorePending}
            onRestoreUserMessage={restoreUserMessage}
            onBranchUserMessage={branchUserMessage}
            onForkAssistant={treeActions.forkAssistant}
            assistantForkDisabledReason={treeActions.navigating ? t("conversationTree.working") : userBranchDisabledReason ?? (!preview && forkSupport === "legacy" ? t("conversationTree.legacyAssistant") : undefined)}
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
            {...(activity === undefined ? {} : { activity })}
            {...(showWelcome && optimisticPrompt === undefined && convo.state.pendingUsers.length === 0 ? { forceWelcome: true } : {})}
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
          </CommandBlockProvider>
          </InlineBtwContext.Provider></SpillViewer.Provider>
          <div className="composer-region" ref={computerApprovalRef}>
            {!pureChat ? <PtyWaitNotice client={client} available={runtimeConnected && executionMatches && !connection?.resyncRequired} sessionId={preview ? "preview-session" : snapshot?.sessionId}
              waits={preview ? previewPtyInputWaits(previewThreadId) : runtimeConnected && executionMatches && !connection?.resyncRequired ? snapshot?.ptyInputWaits : undefined}
              onReveal={(toolCallId, wait) => preview ? revealConversationTarget(convoScrollerRef.current, { toolCallId }) : revealComputerAction({ sessionId: wait.sourceSessionId ?? wait.sessionId, toolCallId, ...(wait.sourceSessionId && wait.sourceSessionId !== wait.sessionId && wait.ownerAgentId ? { agentId: wait.ownerAgentId } : {}) })} /> : null}
            {/* 真实 pending Interaction 永远优先；预览关时 Plan Review 走 snapshot；预览开才用演示 Deck。 */}
            {deckInteraction ? (
              <InteractionDeck partialAsk={partialAsk}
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
                onSaveMarkdown={!preview && snapshot?.sessionId && planExecution.details?.reviewId && can("mode.plan.review.save")
                  ? markdown => run("mode.plan.review.save", { sessionId: snapshot.sessionId, reviewId: planExecution.details!.reviewId!, markdown }, true) : undefined}
                executionControl={nativePlanEnabled ? <PlanExecutionPicker details={planExecution.details} role={planExecution.role} onChange={planExecution.setRole} loading={planExecution.loading} error={planExecution.error} disabled={planSaveBusy || !planExecution.details?.available} /> : undefined}
                title={planReview.title ?? "Plan"}
                body={planReview.body ?? ""}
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
            {((!preview && planReview === undefined) || (preview && !previewPlanActive)) && planDialogOpen && planView !== undefined ? (
              <PlanViewDialog
                title={planView.title}
                body={planView.body}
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
            {createBranchOpen ? (
              <div className="modal-backdrop create-project-backdrop" role="presentation" onMouseDown={() => { if (!createBranchBusy) setCreateBranchOpen(false); }}>
                <section className="modal create-project-modal create-branch-modal" role="dialog" aria-modal="true" aria-labelledby="createBranchTitle" onMouseDown={(event) => event.stopPropagation()}>
                  <div className="create-project-head">
                    <div>
                      <span className="create-project-kicker">NEW BRANCH</span>
                      <h2 id="createBranchTitle">{t("shell.createBranchTitle")}</h2>
                      <p className="create-branch-sub">{t("shell.createBranchSub")}</p>
                    </div>
                    <button type="button" className="icon-btn" aria-label={t("common.close")} disabled={createBranchBusy} onClick={() => setCreateBranchOpen(false)}><Icon name="x" /></button>
                  </div>
                  <div className="create-project-body">
                    <label className="create-project-name">
                      <span className="sr-only">{t("shell.branch")}</span>
                      <Icon name="branch" />
                      <input
                        autoFocus
                        value={createBranchName}
                        placeholder={t("shell.branchNamePlaceholder")}
                        maxLength={120}
                        aria-describedby="createBranchHint"
                        onChange={(event) => setCreateBranchName(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
                          if (!createBranchBusy && createBranchName.trim()) {
                            event.preventDefault();
                            void sessionAction(() => createBranch());
                          }
                        }}
                      />
                    </label>
                    <p className="create-branch-hint" id="createBranchHint">{t("shell.createBranchHint")}</p>
                    {createBranchError ? <div className="create-project-error" role="alert"><Icon name="alert" extra="sm" />{createBranchError}</div> : null}
                  </div>
                  <div className="create-project-foot">
                    <button type="button" className="btn outline" disabled={createBranchBusy} onClick={() => setCreateBranchOpen(false)}>{t("common.cancel")}</button>
                    <button type="button" className="btn primary" disabled={!createBranchName.trim() || createBranchBusy} onClick={() => void sessionAction(() => createBranch())}>
                      {createBranchBusy ? <><span className="spinner" aria-hidden="true" />{t("shell.creating")}</> : t("shell.createAndSwitch")}
                    </button>
                  </div>
                </section>
              </div>
            ) : null}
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
            <ComposerTray demo={preview && marks} legacy={!preview && !can("session.queue.get") ? <RuntimeQueue client={client} sessionId={composerOwner} available={can("session.queue.list")} running={Boolean(snapshot?.isStreaming)} pending={snapshot?.pendingMessages ?? 0} hasDraft={() => !snapshotIsEmpty(takeComposerSnapshot())} onRecover={(recovered, owner) => {
              if (owner !== composerOwner) return;
              const current = takeComposerSnapshot();
              const merged = snapshotIsEmpty(current) ? recovered : {
                text: current.text + "\n" + recovered.text,
                images: [...current.images, ...recovered.images],
                doc: { nodes: [...current.doc.nodes, { type: "text" as const, value: "\n" }, ...recovered.doc.nodes] },
              };
              replaceDraft(merged); composerInputRef.current?.focus();
            }} /> : undefined}>
            {(preview ? previewThreadId : composerOwner) && <PendingPromptRecovery key={preview ? previewThreadId : composerOwner} book={draftBook}
              owner={preview ? previewThreadId! : composerOwner!} commands={commands}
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
            <MessageQueueBar
              messages={sessionQueue}
              running={preview ? previewThreadId === "t1" : running}
              sendEnabled={preview || (running ? steerNowEnabled : promptChannelReady)}
              {...(preview ? { demo: true } : {})}
              {...(queueEdit === undefined ? {} : { editingId: queueEdit.entryId })}
              onEdit={editQueuedMessage}
              onSendNow={(entry) => void sessionAction(() => sendQueuedNow(entry))}
              onRemove={removeQueuedMessage}
            />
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
              <span className="ctx-branch-wrap">
                {preview || gitWorkspaceId === undefined ? (
                  <span className="ctx-item muted" data-tip={t("contextBar.branch")}>
                    <Icon name="branch" extra="sm" />
                    <span className="ellipsis">{preview ? (previewCreatedProject ? "main" : activePreviewProject?.branch ?? "—") : "—"}</span>
                  </span>
                ) : (
                  <>
                    <button
                      type="button"
                      className="ctx-item ctx-git-switch"
                      aria-haspopup="menu"
                      aria-expanded={contextBranchMenuOpen}
                      disabled={branchSwitchName !== undefined}
                      data-tip={branchSwitchName !== undefined
                        ? t("git.switching")
                        : pendingBranchAction !== undefined
                          ? t("git.queued")
                          : realGit.repository?.isRepository
                            ? t("contextBar.branch")
                            : t("contextBar.nonGit")}
                      onClick={() => setContextBranchMenuOpen((open) => { setContextProjectMenuOpen(false); return !open; })}
                    >
                      <Icon name="branch" extra="sm" />
                      {realGit.loading && realGit.repository === undefined ? (
                        <span>…</span>
                      ) : realGit.repository?.isRepository ? (
                        <span className="ellipsis">{realGit.repository.branch ?? (realGit.repository.detached ? "detached HEAD" : "—")}</span>
                      ) : realGit.error ? (
                        <span>{t("git.gitUnavailable")}</span>
                      ) : (
                        <span>{t("git.notGitRepo")}</span>
                      )}
                      <Icon name="chevron-d" extra="sm" />
                    </button>
                    {contextBranchMenuOpen ? (
                      <>
                        <button className="ctx-project-backdrop" aria-label={t("contextBar.closeBranchMenu")} onClick={() => setContextBranchMenuOpen(false)} />
                        <div className="menu ctx-project-menu ctx-branch-menu" role="menu" aria-label={t("git.switchBranch")}>
                          <div className="menu-label">{t("git.switchBranch")}</div>
                          <div className="ctx-project-list">
                            {realGit.repository === undefined ? (
                              <div className="ctx-project-empty">{realGit.loading ? t("git.readingGitStatus") : "—"}</div>
                            ) : !realGit.repository.isRepository ? (
                              <div className="ctx-project-empty">{realGit.repository.unavailableReason ?? realGit.error ?? t("git.notGitRepo")}</div>
                            ) : branchListState.status === "loading" || branchListState.status === "idle" ? (
                              <div className="ctx-project-empty">{t("git.readingBranches")}</div>
                            ) : branchListState.status === "error" ? (
                              <div className="ctx-project-empty">
                                <p>{branchListState.error}</p>
                                <button className="btn small outline" onClick={() => void sessionAction(() => loadBranches())}>{t("common.retry")}</button>
                              </div>
                            ) : localBranches.length === 0 ? (
                              <div className="ctx-project-empty">{t("git.noLocalBranches")}</div>
                            ) : localBranches.map((branch) => {
                              const queuedHere = pendingBranchAction?.kind === "switch" && pendingBranchAction.name === branch.name;
                              return (
                              <MenuItem
                                key={branch.name}
                                icon="branch"
                                current={branch.current}
                                disabled={branch.current || branchSwitchName !== undefined || branch.checkedOutWorktreeId !== undefined}
                                {...(branch.current
                                  ? { title: t("common.current") }
                                  : branch.checkedOutWorktreeId !== undefined
                                    ? { title: t("git.otherWorktree") }
                                    : queuedHere
                                      ? { title: t("git.queued") }
                                      : branchActionDeferred
                                        ? { title: t("git.switchAfterTurn") }
                                        : {})}
                                {...(queuedHere
                                  ? { hint: t("git.waitingTurnEnd") }
                                  : branchSwitchName === branch.name
                                    ? { hint: t("git.switching") }
                                    : branch.current
                                      ? { hint: t("common.current") }
                                      : branch.ahead || branch.behind
                                        ? { hint: `↑${branch.ahead} ↓${branch.behind}` }
                                        : {})}
                                onClick={() => requestBranchSwitch(branch.name)}
                              >{branch.name}</MenuItem>
                              );
                            })}
                          </div>
                          {remoteBranches.length > 0 ? (
                            <>
                              <div className="menu-sep" />
                              <div className="menu-label">{t("git.remoteBranches")}</div>
                              <div className="ctx-project-list">
                                {remoteBranches.slice(0, 15).map((branch) => (
                                  <MenuItem key={branch.name} icon="branch" disabled title={t("git.needLocalBranch")}>{branch.name}</MenuItem>
                                ))}
                                {remoteBranches.length > 15 ? <div className="ctx-project-empty">{t("git.moreRemoteBranches", { count: remoteBranches.length - 15 })}</div> : null}
                              </div>
                            </>
                          ) : null}
                          <div className="menu-sep" />
                          <MenuItem icon="plus" disabled={branchSwitchName !== undefined} onClick={openCreateBranch}>{t("git.newBranchEllipsis")}</MenuItem>
                          <MenuItem icon="columns" onClick={() => { setContextBranchMenuOpen(false); onOpenGit(); }}>{t("git.branchManagement")}</MenuItem>
                        </div>
                      </>
                    ) : null}
                  </>
                )}
              </span>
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
                ) : realGit.repository?.isRepository && realGit.repository.insertions !== undefined && realGit.repository.deletions !== undefined ? (
                  <span className="ctx-diffstat mono"><b className="ds-add">+{formatDiffCount(realGit.repository.insertions)}</b><b className="ds-del">-{formatDiffCount(realGit.repository.deletions)}</b></span>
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
                ownerDraft={composerDraftRef.current ?? draftLive.current}
                nativeMentionsAvailable={preview || can("richText.submit")}
                mentionCatalogAvailable={preview || can("composer.mentions.read")}
                {...(!preview && composerOwner && can("composer.attachment.import") ? {
                  importAttachment: (name: string, data: string, options?: { onProgress?: (percent: number) => void; signal?: AbortSignal }) =>
                    importComposerAttachment(client, composerOwner, name, data, options),
                } : {})}
                secrets={secrets}
                {...(!pureChat || composerOwner ? {
                  prepareSecrets: async (signal = new AbortController().signal) => ({ client, sessionId: await sessionWait(() => prepareComposerSession(signal)) }),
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
                {...(can("prediction.prepare") ? {} : { predict: predictDraft })}
                slashCatalog={slashCatalog}
                onRunCommand={runSlashCommand}
                onChange={(next) => {
                  // Draft ownership follows the same truth as the queue: on a
                  // fresh-draft surface whose session is still being created the
                  // snapshot's session must not receive this draft.
                  notifyDraftChange(next);
                  // Keystrokes land in the live ref first; the render-visible
                  // `draft` follows only at a status boundary or a typing pause.
                  publishDraft(next, applyingDraft.current);
                }}
                onSubmit={() => {
                  if (queueEdit !== undefined) {
                    commitQueuedEdit();
                    return;
                  }
                  void sessionAction(() => sendPrompt());
                }}
                onQueue={() => {
                  const payload = takeComposerSnapshot();
                  if ((!pureChat && composerAgentAddress(payload, preview ? PREVIEW_COMPOSER_AGENTS : snapshot?.agents ?? [])) || inputMode(payload.text, sessionKind) || skipAsk) void sessionAction(() => sendPrompt());
                  else enqueueDraft();
                }}
                onFollowUp={() => {
                  const payload = takeComposerSnapshot();
                  if (inputMode(payload.text, sessionKind) || (!pureChat && composerAgentAddress(payload, preview ? PREVIEW_COMPOSER_AGENTS : snapshot?.agents ?? []))) {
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
                onApprove={() => { if (pendingInteraction?.kind === "approval") void sessionAction(() => respond("submit", pendingInteraction.approvalType === "configuration" ? "once" : true)); }}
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
                  {...(draftModes ? { draftModes } : {})}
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
                  draftEditable={draftPresetEditable}
                  {...(draftPreset === undefined ? {} : { draftPreset })}
                  {...(onDraftPresetChange === undefined ? {} : { onDraftPresetChange })}
                  busy={busy || sending}
                  onRun={runModelPreference}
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
                  <DictationControl client={client} sessionId={composerOwner} draftId="composer" label={zh ? "工作台 / Composer" : "Workbench / Composer"} available={can("dictation.inspect") && runtimeConnected && !worktreeGated && (!pureChat || Boolean(composerOwner))} visible={workbenchVisible} composerRef={composerInputRef} ensureSession={prepareDictationSession} onSubmit={() => { if (queueEdit !== undefined) commitQueuedEdit(); else void sessionAction(() => sendPrompt()); }} onSettings={() => { setSettingsIntent("voice", "dictation"); onRoute("settings"); }} onModels={() => { setModelConfigIntent({ tab: "roles", role: "dictation" }); onRoute("model-config"); }} />
                  {/* 运行中且没有草稿时，发送位变停止；上一轮停在没有最终汇报的尾巴上时
                      变播放键（空输入也能点，点了继续）；有草稿时保持"加入排队栏"，
                      否则会吃掉流式期间唯一的点击排队入口。编辑排队时始终是写回。 */}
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
                      disabled={!!imageWarning || !hostWritable || worktreeGated || needsAgentWorkspace || (execution ? !execution.body || executing || !!queueEdit || composerRunning || !!pendingInteraction : queueEdit === undefined && !((btwMode || skipAsk) && textReady || promptEnabled || queueEnabled || slashExecuteReady || (preview && running) || (composerRunning && textReady)))}
                      onClick={() => {
                        setComposerExpanded(true);
                        if (queueEdit !== undefined) {
                          commitQueuedEdit();
                          return;
                        }
                        const payload = composerInputRef.current?.getSnapshot() ?? draftLive.current;
                        if (composerSlashExecute(payload, slashCatalog, zh, draftCanStart) !== undefined) {
                          void sessionAction(() => sendPrompt());
                          return;
                        }
                        void sessionAction(() => sendPrompt());
                      }}
                      data-tip={
                        queueEdit !== undefined
                          ? t("composer.commitQueue")
                          : composerRunning
                            ? t("composer.enqueue")
                            : pendingInteraction
                              ? t("composer.resolvePendingFirst")
                              : t("composer.send")
                      }
                      aria-label={execution ? (zh ? "确认并执行" : "Confirm and run") : queueEdit !== undefined ? t("composer.commitQueueAria") : skipAsk && !btwMode ? skipLabel : btwMode ? "BTW" : t("composer.send")}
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
          <div ref={panelResizerRef} className="sp-resizer" id="spResizer" role="separator" tabIndex={0} aria-orientation="vertical" aria-label={t("shell.adjustPanelWidth")} aria-valuenow={panelWidth} onPointerDown={onPanelResizePointerDown} onKeyDown={onPanelResizeKeyDown} onDoubleClick={() => onResizePanel(480)} />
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
        onResizeDoubleClick={() => { onBottomOpenChange(true); onResizeBottom(BOTTOM_PANEL_DEFAULT); }}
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
        "local-files": localFilesOpened && <LocalFilesPane key={resourceScope} client={client} sessionId={resourceSessionId} available={resourceAvailable} windowed initialName={localTarget?.name} requestId={localTarget?.serial} />,
        "spill-output": spillOpened && (spillTarget
          ? <SpillViewer.Provider value={openSpill}><SpillReader key={spillTarget.serial} client={client} sessionId={resourceSessionId} available={resourceAvailable} initialUri={spillTarget.uri} /></SpillViewer.Provider>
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
          ? previewEnvironmentCard(activePreviewProject === undefined ? undefined : { name: activePreviewProject.name, root: activePreviewProject.path }, zh)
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
          onRevealSource={target => target.toolCallId === undefined ? Promise.resolve(false) : revealConversationTarget(convoScrollerRef.current, { toolCallId: target.toolCallId })} />,
        btw: visibility => <><BtwPanel session={btwSession} onClose={() => dock.store.dispatch({ type: "hide", panels: ["btw"] })} visible={visibility.visible} {...(preview ? { demo: true, onDemoNext: onBtwDemoNext } : {})} /></>,
        terminal: visibility => <><TerminalPane workspaceId={preview ? state.bootstrap?.selected?.workspaceId : workspaceId} sessionId={terminalSessionId} conversationId={terminalConversationId} visible={visibility.visible} /></>,
        problems: <>{preview ? <div className="dock-pad"><PreviewProblems /></div> : <Deferred title={t("shell.problemsUnavailableTitle")} detail={t("shell.problemsUnavailableDetail")} />}</>,
        tests: <div className="dock-pad">{preview ? <PreviewTests /> : (
              <AgentTestsPane
                runs={testRuns}
                rerunDisabled={testRerunDisabled}
                rerunTitle={testRerunTitle}
                onRerun={(command) => { void sessionAction(() => dispatchPrompt(snapshotFromText(rerunTestPrompt(command)))); }}
                onReveal={(run) => { revealConversationTool(convoScrollerRef.current, run); }}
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
          onRevealSource={target => target.toolCallId === undefined ? Promise.resolve(false) : revealConversationTarget(convoScrollerRef.current, { toolCallId: target.toolCallId })} />}</DockPanel>)}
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
    </SelectiveCommitLauncherProvider>
    </ComputerLinkProvider>
    </InputPreferencesContext.Provider>
    </Runtime195Provider>
  );
}

const EMPTY_TANS: Readonly<Record<string, TanSessionView>> = {};
