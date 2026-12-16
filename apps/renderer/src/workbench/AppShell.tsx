import { NEXT_MODE_KEY } from "../composer/turnSettings";
import { supportsWorkbenchReads } from "../workbenchRead";
import { CHAT_WORKSPACE_ID, type ChatSystemPromptConfig, type SessionKind } from "@omp-studio/client-contract";
import { revealWorkspaceFile } from "../fileBrowser/fileBrowserLinks";
import { Runtime195Provider } from "../client/Runtime195Context";
import { useRuntime195Value } from "./Runtime195Surfaces";
import { useSessionLifetime, useOwnerRef, useOwnerState } from "../conversationWorkspace/SessionSurface";
import { openReadyConversation, resyncConversationClient } from "../conversationWorkspace/client";
import { pickProject as chooseHostProject } from "../web/chooseProject";
import { useWorkspaceFileActions } from "../files/useWorkspaceFileActions";
import { ConversationTitleSurface, SharedSurface, useConversationView, useConversationDom } from "../conversationWorkspace/Context";
import { invalidateProjectHistoryReads, secondaryRead } from "../conversationWorkspace/projectReads";
import { useShellProps } from "../conversationWorkspace/shellBridge";
import { conversationDockScope, isUnboundDraftRef, withoutDraftWorktree, type ConversationRef, type DraftSessionPreset } from "../conversationWorkspace/model";
import { useTerminalStore } from "../terminalSessions";
import { EvaluationActivity } from "../evaluation/EvaluationActivity";
import { agentSwarmScope } from "../agents/deck/swarmScope";
import { useDockSelector, useDockEngine } from "../dock/DockContext";
import { useDockMeters } from "../dock/panelMeters";
import { DockViewMenu } from "../dock/DockMenus";
import { locatePanel } from "../dock/model";
import { type DockScope, type PanelId } from "../dock/types";
import { DeferredPanel } from "../DeferredPanel";
import { useModelConnection } from "../models/useModelConnection";
import { useExecutionTarget, useExecutionTargets, useTargetMemory } from "../workspaces/ExecutionTargets";
import { buildUnifiedProjects, unifiedProjectKey, type UnifiedProjectItem } from "../workspaces/unifiedProjects";
import type { CreatedRemoteProjectResult } from "../workspaces/CreateProjectDialog";
import { SecondaryInteractionDeck } from "../deck/SecondaryInteractionDeck";
import { useFormInteractionLifecycle } from "../deck/FormSession";
import { AnnotationsProvider } from "../annotations/Annotations";
import { BrowserRevealProvider, useLiveBrowserReopen } from "../browser/browserRevealContext";
import { setCanvasIntent, setCapIntent, setModelConfigIntent, setSettingsIntent, setDiagnosticsIntent } from "../pageIntents";
import { modelConfigHasUnsavedChanges } from "../models/modelConfigState";
import { WorkbenchHealth } from "../WorkbenchHealth";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from "react";
import { withLocalChatSession } from "./chatSession";
import { ContinueChatDialog } from "./ContinueChatDialog";
import { RemoveProjectDialog } from "./RemoveProjectDialog";
import { MoveProjectDialog } from "./MoveProjectDialog";
import { applyTypography } from "../settings/typography";
import { useWorkbenchLayout } from "../layout/useWorkbenchLayout";
import { beforeConversationLayoutChange } from "../conversation/conversationReflow";
import { layoutPanelForRegion, type DockRegion } from "../layout/workbenchLayout";
import { CLIENT_CONTRACT_VERSION } from "@omp-studio/client-contract";
import type { CommandName, CommandInput, CommandResult, OperatorInvokeOutcome, SessionHistoryBranchSummary, SessionHistoryEntry, SessionHistoryReadModel, SessionId, StudioClient, ThreadId, StudioRuntimeSettingKey, StudioRuntimeSettingValue, WorkspaceId, WorkspaceListReadModel } from "@omp-studio/client-contract";
import type { ApprovalMode, OperatorStateSnapshot } from "@omp-studio/studio-protocol";
import { AppIcon, Icon, type IconName } from "../icons";
import { translate, useI18n } from "../i18n";
import { SHORTCUTS, formatShortcut, isPrimaryModifier } from "../keyboard/shortcuts";
import { nativeMenuOwnsShortcuts } from "../platform";
import { SecondaryPage, type WorkbenchMode } from "../SecondaryPage";
import { type ChipComposerHandle } from "../composer/ChipComposer";
import { type SlashNativeUi, type StudioSlashCommand } from "../composer/commands";
import { executeSlashCommand } from "../composer/executeSlash";
import { snapshotIsEmpty } from "../composer/serialize";
import { composerOwnerSessionId } from "../composer/dispatch";
import { createWorkspaceFileIndex, followWorkspaceFileIndex, loadMentions, previewMentions, workspaceDirectoryLister } from "../composer/mentions";
import { createComposerDraftBook, createDraftId, sessionComposerDraftBook, type ComposerDraftRecord, type NewChatDraftSummary } from "../composer/draftStore";
import { draftTitlePreview, hasPersistableDraft as snapshotHasPersistableDraft, sanitizeDraftSnapshot } from "../composer/draftSanitize";
import { mergeRescueIntoPersistence } from "../composer/draftPersistence";
import { snapshotFromEditorFill } from "../conversation/userMessageRestore";
import type { ForkDestination } from "../conversation/useConversationTreeActions";
import type { ForkOpenMode } from "../conversation/ForkDialog";
import { showConversationActionNotice } from "../conversation/ConversationActionNotice";
import { emptySnapshot, type ComposerSnapshot } from "../composer/types";
import type { FileViewerActions } from "../files/fileActions";
import { mergeUsedSkills } from "../skills/skillUsage";
import { HeaderRuntimeNotice } from "../StartupProgressNotice";
import { StatusNotice } from "../StatusNotice";
import { ToastHost } from "../ToastHost";
import { SessionReferencesProvider } from "../composer/SessionReferences";
import { getPreviewProjects, renamePreviewChat, previewSessionId, registerPreviewForkThread } from "../preview/fixtures";
import { compactNoticeFromOutput } from "../compactNotice";
import { CommandPalette, type CommandPaletteHandle } from "../CommandPalette";
import { buildPaletteGroups, type BottomTab, type PaletteAction, type SideTab } from "../commandPaletteCatalog";
import { toDrawerItems } from "../extensibilityMap";
import { countEnabledDrawerItems, createPreviewDrawerItems, type DrawerItem } from "../skillsPreview";
import { pagePhaseClass, useDeferredKey } from "../pageTransition";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { usePersistedSessionAgents } from "../conversation/persistedSessionAgents";
import { getDefaultThumbStore } from "../conversation/userMessageThumbs";
import { usePreviewMode } from "../preview/PreviewContext";
import { BackgroundProvider } from "../background/BackgroundProvider";
import { AppBackgroundLayer } from "../background/AppBackgroundLayer";
import { getAppSettings, useAppSettings } from "../settings/appSettings";
import { useSurfaceDocument } from "../dock/SurfaceContext";
import { SessionArchiveCoordinator, archiveIds, isArchiving } from "../sidebar/sessionArchiveCoordinator";
import { shouldConfirmArchive, suppressArchiveConfirmation } from "../settings/archiveConfirmation";
import { getPreviewArchiveConfirmation } from "../preview/archiveConfirmationPreview";
import { applyLightLevel } from "../lux/lightLevel";
import { LuxAmbient } from "../lux/LuxAmbient";
import { LuxSpotlight } from "../lux/LuxSpotlight";
import { applyTheme } from "../themeTransition";
import { motionReduced } from "../motion";
import { isEmbedMode, notifyInternalThemeIfChanged } from "../embed/websiteEmbed";
import { activityHub, type DesktopNotificationTarget } from "../notifications/activityStore";
import { useActivityCoordinator } from "../notifications/useActivityCoordinator";
import { WORKBENCH_PANELS } from "../panels/registry";
import { openOnboardingTour } from "../onboarding/onboardingState";
import { openAppUpdateDialog } from "../settings/updateDialogState";
import { AppNavRail, type NavRailRoute } from "../NavRail";
import { useIdentityFlight } from "../useIdentityFlight";
import { toUpdateBadge, useAppUpdate } from "../settings/appUpdate";
import { usePreviewUpdate } from "../preview/updatePreview";
import { useOperatorProfile } from "../settings/operatorProfile";
import { getPreviewAppUpdate, defaultPreviewSelection, findPreviewProject, findPreviewThread, PREVIEW_HISTORY_THREADS } from "../preview/fixtures";
import { getPreviewBtwQuestion, PREVIEW_BTW_SNAPSHOTS, previewBtwSnapshot } from "../preview/btwPreview";
import { useBtwSession } from "../btw/useBtwSession";
import { usableCapabilityManifest } from "../deck/interactionGate";
import { residentForSession } from "../sidebar/threadRunning";
import { useDocumentDirectory, useSidebarProjectList } from "../conversationWorkspace/useDirectory";
import { ConversationDirectoryHub } from "../sidebar/directory/directoryHub";
import { PreviewDirectorySource } from "../preview/directoryPreview";
import { useDirectoryActions } from "../sidebar/directory/useDirectoryActions";
import type { UnifiedConversationRow } from "../sidebar/directory/types";
import { forkTreeMemory } from "../sidebar/forkTree";
import { isPlaceholderSessionTitle, ProvisionalThreadStore, provisionalThreadForHistoryEntry, reconcileProvisionalProjectThread, resolveProvisionalHistoryTitle, sidebarThreadTitle, type ProvisionalProjectThread, type ProvisionalProjectThreadCache } from "../sidebar/provisionalThread";
import { workspaceForSession } from "../sidebar/sessionTitle";
import { type ThreadWaitKind } from "../sidebar/threadWait";
import { ProjectHistoryStore, streamingProjectHistoryRefreshKey, useProjectHistories, withoutDeletedSessions } from "../sidebar/useProjectHistories";
import { createResumeGenerationGate, ensureSelectedSessionActive, type NewSessionWaitResult } from "../sessionLifecycle";
import { createSerialTaskQueue } from "../workspaceActionQueue";
import { applyDraftPreset, draftSessionInput, DRAFT_PRESET_MEMORY_KEY } from "./draftSession";
import { type ArchivePending, type ClientStateSource, type ProjectShellActionResult, type Route, type SecondaryRoute, type ShellChrome, type ShellDialog, type PathAction, type PathRequest, type ThreadRowActionKind, type ViewState } from "./types";
import { CURRENT_PROJECT, PROJECT_THREADS_INITIAL, PROJECT_THREADS_PAGE, PROJECT_THREADS_QUERY_MAX, type SelectedProject } from "./sessionSelection";
import { SECONDARY_META, isSecondary, parseRoute, snapshotFrom } from "./shellState";
import { archiveConfirmIsStreaming, partialSessionDeletionNotice, resumePreparedHistoryEntry, runtimeSettingsPropsOf, shouldOpenLiveProvisional } from "./sessionActions";
import { TitleMenu, execEditCommand, type EditCommand } from "./menus";
import { setSlashUiIntent } from "./slashUiIntent";
import { Titlebar } from "./Titlebar";
import { AppSidebar, SidebarFilesPanels } from "../sidebar/AppSidebar";
import { AppTopbar } from "./AppTopbar";
import { WorkbenchCanvas } from "./WorkbenchCanvas";
import { launchDraftWorktree, WorktreeCancelled, type DraftWorktreeChoice } from "../workspaces/draftWorktreeLaunch";
import { clampBottomHeight } from "./BottomPanelChrome";
import { useSessionRename } from "../history/useSessionRename";
import { bestSessionHistoryEntry, sessionHistoryEntryWithPatch, type SessionHistoryMetadataPatch } from "./historyMetadataSync";
import { DeleteSessionDialog } from "../history/DeleteSessionDialog";
import { type ArchivedDeleteOutcome, type DeleteArchivedSessions } from "../history/sessionDeletion";

import { preloadPage, HomePage, HistoryPage, StatisticsPage, EvaluationPage, CanvasWorkspace, MediaPage,
  AgentHubPage, CapabilitiesPage, ModelConfigPage, SettingsPage, DiagnosticsPage } from "../secondaryPanels";

/** 稳定的空 residents 列表：`?? []` 会让依赖它的 effect 每帧重跑。 */
const NO_RESIDENT_ROWS: readonly never[] = [];

/** 导航面包屑保留的最大深度：只增不减的数组，路由对象虽小也不该无界。 */
const TRAIL_MAX = 100;

class SessionSwitchCancelledError extends Error {
  constructor() {
    super("Session switch cancelled");
    this.name = "SessionSwitchCancelledError";
  }
}

type SidebarDelete =
  | { readonly kind: "directory"; readonly row: UnifiedConversationRow }
  | { readonly kind: "preview"; readonly threadId: string }
  | { readonly kind: "real"; readonly entry: SessionHistoryEntry; readonly workspaceId?: WorkspaceId | undefined }
  | { readonly kind: "provisional"; readonly thread: ProvisionalProjectThread };

const EMPTY_IDS: ReadonlySet<string> = new Set();
const emptyIds = () => EMPTY_IDS;
const noSubscription = () => () => {};

function pathRequestFor(entry: SessionHistoryEntry, branch?: SessionHistoryBranchSummary, action: PathAction = "switch"): PathRequest | undefined {
  if (!entry.sessionId || !branch?.leafId || (action === "switch" && branch.isActive)) return undefined;
  return { action, leafId: branch.leafId, sessionId: entry.sessionId, prompt: branch.firstPrompt };
}

function isSnapshotStarted(
  snapshot: OperatorStateSnapshot | undefined,
  provisionalThreadsBySession: ProvisionalProjectThreadCache | undefined,
  history: SessionHistoryReadModel | undefined,
): boolean {
  return snapshot !== undefined && (
    snapshot.isStreaming
    || snapshot.isCompacting
    || snapshot.pendingMessages > 0
    || snapshot.lastTurnOutcome !== undefined
    || snapshot.sessionTitle !== undefined
    || snapshot.resumedFromSessionId !== undefined
    || snapshot.continuationOf !== undefined
    || provisionalThreadsBySession?.[String(snapshot.sessionId)]?.submitted === true
    || history?.entries.some((entry) => entry.sessionId === snapshot.sessionId) === true
  );
}

const COMPOSER_DRAFTS_MEMORY_KEY = "composer-drafts";

export function AppShell({ state, client, healthReady, confirmRouteChange, onRoute, selectedHistoryId, onSelectThread, onNewThread, projectsLoading, onWorkspacesChange, onHistoryChange }: {
  state: ViewState;
  healthReady: boolean;
  /** projects.list has not answered yet: the sidebar shows loading, not "no projects". */
  projectsLoading: boolean;
  client: ClientStateSource;
  confirmRouteChange: (route: Route) => boolean;
  onRoute: (route: Route) => boolean;
  selectedHistoryId: string | null;
  onSelectThread: (entry: SessionHistoryEntry) => void;
  onNewThread: () => void;
  onWorkspacesChange: (workspaces: WorkspaceListReadModel) => void;
  onHistoryChange: (history: SessionHistoryReadModel) => void;
}) {
  const { scope, isCurrent: sessionCurrent, wait: sessionWait, run: sessionAction } = useSessionLifetime();
  const { document, window } = useConversationDom();
  const mdi = useConversationView();
  const terminalStore = useTerminalStore();
  const [evaluationIntent, setEvaluationIntent] = useOwnerState<{id: string; kind: import("@omp-studio/studio-protocol").EvaluationKind}>(scope);
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const zhRef = useRef(zh);
  zhRef.current = zh;
  const executionTarget = useExecutionTarget();
  const fileTargets = useExecutionTargets();
  const previewMode = usePreviewMode();
  const chatAvailable = !!mdi && executionTarget.id === null && (previewMode.preview || !!state.model.workspaces?.chatWorkspaceId);
  const pureChat = mdi?.document.ref.sessionKind === "chat" || mdi?.document.ref.workspaceId === CHAT_WORKSPACE_ID;
  const modelConnection = useModelConnection(client, executionTarget);
  const modelClient = modelConnection.client;
  const appUpdate = useAppUpdate();
  const { profile } = useOperatorProfile();
  const previewUpdate = usePreviewUpdate();
  const navUpdate = useMemo(() => toUpdateBadge(previewMode.preview ? previewUpdate.state : appUpdate.state),
    [previewMode.preview, previewUpdate.state, appUpdate.state]);
  const [localAppVersion, setLocalAppVersion] = useState<string | null>(null);
  useEffect(() => {
    if (previewMode.preview || (mdi && !mdi.active)) return;
    let disposed = false;
    void sessionAction(() => globalThis.ompStudioChrome?.getAppVersion?.().then((info) => {
      if (!disposed) setLocalAppVersion(info.version);
    }).catch(() => {}));
    return () => { disposed = true; };
  }, [scope, previewMode.preview, mdi?.active]);
  useEffect(() => {
    if (previewMode.preview || (mdi && !mdi.active)) return;
    void sessionAction(() => appUpdate.check(true));
  }, [scope, previewMode.preview, appUpdate.check]);
  const previewOn = () => previewMode.preview;
  const dock = useDockEngine();
  const dockLayout = useDockSelector(({ layout }) => layout, (a, b) =>
    a.left === b.left && a.right === b.right && a.bottom === b.bottom && a.rail === b.rail);
  const dockMeters = useDockMeters();
  const collapsed = mdi ? !mdi.store.getSnapshot().sidebarVisible : !dockLayout.left.visible;
  const setCollapsed = (value: boolean) => { if (mdi) mdi.store.shared({ sidebarVisible: !value }); dock.store.dispatch({ type: "region", region: "left", visible: !value }); };
  const [skillsOpen, setSkillsOpen] = useOwnerState(scope, false);
  const [skillRequest, setSkillRequest] = useOwnerState<{ name: string }>(scope);
  const [skillsEnabledCount, setSkillsEnabledCount] = useState(() => previewOn() ? countEnabledDrawerItems(createPreviewDrawerItems(zh)) : 0);
  const [explorerOpen, setExplorerOpen] = useState(() => previewOn());
  const targetShellMemory = fileTargets.scope(executionTarget.id, "app-shell").memory;
  const directory = useDocumentDirectory(mdi?.store);
  const realDirectory = directory instanceof ConversationDirectoryHub ? directory : undefined;
  const previewDirectory = directory instanceof PreviewDirectorySource ? directory : undefined;
  const pendingForkFills = useMemo(() => {
    const existing = targetShellMemory.get("composer-fork-fills") as WeakSet<ComposerSnapshot> | undefined;
    if (existing) return existing;
    const fills = new WeakSet<ComposerSnapshot>();
    targetShellMemory.set("composer-fork-fills", fills);
    return fills;
  }, [targetShellMemory]);
  const projectList = useSidebarProjectList();
  const { expanded: expandedProjects, limits: projectThreadLimits } = useSyncExternalStore(projectList.subscribe, projectList.snapshot);
  const sidebarProjectKey = useCallback((workspaceId: string) => previewMode.preview || workspaceId === CHAT_WORKSPACE_ID ? workspaceId : unifiedProjectKey(executionTarget.id, workspaceId), [executionTarget.id, previewMode.preview]);
  const [selectedProject, setSelectedProject] = useOwnerState<SelectedProject | null>(scope, () => previewOn() ? CURRENT_PROJECT : null);
  const composerRef = useRef<ChipComposerHandle | null>(null);
  const composerFocusPending = useOwnerRef(scope, false);
  const composerDraftBook = sessionComposerDraftBook(executionTarget.id, previewMode.preview);
  executionTarget.memory.set(COMPOSER_DRAFTS_MEMORY_KEY, composerDraftBook);
  const [draftPreset, setDraftPreset] = useTargetMemory<DraftSessionPreset | undefined>(DRAFT_PRESET_MEMORY_KEY, () => undefined);
  const draftPresetRef = useRef(draftPreset);
  draftPresetRef.current = draftPreset;
  const pendingPresetRestore = useOwnerRef<string | undefined>(scope, undefined);
  const [composerInsertion, setComposerInsertion] = useOwnerState<{ owner: string | undefined; text: string }>(scope);
  const clearComposerInsertion = useCallback(() => setComposerInsertion(undefined), [scope]);
  const [selectedProvisionalSessionId, setSelectedProvisionalSessionId] = useTargetMemory<string | undefined>("provisional-session", () => undefined);
  const [dockSelection, setDockSelection] = useTargetMemory<DockScope>("dock-selection", () => {
    if (mdi && mdi.document.ref.draftId !== "initial") return conversationDockScope(mdi.document.ref, mdi.document.id, mdi.store.demo);
    const initialSnapshot = snapshotFrom(state);
    const started = isSnapshotStarted(initialSnapshot, undefined, state.model.history);
    const initialSelected = mdi?.document.ref.sessionId ? mdi.document.ref : started ? state.bootstrap?.selected : undefined;
    const project = initialSelected?.workspaceId ?? state.bootstrap?.selected?.workspaceId ?? mdi?.document.ref.workspaceId ?? state.model.workspaces?.activeWorkspaceId ?? null;
    return {
      target: executionTarget.id ?? "local",
      project,
      session: initialSelected?.sessionId ?? "draft:initial",
      ...(!initialSelected?.sessionId ? { draft: true } : {}),
    };
  });
  const dockSelectionRef = useOwnerRef(scope, dockSelection);
  const initialDockSelection = useOwnerRef(scope, true);
  const [freshView, setFreshView] = useOwnerState(scope, 0);
  const previewRef = useRef(previewMode.preview);
  previewRef.current = previewMode.preview;
  dockSelectionRef.current = dockSelection;
  const commitDockSelection = useCallback((scope: DockScope) => {
    initialDockSelection.current = false;
    dockSelectionRef.current = scope;
    if (!previewRef.current) dock.store.switchScope(scope, false);
    setDockSelection(scope);
  }, [scope, dock.store, setDockSelection]);
  const adoptDraftSession = useCallback(({
    sessionId,
    workspaceId,
    target,
    threadId,
    historyId,
    clearThreadRef = false,
    fromScope = dockSelectionRef.current,
    preview = false,
    submitted = false,
  }: {
    sessionId: string;
    workspaceId: string | null;
    target?: string;
    threadId?: string | undefined;
    historyId?: string | undefined;
    clearThreadRef?: boolean;
    fromScope?: DockScope;
    preview?: boolean;
    submitted?: boolean;
  }) => {
    const scope: DockScope = { target: target ?? fromScope.target, project: workspaceId, session: sessionId };
    let committed: DockScope = dockSelectionRef.current;
    const commit = () => {
      if (fromScope.draft === true) {
        dock.store.adoptDraft(scope, { scope: fromScope, preview });
      }
      // A late create receipt may finish after the operator selected another draft.
      if (dockSelectionRef.current.session !== fromScope.session || previewRef.current !== preview) {
        committed = dockSelectionRef.current;
        return;
      }
      if (mdi && !preview) {
        const document = mdi.store.getSnapshot().documents.find(doc => doc.id === mdi.document.id);
        if (document) {
          const draftOwner = document.ref.draftId === "initial" ? document.id : document.ref.draftId;
          if (draftOwner) {
            composerDraftBook.bindSession(draftOwner, sessionId);
            if (submitted) composerDraftBook.promoteToHistory(sessionId);
          }
          const nextRef: ConversationRef = {
            ...document.ref,
            targetId: executionTarget.id,
            workspaceId: workspaceId ?? undefined,
            sessionId,
            ...(submitted ? { draftId: undefined, noContextFiles: undefined } : {}),
            ...(clearThreadRef ? { threadId: undefined, historyId: undefined } : {}),
            ...(threadId !== undefined ? { threadId } : {}),
            ...(historyId !== undefined ? { historyId } : {}),
          };
          mdi.store.updateDocument(document.id, { ref: nextRef });
        }
      }
      if (!mdi && fromScope.draft) {
        composerDraftBook.bindSession(fromScope.session.replace(/^draft:/u, ""), sessionId);
        if (submitted) composerDraftBook.promoteToHistory(sessionId);
      }
      commitDockSelection(scope);
      committed = scope;
    };
    if (mdi) mdi.store.batch(commit);
    else commit();
    return committed;
  }, [composerDraftBook, dock.store, mdi?.store, mdi?.document.id, executionTarget.id, commitDockSelection]);
  const beginDockDraft = useCallback((project: string | null) => {
    initialDockSelection.current = false;
    const scope: DockScope = { target: executionTarget.id ?? "local", project, session: `draft:${createDraftId()}`, draft: true };
    dock.store.beginDraft(scope);
    setFreshView(value => value + 1);
    dockSelectionRef.current = scope;
    setDockSelection(scope);
    return scope;
  }, [scope, dock.store, executionTarget.id, setDockSelection]);
  // Exact drafts stay outside React; sidebar subscriptions belong to AppSidebar.
  const [draftSkills, setDraftSkills] = useOwnerState<ReadonlySet<string>>(scope, () => new Set());
  const [draftSkillSessionId, setDraftSkillSessionId] = useOwnerState<string | undefined>(scope, undefined);
  const [usedSkills, setUsedSkills] = useOwnerState<ReadonlySet<string>>(scope, () => new Set());
  const usedSkillsIdentityRef = useOwnerRef(scope, "");
  const onDraftSkillsChange = useCallback((names: ReadonlySet<string>, sessionId?: string) => {
    setDraftSkills(names);
    setDraftSkillSessionId(sessionId);
  }, [scope]);
  const onUsedSkillsChange = useCallback((identityKey: string, names: ReadonlySet<string>) => {
    if (usedSkillsIdentityRef.current !== identityKey) {
      usedSkillsIdentityRef.current = identityKey;
      setUsedSkills(names);
      return;
    }
    setUsedSkills((prev) => mergeUsedSkills(prev, names));
  }, [scope]);
  const onComposerDraftChange = useCallback((owner: string, draft: ComposerSnapshot) => {
    const current = mdi?.store.getSnapshot().documents.find(doc => doc.id === mdi.document.id);
    if (mdi && !current) return;
    const dockScope = dockSelectionRef.current;
    const prior = composerDraftBook.getRecord(owner);
    const newChat = (current?.ref.draftId !== undefined && (!previewRef.current || current.ref.draftId !== "initial" || current.ref.previewThreadId === "t0"))
      || (!mdi && (dockScope.draft || prior?.kind === "new-chat"));
    const workspaceId = current?.ref.workspaceId ?? dockScope.project ?? prior?.workspaceId ?? undefined;
    if (!newChat) {
      composerDraftBook.set(owner, draft, { kind: "session", workspaceId });
      return;
    }
    let key = current ? current.ref.draftId === "initial" ? current.id : current.ref.draftId! : prior?.key ?? dockScope.session.replace(/^draft:/u, "");
    if ((current?.ref.draftId === "initial" || key === "initial") && (snapshotHasPersistableDraft(draft) || draftPresetRef.current?.worktree)) {
      const previousKey = key;
      key = createDraftId();
      composerDraftBook.deleteDraft(previousKey);
      if (current) {
        mdi!.store.updateDocument(current.id, { ref: { ...current.ref, draftId: key, workspaceId }, title: draftTitlePreview(sanitizeDraftSnapshot(draft).text) ?? t("conversation.newChat") });
      } else commitDockSelection({ ...dockScope, session: `draft:${key}` });
    }
    composerDraftBook.set(key, draft, {
      kind: "new-chat", workspaceId, preset: draftPresetRef.current,
      sessionKind: current?.ref.sessionKind, chatSystemPrompt: current?.ref.chatSystemPrompt,
      noContextFiles: current?.ref.noContextFiles ?? prior?.noContextFiles,
    });
    const boundSessionId = current?.ref.sessionId ?? prior?.boundSessionId;
    if (boundSessionId) composerDraftBook.bindSession(key, boundSessionId);
  }, [composerDraftBook, mdi?.store, mdi?.document.id, commitDockSelection, t]);
  const changeDraftPreset = useCallback((preset: DraftSessionPreset) => {
    draftPresetRef.current = preset;
    setDraftPreset(preset);
    const current = mdi?.store.getSnapshot().documents.find(doc => doc.id === mdi.document.id);
    const owner = current ? current.ref.draftId === "initial" ? current.id : current.ref.draftId ?? current.ref.sessionId
      : dockSelectionRef.current.session.replace(/^draft:/u, "");
    const snapshot = composerRef.current?.getSnapshot() ?? composerDraftBook.get(owner) ?? emptySnapshot();
    if (owner && (!snapshotIsEmpty(snapshot) || (preset.worktree && (composerDraftBook.hydrated || current?.ref.draftId === "initial")))) {
      pendingPresetRestore.current = undefined;
      onComposerDraftChange(owner, snapshot);
    } else if (owner && !composerDraftBook.hydrated) pendingPresetRestore.current = owner;
  }, [composerDraftBook, mdi?.store, mdi?.document.id, onComposerDraftChange, setDraftPreset]);
  const onComposerDraftPublished = useCallback(() => {
    const current = mdi?.store.getSnapshot().documents.find(doc => doc.id === mdi.document.id);
    if (!current?.ref.draftId || (previewRef.current && current.ref.draftId === "initial" && current.ref.previewThreadId !== "t0")) return;
    if (!composerDraftBook.hydrated && current.ref.draftId !== "initial") return;
    const owner = current.ref.draftId === "initial" ? current.id : current.ref.draftId;
    // The first prompt still owns the provisional title when clearing the
    // composer. Avoid rebinding every dock panel to an empty draft in between.
    const title = composerDraftBook.getRecord(owner)?.titlePreview
      ?? composerDraftBook.getNewChatsSnapshot().find(row => row.key === owner)?.titlePreview
      ?? t("conversation.newChat");
    if (current.title === title) return;
    dock.store.setConversationTitle(title);
    mdi!.store.updateDocument(current.id, { title });
  }, [composerDraftBook, dock.store, mdi?.store, mdi?.document.id, t]);
  const onComposerDraftRestored = useCallback((record: ComposerDraftRecord) => {
    const current = mdi?.store.getSnapshot().documents.find(doc => doc.id === mdi.document.id);
    if (record.preset) {
      const sameDraft = current ? !current.ref.sessionId && current.ref.sessionKind !== "chat" && current.ref.workspaceId === record.workspaceId && current.ref.draftId === record.key
        : dockSelectionRef.current.draft && dockSelectionRef.current.project === record.workspaceId;
      const preset = { ...(sameDraft ? record.preset : withoutDraftWorktree(record.preset)), ...draftPresetRef.current };
      draftPresetRef.current = preset;
      setDraftPreset(preset);
    }
    if (current?.ref.draftId && (current.ref.noContextFiles !== record.noContextFiles ||
        (!current.ref.sessionKind && record.sessionKind) || (!current.ref.chatSystemPrompt && record.chatSystemPrompt))) {
      mdi!.store.updateDocument(current.id, { ref: { ...current.ref, noContextFiles: record.noContextFiles,
        sessionKind: current.ref.sessionKind ?? record.sessionKind, chatSystemPrompt: current.ref.chatSystemPrompt ?? record.chatSystemPrompt } });
    }
    if (pendingPresetRestore.current === record.key) {
      pendingPresetRestore.current = undefined;
      onComposerDraftChange(record.key, record.snapshot);
    }
    // A new fork is a user mutation; commit its editor normalization once.
    const owner = current ? current.ref.draftId === "initial" ? current.id : current.ref.draftId ?? current.ref.sessionId
      : dockSelectionRef.current.session.replace(/^draft:/u, "");
    if (owner && composerDraftBook.getRecord(owner)?.snapshot === record.snapshot && pendingForkFills.delete(record.snapshot)) {
      onComposerDraftChange(record.key, composerRef.current?.getSnapshot() ?? record.snapshot);
    }
  }, [composerDraftBook, mdi?.store, mdi?.document.id, onComposerDraftChange, pendingForkFills, setDraftPreset]);
  useEffect(() => {
    if (selectedHistoryId !== null) setSelectedProvisionalSessionId(undefined);
  }, [selectedHistoryId]);
  const historyStoreForTarget = useCallback((targetId: string | null) => {
    if (mdi) return mdi.store.history(targetId);
    const memory = fileTargets.scope(targetId, "app-shell").memory;
    const existing = memory.get("sidebarProjectHistory") as ProjectHistoryStore | undefined;
    if (existing) return existing;
    const created = new ProjectHistoryStore(targetId);
    memory.set("sidebarProjectHistory", created);
    return created;
  }, [fileTargets, mdi?.store]);
  const surface = useSurfaceDocument();
  const directoryRef = useRef(directory);
  useLayoutEffect(() => { directoryRef.current = directory; }, [directory]);
  const archiveStoreForTarget = useCallback((targetId: string | null) => {
    if (mdi) return mdi.store.archive(targetId);
    const memory = fileTargets.scope(targetId, "app-shell").memory;
    const preview = previewMode.preview;
    const key = preview ? "previewSessionArchive" : "sessionArchive";
    const existing = memory.get(key) as SessionArchiveCoordinator | undefined;
    if (existing) return existing;
    const coordinator = new SessionArchiveCoordinator(historyStoreForTarget(targetId), new ProvisionalThreadStore(), () => surface, undefined, () => {
      // The old single-document shell may have switched modes while the
      // receipt or undo was pending. Never apply it to the other source.
      const current = directoryRef.current;
      return (current instanceof PreviewDirectorySource) === preview ? current : undefined;
    });
    memory.set(key, coordinator);
    return coordinator;
  }, [fileTargets, historyStoreForTarget, mdi?.store, surface, previewMode.preview]);
  const archiveStore = archiveStoreForTarget(executionTarget.id);
  const { archivingIds, leavingIds, archivedIds, archivedPreviewThreads, archiveRevision: sharedArchiveRevision } =
    useSyncExternalStore(archiveStore.subscribe, archiveStore.getSnapshot);
  const targetStatus = executionTarget.inventory.statuses.find(status => status.id === executionTarget.id);
  const sidebarTargetConnected = executionTarget.id === null || targetStatus?.state === "connected";
  const projectHistories = useProjectHistories({
    client, preview: previewMode.preview, shared: historyStoreForTarget(executionTarget.id),
    generation: executionTarget.id === null ? undefined : targetStatus?.generation ?? 0,
  });
  const {
    cache: projectHistoryCache,
    load: loadProjectHistory,
    refresh: refreshProjectHistory,
    patchSession: patchProjectHistorySession,
    deletedSessions,
    removeSessions: removeHistorySessions,
    clear: clearProjectHistory,
  } = projectHistories;
  const observedHistorySessions = useRef<ReadonlySet<string>>(new Set());
  observedHistorySessions.current = new Set([
    ...(state.model.history?.entries ?? []),
    ...Object.values(projectHistoryCache).flatMap(bucket => bucket.model?.entries ?? []),
  ].flatMap(entry => entry.sessionId ? [entry.sessionId] : []));
  const expandProject = useCallback((workspaceId: string) => projectList.expand(sidebarProjectKey(workspaceId)), [projectList, sidebarProjectKey]);
  const collapseProject = useCallback((workspaceId: string) => projectList.collapse(sidebarProjectKey(workspaceId)), [projectList, sidebarProjectKey]);
  const [localPreviewDeletes, setLocalPreviewDeletes] = useState<ReadonlySet<string>>(EMPTY_IDS);
  const sharedPreviewDeletes = useSyncExternalStore(mdi?.store.subscribe ?? noSubscription, mdi ? () => mdi.store.deletedPreviewSessions : emptyIds);
  const previewDeletes = mdi ? sharedPreviewDeletes : localPreviewDeletes;
  const previewHiddenThreads = useMemo(() => new Set([
    ...archivedPreviewThreads, ...[...previewDeletes].filter(id => !id.startsWith("ph")),
  ]), [archivedPreviewThreads, previewDeletes]);
  const hiddenRecentIds = useMemo(() => new Set([
    ...archivingIds, ...(previewMode.preview ? previewHiddenThreads : archivedIds),
  ]), [archivingIds, archivedIds, previewHiddenThreads, previewMode.preview]);
  const excludedHistoryIds = useMemo(() => archivingIds.size
    ? new Set([...deletedSessions, ...archivingIds]) : deletedSessions, [deletedSessions, archivingIds]);
  const previewDeletedHistoryIds = useMemo(() => new Set([
    ...previewDeletes,
    ...Object.keys(PREVIEW_HISTORY_THREADS).filter(id => {
      const threadId = PREVIEW_HISTORY_THREADS[id]!;
      return previewDeletes.has(threadId) || archivingIds.has(threadId);
    }),
  ]), [previewDeletes, archivingIds]);
  const previewRenameId = useOwnerRef<string | undefined>(scope, undefined);
  const [continueChat, setContinueChat] = useOwnerState<{ sessionId: string; title: string } | null>(scope, null);
  const [sidebarDelete, setSidebarDelete] = useOwnerState<SidebarDelete | null>(scope, null);
  const [sidebarDeleting, setSidebarDeleting] = useOwnerState(scope, false);
  const sidebarDeleteBusy = useOwnerRef(scope, false);
  const [sidebarDeleteError, setSidebarDeleteError] = useOwnerState<unknown>(scope);
  const [localArchiveRevision, setArchiveRevision] = useOwnerState(scope, 0);
  const archiveRevision = localArchiveRevision + sharedArchiveRevision;
  const [historyGroup, setHistoryGroup] = useOwnerState<WorkspaceId | undefined>(scope);
  const contextWorkspaceId = (mdi?.document.ref.workspaceId as WorkspaceId | undefined) ?? state.model.workspaces?.activeWorkspaceId ?? state.bootstrap?.selected.workspaceId;
  const contextWorkspaceRef = useOwnerRef(scope, contextWorkspaceId);
  contextWorkspaceRef.current = contextWorkspaceId;
  const historyWorkspaceId = historyGroup ?? contextWorkspaceId;
  const historyWorkspaceRef = useOwnerRef(scope, historyWorkspaceId);
  historyWorkspaceRef.current = historyWorkspaceId;
  /** 历史页的全量会话模型（含已归档）；进入历史页时懒加载，归档动作后刷新。 */
  const historySessionId = snapshotFrom(state)?.sessionId;
  const historyAuthority = state.clientState?.connection.authorityEpoch;
  const historyOwner = useMemo(() => ({ scope }), [scope, client, historySessionId, historyAuthority, resolvedLanguage, previewMode.preview]);
  const [historyCatalog, setHistoryCatalog] = useOwnerState<{ workspaceId: WorkspaceId | undefined; model: SessionHistoryReadModel }>(historyOwner);
  const historyRead = useMemo(() => secondaryRead(client, "history.list", {
    workspaceId: historyWorkspaceId, sessionId: historySessionId, locale: resolvedLanguage,
  }, { limit: PROJECT_THREADS_QUERY_MAX, ...(historyWorkspaceId === undefined ? {} : { workspaceId: historyWorkspaceId }) }),
  [client, historyWorkspaceId, historySessionId, resolvedLanguage, historyAuthority]);
  const catalogModel = previewMode.preview ? undefined : historyCatalog?.workspaceId === historyWorkspaceId && historyCatalog
    ? historyCatalog.model : historyRead.peek();
  const historyAll = useMemo(() => {
    if (!catalogModel || !archivedIds.size) return catalogModel;
    return { ...catalogModel, entries: catalogModel.entries.map(entry =>
      isArchiving(archivedIds, entry) ? { ...entry, status: "archived" as const } : entry) };
  }, [catalogModel, archivedIds]);
  const initialPreview = defaultPreviewSelection();
  const [previewProjectId, setPreviewProjectId] = useOwnerState(scope, mdi?.document.ref.previewProjectId ?? initialPreview.projectId);
  const [previewThreadId, setPreviewThreadId] = useOwnerState(scope, mdi?.document.ref.previewThreadId ?? initialPreview.threadId);
  const [previewDeckWait, setPreviewDeckWait] = useOwnerState<ThreadWaitKind | undefined>(scope, "plan");
  useLayoutEffect(() => {
    if (previewThreadId === "t3" && mdi?.active !== false) previewDirectory?.setDeckWait(previewDeckWait);
  }, [previewDirectory, previewDeckWait, previewThreadId, mdi?.active]);
  const { settings: appSettings, update: updateAppSettings } = useAppSettings();
  const theme = appSettings.theme;
  useLayoutEffect(() => { if (!mdi || mdi.active) applyTypography(appSettings); }, [mdi?.active, appSettings.uiFontFamily, appSettings.uiFontSize, appSettings.terminalFontFamily, appSettings.terminalFontSize, appSettings.outputFontFamily, appSettings.outputFontSize]);
  const sidebarWidth = mdi?.store.getSnapshot().sidebarWidth ?? dockLayout.left.width;
  const splitRatio = dockLayout.left.ratio;
  const sideOpen = dockLayout.right.visible;
  const bottomOpen = dockLayout.bottom.expanded;
  const bottomVisible = dockLayout.bottom.visible;
  const panelWidth = mdi?.store.getSnapshot().panelWidth ?? dockLayout.right.size;
  const bottomHeight = mdi?.store.getSnapshot().bottomHeight ?? dockLayout.bottom.size;
  const resizeRegion = (region: "left" | "right" | "bottom", size: number) => {
    if (dock.store.getSnapshot().preferences.locked) return;
    if (mdi) mdi.store.shared(region === "left" ? { sidebarWidth: size } : region === "right" ? { panelWidth: size } : { bottomHeight: size });
    dock.store.dispatch({ type: "resize", region, size });
  };
  const setSidebarWidth = (size: number) => resizeRegion("left", size);
  const setSplitRatio = (ratio: number) => dock.store.dispatch({ type: "resize", region: "left", ratio });
  const setSideOpen = (visible: boolean) => dock.store.dispatch({ type: "region", region: "right", visible });
  const setBottomOpen = (expanded: boolean) => dock.store.dispatch({ type: "bottomExpanded", expanded });
  const setBottomVisible = (visible: boolean) => dock.store.dispatch({ type: "region", region: "bottom", visible });
  const setPanelWidth = (size: number) => resizeRegion("right", size);
  const setBottomHeight = (size: number) => resizeRegion("bottom", size);
  const setSideTab = (tab: SideTab) => dock.store.dispatch({ type: "open", panel: tab === "preview" ? "browser" : tab });
  const setBottomTab = (tab: BottomTab) => dock.store.dispatch({ type: "open", panel: tab });
  const [paletteOpen, setPaletteOpen] = useOwnerState(scope, false);
  const [paletteQuery, setPaletteQuery] = useOwnerState(scope, "");
  const [sessionActionError, setSessionActionError] = useOwnerState<string | undefined>(scope, undefined);
  /** 后台 session.create 进行中：欢迎区先出现，composer 可输入；发送时再等这条 Promise。 */
  const [creatingSession, setCreatingSession] = useOwnerState(scope, false);
  const [draftWorktree, setDraftWorktree] = useOwnerState<DraftWorktreeChoice>(scope);
  const worktreeController = useOwnerRef<AbortController | undefined>(scope, undefined);
  useLayoutEffect(() => () => worktreeController.current?.abort(), [scope]);
  const provisionalStore = archiveStore.provisional;
  const provisionalThreadsBySession = useSyncExternalStore(provisionalStore.subscribe, provisionalStore.getSnapshot);
  const setProvisionalThreadsBySession = provisionalStore.setCache;
  const onComposerSubmitted = useCallback((sessionId: string, title?: string) => {
    const current = mdi?.store.getSnapshot().documents.find(doc => doc.id === mdi.document.id);
    const ownsSession = current ? current.ref.sessionId === sessionId : dockSelectionRef.current.session === sessionId;
    const stored = composerDraftBook.getRecord(sessionId);
    const owner = current?.ref.draftId === "initial" ? current.id : current?.ref.draftId ?? (stored?.kind === "new-chat" ? stored.key : undefined);
    const newChat = owner !== undefined;
    if (ownsSession && owner) {
      const nextDraft = composerRef.current?.getSnapshot() ?? emptySnapshot();
      composerDraftBook.set(owner, nextDraft, {
        kind: "new-chat", workspaceId: current?.ref.workspaceId ?? stored?.workspaceId ?? dockSelectionRef.current.project ?? undefined,
        preset: draftPresetRef.current ?? stored?.preset, noContextFiles: current?.ref.noContextFiles ?? stored?.noContextFiles,
      });
      composerDraftBook.bindSession(owner, sessionId);
      if (snapshotIsEmpty(nextDraft)) composerDraftBook.deleteDraft(owner);
    }
    composerDraftBook.promoteToHistory(sessionId);
    if (ownsSession) {
      draftPresetRef.current = undefined;
      setDraftPreset(undefined);
      if (current?.ref.draftId) mdi!.store.updateDocument(current.id, { ref: { ...current.ref, draftId: undefined, noContextFiles: undefined } });
    }
    const workspaceId = current?.ref.workspaceId ?? dockSelectionRef.current.project;
    if (newChat && ownsSession && title && workspaceId) {
      provisionalStore.setCache(previous => ({ ...previous, [sessionId]: {
        ...previous[sessionId], workspaceId: workspaceId as WorkspaceId, sessionId: sessionId as SessionId,
        title: previous[sessionId]?.submitted ? previous[sessionId]!.title : title,
        titleState: previous[sessionId]?.titleState ?? "missing", running: true, submitted: true,
      } }));
    }
  }, [composerDraftBook, mdi?.store, mdi?.document.id, provisionalStore, setDraftPreset]);
  const promoteObservedDrafts = useCallback(() => {
    for (const draft of composerDraftBook.getNewChatsSnapshot()) {
      if (draft.boundSessionId && observedHistorySessions.current.has(draft.boundSessionId)) onComposerSubmitted(draft.boundSessionId);
    }
  }, [composerDraftBook, onComposerSubmitted]);
  useEffect(() => {
    let cancelled = false;
    const rescued = previewMode.preview ? Promise.resolve() : mergeRescueIntoPersistence();
    void rescued.then(() => composerDraftBook.hydrateMetadata(zhRef.current)).then(() => {
      if (!cancelled) promoteObservedDrafts();
    }).catch(() => { void composerDraftBook.hydrateMetadata(zhRef.current); });
    return () => { cancelled = true; };
  }, [composerDraftBook, previewMode.preview, promoteObservedDrafts]);
  useEffect(() => { promoteObservedDrafts(); }, [projectHistoryCache, state.model.history, promoteObservedDrafts]);
  /** In-flight unarchive commands; a second click on the same row is a no-op. */
  const unarchiveBusyThreadIdsRef = useOwnerRef<ReadonlySet<string>>(scope, new Set());
  /** 左上菜单「新建项目」：递增后 WorkbenchCanvas 打开已有创建项目对话框。 */
  const [createProjectNonce, setCreateProjectNonce] = useOwnerState(scope, 0);
  const sessionCreateWaitRef = useOwnerRef<Promise<NewSessionWaitResult> | null>(scope, null);
  const [shellNotice, setShellNotice] = useOwnerState<{ text: string; icon: IconName; sticky?: boolean; partialDeletion?: { title: string; details: string } } | null>(scope, null);
  const [compactPending, setCompactPending] = useOwnerState(scope, false);
  /** 单调请求 token + 已取消 token 集合：避免并发 /compact 时旧回执清空新压缩态或覆盖取消状态。 */
  const compactTokenRef = useOwnerRef(scope, 0);
  const compactCancelledTokensRef = useOwnerRef<Set<number>>(scope, new Set());
  const beginCompact = useCallback(() => {
    const token = ++compactTokenRef.current;
    setCompactPending(true);
    return token;
  }, [scope]);
  const endCompact = useCallback((token?: number) => {
    const effective = token ?? compactTokenRef.current;
    compactCancelledTokensRef.current.delete(effective);
    if (compactTokenRef.current !== effective) return;
    setCompactPending(false);
  }, [scope]);
  const isCompactCancelled = useCallback((token?: number) => {
    const effective = token ?? compactTokenRef.current;
    return compactCancelledTokensRef.current.has(effective);
  }, [scope]);
  const [telemetryRefreshToken, setTelemetryRefreshToken] = useOwnerState(scope, 0);
  const refreshViewedTelemetry = useCallback(() => {
    setTelemetryRefreshToken((value) => value + 1);
  }, [scope]);
  const [paletteInventory, setPaletteInventory] = useOwnerState<DrawerItem[]>(scope, []);
  const paletteRef = useRef<CommandPaletteHandle>(null);
  const [openMenu, setOpenMenu] = useOwnerState<string | null>(scope, null);
  const [ompMenuOpen, setOmpMenuOpen] = useOwnerState(scope, false);
  const ompMenuAnchorRef = useRef<HTMLButtonElement>(null);
  /** 左栏（rail）折叠态：归壳持有，因为收起后头像要回落到侧栏底部。 */
  const [localRailCollapsed, setLocalRailCollapsed] = useState(false);
  const railCollapsed = mdi?.store.getSnapshot().railCollapsed ?? localRailCollapsed;
  const setRailCollapsed = (value: boolean | ((previous: boolean) => boolean)) => { const next = typeof value === "function" ? value(railCollapsed) : value; if (mdi) mdi.store.shared({ railCollapsed: next }); else setLocalRailCollapsed(next); };
  /* 头像在两处之间搬家时由固定层的「幽灵」承载：它落在目标头像的矩形上，所以
     两处真身不必同时可见，也不会跟着侧栏整体位移滑进来。 */
  const railAvatarRef = useRef<HTMLElement | null>(null);
  const footerAvatarRef = useRef<HTMLElement | null>(null);
  const footerBoxRef = useRef<HTMLElement | null>(null);
  const identityFlight = useIdentityFlight({ collapsed: railCollapsed, profile, railAvatarRef, footerAvatarRef, footerRef: footerBoxRef, enabled: !mdi });
  const setRailCollapsedWithFlight = (next: boolean) => {
    /* 先量源头像，再改状态：改完它就被 56px 的裁切带走了。 */
    identityFlight.begin(next);
    setRailCollapsed(next);
  };
  /* 收起会把锚点按钮搬到侧栏底部，留着打开的菜单会停在旧位置。 */
  useEffect(() => {
    if (!railCollapsed) return;
    setOmpMenuOpen((value) => (value ? false : value));
  }, [scope, railCollapsed]);
  const [dialog, setDialog] = useOwnerState<ShellDialog | null>(scope, null);
  /** 归档确认仅在偏好开启且不处于共享免提示期时显示。 */
  const [archivePending, setArchivePending] = useOwnerState<ArchivePending | null>(scope, null);
  const [archiveSuppressChecked, setArchiveSuppressChecked] = useOwnerState(scope, true);

  const [trail, setTrail] = useOwnerState<Route[]>(scope, [state.route]);
  const lastPageRoute = useOwnerRef<SecondaryRoute>(scope, "home");
  const workspaceActionQueue = useMemo(() => createSerialTaskQueue(), [scope]);
  const navigationGate = useMemo(() => createResumeGenerationGate(), [scope]);
  useLayoutEffect(() => () => { navigationGate.next(); }, [navigationGate]);
  useEffect(() => {
    if (state.route === "home") navigationGate.next();
  }, [navigationGate, state.route]);
  if (isSecondary(state.route)) lastPageRoute.current = state.route;
  /* Chat and Canvas are the workbench's two modes. Pages remember the one the
     user left, so their 「工作台」 entry and back button wear its icon and return to it. */
  const lastWorkbenchMode = useOwnerRef<WorkbenchMode>(scope, state.route === "canvas" ? "canvas" : "workbench");
  if (state.route === "workbench" || state.route === "canvas") lastWorkbenchMode.current = state.route;
  const wantPage = isSecondary(state.route) && (!mdi || mdi.active);
  const { shown: deferredPage, phase: shellPhase } = useDeferredKey(wantPage);
  const showPage = motionReduced() ? wantPage : deferredPage;
  const workbenchHidden = showPage && (!mdi || mdi.view?.placement === "main");
  const focusPendingComposer = useCallback(() => {
    if (!composerFocusPending.current || workbenchHidden || (mdi && (!mdi.active || !mdi.visible))) return;
    if (!composerRef.current) return;
    composerRef.current.focus({ preventScroll: true });
    composerFocusPending.current = false;
  }, [scope, workbenchHidden, mdi?.active, mdi?.visible, state.route]);
  useLayoutEffect(() => { if (mdi) mdi.store.updateDocument(mdi.document.id, { page: showPage, pagePhase: shellPhase }); }, [mdi?.store, mdi?.document.id, showPage, shellPhase]);
  const pageRoute = isSecondary(state.route) ? state.route : lastPageRoute.current;
  const pageMeta = SECONDARY_META[pageRoute];
  const shellClass = pagePhaseClass(shellPhase);
  const layout = useWorkbenchLayout({ collapsed: mdi ? true : collapsed, sidebarWidth, sideOpen: mdi ? false : sideOpen, panelWidth, bottomVisible: mdi ? false : bottomVisible, bottomOpen, bottomHeight, railMode: dockLayout.rail.mode, railWidth: dockLayout.rail.width }, !workbenchHidden);
  const toggleSidebar = useCallback(() => {
    beforeConversationLayoutChange();
    // Closing a panel releases only its own priority: a narrow window may be
    // showing the right panel as a drawer, and collapsing the sidebar must not
    // hand that drawer's priority back to the layout solver.
    if (mdi ? !collapsed : layout.sidebarShown) { setCollapsed(true); layout.releaseFocus("sidebar"); }
    else { setCollapsed(false); layout.focusPanel("sidebar"); }
  }, [collapsed, mdi, layout.sidebarShown, layout.focusPanel, layout.releaseFocus]);
  const openSide = useCallback(() => {
    beforeConversationLayoutChange();
    setSideOpen(true);
    layout.focusPanel("side");
  }, [layout.focusPanel]);
  const closeSide = useCallback(() => {
    beforeConversationLayoutChange();
    setSideOpen(false);
    layout.releaseFocus("side");
  }, [layout.releaseFocus]);
  const toggleSide = useCallback(() => {
    if (mdi ? sideOpen : layout.sideShown) closeSide();
    else openSide();
  }, [mdi, sideOpen, layout.sideShown, closeSide, openSide]);
  const changeBottomOpen = useCallback((open: boolean) => {
    beforeConversationLayoutChange();
    setBottomOpen(open);
    if (open) { setBottomVisible(true); layout.focusPanel("bottom"); }
    else layout.releaseFocus("bottom");
  }, [layout.focusPanel, layout.releaseFocus]);
  const changeBottomVisible = useCallback((visible: boolean) => {
    beforeConversationLayoutChange();
    setBottomVisible(visible);
    if (visible && !layout.bottomVisible) {
      setBottomOpen(true);
      layout.focusPanel("bottom");
    } else if (visible && layout.bottomOpen) {
      layout.focusPanel("bottom");
    } else {
      layout.releaseFocus("bottom");
    }
  }, [layout.bottomVisible, layout.bottomOpen, layout.focusPanel, layout.releaseFocus]);
  const toggleBottom = useCallback(() => {
    if (!(mdi ? bottomVisible : layout.bottomVisible) || !(mdi ? bottomOpen : layout.bottomOpen)) {
      setBottomVisible(true);
      changeBottomOpen(true);
      return;
    }
    changeBottomOpen(false);
  }, [mdi, bottomVisible, bottomOpen, layout.bottomVisible, layout.bottomOpen, changeBottomOpen]);
  useEffect(() => {
    const open = (event: Event) => {
      const panel = (event as CustomEvent<{ panel: PanelId }>).detail.panel;
      const location = locatePanel(dock.store.getSnapshot().layout, panel);
      layout.focusPanel(location?.region === "left" ? "sidebar" : location?.region === "right" ? "side" : location?.region === "bottom" ? "bottom" : null);
    };
    window.addEventListener("omp:dock-open", open);
    return () => window.removeEventListener("omp:dock-open", open);
  }, [dock.store, layout.focusPanel]);
  /* dock-engine 的 region 动作（视图菜单勾选、快捷键、拖拽入坞）提交后广播。
     菜单路径过去只改 `dockLayout.*.visible`，没给布局求解器聚焦优先级，
     窄窗下 `fitWorkbench` 会把这个刚打开的侧栏裁掉。这里复用顶栏按钮同一条
     机制：可见 → 抢优先级；不可见 → 只释放它自己那一个。 */
  useEffect(() => {
    const region = (event: Event) => {
      const detail = (event as CustomEvent<{ region?: DockRegion; visible?: boolean }>).detail;
      if (detail === undefined || detail.region === undefined) return;
      if (mdi && detail.region === "left") mdi.store.shared({ sidebarVisible: detail.visible === true });
      const panel = layoutPanelForRegion(detail.region);
      if (panel === null) return;
      if (detail.visible === true) layout.focusPanel(panel);
      else layout.releaseFocus(panel);
    };
    window.addEventListener("omp:dock-region", region);
    return () => window.removeEventListener("omp:dock-region", region);
  }, [layout.focusPanel, layout.releaseFocus]);
  const [trailAt, setTrailAt] = useOwnerState(scope, 0);
  const [capNonce, setCapNonce] = useOwnerState(scope, 0);
  const [settingsNonce, setSettingsNonce] = useOwnerState(scope, 0);
  const [mcNonce, setMcNonce] = useOwnerState(scope, 0);
  const snapshot = snapshotFrom(state);
  const pendingInteraction = state.clientState?.interaction.pending ?? null;
  useFormInteractionLifecycle(pendingInteraction);
  const residentModel = state.clientState?.entities.residents;
  // `?? []` 每次渲染都是新数组身份，而下面两个通知 effect 都依赖它 ——
  // 流式期间没有 resident 模型时会每帧重建一次 setTimeout。用模块级常量。
  const residentRows = residentModel?.residents ?? NO_RESIDENT_ROWS;
  const runtime = state.clientState?.connection.runtime ?? state.bootstrap?.runtime;
  const capabilities = usableCapabilityManifest(
    state.model.capabilities,
    state.clientState?.connection.capabilityManifest,
    state.bootstrap?.capabilityManifest,
  );
  const environment = state.model.environment;
  const runtime195 = useRuntime195Value({ upstreamVersion: runtime?.upstreamVersion, runtimeVersion: runtime?.runtimeVersion, manifest: capabilities, preview: previewMode.preview });
  const hubWorkspaceId = previewMode.preview ? undefined : selectedProject?.id;
  const hubFileIndex = useMemo(
    () => (previewMode.preview || hubWorkspaceId === undefined
      ? undefined
      : createWorkspaceFileIndex(workspaceDirectoryLister(client, hubWorkspaceId as WorkspaceId))),
    [previewMode.preview, client, hubWorkspaceId],
  );
  useEffect(() => {
    if (hubFileIndex === undefined || hubWorkspaceId === undefined) return;
    return followWorkspaceFileIndex(client, hubWorkspaceId as WorkspaceId, hubFileIndex);
  }, [client, hubWorkspaceId, hubFileIndex]);
  const fetchHubMentions = useCallback(async (trigger: "@" | "/" | "^", query: string) => {
    if (trigger === "/") return [];
    if (previewMode.preview) return previewMentions(trigger, query, zh);
    try {
      return await sessionWait(() => loadMentions(client, trigger, query, hubFileIndex));
    } catch {
      return [];
    }
  }, [previewMode.preview, client, hubFileIndex, zh]);
  const selected = (() => {
    if (selectedHistoryId && deletedSessions.has(selectedHistoryId)) return undefined;
    const fromModel = state.model.history?.entries.find((entry) => entry.historyId === selectedHistoryId);
    const fromAll = historyAll?.entries.find((entry) => entry.historyId === selectedHistoryId);
    const fromProject = Object.values(projectHistoryCache)
      .flatMap((historyState) => historyState.model?.entries ?? [])
      .find((entry) => entry.historyId === selectedHistoryId);
    const base = fromProject ?? fromModel ?? fromAll;
    return base?.sessionId === undefined
      ? base
      : bestSessionHistoryEntry([fromProject, fromModel, fromAll], base.sessionId);
  })();
  const viewedSessionId = selected?.sessionId ?? snapshot?.sessionId;
  const deletionView = useOwnerRef(scope, { historyId: selectedHistoryId, sessionId: dockSelection.draft ? undefined : dockSelection.session });
  deletionView.current = { historyId: selectedHistoryId, sessionId: selectedProvisionalSessionId ?? (dockSelection.draft ? undefined : dockSelection.session) };
  const btwTargetId = selectedProvisionalSessionId ?? viewedSessionId;
  const btwTargetRef = useOwnerRef(scope, { sessionId: btwTargetId, threadId: selected?.threadId });
  btwTargetRef.current = { sessionId: btwTargetId, threadId: selected?.threadId };
  const prepareBtwTarget = useCallback(async () => {
    const target = btwTargetRef.current;
    await sessionWait(() => ensureSelectedSessionActive(client, {
      ...(target.sessionId ? { selectedSessionId: target.sessionId as SessionId } : {}),
      ...(target.threadId ? { selectedThreadId: target.threadId } : {}),
    }));
    if (target.sessionId !== btwTargetRef.current.sessionId) throw new Error(zhRef.current ? "已切换会话，请在当前会话重新提问" : "Session switched; ask again in the current session");
  }, [client]);
  /* BTW 旁路问答：状态挂在 AppShell 而不是 WorkbenchCanvas —— 回首页会卸载
     WorkbenchCanvas，浮窗不该跟着消失。演示轮次只改本地 UI，不碰 Host。 */
  const [btwDemoRound, setBtwDemoRound] = useOwnerState(scope, 1);
  const btwOnBranchedRef = useOwnerRef<(sessionId: string) => Promise<boolean>>(scope, async () => false);
  const btwSession = useBtwSession({
    ...(btwTargetId ? { sessionId: btwTargetId } : {}),
    targetActive: !btwTargetId || btwTargetId === snapshot?.sessionId,
    prepareTarget: prepareBtwTarget,
    snapshot: previewMode.preview
      ? previewBtwSnapshot(btwDemoRound, zh)
      : (state.clientState?.entities.btw ?? null),
    client,
    preview: previewMode.preview,
    previewQuestion: getPreviewBtwQuestion(zh),
    mainStreaming: !previewMode.preview && snapshot?.isStreaming === true,
    canCommand: snapshot !== undefined && runtime?.status === "connected",
    onBranched: async (sessionId) => {
      await sessionWait(() => btwOnBranchedRef.current(sessionId));
    },
  });
  const previousBtw = useOwnerRef<typeof btwSession.snapshot>(scope, null);
  useEffect(() => {
    const current = state.clientState?.entities.btw ?? null;
    const previous = previousBtw.current;
    previousBtw.current = current;
    if (!previewMode.preview && current?.status === "completed" && previous?.status === "running"
      && current.ephemeralId === previous.ephemeralId && !dock.hosts.get("btw").snapshot().visible) {
      setShellNotice({ text: t("btw.answerReady"), icon: "check" });
    }
  }, [scope, state.clientState?.entities.btw?.status, state.clientState?.entities.btw?.ephemeralId, previewMode.preview, dock.hosts, t]);
  /** Approval mode for Settings → Permissions (plan §5.6); never optimistic. */
  const approvalMode: ApprovalMode = snapshot?.approvalMode ?? "yolo";
  const setApprovalMode = useCallback(
    (mode: ApprovalMode) => {
      if (snapshot === undefined) return;
      void sessionAction(() => (async () => {
        try {
          const handle = await sessionWait(() => client.command("permissions.mode.set", { mode }));
          const result = await sessionWait(() => waitReceipt<{
            readonly syncStatus?: "complete" | "partial";
            readonly failedSessions?: number;
          }>(client, handle.requestId));
          if (result.syncStatus === "partial") {
            setSessionActionError(zhRef.current ? `权限模式仅同步到部分 Runtime（${result.failedSessions ?? 0} 个失败），请稍后重试。` : `Permission mode synced to only some Runtimes (${result.failedSessions ?? 0} failed); please try again later.`);
            return;
          }
          setSessionActionError(undefined);
        } catch (error) {
          setSessionActionError(hostErrorMessage(error, zhRef.current ? "切换权限模式失败" : "Failed to switch permission mode"));
        }
      })());
    },
    [client, snapshot],
  );
  /** Settings → Permissions: clear every remembered approval (`/forget-approvals`). */
  const forgetApprovals = useCallback(async () => {
    if (snapshot === undefined) throw new Error("No Runtime session");
    const handle = await sessionWait(() => client.command("approvals.forget", { sessionId: snapshot.sessionId }));
    await sessionWait(() => waitReceipt(client, handle.requestId));
  }, [client, snapshot]);
  const runtimeSettingsCanSet = (() => {
    const entry = capabilities?.capabilities.find((capability) => capability.id === "runtime.settings.set");
    if (!entry || entry.grade === "unavailable") return false;
    if (state.clientState?.connection.resyncRequired) return false;
    if (runtime?.classification === "limited-system") return false;
    return true;
  })();
  const setRuntimeSetting = useCallback(async (key: StudioRuntimeSettingKey, value: StudioRuntimeSettingValue, persist = true): Promise<void> => {
    const input = { key, value, persist } as CommandInput<"runtime.settings.set">;
    const handle = await sessionWait(() => client.command("runtime.settings.set", input));
    await sessionWait(() => waitReceipt(client, handle.requestId));
  }, [client]);
  const runtimeSettings = runtimeSettingsPropsOf(snapshot, runtimeSettingsCanSet, setRuntimeSetting);
  const snapshotStarted = isSnapshotStarted(snapshot, provisionalThreadsBySession, state.model.history);
  useEffect(() => {
    if (draftWorktree && "state" in draftWorktree && draftWorktree.state.phase === "ready" && (snapshot?.isStreaming || snapshotStarted)) setDraftWorktree(undefined);
  }, [draftWorktree, snapshot?.isStreaming, snapshotStarted, setDraftWorktree]);
  useLayoutEffect(() => {
    if (state.loading && !previewMode.preview) return;
    if (previewMode.preview) {
      dock.store.switchScope(mdi ? conversationDockScope({ ...mdi.document.ref, previewProjectId, previewThreadId }, mdi.document.id, true) : { target: "preview", project: previewProjectId, session: previewThreadId }, true);
      return;
    }
    let scope = dockSelectionRef.current;
    let switched = false;
    if (!creatingSession && selectedHistoryId === null) {
      const candidateSession = initialDockSelection.current
        ? (state.clientState?.connection.selected?.sessionId ?? state.bootstrap?.selected.sessionId ?? snapshot?.sessionId)
        : (scope.draft && mdi?.document.ref.draftId && snapshotStarted ? snapshot?.sessionId : undefined);
      const session = candidateSession && !deletedSessions.has(candidateSession) ? candidateSession : undefined;
      const project = mdi?.document.ref.workspaceId ?? state.model.workspaces?.activeWorkspaceId ?? state.bootstrap?.selected.workspaceId ?? scope.project;
      // A root client may still publish another resident while a new draft is opening.
      // Only an explicit create/submit receipt can bind a named draft.
      const namedDraft = mdi?.document.ref.draftId && mdi.document.ref.draftId !== "initial" && isUnboundDraftRef(mdi.document.ref);
      const canPromote = !namedDraft && (initialDockSelection.current ? (!scope.draft || snapshotStarted) : snapshotStarted);
      if (session && canPromote && (scope.session !== session || scope.project !== project)) {
        const formal: DockScope = { target: executionTarget.id ?? scope.target, project, session };
        if (scope.draft) {
          scope = adoptDraftSession({ sessionId: formal.session, workspaceId: formal.project, target: formal.target, fromScope: scope, submitted: true });
        } else {
          commitDockSelection(formal);
          scope = formal;
        }
        switched = true;
      } else if (scope.draft && project !== null && scope.project !== project) {
        scope = { ...scope, project };
        dockSelectionRef.current = scope;
        setDockSelection(scope);
      }
      if (initialDockSelection.current && session && project && !scope.draft) initialDockSelection.current = false;
    }
    if (!creatingSession && selected?.sessionId && !deletedSessions.has(selected.sessionId) && selected.sessionId !== scope.session) {
      const formal: DockScope = {
        target: executionTarget.id ?? "local",
        project: residentRows.find(row => row.sessionId === selected.sessionId)?.workspaceId ?? selectedProject?.id ?? scope.project,
        session: selected.sessionId,
      };
      if (scope.draft) {
        scope = adoptDraftSession({
          sessionId: formal.session,
          workspaceId: formal.project,
          target: formal.target,
          threadId: selected.threadId,
          historyId: selected.historyId,
          fromScope: scope,
          submitted: true,
        });
      } else {
        if (mdi) {
          const document = mdi.store.getSnapshot().documents.find(doc => doc.id === mdi.document.id);
          if (document && !document.ref.draftId) {
            mdi.store.updateDocument(document.id, {
              ref: {
                ...document.ref,
                targetId: executionTarget.id,
                workspaceId: formal.project ?? document.ref.workspaceId,
                sessionId: formal.session,
                ...(selected.threadId ? { threadId: selected.threadId, historyId: selected.historyId } : {}),
              },
            });
          }
        }
        commitDockSelection(formal);
        scope = formal;
      }
      switched = true;
    }
    if (!switched) dock.store.switchScope(scope, false);
  }, [dock.store, adoptDraftSession, commitDockSelection, dockSelection, previewMode.preview, previewProjectId, previewThreadId, mdi, mdi?.document.id, mdi?.document.ref, selected?.sessionId, selected?.threadId, selected?.historyId, selectedHistoryId, selectedProject?.id, residentRows, deletedSessions, creatingSession, executionTarget.id, snapshot?.sessionId, snapshotStarted, state.bootstrap?.selected?.sessionId, state.bootstrap?.selected?.workspaceId, state.model.workspaces?.activeWorkspaceId, state.clientState?.connection.selected?.sessionId, state.loading]);

  const { agents: viewedAgents, ready: persistedAgentsReady } = usePersistedSessionAgents({
    preview: previewMode.preview,
    client,
    sessionId: viewedSessionId,
    liveSessionId: snapshot?.sessionId,
    liveAgents: snapshot?.agents,
  });
  const hubRuntimeConnected =
    runtime?.status === "connected"
    && (viewedSessionId === undefined || viewedSessionId === snapshot?.sessionId);
  const hubCanSend = (() => {
    const entry = capabilities?.capabilities.find((item) => item.id === "agent.send");
    if (!entry || entry.grade === "unavailable") return false;
    if (state.clientState?.connection.resyncRequired) return false;
    if (runtime?.classification === "limited-system") return false;
    if (!hubRuntimeConnected) return false;
    return true;
  })();
  // The document that submitted the operation may have been replaced by a draft.
  // Each mounted shell adopts its own project's refreshed active list.
  const activeHistory = contextWorkspaceId && projectHistoryCache[contextWorkspaceId];
  useEffect(() => {
    const history = state.model.history;
    if (!history || !archivedIds.size) return;
    const next = withoutDeletedSessions(history, archivedIds);
    if (next !== history) onHistoryChange(next);
  }, [archivedIds, state.model.history, onHistoryChange]);
  useEffect(() => {
    if (sharedArchiveRevision && activeHistory && activeHistory.status === "ready" && activeHistory.model) {
      onHistoryChange(activeHistory.model);
    }
  }, [sharedArchiveRevision, activeHistory, onHistoryChange]);
  const wantHistoryAll = state.route === "history" && !previewMode.preview;
  useEffect(() => {
    if (!wantHistoryAll) return;
    let cancelled = false;
    void sessionAction(() => historyRead.refresh()
      .then((all) => {
        if (!cancelled) setHistoryCatalog({ workspaceId: historyWorkspaceId, model: all });
      })
      .catch(() => {
        // 加载失败保留现有模型；归档/取消归档动作后也会刷新。
      }));
    return () => {
      cancelled = true;
    };
  }, [wantHistoryAll, historyRead, historyWorkspaceId, sharedArchiveRevision]);
  const previewThread = findPreviewThread(previewThreadId, zh, previewProjectId);
  /** 顶栏「归档」目标：当前选中的历史会话，或驻留 Runtime 上的会话。
      进行中的会话也可以归档：Host 会先停止再移走文件。 */
  const residentSessionId = snapshot?.sessionId;
  const standaloneDraft = !mdi && !previewMode.preview && dockSelection.draft === true && freshView > 0
    && selectedHistoryId === null && selectedProvisionalSessionId === undefined;
  const archiveTargetBase = standaloneDraft ? undefined : selected
    ?? state.model.history?.entries.find((entry) => entry.sessionId !== undefined && entry.sessionId === residentSessionId);
  const archiveTargetReason = archiveTargetBase === undefined
    ? t("shell.archiveUnavailable")
    : archiveTargetBase.status === "archived"
      ? t("shell.archiveAlreadyArchived")
      : undefined;
  const archiveTarget = archiveTargetReason === undefined && archiveTargetBase && !isArchiving(archivingIds, archiveTargetBase)
    ? archiveTargetBase : undefined;
  // Same owner truth the workbench composer uses (`composer/dispatch.ts`): while
  // a new conversation's `session.create` is in flight the live snapshot still
  // describes the session just left, so its title, stored drafts, and sidebar
  // row must not be presented as this surface's own.
  const localDraft = !previewMode.preview && mdi && selectedProvisionalSessionId === undefined && selected?.sessionId === undefined
    && isUnboundDraftRef(mdi.document.ref) ? mdi.document : undefined;
  const activeComposerOwner = previewMode.preview ? previewThreadId : composerOwnerSessionId({
    selectedSessionId: selectedProvisionalSessionId ?? selected?.sessionId ?? mdi?.document.ref.sessionId,
    sessionCreating: creatingSession || standaloneDraft || localDraft !== undefined,
    liveSessionId: snapshot?.sessionId,
  }) ?? localDraft?.id;
  const activeDraftId = !previewMode.preview || mdi?.document.ref.draftId !== "initial" || previewThreadId === "t0" ? mdi?.document.ref.draftId : undefined;
  const composerDraftOwner = activeDraftId !== undefined
    ? activeDraftId === "initial" ? mdi!.document.id : activeDraftId
    : !mdi && dockSelection.draft ? dockSelection.session.replace(/^draft:/u, "") : activeComposerOwner ?? mdi?.document.id;
  /** Restore boundary only: read, never subscribe (see `composer/draftStore.ts`). */
  const activeComposerDraft = composerDraftBook.get(composerDraftOwner);
  const activeDraftRecord = composerDraftBook.getRecord(composerDraftOwner);
  const awaitingDraftMetadata = activeDraftId !== undefined && activeDraftId !== "initial" && !composerDraftBook.hydrated;
  useEffect(() => {
    if (mdi && !mdi.active) return;
    composerDraftBook.setActiveOwner(composerDraftOwner);
    return () => { composerDraftBook.setActiveOwner(undefined); };
  }, [composerDraftBook, composerDraftOwner, mdi?.active]);
  useEffect(() => {
    if (activeDraftId && dockSelection.project) composerDraftBook.attachWorkspace(composerDraftOwner!, dockSelection.project);
  }, [composerDraftBook, activeDraftId, composerDraftOwner, dockSelection.project]);
  useEffect(() => {
    if (composerInsertion && composerInsertion.owner !== activeComposerOwner) setComposerInsertion(undefined);
  }, [scope, composerInsertion, activeComposerOwner]);
  const activeComposerOwnsSnapshot = snapshot?.sessionId !== undefined && activeComposerOwner === snapshot.sessionId;
  const viewedTitleSessionId = selectedProvisionalSessionId ?? selected?.sessionId ?? mdi?.document.ref.sessionId ?? (activeComposerOwnsSnapshot ? snapshot?.sessionId : undefined);
  const directoryWorkspaceId = (previewMode.preview ? previewProjectId : mdi?.document.ref.workspaceId
    ?? selectedProject?.id ?? contextWorkspaceId) as WorkspaceId | undefined;
  const directorySessionId = (previewMode.preview ? previewThreadId === "t0" ? undefined : previewSessionId(previewThreadId)
    : mdi?.document.ref.sessionId ?? viewedTitleSessionId) as SessionId | undefined;
  const directoryTarget = previewMode.preview
    ? (previewThread?.project ?? findPreviewProject(previewProjectId, zh))?.remote?.targetId ?? null : executionTarget.id;
  const directoryDraftId = activeDraftId || activeDraftRecord?.kind === "new-chat" ? composerDraftOwner : undefined;
  useLayoutEffect(() => {
    if (!realDirectory || mdi?.active === false) return;
    const focus = () => realDirectory.setWindowFocused(true);
    const blur = () => realDirectory.setWindowFocused(false);
    realDirectory.setWindowFocused(document.hasFocus());
    window.addEventListener("focus", focus);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("focus", focus);
      window.removeEventListener("blur", blur);
    };
  }, [realDirectory, mdi?.active, document, window]);
  useLayoutEffect(() => {
    if (!directory || mdi?.active === false) return;
    const ref = directoryWorkspaceId && state.route === "workbench" ? {
      targetId: directoryTarget, workspaceId: directoryWorkspaceId,
      ...(directorySessionId && { sessionId: directorySessionId }),
      ...(directoryDraftId && { draftId: directoryDraftId }),
    } : undefined;
    directory.setFocused(ref);
  }, [directory, mdi?.active, mdi?.document.id, state.route, directoryTarget, directoryWorkspaceId, directorySessionId, directoryDraftId]);
  useLayoutEffect(() => {
    if (mdi?.active === false || !directoryWorkspaceId || !directorySessionId || directorySessionId !== snapshot?.sessionId) return;
    const title = !isPlaceholderSessionTitle(snapshot.sessionTitle) ? snapshot.sessionTitle : undefined;
    realDirectory?.getProject(directoryTarget, directoryWorkspaceId)?.setLiveTitle(directorySessionId, title);
  }, [realDirectory, mdi?.active, directoryTarget, directoryWorkspaceId, directorySessionId, snapshot?.sessionId, snapshot?.sessionTitle]);
  const snapshotTitleIsCurrent = snapshot?.sessionId !== undefined
    && snapshot.sessionTitle !== undefined
    && (snapshot.sessionTitleSource === "user" || !isPlaceholderSessionTitle(snapshot.sessionTitle))
    && (activeComposerOwnsSnapshot || snapshot.sessionId === viewedTitleSessionId);
  const provisionalCurrentTitle = viewedTitleSessionId !== undefined
    ? provisionalThreadsBySession[String(viewedTitleSessionId)]?.title
    : undefined;
  const selectedOrProvisionalTitle = isPlaceholderSessionTitle(selected?.title)
    ? provisionalCurrentTitle ?? selected?.title
    : selected?.title;
  const currentThreadTitle = snapshotTitleIsCurrent
    ? snapshot?.sessionTitle
    : selectedOrProvisionalTitle ?? provisionalCurrentTitle;
  const untitledThreadTitle = selectedHistoryId === null
    ? t("conversation.newChat")
    : t("conversation.untitledSession");
  const threadTitle = (state.loading || awaitingDraftMetadata) && mdi ? mdi.document.title
    : activeDraftId !== undefined ? activeDraftRecord?.titlePreview ?? t("conversation.newChat") : previewMode.preview
    ? (previewThread?.thread.title ?? (zh ? "跟踪上游 pi-web 更新到 omp-web" : "Track upstream pi-web updates to omp-web"))
    : currentThreadTitle ?? (state.route === "history" ? t("menu.history") : state.route === "home" ? t("menu.home") : state.route === "agent-hub" ? "Agent Hub" : state.route === "capabilities" ? t("menu.capabilities") : state.route === "model-config" ? t("menu.modelConfig") : untitledThreadTitle);
  const selectedTitleIsPlaceholder = isPlaceholderSessionTitle(selected?.title);
  /** Final hides deferred while the Runtime snapshot still describes the session. */
  const pendingFinalHidesRef = useOwnerRef<Set<string>>(scope, new Set());
  const onProvisionalSessionChange = useCallback((change: {
    readonly sessionId?: SessionId;
    readonly workspaceId?: WorkspaceId;
    readonly visible: boolean;
    readonly title?: string;
    readonly running: boolean;
    readonly submitted: boolean;
    readonly final?: boolean;
  }) => {
    if (change.sessionId === undefined) return;
    const current = mdi?.store.getSnapshot().documents.find(doc => doc.id === mdi.document.id);
    if (current?.ref.draftId && !change.submitted && (!previewMode.preview || current.ref.draftId !== "initial" || current.ref.previewThreadId === "t0")) {
      return;
    }
    if (change.submitted && current?.ref.draftId) onComposerSubmitted(String(change.sessionId), change.title);
    // The surface owner moved away, but the snapshot still describes this
    // session (the selection/resume switch is in flight). Applying the hide
    // now would remove the live session's row and the transition already
    // happened, so defer it until the snapshot actually moves on.
    if (change.final === true) {
      const key = String(change.sessionId);
      // A never-sent draft with text stays in the sidebar instead of being
      // hidden: clicking the row back restores the per-session composer draft
      // (the session itself resolves through the single-session query), and
      // the row menu lets the user delete it. Only empty drafts are dropped,
      // so abandoned fresh chats without any text still do not accumulate.
      const draftText = composerDraftBook.get(key)?.text ?? "";
      if (draftText.trim() !== "") {
        pendingFinalHidesRef.current.delete(key);
        // Keep the row exactly as stored: it stays selectable (the composer
        // draft comes back on click) and deletable from the row menu.
        return;
      }
      if (key === String(snapshot?.sessionId ?? "")) {
        pendingFinalHidesRef.current.add(key);
        return;
      }
      pendingFinalHidesRef.current.delete(key);
    }
    // The Runtime's resident binding is the authority for which project a
    // live session belongs to; the surface report only says which project is
    // selected. Passing both through keeps a row from sticking under the
    // wrong project when it is first reported mid-switch.
    const authoritativeWorkspaceId = residentForSession(residentModel, String(change.sessionId))?.workspaceId;
    setProvisionalThreadsBySession((current) =>
      reconcileProvisionalProjectThread(current, {
        ...change,
        ...(authoritativeWorkspaceId !== undefined ? { authoritativeWorkspaceId } : {}),
        ...(mdi ? { documentId: mdi.document.id, ...(mdi.document.ref.draftId ? { draftId: mdi.document.ref.draftId } : {}) } : {}),
      }, {
        preview: previewMode.preview,
        sessionCreating: creatingSession,
        selectedHistoryId,
        selectedTitleIsPlaceholder,
        untitledTitle: t("conversation.untitledSession"),
        excludedSessionIds: provisionalStore.excludedSessionIds,
      }),
    );
  }, [composerDraftBook, creatingSession, mdi?.store, mdi?.document.id, mdi?.document.ref.draftId, onComposerSubmitted, previewMode.preview, provisionalStore, residentModel, selectedHistoryId, selectedTitleIsPlaceholder, setProvisionalThreadsBySession, snapshot?.sessionId, t]);
  useEffect(() => {
    if (pendingFinalHidesRef.current.size === 0) return;
    for (const id of [...pendingFinalHidesRef.current]) {
      if (id === String(snapshot?.sessionId ?? "")) continue;
      pendingFinalHidesRef.current.delete(id);
      onProvisionalSessionChange({ sessionId: id as SessionId, visible: false, running: false, submitted: false, final: true });
    }
  }, [scope, onProvisionalSessionChange, snapshot?.sessionId]);
  useEffect(() => {
    const untitledTitle = t("conversation.untitledSession");
    setProvisionalThreadsBySession((current) => {
      let next: Record<string, ProvisionalProjectThread> | undefined;
      for (const [key, thread] of Object.entries(current)) {
        const bucket = projectHistoryCache[String(thread.workspaceId)];
        const persisted = bucket?.model?.entries.find(
          (entry) => entry.sessionId === thread.sessionId,
        );
        if (persisted !== undefined && !isPlaceholderSessionTitle(persisted.title)) {
          next ??= { ...current };
          delete next[key];
          continue;
        }
        if (persisted === undefined && thread.persistedSeen === true && bucket?.status === "ready" && bucket.model !== undefined) {
          next ??= { ...current };
          delete next[key];
          continue;
        }
        const nextSeen = persisted !== undefined ? true : thread.persistedSeen;
        const nextTitle = thread.titleState === "missing" && isPlaceholderSessionTitle(thread.title)
          ? untitledTitle
          : thread.title;
        if (nextSeen !== thread.persistedSeen || nextTitle !== thread.title) {
          next ??= { ...current };
          next[key] = {
            ...thread,
            title: nextTitle,
            ...(nextSeen ? { persistedSeen: true } : {}),
          };
        }
      }
      return next ?? current;
    });
  }, [projectHistoryCache, t]);

  useEffect(() => {
    const active = state.model.workspaces?.workspaces.find(workspace => workspace.active);
    const project = previewMode.preview ? findPreviewProject(previewProjectId, zh) : undefined;
    const selected = previewMode.preview ? project && { id: project.id, name: project.name }
      : active && { id: active.workspaceId, name: active.name };
    setSelectedProject(current => current?.id === selected?.id && current?.name === selected?.name ? current : selected ?? null);
    if (selected) setExplorerOpen(true);
    if (!previewMode.preview && active && (!mdi || mdi.active)) projectList.expandInitially(sidebarProjectKey(active.workspaceId));
  }, [scope, mdi?.active, projectList, sidebarProjectKey, previewMode.preview, previewProjectId, state.model.workspaces, zh, setSelectedProject]);

  useEffect(() => {
    if (previewMode.preview || state.bootstrap?.historyDirectory || !sidebarTargetConnected || (mdi && !mdi.active)) return;
    if (chatAvailable && expandedProjects.has(CHAT_WORKSPACE_ID)) {
      void sessionAction(() => loadProjectHistory(CHAT_WORKSPACE_ID, projectThreadLimits[CHAT_WORKSPACE_ID]));
    }
    for (const workspace of state.model.workspaces?.workspaces ?? []) {
      const key = sidebarProjectKey(workspace.workspaceId);
      if (expandedProjects.has(key)) void sessionAction(() => loadProjectHistory(workspace.workspaceId, projectThreadLimits[key]));
    }
  }, [chatAvailable, expandedProjects, loadProjectHistory, mdi?.active, previewMode.preview, projectThreadLimits, sessionAction, sidebarProjectKey, sidebarTargetConnected, state.bootstrap?.historyDirectory, state.model.workspaces]);

  const embed = isEmbedMode();
  const prevEmbedThemeRef = useRef(appSettings.theme);
  useEffect(() => {
    if (mdi && !mdi.active) return;
    // Shared appearance is authoritative in the main document, even when this
    // shell's conversation surface is in a native window. Floats mirror it.
    const root = globalThis.document.documentElement;
    applyTheme(root, appSettings.theme);
    if (embed && prevEmbedThemeRef.current !== appSettings.theme) {
      const prev = prevEmbedThemeRef.current;
      prevEmbedThemeRef.current = appSettings.theme;
      notifyInternalThemeIfChanged(appSettings.theme, prev);
    }
    if (root.dataset.density !== appSettings.density) root.dataset.density = appSettings.density;
    applyLightLevel(root, appSettings.light);
    /* 文件图标着色：tri 时根元素挂 data-palette，CSS 只覆盖 token。
       注意根元素用 data-palette、树行用 data-ftype，两者不共名。 */
    if (appSettings.fileTypePalette === "tri") {
      if (root.dataset.palette !== "tri") root.dataset.palette = "tri";
    } else if (root.dataset.palette !== undefined) {
      delete root.dataset.palette;
    }
  }, [mdi?.active, appSettings.theme, appSettings.density, appSettings.light, appSettings.fileTypePalette]);

  const targetOwnerDocId = mdi
    ? mdi.store.mountedDocuments().find((doc) => doc.ref.targetId === executionTarget.id)?.id
    : undefined;
  useActivityCoordinator({
    isFocusedWindow: !mdi || mdi.active,
    isTargetOwner: !mdi || targetOwnerDocId === mdi.document.id,
    ownerId: mdi?.document.id ?? "root",
    route: state.route,
    preview: previewMode.preview,
    zh,
    targetId: executionTarget.id,
    runtimeStatus: runtime?.status,
    snapshot,
    residentModel,
    residentRows,
    workspaces: state.model.workspaces,
    selectedWorkspaceId: directoryWorkspaceId,
    focusedSessionId: directorySessionId,
    directory: realDirectory,
    notifyLongTasks: appSettings.notifyLongTasks,
    notifyLongTaskMinutes: appSettings.notifyLongTaskMinutes,
  });

  useEffect(() => {
    if (openMenu === null) return;
    const close = () => setOpenMenu(null);
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [scope, openMenu]);

  const commitActivatedWorkspace = async (project: string, generation: number) => {
    const residents = await sessionWait(() => client.query("residents.list", {}));
    if (!navigationGate.isCurrent(generation)) return;
    const active = residents.residents.find(row => row.sessionId === residents.activeSessionId && row.workspaceId === project);
    onNewThread();
    setSelectedProvisionalSessionId(undefined);
    if (active) commitDockSelection({ target: executionTarget.id ?? "local", project, session: active.sessionId });
    else beginDockDraft(project);
  };
  const selectPreviewProject = (id: string) => {
    const project = findPreviewProject(id, zh);
    if (!project) return;
    setPreviewProjectId(id);
    setSelectedProject({ id, name: project.name });
    setExplorerOpen(true);
    expandProject(id);
    if (previewThreadId !== "t0" && project.threads[0]) setPreviewThreadId(project.threads[0].id);
  };
  const selectProject = async (project: SelectedProject): Promise<boolean> => {
    if (previewMode.preview) { selectPreviewProject(project.id); return true; }
    if (state.model.workspaces?.activeWorkspaceId === project.id) {
      // Already active: skip workspace.open, but still expand. The sidebar's
      // toggle routes a collapsed project here, so returning before
      // expandProject left the active project impossible to reopen.
      setSelectedProject(project);
      setExplorerOpen(true);
      expandProject(project.id);
      void sessionAction(() => loadProjectHistory(project.id as WorkspaceId));
      return true;
    }
    const generation = navigationGate.next();
    setSelectedProject(project);
    setExplorerOpen(true);
    expandProject(project.id);
    void sessionAction(() => loadProjectHistory(project.id as WorkspaceId));
    return workspaceActionQueue.enqueue(async () => {
      const handle = await sessionWait(() => client.command("workspace.open", { workspaceId: project.id as WorkspaceId }));
      const workspaces = await sessionWait(() => waitReceipt<WorkspaceListReadModel>(client, handle.requestId));
      if (!navigationGate.isCurrent(generation)) return false;
      onWorkspacesChange(workspaces);
      await sessionWait(() => commitActivatedWorkspace(project.id, generation));
      return navigationGate.isCurrent(generation);
    }).catch((error) => {
      if (!navigationGate.isCurrent(generation)) return false;
      setShellNotice({ text: hostErrorMessage(error, zhRef.current ? "切换项目失败" : "Failed to switch project"), icon: "alert" });
      const active = state.model.workspaces?.workspaces.find((workspace) => workspace.active);
      setSelectedProject(active === undefined ? null : { id: active.workspaceId, name: active.name });
      return false;
    });
  };

  /** System directory picker → register + activate + enter the workbench. */
  const pickProject = async () => {
    if (previewMode.preview) return;
    if (executionTarget.id) { go("workbench"); executionTarget.openDirectory(); return; }
    const generation = navigationGate.next();
    try {
      const result = await sessionWait(() => workspaceActionQueue.enqueue(async () => {
        const handle = await sessionWait(() => chooseHostProject(client));
        if (!handle) return undefined;
        return await sessionWait(() => waitReceipt<WorkspaceListReadModel>(client, handle.requestId, null));
      }));
      if (!navigationGate.isCurrent(generation) || !result) return;
      onWorkspacesChange(result);
      const active = result.workspaces.find((workspace) => workspace.active);
      if (active) {
        if (mdi?.document.ref.sessionKind === "agent" && isUnboundDraftRef(mdi.document.ref)) {
          const ref = { ...mdi.document.ref, workspaceId: active.workspaceId, agentWorkspaceId: active.workspaceId, sessionKind: "agent" as const };
          mdi.store.updateDocument(mdi.document.id, { ref });
          commitDockSelection(conversationDockScope(ref, mdi.document.id, false));
        } else await sessionWait(() => commitActivatedWorkspace(active.workspaceId, generation));
        setSelectedProject({ id: active.workspaceId, name: active.name });
        setExplorerOpen(true);
        expandProject(active.workspaceId);
        void sessionAction(() => loadProjectHistory(active.workspaceId));
        go("workbench");
      }
    } catch (error) {
      setShellNotice({ text: hostErrorMessage(error, zhRef.current ? "选择项目失败" : "Failed to select project"), icon: "alert" });
    }
  };

  /** Enter the workbench selecting the active workspace (or the empty explorer state). */
  const enterWorkbench = () => {
    if (previewMode.preview) {
      const project = findPreviewProject(previewProjectId, zhRef.current);
      if (project) setSelectedProject({ id: project.id, name: project.name });
      setExplorerOpen(true);
      expandProject(previewProjectId);
      return;
    }
    const active = state.model.workspaces?.workspaces.find((workspace) => workspace.active);
    if (active) {
      selectProject({ id: active.workspaceId, name: active.name });
    } else {
      setExplorerOpen(true);
    }
  };

  const go = useCallback((next: Route, project?: SelectedProject) => {
    if (!sessionCurrent()) return false;
    if (!onRoute(next)) return false;
    preloadPage(next);
    if (!previewMode.preview) {
      if (next === "model-config") secondaryRead(modelClient, "models.get", {
        workspaceId: modelConnection.workspaceId, sessionId: modelConnection.sessionId, locale: resolvedLanguage, key: modelConnection.runtimeStatus === "connected",
      }, {}).preload();
      if (next === "capabilities") secondaryRead(client, "skills.get", {
        workspaceId: contextWorkspaceId, sessionId: snapshot?.sessionId, locale: resolvedLanguage,
      }, {}).preload();
      if (next === "settings" && hubRuntimeConnected && snapshot?.sessionId && supportsWorkbenchReads(capabilities)
        && capabilities?.capabilities.some(row => row.id === "settings.registry.read" && row.grade !== "unavailable")) {
        secondaryRead(client, "settings.registry.read", {
          workspaceId: contextWorkspaceId, sessionId: snapshot.sessionId, locale: resolvedLanguage,
        }, { sessionId: snapshot.sessionId }).preload();
      }
      if (next === "statistics") secondaryRead(client, "stats.dashboard", {
        workspaceId: contextWorkspaceId, sessionId: snapshot?.sessionId, locale: resolvedLanguage,
      }, {}).preload();
    }
    setOpenMenu(null);
    setOmpMenuOpen(false);
    if (next === "home") {
      setSelectedProject(null);
      setExplorerOpen(false);
    } else if (next === "workbench") {
      const active = state.model.workspaces?.workspaces.find((workspace) => workspace.active);
      if (project) setSelectedProject(project);
      else if (active) setSelectedProject({ id: active.workspaceId, name: active.name });
      setExplorerOpen(true);
    }
    if (next === trail[trailAt]) return true;
    // `trailAt` 只增不减，所以这个数组只会变长。路由对象很小，但形式上无界，
    // 超过 `TRAIL_MAX` 就丢掉最早的一段（并把游标一起左移，保持指向同一项）。
    setTrail((current) => {
      const next$ = [...current.slice(0, trailAt + 1), next];
      return next$.length > TRAIL_MAX ? next$.slice(next$.length - TRAIL_MAX) : next$;
    });
    setTrailAt((value) => Math.min(value + 1, TRAIL_MAX - 1));
    return true;
  }, [scope, onRoute, trail, trailAt, state.model.workspaces, previewMode.preview, modelClient, modelConnection.workspaceId, modelConnection.sessionId, modelConnection.runtimeStatus, client, contextWorkspaceId, snapshot?.sessionId, resolvedLanguage, hubRuntimeConnected, capabilities]);
  useEffect(() => {
    if (mdi && !mdi.active) return;
    const reveal = (event: Event) => { (event as CustomEvent<{ accepted: boolean }>).detail.accepted = go("workbench"); };
    window.addEventListener("omp:dock-reveal-workbench", reveal);
    return () => window.removeEventListener("omp:dock-reveal-workbench", reveal);
  }, [go, mdi?.active, window]);

  /** The rail's workbench entry behaves like Back/Forward: `go` switches the
   *  route, `enterWorkbench` re-activates the active workspace when needed. */
  const navigateFromRail = (route: NavRailRoute) => {
    if (!go(route)) return;
    if (route === "workbench") enterWorkbench();
  };

  const openPreviewProject = (id: string) => {
    const project = findPreviewProject(id, zh);
    if (!project || !go("workbench", { id: project.id, name: project.name })) return;
    setPreviewProjectId(project.id);
    expandProject(id);
    const first = project.threads[0];
    if (first) setPreviewThreadId(first.id);
  };

  const runMenu = (action: () => void) => {
    setOpenMenu(null);
    action();
  };

  const runEdit = (command: EditCommand) => {
    runMenu(() => execEditCommand(command));
  };

  const openDialog = (next: ShellDialog) => {
    setOpenMenu(null);
    setDialog(next);
  };

  const paletteGate = useOwnerRef(scope, false);

  const closePalette = useCallback((restoreFocus = true) => {
    paletteGate.current = true;
    setPaletteOpen(false);
    setPaletteQuery("");
    window.setTimeout(() => {
      if (!sessionCurrent()) return;
      paletteGate.current = false;
      if (!restoreFocus) return;
      const anchor = document.querySelector<HTMLElement>("[data-cmdk-anchor]");
      if (anchor && document.body.contains(anchor)) anchor.focus();
    }, 0);
  }, [scope]);

  const openPalette = useCallback(() => {
    if (paletteGate.current) return;
    setOpenMenu(null);
    setOmpMenuOpen(false);
    if (paletteOpen) {
      paletteRef.current?.focusInput();
      return;
    }
    setPaletteQuery("");
    setPaletteOpen(true);
  }, [scope, paletteOpen]);

  /** 「展开更多」：该项目已展开条数 +10；已加载条目不够且总数未到时，
   * 用更大的 limit 重查 history.list（model 是部分合并，只覆盖 history）。 */
  const loadMoreThreads = (projectId: string) => {
    const next = showMoreProjectThreads(sidebarProjectKey(projectId));
    if (previewMode.preview) return;
    const cached = projectHistoryCache[projectId];
    if (cached?.model !== undefined && (next <= cached.requestedLimit || cached.model.entries.length >= cached.model.total)) return;
    void sessionAction(() => loadProjectHistory(projectId as WorkspaceId, next).then((refreshed) => {
      // Keep the legacy global model useful to Home/History consumers, but
      // only mirror the currently active workspace; other cache keys stay
      // independent and are rendered directly from projectHistories.
      if (refreshed !== undefined && contextWorkspaceRef.current === projectId) onHistoryChange(refreshed);
    }));
  };

  const showMoreProjectThreads = (key: string) => {
    const next = Math.min(PROJECT_THREADS_QUERY_MAX, (projectList.snapshot().limits[key] ?? PROJECT_THREADS_INITIAL) + PROJECT_THREADS_PAGE);
    projectList.setLimit(key, next);
    return next;
  };

  const executeArchive = (pending: ArchivePending) => {
    setArchivePending(null);
    if ((pending.kind === "preview") !== previewMode.preview) return;
    const owner = pending.target ? pending.target.targetId : executionTarget.id;
    if (pending.target && realDirectory && !realDirectory.owns(pending.target)) return;
    if (!archiveStoreForTarget(owner).start(pending, {
      readyClient: fileTargets.readyClient,
      activeWorkspaceId: owner === executionTarget.id ? state.model.workspaces?.activeWorkspaceId ?? contextWorkspaceId : undefined,
      marks: previewMode.marks,
    })) return;

    const ids = new Set(archiveIds(pending));
    if (mdi) {
      if (pending.kind === "provisional" && pending.thread.draftId) ids.add(pending.thread.draftId);
      mdi.store.removeSessionViews(pending.kind === "preview" ? executionTarget.id : owner, pending.kind === "preview" ? pending.target?.workspaceId ?? previewProjectId : pending.workspaceId,
        ids, t("menu.newThread"), state.route === "history" ? mdi.document.id : undefined);
    } else if (pending.kind === "preview") {
      if (pending.threadId === previewThreadId && (!pending.target || pending.target.workspaceId === previewProjectId)) setPreviewThreadId("t0");
    } else {
      const view = deletionView.current;
      if (ids.has(view.historyId ?? "") || ids.has(view.sessionId ?? "")) {
        onNewThread();
        setSelectedProvisionalSessionId(undefined);
        beginDockDraft(pending.workspaceId ?? null);
      }
    }
  };

  const requestArchive = (target: ArchivePending) => {
    const owner = target.target ? target.target.targetId : executionTarget.id;
    if (archiveIds(target).some(id => archiveStoreForTarget(owner).getSnapshot().archivingIds.has(id))) return;
    setSessionActionError(undefined);
    const enabled = target.kind === "preview" ? getPreviewArchiveConfirmation() : getAppSettings().confirmBeforeArchive;
    if (shouldConfirmArchive(enabled, target.kind === "preview" ? "preview" : "real")) {
      setArchiveSuppressChecked(true);
      setArchivePending(target);
    } else executeArchive(target);
  };

  const requestArchivePreview = (threadId: string) => {
    const hit = findPreviewThread(threadId, zh, previewProjectId) ?? findPreviewThread(threadId, zh);
    const project = hit?.project;
    const target = project && previewDirectory?.getProject(project.remote?.targetId ?? null, project.id as WorkspaceId)
      ?.getSnapshot().bodyRows.find(row => row.kind === "thread" && row.threadId === threadId);
    requestArchive({
      kind: "preview",
      threadId,
      ...(target && { target }),
      title: hit?.thread.title ?? (zh ? "该会话" : "This session"),
      streaming: hit?.thread.status === "running",
    });
  };

  const requestArchiveThread = (entry: SessionHistoryEntry, workspaceId?: WorkspaceId) => {
    const cachedWorkspaceId = Object.entries(projectHistoryCache).find(([, value]) =>
      value.model?.entries.some((candidate) => candidate.historyId === entry.historyId),
    )?.[0] as WorkspaceId | undefined;
    const inferredWorkspaceId = (entry.sessionKind === "chat" ? CHAT_WORKSPACE_ID : undefined) ?? workspaceId
      ?? residentForSession(residentModel, entry.sessionId)?.workspaceId
      ?? cachedWorkspaceId
      ?? (selectedProject?.id as WorkspaceId | undefined) ?? contextWorkspaceId;
    const resident = residentForSession(residentModel, entry.sessionId);
    requestArchive({
      kind: "real",
      entry,
      streaming: resident?.phase === "running"
        || resident?.phase === "compacting"
        || (entry.sessionId !== undefined && entry.sessionId === snapshot?.sessionId && snapshot.isStreaming === true),
      ...(inferredWorkspaceId === undefined ? {} : { workspaceId: inferredWorkspaceId }),
    });
  };

  /** Refresh one sidebar workspace without replacing other project caches.
      Calls without a workspace retain the legacy global/history-page refresh. */
  const refreshHistoryModels = useCallback(async (workspaceId?: WorkspaceId): Promise<SessionHistoryReadModel | undefined> => {
    if (workspaceId !== undefined) {
      let refreshed: SessionHistoryReadModel | undefined;
      try {
        refreshed = await sessionWait(() => refreshProjectHistory(workspaceId));
      } catch {
        return undefined;
      }
      if (refreshed !== undefined && contextWorkspaceRef.current === workspaceId) onHistoryChange(refreshed);
      return refreshed;
    }
    // Home and Ctrl+K follow the document, even while History browses another project.
    const loaded = state.model.history?.entries.length ?? 20;
    const context = contextWorkspaceRef.current;
    const group = historyWorkspaceRef.current;
    invalidateProjectHistoryReads(client);
    try {
      const [active, all] = await sessionWait(() => Promise.all([
        client.query("history.list", { ...(context === undefined ? {} : { workspaceId: context }), limit: Math.min(Math.max(loaded, 20), PROJECT_THREADS_QUERY_MAX), status: "active" }),
        client.query("history.list", { ...(group === undefined ? {} : { workspaceId: group }), limit: PROJECT_THREADS_QUERY_MAX }),
      ]));
      if (historyWorkspaceRef.current === group) setHistoryCatalog({ workspaceId: group, model: all });
      if (contextWorkspaceRef.current !== context) return undefined;
      onHistoryChange(active);
      return active;
    } catch {
      // 刷新失败保留现有条目；下次进入历史页会重查。
      return undefined;
    }
  }, [client, onHistoryChange, setHistoryCatalog, refreshProjectHistory, state.model.history?.entries.length, contextWorkspaceRef, historyWorkspaceRef, sessionWait]);

  /** Semantic title updates are authoritative; refresh the owning project and
   * reconcile the legacy global/history-page models in the same turn. */
  const refreshHistoryAfterTitle = useCallback(async (workspaceId?: WorkspaceId): Promise<SessionHistoryReadModel | undefined> => {
    const target = realDirectory?.getTarget(executionTarget.id);
    const owner = workspaceId ?? contextWorkspaceId;
    if (owner && target && !target.supportsDirectory) void target.reconcile(owner);
    if (workspaceId === undefined) {
      return await sessionWait(() => refreshHistoryModels());
    }
    const [workspaceHistory] = await sessionWait(() => Promise.all([
      refreshHistoryModels(workspaceId),
      refreshHistoryModels(),
    ]));
    return workspaceHistory;
  }, [scope, refreshHistoryModels, realDirectory, executionTarget.id, contextWorkspaceId]);

  const refreshPinnedHistory = useCallback(async (): Promise<void> => {
    const activeWorkspace = state.model.workspaces?.workspaces.find((workspace) => workspace.active);
    const target = realDirectory?.getTarget(executionTarget.id);
    const workspaceId = pureChat ? CHAT_WORKSPACE_ID : activeWorkspace?.workspaceId ?? contextWorkspaceId;
    if (workspaceId && target && !target.supportsDirectory) void target.reconcile(workspaceId);
    await sessionWait(() => refreshHistoryModels());
    if (activeWorkspace !== undefined) await sessionWait(() => refreshProjectHistory(activeWorkspace.workspaceId));
  }, [scope, refreshHistoryModels, refreshProjectHistory, state.model.workspaces, realDirectory, executionTarget.id, contextWorkspaceId, pureChat]);

  const recoveryHistoryRefresh = useOwnerRef(scope, () => {});
  recoveryHistoryRefresh.current = () => {
    if (previewMode.preview) return;
    void sessionAction(() => refreshHistoryModels());
    for (const workspaceId of Object.keys(projectHistoryCache)) void sessionAction(() => refreshProjectHistory(workspaceId as WorkspaceId));
  };
  useEffect(() => { if (executionTarget.syncRevision > 0) recoveryHistoryRefresh.current(); }, [scope, executionTarget.syncRevision]);

  /** Wait for workspace.open before dispatching actions on the active Runtime. */
  const ensureWorkspaceActive = async (workspaceId?: WorkspaceId): Promise<void> => {
    if (workspaceId === undefined || workspaceId === CHAT_WORKSPACE_ID) return;
    const handle = await sessionWait(() => client.command("workspace.open", { workspaceId }));
    const workspaces = await sessionWait(() => waitReceipt<WorkspaceListReadModel>(client, handle.requestId));
    onWorkspacesChange(workspaces);
  };

  /** Runtime title changes arrive through state.changed snapshots. The timed
   * history refresh below remains only as an older-Runtime fallback. */
  const semanticTitleKey = snapshot?.sessionId !== undefined
    && snapshot.sessionTitle !== undefined
    ? JSON.stringify([snapshot.sessionId, snapshot.sessionTitle, snapshot.sessionTitleSource])
    : undefined;
  const currentResidentWorkspaceId = residentForSession(residentModel, snapshot?.sessionId)?.workspaceId;
  useLayoutEffect(() => {
    // A move keeps the session ID. Only follow the live Worker owned by this
    // document, never a same-ID resident seen from a cold history view.
    const destination = currentResidentWorkspaceId;
    if (!mdi || previewMode.preview || !destination || !snapshot?.sessionId || creatingSession) return;
    const document = mdi.store.getSnapshot().documents.find(doc => doc.id === mdi.document.id);
    if (!document || document.ref.sessionId !== snapshot.sessionId || document.ref.targetId !== executionTarget.id) return;
    const source = document.ref.workspaceId;
    if (!source || source === destination) return;
    composerDraftBook.attachWorkspace(snapshot.sessionId, destination);
    void refreshProjectHistory(source as WorkspaceId);
    void refreshProjectHistory(destination);
    mdi.store.updateDocument(document.id, {
      ref: { ...document.ref, workspaceId: destination, agentWorkspaceId: destination },
      projectName: undefined,
    });
  }, [mdi?.store, mdi?.document.id, mdi?.document.ref, previewMode.preview, currentResidentWorkspaceId, snapshot?.sessionId, creatingSession, executionTarget.id, composerDraftBook, refreshProjectHistory]);
  const currentActiveWorkspaceId = state.model.workspaces?.workspaces.find((workspace) => workspace.active)?.workspaceId;
  const currentSessionWorkspaceId = workspaceForSession({
    ...(snapshot?.sessionId === undefined ? {} : { sessionId: snapshot.sessionId }),
    ...(currentResidentWorkspaceId === undefined
      ? {}
      : { residentWorkspaceId: currentResidentWorkspaceId }),
    projectHistoryCache,
    ...(selectedProject?.id === undefined ? {} : { selectedWorkspaceId: selectedProject.id as WorkspaceId }),
    ...(currentActiveWorkspaceId === undefined
      ? {}
      : { activeWorkspaceId: currentActiveWorkspaceId }),
  });
  const renameTargetSessionId = selected?.sessionId ?? snapshot?.sessionId;
  const renameTargetResidentWorkspaceId = residentForSession(residentModel, renameTargetSessionId)?.workspaceId;
  const renameTargetWorkspaceId = pureChat ? CHAT_WORKSPACE_ID : workspaceForSession({
    ...(renameTargetSessionId === undefined ? {} : { sessionId: renameTargetSessionId }),
    ...(renameTargetResidentWorkspaceId === undefined
      ? {}
      : { residentWorkspaceId: renameTargetResidentWorkspaceId }),
    projectHistoryCache,
    ...(selectedProject?.id === undefined ? {} : { selectedWorkspaceId: selectedProject.id as WorkspaceId }),
    ...(currentActiveWorkspaceId === undefined ? {} : { activeWorkspaceId: currentActiveWorkspaceId }),
  });
  const titleRefresh = useOwnerRef(scope, refreshHistoryAfterTitle);
  titleRefresh.current = refreshHistoryAfterTitle;
  const historyModelRef = useOwnerRef(scope, state.model.history);
  historyModelRef.current = state.model.history;
  const patchSessionHistoryMetadata = useCallback((sessionId: SessionId, patch: SessionHistoryMetadataPatch) => {
    if (patch.title !== undefined && patch.title.trim().length === 0) return;
    patchProjectHistorySession(sessionId, patch);
    const current = historyModelRef.current;
    const next = sessionHistoryEntryWithPatch(current, sessionId, patch);
    if (next !== undefined && current !== next) {
      historyModelRef.current = next;
      onHistoryChange(next);
    }
    setHistoryCatalog(previous => {
      if (!previous) return previous;
      const model = sessionHistoryEntryWithPatch(previous.model, sessionId, patch);
      return model === undefined || model === previous.model ? previous : { ...previous, model };
    });
    if (patch.title !== undefined) {
      setProvisionalThreadsBySession(currentThreads => {
        const key = String(sessionId);
        const thread = currentThreads[key];
        if (thread === undefined) return currentThreads;
        const nextThread = resolveProvisionalHistoryTitle(thread, patch.title!);
        return nextThread === thread ? currentThreads : { ...currentThreads, [key]: nextThread };
      });
    }
  }, [scope, onHistoryChange, patchProjectHistorySession, setProvisionalThreadsBySession, setHistoryCatalog]);
  useEffect(() => {
    if (previewMode.preview || semanticTitleKey === undefined || snapshot?.sessionId === undefined || snapshot.sessionTitle === undefined) return;
    const title = snapshot.sessionTitle.trim();
    if (title.length === 0 || (snapshot.sessionTitleSource !== "user" && isPlaceholderSessionTitle(title))) return;
    const sessionId = snapshot.sessionId;
    patchSessionHistoryMetadata(sessionId, { title });
    void sessionAction(() => titleRefresh.current(currentSessionWorkspaceId));
  }, [scope, currentSessionWorkspaceId, patchSessionHistoryMetadata, previewMode.preview, semanticTitleKey, snapshot?.sessionId, snapshot?.sessionTitle, snapshot?.sessionTitleSource]);

  const sessionTitleRefreshTimers = useOwnerRef<number[]>(scope, []);
  const refreshSessionTitles = useCallback((workspaceId?: WorkspaceId) => {
    if (previewMode.preview) return;
    const targetWorkspaceId = workspaceId
      ?? state.model.workspaces?.workspaces.find((workspace) => workspace.active)?.workspaceId;
    for (const id of sessionTitleRefreshTimers.current) window.clearTimeout(id);
    sessionTitleRefreshTimers.current = [0, 2_000, 8_000].map((delay) =>
      window.setTimeout(() => {
        void sessionAction(() => refreshHistoryModels());
        if (targetWorkspaceId !== undefined) void sessionAction(() => refreshProjectHistory(targetWorkspaceId));
      }, delay),
    );
  }, [scope, previewMode.preview, refreshHistoryModels, refreshProjectHistory, state.model.workspaces]);
  const streamingHistoryWorkspaceId = residentForSession(residentModel, snapshot?.sessionId)?.workspaceId
    ?? (selectedProject?.id as WorkspaceId | undefined)
    ?? state.model.workspaces?.workspaces.find((workspace) => workspace.active)?.workspaceId;
  const streamingHistoryKey = streamingProjectHistoryRefreshKey({
    preview: previewMode.preview,
    isStreaming: snapshot?.isStreaming,
    sessionId: snapshot?.sessionId,
    workspaceId: streamingHistoryWorkspaceId,
  });
  const refreshSessionTitlesRef = useOwnerRef(scope, refreshSessionTitles);
  useEffect(() => {
    refreshSessionTitlesRef.current = refreshSessionTitles;
  }, [scope, refreshSessionTitles]);
  useEffect(() => {
    if (streamingHistoryKey === undefined || streamingHistoryWorkspaceId === undefined) return;
    refreshSessionTitlesRef.current(streamingHistoryWorkspaceId);
  }, [scope, streamingHistoryKey, streamingHistoryWorkspaceId]);
  // Older Runtime binaries do not emit `lastTurnError` on snapshots/residents.
  // When such a resident settles from running/compacting to idle, refresh its
  // workspace history once so the Host catalog's JSONL scan surfaces API errors.
  const previousResidentPhasesRef = useOwnerRef(scope, new Map<SessionId, string>());
  useEffect(() => {
    const previous = previousResidentPhasesRef.current;
    if (previewMode.preview) {
      previous.clear();
      return;
    }
    const refreshWorkspaces = new Set<WorkspaceId>();
    for (const row of residentRows) {
      const prior = previous.get(row.sessionId);
      if (row.phase === "idle" && row.lastTurnError === undefined && (prior === "running" || prior === "compacting")) {
        refreshWorkspaces.add(row.workspaceId);
      }
    }
    previousResidentPhasesRef.current = new Map(residentRows.map((row) => [row.sessionId, row.phase]));
    for (const workspaceId of refreshWorkspaces) void sessionAction(() => refreshProjectHistory(workspaceId));
  }, [scope, previewMode.preview, refreshProjectHistory, residentRows]);
  useEffect(() => () => {
    for (const id of sessionTitleRefreshTimers.current) window.clearTimeout(id);
  }, [scope]);

  const closeArchiveConfirm = () => setArchivePending(null);
  const confirmArchive = () => {
    if (!archivePending) return;
    if (archiveSuppressChecked) suppressArchiveConfirmation(archivePending.kind === "preview" ? "preview" : "real");
    executeArchive(archivePending);
  };

  /** 真实模式「取消归档」：session.unarchive 恢复到进行中列表，回执结果供批量操作汇总。 */
  const unarchiveThread = async (entry: SessionHistoryEntry): Promise<boolean> => {
    if (unarchiveBusyThreadIdsRef.current.has(entry.threadId)) return false;
    const busy = new Set(unarchiveBusyThreadIdsRef.current);
    busy.add(entry.threadId);
    unarchiveBusyThreadIdsRef.current = busy;
    return await sessionWait(() => workspaceActionQueue.enqueue(async () => {
      try {
        const targetWorkspaceId = entry.sessionKind === "chat" ? CHAT_WORKSPACE_ID : historyWorkspaceId;
        await withWorkspaceClient(targetWorkspaceId, async scoped => {
          const handle = await scoped.command("session.unarchive", { threadId: entry.threadId });
          await waitReceipt(scoped, handle.requestId);
        });
        if (entry.sessionId) patchSessionHistoryMetadata(entry.sessionId, { status: "active" });
        setArchiveRevision(revision => revision + 1);
        archiveStore.restored(entry, targetWorkspaceId);
        await sessionWait(() => refreshHistoryModels(targetWorkspaceId));
        setShellNotice({ text: zhRef.current ? `已恢复「${entry.title}」` : `Restored "${entry.title}"`, icon: "check" });
        return true;
      } catch (error) {
        setShellNotice({ text: hostErrorMessage(error, zhRef.current ? "取消归档失败" : "Failed to unarchive"), icon: "alert" });
        return false;
      } finally {
        const done = new Set(unarchiveBusyThreadIdsRef.current);
        done.delete(entry.threadId);
        unarchiveBusyThreadIdsRef.current = done;
      }
    }));
  };

  const sessionWillStop = (sessionId: SessionId | string | undefined) => {
    if (!sessionId) return false;
    const resident = residentForSession(residentModel, sessionId);
    return (resident !== undefined && resident.phase !== "idle")
      || (sessionId === snapshot?.sessionId && (snapshot.isStreaming || snapshot.isCompacting || snapshot.pendingInteraction !== undefined));
  };

  const withWorkspaceClient = useCallback(async <T,>(
    workspaceId: WorkspaceId | undefined, run: (scoped: StudioClient) => Promise<T>, sessionId?: SessionId,
  ): Promise<T> => {
    if (workspaceId === undefined || (workspaceId === contextWorkspaceId && (!sessionId || sessionId === snapshot?.sessionId))) return run(client);
    const target = await sessionWait(() => fileTargets.readyClient(executionTarget.id));
    if (!target.openContext || target.supportsContexts === false) throw new Error(t("history.actionNeedsScopedHost"));
    // The opened context must enter finally even if the owner left while opening.
    const scoped = await target.openContext({ workspaceId, ...(sessionId ? { sessionId } : {}) });
    try {
      return await sessionWait(() => run(scoped));
    } finally {
      await scoped.close().catch(() => {});
    }
  }, [client, contextWorkspaceId, snapshot?.sessionId, executionTarget.id, fileTargets, sessionWait, t]);
  // A conversation restore can resume its target. Keep that binding off the current document.
  const withHistoryClient = useCallback(<T,>(sessionId: SessionId, run: (scoped: StudioClient) => Promise<T>) =>
    withWorkspaceClient(historyWorkspaceId, run, sessionId), [historyWorkspaceId, withWorkspaceClient]);

  const removeDeletedSessionViews = (entries: readonly SessionHistoryEntry[], workspaceId: WorkspaceId | undefined, keepHistory: boolean) => {
    if (entries.length === 0) return;
    removeHistorySessions(entries);
    const deleted = new Set<string>(entries.flatMap(entry => entry.sessionId ? [entry.historyId, entry.sessionId] : [entry.historyId]));
    const view = deletionView.current;
    if (deleted.has(view.historyId ?? "") || deleted.has(view.sessionId ?? "")) {
      onNewThread();
      setSelectedProvisionalSessionId(undefined);
      if (!mdi || keepHistory) beginDockDraft(workspaceId ?? null);
      if (!mdi && !keepHistory) go("workbench");
    }
    for (const entry of entries) {
      const id = entry.sessionId;
      if (!id) continue;
      if (workspaceId) realDirectory?.tombstone({ targetId: executionTarget.id, workspaceId, sessionId: id });
      dock.store.deleteSession({ target: executionTarget.id ?? "local", project: workspaceId ?? null, session: id });
      provisionalStore.exclude(String(id));
      composerDraftBook.deleteSession(String(id));
      void sessionAction(() => getDefaultThumbStore().dropSession(String(id)).catch(() => {}));
    }
    setProvisionalThreadsBySession(current => Object.fromEntries(Object.entries(current).filter(([id]) => !deleted.has(id))));
    mdi?.store.removeSessionViews(executionTarget.id, workspaceId, deleted, t("menu.newThread"), keepHistory ? mdi.document.id : undefined);
  };

  const refreshAfterDeletion = async (workspaceId: WorkspaceId | undefined) => {
    if (workspaceId === undefined) {
      await sessionWait(() => refreshHistoryModels());
      setArchiveRevision(revision => revision + 1);
      return;
    }
    await sessionWait(() => Promise.all([
      refreshHistoryModels(workspaceId),
      client.query("history.list", { workspaceId, limit: PROJECT_THREADS_QUERY_MAX }).then(model => {
        if (historyWorkspaceRef.current === workspaceId) setHistoryCatalog({ workspaceId, model });
      }).catch(() => {}),
    ]));
    if (historyWorkspaceRef.current === workspaceId) setArchiveRevision(revision => revision + 1);
  };

  const deleteSessionThread = (
    entry: SessionHistoryEntry, deleteManagedArtifacts: boolean, workspaceId: WorkspaceId | undefined, keepHistory: boolean,
  ): Promise<boolean> => workspaceActionQueue.enqueue(async () => {
    const removal = await sessionWait(() => withWorkspaceClient(workspaceId, async scoped => {
      const handle = await sessionWait(() => scoped.command("session.delete", { threadId: entry.threadId, deleteManagedArtifacts }));
      return await sessionWait(() => waitReceipt<CommandResult<"session.delete">>(scoped, handle.requestId));
    }));
    const title = entry.title?.trim() || t("conversation.untitledSession");
    const cleanupWarning = removal.cleanup === "partial" ? removal.message ?? "" : undefined;
    if (mdi) {
      mdi.store.setDeletionNotice({ title, cleanupWarning });
    } else {
      setShellNotice(cleanupWarning !== undefined
        ? { text: "", partialDeletion: { title, details: cleanupWarning }, icon: "alert", sticky: true }
        : { text: t("history.deletedSession", { title }), icon: "trash" });
    }
    removeDeletedSessionViews([entry], workspaceId, keepHistory);
    await sessionWait(() => refreshAfterDeletion(workspaceId));
    return true;
  });

  const deleteArchivedSessions: DeleteArchivedSessions = (entries, onProgress) => {
    const workspaceId = historyWorkspaceId;
    return workspaceActionQueue.enqueue(async () => {
      const outcomes: ArchivedDeleteOutcome[] = [];
      const removed: SessionHistoryEntry[] = [];
      await sessionWait(() => withWorkspaceClient(workspaceId, async scoped => {
        for (const entry of entries) {
          try {
            const handle = await sessionWait(() => scoped.command("session.deleteArchived", { threadId: entry.threadId }));
            const result = await sessionWait(() => waitReceipt<CommandResult<"session.deleteArchived">>(scoped, handle.requestId));
            removed.push(entry);
            outcomes.push({
              threadId: entry.threadId,
              status: "deleted",
              ...(result.cleanup === "partial" ? { cleanupWarning: result.message ?? "" } : {}),
            });
          } catch (error) {
            const reason = hostErrorMessage(error, t("history.deleteSessionFailed"));
            if (outcomes.length === 0 && ((error as { code?: string } | null)?.code === "CAPABILITY_UNAVAILABLE" || reason.includes("session.deleteArchived"))) {
              throw new Error(t("history.batchDeleteNeedsUpdate"));
            }
            outcomes.push({ threadId: entry.threadId, status: "failed", reason });
          }
          onProgress(outcomes.length);
        }
      }));
      removeDeletedSessionViews(removed, workspaceId, true);
      await sessionWait(() => refreshAfterDeletion(workspaceId));
      return outcomes;
    });
  };

  const recordPreviewDeletion = (ids: readonly string[], keepHistory: boolean) => {
    const threads = new Set(ids.map(id => PREVIEW_HISTORY_THREADS[id] ?? id));
    for (const thread of threads) {
      const project = findPreviewThread(thread, zh)?.project;
      if (project) previewDirectory?.tombstone({ targetId: project.remote?.targetId ?? null,
        workspaceId: project.id as WorkspaceId, sessionId: previewSessionId(thread) as SessionId });
    }
    if (mdi) {
      mdi.store.recordPreviewDeletion([...threads]);
      mdi.store.removeSessionViews(executionTarget.id, previewProjectId, threads, t("menu.newThread"), keepHistory ? mdi.document.id : undefined);
    } else {
      setLocalPreviewDeletes(current => new Set([...current, ...threads]));
    }
    if (threads.has(previewThreadId)) setPreviewThreadId("t0");
  };

  const requestSidebarDelete = (target: SidebarDelete) => {
    if (sidebarDeleteBusy.current) return;
    setSidebarDeleteError(undefined);
    setSidebarDelete(target);
  };
  const discardLocalDraft = (thread: ProvisionalProjectThread) => {
    if (!mdi || thread.documentId !== thread.sessionId) return false;
    const memory = fileTargets.scope(executionTarget.id, thread.documentId).memory;
    const draftBook = memory.get(COMPOSER_DRAFTS_MEMORY_KEY) as ReturnType<typeof createComposerDraftBook> | undefined;
    draftBook?.set(thread.documentId, emptySnapshot());
    memory.delete(DRAFT_PRESET_MEMORY_KEY);
    provisionalStore.exclude(thread.sessionId);
    setProvisionalThreadsBySession(current => {
      const remaining = { ...current };
      delete remaining[thread.sessionId];
      return remaining;
    });
    mdi.store.discardDraft(thread.documentId);
    return true;
  };
  const sidebarPreviewThread = sidebarDelete?.kind === "preview" ? findPreviewThread(sidebarDelete.threadId, zh)?.thread : undefined;
  const sidebarDeleteTarget = sidebarDelete === null ? undefined
    : sidebarDelete.kind === "directory" ? { title: sidebarDelete.row.title, stopping: sidebarDelete.row.running || !!sidebarDelete.row.wait }
    : sidebarDelete.kind === "preview"
      ? { title: sidebarPreviewThread?.title ?? t("conversation.untitledSession"), stopping: sidebarPreviewThread?.status === "running" || sidebarPreviewThread?.wait !== undefined }
      : sidebarDelete.kind === "provisional"
        ? { title: sidebarDelete.thread.title, stopping: sidebarDelete.thread.running || sessionWillStop(sidebarDelete.thread.sessionId) }
        : { title: sidebarDelete.entry.title?.trim() || t("conversation.untitledSession"), stopping: sessionWillStop(sidebarDelete.entry.sessionId) };

  const confirmSidebarDelete = async (deleteManagedArtifacts: boolean) => {
    if (sidebarDelete === null || sidebarDeleteBusy.current) return;
    if (sidebarDelete.kind === "provisional" && discardLocalDraft(sidebarDelete.thread)) {
      setSidebarDelete(null);
      return;
    }
    if (sidebarDelete.kind === "preview" || (sidebarDelete.kind === "directory" && previewMode.preview)) {
      const title = sidebarDeleteTarget?.title ?? t("conversation.untitledSession");
      if (previewMode.marks) {
        if (mdi) mdi.store.setDeletionNotice({ title, preview: true });
        else setShellNotice({ text: t("history.demoDeleteToast", { title }), icon: "trash" });
      }
      if (sidebarDelete.kind === "directory") {
        const { targetId, workspaceId, threadId, sessionId } = sidebarDelete.row;
        if (sessionId) previewDirectory?.tombstone({ targetId, workspaceId, sessionId });
        if (threadId) {
          mdi?.store.recordPreviewDeletion([threadId]);
          mdi?.store.removeSessionViews(executionTarget.id, workspaceId, new Set([threadId]), t("menu.newThread"));
          if (previewProjectId === workspaceId && previewThreadId === threadId) setPreviewThreadId("t0");
        }
      } else recordPreviewDeletion([sidebarDelete.threadId], false);
      setSidebarDelete(null);
      return;
    }
    sidebarDeleteBusy.current = true;
    setSidebarDeleting(true);
    setSidebarDeleteError(undefined);
    try {
      if (sidebarDelete.kind === "directory") {
        const { row } = sidebarDelete;
        const { workspaceId, targetId, sessionId, historyId } = row;
        const removed = await realDirectory?.dispatch("delete", row, async (_, scoped) => {
          const threadId = row.threadId ?? (await scoped.query("history.list", { workspaceId, ...(sessionId && { sessionId }), limit: 1 }))
            .entries.find(entry => sessionId && entry.sessionId === sessionId)?.threadId;
          if (!threadId) throw new Error(t("history.deleteHistoryPending"));
          const handle = await scoped.command("session.delete", { threadId, deleteManagedArtifacts });
          const result = await waitReceipt<CommandResult<"session.delete">>(scoped, handle.requestId);
          const title = row.title;
          const cleanupWarning = result.cleanup === "partial" ? result.message ?? "" : undefined;
          if (mdi) mdi.store.setDeletionNotice({ title, cleanupWarning });
          else setShellNotice({ text: t("history.deletedSession", { title }), icon: "trash" });
          if (sessionId) {
            realDirectory.tombstone({ targetId, workspaceId, sessionId });
            sessionComposerDraftBook(targetId, false).deleteSession(sessionId);
            dock.store.deleteSession({ target: targetId ?? "local", project: workspaceId, session: sessionId });
            archiveStoreForTarget(targetId).provisional.exclude(sessionId);
          }
          const history = historyStoreForTarget(targetId);
          const previous = history.getProject(workspaceId)?.model?.entries.find(entry => entry.threadId === threadId);
          if (previous) history.removeSessions([previous]);
          const ids = new Set([threadId, ...(historyId ? [historyId] : []), ...(sessionId ? [sessionId] : [])]);
          mdi?.store.removeSessionViews(targetId, workspaceId, ids, t("menu.newThread"));
          await realDirectory.getTarget(targetId)?.reconcile(workspaceId);
        });
        if (!removed) throw new Error(t("sidebar.actionFailed"));
        setSidebarDelete(null);
        return;
      }
      const entry = sidebarDelete.kind === "real" ? sidebarDelete.entry : await sessionWait(() => resolveProvisionalHistoryEntry(sidebarDelete.thread));
      if (!entry) throw new Error(t("history.deleteHistoryPending"));
      const workspaceId = sidebarDelete.kind === "real" ? sidebarDelete.workspaceId : sidebarDelete.thread.workspaceId;
      await sessionWait(() => deleteSessionThread(entry, deleteManagedArtifacts, workspaceId, false));
      setSidebarDelete(null);
    } catch (error) {
      setSidebarDeleteError(error);
    } finally {
      sidebarDeleteBusy.current = false;
      setSidebarDeleting(false);
    }
  };

  // Header, topbar and row menus share the exact same confirmation path as /fork.
  const [pathRequest, setPathRequest] = useOwnerState<PathRequest>(scope);
  const [forkNonce, setForkNonce] = useOwnerState(scope, 0);
  const forkThread = () => { onRoute("workbench"); setForkNonce(value => value + 1); };

  const reportHandoffError = (error: unknown) => {
    setShellNotice({ text: hostErrorMessage(error, zhRef.current ? "交接失败" : "Handoff failed"), icon: "alert" });
  };
  // Serialize dispatch with workspace switches. The summary can finish while the user is elsewhere.
  const startHandoff = async () => {
    const sourceId = client.getState?.().entities.snapshot?.sessionId;
    const handle = await sessionWait(() => client.command("session.handoff", {}));
    void sessionAction(() => waitReceipt<{ sessionId: string }>(client, handle.requestId, null).then(async receipt => {
      // Older runtimes create a successor session. Follow it only while it is still active.
      if (sourceId && receipt.sessionId !== sourceId && client.getState?.().entities.snapshot?.sessionId === receipt.sessionId) {
        await sessionWait(() => selectBranchedSession(receipt.sessionId));
      }
      setShellNotice({ text: zhRef.current ? "会话交接已完成" : "Session handoff complete", icon: "check" });
    }).catch(reportHandoffError));
  };
  const handoffThread = () => {
    void sessionAction(() => workspaceActionQueue.enqueue(startHandoff).catch(reportHandoffError));
  };

  /** 顶栏 Compact：与 Composer 发送一样，先 ensureSelectedSessionActive（历史会话
      只读打开时 Runtime 仍停在空会话上），再 operator.invoke builtin.compact。 */
  const can = (id: string) => {
    const connection = state.clientState?.connection;
    const manifest = usableCapabilityManifest(state.model.capabilities, connection?.capabilityManifest, state.bootstrap?.capabilityManifest);
    return !connection?.resyncRequired && (connection?.runtime ?? state.bootstrap?.runtime)?.classification !== "limited-system"
      && manifest?.capabilities.some(capability => capability.id === id && capability.grade !== "unavailable") === true;
  };
  const compactThread = (target?: { sessionId?: SessionId; threadId?: ThreadId }) => {
    const current = snapshotFrom(state), targetId = target?.sessionId ?? selected?.sessionId;
    if (current?.sessionId && current.isStreaming && (!targetId || targetId === current.sessionId) && can("session.compaction.enqueue")) {
      void sessionAction(() => workspaceActionQueue.enqueue(async () => {
        try { const handle = await sessionWait(() => client.command("session.compaction.enqueue", { sessionId: current.sessionId! })); await sessionWait(() => waitReceipt(client, handle.requestId)); setShellNotice({ text: zhRef.current ? "已排队压缩；后续消息将在压缩后发送" : "Compaction queued; subsequent messages will be sent after compaction", icon: "queue" }); }
        catch (error) { setShellNotice({ text: hostErrorMessage(error, zhRef.current ? "排队压缩失败" : "Failed to queue compaction"), icon: "alert" }); }
      }));
      return;
    }
    const compactToken = beginCompact();
    void sessionAction(() => workspaceActionQueue.enqueue(async () => {
      // target：行级菜单显式指定所在行会话；顶栏缺省作用于当前查看会话。
      const targetSessionId = target?.sessionId ?? selected?.sessionId;
      const targetThreadId = target?.threadId ?? selected?.threadId;
      try {
        await sessionWait(() => ensureSelectedSessionActive(client, {
          ...(targetSessionId === undefined ? {} : { selectedSessionId: targetSessionId }),
          ...(targetThreadId === undefined ? {} : { selectedThreadId: targetThreadId }),
        }));
        if (isCompactCancelled(compactToken)) {
          setShellNotice({ text: zhRef.current ? "已取消压缩" : "Compaction cancelled", icon: "info" });
          return;
        }
        const handle = await sessionWait(() => client.command("operator.invoke", { commandId: "builtin.compact" }));
        const outcome = await sessionWait(() => waitReceipt<OperatorInvokeOutcome>(client, handle.requestId));
        if (isCompactCancelled(compactToken)) {
          setShellNotice({ text: zhRef.current ? "已取消压缩" : "Compaction cancelled", icon: "info" });
          return;
        }
        const notice = compactNoticeFromOutput(outcome.output, { successText: zhRef.current ? "已压缩上下文" : "Context compacted" });
        setShellNotice({
          text: notice.text,
          icon: notice.ok ? "check" : "alert",
        });
        if (notice.ok) refreshViewedTelemetry();
      } catch (error) {
        if (isCompactCancelled(compactToken)) {
          setShellNotice({ text: zhRef.current ? "已取消压缩" : "Compaction cancelled", icon: "info" });
        } else {
          setShellNotice({ text: hostErrorMessage(error, zhRef.current ? "压缩失败" : "Compaction failed"), icon: "alert" });
        }
      } finally {
        endCompact(compactToken);
      }
    }));
  };

  /** 压缩进行中「取消」：复用 core.abort 取消当前压缩（与原生 Esc 同语义）。
      标记取消请求，让在飞的压缩回执按「已取消压缩」提示。 */
  const cancelCompact = () => {
    const token = compactTokenRef.current;
    compactCancelledTokensRef.current.add(token);
    void sessionAction(() => (async () => {
      try {
        const handle = await sessionWait(() => client.command("core.abort", {}));
        await sessionWait(() => waitReceipt(client, handle.requestId));
      } catch (error) {
        compactCancelledTokensRef.current.delete(token);
        setShellNotice({ text: hostErrorMessage(error, zhRef.current ? "取消压缩失败" : "Failed to cancel compaction"), icon: "alert" });
      }
    })());
  };

  /** 顶栏「对话选项」导出：builtin.export 生成自包含 HTML；导出路径来自
      operator.invoke 回执的命令输出（Host 侧透传，非演示数据）。 */
  const exportThread = () => {
    void sessionAction(() => workspaceActionQueue.enqueue(async () => {
      try {
        const handle = await sessionWait(() => client.command("operator.invoke", { commandId: "builtin.export" }));
        const outcome = await sessionWait(() => waitReceipt<OperatorInvokeOutcome>(client, handle.requestId));
        const exportedLine = outcome.output.find((line) => /export/i.test(line));
        setShellNotice({ text: exportedLine ?? (zhRef.current ? "已导出对话（HTML）" : "Conversation exported (HTML)"), icon: "check" });
      } catch (error) {
        setShellNotice({ text: hostErrorMessage(error, zhRef.current ? "导出失败" : "Export failed"), icon: "alert" });
      }
    }));
  };

  /** 侧栏会话行 ⋯ 菜单：先确保所在行会话「已查看 + Runtime 活动会话」（必要时
      切工作区并 resume），再执行与顶栏「对话选项」同款的动作。失败即中止，
      绝不让动作落到错误的活动会话上。 */
  const runThreadRowAction = (entry: SessionHistoryEntry, workspaceId: WorkspaceId | undefined, action: ThreadRowActionKind) => {
    void sessionAction(() => workspaceActionQueue.enqueue(async () => {
      try {
        if (action === "rename") {
          openRenameDialog(entry.title ?? t("conversation.untitledSession"), { ...(entry.sessionId === undefined ? {} : { sessionId: entry.sessionId }), threadId: entry.threadId, ...(workspaceId === undefined ? {} : { workspaceId }) });
          return;
        }
        if (action === "pin" && entry.sessionKind === "chat" && entry.sessionId) {
          const targetSessionId = entry.sessionId;
          const pinned = !entry.pinned;
          const host = await sessionWait(() => fileTargets.readyClient(null));
          await sessionWait(() => withLocalChatSession(host, targetSessionId, async scoped => {
            const handle = await scoped.command("session.history.pin", { sessionId: targetSessionId, targetSessionId, pinned });
            await waitReceipt(scoped, handle.requestId);
          }, t("pureChat.updateHost")));
          patchSessionHistoryMetadata(targetSessionId, { pinned });
          await refreshHistoryModels(CHAT_WORKSPACE_ID);
          return;
        }
        if (action === "pin") {
          if (!snapshot?.sessionId || !entry.sessionId) throw new Error(zhRef.current ? "请先连接 Runtime" : "Connect a Runtime first");
          const pinned = !entry.pinned;
          const handle = await sessionWait(() => client.command("session.history.pin", { sessionId: snapshot.sessionId, targetSessionId: entry.sessionId!, pinned }));
          await sessionWait(() => waitReceipt(client, handle.requestId));
          if (entry.sessionId) patchSessionHistoryMetadata(entry.sessionId, { pinned });
          setArchiveRevision(revision => revision + 1);
          const pinWorkspaceId = workspaceId
            ?? (Object.entries(projectHistoryCache).find(([, value]) =>
              value.model?.entries.some(candidate => candidate.historyId === entry.historyId || candidate.sessionId === entry.sessionId),
            )?.[0] as WorkspaceId | undefined)
            ?? residentForSession(residentModel, entry.sessionId)?.workspaceId
            ?? (selectedProject?.id as WorkspaceId | undefined);
          await sessionWait(() => refreshHistoryModels(pinWorkspaceId));
          return;
        }
        await sessionWait(() => openHistoryEntry(entry, workspaceId, { resumeForAction: true, skipQueue: true }));
        switch (action) {
          case "fork":
            forkThread();
            break;
          case "handoff":
            await sessionWait(() => startHandoff());
            break;
          case "compact":
            compactThread({
              ...(entry.sessionId === undefined ? {} : { sessionId: entry.sessionId }),
              threadId: entry.threadId,
            });
            break;
          case "export":
            exportThread();
            break;
        }
      } catch (error) {
        if (error instanceof SessionSwitchCancelledError) return;
        setSessionActionError(hostErrorMessage(error, zhRef.current ? "会话操作失败" : "Conversation action failed"));
      }
    }));
  };

  const waitForNewSession = useCallback(
    () => sessionCreateWaitRef.current ?? Promise.resolve({ ok: true } as const),
    [scope],
  );
  const runSessionCreate = useCallback((work: () => Promise<(OperatorStateSnapshot & { worktreeWorkspaceId?: WorkspaceId }) | void>, coldDraft = false) => {
    if (sessionCreateWaitRef.current) return;
    setCreatingSession(true);
    const creatingScope = dockSelectionRef.current;
    const previousSessionId = client.getState?.()?.entities.snapshot?.sessionId;
    const adoptCreated = (sessionId: string, workspaceId = creatingScope.project) => {
      if (!sessionCurrent()) return;
      if (draftPresetRef.current?.worktree) {
        draftPresetRef.current = withoutDraftWorktree(draftPresetRef.current);
        setDraftPreset(draftPresetRef.current);
      }
      adoptDraftSession({ sessionId, workspaceId, fromScope: creatingScope });
    };
    const pending = work()
      .then((created): NewSessionWaitResult => {
        if (!sessionCurrent()) return { ok: false, error: "Conversation owner released" };
        if (created?.sessionId) {
          adoptCreated(created.sessionId, created.worktreeWorkspaceId);
        }
        return { ok: true, ...(created?.sessionId === undefined ? {} : { sessionId: created.sessionId as SessionId }),
          ...(created?.worktreeWorkspaceId && { worktreeWorkspaceId: created.worktreeWorkspaceId }) };
      })
      .catch((error): NewSessionWaitResult => {
        if (!sessionCurrent()) return { ok: false, error: "Conversation owner released" };
        if (error instanceof WorktreeCancelled) return { ok: false, cancelled: true, error: zhRef.current ? "已取消准备工作树" : "Worktree preparation cancelled" };
        const partial = error as { createdSessionId?: string; worktreeWorkspaceId?: WorkspaceId } | null;
        const currentSessionId = client.getState?.()?.entities.snapshot?.sessionId;
        const createdSessionId = partial?.createdSessionId ?? (!coldDraft && currentSessionId !== previousSessionId ? currentSessionId : undefined);
        if (createdSessionId !== undefined) adoptCreated(createdSessionId, partial?.worktreeWorkspaceId);
        const message = hostErrorMessage(error, zhRef.current ? "新建对话失败" : "Failed to create conversation");
        setShellNotice({ text: message, icon: "alert" });
        return { ok: false, error: message };
      })
      .finally(() => {
        setCreatingSession(false);
        if (sessionCreateWaitRef.current === pending) sessionCreateWaitRef.current = null;
      });
    sessionCreateWaitRef.current = pending;
  }, [adoptDraftSession, client, setDraftPreset]);
  const ensureNewSession = useCallback((preset = draftPreset) => {
    if (previewMode.preview || sessionCreateWaitRef.current) return;
    runSessionCreate(() => workspaceActionQueue.enqueue(async () => {
      const create = async () => {
        const handle = await sessionWait(() => client.command("session.create", draftSessionInput(preset, mdi?.document.ref)));
        return sessionWait(() => waitReceipt<OperatorStateSnapshot>(client, handle.requestId));
      };
      const apply = (created: OperatorStateSnapshot) => sessionWait(() => applyDraftPreset(client, created, preset, zhRef.current, sessionCurrent));
      if (pureChat) {
        const created = await create();
        try { await apply(created); }
        catch (error) { throw Object.assign(new Error(hostErrorMessage(error, zhRef.current ? "应用会话预设失败" : "Failed to apply session preferences")), { createdSessionId: created.sessionId }); }
        refreshSessionTitles();
        return created;
      }
      const controller = new AbortController();
      worktreeController.current = controller;
      try {
        const created = await sessionWait(() => launchDraftWorktree({
          client, create, apply, sourceId: contextWorkspaceId, project: selectedProject?.name ?? contextWorkspaceId,
          intent: preset?.worktree, signal: controller.signal, current: sessionCurrent, zh: () => zhRef.current,
          publish: setDraftWorktree, projects: onWorkspacesChange,
          retained: () => setShellNotice({ text: zhRef.current ? "已保留创建的工作树，可在工作树管理中查看。" : "The new worktree was kept. View it in the worktree manager.", icon: "branch" }),
        }));
        refreshSessionTitles(created.worktreeWorkspaceId);
        return created;
      } finally { worktreeController.current = undefined; }
    }), true);
  }, [client, draftPreset, mdi?.document.ref, previewMode.preview, pureChat, contextWorkspaceId, selectedProject?.name, runSessionCreate, refreshSessionTitles, workspaceActionQueue, onWorkspacesChange, setDraftWorktree, worktreeController, sessionCurrent, sessionWait]);

  const retryDraftPreset = useCallback(async (sessionId: string) => {
    if (previewMode.preview || !draftPreset || mdi?.document.ref.sessionId !== sessionId) return;
    await sessionWait(() => workspaceActionQueue.enqueue(async () => {
      const current = client.getState?.()?.entities.snapshot;
      if (!current || current.sessionId !== sessionId) {
        throw new Error(zhRef.current ? "会话已切换，请重新发送。" : "The session changed. Please send again.");
      }
      await sessionWait(() => applyDraftPreset(client, current, draftPreset, zhRef.current, sessionCurrent, true));
    }));
  }, [client, draftPreset, mdi?.document.ref.sessionId, previewMode.preview, setDraftPreset, workspaceActionQueue]);

  const reuseEmptyDraft = useCallback((targetId: string | null, workspaceId: string | undefined, noContextFiles = false, kind: SessionKind = "agent") => {
    if (!mdi?.active || !mdi.view || sessionCreateWaitRef.current || creatingSession || selectedProvisionalSessionId !== undefined) return false;
    const { document } = mdi;
    if (document.ref.draftId && document.ref.draftId !== "initial" && !composerDraftBook.hydrated) return false;
    if (mdi.store.demo && document.ref.previewThreadId !== "t0") return false;
    if (!isUnboundDraftRef(document.ref) || executionTarget.memory.get(NEXT_MODE_KEY)) return false;
    const draftId = document.ref.draftId === "initial" ? document.id : document.ref.draftId;
    if (draftId && composerDraftBook.getNewChatsSnapshot().some(draft => draft.key === draftId && draft.promptDraftId)) return false;
    if (document.ref.targetId !== targetId || (document.ref.workspaceId ?? null) !== (workspaceId ?? null)) return false;
    if ((document.ref.sessionKind ?? "agent") !== kind || (document.ref.chatSystemPrompt && document.ref.chatSystemPrompt.mode !== "default")) return false;
    if (!!document.ref.noContextFiles !== noContextFiles) return false;
    const draft = composerRef.current?.getSnapshot() ?? emptySnapshot();
    if (!snapshotIsEmpty(draft) || draft.doc.nodes.some(node => node.type === "chip") || draftSkills.size > 0) return false;
    if (draftPreset?.worktree || draftPreset?.model !== undefined || draftPreset?.thinking !== undefined || draftPreset?.approvalMode !== undefined) return false;
    if (!go("workbench")) return false;
    mdi.store.focus(mdi.view.id);
    composerFocusPending.current = true;
    queueMicrotask(() => { if (sessionCurrent()) focusPendingComposer(); });
    return true;
  }, [scope, composerDraftBook, executionTarget.memory, mdi?.active, mdi?.document, mdi?.view?.id, creatingSession, selectedProvisionalSessionId, draftSkills, draftPreset, go, workbenchHidden]);

  // A directory "+" can reuse an empty main view only when that is where it would open.
  const reuseDirectoryDraft = useCallback((targetId: string | null, workspaceId: string, kind: SessionKind = "agent") =>
    mdi?.view?.placement === "main" && !mdi.store.isWindowed() && reuseEmptyDraft(targetId, workspaceId, false, kind),
  [mdi?.view?.placement, mdi?.store, reuseEmptyDraft]);

  const newPureChat = useCallback((prompt?: ChatSystemPromptConfig) => {
    if (!mdi || !chatAvailable) return;
    expandProject(CHAT_WORKSPACE_ID);
    if (!prompt && reuseDirectoryDraft(null, CHAT_WORKSPACE_ID, "chat")) return;
    mdi.store.openFromDirectory({ targetId: null, workspaceId: CHAT_WORKSPACE_ID, sessionKind: "chat",
      draftId: createDraftId(), chatSystemPrompt: prompt,
      agentWorkspaceId: mdi.document.ref.workspaceId === CHAT_WORKSPACE_ID ? mdi.document.ref.agentWorkspaceId : mdi.document.ref.workspaceId });
  }, [chatAvailable, mdi, expandProject, reuseDirectoryDraft]);

  const changeChatDraft = (kind: SessionKind, prompt?: ChatSystemPromptConfig) => {
    if (!mdi || !isUnboundDraftRef(mdi.document.ref) || creatingSession || kind === "chat" && !chatAvailable) return;
    const ref = mdi.document.ref;
    const project = ref.agentWorkspaceId ?? (ref.workspaceId !== CHAT_WORKSPACE_ID ? ref.workspaceId : undefined)
      ?? (previewMode.preview ? getPreviewProjects(zh)[0]?.id : (state.model.workspaces?.workspaces.find(row => row.active) ?? state.model.workspaces?.workspaces[0])?.workspaceId);
    const workspaceId = kind === "chat" ? CHAT_WORKSPACE_ID : project;
    const draftId = !ref.draftId || ref.draftId === "initial" ? createDraftId() : ref.draftId;
    const owner = ref.draftId === "initial" ? mdi.document.id : ref.draftId;
    const draft = composerRef.current?.getSnapshot() ?? composerDraftBook.get(owner) ?? emptySnapshot();
    const config = prompt ?? ref.chatSystemPrompt;
    if (kind === "chat" && draftPresetRef.current?.worktree) {
      draftPresetRef.current = withoutDraftWorktree(draftPresetRef.current);
      setDraftPreset(draftPresetRef.current);
    }
    composerDraftBook.set(draftId, draft, { kind: "new-chat", workspaceId, sessionKind: kind, chatSystemPrompt: config, preset: draftPresetRef.current });
    mdi.store.updateDocument(mdi.document.id, { ref: { ...ref, draftId, workspaceId, agentWorkspaceId: project,
      sessionKind: kind, chatSystemPrompt: config, ...(previewMode.preview ? { previewProjectId: workspaceId, previewThreadId: "t0" } : {}) } });
    if (previewMode.preview && workspaceId) { setPreviewProjectId(workspaceId); setPreviewThreadId("t0"); }
    commitDockSelection({ target: executionTarget.id ?? "local", project: workspaceId ?? null, session: draftId, draft: true });
  };

  useEffect(() => {
    if (mdi?.active && !state.loading && !previewMode.preview && chatAvailable
      && state.model.workspaces?.workspaces.length === 0 && mdi.document.ref.draftId === "initial"
      && !mdi.document.ref.sessionKind && isUnboundDraftRef(mdi.document.ref) && !snapshot?.sessionId) {
      changeChatDraft("chat");
    }
  }, [mdi?.active, mdi?.document.ref, state.loading, previewMode.preview, chatAvailable, state.model.workspaces, snapshot?.sessionId]);

  const startNewChat = useCallback((noContextFiles?: boolean) => {
    if (!noContextFiles && chatAvailable && !pureChat && !previewMode.preview && !state.model.workspaces?.workspaces.length) {
      newPureChat();
      return;
    }
    if (mdi) {
      if (noContextFiles && pureChat) {
        const workspaceId = mdi.document.ref.agentWorkspaceId ?? state.model.workspaces?.workspaces[0]?.workspaceId;
        mdi.store.openFromDirectory({ targetId: executionTarget.id, workspaceId, sessionKind: "agent", draftId: createDraftId(), noContextFiles });
        return;
      }
      if (pureChat) expandProject(CHAT_WORKSPACE_ID);
      if (reuseEmptyDraft(executionTarget.id, mdi.document.ref.workspaceId, noContextFiles, pureChat ? "chat" : "agent")) return;
      const options = noContextFiles ? { noContextFiles: true } : undefined;
      if (mdi.view) {
        const transferTerminal = !pureChat && !dock.store.getSnapshot().layout.floats.some(group => group.pin && group.panels.includes("terminal"));
        mdi.store.startDraftInView(mdi.view.id, transferTerminal ? (from, to) => terminalStore.transferConversation(from, to) : undefined, t("menu.newThread"), options);
      } else mdi.store.openNewWindow(mdi.document, options);
      return;
    }
    if (previewMode.preview) {
      if (go("workbench")) setPreviewThreadId("t0");
      return;
    }
    if (sessionCreateWaitRef.current || !go("workbench")) return;
    navigationGate.next();
    setSessionActionError(undefined);
    setSelectedProvisionalSessionId(undefined);
    onNewThread();
    beginDockDraft(state.model.workspaces?.activeWorkspaceId ?? selectedProject?.id ?? null);
    runSessionCreate(() => workspaceActionQueue.enqueue(async () => {
      const handle = await sessionWait(() => client.command("session.create", noContextFiles ? { noContextFiles: true } : {}));
      const created = await sessionWait(() => waitReceipt<OperatorStateSnapshot>(client, handle.requestId));
      refreshSessionTitles();
      return created;
    }));
  }, [client, go, navigationGate, onNewThread, previewMode.preview, runSessionCreate, refreshSessionTitles, workspaceActionQueue, beginDockDraft, selectedProject?.id, state.model.workspaces?.activeWorkspaceId, mdi?.store, mdi?.view?.id, mdi?.document.id, dock.store, terminalStore, t, reuseEmptyDraft, executionTarget.id, newPureChat, chatAvailable, pureChat, state.model.workspaces, expandProject]);

  const applySlashUi = (ui: SlashNativeUi, args?: string): void => {
    if (ui === "settings") { go("settings"); return; }
    if (ui === "model-config") { go("model-config"); return; }
    if (ui === "capabilities-mcp") { setCapIntent("mcp"); go("capabilities"); return; }
    if (ui === "capabilities-plugins") { setCapIntent("plugins"); go("capabilities"); return; }
    if (ui === "capabilities-slash") { setCapIntent("slash"); go("capabilities"); return; }
    if (ui === "agent-hub") { go("agent-hub"); return; }
    if (ui === "history") { go("history"); return; }
    if (ui === "new-chat") { startNewChat(); return; }
    if (ui === "command-palette") { openPalette(); return; }
    if (ui === "skills-drawer") { setSkillsOpen(true); return; }
    if (ui === "scheduled-prompts") {
      setSlashUiIntent({ ui, args: args ?? "" }, window);
      go("workbench");
      return;
    }
    setSlashUiIntent(ui === "local-files" ? { ui, name: args ?? "" } : ui, window);
    go("workbench");
  };
  const setSlashCompactPending = useCallback((pending: boolean, token?: number): number | void => {
    if (pending) return beginCompact();
    endCompact(token);
  }, [beginCompact, endCompact]);

  const runSlashFromShell = (command: StudioSlashCommand, args: string): Promise<boolean> => executeSlashCommand(command, args, {
    client,
    preview: previewMode.preview,
    sessionId: selectedProvisionalSessionId ?? viewedSessionId,
    zh: zhRef.current,
    ...(selected?.threadId === undefined ? {} : { threadId: selected.threadId }),
    onConfirmDestructive: (row, value) => window.confirm(zhRef.current ? `确定执行 /${row.name}${value ? ` ${value}` : ""}？此操作会改会话状态。` : `Run /${row.name}${value ? ` ${value}` : ""}? This modifies session state.`),
    onUnavailable: row => setShellNotice({ text: row.disabledReason ?? (zhRef.current ? `/${row.name} 暂不可用` : `/${row.name} is unavailable`), icon: "alert" }),
    onNativeUi: applySlashUi,
    onBtw: async (question, row, value) => {
      go("workbench");
      dock.store.dispatch({ type: "open", panel: "btw" });
      if (previewMode.preview) { setBtwDemoRound(0); return true; }
      if (row.side) return btwSession.ask(question, true, undefined, { name: row.name, arguments: value });
      if (question.length === 0) { await sessionWait(() => btwSession.refreshHistory?.()); return true; }
      return btwSession.ask(question, true);
    },
    onPreview: (row, value) => {
      if (previewMode.marks) setShellNotice({ text: zhRef.current ? `演示：/${row.name}${value ? ` ${value}` : ""}` : `Demo: /${row.name}${value ? ` ${value}` : ""}`, icon: "info" });
      return true;
    },
    onTyped: async bound => {
      try {
        const handle = await sessionWait(() => client.command(bound.name, bound.input as CommandInput<CommandName>));
        await sessionWait(() => waitReceipt(client, handle.requestId));
        setShellNotice({ text: zhRef.current ? `已执行 /${command.name}` : `Executed /${command.name}`, icon: "check" });
        return true;
      } catch (error) {
        setShellNotice({ text: hostErrorMessage(error, zhRef.current ? `/${command.name} 失败` : `/${command.name} failed`), icon: "alert" });
        return false;
      }
    },
    onCommit: intent => { setSlashUiIntent({ ui: "selective-commit", intent }, window); go("workbench"); },
    onPinCompleted: refreshPinnedHistory,
    onCompactPending: setSlashCompactPending,
    isCompactCancelled,
    onCompactCancelled: () => setShellNotice({ text: zhRef.current ? "已取消压缩" : "Compaction cancelled", icon: "info" }),
    onCompactComplete: output => {
      const notice = compactNoticeFromOutput(output, { successText: zhRef.current ? "已压缩上下文" : "Context compacted" });
      setShellNotice({ text: notice.text, icon: notice.ok ? "check" : "alert" });
      if (notice.ok) refreshViewedTelemetry();
    },
    onInvokeOutcome: (row, outcome) => {
      const line = outcome.output.find(item => item.trim().length > 0);
      setShellNotice({ text: line ?? (zhRef.current ? `已执行 /${row.name}` : `Executed /${row.name}`), icon: "check" });
      return true;
    },
    onInvokeError: (row, error) => setShellNotice({ text: hostErrorMessage(error, zhRef.current ? `/${row.name} 失败` : `/${row.name} failed`), icon: "alert" }),
    onBindError: message => setShellNotice({ text: message, icon: "alert" }),
  });

  /** 项目行「＋」：在指定项目下新建会话。非激活项目先 workspace.open
   * 并等待回执（Host 在回执前完成 Runtime 重绑），再 session.create，
   * 否则会话会建到旧项目的 cwd 里。 */
  const startNewChatInProject = useCallback((project: SelectedProject) => {
    if (mdi) {
      if (!reuseDirectoryDraft(executionTarget.id, project.id)) mdi.store.openFromDirectory({ targetId: executionTarget.id, workspaceId: project.id, draftId: createDraftId() });
      return;
    }
    if (previewMode.preview) {
      // 预览模式：只切换本地演示状态，不调 Host。
      setPreviewProjectId(project.id);
      setSelectedProject(project);
      setPreviewThreadId("t0");
      setExplorerOpen(true);
      expandProject(project.id);
      go("workbench");
      return;
    }
    if (!go("workbench")) return;
    setSessionActionError(undefined);
    if (sessionCreateWaitRef.current) return;
    const generation = navigationGate.next();
    setSelectedProvisionalSessionId(undefined);
    onNewThread();
    beginDockDraft(project.id);
    runSessionCreate(() => workspaceActionQueue.enqueue(async () => {
      const open = await sessionWait(() => client.command("workspace.open", { workspaceId: project.id as WorkspaceId }));
      const model = await sessionWait(() => waitReceipt<WorkspaceListReadModel>(client, open.requestId));
      if (!navigationGate.isCurrent(generation)) return;
      onWorkspacesChange(model);
      setSelectedProject(project);
      setExplorerOpen(true);
      expandProject(project.id);
      void sessionAction(() => loadProjectHistory(project.id as WorkspaceId));
      const handle = await sessionWait(() => client.command("session.create", {}));
      const created = await sessionWait(() => waitReceipt<OperatorStateSnapshot>(client, handle.requestId));
      refreshSessionTitles(project.id as WorkspaceId);
      return created;
    }));
  }, [client, expandProject, loadProjectHistory, navigationGate, previewMode.preview, go, onNewThread, onWorkspacesChange, runSessionCreate, refreshSessionTitles, workspaceActionQueue, mdi?.store, executionTarget.id, reuseDirectoryDraft]);

  const openManagedWorktree = useCallback(async (workspaceId: string) => {
    await sessionWait(() => waitForNewSession());
    const projects = await sessionWait(() => client.query("projects.list", {}));
    const project = projects.workspaces.find(row => row.workspaceId === workspaceId);
    if (!project) throw new Error("Worktree workspace is no longer registered");
    startNewChatInProject({ id: project.workspaceId, name: project.name });
    const result = await sessionWait(() => waitForNewSession());
    if (!result.ok) throw new Error(result.error);
  }, [client, waitForNewSession, startNewChatInProject]);

  /** opts.resumeForAction：行级「打开并执行」——即使无驻留也 resume，让目标会话
      真正成为 Runtime 活动会话；失败时向上抛出，由调用方统一报告并中止后续动作。 */
  const openHistoryEntry = (entry: SessionHistoryEntry, workspaceId?: WorkspaceId, opts?: { resumeForAction?: boolean; skipQueue?: boolean }): Promise<void> => {
    const cancelled = () => opts?.resumeForAction ? Promise.reject(new SessionSwitchCancelledError()) : Promise.resolve();
    if (!sessionCurrent() || archiveStore.isPending(entry)) return cancelled();
    if (mdi && !opts?.resumeForAction) {
      const provisional = provisionalThreadForHistoryEntry(Object.values(provisionalThreadsBySession), entry);
      const liveTitle = entry.sessionId !== undefined && entry.sessionId === snapshot?.sessionId
        && (snapshot.sessionTitleSource === "user" || !isPlaceholderSessionTitle(snapshot.sessionTitle))
        ? snapshot.sessionTitle
        : undefined;
      const resolvedTitle = sidebarThreadTitle(entry, provisional, t("conversation.untitledSession"), liveTitle);
      mdi.store.openFromDirectory({ targetId: executionTarget.id, workspaceId: entry.sessionKind === "chat" ? CHAT_WORKSPACE_ID : workspaceId ?? mdi.document.ref.workspaceId, sessionKind: entry.sessionKind, sessionId: entry.sessionId, threadId: entry.threadId, historyId: entry.historyId }, resolvedTitle);
      return Promise.resolve();
    }
    if (!onRoute("workbench")) return cancelled();
    const generation = navigationGate.next();
    const current = () => navigationGate.isCurrent(generation) && !archiveStore.isPending(entry);
    setSelectedProvisionalSessionId(undefined);
    if (previewMode.preview) {
      onSelectThread(entry);
      return Promise.resolve();
    }
    const active = state.model.workspaces?.workspaces.find((workspace) => workspace.active);
    const resident = residentModel?.residents.find(row => row.sessionId === entry.sessionId && (!workspaceId || row.workspaceId === workspaceId));
    const targetWorkspaceId = workspaceId ?? resident?.workspaceId ?? active?.workspaceId;
    const workspaceSwitchPending = targetWorkspaceId !== CHAT_WORKSPACE_ID && targetWorkspaceId !== undefined && active?.workspaceId !== targetWorkspaceId && resident === undefined;
    // Same-workspace navigation and resident activation can update the identity
    // immediately. For a cold cross-workspace archive row, wait for workspace.open
    // so the Host archive reader is never asked to scan the old cwd first.
    const selectEntry = () => {
      if (entry.sessionId) commitDockSelection({ target: executionTarget.id ?? "local", project: targetWorkspaceId ?? null, session: entry.sessionId });
      onSelectThread(entry);
    };
    if (!workspaceSwitchPending) selectEntry();
    const run = async () => {
      try {
        if (!current()) return cancelled();
        let workspaces: WorkspaceListReadModel | undefined;
        if (targetWorkspaceId !== undefined && targetWorkspaceId !== CHAT_WORKSPACE_ID) {
          const open = await sessionWait(() => client.command("workspace.open", { workspaceId: targetWorkspaceId }));
          workspaces = await sessionWait(() => waitReceipt<WorkspaceListReadModel>(client, open.requestId));
          if (!current()) return cancelled();
          onWorkspacesChange(workspaces);
          if (workspaceSwitchPending) selectEntry();
          const selectedWorkspace = workspaces.workspaces.find((workspace) => workspace.workspaceId === targetWorkspaceId);
          if (selectedWorkspace !== undefined) {
            setSelectedProject({ id: selectedWorkspace.workspaceId, name: selectedWorkspace.name });
            expandProject(selectedWorkspace.workspaceId);
            void sessionAction(() => loadProjectHistory(selectedWorkspace.workspaceId));
          }
        }
        setExplorerOpen(true);
        // 行级「打开并执行」即使无驻留也要 resume：后续动作（fork/compact/export…）
        // 都作用于 Runtime 活动会话，目标必须先成为活动会话。
        if (opts?.resumeForAction === true || resident !== undefined) {
          if (!current()) return cancelled();
          const handle = await sessionWait(() => client.command("session.resume", { threadId: entry.threadId }));
          const resumed = await sessionWait(() => waitReceipt<OperatorStateSnapshot>(client, handle.requestId));
          if (!current()) return cancelled();
          if (opts?.resumeForAction === true && entry.sessionId !== undefined && resumed.sessionId !== entry.sessionId) {
            throw new Error(zhRef.current ? "恢复的会话与目标会话不一致" : "Resumed session does not match the target session");
          }
        }
        if (navigationGate.isCurrent(generation)) setSessionActionError(undefined);
      } catch (error) {
        if (opts?.resumeForAction === true) throw error;
        if (navigationGate.isCurrent(generation)) setSessionActionError(hostErrorMessage(error, zhRef.current ? "打开会话失败" : "Failed to open conversation"));
      }
    };
    return opts?.skipQueue === true ? run() : workspaceActionQueue.enqueue(run);
  };

  const resolveProvisionalHistoryEntry = async (
    thread: ProvisionalProjectThread,
  ): Promise<SessionHistoryEntry | undefined> => {
    const known = state.model.history?.entries.find((entry) => entry.sessionId === thread.sessionId)
      ?? historyAll?.entries.find((entry) => entry.sessionId === thread.sessionId)
      ?? Object.values(projectHistoryCache)
        .flatMap((historyState) => historyState.model?.entries ?? [])
        .find((entry) => entry.sessionId === thread.sessionId);
    if (known !== undefined) return known;
    const refreshed = await sessionWait(() => client.query("history.list", { workspaceId: thread.workspaceId, sessionId: thread.sessionId, limit: 1 }));
    return refreshed.entries[0];
  };

  const openProvisionalThread = (thread: ProvisionalProjectThread) => {
    if (archiveStore.isPending(thread) || !onRoute("workbench")) return;
    if (mdi) {
      const documents = mdi.store.getSnapshot().documents;
      const existing = (thread.documentId ? documents.find(document => document.id === thread.documentId) : undefined)
        ?? documents.find(document => document.ref.targetId === executionTarget.id && (
          (thread.draftId !== undefined && document.ref.draftId === thread.draftId)
          || (document.ref.workspaceId === thread.workspaceId && (document.ref.sessionId === thread.sessionId || document.ref.draftId === thread.sessionId))
        ));
      mdi.store.openFromDirectory(existing?.ref ?? { targetId: executionTarget.id, workspaceId: thread.workspaceId, ...(thread.submitted ? { sessionId: thread.sessionId } : { draftId: thread.draftId ?? thread.sessionId }) }, thread.title);
      return;
    }
    // The current Runtime session can be viewed immediately even while its
    // JSONL tail is still being flushed and the history catalog has no row yet.
    // Do not turn that normal live state into the misleading "仍在写入" error.
    if (shouldOpenLiveProvisional(thread.sessionId, snapshot?.sessionId)) {
      setSessionActionError(undefined);
      commitDockSelection({ target: executionTarget.id ?? "local", project: thread.workspaceId, session: thread.sessionId });
      setSelectedProvisionalSessionId(thread.sessionId);
      onNewThread();
      onRoute("workbench");
      return;
    }
    if (!thread.submitted) {
      // 未发送的行已经是真实会话：worker 启动即创建会话文件，但还没有
      // 对话消息，历史列表不显示它（模型里也没有，走历史条目选中会失去
      // canvas 的 selectedSessionId）。选择就留在本会话 —— composer 草稿
      // 按会话 id 存储，会随选中一起回到输入框；单会话查询（可命中无消息
      // 的会话）解析 threadId，再显式 resume 让 Runtime 活动会话与视图一致。
      const generation = navigationGate.next();
      commitDockSelection({ target: executionTarget.id ?? "local", project: thread.workspaceId, session: thread.sessionId });
      setSelectedProvisionalSessionId(thread.sessionId);
      onNewThread();
      setSessionActionError(undefined);
      void sessionAction(() => workspaceActionQueue.enqueue(async () => {
        if (!navigationGate.isCurrent(generation)) return;
        try {
          await sessionWait(() => ensureWorkspaceActive(thread.workspaceId));
          if (!navigationGate.isCurrent(generation)) return;
          const entry = await sessionWait(() => resolveProvisionalHistoryEntry(thread));
          if (!navigationGate.isCurrent(generation)) return;
          if (!entry) throw new Error(zhRef.current ? "草稿会话尚未出现在项目目录中，可重新打开。" : "The draft is not in the project catalog yet. Try opening it again.");
          const handle = await sessionWait(() => client.command("session.resume", { threadId: entry.threadId }));
          const resumed = await sessionWait(() => waitReceipt<OperatorStateSnapshot>(client, handle.requestId));
          if (resumed.sessionId !== thread.sessionId) throw new Error(zhRef.current ? "恢复的会话与目标会话不一致" : "Resumed session does not match the target session");
        } catch (error) {
          if (navigationGate.isCurrent(generation)) setSessionActionError(hostErrorMessage(error, zhRef.current ? "恢复会话失败" : "Failed to resume session"));
        }
      }));
      return;
    }
    void sessionAction(() => (async () => {
      const entry = await sessionWait(() => resolveProvisionalHistoryEntry(thread));
      if (entry === undefined) {
        setSessionActionError(zhRef.current ? "会话记录仍在写入，请稍后重试" : "Conversation history is still being written; please try again shortly");
        return;
      }
      openHistoryEntry(entry, thread.workspaceId);
    })());
  };

  const openNewChatDraft = (draft: NewChatDraftSummary) => {
    const record = composerDraftBook.getRecord(draft.key) ?? draft;
    if (!onRoute("workbench")) return;
    if (mdi) {
      mdi.store.openFromDirectory({
        targetId: executionTarget.id, workspaceId: draft.workspaceId, draftId: draft.key, sessionKind: record.sessionKind, chatSystemPrompt: record.chatSystemPrompt,
        ...(draft.boundSessionId ? { sessionId: draft.boundSessionId } : {}),
        ...(draft.noContextFiles ? { noContextFiles: true } : {}),
        ...(previewMode.preview ? { previewProjectId: draft.workspaceId, previewThreadId: "t0" } : {}),
      }, draft.titlePreview ?? t("conversation.newChat"));
      return;
    }
    draftPresetRef.current = record.preset;
    setDraftPreset(record.preset);
    commitDockSelection({ target: executionTarget.id ?? "local", project: draft.workspaceId ?? null,
      session: draft.boundSessionId ?? `draft:${draft.key}`, ...(!draft.boundSessionId ? { draft: true } : {}) });
    setSelectedProvisionalSessionId(draft.boundSessionId);
    onNewThread();
    setFreshView(value => value + 1);
  };
  const discardNewChatDraft = (draft: NewChatDraftSummary, targetId = executionTarget.id) => {
    sessionComposerDraftBook(targetId, previewMode.preview).deleteDraft(draft.key);
    if (mdi) {
      const documents = mdi.store.getSnapshot().documents.filter(doc => doc.ref.targetId === targetId && doc.ref.draftId === draft.key);
      mdi.store.batch(() => {
        for (const doc of documents) {
          const memory = fileTargets.scope(targetId, doc.id).memory;
          memory.delete(DRAFT_PRESET_MEMORY_KEY);
          memory.delete("composer-current-draft");
          mdi.store.discardDraft(doc.id);
        }
      });
    } else if (composerDraftOwner === draft.key || activeDraftRecord?.key === draft.key) {
      draftPresetRef.current = undefined;
      setDraftPreset(undefined);
      setSelectedProvisionalSessionId(undefined);
      onNewThread();
      beginDockDraft(draft.workspaceId ?? null);
    }
  };

  const requestArchiveProvisionalThread = (thread: ProvisionalProjectThread) => {
    if (!thread.submitted) return;
    requestArchive({ kind: "provisional", thread, workspaceId: thread.workspaceId, streaming: thread.running });
  };

  const openForkedSession = async (destination: ForkDestination, mode: ForkOpenMode): Promise<void> => {
    const isPreview = previewMode.preview;
    const project = (isPreview ? previewProjectId : mdi?.document.ref.workspaceId ?? dockSelectionRef.current.project ?? selectedProject?.id ?? state.bootstrap?.selected?.workspaceId) as WorkspaceId;
    const sourceEntry = selected;
    const sourceRef: ConversationRef = mdi?.document.ref ?? { targetId: executionTarget.id, workspaceId: project, sessionId: destination.sourceSessionId,
      ...(sourceEntry ? { historyId: sourceEntry.historyId, threadId: sourceEntry.threadId } : {}),
      ...(isPreview ? { previewThreadId, previewProjectId } : {}) };
    const title = destination.title ?? t("conversation.untitledSession");
    if (!isPreview) {
      await getDefaultThumbStore().copySession(destination.sourceSessionId, destination.sessionId, destination.keptItemIds ?? []).catch(() => {});
    }
    // Publish the draft immediately before opening it so an asynchronous thumbnail
    // copy cannot leave the new images eligible for eviction as an inactive draft.
    const draft = snapshotFromEditorFill(destination.fill, destination.sessionId, zhRef.current);
    const draftId = destination.hasMessages ? undefined : createDraftId();
    const owner = draftId ?? (isPreview ? destination.previewThreadId ?? destination.sessionId : destination.sessionId);
    pendingForkFills.add(draft);
    composerDraftBook.prepareActivation(owner);
    const source = isPreview ? previewThreadId : destination.sourceSessionId;
    composerDraftBook.set(owner, draft, {
      kind: draftId ? "new-chat" : "session", workspaceId: project, sessionKind: sourceRef.sessionKind,
      ...(draftId && { forkedFromSessionId: source }),
    });
    const child = isPreview && !draftId ? destination.previewThreadId : destination.sessionId;
    if (source && child) {
      if (isPreview) previewDirectory?.memory.recordFork(directoryTarget, project, previewSessionId(child), previewSessionId(source));
      else forkTreeMemory(false).recordFork(executionTarget.id, project, child, source);
    }
    if (draftId) composerDraftBook.bindSession(draftId, destination.sessionId);
    if (isPreview && destination.previewThreadId && destination.hasMessages) {
      registerPreviewForkThread(destination.previewThreadId, project, destination.keptItemIds?.length ?? 0, source, destination.originLeafId);
      previewDirectory?.refresh();
    }
    if (!isPreview) {
      if (destination.hasMessages) provisionalStore.setCache(current => ({ ...current, [destination.sessionId]: {
        workspaceId: project, sessionId: destination.sessionId as SessionId, title, titleState: "stable", running: false, submitted: true,
      } }));
      void refreshHistoryModels(project);
    }
    const ref: ConversationRef = { targetId: executionTarget.id, workspaceId: project,
      ...(draftId ? { draftId } : {}),
      ...(isPreview ? { previewThreadId: destination.previewThreadId, previewProjectId: project } : { sessionId: destination.sessionId }) };
    if (mdi) {
      // Activate the originating view for a current-window choice, not an
      // unrelated window the operator may have focused while the receipt ran.
      if (mode === "current" && mdi.view) mdi.store.activate(mdi.view.id);
      mdi.store.open(ref, mode === "new-window" ? "float" : "current", mode === "new-window" ? mdi.store.nextWindowRect() : undefined, title);
    } else if (isPreview) {
      setPreviewThreadId(destination.previewThreadId!);
    } else {
      // Empty forks need no catalog row to be visible and own their draft.
      commitDockSelection({ target: executionTarget.id ?? "local", project, session: destination.sessionId });
      onNewThread(); setSelectedProvisionalSessionId(destination.sessionId); onRoute("workbench");
      // Explicit locate includes empty transcripts; normal history.list does not.
      const history = await client.query("history.list", { workspaceId: project, sessionId: destination.sessionId as SessionId, limit: 1 });
      const entry = history.entries[0];
      if (entry && dockSelectionRef.current.session === destination.sessionId) {
        const handle = await client.command("session.resume", { threadId: entry.threadId });
        await waitReceipt(client, handle.requestId);
      }
    }
    showConversationActionNotice({ key: "forked", preview: isPreview, action: { key: "returnSource", run: async () => {
      if (archiveStore.isPending(sourceRef)) return;
      if (mdi) {
        const existing = mdi.store.viewFor(sourceRef);
        if (existing) mdi.store.focus(existing.id);
        else mdi.store.openFromDirectory(sourceRef, viewedSourceTitle);
      } else if (isPreview) setPreviewThreadId(sourceRef.previewThreadId!);
      else if (sourceEntry) await openHistoryEntry(sourceEntry, project);
      else {
        commitDockSelection({ target: executionTarget.id ?? "local", project, session: destination.sourceSessionId });
        onNewThread(); setSelectedProvisionalSessionId(destination.sourceSessionId);
        const history = await client.query("history.list", { workspaceId: project, sessionId: destination.sourceSessionId as SessionId, limit: 1 });
        if (history.entries[0] && !archiveStore.isPending(history.entries[0])) {
          const handle = await client.command("session.resume", { threadId: history.entries[0].threadId });
          await waitReceipt(client, handle.requestId);
        }
      }
    } } });
  };
  const viewedSourceTitle = threadTitle;

  const selectBranchedSession = async (sessionId: string): Promise<boolean> => {
    if (!sessionCurrent()) return false;
    const project = dockSelectionRef.current.project;
    const fromScope = beginDockDraft(project);
    adoptDraftSession({ sessionId, workspaceId: project, fromScope, clearThreadRef: true, submitted: true });
    await sessionWait(() => refreshHistoryModels(project as WorkspaceId));
    try {
      const history = await sessionWait(() => client.query("history.list", {
        workspaceId: project as WorkspaceId,
        sessionId: sessionId as SessionId,
        limit: PROJECT_THREADS_QUERY_MAX,
        status: "active",
      }));
      const entry = history.entries.find((item) => item.sessionId === sessionId);
      if (entry === undefined) return false;
      if (mdi) onSelectThread(entry);
      else openHistoryEntry(entry);
      return true;
    } catch {
      return false;
    }
  };
  btwOnBranchedRef.current = selectBranchedSession;

  const runPaletteAction = (action: PaletteAction) => {
    closePalette(false);
    switch (action.kind) {
      case "dock": {
        const current = dock.store.getSnapshot();
        if (action.operation === "undo") dock.store.undo();
        else if (action.operation === "redo") dock.store.redo();
        else if (action.operation === "lock") dock.store.updatePreferences({ locked: !current.preferences.locked });
        else if (action.operation === "snap") dock.store.updatePreferences({ snap: !current.preferences.snap });
        else if (action.operation === "rail") dock.store.dispatch({ type: "region", region: "rail", visible: dock.railHiddenByDefault || current.layout.rail.mode === "hidden" });
        else if (action.operation === "files") dock.store.dispatch({ type: "open", panel: "files" });
        else if (action.operation === "file-browser") dock.store.dispatch({ type: "open", panel: "file-browser" });
        else if (action.operation === "reset") dock.store.resetFactory();
        else dock.store.applyPreset(action.operation);
        go("workbench");
        return;
      }
      case "route":
        go(action.route);
        return;
      case "diagnostics":
        if (action.intent !== undefined) setDiagnosticsIntent(action.intent);
        go("diagnostics");
        return;
      case "newPureChat": newPureChat(); return;
      case "newChat":
        startNewChat(action.noContextFiles);
        return;
      case "pickProject":
        void sessionAction(() => pickProject());
        return;
      case "selectThread":
        openHistoryEntry(action.entry);
        return;
      case "previewThread":
        setPreviewThreadId(action.threadId);
        {
          const hit = findPreviewThread(action.threadId, zh);
          if (hit) {
            setPreviewProjectId(hit.project.id);
            setSelectedProject({ id: hit.project.id, name: hit.project.name });
            setExplorerOpen(true);
            expandProject(hit.project.id);
          }
        }
        go("workbench");
        return;
      case "selectProject":
        openProjectFromNavigation(action.project);
        return;
      case "previewProject":
        openPreviewProject(action.id);
        return;
      case "toggleSidebar":
        toggleSidebar();
        return;
      case "toggleBottom":
        go("workbench");
        toggleBottom();
        return;
      case "toggleSide":
        go("workbench");
        toggleSide();
        return;
      case "openSkills":
        go("workbench");
        setSkillsOpen(true);
        return;
      case "toggleTheme":
        updateAppSettings({ theme: theme === "light" ? "dark" : "light" });
        return;
      case "openBottom":
        go("workbench");
        setBottomTab(action.tab);
        return;
      case "openSide":
        go("workbench");
        setSideTab(action.tab);
        return;
      case "openContext":
        applySlashUi("context-viewer");
        return;
      case "openSettings":
        setSettingsIntent(action.group, action.setting);
        setSettingsNonce((value) => value + 1);
        go("settings");
        return;
      case "openModelConfig":
        if (!embed && modelConfigHasUnsavedChanges() && !window.confirm(zh ? "有未保存的模型配置更改，重新打开会丢弃草稿。确定继续？" : "You have unsaved model configuration changes. Reopening will discard the draft. Continue?")) return;
        setModelConfigIntent({ tab: action.tab });
        setMcNonce((value) => value + 1);
        go("model-config");
        return;
      case "openCapabilities":
        setCapIntent(action.tab, action.name);
        setCapNonce((value) => value + 1);
        setSkillsOpen(false);
        go("capabilities");
        return;
    }
  };

  useEffect(() => {
    if (!paletteOpen) return;
    if (previewMode.preview) {
      setPaletteInventory(createPreviewDrawerItems(zh));
      return;
    }
    let cancelled = false;
    void sessionAction(() => client.query("skills.get", {}).then((model) => {
      if (!cancelled) setPaletteInventory(toDrawerItems(model));
    }).catch(() => {
      if (!cancelled) setPaletteInventory([]);
    }));
    return () => { cancelled = true; };
  }, [paletteOpen, previewMode.preview, previewMode.preview ? zh : false, client]);

  useEffect(() => {
    if (mdi && !mdi.active) return;
    const onKey = (event: KeyboardEvent) => {
      if (mdi && !mdi.active) return;
      if (event.key === "Escape") {
        if (paletteOpen) {
          closePalette();
          return;
        }
        if (dialog) {
          setDialog(null);
          return;
        }
        if (archivePending) {
          closeArchiveConfirm();
          return;
        }
        setOpenMenu(null);
        if (skillsOpen) setSkillsOpen(false);
        setOmpMenuOpen(false);
        return;
      }
      // The macOS menu bar owns these shortcuts in the desktop app and sends them as menu commands.
      if (event.isComposing || !isPrimaryModifier(event) || nativeMenuOwnsShortcuts()) return;
      const key = event.key.toLowerCase();
      if (key === "b" && !event.shiftKey) {
        event.preventDefault();
        toggleSidebar();
      } else if (key === "k" && event.shiftKey) {
        event.preventDefault();
        setSkillsOpen((value) => !value);
      } else if (key === "k") {
        event.preventDefault();
        openPalette();
      } else if (key === "o" && event.shiftKey) {
        event.preventDefault();
        startNewChat();
      } else if (key === "j" && !event.shiftKey) {
        event.preventDefault();
        toggleBottom();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [scope, mdi?.active, window, archivePending, toggleBottom, toggleSidebar, dialog, go, skillsOpen, paletteOpen, closePalette, openPalette, startNewChat]);

  // macOS menu bar: the same actions as the shortcuts above plus a few menu-only ones.
  const runMenuCommand = useRef<(command: string) => void>(() => {});
  runMenuCommand.current = (command) => {
    if (mdi && !mdi.active) return;
    switch (command) {
      case "app.settings": go("settings"); return;
      case "file.newChat": startNewChat(); return;
      case "file.openProject": void sessionAction(() => pickProject()); return;
      case "view.commandPalette": openPalette(); return;
      case "view.toggleSidebar": toggleSidebar(); return;
      case "view.toggleBottomPanel": toggleBottom(); return;
      case "view.toggleSkills": setSkillsOpen((value) => !value); return;
      case "help.shortcuts": openDialog("shortcuts"); return;
      case "help.tutorial": openOnboardingTour(); return;
    }
  };
  useEffect(() => globalThis.ompStudioChrome?.onMenuCommand?.((command) => runMenuCommand.current(command)), []);

  // Unified notification / tray / Activity Center deep-link navigator.
  const runActivityNavigation = useRef<(target: DesktopNotificationTarget) => void>(() => {});
  runActivityNavigation.current = (target) => {
    if (mdi && !mdi.active) return;
    if (target.route === "settings" || target.focusKind === "settings") {
      setSettingsIntent("general", target.itemKey);
      go("settings");
      return;
    }

    const desiredTargetId = target.targetId !== undefined ? target.targetId : executionTarget.id;
    const route = target.focusKind === "diagnostics" ? "diagnostics" : (parseRoute(target.route) ?? "workbench");
    const defaultPanel = target.focusKind === "pty"
      ? "terminal"
      : target.focusKind === "background-task"
        ? "jobs"
        : target.focusKind === "download"
          ? "browser"
          : undefined;
    const requestedPanel = target.panel ?? defaultPanel;
    const panel = requestedPanel ? WORKBENCH_PANELS.find((item) => item.id === requestedPanel)?.id : undefined;

    const hasTaskItemFocus = target.focusKind === "background-task" && Boolean(target.itemKey);
    const triggerItemFocus = () => {
      if (hasTaskItemFocus && target.itemKey) {
        activityHub.requestFocus({
          kind: "background-task",
          itemKey: target.itemKey,
          targetId: desiredTargetId,
          sessionId: target.sessionId,
          workspaceId: target.workspaceId,
        });
      }
    };
    const openPanelOnDocument = (docId: string) => {
      if (!panel) return;
      const tools = mdi?.store.hosts.existing(docId)?.tools?.store;
      if (tools) {
        tools.dispatch({ type: "open", panel });
      } else if (!hasTaskItemFocus) {
        // Newly opened MDI document hasn't registered its tools store yet; let its mounted AppShell open the panel.
        activityHub.requestFocus({
          kind: "panel",
          panel,
          documentId: docId,
          targetId: desiredTargetId,
          sessionId: target.sessionId,
        });
      }
    };

    if (mdi) {
      const storeSnap = mdi.store.getSnapshot();
      if (target.sessionId) {
        const existingDoc = storeSnap.documents.find(
          (doc) => doc.ref.targetId === desiredTargetId && doc.ref.sessionId === target.sessionId,
        );
        const existingView = existingDoc
          ? storeSnap.views.find((view) => view.documentId === existingDoc.id)
          : undefined;
        if (existingDoc && existingView) {
          if (existingDoc.route !== route) mdi.store.updateDocument(existingDoc.id, { route });
          if (existingView.minimized) mdi.store.setWindow(existingView.id, { minimized: false });
          mdi.store.focus(existingView.id);
          openPanelOnDocument(existingDoc.id);
          activityHub.markSessionRead(target.sessionId);
          triggerItemFocus();
          return;
        }
        const sameTarget = desiredTargetId === executionTarget.id;
        const resident = sameTarget ? residentRows.find((r) => String(r.sessionId) === target.sessionId) : undefined;
        const wsId = target.workspaceId ?? (resident?.workspaceId ? String(resident.workspaceId) : undefined);
        const targetHistory = mdi.store.history(desiredTargetId).getWorkspaceSnapshot();
        const existing = wsId
          ? targetHistory[wsId]?.model?.entries.find((e) => String(e.sessionId) === target.sessionId)
          : Object.values(targetHistory).flatMap((h) => h?.model?.entries ?? []).find((e) => String(e.sessionId) === target.sessionId);
        const resolvedTitle = existing?.title ?? resident?.title;
        const viewId = mdi.store.openFromDirectory(
          {
            targetId: desiredTargetId,
            ...(wsId ? { workspaceId: wsId } : {}),
            sessionId: target.sessionId,
            threadId: existing?.threadId ?? target.sessionId,
            historyId: existing?.historyId ?? target.sessionId,
          },
          resolvedTitle,
        );
        if (!viewId) return;
        const openedDoc = mdi.store.documentFor(viewId);
        if (openedDoc && openedDoc.route !== route) mdi.store.updateDocument(openedDoc.id, { route });
        globalThis.window.dispatchEvent(new CustomEvent("omp:conversation-focus", { detail: viewId }));
        if (openedDoc) openPanelOnDocument(openedDoc.id);
        activityHub.markSessionRead(target.sessionId);
        triggerItemFocus();
        return;
      }

      if (desiredTargetId !== executionTarget.id) {
        const targetDoc = storeSnap.documents.find((doc) => doc.ref.targetId === desiredTargetId);
        const targetView = targetDoc ? storeSnap.views.find((view) => view.documentId === targetDoc.id) : undefined;
        if (targetDoc && targetView) {
          if (targetDoc.route !== route) mdi.store.updateDocument(targetDoc.id, { route });
          if (targetView.minimized) mdi.store.setWindow(targetView.id, { minimized: false });
          mdi.store.focus(targetView.id);
          openPanelOnDocument(targetDoc.id);
          triggerItemFocus();
          return;
        }
      }
      go(route);
      if (panel) dock.store.dispatch({ type: "open", panel });
      triggerItemFocus();
      return;
    }

    // Legacy single-target mode: switch execution target first if notification targets another host (e.g. SSH/WSL).
    if (desiredTargetId !== executionTarget.id) {
      if (!executionTarget.api) return;
      const cancelPending = activityHub.deferNavigate(target, desiredTargetId);
      void executionTarget.select(desiredTargetId).catch(() => {
        cancelPending();
      });
      return;
    }

    go(route);
    if (target.sessionId) {
      const resident = residentRows.find((r) => String(r.sessionId) === target.sessionId);
      const wsId = (target.workspaceId ?? resident?.workspaceId) as WorkspaceId | undefined;
      const cache = projectHistories.cache;
      const existing = wsId
        ? cache[String(wsId)]?.model?.entries.find((e) => String(e.sessionId) === target.sessionId)
        : Object.values(cache).flatMap((h) => h?.model?.entries ?? []).find((e) => String(e.sessionId) === target.sessionId);
      const activityTime = resident?.lastActivityAt ?? new Date().toISOString();
      const entry: SessionHistoryEntry = existing ?? {
        historyId: target.sessionId as SessionHistoryEntry["historyId"],
        threadId: target.sessionId as SessionHistoryEntry["threadId"],
        environmentId: (desiredTargetId ?? "local") as SessionHistoryEntry["environmentId"],
        sessionId: target.sessionId as SessionId,
        ...(resident?.title ? { title: resident.title } : {}),
        startedAt: activityTime,
        lastActiveAt: activityTime,
        messageCount: 0,
        status: "active",
      };
      if (String(snapshot?.sessionId ?? "") !== target.sessionId || route !== state.route) {
        void openHistoryEntry(entry, wsId);
      }
      activityHub.markSessionRead(target.sessionId);
    }
    if (panel) dock.store.dispatch({ type: "open", panel });
    triggerItemFocus();
  };
  useEffect(() => {
    if (mdi && !mdi.active) return;
    return activityHub.registerNavigator({
      targetId: executionTarget.id,
      navigate: (target) => runActivityNavigation.current(target),
      newChat: () => startNewChat(),
      openSettings: (group, setting) => {
        setSettingsIntent((group as Parameters<typeof setSettingsIntent>[0]) ?? "general", setting);
        go("settings");
      },
    });
  }, [mdi?.active, executionTarget.id, startNewChat, go]);

  const pendingPanelFocus = useSyncExternalStore(
    activityHub.subscribe,
    activityHub.getFocusRequest,
    activityHub.getFocusRequest,
  );
  useEffect(() => {
    if (previewMode.preview || !pendingPanelFocus || pendingPanelFocus.kind !== "panel") return;
    if (pendingPanelFocus.documentId && pendingPanelFocus.documentId !== mdi?.document.id) return;
    if (pendingPanelFocus.targetId !== undefined && pendingPanelFocus.targetId !== executionTarget.id) return;
    const docSessionId = selected?.sessionId ?? snapshot?.sessionId ?? mdi?.document.ref.sessionId;
    if (pendingPanelFocus.sessionId && pendingPanelFocus.sessionId !== docSessionId) return;
    const panelId = WORKBENCH_PANELS.find((item) => item.id === pendingPanelFocus.panel)?.id;
    activityHub.consumeFocusRequest(pendingPanelFocus.id);
    if (panelId) dock.store.dispatch({ type: "open", panel: panelId });
  }, [previewMode.preview, pendingPanelFocus, mdi?.document.id, mdi?.document.ref.sessionId, executionTarget.id, selected?.sessionId, snapshot?.sessionId, dock.store]);

  // 项目 shell 动作（外部编辑器 / 文件管理器）：AppShell 统一持有，
  // 顶栏面包屑菜单与侧栏应用菜单共用同一套状态与 Toast 提示。
  const [shellAction, setShellAction] = useOwnerState<"editor" | "directory" | null>(scope, null);
  /** 侧栏项目行 ⋯「移除项目」确认对话框目标；null = 未打开。 */
  const [removeProjectFor, setRemoveProjectFor] = useOwnerState<{ id: WorkspaceId; name: string } | null>(scope, null);
  const [removeProjectBusy, setRemoveProjectBusy] = useOwnerState(scope, false);
  const [moveProjectFor, setMoveProjectFor] = useOwnerState<{ id: WorkspaceId; root: string } | null>(scope, null);
  const [moveProjectBusy, setMoveProjectBusy] = useOwnerState(scope, false);
  const [moveProjectError, setMoveProjectError] = useOwnerState<string>(scope);
  const [removeProjectError, setRemoveProjectError] = useOwnerState<string>(scope);
  const { openRenameDialog, renameOpen, renameBusy, setRenameOpen, renameValue, setRenameValue, submitRename: submitHostRename, renameError } = useSessionRename({ directory: realDirectory, renameTargetSessionId, selected, renameTargetWorkspaceId, threadTitle, workspaceActionQueue, snapshot, can, client, refreshHistoryAfterTitle, patchSessionHistoryMetadata, setShellNotice, ensureWorkspaceActive,
    ...(mdi ? { withWorkspaceClient } : {}),
    renameChat: async (sessionId, title) => {
      const host = await sessionWait(() => fileTargets.readyClient(null));
      return sessionWait(() => withLocalChatSession(host, sessionId, async scoped => {
        const handle = await scoped.command("operator.invoke", { commandId: "builtin.rename", arguments: title });
        const result = await waitReceipt<OperatorInvokeOutcome>(scoped, handle.requestId);
        return result.snapshot.sessionTitle ?? title;
      }, t("pureChat.updateHost")));
    },
  });
  const submitRename = (generate = false) => {
    if (!previewMode.preview) { submitHostRename(generate); return; }
    if (previewRenameId.current && renameValue.trim()) {
      renamePreviewChat(previewRenameId.current, renameValue.trim());
      previewDirectory?.refresh();
      setArchiveRevision(revision => revision + 1);
    }
    setRenameOpen(false);
  };

  const realActiveWorkspace = state.model.workspaces?.workspaces.find((workspace) => workspace.active);
  // 桌面 shell 函数是否存在与是否有活动项目无关（侧栏项目行 ⋯ 菜单按行禁用只看它）；
  // 顶栏 / 应用菜单额外要求有活动项目，见 projectShellUnavailable。
  const projectShellFunctionsUnavailable = executionTarget.kind === "ssh"
    ? (zh ? "SSH 工作区不支持在本机打开" : "Not available for SSH workspaces")
    : globalThis.ompStudioChrome?.openProjectInEditor === undefined || globalThis.ompStudioChrome?.openProjectDirectory === undefined
    ? (zh ? "仅桌面端可用" : "Desktop only")
    : undefined;
  // 预览模式只是显示层：桌面 shell 操作仍走真实 API。若已注册过真实
  // workspace，就允许在预览态下对当前真实项目执行；没有真实 workspace
  // 时保持禁用并给出原因，绝不使用 preview fixture 里的演示路径。
  const projectShellUnavailable = projectShellFunctionsUnavailable ?? (realActiveWorkspace === undefined
    ? (zh ? "请先打开本地项目" : "Open a local project first")
    : undefined);

  const runProjectShellAction = async (kind: "editor" | "directory", action: () => Promise<ProjectShellActionResult>) => {
    if (shellAction !== null) return;
    setShellAction(kind);
    try {
      const result = await sessionWait(() => action());
      if (result.status === "cancelled") {
        setShellNotice({ text: zh ? "已取消选择打开器" : "Cancelled launcher selection", icon: "info" });
        return;
      }
      setShellNotice(kind === "editor"
        ? { text: result.editorName ? (zh ? `已用 ${result.editorName} 打开项目` : `Opened project in ${result.editorName}`) : (zh ? "已在外部编辑器中打开项目" : "Opened project in external editor"), icon: "check" }
        : { text: zh ? "已打开项目目录" : "Opened project directory", icon: "check" });
    } catch (cause) {
      const message = cause instanceof Error && cause.message ? cause.message : String(cause);
      setShellNotice({ text: zh ? `操作失败：${message}` : `Operation failed: ${message}`, icon: "alert" });
    } finally {
      setShellAction(null);
    }
  };

  const projectShellTarget = (project?: SelectedProject) => project === undefined
    ? realActiveWorkspace
    : state.model.workspaces?.workspaces.find(row => row.workspaceId === project.id);

  const openProjectInEditor = (project?: SelectedProject) => {
    const target = projectShellTarget(project);
    const openInEditor = globalThis.ompStudioChrome?.openProjectInEditor;
    if (target === undefined || openInEditor === undefined) return;
    void sessionAction(() => runProjectShellAction("editor", () => openInEditor(target.workspaceId, executionTarget.id ?? undefined)));
  };

  const openProjectDirectory = (project?: SelectedProject) => {
    const target = projectShellTarget(project);
    const openDirectory = globalThis.ompStudioChrome?.openProjectDirectory;
    if (target === undefined || openDirectory === undefined) return;
    void sessionAction(() => runProjectShellAction("directory", async () => {
      await sessionWait(() => openDirectory(target.workspaceId, executionTarget.id ?? undefined));
      return { status: "opened" };
    }));
  };

  const requestRemoveProject = (workspaceId: WorkspaceId) => {
    if (previewMode.preview) return;
    const row = state.model.workspaces?.workspaces.find((candidate) => candidate.workspaceId === workspaceId);
    if (row === undefined) return;
    setRemoveProjectError(undefined);
    setRemoveProjectFor({ id: workspaceId, name: row.name });
  };

  const requestMoveProject = (workspaceId: WorkspaceId) => {
    if (previewMode.preview || moveProjectBusy) return;
    const row = state.model.workspaces?.workspaces.find(candidate => candidate.workspaceId === workspaceId);
    if (!row?.root || row.unavailable) return;
    setMoveProjectError(undefined);
    setMoveProjectFor({ id: workspaceId, root: row.root });
  };

  const confirmMoveProject = (destination: string) => {
    const target = moveProjectFor;
    if (!target || moveProjectBusy || previewMode.preview) return;
    setMoveProjectBusy(true);
    setMoveProjectError(undefined);
    void sessionAction(() => workspaceActionQueue.enqueue(async () => {
      try {
        const handle = await sessionWait(() => client.command("workspace.move", { workspaceId: target.id, destination }));
        const workspaces = await sessionWait(() => waitReceipt<WorkspaceListReadModel>(client, handle.requestId, null));
        const before = new Map(state.model.workspaces?.workspaces.map(row => [row.workspaceId, row.root]));
        onWorkspacesChange(workspaces);
        for (const row of workspaces.workspaces) {
          if (before.has(row.workspaceId) && before.get(row.workspaceId) !== row.root) {
            clearProjectHistory(row.workspaceId);
            void sessionAction(() => refreshProjectHistory(row.workspaceId));
          }
        }
        setMoveProjectFor(null);
      } catch (error) {
        setMoveProjectError(hostErrorMessage(error, zh ? "移动项目文件夹失败" : "Could not move the project folder"));
      } finally {
        setMoveProjectBusy(false);
      }
    }));
  };

  const confirmRemoveProject = (deleteSessions: boolean) => {
    const target = removeProjectFor;
    if (target === null || removeProjectBusy) return;
    setRemoveProjectBusy(true);
    setRemoveProjectError(undefined);
    void sessionAction(() => workspaceActionQueue.enqueue(async () => {
      try {
        const handle = await sessionWait(() => client.command("workspace.remove", { workspaceId: target.id, ...(deleteSessions ? { deleteSessions: true } : {}) }));
        const workspaces = await sessionWait(() => waitReceipt<WorkspaceListReadModel>(client, handle.requestId, null));
        composerDraftBook.deleteWorkspace(String(target.id), { includeSessions: deleteSessions });
        onWorkspacesChange(workspaces);
        clearProjectHistory(target.id);
        collapseProject(target.id);
        setProvisionalThreadsBySession(current => Object.fromEntries(
          Object.entries(current).filter(([, row]) => row.workspaceId !== target.id),
        ));
        if (dockSelectionRef.current.project === target.id) {
          onNewThread();
          setSelectedProvisionalSessionId(undefined);
          if (!mdi) beginDockDraft(workspaces.activeWorkspaceId ?? null);
        }
        mdi?.store.removeProjectViews(executionTarget.id, target.id, workspaces.activeWorkspaceId);
        setRemoveProjectFor(null);
        setShellNotice({ text: t("shell.removedProject", { name: target.name }), icon: "trash" });
      } catch (error) {
        setRemoveProjectError(hostErrorMessage(error, t("shell.removeProjectFailed")));
        if (deleteSessions) void sessionAction(() => refreshProjectHistory(target.id));
      } finally {
        setRemoveProjectBusy(false);
      }
    }));
  };

  // Explorer 文件「更多」菜单：本机编辑器清单只在真实 workspace 且桌面 chrome 可用时拉取一次。
  const { fileOpeners, fileShellUnavailable, runFileShellAction } = useWorkspaceFileActions({ workspace: realActiveWorkspace, remote: executionTarget.kind === "local" ? false : executionTarget.kind, targetId: executionTarget.id, onNotice: setShellNotice, onOpenDisassembler: absolute => { setCapIntent("disassembler", absolute); setCapNonce(value => value + 1); go("capabilities"); } });
  // File windows reuse the Explorer shell actions and the Composer capsule chain; a line range follows the capsule as plain text.
  const fileViewerActions: FileViewerActions = {
    contextWorkspaceId: realActiveWorkspace?.workspaceId,
    openers: fileOpeners,
    runShell: runFileShellAction,
    openProjectPath: async (path, targetId) => {
      if (previewMode.preview) return;
      const host = await sessionWait(() => fileTargets.readyClient(targetId));
      const handle = await sessionWait(() => host.command("workspace.openPath", { path }));
      const model = await sessionWait(() => waitReceipt<WorkspaceListReadModel>(host, handle.requestId));
      onWorkspacesChange(model);
      const project = model.workspaces.find(row => row.workspaceId === model.activeWorkspaceId)!;
      if (mdi) { mdi.store.openFromDirectory({ targetId, workspaceId: project.workspaceId, draftId: createDraftId() }); return; }
      startNewChatInProject({ id: project.workspaceId, name: project.name });
      const outcome = await sessionWait(() => waitForNewSession());
      if (!outcome.ok) throw new Error(outcome.error);
    },
    revealInExplorer: (workspaceId, path) => {
      const project = state.model.workspaces?.workspaces.find(row => row.workspaceId === workspaceId);
      if (project) selectProject({ id: project.workspaceId, name: project.name });
      setExplorerOpen(true); expandProject(workspaceId);
      dock.store.dispatch({ type: "open", panel: "files" });
      revealWorkspaceFile(mdi?.document.id ?? "standalone", executionTarget.id, workspaceId, path);
    },
    addContext: ({ path, label, lines }) => {
      const composer = composerRef.current;
      if (!composer) return;
      const id = `file-context-${createDraftId()}`;
      composer.insertChip({ id, kind: /\.(png|jpe?g|gif|webp)$/iu.test(path) ? "image" : "file", label, path });
      if (lines) {
        const snapshot = composer.getSnapshot(), nodes = [...snapshot.doc.nodes];
        const index = nodes.findIndex((node) => node.type === "chip" && node.chip.id === id);
        if (index >= 0) {
          nodes.splice(index + 1, 0, { type: "text", value: ` L${lines[0]}${lines[1] === lines[0] ? "" : `-L${lines[1]}`} ` });
          composer.setSnapshot({ ...snapshot, doc: { nodes } });
        }
      }
      composer.focus();
    },
  };

  const copyWorkspaceId = mdi?.document.ref.workspaceId ?? dockSelection.project ?? state.model.workspaces?.activeWorkspaceId;
  const copySessionId = selected?.sessionId ?? mdi?.document.ref.sessionId
    ?? (viewedTitleSessionId && (provisionalThreadsBySession[String(viewedTitleSessionId)]?.submitted
      || archiveTargetBase?.sessionId === viewedTitleSessionId) ? viewedTitleSessionId : undefined);
  const sessionCopyIdentity = useMemo(() => previewMode.preview
      ? previewThread && previewThread.thread.msgs > 0 ? {
          sessionId: previewSessionId(previewThread.thread.id),
          source: {
            targetId: null, workspaceId: previewThread.project.id as WorkspaceId, workspaceName: previewThread.project.name,
            previewThreadId: previewThread.thread.id, title: previewThread.thread.title,
          },
        } : undefined
      : copySessionId && !creatingSession ? {
          sessionId: copySessionId,
          ...(copyWorkspaceId ? { source: {
            targetId: executionTarget.id, workspaceId: copyWorkspaceId as WorkspaceId, workspaceName: pureChat ? t("pureChat.group") : selectedProject?.name,
            title: currentThreadTitle, historyId: selected?.historyId, threadId: selected?.threadId,
          } } : {}),
        } : undefined, [previewMode.preview, previewThread?.thread.id, previewThread?.thread.msgs, previewThread?.thread.title, previewThread?.project.id, previewThread?.project.name, copySessionId, creatingSession, copyWorkspaceId, executionTarget.id, pureChat, t, selectedProject?.name, currentThreadTitle, selected?.historyId, selected?.threadId]);
  const [connectingProjectKey, setConnectingProjectKey] = useOwnerState<string | null>(scope, null);
  const projectOpening = useOwnerRef(scope, false);
  const unifiedProjects = useMemo(() => {
    if (previewMode.preview) return undefined;
    return buildUnifiedProjects({
      activeTargetId: executionTarget.id,
      activeWorkspaceId: selectedProject?.id ?? (state.model.workspaces?.activeWorkspaceId ? String(state.model.workspaces.activeWorkspaceId) : undefined),
      localWorkspaces: executionTarget.id === null ? state.model.workspaces : executionTarget.targetCatalogs.get(null),
      targetCatalogs: executionTarget.targetCatalogs,
      inventory: executionTarget.inventory,
      zh,
    });
  }, [
    previewMode.preview,
    executionTarget.id,
    executionTarget.targetCatalogs,
    executionTarget.inventory,
    selectedProject?.id,
    state.model.workspaces,
    zh,
  ]);

  const paletteGroups = useMemo(() => buildPaletteGroups({
    chatAvailable,
    preview: previewMode.preview,
    zh,
    t,
    untitledTitle: t("conversation.untitledSession"),
    historyEntries: state.model.history?.entries.filter(entry => !isArchiving(hiddenRecentIds, entry)) ?? [],
    unifiedProjects: unifiedProjects ?? [],
    ...(selectedProject ? { activeProjectName: selectedProject.name } : {}),
    inventory: paletteInventory,
    query: paletteQuery,
  }), [chatAvailable, previewMode.preview, zh, state.model.history, hiddenRecentIds, unifiedProjects, selectedProject, paletteInventory, paletteQuery, t]);

  const beginCrossTargetOpen = useCallback(() => {
    const store = mdi?.store;
    const documentId = mdi?.document.id;
    const route = store?.getSnapshot().documents.find(doc => doc.id === documentId)?.route;
    const generation = navigationGate.next();
    return () => {
      if (!sessionCurrent() || !navigationGate.isCurrent(generation)) return false;
      if (!store) return true;
      const snapshot = store.getSnapshot();
      return snapshot.activeDocumentId === documentId && snapshot.documents.find(doc => doc.id === documentId)?.route === route;
    };
  }, [mdi?.store, mdi?.document.id, navigationGate, sessionCurrent]);

  const openUnifiedProject = useCallback(async (item: UnifiedProjectItem, options?: { newChat?: boolean }): Promise<boolean> => {
    if (previewMode.preview || projectOpening.current) return false;
    const { targetId, workspaceId, name } = item;
    const sameTarget = targetId === executionTarget.id;
    const connected = targetId === null || executionTarget.inventory.statuses.some(status => status.id === targetId && status.state === "connected");
    const needsTargetOpen = !sameTarget || !connected;
    if (needsTargetOpen && !confirmRouteChange("workbench")) return false;
    const current = needsTargetOpen ? beginCrossTargetOpen() : sessionCurrent;
    if (!current()) return false;
    projectOpening.current = true;
    setConnectingProjectKey(item.key);
    try {
      if (!needsTargetOpen) {
        const project = { id: String(workspaceId), name };
        if (options?.newChat) {
          startNewChatInProject(project);
          return true;
        }
        return await selectProject(project);
      }

      if (targetId !== null && !connected) await sessionWait(() => executionTarget.connect(targetId));
      if (!current()) return false;
      const targetClient = await sessionWait(() => fileTargets.readyClient(targetId));
      if (!current()) return false;
      const handle = await sessionWait(() => targetClient.command("workspace.open", { workspaceId }));
      const model = await sessionWait(() => waitReceipt<WorkspaceListReadModel>(targetClient, handle.requestId));
      executionTarget.reportCatalog(targetId, model);
      if (!current()) return false;
      if (mdi) {
        const ref = { targetId, workspaceId, draftId: createDraftId() };
        if (options?.newChat && reuseDirectoryDraft(targetId, workspaceId)) return true;
        return await openReadyConversation(mdi.store, targetClient, ref, {
          current,
          open: () => options?.newChat ? mdi.store.openFromDirectory(ref) : mdi.store.open(ref),
          zh: () => zhRef.current,
        });
      } else if (sameTarget) {
        onWorkspacesChange(model);
      } else {
        await sessionWait(() => executionTarget.select(targetId));
      }
      return true;
    } catch (error) {
      if (current()) setShellNotice({
        text: hostErrorMessage(error, translate(zhRef.current ? "zh" : "en", "home.openProjectFailed", { name })),
        icon: "alert",
      });
      return false;
    } finally {
      projectOpening.current = false;
      setConnectingProjectKey(null);
    }
  }, [
    beginCrossTargetOpen,
    confirmRouteChange,
    executionTarget,
    fileTargets,
    mdi,
    onWorkspacesChange,
    previewMode.preview,
    projectOpening,
    reuseDirectoryDraft,
    selectProject,
    sessionCurrent,
    sessionWait,
    setConnectingProjectKey,
    startNewChatInProject,
  ]);

  const openProjectFromNavigation = (item: UnifiedProjectItem) => {
    void openUnifiedProject(item).then(opened => {
      if (opened && (!mdi || mdi.store.getSnapshot().activeDocumentId === mdi.document.id)) {
        go("workbench", { id: String(item.workspaceId), name: item.name });
      }
    });
  };

  const forgetRemoteProject = useCallback((item: UnifiedProjectItem) => {
    if (!item.targetId) return;
    void executionTarget.forgetRemoteWorkspace(item.targetId, String(item.workspaceId)).then(() => {
      projectList.collapse(item.key);
      historyStoreForTarget(item.targetId).clear(item.workspaceId);
    }).catch(() => {
      setShellNotice({
        text: zhRef.current ? "移除远程项目记录失败" : "Failed to remove remote project bookmark",
        icon: "alert",
      });
    });
  }, [executionTarget, historyStoreForTarget, projectList]);

  const handleCreatedRemoteProject = useCallback(async (created: CreatedRemoteProjectResult) => {
    if (previewMode.preview) {
      setSelectedProject({ id: created.workspaceId, name: created.name });
      return;
    }
    if (created.model) {
      executionTarget.reportCatalog(created.targetId, created.model);
    }
    if (mdi) {
      const current = beginCrossTargetOpen();
      const target = await sessionWait(() => fileTargets.readyClient(created.targetId));
      const ref = { targetId: created.targetId, workspaceId: created.workspaceId, draftId: createDraftId() };
      await openReadyConversation(mdi.store, target, ref, { current, open: () => mdi.store.open(ref), zh: () => zhRef.current });
    } else {
      await executionTarget.select(created.targetId);
    }
  }, [beginCrossTargetOpen, executionTarget, fileTargets, mdi, previewMode.preview, sessionWait]);

  const provisionalThreads = useMemo(() => Object.values(provisionalThreadsBySession), [provisionalThreadsBySession]);
  const chrome = useShellProps<ShellChrome>({
    sessionCopyIdentity,
    collapsed: mdi ? collapsed : !layout.sidebarShown,
    skillsOpen,
    explorerOpen,
    expandedProjects,
    projectHistories: projectHistoryCache,
    projectsLoading,
    ...(unifiedProjects !== undefined ? { unifiedProjects } : {}),
    connectingProjectKey,
    onOpenUnifiedProject: (item, options) => { void openUnifiedProject(item, options); },
    onForgetRemoteProject: forgetRemoteProject,
    provisionalThreads,
    activeDraftId: activeDraftId === undefined ? activeDraftRecord?.kind === "new-chat" ? activeDraftRecord.key : undefined : composerDraftOwner,
    onSelectDraft: openNewChatDraft,
    onDiscardDraft: discardNewChatDraft,
    ...(selectedHistoryId === null && activeComposerOwner !== undefined
      ? { activeProvisionalSessionId: activeComposerOwner as SessionId }
      : {}),
    theme,
    sidebarWidth,
    splitRatio,
    selectedHistoryId,
    selectedProject,
    skillsEnabledCount,
    previewProjectId,
    previewThreadId,
    ...(previewDeckWait === undefined ? {} : { previewDeckWait }),
    onToggleSidebar: toggleSidebar,
    onToggleSkills: () => setSkillsOpen((value) => !value),
    onSkillsEnabledCount: setSkillsEnabledCount,
    onToggleExplorer: () => setExplorerOpen((value) => !value),
    onToggleTheme: () => updateAppSettings({ theme: theme === "light" ? "dark" : "light" }),
    onResizeSidebar: setSidebarWidth,
    onResizeSplit: setSplitRatio,
    onSelectProject: selectProject,
    onToggleProject: (project) => {
      if (previewMode.preview && project.id !== CHAT_WORKSPACE_ID && !expandedProjects.has(project.id)) {
        selectPreviewProject(project.id);
        return;
      }
      projectList.toggle(sidebarProjectKey(project.id));
    },
    onLoadProjectHistory: (workspaceId) => {
      if (!previewMode.preview) void sessionAction(() => loadProjectHistory(workspaceId as WorkspaceId, projectList.snapshot().limits[sidebarProjectKey(workspaceId)]));
    },
    onSelectThread: (entry, workspaceId, branch, action = "switch") => {
      if (!branch || previewMode.preview) {
        void openHistoryEntry(entry, workspaceId);
        return;
      }
      void sessionAction(() => workspaceActionQueue.enqueue(async () => {
        try {
          const target = branch.sessionId && branch.sessionId !== entry.sessionId
            ? (await client.query("history.list", { ...(workspaceId ? { workspaceId } : {}), sessionId: branch.sessionId, limit: 1 })).entries.find(row => row.sessionId === branch.sessionId)
            : entry;
          if (!target) throw new Error(zhRef.current ? "找不到所选分支" : "The selected branch is unavailable");
          if (archiveStore.isPending(target)) return;
          if (target.status === "archived") throw new Error(t("history.unarchiveFirst"));
          const request = pathRequestFor(target, branch, action);
          if (!request) {
            await openHistoryEntry(target, workspaceId, { skipQueue: true });
            return;
          }
          if (mdi) {
            if (!go("workbench")) return;
            mdi.store.requestPath({ targetId: executionTarget.id, sessionKind: target.sessionKind,
              workspaceId: target.sessionKind === "chat" ? CHAT_WORKSPACE_ID : workspaceId ?? mdi.document.ref.workspaceId,
              sessionId: target.sessionId, historyId: target.historyId, threadId: target.threadId }, request, target.title);
          } else {
            await sessionWait(() => openHistoryEntry(target, workspaceId, { resumeForAction: true, skipQueue: true }));
            setPathRequest(request);
          }
        } catch (cause) {
          setSessionActionError(hostErrorMessage(cause, zhRef.current ? "打开分支失败" : "Could not open branch"));
        }
      }));
    },
    onSelectProvisionalThread: openProvisionalThread,
    onPickProject: () => {
      void sessionAction(() => pickProject());
    },
    onCreateProject: () => {
      go("workbench");
      setCreateProjectNonce((value) => value + 1);
    },
    chatAvailable, pureChat, onNewPureChat: newPureChat,
    onRenamePreviewChat: (id, title) => {
      previewRenameId.current = id;
      openRenameDialog(title);
    },
    onContinueInProject: (sessionId, title) => setContinueChat({ sessionId, title }),
    onStartNewChat: startNewChat,
    onStartChatInProject: startNewChatInProject,
    onArchivePreviewThread: requestArchivePreview,
    onArchiveThread: requestArchiveThread,
    onArchiveProvisionalThread: requestArchiveProvisionalThread,
    onDeleteThread: (entry, workspaceId) => requestSidebarDelete({ kind: "real", entry, workspaceId }),
    onDeleteProvisionalThread: thread => requestSidebarDelete({ kind: "provisional", thread }),
    onDeletePreviewThread: threadId => requestSidebarDelete({ kind: "preview", threadId }),
    onRenameThread: (target) => {
      if (previewMode.preview && pureChat) previewRenameId.current = previewThreadId;
      openRenameDialog(target?.title, target);
    },
    onForkThread: forkThread,
    onHandoffThread: handoffThread,
    onCompactThread: () => compactThread(),
    onThreadRowAction: runThreadRowAction,
    compactPending,
    onCancelCompact: cancelCompact,
    onExportThread: exportThread,
    archivingIds,
    archiveLeavingIds: leavingIds,
    archiveTarget,
    archiveTargetReason,
    residentSessionId,
    onLoadMoreThreads: loadMoreThreads,
    projectThreadLimits,
    hiddenPreviewThreads: previewHiddenThreads,
    onSelectPreviewProject: selectPreviewProject,
    onSelectPreviewThread: (id, branch, action = "switch", projectId) => {
      if (archiveStore.isPending({ previewThreadId: id })) return;
      const request = branch?.leafId ? { action, leafId: branch.leafId, sessionId: id, prompt: branch.firstPrompt } : undefined;
      if (mdi) {
        const hit = findPreviewThread(id, zh, projectId);
        if (hit) {
          const ref = { targetId: executionTarget.id, workspaceId: hit.project.id, previewProjectId: hit.project.id, previewThreadId: id };
          if (request) mdi.store.requestPath(ref, request, hit.thread.title);
          else mdi.store.openFromDirectory(ref);
        }
        go("workbench");
        return;
      }
      if (request) setPathRequest(request);
      setPreviewThreadId(id);
      const hit = findPreviewThread(id, zh, projectId);
      if (hit) {
        setPreviewProjectId(hit.project.id);
        setSelectedProject({ id: hit.project.id, name: hit.project.name });
        setExplorerOpen(true);
        expandProject(hit.project.id);
      }
      go("workbench");
    },
    onOpenCapabilities: (tab, name) => {
      if (tab) {
        setCapIntent(tab, name);
        setCapNonce((value) => value + 1);
      }
      setSkillsOpen(false);
      go("capabilities");
    },
    onOpenPalette: openPalette,
    paletteOpen,
    onToggleOmpMenu: () => setOmpMenuOpen((value) => !value),
    ompMenuOpen,
    onOpenDialog: openDialog,
    onOpenTerminalPanel: () => setBottomTab("terminal"),
    onOpenProjectTerminal: project => {
      void sessionAction(() => selectProject(project).then(opened => { if (opened) setBottomTab("terminal"); }));
    },
    onOpenProjectInEditor: openProjectInEditor,
    onOpenProjectDirectory: openProjectDirectory,
    onRemoveProject: requestRemoveProject,
    onMoveProject: requestMoveProject,
    projectShellUnavailable,
    projectShellFunctionsUnavailable,
    projectShellAction: shellAction,
    fileOpeners,
    fileShellUnavailable,
    onFileShellAction: runFileShellAction,
    onAddComposerContext: (chip) => {
      const image = /\.(png|jpe?g|gif|webp)$/iu.test(chip.path);
      composerRef.current?.insertChip({
        kind: image ? "image" : chip.kind,
        label: chip.label,
        path: chip.path,
      });
      composerRef.current?.focus();
    },
    onInsertSkill: (skill) => {
      composerRef.current?.insertChip({
        kind: "skill",
        label: skill.name,
        name: skill.name,
      });
      composerRef.current?.focus();
    },
    onRemoveComposerSkill: (name) => {
      composerRef.current?.removeSkillChip(name);
      composerRef.current?.focus();
    },
    draftSkills,
    draftSkillSessionId,
    usedSkills,
  });

  const insertPreparedPrompt = (text: string) => {
    if (!go("workbench")) return;
    setComposerInsertion({ owner: activeComposerOwner, text });
  };
  const windowAction = mdi?.store.actionFor(mdi.document.id);
  useEffect(() => {
    if (!mdi?.active || !windowAction || state.loading) return;
    mdi.store.takeAction(mdi.document.id);
    if (windowAction.kind === "directory") {
      const { action, target } = windowAction;
      if (target.targetId !== executionTarget.id || target.workspaceId !== mdi.document.ref.workspaceId
        || target.sessionId !== mdi.document.ref.sessionId || !realDirectory?.owns(target)) return;
      if (action === "terminal") setBottomTab("terminal");
      else if (action === "move") requestMoveProject(target.workspaceId);
      else if (action === "remove") requestRemoveProject(target.workspaceId);
      else if (action === "history") go("history");
      else if (action === "continue" && target.kind === "thread" && target.sessionId) chrome.onContinueInProject?.(target.sessionId, target.title);
      else if (target.kind === "thread" && target.sessionId) {
        const { sessionId, threadId } = target;
        void sessionAction(() => workspaceActionQueue.enqueue(async () => {
          await sessionWait(() => ensureSelectedSessionActive(client, { selectedSessionId: sessionId, ...(threadId && { selectedThreadId: threadId }) }));
          if (!sessionCurrent() || !realDirectory.owns(target)) return;
          if (action === "fork") forkThread();
          if (action === "handoff") await startHandoff();
          if (action === "compact") compactThread({ sessionId, ...(threadId && { threadId }) });
          if (action === "export") exportThread();
        }).catch(() => setSessionActionError(t("sidebar.actionFailed"))));
      }
    } else if (windowAction.kind === "path") setPathRequest(windowAction.request);
    else if (windowAction.kind === "archive") requestArchiveThread(windowAction.entry, windowAction.workspaceId as WorkspaceId);
    else if (windowAction.kind === "delete") requestSidebarDelete({ kind: "real", entry: windowAction.entry, workspaceId: windowAction.workspaceId as WorkspaceId });
    else runThreadRowAction(windowAction.entry, windowAction.workspaceId as WorkspaceId, windowAction.kind);
  }, [mdi?.active, windowAction?.id, state.loading]);
  useEffect(() => {
    if (!mdi || state.loading) return;
    const existing = mdi.store.getSnapshot().documents.find(doc => doc.id === mdi.document.id);
    if (!existing) return;
    if (existing.ref.draftId && existing.ref.draftId !== "initial" && !composerDraftBook.hydrated) return;
    const ref: ConversationRef = {
      ...existing.ref,
      targetId: executionTarget.id,
      ...(previewMode.preview ? { workspaceId: previewProjectId, previewProjectId, previewThreadId } : {
        ...(!existing.ref.sessionKind && dockSelection.project ? { workspaceId: dockSelection.project } : {}),
        ...(selected?.sessionId && existing.ref.sessionId === selected.sessionId && selected.threadId
          ? { threadId: selected.threadId, historyId: selected.historyId }
          : {}),
      }),
    };
    mdi.store.updateDocument(mdi.document.id, { ref, title: threadTitle, projectName: previewMode.preview ? findPreviewProject(previewProjectId, zh)?.name : selectedProject?.name });
  }, [composerDraftBook, mdi?.document.id, threadTitle, dockSelection.project, selected?.sessionId, selected?.threadId, selected?.historyId, previewProjectId, previewThreadId, previewMode.preview, previewMode.preview ? zh : false, executionTarget.id, selectedProject?.name, state.loading]);
  const canvasSessionId = selectedProvisionalSessionId ?? selected?.sessionId ?? mdi?.document.ref.sessionId;
  const canvasThreadId = selected?.threadId ?? mdi?.document.ref.threadId ?? (mdi || standaloneDraft ? undefined : state.bootstrap?.selected?.threadId);
  const draftPresetEditable = !previewMode.preview
    && mdi !== null
    && !creatingSession
    && (canvasSessionId === undefined
      ? isUnboundDraftRef(mdi.document.ref)
      : mdi.document.ref.sessionId === canvasSessionId && (mdi.document.ref.draftId !== undefined || draftPreset !== undefined));
  const railPresented = !dock.railHiddenByDefault && dockLayout.rail.mode !== "hidden";
  const conversationWorkspace = mdi?.store;
  const flushDockHosts = useCallback(() => {
    if (!conversationWorkspace) {
      dock.hosts.flush();
      return;
    }
    let flushedOwn = false;
    for (const record of conversationWorkspace.manager.getSnapshot().records) {
      const tools = conversationWorkspace.hosts.existing(record.content.documentId)?.tools;
      if (tools) {
        tools.hosts.flush();
        if (tools.hosts === dock.hosts) flushedOwn = true;
      }
    }
    if (!flushedOwn) dock.hosts.flush();
  }, [conversationWorkspace, dock.hosts]);
  // The workbench deck records the swarm under this scope and the Hub's deck reads it: same inputs, same history.
  const hubSwarmScope = agentSwarmScope(executionTarget.id, dockSelection.project ?? undefined,
    previewMode.preview ? `preview:${chrome.previewThreadId ?? "current"}` : canvasSessionId ?? snapshot?.sessionId, previewMode.preview);
  const browserChatId = previewMode.preview ? chrome.previewThreadId : (canvasSessionId as string | undefined) ?? snapshot?.sessionId;
  const browserReveal = useLiveBrowserReopen({
    client,
    sessionId: pureChat ? undefined : browserChatId,
    available: !pureChat && hubRuntimeConnected && state.clientState?.connection.resyncRequired !== true,
    capabilities,
    agentBusy: snapshot?.isStreaming === true,
  });

  const titlebarProps = useShellProps<ComponentProps<typeof Titlebar>>({
    showActivity: true,
    canBack: trailAt > 0,
    canForward: trailAt < trail.length - 1,
    onBack: () => {
      if (trailAt <= 0) return;
      const next = trailAt - 1;
      const route = trail[next] ?? "workbench";
      if (!onRoute(route)) return;
      setTrailAt(next);
      if (route === "home") {
        setSelectedProject(null);
        setExplorerOpen(false);
      } else if (route === "workbench") {
        enterWorkbench();
      }
    },
    onForward: () => {
      if (trailAt >= trail.length - 1) return;
      const next = trailAt + 1;
      const route = trail[next] ?? "workbench";
      if (!onRoute(route)) return;
      setTrailAt(next);
      if (route === "home") {
        setSelectedProject(null);
        setExplorerOpen(false);
      } else if (route === "workbench") {
        enterWorkbench();
      }
    },
    onToggleSidebar: toggleSidebar,
    sidebarCollapsed: mdi ? collapsed : !layout.sidebarShown,
    menus: (<>
            <TitleMenu id="file" label={t("menu.file")} openId={openMenu} onToggle={setOpenMenu}>
              <button className="menu-item" role="menuitem" onClick={() => { setCanvasIntent({newProject:true}); go("canvas"); }}>{t("canvas.create")}</button>
              <button className="menu-item" role="menuitem" onClick={() => startNewChat()}>{t("menu.newThread")}<span className="kbd">{formatShortcut(SHORTCUTS.newChat)}</span></button>
              <button className="menu-item" role="menuitem" onClick={() => go("history")}>{t("menu.history")}</button>
              <button className="menu-item" role="menuitem" onClick={() => go("agent-hub")}>Agent Hub</button>
              <button className="menu-item" role="menuitem" onClick={() => go("capabilities")}>{t("menu.capabilities")}</button>
              <button className="menu-item" role="menuitem" onClick={() => go("model-config")}>{t("menu.modelConfig")}</button>
              <button className="menu-item" role="menuitem" onClick={() => go("media")}>{t("media.title")}</button>
              <button className="menu-item" role="menuitem" onClick={() => go("settings")}>{t("menu.settings")}</button>
              <button className="menu-item" role="menuitem" onClick={() => go("diagnostics")}>{t("menu.diagnostics")}</button>
              <div className="menu-sep" />
              <button className="menu-item" role="menuitem" onClick={() => { setOpenMenu(null); openPalette(); }}>{t("menu.commandPalette")}<span className="kbd">{formatShortcut(SHORTCUTS.commandPalette)}</span></button>
              <button className="menu-item" role="menuitem" onClick={() => go("home")}>{t("menu.home")}</button>
            </TitleMenu>
            <TitleMenu id="edit" label={t("menu.edit")} openId={openMenu} onToggle={setOpenMenu}>
              <button className="menu-item" role="menuitem" onClick={() => runEdit("undo")}>{t("menu.undo")}<span className="kbd">{formatShortcut(SHORTCUTS.undo)}</span></button>
              <button className="menu-item" role="menuitem" onClick={() => runEdit("redo")}>{t("menu.redo")}<span className="kbd">{formatShortcut(SHORTCUTS.redo)}</span></button>
              <div className="menu-sep" />
              <button className="menu-item" role="menuitem" onClick={() => runEdit("cut")}>{t("menu.cut")}<span className="kbd">{formatShortcut(SHORTCUTS.cut)}</span></button>
              <button className="menu-item" role="menuitem" onClick={() => runEdit("copy")}>{t("menu.copy")}<span className="kbd">{formatShortcut(SHORTCUTS.copy)}</span></button>
              <button className="menu-item" role="menuitem" onClick={() => runEdit("paste")}>{t("menu.paste")}<span className="kbd">{formatShortcut(SHORTCUTS.paste)}</span></button>
              <button className="menu-item" role="menuitem" onClick={() => runEdit("selectAll")}>{t("menu.selectAll")}<span className="kbd">{formatShortcut(SHORTCUTS.selectAll)}</span></button>
            </TitleMenu>
            <TitleMenu id="view" label={t("menu.view")} openId={openMenu} onToggle={setOpenMenu}>
              <DockViewMenu
                onClose={() => setOpenMenu(null)}
                onSettings={() => { setSettingsIntent("general"); go("settings"); }}
                /* 区域开关同时看到「偏好真值」和「布局求解器实际呈现」：窄窗里
                   偏好为 true 但被裁掉的区域，菜单必须显示未勾选，点一次要抢回
                   聚焦优先级，而不是把偏好关掉。 */
                regionState={{
                  left: { visible: mdi ? !collapsed : dockLayout.left.visible, presented: mdi ? !collapsed : layout.sidebarShown },
                  right: { visible: dockLayout.right.visible, presented: mdi ? sideOpen : layout.sideShown },
                  /* 底栏的`presented`是整条在屏而不是正文展开：折叠态只显示
                     标签行，它仍然是可见区域的真实状态；若用 expanded 判定，菜单会
                     显示未勾选、点一次却只是重复设置 visible（store 无变化），用户
                     看到的是菜单没反应。展开/折叠由标签条上的箭头负责。 */
                  bottom: { visible: dockLayout.bottom.visible, presented: mdi ? bottomVisible : layout.bottomVisible },
                  rail: { visible: railPresented, presented: railPresented },
                }}
              />
              <div className="menu-sep" />
              <button className="menu-item" role="menuitem" onClick={() => runMenu(() => chrome.onToggleTheme())}>{theme === "dark" ? t("menu.lightTheme") : t("menu.darkTheme")}</button>
            </TitleMenu>
            <TitleMenu id="help" label={t("menu.help")} openId={openMenu} onToggle={setOpenMenu}>
              <button className="menu-item" role="menuitem" onClick={() => { setOpenMenu(null); openOnboardingTour(); }}>{t("menu.tutorial")}</button>
              <button className="menu-item" role="menuitem" onClick={() => openDialog("shortcuts")}>{t("menu.shortcuts")}</button>
              <button className="menu-item" role="menuitem" onClick={() => openDialog("about")}>{t("menu.about")}</button>
              <button className="menu-item" role="menuitem" disabled data-tip={t("menu.documentation")}>{t("menu.documentation")}</button>
            </TitleMenu>
          </>),
  });
  const navProps = useShellProps<ComponentProps<typeof AppNavRail>>({
    activeRoute: state.route,
    profile,
    update: navUpdate,
    demo: previewMode.preview,
    collapsed: railCollapsed,
    onToggleCollapsed: () => mdi ? setRailCollapsed(!railCollapsed) : setRailCollapsedWithFlight(!railCollapsed),
    onNavigate: navigateFromRail,
    onOpenUpdate: openAppUpdateDialog,
    menuOpen: chrome.ompMenuOpen,
    onToggleMenu: (anchor) => {
      ompMenuAnchorRef.current = anchor;
      chrome.onToggleOmpMenu();
    },
    onLayoutShift: flushDockHosts,
    avatarRef: railAvatarRef,
  });
  const directoryActions = useDirectoryActions({
    directory, workspace: mdi?.store, targetId: executionTarget.id, chrome, go,
    beginNavigation: () => confirmRouteChange("workbench") ? beginCrossTargetOpen() : () => false,
    openRemoteSession: async (target, row, action, current) => {
      const { targetId, workspaceId, sessionId, threadId } = row;
      if (!threadId || !current()) return false;
      const open = await sessionWait(() => target.command("workspace.open", { workspaceId }));
      const model = await sessionWait(() => waitReceipt<WorkspaceListReadModel>(target, open.requestId));
      if (!current()) return false;
      executionTarget.reportCatalog(targetId, model);
      const resume = await sessionWait(() => target.command("session.resume", { threadId }));
      const resumed = await sessionWait(() => waitReceipt<OperatorStateSnapshot>(target, resume.requestId));
      if (!current() || !resumed.sessionId || (sessionId && sessionId !== resumed.sessionId)) return false;
      await sessionWait(() => executionTarget.select(targetId));
      if (row.kind === "path" && !(action === "switch" && row.branch.isActive)) {
        setPathRequest({ action: action as PathAction, leafId: row.leafId, sessionId: row.sessionId, prompt: row.branch.firstPrompt });
      }
      return true;
    },
    desktopReason: shellAction ? t("common.opening") : !globalThis.ompStudioChrome?.openProjectInEditor
      || !globalThis.ompStudioChrome.openProjectDirectory ? t("sidebar.desktopOnly") : undefined,
    localFiles: (action, row) => {
      const desktop = globalThis.ompStudioChrome;
      if (action === "openEditor" && desktop?.openProjectInEditor) {
        void runProjectShellAction("editor", () => desktop.openProjectInEditor!(row.workspaceId));
      } else if (action === "reveal" && desktop?.openProjectDirectory) {
        void runProjectShellAction("directory", async () => { await desktop.openProjectDirectory!(row.workspaceId); return { status: "opened" }; });
      }
    },
    rename: row => openRenameDialog(row.title, { target: row }),
    archive: row => {
      if (previewDirectory && row.threadId) {
        requestArchive({ kind: "preview", threadId: row.threadId, title: row.title, streaming: row.running, target: row });
        return;
      }
      const { sessionId, threadId, historyId, workspaceId, title, running, draftId } = row;
      if (historyId && threadId) requestArchive({ kind: "real", target: row, workspaceId, streaming: running,
        entry: { historyId, threadId, title, ...(sessionId && { sessionId }) } });
      else if (sessionId) requestArchive({ kind: "provisional", target: row, workspaceId, streaming: running,
        thread: { sessionId, workspaceId, title, titleState: "stable", running, submitted: true, draftId } });
    },
    remove: row => requestSidebarDelete({ kind: "directory", row }),
    discard: discardNewChatDraft,
    pinChanged: row => {
      if (row.targetId === executionTarget.id && row.workspaceId === contextWorkspaceId && row.sessionId) {
        patchSessionHistoryMetadata(row.sessionId, { pinned: !row.pinned });
        setArchiveRevision(value => value + 1);
      }
    },
  });
  const sidebarProps = useShellProps<ComponentProps<typeof AppSidebar>>({
    route: state.route,
    runtime, runtimeSessionId: snapshot?.sessionId, hostError: state.hostError?.message,
    managedSkillsAvailable: runtime?.status === "connected" && usableCapabilityManifest(
      state.model.capabilities, state.clientState?.connection.capabilityManifest, state.bootstrap?.capabilityManifest,
    )?.capabilities.some(row => row.id === "skills.managed.delete" && row.grade !== "unavailable") === true,
    chrome,
    client,
    directoryActions,
    skillRequest,
    onRoute: go,
    updateBadge: navUpdate,
    onOpenAppUpdateDialog: openAppUpdateDialog,
    ompMenuAnchorRef,
    railCollapsed,
    avatarRef: footerAvatarRef,
    footerBoxRef,
  });
  const sessionReferences = useShellProps<Omit<ComponentProps<typeof SessionReferencesProvider>, "children">>({
    workspaceId: copyWorkspaceId as WorkspaceId | undefined,
    onOpenLegacy: (entry, workspaceId) => { void sessionAction(() => openHistoryEntry(entry, workspaceId)); },
  });
  const targetBinding = useShellProps({ onSelectTarget: executionTarget.select });
  useLayoutEffect(() => {
    if (!mdi?.active) return;
    mdi.store.shellBridge.publish({
      documentId: mdi.document.id, viewContext: mdi, dockEngine: dock, dockMeters,
      executionTargetId: executionTarget.id, onSelectTarget: targetBinding.onSelectTarget,
      theme, route: state.route,
      titlebar: titlebarProps, nav: navProps, sidebar: sidebarProps, sessionReferences,
    });
  }, [mdi, dock, dockMeters, executionTarget.id, targetBinding, theme, state.route, titlebarProps, navProps, sidebarProps, sessionReferences]);
  useLayoutEffect(() => {
    if (!mdi) return;
    return () => mdi.store.shellBridge.release(mdi.document.id);
  }, [mdi?.store, mdi?.document.id]);
  useLayoutEffect(focusPendingComposer);
  return (
    <Runtime195Provider value={runtime195}>
    <AnnotationsProvider client={client} workspaceId={hubWorkspaceId} sessionId={viewedSessionId} runtimeSessionId={snapshot?.sessionId} onInsert={insertPreparedPrompt} ownerKey={mdi?.ownerKey}>
    <BrowserRevealProvider value={pureChat ? null : browserReveal}>
    <SessionReferencesProvider {...sessionReferences}>
    <StandaloneBackground mdi={mdi !== null} preview={previewMode.preview} theme={theme}>
    <div className="app" id="appRoot" aria-busy={state.loading}>
      {!mdi ? <AppBackgroundLayer route={state.route} theme={theme} /> : null}
      <a className="skip-link" href="#convoScroll">{zh ? "跳到对话内容" : "Skip to conversation"}</a>
      {!mdi ? <Titlebar {...titlebarProps} /> : null}
      {sessionActionError ? (
        <div className="empty" role="alert" style={{ padding: "8px 16px" }}>
          <p className="muted small">{sessionActionError}</p>
        </div>
      ) : null}
      {/* The rail lives outside .app-body: sidebar overlays and the workbench
          width observer must never cover or measure it. */}
      <div className="app-shell">
        {!mdi ? identityFlight.ghost : null}
        {!mdi ? <AppNavRail {...navProps} /> : null}
      {showPage ? (
        <SharedSurface region="page">
        <SecondaryPage
          route={pageRoute}
          title={t(pageMeta.titleKey)}
          titleIcon={pageMeta.icon}
          theme={theme}
          className={shellClass}
          onRoute={go}
          /* 统计页的唯一入口在首页 Token 用量卡右上角，页头返回就回首页；
             其余二级页仍回工作台。 */
          backRoute={pageRoute === "statistics" ? "home" : lastWorkbenchMode.current}
          workbenchMode={lastWorkbenchMode.current}
          onToggleTheme={chrome.onToggleTheme}
          status={<>
            {state.hostError ? (
              <StatusNotice
                tone="warn"
                noticeKey={`host:${state.hostError.message}`}
                zh={zh}
                title={t("shell.hostUnavailable")}
                detail={state.hostError.message}
              />
            ) : null}
            {state.clientState?.connection.resyncRequired ? (
              <StatusNotice
                tone="busy"
                noticeKey="resync"
                zh={zh}
                label={zh ? "正在重新同步" : "Resyncing"}
                title={t("shell.resyncRequired")}
                detail={t("shell.resyncRequiredDetail")}
              />
            ) : null}
            {pageRoute !== "diagnostics" ? (
              <HeaderRuntimeNotice
                {...(runtime === undefined ? {} : { runtime })}
                client={client}
                preview={previewMode.preview}
                /* Agent Hub explains an offline Runtime in its own roster card. */
                autoOpen={pageRoute !== "agent-hub"}
                onOpenDiagnostics={() => go("diagnostics")}
              />
            ) : null}
          </>}
        >
          <DeferredPanel key={pageRoute}>
          {pageRoute === "home" ? (
            <HomePage
              {...(chatAvailable ? { onNewPureChat: newPureChat } : {})}
              {...(runtime ? { runtime } : {})}
              {...(snapshot ? { snapshot } : {})}
              {...(state.model.history ? { history: state.model.history } : {})}
              {...(unifiedProjects ? { unifiedProjects } : {})}
              connectingProjectKey={connectingProjectKey}
              client={client}
              onPickFolder={() => {
                if (previewMode.preview) return;
                void sessionAction(() => pickProject());
              }}
              onOpenUnifiedProject={openProjectFromNavigation}
              onOpenPreviewProject={openPreviewProject}
              onRoute={go}
            />
          ) : pageRoute === "history" ? (
            (() => {
              const historyModel = historyAll ?? (historyWorkspaceId === contextWorkspaceId ? state.model.history : undefined);
              return (
                <HistoryPage
                  nativeContext={{ sessionId:snapshot?.sessionId, available:hubRuntimeConnected, capabilities }}
                  workspaceId={historyWorkspaceId}
                  {...(chatAvailable ? { groups: [
                    { id: CHAT_WORKSPACE_ID, name: t("pureChat.group") },
                    ...(previewMode.preview ? getPreviewProjects(zh).map(p => ({ id: p.id, name: p.name })) : (state.model.workspaces?.workspaces ?? []).map(p => ({ id: p.workspaceId, name: p.name }))),
                  ], onGroupChange: (id: string) => setHistoryGroup(id as WorkspaceId) } : {})}
                  onOpenPreviewThread={chrome.onSelectPreviewThread}
                  active={state.route === "history"}
                  archiveRevision={archiveRevision}
                  workspaceName={historyWorkspaceId === CHAT_WORKSPACE_ID ? t("pureChat.group") : state.model.workspaces?.workspaces.find(row => row.workspaceId === historyWorkspaceId)?.name}
                  client={client}
                  {...(mdi ? { withHistoryClient } : {})}
                  onImported={() => void sessionAction(() => refreshHistoryModels())}
                  onNativeResume={async (threadId, workspaceId) => {
                    if (archiveStore.isPending({ threadId })) return;
                    try {
                      const entry = await sessionWait(() => resumePreparedHistoryEntry(client, threadId, workspaceId, PROJECT_THREADS_QUERY_MAX,
                        zhRef.current ? "会话已恢复，但目录尚未更新；请刷新会话历史。" : "The session resumed, but its history entry is not available yet. Refresh history."));
                      await sessionWait(() => openHistoryEntry(entry, workspaceId));
                    } catch (error) {
                      setSessionActionError(hostErrorMessage(error, zhRef.current ? "恢复会话失败" : "Could not resume the session"));
                      throw error;
                    }
                  }}
                  onImportedOpen={(sessionId, workspaceId) => { void sessionAction(() => client.query("history.list", { workspaceId, limit: PROJECT_THREADS_QUERY_MAX }).then(history => { const entry = history.entries.find(item => item.sessionId === sessionId); if (entry) void sessionAction(() => openHistoryEntry(entry, workspaceId)); else setSessionActionError(zhRef.current ? "导入的会话尚未出现在目录中，请刷新会话历史" : "Imported session is not yet available; refresh history"); })); }}
                  {...(historyModel ? { history: historyModel } : {})}
                  onRoute={go}
                  onSelectThread={chrome.onSelectThread}
                  onUnarchive={unarchiveThread}
                  onDeleteSession={(entry, deleteManagedArtifacts = false) => deleteSessionThread(entry, deleteManagedArtifacts, historyWorkspaceId, true)}
                  onDeleteArchivedSessions={deleteArchivedSessions}
                  onDeletePreviewSessions={ids => recordPreviewDeletion(ids, true)}
                  deletedPreviewSessionIds={previewDeletedHistoryIds}
                  deletedSessions={excludedHistoryIds}
                  sessionWillStop={entry => sessionWillStop(entry.sessionId)}
                  onRenameSession={entry => runThreadRowAction(entry, historyWorkspaceId, "rename")}
                  onPinSession={entry => runThreadRowAction(entry, historyWorkspaceId, "pin")}
                />
              );
            })()
          ) : pageRoute === "agent-hub" ? (
            <AgentHubPage
              {...(snapshot ? { snapshot } : {})}
              {...(runtime ? { runtime } : {})}
              {...(state.clientState?.connection.resyncRequired ? { resyncRequired: true } : {})}
              {...(capabilities ? { capabilities } : {})}
              client={client}
              canSend={hubCanSend}
              runtimeConnected={hubRuntimeConnected}
              onOpenDiagnostics={() => go("diagnostics")}
              agents={viewedAgents}
              persistedReady={persistedAgentsReady}
              {...(viewedSessionId === undefined ? {} : { parentSessionId: viewedSessionId as SessionId })}
              {...(snapshot?.sessionId === undefined ? {} : { liveSessionId: snapshot.sessionId })}
              pendingInteraction={pendingInteraction !== null}
              {...(hubWorkspaceId === undefined ? {} : { workspaceId: hubWorkspaceId })}
              loadMentions={fetchHubMentions}
              swarmScope={hubSwarmScope}
              onOpenMain={() => go("workbench")}
            />
          ) : pageRoute === "canvas" ? (
            <CanvasWorkspace key={executionTarget.id ?? "local"} client={fileTargets.client(executionTarget.id)} runtimeAvailable={hubRuntimeConnected || runtime?.classification === "managed"} theme={theme} onToggleTheme={chrome.onToggleTheme} onHome={() => go("home")} />
          ) : pageRoute === "media" ? (
            <MediaPage remote={!!executionTarget.id} capabilities={capabilities} client={client} workspaceId={hubWorkspaceId} sessionId={snapshot?.sessionId} runtimeAvailable={hubRuntimeConnected} onInsert={insertPreparedPrompt} onRoute={go} />
          ) : pageRoute === "evaluation" ? (
            <EvaluationPage intent={evaluationIntent} onOpenModels={() => go("model-config")} onOpenDiagnostics={() => go("diagnostics")} client={client} sessionId={snapshot?.sessionId} workspaceId={hubWorkspaceId} available={hubRuntimeConnected} capabilities={capabilities} />
          ) : pageRoute === "model-config" ? (
            <ModelConfigPage capabilities={modelClient === client ? capabilities : modelConnection.capabilities} key={mcNonce} client={modelClient} sessionId={modelConnection.sessionId} workspaceId={modelConnection.workspaceId} runtimeAvailable={modelConnection.runtimeStatus === "connected"} />
          ) : pageRoute === "statistics" ? (
            <StatisticsPage workspaceId={contextWorkspaceId} sessionId={snapshot?.sessionId} client={client}/>
          ) : pageRoute === "settings" ? (
            <SettingsPage
              workspaceId={contextWorkspaceId}
              onDictationModels={() => { setModelConfigIntent({ tab: "roles", role: "dictation" }); go("model-config"); }}
              onOpenModels={(tab) => { setModelConfigIntent({ tab }); go("model-config"); }}
              onOpenWorktree={openManagedWorktree}
              nativeContext={{ sessionId: snapshot?.sessionId, available: hubRuntimeConnected, capabilities }}
              memoryTargetId={executionTarget.id}
              client={client}
              predictionSessionId={snapshot?.sessionId}
              predictionAvailable={capabilities?.capabilities.some(capability=>capability.id==="prediction.control"&&capability.grade!=="unavailable")??false}
              key={settingsNonce}
              {...(snapshot ? { approvalMode } : {})}
              onSetApprovalMode={setApprovalMode}
              {...(snapshot ? { onForgetApprovals: forgetApprovals } : {})}
              {...(runtimeSettings === undefined ? {} : { runtimeSettings })}
            />
          ) : pageRoute === "diagnostics" ? (
            <DiagnosticsPage
              {...(snapshot?.runtimeIdentity ? { buildProvenance: snapshot.runtimeIdentity } : {})}
              nativeContext={{sessionId:snapshot?.sessionId,available:hubRuntimeConnected,capabilities}}
              client={client}
              recoveryClient={fileTargets.client(executionTarget.id)}
              onOpenRecoveryWorkspace={workspace => startNewChatInProject({ id: workspace.workspaceId, name: workspace.name })}
              {...(executionTarget.id ? { onChooseRemoteWorkspace: () => { go("workbench"); executionTarget.openDirectory(); } } : {})}
              {...(state.model.diagnostics ? { diagnostics: state.model.diagnostics } : {})}
              {...(capabilities ? { capabilities } : {})}
              {...(runtime ? { runtime } : {})}
              {...(environment ? { environment } : {})}
            />
          ) : (
            <CapabilitiesPage workspaceId={contextWorkspaceId} cachedManifest={state.model.commandManifest} capabilities={capabilities} key={capNonce} client={client} sessionId={snapshot?.sessionId} runtimeAvailable={hubRuntimeConnected} onInsertPrompt={insertPreparedPrompt} onRunSlash={runSlashFromShell} />
          )}
          {healthReady ? <WorkbenchHealth /> : null}
          </DeferredPanel>
          <SecondaryInteractionDeck client={client} interaction={pendingInteraction} runtimeConnected={hubRuntimeConnected} resyncRequired={state.clientState?.connection.resyncRequired === true} preview={previewMode.preview} />
        </SecondaryPage>
        </SharedSurface>
      ) : null}
      {!mdi || mdi.active ? <EvaluationActivity client={client} visible={pageRoute !== "evaluation"} onOpen={(id, kind) => { setEvaluationIntent({ id, kind }); go("evaluation"); }} /> : null}
      {!mdi || mdi.active ? <><LuxAmbient /><LuxSpotlight enabled={appSettings.light === "vivid"} /></> : null}
      <div hidden={workbenchHidden} inert={workbenchHidden} ref={layout.rootRef} className={`app-body adaptive-workbench ${mdi ? "" : shellClass}`} data-layout-overlay={layout.overlay ?? undefined}>
        {layout.overlay ? <button type="button" className="layout-overlay-backdrop" aria-label={t("common.close")} onClick={layout.dismissOverlay} /> : null}
        {mdi ? <SidebarFilesPanels chrome={chrome} client={client} active={!pureChat} /> : <AppSidebar {...sidebarProps} directory={directory} />}
        <div className="main-col">
          <ConversationTitleSurface>
          <AppTopbar
            state={state}
            client={client}
            chrome={chrome}
            onRoute={go}
            threadTitle={threadTitle}
            sideOpen={mdi ? sideOpen : layout.sideShown}
            onToggleSide={toggleSide}
            onOpenChanges={() => { setSideTab("changes"); }}
            onOpenGit={() => { setSideTab("git"); }}
            onOpenTerminal={() => { setBottomTab("terminal"); }}
            viewedSessionId={selected?.sessionId}
            telemetryRefreshToken={telemetryRefreshToken}
          />
          </ConversationTitleSurface>
          {state.hostError && (
            <div className="banner amber" role="alert">
              <Icon name="alert" />
              <span><b>{t("shell.hostUnavailable")}</b> · <span className="banner-detail">{state.hostError.message}</span></span>
            </div>
          )}
          {state.clientState?.connection.resyncRequired && (
            <div className="banner amber" role="alert">
              <Icon name="alert" />
              <span><b>{t("shell.resyncRequired")}</b> · <span className="banner-detail">{t("shell.resyncRequiredDetail")}</span></span>
            </div>
          )}
          <WorkbenchCanvas
            draftWorktree={draftWorktree}
            sessionKind={pureChat ? "chat" : "agent"}
            chatAvailable={chatAvailable}
            chatSystemPrompt={mdi?.document.ref.chatSystemPrompt ?? snapshot?.chatSystemPrompt}
            onChangeSessionKind={kind => changeChatDraft(kind)}
            onChangeChatSystemPrompt={prompt => changeChatDraft("chat", prompt)}
            onNewPureChat={newPureChat}
            onChooseAgentWorkspace={() => void sessionAction(() => pickProject())}
            workbenchVisible={!workbenchHidden && (!mdi || mdi.visible)}
            viewedSessionName={threadTitle}
            railMode={layout.railMode}
            layoutOverlayDismiss={layout.dismissOverlay}
            onOpenWorktree={openManagedWorktree}
            state={state}
            client={client}
            viewIdentity={previewMode.preview ? `preview:${previewThreadId}` : selectedProvisionalSessionId === undefined
              ? (selectedHistoryId === null ? `live:${freshView}` : `history:${selectedHistoryId}`)
              : `draft:${selectedProvisionalSessionId}`}
            {...(canvasSessionId === undefined ? {} : { selectedSessionId: canvasSessionId as string })}
            viewedAgents={viewedAgents}
            {...(canvasThreadId === undefined ? {} : { selectedThreadId: canvasThreadId as ThreadId })}
            waitForNewSession={waitForNewSession}
            ensureNewSession={ensureNewSession}
            draftPresetEditable={standaloneDraft || draftPresetEditable}
            {...(draftPreset === undefined ? {} : { draftPreset })}
            onDraftPresetChange={changeDraftPreset}
            {...(draftPresetEditable && canvasSessionId !== undefined ? { retryDraftPreset } : {})}
            {...(creatingSession ? { sessionCreating: true } : {})}
            {...(previewMode.preview ? { previewProjectId: chrome.previewProjectId, previewThreadId: chrome.previewThreadId, onPreviewDeckWait: setPreviewDeckWait } : {})}
            onSelectProject={chrome.onSelectProject}
            {...(unifiedProjects !== undefined ? { unifiedProjects } : {})}
            onOpenUnifiedProject={chrome.onOpenUnifiedProject}
            onCreatedRemoteProject={handleCreatedRemoteProject}
            onSelectPreviewProject={chrome.onSelectPreviewProject}
            onSelectPreviewThread={chrome.onSelectPreviewThread}
            onSelectThread={openHistoryEntry}
            onInspectSkill={name => {
              if (chrome.collapsed) toggleSidebar();
              setSkillRequest({ name });
              setSkillsOpen(true);
            }}
            onBranchedSession={selectBranchedSession}
            onForkedSession={openForkedSession}
            forkNonce={forkNonce}
            pathRequest={pathRequest}
            onPathConsumed={() => setPathRequest(undefined)}
            onTreeChanged={() => { if (!previewMode.preview) void sessionAction(() => refreshHistoryModels(currentSessionWorkspaceId)); }}
            hiddenRecentIds={hiddenRecentIds}
            sideOpen={mdi ? sideOpen : layout.sideShown}
            panelWidth={panelWidth}
            onResizePanel={setPanelWidth}
            bottomOpen={mdi ? bottomOpen : layout.bottomOpen}
            onBottomOpenChange={changeBottomOpen}
            bottomVisible={mdi ? bottomVisible : layout.bottomVisible}
            onBottomVisibleChange={changeBottomVisible}
            bottomHeight={bottomHeight}
            onResizeBottom={(height) => setBottomHeight(clampBottomHeight(height))}
            onRoute={go}
            onOpenChanges={() => { setSideTab("changes"); }}
            onOpenGit={() => { setSideTab("git"); }}
             composerRef={composerRef}
             {...(activeComposerDraft === undefined ? {} : { composerDraft: activeComposerDraft })}
             {...(composerDraftOwner === undefined ? {} : { composerDraftOwner })}
             onComposerDraftChange={onComposerDraftChange}
             onComposerDraftPublished={onComposerDraftPublished}
             onComposerDraftRestored={onComposerDraftRestored}
             onComposerSubmitted={onComposerSubmitted}
             composerInsertion={composerInsertion}
             onComposerInsertionApplied={clearComposerInsertion}
            fileViewerActions={fileViewerActions}
            onDraftSkillsChange={onDraftSkillsChange}
            onUsedSkillsChange={onUsedSkillsChange}
            onSessionTitleMaybeChanged={() => refreshSessionTitles(selectedProject?.id as WorkspaceId | undefined)}
            onProvisionalSessionChange={onProvisionalSessionChange}
            onPinCompleted={refreshPinnedHistory}
            onSlashUi={applySlashUi}
            btwSession={btwSession}
            onBtwDemoNext={() => setBtwDemoRound((round) => (round + 1) % PREVIEW_BTW_SNAPSHOTS.length)}
            onBtwPreviewAsk={() => setBtwDemoRound(0)}
            compactPending={compactPending}
            onCompactThread={chrome.onCompactThread}
            onCompactPending={setSlashCompactPending}
            isCompactCancelled={isCompactCancelled}
            onViewedTelemetryRefresh={refreshViewedTelemetry}
            telemetryRefreshToken={telemetryRefreshToken}
            {...(createProjectNonce === 0 ? {} : { createProjectNonce })}
            {...(dockSelection.project === null ? {} : { workspaceId: dockSelection.project })}
          />
          <span className="sr-only">client contract v{CLIENT_CONTRACT_VERSION}{snapshot ? ` · session ${snapshot.sessionId}` : ""}</span>
        </div>
      </div>
      </div>
      {renameOpen ? (
        <div className="modal-backdrop create-project-backdrop" role="presentation" onMouseDown={() => { if (!renameBusy) setRenameOpen(false); }}>
          <section className="modal create-project-modal rename-thread-modal" role="dialog" aria-modal="true" aria-labelledby="renameThreadTitle" onMouseDown={(event) => event.stopPropagation()}>
            <div className="create-project-head">
              <div>
                <span className="create-project-kicker">THREAD</span>
                <h2 id="renameThreadTitle">{t("conversation.renameThread")}</h2>
              </div>
              <button type="button" className="icon-btn" aria-label={t("common.close")} disabled={renameBusy} onClick={() => setRenameOpen(false)}><Icon name="x" /></button>
            </div>
            <div className="create-project-body">
              <label className="create-project-name">
                <span className="sr-only">{t("conversation.renameThreadPlaceholder")}</span>
                <Icon name="pencil" />
                <input
                  autoFocus
                  value={renameValue}
                  placeholder={t("conversation.renameThreadPlaceholder")}
                  maxLength={120}
                  onChange={(event) => setRenameValue(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
                    if (!renameBusy && renameValue.trim()) {
                      event.preventDefault();
                      submitRename();
                    }
                  }}
                />
              </label>
              <div className="create-project-label">{t("conversation.renameThreadNote")}</div>
              {renameError ? <div className="create-project-error" role="alert"><Icon name="alert" extra="sm" />{renameError}</div> : null}
            </div>
            <div className="create-project-foot">
              <button type="button" className="btn outline" disabled={renameBusy} onClick={() => setRenameOpen(false)}>{t("common.cancel")}</button>
              {!previewMode.preview && <button type="button" className="btn outline" disabled={renameBusy} onClick={() => submitRename(true)}>{t("conversation.renameGenerate")}</button>}
              <button type="button" className="btn primary" disabled={!renameValue.trim() || renameBusy} onClick={() => submitRename()}>
                {renameBusy ? <><span className="spinner" aria-hidden="true" />{t("conversation.renaming")}</> : t("conversation.renameAction")}
              </button>
            </div>
          </section>
        </div>
      ) : null}
      {archivePending ? (
        <div className="modal-backdrop create-project-backdrop" role="presentation" onMouseDown={closeArchiveConfirm}>
          <section
            className="modal create-project-modal create-branch-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="archiveThreadTitle"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="create-project-head">
              <div>
                <span className="create-project-kicker">THREAD</span>
                <h2 id="archiveThreadTitle">{t("conversation.confirmArchive")}</h2>
                <p className="create-branch-sub">
                  {t("conversation.confirmArchiveDesc", { name: archivePending.kind === "preview" ? findPreviewThread(archivePending.threadId, zh, archivePending.target?.workspaceId)?.thread.title ?? archivePending.title
                    : archivePending.kind === "provisional" ? archivePending.thread.title : (archivePending.entry.title ?? t("conversation.untitledSession")) })}
                </p>
                {archiveConfirmIsStreaming(archivePending, snapshot) ? (
                  <p className="create-branch-sub">{t("conversation.confirmArchiveStreaming")}</p>
                ) : null}
              </div>
              <button type="button" className="icon-btn" aria-label={t("common.close")} onClick={closeArchiveConfirm}><Icon name="x" /></button>
            </div>
            <div className="create-project-body">
              <p className="create-branch-hint">
                {archivePending.kind === "preview" && previewMode.marks
                  ? t("conversation.archivePreviewNote")
                  : t("conversation.archiveRealNote")}
              </p>
              <label className="archive-confirm-option">
                <input type="checkbox" checked={archiveSuppressChecked} onChange={event => setArchiveSuppressChecked(event.target.checked)} />
                <span>{t("conversation.archiveSuppressFiveMinutes")}</span>
              </label>

            </div>
            <div className="create-project-foot">
              <button type="button" className="btn outline" onClick={closeArchiveConfirm}>{t("common.cancel")}</button>
              <button type="button" className="btn primary" autoFocus onClick={confirmArchive}>
                {t("history.archiveSession")}
              </button>
            </div>
          </section>
        </div>
      ) : null}
      {sidebarDeleteTarget && (!mdi || mdi.active) ? (
        <DeleteSessionDialog
          target={sidebarDeleteTarget}
          busy={sidebarDeleting}
          error={sidebarDeleteError === undefined ? undefined : hostErrorMessage(sidebarDeleteError, t("history.deleteSessionFailed"))}
          onConfirm={deleteManagedArtifacts => { void sessionAction(() => confirmSidebarDelete(deleteManagedArtifacts)); }}
          onCancel={() => { if (!sidebarDeleteBusy.current) setSidebarDelete(null); }}
        />
      ) : null}
      {dialog ? (
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setDialog(null)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="shellDialogTitle" onMouseDown={(event) => event.stopPropagation()}>
            {dialog === "about" ? (
              <>
                <div className="modal-head" id="shellDialogTitle">
                  <span className="about-head">
                    <AppIcon className="about-app-icon" size={22} />
                    {t("nav.about")}
                  </span>
                </div>
                <div className="modal-body">
                  <dl className="about-list">
                    <div className="about-row"><dt>{t("common.product")}</dt><dd>OMP Studio</dd></div>
                    <div className="about-row"><dt>{t("appUpdate.currentVersion")}</dt><dd>{(previewMode.preview ? getPreviewAppUpdate(zh).currentVersion : localAppVersion ?? appUpdate.state.updateInfo?.currentVersion) || "—"}</dd></div>
                    <div className="about-row"><dt>Client contract</dt><dd>v{CLIENT_CONTRACT_VERSION}</dd></div>
                    <div className="about-row"><dt>Runtime</dt><dd>{runtime?.status ?? t("common.unavailable")}{runtime?.classification ? ` · ${runtime.classification}` : ""}</dd></div>
                    {runtime?.runtimeVersion ? <div className="about-row"><dt>{t("common.runtimeVersion")}</dt><dd>{runtime.runtimeVersion}</dd></div> : null}
                    {environment ? <div className="about-row"><dt>{t("common.platform")}</dt><dd>{environment.platform} · {environment.arch}</dd></div> : null}
                    {snapshot ? <div className="about-row"><dt>Session</dt><dd className="mono">{snapshot.sessionId}</dd></div> : null}
                  </dl>
                </div>
              </>
            ) : (
              <>
                <div className="modal-head" id="shellDialogTitle">{t("nav.shortcuts")}</div>
                <div className="modal-body">
                  <dl className="about-list">
                    <div className="about-row"><dt>{t("nav.newChat")}</dt><dd><span className="kbd">{formatShortcut(SHORTCUTS.newChat)}</span></dd></div>
                    <div className="about-row"><dt>{t("menu.commandPalette")}</dt><dd><span className="kbd">{formatShortcut(SHORTCUTS.commandPalette)}</span></dd></div>
                    <div className="about-row"><dt>{t("menu.toggleSidebar")}</dt><dd><span className="kbd">{formatShortcut(SHORTCUTS.toggleSidebar)}</span></dd></div>
                    <div className="about-row"><dt>{t("menu.skillsAndPlugins")}</dt><dd><span className="kbd">{formatShortcut(SHORTCUTS.skills)}</span></dd></div>
                    <div className="about-row"><dt>{t("menu.bottomPanel")}</dt><dd><span className="kbd">{formatShortcut(SHORTCUTS.toggleBottomPanel)}</span></dd></div>
                    <div className="about-row"><dt>{t("menu.closeMenuOrPanel")}</dt><dd><span className="kbd">Esc</span></dd></div>
                  </dl>
                </div>
              </>
            )}
            <div className="modal-foot">
              <button type="button" className="btn primary" onClick={() => setDialog(null)}>{t("common.close")}</button>
            </div>
          </div>
        </div>
      ) : null}
      {continueChat && mdi && <ContinueChatDialog title={continueChat.title}
        projects={previewMode.preview ? getPreviewProjects(zh).map(p => ({ id: p.id, name: p.name, root: p.path }))
          : (state.model.workspaces?.workspaces ?? []).filter(p => !p.unavailable).map(p => ({ id: p.workspaceId, name: p.name, root: p.root }))}
        onClose={() => setContinueChat(null)} onConfirm={async project => {
          const workspaceId = project as WorkspaceId;
          if (previewMode.preview) {
            const { getPreviewConversationTree, registerPreviewFork } = await import("../preview/conversationFixtures");
            const fork = getPreviewConversationTree(continueChat.sessionId, zh).fork("head");
            registerPreviewFork(fork.tree);
            registerPreviewForkThread(fork.tree.id, project, fork.keptItemIds.length);
            previewDirectory?.refresh();
            mdi.store.openFromDirectory({ targetId: null, workspaceId, previewProjectId: project, previewThreadId: fork.tree.id }, continueChat.title);
            return;
          }
          const host = await sessionWait(() => fileTargets.readyClient(null));
          const result = await sessionWait(() => withLocalChatSession(host, continueChat.sessionId as SessionId, async scoped => {
            const handle = await scoped.command("session.fork", { mode: "head", targetWorkspaceId: workspaceId, targetSessionKind: "agent" });
            return waitReceipt<CommandResult<"session.fork">>(scoped, handle.requestId);
          }, t("pureChat.updateHost")));
          expandProject(workspaceId);
          void refreshProjectHistory(workspaceId);
          mdi.store.openFromDirectory({ targetId: null, workspaceId: result.newWorkspaceId ?? workspaceId, sessionKind: "agent", sessionId: result.newSessionId }, result.title ?? continueChat.title);
        }} />}
      {removeProjectFor !== null ? (
        <RemoveProjectDialog
          name={removeProjectFor.name}
          busy={removeProjectBusy}
          error={removeProjectError}
          onConfirm={confirmRemoveProject}
          onCancel={() => { if (!removeProjectBusy) setRemoveProjectFor(null); }}
        />
      ) : null}
      {moveProjectFor && !previewMode.preview ? <MoveProjectDialog root={moveProjectFor.root} busy={moveProjectBusy} error={moveProjectError}
        onConfirm={confirmMoveProject} onCancel={() => setMoveProjectFor(null)} /> : null}
      <ToastHost message={shellNotice?.partialDeletion ? partialSessionDeletionNotice(shellNotice.partialDeletion.title, shellNotice.partialDeletion.details, resolvedLanguage === "zh") : shellNotice?.text ?? null} icon={shellNotice?.icon ?? "info"} sticky={shellNotice?.sticky === true} onDismiss={() => setShellNotice(null)} />
      {!mdi || mdi.active ? <CommandPalette
        ref={paletteRef}
        open={paletteOpen && (!mdi || mdi.active)}
        query={paletteQuery}
        groups={paletteGroups}
        onQueryChange={setPaletteQuery}
        onClose={closePalette}
        onRun={runPaletteAction}
      /> : null}
    </div>
    {!showPage && healthReady ? <WorkbenchHealth /> : null}
    </StandaloneBackground>
    </SessionReferencesProvider>
    </BrowserRevealProvider>
    </AnnotationsProvider>
    </Runtime195Provider>
  );
}

function StandaloneBackground({ mdi, children, ...props }: { mdi: boolean; children: ReactNode } & Omit<ComponentProps<typeof BackgroundProvider>, "children">) {
  return mdi ? children : <BackgroundProvider {...props}>{children}</BackgroundProvider>;
}
