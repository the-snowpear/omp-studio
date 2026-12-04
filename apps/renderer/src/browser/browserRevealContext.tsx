import { createContext, useCallback, useContext, useMemo, type ReactNode } from "react";
import type { ClientBootstrap, StudioClient } from "@omp-studio/client-contract";
import { useConversationDom } from "../conversationWorkspace/Context";
import { useDock } from "../dock/DockContext";
import { browserRevealTarget, locatePanel } from "../dock/model";
import { browserPagePanelId, type BrowserPagePanelId, type DockLayout } from "../dock/types";
import { useChatBrowser } from "./ManagedBrowserPane";
import { supportsNativeBrowser, useManagedBrowserAvailable } from "./BrowserPane";

export interface BrowserRevealState {
  readonly pageCount: number;
  readonly activeTitle: string | undefined;
  readonly activeUrl: string | undefined;
  readonly agentActive: boolean;
  readonly visible: boolean;
  open(): void;
}

const BrowserRevealContext = createContext<BrowserRevealState | null>(null);

export function BrowserRevealProvider({ value, children }: { value: BrowserRevealState | null; children: ReactNode }) {
  return <BrowserRevealContext.Provider value={value}>{children}</BrowserRevealContext.Provider>;
}

export const useBrowserReveal = (): BrowserRevealState | null => useContext(BrowserRevealContext);

/** Tells any paused same-page observation for this chat/page to resume live frames when reopened. */
export function resumeNativeBrowserObservation(view: Window, sessionId: string, pageId?: string): void {
  view.dispatchEvent(new CustomEvent("omp:browser-resume", { detail: { sessionId, pageId } }));
}

/** True only when the page tab is actually visible on screen (region visible, group showing it, not minimized/collapsed). */
export function isBrowserPageVisibleInLayout(layout: DockLayout, panel: BrowserPagePanelId): boolean {
  const location = locatePanel(layout, panel);
  if (!location) return false;
  if (location.region === "left") return layout.left.visible && !layout.cards[panel]?.collapsed;
  if (location.region === "rail") return layout.rail.mode !== "hidden" && !layout.cards[panel]?.collapsed;
  if (location.region === "right") {
    if (!layout.right.visible) return false;
    return layout.right.groups.some(group => group.id === location.groupId && group.active === panel);
  }
  if (location.region === "bottom") {
    if (!layout.bottom.visible || !layout.bottom.expanded) return false;
    return layout.bottom.groups.some(group => group.id === location.groupId && group.active === panel);
  }
  return layout.floats.some(group => group.id === location.groupId && !group.minimized && group.active === panel);
}

/** Shared live browser presence + one-click reopen action for the topbar and conversation tool cards. */
export function useLiveBrowserReopen(options: {
  client?: StudioClient | undefined;
  sessionId: string | undefined;
  available: boolean;
  capabilities: ClientBootstrap["capabilityManifest"] | undefined;
  agentBusy: boolean;
}): BrowserRevealState {
  const { layout, store } = useDock();
  const { window: conversationWindow } = useConversationDom();
  const managed = useManagedBrowserAvailable(options.available, options.capabilities);
  const nativeClient = supportsNativeBrowser(options.available, options.capabilities) ? options.client : undefined;
  const { session, snap } = useChatBrowser(managed ? options.sessionId : undefined, nativeClient);
  const pages = snap.state?.pages ?? [];
  const activePage = pages.find(page => page.id === snap.state?.activePageId) ?? pages[0];
  const visible = !!session && pages.some(page => isBrowserPageVisibleInLayout(layout, browserPagePanelId(session.id, page.id)));
  const agentActive = pages.length > 0 && (
    options.agentBusy ||
    snap.busy.length > 0 ||
    pages.some(page => page.status === "loading") ||
    snap.state?.control === "agent"
  );
  const open = useCallback(() => {
    const current = session?.getSnapshot().state;
    const targetPage = current?.pages.find(page => page.id === current.activePageId) ?? current?.pages[0];
    if (session && targetPage) {
      const panel = browserPagePanelId(session.id, targetPage.id);
      store.dispatch({
        type: "browser-page-open",
        panel,
        descriptor: { sessionId: session.id, pageId: targetPage.id, ...(targetPage.title ? { title: targetPage.title } : {}) },
        reveal: true,
      });
      store.dispatch({ type: "browser-page-focus", panel });
      resumeNativeBrowserObservation(conversationWindow, session.id, targetPage.id);
      return;
    }
    const target = browserRevealTarget(store.getSnapshot().layout, options.sessionId);
    store.dispatch({ type: "open", panel: target });
    if (options.sessionId) resumeNativeBrowserObservation(conversationWindow, options.sessionId);
  }, [session, store, conversationWindow, options.sessionId]);
  return useMemo<BrowserRevealState>(() => ({
    pageCount: pages.length,
    activeTitle: activePage?.title || undefined,
    activeUrl: activePage?.url || undefined,
    agentActive,
    visible,
    open,
  }), [pages.length, activePage?.title, activePage?.url, agentActive, visible, open]);
}
