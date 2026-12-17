import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { ClientBootstrap, StudioClient } from "@omp-studio/client-contract";
import type { BrowserElementReference } from "@omp-studio/studio-protocol";
import { useConversationDom } from "../conversationWorkspace/Context";
import { DockPanel, useBrowserPagesLayout, useDockEngine } from "../dock/DockContext";
import { useSurfaceChrome } from "../dock/SurfaceContext";
import { browserPagePanelId, type BrowserPagePanelId, type PanelDefinition, type PanelId } from "../dock/types";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import type { BrowserLinkIntent } from "./browserLinks";
import { planBrowserDockSync, type BrowserDockMemory } from "./browserDockSync";
import { browserHub, useBrowserSession, type BrowserSession, type BrowserSessionSnapshot } from "./browserSessions";
import { supportsNativeBrowser, useManagedBrowserAvailable } from "./BrowserPane";
import { splitAddress } from "./BrowserToolbar";
import { ManagedBrowserPane, useBrowserCopy } from "./ManagedBrowserPane";
import { useBrowserWatch } from "./useNativeBrowserObservation";

function useSessionSnapshots(sessions: readonly BrowserSession[]): readonly BrowserSessionSnapshot[] {
  const cache = useRef<readonly BrowserSessionSnapshot[]>([]);
  const subscribe = useCallback((listener: () => void) => {
    const off = sessions.map(session => session.nativeAvailable ? session.subscribeCached(listener) : session.subscribe(listener));
    return () => off.forEach(stop => stop());
  }, [sessions]);
  const read = useCallback(() => {
    const next = sessions.map(session => session.getSnapshot());
    if (next.length !== cache.current.length || next.some((value, index) => value !== cache.current[index])) cache.current = next;
    return cache.current;
  }, [sessions]);
  return useSyncExternalStore(subscribe, read);
}

/**
 * Every web page of the viewed chat as its own dock tab: keeps tabs in step with
 * the browser, describes them (title, site icon, state, close) and hosts each
 * page's pane. Message and terminal links for this chat open here as well.
 */
export function BrowserDockInstances({ client, sessionId, available, capabilities, remote, watching = false, onReferences }: {
  client?: StudioClient | undefined; sessionId: string | undefined; available: boolean; capabilities: ClientBootstrap["capabilityManifest"] | undefined; remote: boolean; watching?: boolean | undefined;
  onReferences: (references: BrowserElementReference[]) => void;
}) {
  const { preview } = usePreviewMode();
  const { resolvedLanguage } = useI18n();
  const copy = useBrowserCopy();
  const native = useManagedBrowserAvailable(available, capabilities);
  const { store, setBrowserPageDefinitions } = useDockEngine();
  const { window: conversationWindow } = useConversationDom();
  const pages = useBrowserPagesLayout();
  const scope = useSyncExternalStore(store.subscribe, () => store.getSnapshot().scope);
  const surfaceChrome = useSurfaceChrome();
  const nativeClient = supportsNativeBrowser(available, capabilities) ? client : undefined;
  const hub = native ? browserHub(preview, surfaceChrome?.managedBrowser ?? globalThis.ompStudioChrome?.managedBrowser, nativeClient) : null;
  const session = useMemo(() => hub && sessionId ? hub.session(sessionId) : null, [hub, sessionId]);
  // Only sync once the dock shows this chat's layout; a half-switched chat must not trade pages.
  const bound = !!session && scope.session === sessionId && !scope.draft;
  const ownSnap = useBrowserSession(bound ? session : null);
  // Keep watching while the Agent is running or any browser page exists, even when the sidebar is closed.
  useBrowserWatch(bound ? session : null, bound && (watching || (ownSnap.state?.pages.length ?? 0) > 0));
  useEffect(() => {
    if (bound && session && watching && !session.nativeAvailable) void session.read();
  }, [bound, session, watching]);
  const tabs = (Object.entries(pages.browserPages) as [BrowserPagePanelId, (typeof pages.browserPages)[string]][]).filter(([id]) => pages.placed.has(id));
  const sessionIds = [...new Set(tabs.map(([, descriptor]) => descriptor.sessionId))];
  const sessions = useMemo(() => hub ? sessionIds.map(id => hub.session(id)) : [], [hub, sessionIds.join("\n")]);
  useEffect(() => {
    if (!preview) return;
    for (const item of sessions) void item.read();
  }, [preview, sessions, resolvedLanguage]);
  const snapshots = useSessionSnapshots(sessions);

  const definitions = useMemo((): PanelDefinition[] => tabs.map(([id, descriptor]) => {
    const index = sessionIds.indexOf(descriptor.sessionId), snap = snapshots[index], owner = sessions[index];
    const page = snap?.state?.pages.find(item => item.id === descriptor.pageId);
    const title = !page ? descriptor.title || "Browser" : page.url === "about:blank" ? copy("新标签页", "New tab") : page.title && page.title !== page.url ? page.title : splitAddress(page.url).host || page.url;
    const state = page?.status === "loading" ? "busy" as const : page?.status === "error" || page?.status === "crashed" ? "error" as const : page?.status === "released" ? "muted" as const : undefined;
    const human = snap?.state?.control === "human";
    const isNativeTab = !!page?.descriptor && page.descriptor.transport !== "embedded";
    return {
      id, title, icon: "globe", initialHeight: 320, minHeight: 180, compactLabel: title.slice(0, 2), detail: page && page.url !== "about:blank" ? `${title}\n${page.url}` : title,
      glyph: { image: page?.favicon, state, label: state === "busy" ? copy("正在加载", "Loading") : state === "error" ? copy("加载失败", "Failed to load") : state === "muted" ? copy("未加载", "Not loaded") : undefined },
      ...(isNativeTab ? { close: {
        run: () => store.dispatch({ type: "hide", panels: [id] }),
        label: copy(`隐藏 ${title}`, `Hide ${title}`),
        tip: copy("隐藏浏览器视图（保留 Agent 标签，可随时重开）", "Hide browser view (keeps the Agent tab open to reopen anytime)"),
        pending: false,
      } } : owner ? { close: {
        run: () => void owner.closePage(descriptor.pageId), label: copy(`关闭 ${title}`, `Close ${title}`),
        tip: human || !snap?.state?.pages.length ? copy("关闭网页", "Close page") : copy("关闭网页（等 Agent 当前一步做完）", "Close page (after the Agent's current step)"),
        pending: !!snap?.closing.includes(descriptor.pageId), pendingTip: copy("等 Agent 当前一步做完后关闭", "Closes after the Agent's current step"),
      } } : {}),
    };
  }), [tabs.map(([id]) => id).join("\n"), snapshots, sessions, copy, store]);
  useLayoutEffect(() => { setBrowserPageDefinitions(definitions); }, [definitions, setBrowserPageDefinitions]);
  useLayoutEffect(() => () => setBrowserPageDefinitions([]), [setBrowserPageDefinitions]);

  const memories = useRef(new Map<string, BrowserDockMemory>());
  const selecting = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!session || !bound) return;
    let running = false;
    let disposed = false;
    const run = () => {
      // The dock switches synchronously, before React tears down the old listener.
      const current = store.getSnapshot().scope;
      if (disposed || running || current.draft || current.session !== session.id) return;
      running = true;
      try {
        // Each pass settles membership first, then focus; four passes is more than any change needs.
        for (let pass = 0; pass < 4; pass++) {
          const state = session.getSnapshot().state;
          if (!state) return;
          const plan = planBrowserDockSync({ layout: store.getSnapshot().layout, sessionId: session.id, state, memory: memories.current.get(session.id), selecting: selecting.current });
          memories.current.delete(session.id);
          memories.current.set(session.id, plan.memory);
          if (memories.current.size > 32) {
            const oldest = memories.current.keys().next().value;
            if (oldest !== undefined && oldest !== session.id) memories.current.delete(oldest);
          }
          if (plan.select) {
            const pageId = plan.select;
            selecting.current = pageId;
            void session.select(pageId).finally(() => {
              if (selecting.current === pageId) {
                selecting.current = undefined;
                run();
              }
            });
          }
          if (!plan.actions.length) break;
          for (const action of plan.actions) store.dispatch(action);
        }
      } finally { running = false; }
    };
    const offStore = store.subscribe(run), offSession = session.subscribe(run);
    run();
    return () => { disposed = true; offStore(); offSession(); };
  }, [store, session, bound]);

  // A pinned page from another chat leaves once that chat confirms the page is gone.
  useEffect(() => {
    const gone = tabs.filter(([, descriptor]) => descriptor.sessionId !== sessionId).filter(([, descriptor]) => {
      const state = snapshots[sessionIds.indexOf(descriptor.sessionId)]?.state;
      return state && !state.pages.some(page => page.id === descriptor.pageId);
    }).map(([id]) => id);
    if (gone.length) store.dispatch({ type: "browser-page-close", panels: gone });
  }, [snapshots]);

  useEffect(() => {
    if (remote || !session || !bound) return;
    let listening = true;
    const openingLinks = new Set<string>();
    const current = () => listening && store.getSnapshot().scope.session === session.id;
    const revealPage = (pageId: string) => {
      if (!current()) return;
      const page = session.getSnapshot().state?.pages.find(value => value.id === pageId);
      if (!page) return;
      const panel = browserPagePanelId(session.id, pageId);
      store.dispatch({ type: "browser-page-open", panel, descriptor: { sessionId: session.id, pageId, title: page.title || page.url }, reveal: true });
      store.dispatch({ type: "browser-page-focus", panel });
    };
    const open = (event: Event) => {
      const detail = (event as CustomEvent<BrowserLinkIntent>).detail;
      if (detail.handled || detail.sessionId !== undefined && detail.sessionId !== session.id || detail.preview !== undefined && detail.preview !== preview) return;
      detail.handled = true;
      const linkKey = detail.reuse ? detail.reuseKey ?? detail.url : undefined;
      if (linkKey && openingLinks.has(linkKey)) return;
      const existing = linkKey ? session.linkedPage(detail.url, linkKey) : undefined;
      if (existing) {
        const pending = session.getSnapshot().pendingLink;
        if (pending && (pending.url === detail.url || pending.reuseKey === linkKey)) session.setPendingLink(null);
        void session.select(existing.id); revealPage(existing.id); return;
      }
      const later = () => {
        if (!current()) return;
        session.setPendingLink({ id: crypto.randomUUID(), url: detail.url, reuseKey: linkKey });
        store.dispatch({ type: "open", panel: "browser" });
      };
      const state = session.getSnapshot().state;
      // Opening directly needs the user in control, unless this is the chat's first page.
      if (state && (session.nativeAvailable || state.control === "human" || !state.pages.length)) {
        if (linkKey) openingLinks.add(linkKey);
        void session.create(detail.url, { linkKey }).then(result => {
          if (!result) later();
          else if (detail.reuse && result.activePageId) revealPage(result.activePageId);
        }).finally(() => { if (linkKey) openingLinks.delete(linkKey); });
      } else later();
    };
    conversationWindow.addEventListener("omp:browser-link", open);
    return () => { listening = false; conversationWindow.removeEventListener("omp:browser-link", open); };
  }, [conversationWindow, remote, session, bound, store, preview]);

  const webMcp = available && capabilities?.capabilities.some(item => item.id === "browser.webmcp.list" && item.grade !== "unavailable");
  return <>{tabs.map(([id, descriptor]) => {
    const foreign = !bound || descriptor.sessionId !== sessionId;
    return <DockPanel key={id} id={id as PanelId}>{visibility =>
      <ManagedBrowserPane nativeClient={nativeClient} client={webMcp && !foreign ? client : undefined}
        sessionId={descriptor.sessionId} pageId={descriptor.pageId} visible={visibility.visible} width={visibility.width}
        foreign={foreign} onReferences={onReferences}
        onActivate={() => { if (store.getSnapshot().layout.lastBrowserPage !== id) store.dispatch({ type: "browser-page-focus", panel: id }); }} />}
    </DockPanel>;
  })}</>;
}
