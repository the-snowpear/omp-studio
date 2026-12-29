import { ConversationActionNoticeHost } from "./conversation/ConversationActionNotice";
import { FileCloseDialog } from "./files/FileCloseDialog";
import { revealWorkbenchAfterPaint } from "./bootSplash";
import { ConversationWorkspace } from "./conversationWorkspace/Workspace";
import { useOwnerRef, useOwnerState, useSessionLifetime } from "./conversationWorkspace/SessionSurface";
import { initializeConversationClient, resyncConversationClient } from "./conversationWorkspace/client";
import { recentHistoryPage } from "./conversationWorkspace/projectReads";
import { isDraftInteractiveReady } from "./conversationWorkspace/model";
import { ShellReadinessContext, useConversationView } from "./conversationWorkspace/Context";
import { DockStore } from "./dock/store";
import { DockProvider } from "./dock/DockContext";
import { WORKBENCH_PANELS } from "./panels/registry";
import { DockFloatingLayer } from "./dock/DockRegions";
import "./dock/dock.css";
import "./dock/menus.css";
import "./dock/integration.css";
import { ExecutionTargets, useExecutionTarget, useTargetMemory } from "./workspaces/ExecutionTargets";
import { RemoteScopeNotice } from "./workspaces/RemoteScopeNotice";
import { modelConfigHasUnsavedChanges } from "./models/modelConfigState";
import { EMBED_SET_ROUTE_EVENT, WEBSITE_EMBED_SOURCE, consumePendingEmbedRoute, isEmbedMode, postEmbedMessage, setCurrentEmbedRoute } from "./embed/websiteEmbed";
import { conversationViewLeases } from "./conversation/conversationViews";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ConversationWidthProvider } from "./settings/ConversationWidthContext";
import { CHAT_WORKSPACE_ID, type SessionHistoryEntry, type SessionHistoryReadModel, type StudioClient, type WorkspaceId, type WorkspaceListReadModel } from "@omp-studio/client-contract";
import { isUnknownWorkspaceError } from "./hostError";
import { type ClientState } from "@omp-studio/client";
import { clientShellChanged, shouldRecordShellEvent } from "./shellMemory";
import { Icon } from "./icons";
import { useI18n } from "./i18n";
import { createShellModelLoader } from "./shellModelLoader";
import { TerminalSessionsProvider } from "./terminalSessions";
import { TipHost } from "./TipHost";
import "./agents/agents.css";
import { PreviewModeProvider, usePreviewMode, WorkbenchLanguage } from "./preview/PreviewContext";
import { setStartupPreview } from "./startupProgress";
import { getAppSettings, writeLastRoute } from "./settings/appSettings";
import { OnboardingHost } from "./onboarding/OnboardingHost";
import { type Action, type ClientStateSource, type Route, type ViewState } from "./workbench/types";
import { asError, initialRouteFromSettings, notifyFromEvent, reduce, unavailableBootstrap } from "./workbench/shellState";
import { Titlebar } from "./workbench/Titlebar";
import { AppShell } from "./workbench/AppShell";

export { runtimeSettingsPropsOf } from "./workbench/sessionActions";

export { planSaveAndQuitNotice } from "./workbench/sessionActions";

export { canStartPlanSaveAndQuit } from "./workbench/sessionActions";

export { AppMenu } from "./workbench/menus";

export { Unavailable } from "./workbench/Titlebar";

export { RealFileTree } from "./sidebar/WorkspaceTree";

export { AppSidebar } from "./sidebar/AppSidebar";
import { WebAccess } from "./web/WebAccess";
import { WebAccessProvider } from "./web/WebAccessContext";
import { AppUpdateDialogHost } from "./AppUpdateDialogHost";
import { DesktopShellBridge } from "./notifications/DesktopShellBridge";
import { GlobalToastStack } from "./ToastHost";

function StartupPreviewSync() {
  const { preview } = usePreviewMode();
  useEffect(() => setStartupPreview(preview), [preview]);
  return null;
}

export function App({ client }: { readonly client: StudioClient }) {
  return <PreviewModeProvider><StartupPreviewSync /><FileCloseDialog /><ConversationWidthProvider><WorkbenchLanguage><WebAccessProvider><TerminalSessionsProvider>{client.supportsContexts === true || (client.supportsContexts === undefined && client.openContext) ? <ExecutionTargets client={client}>{() => <ConversationWorkspace client={client} renderDocument={renderConversationDocument} />}</ExecutionTargets> : <LegacyWorkbench client={client} />}<DesktopShellBridge /><AppUpdateDialogHost /><GlobalToastStack /><WebAccess /><TipHost /><ConversationActionNoticeHost /></TerminalSessionsProvider></WebAccessProvider></WorkbenchLanguage></ConversationWidthProvider></PreviewModeProvider>;
}

function renderConversationDocument(client: StudioClient) { return <TargetApp client={client} />; }

function LegacyWorkbench({ client }: { client: StudioClient }) {
  const [store] = useState(() => new DockStore());
  return <DockProvider definitions={WORKBENCH_PANELS} store={store}><ExecutionTargets client={client}>{(active, key) => <TargetApp key={key} client={active} />}</ExecutionTargets><DockFloatingLayer /></DockProvider>;
}

function TargetApp({ client: inputClient }: { readonly client: StudioClient }) {
  const { scope, isCurrent } = useSessionLifetime();
  const mdi = useConversationView();
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const preview = usePreviewMode().preview;
  const previewRef = useRef(preview);
  previewRef.current = preview;
  const tRef = useRef(t);
  tRef.current = t;
  const zhRef = useRef(zh);
  zhRef.current = zh;
  const client = inputClient as ClientStateSource;
  const executionTarget = useExecutionTarget();
  const connectionStatus = executionTarget.inventory.statuses.find(status => status.id === executionTarget.id)?.state;
  const connectionRevision = useOwnerRef(scope, executionTarget.syncRevision);
  const previousConnectionStatus = useOwnerRef(scope, connectionStatus);
  useEffect(() => {
    if (!mdi || mdi.store.demo || executionTarget.id === null) return;
    const previousStatus = previousConnectionStatus.current;
    previousConnectionStatus.current = connectionStatus;
    if (connectionStatus !== "connected") {
      if (connectionStatus === "synchronizing" || connectionStatus === previousStatus) return;
      (client as StudioClient & { transportLost?(reason: string): void }).transportLost?.(zhRef.current ? "SSH 连接已中断；保留对话与草稿，等待重新同步。" : "SSH connection lost; keeping conversation and drafts while waiting to resync.");
      return;
    }
    if (connectionRevision.current !== executionTarget.syncRevision) {
      connectionRevision.current = executionTarget.syncRevision;
      void resyncConversationClient(client).catch(() => {});
    }
  }, [client, executionTarget.id, executionTarget.syncRevision, connectionStatus]);
  // Bootstrap, subscriptions and model reads come from this client. A real
  // workspace change replaces it; a demo draft changing tabs does not.
  const readOwner = mdi?.store.demo ? client : scope;
  const [committedModelScope, setCommittedModelScope] = useOwnerState<string | null>(readOwner, null);
  const [projectsSettled, setProjectsSettled] = useOwnerState(readOwner, false);
  const [state, setState] = useOwnerState<ViewState>(readOwner, () => {
    const cached = mdi?.store.catalog(executionTarget.id);
    const workspaceId = mdi?.document.ref.workspaceId ?? cached?.activeWorkspaceId;
    const workspaces = cached && workspaceId ? { ...cached, activeWorkspaceId: workspaceId as WorkspaceId, workspaces: cached.workspaces.map(workspace => ({ ...workspace, active: workspace.workspaceId === workspaceId })) } : cached;
    const history = mdi && !mdi.store.demo && workspaceId ? recentHistoryPage(client, workspaceId as WorkspaceId, resolvedLanguage).peek() : undefined;
    return { loading: true, model: { ...(workspaces && { workspaces }), ...(history && { history }) }, events: [], route: "workbench" as const };
  });
  const dispatch = useCallback((action: Action) => setState(current => reduce(current, action)), [setState]);
  useEffect(() => {
    if (!state.model.workspaces) return;
    if (mdi) mdi.store.rememberCatalog(executionTarget.id, state.model.workspaces);
    executionTarget.reportCatalog(executionTarget.id, state.model.workspaces);
  }, [state.model.workspaces, mdi?.store, executionTarget.id, executionTarget.reportCatalog]);
  const [targetRoute, setTargetRoute] = useTargetMemory<Route>("route", initialRouteFromSettings);
  const route = mdi?.document.route ?? targetRoute;
  const setRoute = useCallback((next: Route) => {
    if (mdi) mdi.store.updateDocument(mdi.document.id, { route: next });
    else setTargetRoute(next);
  }, [mdi?.store, mdi?.document.id, setTargetRoute]);
  const [selectedHistoryId, setSelectedHistoryId] = useTargetMemory<string | null>("selected-history", () => mdi?.document.ref.historyId ?? null);
  const embed = isEmbedMode();
  const routeRef = useRef(route);
  routeRef.current = route;
  const hostRouteRef = useRef<Route | null>(null);
  const reportedRouteRef = useRef<Route>(route);
  useEffect(() => {
    if (!embed) return;
    setCurrentEmbedRoute(route);
    if (reportedRouteRef.current === route) return;
    reportedRouteRef.current = route;
    if (hostRouteRef.current === route) {
      hostRouteRef.current = null;
      return;
    }
    hostRouteRef.current = null;
    postEmbedMessage({ source: WEBSITE_EMBED_SOURCE, type: "route-changed", route });
  }, [embed, route]);
  useEffect(() => {
    if (!embed) return;
    const apply = (next: Route) => {
      if (next === routeRef.current) return;
      hostRouteRef.current = next;
      routeRef.current = next;
      setRoute(next);
    };
    const pending = consumePendingEmbedRoute();
    if (pending !== null) apply(pending);
    const onSetRoute = (event: Event) => {
      consumePendingEmbedRoute();
      const next = (event as CustomEvent<{ route: Route }>).detail?.route;
      if (next) apply(next);
    };
    window.addEventListener(EMBED_SET_ROUTE_EVENT, onSetRoute);
    return () => window.removeEventListener(EMBED_SET_ROUTE_EVENT, onSetRoute);
  }, [embed, setRoute]);
  const confirmRouteChange = useCallback((next: Route) => (
    embed || next === routeRef.current || !modelConfigHasUnsavedChanges()
    || window.confirm(zhRef.current ? "有未保存的模型配置更改，确定离开吗？" : "You have unsaved model configuration changes. Leave anyway?")
  ), [embed]);
  const navigate = useCallback((next: Route) => {
    if (!confirmRouteChange(next)) return false;
    hostRouteRef.current = null;
    routeRef.current = next;
    setRoute(next);
    return true;
  }, [confirmRouteChange, setRoute]);
  const changeHistory = useCallback((history: SessionHistoryReadModel) => dispatch({ type: "model", model: { history } }), [dispatch]);
  const changeWorkspaces = useCallback((workspaces: WorkspaceListReadModel) => dispatch({ type: "model", model: { workspaces } }), [dispatch]);
  const selectHistory = useCallback((entry: SessionHistoryEntry) => { if (navigate("workbench")) setSelectedHistoryId(entry.historyId); }, [setSelectedHistoryId, navigate]);
  const newThread = useCallback(() => setSelectedHistoryId(null), [setSelectedHistoryId]);
  const modelLoader = useMemo(() => createShellModelLoader(client, { coalesce: true, isCurrent }), [client, isCurrent]);

  const notifyContextRef = useRef<{
    zh: boolean;
    targetId: string | null;
    workspaceId?: string;
    workspaceName?: string;
    sessionId?: string;
    sessionTitle?: string;
    activeSession: boolean;
  }>({ zh, targetId: executionTarget.id, activeSession: (!mdi || mdi.active) && route === "workbench" });
  const liveSnap = state.clientState?.entities.snapshot;
  const activeWsId = liveSnap?.sessionId
    ? (state.clientState?.entities.residents?.residents.find((row) => row.sessionId === liveSnap.sessionId)?.workspaceId
      ?? state.model.workspaces?.activeWorkspaceId
      ?? mdi?.document.ref.workspaceId)
    : (mdi?.document.ref.workspaceId ?? state.model.workspaces?.activeWorkspaceId);
  const activeWsName = state.model.workspaces?.workspaces.find((ws) => ws.workspaceId === activeWsId)?.name;
  notifyContextRef.current = {
    zh,
    targetId: executionTarget.id,
    ...(activeWsId ? { workspaceId: String(activeWsId) } : {}),
    ...(activeWsName ? { workspaceName: activeWsName } : {}),
    ...(liveSnap?.sessionId ? { sessionId: String(liveSnap.sessionId) } : mdi?.document.ref.sessionId ? { sessionId: String(mdi.document.ref.sessionId) } : {}),
    ...(liveSnap?.sessionTitle ? { sessionTitle: liveSnap.sessionTitle } : mdi?.document.title ? { sessionTitle: mdi.document.title } : {}),
    activeSession: (!mdi || mdi.active) && route === "workbench",
  };

  useEffect(() => {
    let cancelled = false;
    const offEvent = client.subscribe({ scope: "all" }, (event) => {
      if (!previewRef.current && !mdi?.store.demo) notifyFromEvent(event, tRef.current, notifyContextRef.current);
      if (!cancelled && shouldRecordShellEvent(event)) dispatch({ type: "event", event });
    });
    let lastShell: ClientState | undefined;
    const offState = client.onState?.((clientState) => {
      if (cancelled) return;
      const previous = lastShell;
      lastShell = clientState;
      if (previous !== undefined && !clientShellChanged(previous, clientState)) return;
      dispatch({ type: "state", clientState });
    });
    const load = async () => {
      setCommittedModelScope(null);
      setProjectsSettled(false);
      try {
        const bootstrap = await initializeConversationClient(client);
        if (cancelled) return;
        const clientState = client.getState?.();
        dispatch({ type: "ready", bootstrap, ...(clientState ? { clientState } : {}) });
      } catch (error) {
        if (cancelled) return;
        const ref = mdi?.document.ref;
        if (mdi && !mdi.store.demo && ref?.workspaceId && ref.workspaceId !== CHAT_WORKSPACE_ID && isUnknownWorkspaceError(error)) {
          // The saved window outlived its registration. Let the root client select
          // the next project instead of reusing a possibly stale directory cache.
          if (isCurrent()) mdi.store.removeProjectViews(ref.targetId, ref.workspaceId, undefined);
          return;
        }
        dispatch({ type: "ready", bootstrap: unavailableBootstrap(), hostError: asError(error) });
        setProjectsSettled(true);
      }
    };
    void load();
    return () => {
      cancelled = true;
      offEvent();
      offState?.();
      // The shell owns the injected client. Closing it here kills the singleton
      // (and, over desktop IPC, the Host facade) on Vite HMR / remount, after
      // which every bootstrap fails with "transport is closed".
    };
  }, [client]);

  const draftInteractiveReady = isDraftInteractiveReady(mdi?.document, preview, state.model.workspaces !== undefined);
  const startupReady = (!mdi || mdi.active) && (preview || !state.loading || draftInteractiveReady);
  useEffect(() => { if (startupReady) return revealWorkbenchAfterPaint(); }, [startupReady]);
  const runtimeEpoch = state.clientState?.connection.runtimeEpoch;
  useEffect(() => { conversationViewLeases.setEpoch(runtimeEpoch ?? undefined); }, [runtimeEpoch]);
  const runtimeConnection = state.clientState?.connection.runtime;
  const runtimeStatus = runtimeConnection?.status;
  const authorityScope = `${state.clientState?.connection.authorityEpoch ?? "none"}:${executionTarget.syncRevision}`;
  const workspaceId = state.clientState?.entities.residents?.residents.find(row => row.sessionId === state.clientState?.entities.snapshot?.sessionId)?.workspaceId
    ?? state.model.workspaces?.activeWorkspaceId ?? state.clientState?.connection.selected?.workspaceId;
  const workspaceScope = `${authorityScope}:${workspaceId ?? "none"}`;
  const environmentScope = `${authorityScope}:${runtimeConnection?.runtimeVersion ?? "none"}:${runtimeConnection?.upstreamCommit ?? "none"}:${runtimeStatus === "connected" ? "connected" : "unavailable"}`;
  const runtimeScope = `${environmentScope}:${runtimeConnection?.runtimeId ?? "none"}:${runtimeEpoch ?? "none"}`;
  const modelScope = `${workspaceScope}:${runtimeScope}:${resolvedLanguage}`;
  const modelLoadScope = useMemo(() => ({ authority: authorityScope, workspace: workspaceScope, runtime: runtimeScope, environment: environmentScope, locale: resolvedLanguage, workspaceId, connecting: runtimeStatus === "connecting" }), [authorityScope, workspaceScope, runtimeScope, environmentScope, resolvedLanguage, workspaceId, runtimeStatus]);
  useEffect(() => {
    if (state.loading || state.hostError) return;
    let cancelled = false;
    setCommittedModelScope(null);
    void modelLoader.load(modelLoadScope, routeRef.current,
      model => { if (cancelled) return false; dispatch({ type: "model", model }); return true; },
      () => { if (!cancelled) setProjectsSettled(true); },
    ).then(() => { if (!cancelled) setCommittedModelScope(modelScope); });
    return () => { cancelled = true; };
  }, [modelLoader, modelLoadScope, modelScope, runtimeStatus, state.loading, state.hostError]);
  useEffect(() => {
    if (state.loading || state.hostError) return;
    let cancelled = false;
    void modelLoader.page(modelLoadScope, route, model => {
      if (!cancelled) dispatch({ type: "model", model });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [modelLoader, modelLoadScope, route, runtimeStatus, state.loading, state.hostError]);

  /* 上次页面持久化：供「启动后默认页面 = 上次页面」读取。 */
  useEffect(() => {
    writeLastRoute(route);
  }, [route]);

  /* 启动时恢复最近会话：仅冷启动一次性尝试——无驻留 Runtime 会话、
     用户尚未选择过会话时，选中最近活跃的历史会话。 */
  const sessionRestoreTried = useOwnerRef(scope, false);
  useEffect(() => {
    if (sessionRestoreTried.current || state.loading || runtimeStatus === "connecting") return;
    if (mdi?.document.ref.draftId && mdi.document.ref.draftId !== "initial") return;
    if (mdi?.document.ref.sessionId && !selectedHistoryId) {
      const entry = state.model.history?.entries.find(entry => entry.sessionId === mdi.document.ref.sessionId);
      if (entry) { setSelectedHistoryId(entry.historyId); sessionRestoreTried.current = true; }
      return;
    }
    if (state.model.history === undefined && runtimeStatus !== "connected") return;
    sessionRestoreTried.current = true;
    if (!getAppSettings().restoreLastSession) return;
    if (selectedHistoryId !== null) return;
    if (state.clientState?.connection.runtime?.status === "connected") return;
    const entry = state.model.history?.entries[0];
    if (entry !== undefined) setSelectedHistoryId(entry.historyId);
  }, [state.loading, state.clientState, state.model.history, selectedHistoryId, runtimeStatus]);

  const routedState = useMemo(() => ({ ...state, route, model: { ...state.model, ...(state.model.environment && runtimeConnection ? { environment: { ...state.model.environment, runtime: runtimeConnection } } : {}) } }), [state, route, runtimeConnection]);
  const body = state.loading && !mdi ? (
    <div className="app">
      <Titlebar />
      <div className="main-col">
        <div className="empty" style={{ flex: 1, justifyContent: "center" }}>
          <span className="spinner" />
          <h1>{zh ? "正在连接" : "Connecting"}</h1>
          <p className="muted">{zh ? "正在请求启动数据…" : "Requesting bootstrap…"}</p>
        </div>
      </div>
    </div>
  ) : state.error && state.bootstrap === undefined ? (
    <div className="app">
      <Titlebar />
      <div className="main-col">
        <div className="empty" style={{ flex: 1, justifyContent: "center" }}>
          <Icon name="alert" extra="lg" />
          <h1>{zh ? "启动失败" : "Bootstrap failed"}</h1>
          <p><span className="mono">{state.error.code}</span> {state.error.message}</p>
        </div>
      </div>
    </div>
  ) : (
    <AppShell
      healthReady={committedModelScope === modelScope && !state.loading && runtimeStatus !== "connecting"}
      state={routedState}
      client={client}
      confirmRouteChange={confirmRouteChange}
      onRoute={navigate}
      selectedHistoryId={selectedHistoryId}
      onSelectThread={selectHistory}
      onNewThread={newThread}
      projectsLoading={!projectsSettled}
      onWorkspacesChange={changeWorkspaces}
      onHistoryChange={changeHistory}
    />
  );
  return (
    <>
        <RemoteScopeNotice route={route} />
        <ShellReadinessContext.Provider value={!state.loading || draftInteractiveReady}>{body}</ShellReadinessContext.Provider>
        {(!mdi || mdi.active) ? <OnboardingHost /> : null}
    </>
  );
}
