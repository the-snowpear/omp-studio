import { createContext, useCallback, useContext, useMemo, useRef, useSyncExternalStore, type ReactNode, type RefObject } from "react";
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

/** Slot wrappers and their DOM retain identity when the active document changes. */
export function WorkbenchShellRegion({ region }: { region: "background" | "title" | "navigation" | "sidebar" }) {
  const shell = useContext(Context);
  if (!shell) throw new Error("WorkspaceShellProvider is required");
  const { store, railAvatarRef, footerAvatarRef, footerRef, toggleRail } = shell;
  const binding = useSyncExternalStore(store.shellBridge.subscribe, () => store.shellBridge.getRegionSnapshot(region));
  return <div className={`cw-shared-content cw-shared-${region}`} data-conversation-owner={binding?.documentId}>
    {binding && region === "background" ? <AppBackgroundLayer route={binding.route} theme={binding.theme} /> : null}
    {binding && region !== "background" ? <ActiveShellContext binding={binding}>
      {region === "title" ? <Titlebar {...binding.titlebar} /> : null}
      {region === "navigation" ? <AppNavRail {...binding.nav} avatarRef={railAvatarRef} onToggleCollapsed={toggleRail} /> : null}
      {region === "sidebar" ? <AppSidebar {...binding.sidebar} renderFilesPanels={false} avatarRef={footerAvatarRef} footerBoxRef={footerRef} /> : null}
    </ActiveShellContext> : null}
  </div>;
}
