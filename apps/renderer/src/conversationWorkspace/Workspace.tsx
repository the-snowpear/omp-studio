import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { StudioClient, WorkspaceId, SessionId } from "@omp-studio/client-contract";
import { DockProvider, useDockEngine } from "../dock/DockContext";
import { DockFloatingLayer } from "../dock/DockRegions";
import { DockStore } from "../dock/store";
import { conversationPanelId, type PanelContentAdapter, type PanelDefinition } from "../dock/types";
import { dockedPanelVisible } from "../dock/conversationPanels";
import { SurfaceProvider, useSurfaceDocument, surfaceWindow } from "../dock/SurfaceContext";
import { NativeWindowHost } from "../dock/NativeFloat";
import { WindowFrame } from "../dock/WindowFrame";
import { conversationWindowTint } from "../dock/windowTint";
import { MinimizedCapsule } from "../dock/MinimizedCapsule";
import { WindowPinButton } from "../dock/DockMenus";
import { WindowFocusContext, WindowOwnerContext, useWindowOrder } from "../dock/windowOrder";
import { clampFloat } from "../dock/model";
import { workbenchBounds } from "../dock/workbenchGeometry";
import { WORKBENCH_PANELS } from "../panels/registry";
import { PreviewSurface, usePreviewMode } from "../preview/PreviewContext";
import { useTerminalStore } from "../terminalSessions";
import { ExecutionTargetScope, useExecutionTargets } from "../workspaces/ExecutionTargets";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { ConversationViewContext, WorkspaceContext, useConversationLayoutLocked, type SharedRegion } from "./Context";
import { conversationDockScope, conversationDocumentMemoryKey, conversationVisible, MIN_VIEW, type ConversationDocument, type ConversationView, type ConversationWorkspaceLayout } from "./model";
import { ConversationWorkspaceStore } from "./store";
import type { ConversationHost, DocumentHosts } from "./hosts";
import { snapCells } from "./snap";
import { WindowSnapButton, SnapAssist, SnapDividers } from "../dock/SnapLayout";
import { dragConversation } from "./drag";
import { createConversationClient, initializeConversationClient } from "./client";
import { acquireProjectReads, bindConnectionReads, cachedProjectReads } from "./projectReads";
import { WorkspaceEmpty } from "./WorkspaceEmpty";
import { ToolWindowTabs, WindowTabAdd, WindowTabs } from "./Tabs";
import { WorkspaceShellProvider, WorkbenchShellRegion } from "./PersistentWorkbenchShell";
import { ToastHost } from "../ToastHost";
import { partialSessionDeletionNotice } from "../workbench/sessionActions";
import { useWorkbenchPageMotion } from "./pageMotion";
import { sessionSwitchPerformance } from "../sessionSwitchPerformance";
import "./workspace.css";

/** Only a single main slot can lag. Metadata, layout changes and independent
 * windows remain one synchronous snapshot, including draft-to-session binding. */
export function canDeferMainSwitch(next: ConversationWorkspaceLayout, previous: ConversationWorkspaceLayout): boolean {
  return next.views.length === 1 && previous.views.length === 1
    && next.views[0]!.placement === "main" && previous.views[0]!.placement === "main"
    && next.views[0]!.documentId !== previous.views[0]!.documentId
    && next.snap === previous.snap
    && next.sidebarVisible === previous.sidebarVisible && next.sidebarWidth === previous.sidebarWidth
    && next.panelWidth === previous.panelWidth && next.bottomHeight === previous.bottomHeight && next.railCollapsed === previous.railCollapsed;
}

/** A rectangle-only update belongs to its frame. Keep the shell's selection
 * stable, but always forward changes to ownership, visibility and snap layout. */
function useWorkspaceShell(store: ConversationWorkspaceStore) {
  const read = useMemo(() => {
    let state = store.getSnapshot(), windows = store.manager.getSnapshot();
    let geometry = store.geometry, seen = state;
    return () => {
      const next = store.getSnapshot(), layout = store.manager.getSnapshot();
      if (seen === next) return state;
      seen = next;
      if (windows !== layout && geometry === store.geometry && layout.snap === windows.snap && layout.assist === windows.assist
        && state.activeDocumentId === next.activeDocumentId && state.documents === next.documents
        && windows.records.length === layout.records.length && layout.records.every((record, i) => {
          const old = windows.records[i]!;
          return old === record || (old.id === record.id && old.content === record.content && old.placement === record.placement
            && old.minimized === record.minimized && old.maximized === record.maximized && old.pin === record.pin
            && old.minimum === record.minimum && old.title === record.title);
        })) {
        windows = layout;
        return state;
      }
      windows = layout;
      geometry = store.geometry;
      state = next;
      return state;
    };
  }, [store]);
  return useSyncExternalStore(store.subscribe, read);
}

export function ConversationWorkspace({ client, renderDocument }: { client: StudioClient; renderDocument: (client: StudioClient) => ReactNode }) {
  const { preview } = usePreviewMode();
  const registry = useExecutionTargets();
  const visited = useRef({ real: !preview, demo: preview });
  if (preview) visited.current.demo = true; else visited.current.real = true;
  const [real] = useState(() => new ConversationWorkspaceStore(localStorage, false, !preview));
  const [demo] = useState(() => new ConversationWorkspaceStore(null, true));
  if (!preview) real.enablePersistence();
  const realState = useWorkspaceShell(real);
  const demoState = useWorkspaceShell(demo);
  const selection = useMemo(() => ({ realState, demoState, realDocuments: real.mountedViews(), demoDocuments: demo.mountedViews(),
    realGeometry: real.geometry,
    realOnlyMain: real.manager.getSnapshot().records.every(record => record.placement === "main"),
  }), [real, demo, realState, demoState]);
  const presented = useRef(selection);
  const deferred = useDeferredValue(selection);
  let body = selection;
  const previous = presented.current;
  if (!preview && selection !== deferred && selection.realOnlyMain && previous.realOnlyMain
    && selection.realGeometry === previous.realGeometry && canDeferMainSwitch(realState, previous.realState)) {
    const ref = selection.realDocuments[0]?.document.ref;
    if (ref?.sessionId && ref.workspaceId) {
      const target = ref.targetId === null ? client : registry.existingClient(ref.targetId);
      const warm = target && cachedProjectReads(target, ref.workspaceId as WorkspaceId)?.hasPage(ref.sessionId as SessionId);
      if (!warm) body = previous;
    }
  }
  // A cold target may interrupt an urgent warm switch before its deferred copy catches up.
  // Hold the body that actually committed, including its view and window geometry.
  useLayoutEffect(() => { presented.current = body; }, [body]);
  return <WorkspaceContents client={client} renderDocument={renderDocument} real={real} demo={demo} preview={preview}
    visitedReal={visited.current.real} visitedDemo={visited.current.demo} selection={body} />;
}

/** External-store notifications stay above this memo boundary. A newer selection
 * can interrupt body reconciliation while the sidebar paints its urgent state. */
const WorkspaceContents = memo(function WorkspaceContents({ client, renderDocument, real, demo, preview, visitedReal, visitedDemo, selection }: {
  client: StudioClient; renderDocument: (client: StudioClient) => ReactNode;
  real: ConversationWorkspaceStore; demo: ConversationWorkspaceStore; preview: boolean; visitedReal: boolean; visitedDemo: boolean;
  selection: { realState: ConversationWorkspaceLayout; demoState: ConversationWorkspaceLayout; realDocuments: ReturnType<ConversationWorkspaceStore["mountedViews"]>; demoDocuments: ReturnType<ConversationWorkspaceStore["mountedViews"]> };
}) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const store = preview ? demo : real;
  const state = preview ? selection.demoState : selection.realState;
  const removed = store.deletionNotice;
  const removalMessage = !removed ? null : removed.cleanupWarning !== undefined
    ? partialSessionDeletionNotice(removed.title, removed.cleanupWarning, zh)
    : t(removed.preview ? "history.demoDeleteToast" : "history.deletedSession", { title: removed.title });
  const activeDocument = state.documents.find(record => record.id === state.activeDocumentId);
  const pageVisible = activeDocument?.page === true;
  useWorkbenchPageMotion(pageVisible, activeDocument?.pagePhase ?? "in");
  const layoutLocked = useConversationLayoutLocked(store, state.activeDocumentId ?? undefined);
  const [dock] = useState(() => new DockStore());
  const hosts = store.hosts;
  const [slots, setSlots] = useState<Partial<Record<SharedRegion, HTMLElement>>>({});
  const slotRefs = useMemo(() => Object.fromEntries((["title", "navigation", "sidebar", "conversationTitle", "right", "bottom", "bottomReveal", "page", "background"] as SharedRegion[]).map(region => [region, (node: HTMLDivElement | null) => { if (node) setSlots(previous => previous[region] === node ? previous : { ...previous, [region]: node }); }])) as Record<SharedRegion, (node: HTMLDivElement | null) => void>, []);
  useEffect(() => { window.addEventListener("pagehide", store.flush); return () => { window.removeEventListener("pagehide", store.flush); store.flush(); }; }, [store]);
  useEffect(() => () => store.cancelDrag?.(), [store]);
  useEffect(() => sessionSwitchPerformance.register(deep => {
    const counters: Record<string, number> = {};
    for (const [name, owner] of [["real", real], ["demo", demo]] as const) {
      for (const [key, value] of Object.entries(owner.getDiagnostics(deep))) counters[`${name}.${key}`] = value;
    }
    return counters;
  }), [real, demo]);
  const main = state.views.find(view => view.placement === "main");
  const canvas = useRef<HTMLDivElement>(null);
  const canvasRef = useCallback((node: HTMLDivElement | null) => { canvas.current = node; slotRefs.bottomReveal(node); }, [slotRefs]);
  useLayoutEffect(() => {
    const read = () => { const box = canvas.current!.getBoundingClientRect(), area = workbenchBounds() ?? box; if (box.width && box.height) store.setGeometry(area, { x: box.x, y: box.y, width: box.width, height: box.height }); };
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(read);
    for (const node of [canvas.current, canvas.current?.closest("[data-dock-workbench]"), slots.right, slots.bottom, slots.conversationTitle]) if (node) observer?.observe(node);
    window.addEventListener("resize", read); read();
    return () => { observer?.disconnect(); window.removeEventListener("resize", read); };
  }, [store, state.sidebarWidth, state.sidebarVisible, state.panelWidth, state.bottomHeight, slots]);
  const bounds = store.geometry.workbench;
  const [snapLayer, setSnapLayer] = useState<HTMLDivElement | null>(null);
  const [titleRow, setTitleRow] = useState<HTMLDivElement | null>(null);
  const [tabAdd, setTabAdd] = useState<HTMLElement | null>(null);
  const windowed = state.views.length > 0 && !main;
  const snapped = state.snap && store.manager.getSnapshot().records.some(view => Object.values(state.snap!.members).includes(view.id) && store.manager.visible(view));
  const snapSize = store.manager.size();
  const context = useMemo(() => ({ store, slots, snapLayer, titleRow }), [store, slots, snapLayer, titleRow]);
  const rootStyle = { "--sidebar-w": `${state.sidebarVisible ? state.sidebarWidth : 0}px`, "--panel-w": `${state.panelWidth}px`, "--cw-bottom-height": `${state.bottomHeight}px` } as CSSProperties;
  return <WorkspaceShellProvider store={store} preview={preview}><WindowFocusContext.Provider value={store.windows}><WorkspaceContext.Provider value={context}>
    <ToastHost message={removalMessage} icon={removed?.cleanupWarning !== undefined ? "alert" : "trash"} onDismiss={() => store.setDeletionNotice(null)} />
    <div className={`conversation-workspace${state.views.some(view => view.placement !== "main") ? " has-conversation-windows" : ""}`} style={rootStyle}>
      <div ref={slotRefs.background}><WorkbenchShellRegion region="background" /></div>
      <div className="cw-title-slot" ref={slotRefs.title}><WorkbenchShellRegion region="title" /></div>
      <div className="cw-shell" data-dock-workbench>
        <div className="cw-navigation-slot" ref={slotRefs.navigation}><WorkbenchShellRegion region="navigation" /></div>
        <div className="cw-sidebar-slot" ref={slotRefs.sidebar} hidden={pageVisible} inert={pageVisible}><WorkbenchShellRegion region="sidebar" /></div>
        <div className="cw-shell-main">
          <div className={`cw-conversation-title-row${windowed ? " is-windowed" : ""}`} ref={setTitleRow} hidden={pageVisible} inert={pageVisible}>
            {windowed ? <WindowTabs store={store} addSlot={setTabAdd} /> : null}
            <div className="cw-conversation-title-slot" ref={slotRefs.conversationTitle} />
          </div>
          <div className="cw-workbench">
            <div className="cw-canvas" ref={canvasRef} data-conversation-canvas>
              {main ? <EmbeddedConversation view={main} store={store} hosts={hosts} visible={conversationVisible(main, state)} /> : !pageVisible && !snapped ? <WorkspaceEmpty store={store} /> : null}
              {snapped && state.snap ? <div className={`cw-snap-viewport${snapSize.width > store.geometry.canvas.width || snapSize.height > store.geometry.canvas.height ? " is-scrollable" : ""}`}>
                <div className="cw-snap-surface" ref={setSnapLayer} style={{ width: snapSize.width, height: snapSize.height }}>
                  {!pageVisible ? <><SnapDividers manager={store.manager} layout={state.snap} size={snapSize} locked={layoutLocked} onMeasure={() => { for (const record of store.manager.getSnapshot().records) store.hosts.existing(record.content.documentId)?.tools?.hosts.flush(); }} />
                  <SnapAssist manager={store.manager} layout={state.snap} cell={state.snapAssistCell} size={snapSize} /></> : null}
                </div>
              </div> : null}
            </div>
            <div className="cw-right-slot" ref={slotRefs.right} hidden={pageVisible} inert={pageVisible} />
          </div>
          <div className="cw-bottom-slot" ref={slotRefs.bottom} hidden={pageVisible} inert={pageVisible} />
          <div className={`cw-page-slot${pageVisible ? " is-open" : ""}`} ref={slotRefs.page} />
        </div>
      </div>
    </div>
    {createPortal(<div className="dock-floating-layer">{state.views.filter(view => view.placement === "float" || view.placement === "native").map((view, order) => <ConversationWindow key={view.id} viewId={view.id} store={store} hosts={hosts} bounds={bounds} order={order} snapLayer={snapLayer} />)}</div>, document.body)}
    {!pageVisible && !windowed && state.views.some(view => view.minimized && view.placement !== "native") ? <div className="dock-pinned-capsules" role="group" aria-label={zh ? "最小化的对话" : "Minimized conversations"}>{state.views.filter(view => view.minimized && view.placement !== "native").map(view => <MinimizedConversationCapsule key={view.id} view={view} store={store} hosts={hosts} locked={layoutLocked} />)}</div> : null}

    {visitedReal && selection.realDocuments.map(entry => <PreviewSurface key={`real:${entry.key}`} preview={false}><ConversationDocumentHost state={selection.realState} enabled={!preview} record={entry.document} viewId={entry.view?.id} client={client} store={real} hosts={real.hosts} dock={dock} tabAdd={windowed ? tabAdd : null} renderDocument={renderDocument} /></PreviewSurface>)}
    {visitedDemo && selection.demoDocuments.map(entry => <PreviewSurface key={`demo:${entry.key}`} preview><ConversationDocumentHost state={selection.demoState} enabled={preview} record={entry.document} viewId={entry.view?.id} client={client} store={demo} hosts={demo.hosts} dock={dock} tabAdd={windowed ? tabAdd : null} renderDocument={renderDocument} /></PreviewSurface>)}
    <div hidden inert data-tool-owners>
      {visitedReal && selection.realDocuments.filter(entry => !entry.view).map(entry => <ToolOwnerSlot key={`real:${entry.key}`} hosts={real.hosts} id={entry.document.id} />)}
      {visitedDemo && selection.demoDocuments.filter(entry => !entry.view).map(entry => <ToolOwnerSlot key={`demo:${entry.key}`} hosts={demo.hosts} id={entry.document.id} />)}
    </div>
  </WorkspaceContext.Provider></WindowFocusContext.Provider></WorkspaceShellProvider>;
});

const CHAT_PANELS = WORKBENCH_PANELS.filter(panel => panel.chatCompatible);

type DocumentHostProps = { viewId?: string | undefined; state: ConversationWorkspaceLayout; enabled: boolean; record: ConversationDocument; client: StudioClient; store: ConversationWorkspaceStore; hosts: DocumentHosts; dock: DockStore; tabAdd: HTMLElement | null; renderDocument: (client: StudioClient) => ReactNode };
type DocumentResources = { host: ConversationHost; localDock: DockStore };

/** This layout effect precedes the document subtree's tool and header registrations. */
function BindConversationView({ hosts, viewId, documentId }: { hosts: DocumentHosts; viewId: string; documentId: string }) {
  useLayoutEffect(() => { hosts.bindView(viewId, documentId); }, [hosts, viewId, documentId]);
  return null;
}

function MinimizedConversationCapsule({ view, store, hosts, locked }: { view: ConversationView; store: ConversationWorkspaceStore; hosts: DocumentHosts; locked: boolean }) {
  const tabInfo = useSyncExternalStore(hosts.subscribeTabs, () => hosts.tab(view.documentId));
  const title = tabInfo?.title || store.documentFor(view.id)?.title;
  return (
    <MinimizedCapsule owner={store} capsuleId={view.id} locked={locked} onClick={() => store.focus(view.id)}>
      <Icon name="message" extra="sm" />
      <span className="dock-capsule-title">{title}</span>
      {tabInfo?.status ? <span className={`cw-window-status ${tabInfo.status.tone}`} aria-label={tabInfo.status.label}><span className="dot" /></span> : null}
      <Icon name="restore" extra="sm" />
    </MinimizedCapsule>
  );
}

/** The mount owns the host and dock. A new record can render against them in
 * the very next commit without allocating anything for an abandoned render. */
export function CommittedConversationResources({ record, viewId, hosts, dock, preview, children }: {
  record: ConversationDocument; viewId?: string | undefined; hosts: DocumentHosts; dock: DockStore; preview: boolean;
  children: (resources: DocumentResources, record: ConversationDocument) => ReactNode;
}) {
  const [resources, setResources] = useState<DocumentResources | null>(null);
  const current = useRef<(DocumentResources & { releaseHost: () => void }) | null>(null);
  const release = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useLayoutEffect(() => {
    clearTimeout(release.current);
    const retained = current.current ??= {
      host: viewId ? hosts.bindView(viewId, record.id) : hosts.get(record.id),
      localDock: dock.fork(conversationDockScope(record.ref, record.id, preview), preview),
      releaseHost: viewId ? hosts.retainView(viewId) : hosts.retain(record.id),
    };
    setResources(retained);
    return () => {
      release.current = setTimeout(() => { retained.localDock.dispose(); retained.releaseHost(); current.current = null; }, 0);
    };
  }, [viewId, hosts, dock, preview]);
  return resources ? <>{viewId && <BindConversationView hosts={hosts} viewId={viewId} documentId={record.id} />}{children(resources, record)}</> : null;
}

function ConversationDocumentHost(props: DocumentHostProps) {
  return <CommittedConversationResources record={props.record} viewId={props.viewId} hosts={props.hosts} dock={props.dock} preview={props.store.demo}>
    {(resources, record) => <ConversationDocumentBody {...props} {...resources} record={record} />}
  </CommittedConversationResources>;
}

function ConversationDocumentBody({ state, enabled, record, viewId, client: initialClient, store, hosts, tabAdd, renderDocument, host, localDock }: DocumentHostProps & DocumentResources) {
  const memoryKey = conversationDocumentMemoryKey(record);
  const ownerKey = JSON.stringify([store.demo, record.ref.targetId, memoryKey, record.ref.sessionKind === "chat"]);
  const terminalStore = useTerminalStore();
  const { resolvedLanguage } = useI18n();
  const zhRef = useRef(resolvedLanguage === "zh");
  zhRef.current = resolvedLanguage === "zh";
  const registry = useExecutionTargets();
  const registryRef = useRef(registry); registryRef.current = registry;
  // Demo documents always borrow the target client. A kind change still retires
  // draft actions via ownerKey, but need not reconnect that identical transport.
  const clientKey = store.demo ? JSON.stringify([record.id, record.ref.targetId]) : ownerKey;
  const client = useMemo(() => {
    const rawTarget = record.ref.targetId === null ? initialClient : registryRef.current.existingClient(record.ref.targetId);
    const created = createConversationClient(async () => {
      const target = store.demo || record.ref.targetId === null ? initialClient : await registryRef.current.readyClient(record.ref.targetId);
      if (!rawTarget && !store.demo) bindConnectionReads(created, target);
      const workspaceId = record.ref.workspaceId ?? (!store.demo && record.ref.draftId !== "initial" ? (await initializeConversationClient(target)).selected?.workspaceId : undefined);
      if (!workspaceId || store.demo) return { client: target, owned: false };
      if (!target.openContext) throw new Error(zhRef.current ? "此 Host 需要升级后才能打开多个对话窗口。" : "Upgrade this Host to open multiple conversation windows.");
      const opened = await target.openContext({ workspaceId: workspaceId as WorkspaceId, ...(record.ref.sessionId ? { sessionId: record.ref.sessionId as SessionId } : {}) });
      const shared = acquireProjectReads(target, workspaceId as WorkspaceId);
      return { client: opened, owned: true, project: shared.reads, releaseProject: shared.release };
    }, !!record.ref.sessionId && !store.demo,
    !store.demo && rawTarget && record.ref.workspaceId ? cachedProjectReads(rawTarget, record.ref.workspaceId as WorkspaceId) : undefined, !store.demo,
    !store.demo && rawTarget && record.ref.workspaceId && record.ref.sessionId ? { target: rawTarget, workspaceId: record.ref.workspaceId as WorkspaceId, sessionId: record.ref.sessionId as SessionId } : undefined);
    if (!store.demo && rawTarget) bindConnectionReads(created, rawTarget);
    return created;
  }, [clientKey, initialClient, store]);
  const surface = useSyncExternalStore(useCallback(listener => { host.listeners.add(listener); return () => { host.listeners.delete(listener); }; }, [host]), () => host.surface);
  const selected = viewId ? state.views.find(view => view.id === viewId) : undefined;
  const current = useSyncExternalStore(store.subscribe, () => viewId ? store.getSnapshot().views.find(view => view.id === viewId) : undefined);
  // A deferred main selection still owns the previous document until it commits.
  const view = current?.documentId === record.id ? current : selected;
  const active = enabled && record.id === state.activeDocumentId;
  useLayoutEffect(() => { if (active) sessionSwitchPerformance.mark("switch.commit"); }, [active, record.id]);
  const dockedVisible = useSyncExternalStore(localDock.subscribe, () => view?.placement !== "docked" || active && dockedPanelVisible(localDock.getSnapshot().layout, conversationPanelId(view.id)));
  const visible = enabled && !!view && conversationVisible(view, state) && dockedVisible;
  useLayoutEffect(() => {
    const release = localDock.bindWindows(store.manager, record.id, record.title, { scope: conversationDockScope(record.ref, record.id, store.demo), preview: store.demo });
    store.attachPendingDock(record.id);
    return release;
  }, [localDock, store, record.id, ownerKey]);
  useLayoutEffect(() => localDock.setConversationTitle(record.title), [localDock, record.title]);
  useLayoutEffect(() => {
    localDock.setToolsDormant(!!record.toolsTransferred && !view);
    if (view && record.toolsTransferred) store.updateDocument(record.id, { toolsTransferred: false });
  }, [localDock, store, record.id, record.toolsTransferred, view?.id]);
  const content = useMemo<PanelContentAdapter | undefined>(() => {
    if (!view) return undefined;
    const id = view.id;
    return {
      attach: (slot, preview) => {
        if (preview) return hosts.borrowToCarrier(record.id, { element: slot });
        slot.dataset.conversationView = id;
        slot.dataset.dockWindow = `conversation:${id}`;
        slot.dataset.conversationOwner = record.id;
        const detach = hosts.attach(record.id, slot);
        const release = store.windows.register(`conversation:${id}`, { ownerId: record.id, surface: slot.ownerDocument, floating: false });
        const releaseSurface = store.windows.attach(slot.ownerDocument);
        return () => { detach(); release(); releaseSurface(); delete slot.dataset.conversationView; delete slot.dataset.dockWindow; delete slot.dataset.conversationOwner; };
      },
      drag: event => { dragConversation(event, store, { viewId: id }, zhRef.current); },
      activate: () => store.manager.activate(id),
    };
  }, [store, hosts, record.id, view?.id]);
  const panels = record.ref.sessionKind === "chat" ? CHAT_PANELS : WORKBENCH_PANELS;
  const definitions = useMemo<readonly PanelDefinition[]>(() => !view || !content ? panels : [...panels, {
    id: conversationPanelId(view.id), title: record.title, icon: "message", initialHeight: 400, minHeight: 280, content,
    close: { run: () => store.close(view.id), label: resolvedLanguage === "zh" ? `关闭 ${record.title}` : `Close ${record.title}`, tip: resolvedLanguage === "zh" ? "关闭对话视图" : "Close conversation view" },
  }], [panels, view?.id, content, record.title, store, resolvedLanguage]);
  const releaseClient = useRef(new Map<StudioClient, ReturnType<typeof setTimeout>>());
  useLayoutEffect(() => {
    clearTimeout(releaseClient.current.get(client));
    releaseClient.current.delete(client);
    return () => { releaseClient.current.set(client, setTimeout(() => {
      releaseClient.current.delete(client);
      void client.close();
      if (!store.mountedViews().some(entry => entry.document.id === record.id)) void terminalStore.disposeConversation(record.id);
    }, 0)); };
  }, [client, record.id, terminalStore]);
  const targetSelection = useRef(0);
  useLayoutEffect(() => () => { targetSelection.current++; }, [ownerKey, enabled, viewId]);
  const onSelectTarget = async (targetId: string | null) => {
    const selection = ++targetSelection.current;
    const target = await registryRef.current.readyClient(targetId);
    if (selection !== targetSelection.current) return;
    const bootstrap = await target.bootstrap();
    if (selection !== targetSelection.current || (view && store.getSnapshot().views.find(current => current.id === view.id)?.documentId !== record.id)) return;
    store.open({ targetId, ...(bootstrap.selected?.workspaceId ? { workspaceId: bootstrap.selected.workspaceId } : {}), draftId: crypto.randomUUID() });
  };
  const context = useMemo(() => ({ store, document: record, view, active, visible, root: host.element, surface,
    header: { title: host.title, actions: host.actions }, ownerKey, memoryKey }),
    [store, record, view, active, visible, host, surface, ownerKey, memoryKey]);
  return createPortal(<WindowOwnerContext.Provider value={record.id}><ConversationViewContext.Provider value={context}><SurfaceProvider document={surface}>
    <ExecutionTargetScope id={record.ref.targetId} memoryKey={memoryKey} onSelect={onSelectTarget}>
      <DockProvider definitions={definitions} store={localDock} ownerId={record.id} conversationTitle={record.title}>
        <ConversationSurfaceBinding workspace={store} id={record.id} />
        {enabled ? <ToolWindowTabs workspace={store} documentId={record.id} /> : null}
        {/* The window tab bar's + belongs to the active conversation's dock; its menu opens in the main window. */}
        {active && tabAdd ? createPortal(<SurfaceProvider document={document}><WindowTabAdd workspace={store} /></SurfaceProvider>, tabAdd) : null}
        <div className="cw-document-body">
          {renderDocument(client)}
          {enabled ? <DockFloatingLayer /> : null}
        </div>
      </DockProvider>
    </ExecutionTargetScope>
  </SurfaceProvider></ConversationViewContext.Provider></WindowOwnerContext.Provider>, host.element);
}

function ConversationSurfaceBinding({ workspace, id }: { workspace: ConversationWorkspaceStore; id: string }) {
  const { hosts, store } = useDockEngine();
  const surface = useSurfaceDocument();
  useLayoutEffect(() => {
    store.eventWindow = surfaceWindow(surface);
    if (surface !== document) return hosts.attachWindow(surface);
  }, [hosts, store, surface]);
  useLayoutEffect(() => {
    const release = workspace.hosts.registerTools(id, hosts, store);
    return release;
  }, [workspace, id, hosts, store]);
  return null;
}

function DocumentSlot({ view, hosts }: { view: ConversationView; hosts: DocumentHosts }) {
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => hosts.attachView(view.id, slot.current!), [hosts, view.id]);
  return <div className="cw-view-content" ref={slot} />;
}

/** Tool-only owners keep their provider/portal root connected without retaining an editor. */
function ToolOwnerSlot({ id, hosts }: { id: string; hosts: DocumentHosts }) {
  const slot = useRef<HTMLDivElement>(null);
  useEffect(() => hosts.attach(id, slot.current!), [hosts, id]);
  return <div ref={slot} />;
}

function EmbeddedConversation({ view, store, hosts, visible }: { view: ConversationView; store: ConversationWorkspaceStore; hosts: DocumentHosts; visible: boolean }) {
  const frame = useRef<HTMLDivElement>(null);
  const window = useWindowOrder(0, { id: `conversation:${view.id}`, ownerId: view.documentId, floating: false, visible });
  useEffect(() => {
    const focus = (event: Event) => { if ((event as CustomEvent).detail === view.id) frame.current?.focus({ preventScroll: true }); };
    globalThis.window.addEventListener("omp:conversation-focus", focus);
    return () => globalThis.window.removeEventListener("omp:conversation-focus", focus);
  }, [view.id]);
  return <div ref={frame} tabIndex={-1} className={`cw-main-conversation${window.active ? " is-active-window" : ""}`} data-dock-window={window.id} data-conversation-view={view.id} hidden={!visible} inert={!visible} onPointerDownCapture={window.raise} onFocusCapture={window.raise}><DocumentSlot view={view} hosts={hosts} /></div>;
}

function HeaderSlot({ hosts, id, kind, fallback }: { hosts: DocumentHosts; id: string; kind: "title" | "actions"; fallback?: string }) {
  const slot = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => hosts.attach(id, slot.current!, kind), [hosts, id, kind]);
  return <span className={`cw-window-${kind}-slot`} ref={slot}>{fallback ? <span className="cw-window-title-placeholder">{fallback}</span> : null}</span>;
}

function ConversationWindow({ viewId, ...props }: { viewId: string; store: ConversationWorkspaceStore; hosts: DocumentHosts; bounds: ConversationView["rect"]; order: number; snapLayer: HTMLElement | null }) {
  const { store } = props;
  const view = useSyncExternalStore(store.subscribe, () => store.getSnapshot().views.find(view => view.id === viewId));
  return view ? <ConversationFrame view={view} {...props} /> : null;
}

function ConversationFrame({ view, store, hosts, bounds, order, snapLayer }: { view: ConversationView; store: ConversationWorkspaceStore; hosts: DocumentHosts; bounds: ConversationView["rect"]; order: number; snapLayer: HTMLElement | null }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const record = store.documentFor(view.id);
  const windowRecord = store.manager.get(view.id);
  const frame = useRef<HTMLDivElement>(null);
  const native = view.placement === "native" && !!globalThis.ompStudioChrome?.prepareFloatWindow;
  const cell = store.snapCell(view.id), snap = store.getSnapshot().snap;
  const snapped = cell !== undefined && !!snap && !native && !view.maximized;
  const locked = useConversationLayoutLocked(store, view.documentId);
  const control = (action: "minimize" | "maximize") => action === "maximize" ? store.manager.maximize(view.id) : store.setWindow(view.id, { minimized: true });
  useEffect(() => {
    const focus = (event: Event) => { if ((event as CustomEvent).detail === view.id) frame.current?.focus({ preventScroll: true }); };
    window.addEventListener("omp:conversation-focus", focus);
    return () => window.removeEventListener("omp:conversation-focus", focus);
  }, [view.id]);
  if (!record || !windowRecord) return null;
  const content = (area: ConversationView["rect"], nativeKey?: string) => {
    const rect = snapped && snap ? snapCells(snap.template, snap.tree, store.manager.size())[cell!]! : nativeKey || view.maximized ? { x: 0, y: 0, width: area.width, height: area.height } : clampFloat({ ...view.rect, width: Math.max(MIN_VIEW.width, view.rect.width) }, { width: area.width, height: area.height }, MIN_VIEW.height);
    return <WindowOwnerContext.Provider value={record.id}><WindowFrame title={record.title} icon="message" tint={conversationWindowTint(record.id, store)} rect={rect} bounds={area} minWidth={MIN_VIEW.width} minHeight={MIN_VIEW.height}
      maximized={view.maximized} nativeKey={nativeKey} order={order} frameRef={frame} windowId={`conversation:${view.id}`} visible={!view.minimized} locked={locked} resizable={!snapped}
      frameProps={{ className: `dock-conversation-window${snapped ? " is-snapped" : ""}`, ...{ "data-conversation-view": view.id, "data-conversation-owner": view.documentId, "data-workbench-surface": view.pin === "none" ? "" : undefined, "data-dock-region": "float" }, style: snapped ? { position: "absolute" } : undefined }}
      onTitleDrag={event => { if (!nativeKey) dragConversation(event, store, { viewId: view.id }, zh); }}
      onRectChange={rect => store.setWindow(view.id, { rect })}
      onControl={action => { if (nativeKey) void globalThis.ompStudioChrome!.controlFloatWindow!({ key: nativeKey, action }); else control(action); }}
      onClose={() => store.close(view.id)} closeLabel={zh ? "关闭对话视图" : "Close conversation view"}
      titleContent={<HeaderSlot hosts={hosts} id={view.documentId} kind="title" fallback={record.title} />}
      titleExtra={view.pin !== "none" ? <span className="dock-pin-status"><Icon name={native ? "external" : "pin"} extra="sm" /></span> : null}
      maximizeButton={!nativeKey ? <WindowSnapButton manager={store.manager} window={windowRecord} locked={locked} onMaximize={() => control("maximize")} /> : undefined}
      controls={<><HeaderSlot hosts={hosts} id={view.documentId} kind="actions" /><WindowPinButton mode={view.pin} workspaceAvailable={!!record.ref.workspaceId} onChange={pin => store.setPin(view.id, pin)} /></>}>
      <div className="dock-group-body"><DocumentSlot view={view} hosts={hosts} /></div>
    </WindowFrame></WindowOwnerContext.Provider>;
  };
  if (native) return <NativeWindowHost id={`conversation:${store.demo ? "demo:" : ""}${view.id}`} title={record.title} rect={view.nativeRect}
    sourceRect={{ ...view.rect, x: bounds.x + view.rect.x, y: bounds.y + view.rect.y }} minimum={MIN_VIEW}
    minimized={view.minimized} maximized={view.maximized} topmost={view.pin === "topmost"}
    onFocus={() => store.activate(view.id)} onClose={() => store.close(view.id)}
    onRehome={() => store.setPin(view.id, "none")}
    onState={event => { store.setWindow(view.id, { nativeRect: event.rect, minimized: event.minimized, maximized: event.maximized }); }}
    onError={message => { console.error(message); store.setPin(view.id, "none"); }} focusEvent="omp:conversation-focus" acceptsFocus={event => (event as CustomEvent).detail === view.id}>
    {({ key, bounds }) => content(bounds, key)}
  </NativeWindowHost>;
  if (!conversationVisible(view, store.getSnapshot())) return null;
  if (snapped) return snapLayer ? createPortal(content({ x: 0, y: 0, width: snapLayer.clientWidth, height: snapLayer.clientHeight }), snapLayer) : null;
  return content(view.maximized ? store.geometry.canvas : bounds);
}
