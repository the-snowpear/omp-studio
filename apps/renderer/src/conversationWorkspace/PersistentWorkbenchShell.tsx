import { createContext, memo, useCallback, useContext, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { sessionSwitchPerformance } from "../sessionSwitchPerformance";
import { AppBackgroundLayer } from "../background/AppBackgroundLayer";
import { BackgroundProvider } from "../background/BackgroundProvider";
import { SessionReferencesProvider } from "../composer/SessionReferences";
import { DockEngineBridge } from "../dock/DockContext";
import { DockMetersBridge } from "../dock/panelMeters";
import { SurfaceProvider } from "../dock/SurfaceContext";
import { AppNavRail } from "../NavRail";
import { useAppSettings } from "../settings/appSettings";
import { useOperatorProfile } from "../settings/operatorProfile";
import { AppSidebar } from "../sidebar/AppSidebar";
import { useIdentityFlight } from "../useIdentityFlight";
import { Titlebar } from "../workbench/Titlebar";
import { ExecutionTargetScope } from "../workspaces/ExecutionTargets";
import { ConversationViewContext } from "./Context";
import type { ConversationWorkspaceStore } from "./store";
import type { WorkbenchShellBinding } from "./shellBridge";
import { useDirectoryOwner } from "./useDirectory";

const Context = createContext<{
  store: ConversationWorkspaceStore;
  railAvatarRef: RefObject<HTMLElement | null>;
  footerAvatarRef: RefObject<HTMLElement | null>;
  footerRef: RefObject<HTMLElement | null>;
  toggleRail: () => void;
} | null>(null);

/** Subscribes only to theme so shell chrome updates do not re-render BackgroundProvider. */
function WorkspaceBackgroundProvider({ store, preview, children }: { store: ConversationWorkspaceStore; preview: boolean; children: ReactNode }) {
  const { settings } = useAppSettings();
  const theme = useSyncExternalStore(
    store.shellBridge.subscribe,
    () => store.shellBridge.getSnapshot()?.theme ?? settings.theme,
  );
  return <BackgroundProvider preview={preview} theme={theme}>{children}</BackgroundProvider>;
}

/** Subscribing here updates chrome without sending shell publications back through document renders. */
export function WorkspaceShellProvider({ store, preview, children }: { store: ConversationWorkspaceStore; preview: boolean; children: ReactNode }) {
  useDirectoryOwner(true, store);
  const collapsed = useSyncExternalStore(store.shellBridge.subscribe, () => store.shellBridge.getSnapshot()?.nav.collapsed ?? false);
  const { profile } = useOperatorProfile();
  const railAvatarRef = useRef<HTMLElement>(null);
  const footerAvatarRef = useRef<HTMLElement>(null);
  const footerRef = useRef<HTMLElement>(null);
  const identity = useIdentityFlight({ collapsed, profile, railAvatarRef, footerAvatarRef, footerRef });
  const toggleRail = useCallback(() => {
    const binding = store.shellBridge.getSnapshot();
    if (!binding) return;
    identity.begin(!binding.nav.collapsed);
    binding.nav.onToggleCollapsed();
  }, [identity.begin, store]);
  const shell = useMemo(() => ({ store, railAvatarRef, footerAvatarRef, footerRef, toggleRail }), [store, toggleRail]);
  return <WorkspaceBackgroundProvider store={store} preview={preview}>
    <Context.Provider value={shell}>
      {children}
      {identity.ghost}
    </Context.Provider>
  </WorkspaceBackgroundProvider>;
}

function ActiveShellContext({ binding, children }: { binding: WorkbenchShellBinding; children: ReactNode }) {
  return <ConversationViewContext.Provider value={binding.viewContext}><SurfaceProvider document={document}>
    <ExecutionTargetScope id={binding.executionTargetId} memoryKey={binding.viewContext.memoryKey ?? binding.documentId} onSelect={binding.onSelectTarget}>
      <DockEngineBridge engine={binding.dockEngine}><DockMetersBridge value={binding.dockMeters}>
        <SessionReferencesProvider {...binding.sessionReferences}>{children}</SessionReferencesProvider>
      </DockMetersBridge></DockEngineBridge>
    </ExecutionTargetScope>
  </SurfaceProvider></ConversationViewContext.Provider>;
}

const Navigation = memo(function Navigation() {
  const { store, railAvatarRef, toggleRail } = useContext(Context)!;
  const nav = useSyncExternalStore(store.shellBridge.subscribe, store.shellBridge.getNavigation);
  return nav && <AppNavRail {...nav} avatarRef={railAvatarRef} onToggleCollapsed={toggleRail} />;
});

const Background = memo(function Background() {
  const { store } = useContext(Context)!;
  const props = useSyncExternalStore(store.shellBridge.subscribe, store.shellBridge.getBackground);
  return props && <AppBackgroundLayer {...props} />;
});

const DocumentChrome = memo(function DocumentChrome({ region }: { region: "title" | "sidebar" }) {
  const { store, footerAvatarRef, footerRef } = useContext(Context)!;
  const binding = useSyncExternalStore(store.shellBridge.subscribe, () => store.shellBridge.getRegionSnapshot(region));
  const directory = useSyncExternalStore(store.subscribeDirectory, store.getDirectory);
  useLayoutEffect(() => {
    if (region !== "sidebar" || !binding?.documentId) return;
    const frame = requestAnimationFrame(() => sessionSwitchPerformance.mark("switch.highlightPaint"));
    return () => cancelAnimationFrame(frame);
  }, [region, binding?.documentId]);
  return binding && <ActiveShellContext binding={binding}>
    {region === "title" ? <Titlebar {...binding.titlebar} /> : <AppSidebar {...binding.sidebar} directory={directory} renderFilesPanels={false} avatarRef={footerAvatarRef} footerBoxRef={footerRef} />}
  </ActiveShellContext>;
});

/** Ownership is used by document-scoped DOM lookups, even for shared chrome. */
export function WorkbenchShellRegion({ region }: { region: "background" | "title" | "navigation" | "sidebar" }) {
  const shell = useContext(Context);
  if (!shell) throw new Error("WorkspaceShellProvider is required");
  const { shellBridge } = shell.store;
  const owner = useSyncExternalStore(shellBridge.subscribe, shellBridge.getOwner);
  return <div className={`cw-shared-content cw-shared-${region}`} data-conversation-owner={owner}>
    {region === "navigation" ? <Navigation /> : region === "background" ? <Background /> : <DocumentChrome region={region} />}
  </div>;
}
