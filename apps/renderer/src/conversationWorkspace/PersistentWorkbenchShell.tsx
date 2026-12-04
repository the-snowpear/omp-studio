import { createContext, useContext, useRef, useSyncExternalStore, type ReactNode, type RefObject } from "react";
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
  binding: WorkbenchShellBinding | null;
  railAvatarRef: RefObject<HTMLElement | null>;
  footerAvatarRef: RefObject<HTMLElement | null>;
  footerRef: RefObject<HTMLElement | null>;
  toggleRail: () => void;
} | null>(null);

/** Subscribing here updates chrome without sending shell publications back through document renders. */
export function WorkspaceShellProvider({ store, preview, children }: { store: ConversationWorkspaceStore; preview: boolean; children: ReactNode }) {
  const binding = useSyncExternalStore(store.shellBridge.subscribe, store.shellBridge.getSnapshot);
  const { settings } = useAppSettings();
  const { profile } = useOperatorProfile();
  const railAvatarRef = useRef<HTMLElement>(null);
  const footerAvatarRef = useRef<HTMLElement>(null);
  const footerRef = useRef<HTMLElement>(null);
  const identity = useIdentityFlight({ collapsed: binding?.nav.collapsed ?? false, profile, railAvatarRef, footerAvatarRef, footerRef });
  const toggleRail = () => {
    if (!binding) return;
    identity.begin(!binding.nav.collapsed);
    binding.nav.onToggleCollapsed();
  };
  return <BackgroundProvider key={preview ? "background-preview" : "background-real"} preview={preview} theme={binding?.theme ?? settings.theme}>
    <Context.Provider value={{ binding, railAvatarRef, footerAvatarRef, footerRef, toggleRail }}>
      {children}
      {identity.ghost}
    </Context.Provider>
  </BackgroundProvider>;
}

function ActiveShellContext({ binding, children }: { binding: WorkbenchShellBinding; children: ReactNode }) {
  return <ConversationViewContext.Provider value={binding.viewContext}><SurfaceProvider document={document}>
    <ExecutionTargetScope id={binding.executionTargetId} memoryKey={binding.documentId} onSelect={binding.onSelectTarget}>
      <DockEngineBridge engine={binding.dockEngine}><DockMetersBridge value={binding.dockMeters}>
        <SessionReferencesProvider {...binding.sessionReferences}>{children}</SessionReferencesProvider>
      </DockMetersBridge></DockEngineBridge>
    </ExecutionTargetScope>
  </SurfaceProvider></ConversationViewContext.Provider>;
}

/** Slot wrappers and their DOM retain identity when the active document changes. */
export function WorkbenchShellRegion({ region }: { region: "background" | "title" | "navigation" | "sidebar" }) {
  const { binding, railAvatarRef, footerAvatarRef, footerRef, toggleRail } = useContext(Context)!;
  return <div className={`cw-shared-content cw-shared-${region}`} data-conversation-owner={binding?.documentId}>
    {binding ? <ActiveShellContext binding={binding}>
      {region === "background" ? <AppBackgroundLayer route={binding.route} theme={binding.theme} /> : null}
      {region === "title" ? <Titlebar {...binding.titlebar} /> : null}
      {region === "navigation" ? <AppNavRail {...binding.nav} avatarRef={railAvatarRef} onToggleCollapsed={toggleRail} /> : null}
      {region === "sidebar" ? <AppSidebar {...binding.sidebar} renderFilesPanels={false} avatarRef={footerAvatarRef} footerBoxRef={footerRef} /> : null}
    </ActiveShellContext> : null}
  </div>;
}
