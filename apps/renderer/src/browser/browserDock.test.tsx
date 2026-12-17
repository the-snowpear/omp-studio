import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ClientBootstrap, StudioClient } from "@omp-studio/client-contract";
import type { ManagedBrowserApi, ManagedBrowserCommand, ManagedBrowserEvent, ManagedBrowserPage, ManagedBrowserState } from "@omp-studio/studio-protocol";
import { DockProvider } from "../dock/DockContext";
import { DockGroupRegion } from "../dock/DockRegions";
import { DockStore } from "../dock/store";
import { I18nProvider } from "../i18n";
import { WORKBENCH_PANELS } from "../panels/registry";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { BrowserDockInstances } from "./BrowserDockInstances";
import { BrowserRevealProvider, isBrowserPageVisibleInLayout } from "./browserRevealContext";
import { routeBrowserLink } from "./browserLinks";
import { browserPagePanelId } from "../dock/types";
import { ToolBody } from "../conversation/ToolBody";

const ICON = "data:image/png;base64,iVBORw0KGgo=";
const page = (id: string, patch: Partial<ManagedBrowserPage> = {}): ManagedBrowserPage => ({ id, sessionId: "chat", spaceId: "shared", title: id, url: `https://example.test/${id}`, status: "ready", canGoBack: false, canGoForward: false, zoom: 1, devtools: false, ...patch });

/** A desktop browser double: holds state, answers commands, emits state events. */
function fakeBrowser(initial: ManagedBrowserState) {
  let state = initial;
  const listeners = new Set<(event: ManagedBrowserEvent) => void>();
  const commands: ManagedBrowserCommand[] = [];
  let release: (() => void) | undefined;
  const emit = () => listeners.forEach(listener => listener({ kind: "state", state }));
  const api: ManagedBrowserApi = {
    available: async () => true,
    read: async () => state,
    present: async () => undefined,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    execute: async command => {
      commands.push(command);
      if (command.action === "close-handoff") {
        await new Promise<void>(resolve => { release = resolve; });
        if (command.pageId === "stuck") throw new Error("The Agent did not hand over control in time.");
        state = { ...state, pages: state.pages.filter(item => item.id !== command.pageId) };
        emit();
      }
      if (command.action === "create") { state = { ...state, pages: [...state.pages, page("opened", { url: command.url, opener: { source: "human" } })], activePageId: "opened" }; emit(); }
      return state;
    },
  };
  return { api, commands, finish: () => act(() => release?.()), set: (next: ManagedBrowserState) => { state = next; act(emit); } };
}

afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

function mount(browser: ReturnType<typeof fakeBrowser>) {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  vi.stubGlobal("ompStudioChrome", { managedBrowser: browser.api });
  const store = new DockStore(null);
  store.switchScope({ target: "local", project: "project", session: "chat" }, false);
  store.dispatch({ type: "region", region: "right", visible: true });
  render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled><DockProvider definitions={WORKBENCH_PANELS} store={store}>
    <DockGroupRegion region="right" visible />
    <BrowserDockInstances sessionId="chat" available={false} capabilities={undefined} remote={false} onReferences={() => {}} />
  </DockProvider></PreviewModeProvider></I18nProvider>);
  return store;
}

it("shows each page as a dock tab and closes it through the Agent handoff", async () => {
  const browser = fakeBrowser({ sessionId: "chat", pages: [page("docs", { title: "Docs", favicon: ICON }), page("stuck", { title: "Stuck" })], activePageId: "docs", spaces: [{ id: "shared", name: "Shared" }], control: "agent", connection: "connected", settings: { maxTabs: 16, downloadDirectory: "", askDownloadLocation: false }, downloads: [], permissions: [] });
  mount(browser);
  const docs = await screen.findByRole("tab", { name: /Docs/ });
  expect(docs.querySelector("img")?.getAttribute("src")).toBe(ICON);
  expect(screen.getByRole("tab", { name: /Stuck/ })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "关闭 Docs" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "关闭 Docs" }).getAttribute("aria-disabled")).toBe("true"));
  expect(browser.commands.at(-1)).toMatchObject({ action: "close-handoff", pageId: "docs" });
  browser.finish();
  await waitFor(() => expect(screen.queryByRole("tab", { name: /Docs/ })).toBeNull());

  fireEvent.click(screen.getByRole("button", { name: "关闭 Stuck" }));
  await waitFor(() => expect(browser.commands.at(-1)).toMatchObject({ action: "close-handoff", pageId: "stuck" }));
  browser.finish();
  await waitFor(() => expect(screen.getByRole("button", { name: "关闭 Stuck" }).getAttribute("aria-disabled")).toBeNull());
  expect(screen.getByRole("tab", { name: /Stuck/ })).toBeTruthy();
});

it("opens local links from the chat as a new page tab when the user may open pages", async () => {
  const browser = fakeBrowser({ sessionId: "chat", pages: [], activePageId: null, spaces: [{ id: "shared", name: "Shared" }], control: "agent", connection: "connected", settings: { maxTabs: 16, downloadDirectory: "", askDownloadLocation: false }, downloads: [], permissions: [] });
  const store = mount(browser);
  // The chat browser answers links once the desktop reports it is available.
  await waitFor(() => expect(routeBrowserLink("http://localhost:5173/")).toBe(true));
  await waitFor(() => expect(browser.commands.at(-1)).toMatchObject({ action: "create", url: "http://localhost:5173/" }));
  await waitFor(() => expect(store.getSnapshot().layout.right.groups[0]!.active).toMatch(/^browser-page:/));
});

it("focuses an Agent service page without duplicating it, even after SPA navigation", async () => {
  const initial: ManagedBrowserState = { sessionId: "chat", pages: [page("dev", { url: "http://localhost:5173/" })], activePageId: "dev", spaces: [{ id: "shared", name: "Shared" }], control: "agent", connection: "connected", settings: { maxTabs: 16, downloadDirectory: "", askDownloadLocation: false }, downloads: [], permissions: [] };
  const browser = fakeBrowser(initial);
  const store = mount(browser);
  await screen.findByRole("tab", { name: "dev" });
  act(() => store.dispatch({ type: "region", region: "right", visible: false }));
  act(() => { expect(routeBrowserLink("http://localhost:5173/", true, { reuse: true, reuseKey: "service-instance", sessionId: "chat", preview: false })).toBe(true); });
  await waitFor(() => expect(browser.commands.some(command => command.action === "select" && command.pageId === "dev")).toBe(true));
  expect(store.getSnapshot().layout.right.visible).toBe(true);
  browser.set({ ...initial, pages: [page("dev", { url: "http://localhost:5173/settings" })] });
  act(() => { expect(routeBrowserLink("http://localhost:5173/", true, { reuse: true, reuseKey: "service-instance", sessionId: "chat", preview: false })).toBe(true); });
  expect(browser.commands.filter(command => command.action === "create")).toHaveLength(0);
  expect(browser.commands.filter(command => command.action === "select").at(-1)).toMatchObject({ pageId: "dev" });
  expect(browser.commands.some(command => command.action === "take")).toBe(false);
});

it("hides a native Agent tab on close without killing it, and reopens it via BrowserRevealProvider from EvalBody", async () => {
  const nativeDescriptor = {
    id: "native-1",
    generation: "native-1",
    targetId: "target-1",
    sessionId: "chat",
    ownerSessionId: "owner-1",
    ownership: "owned" as const,
    engine: "chromium" as const,
    transport: "frames" as const,
    capabilities: { observe: true, control: true, nativeViewer: false, history: true, console: true, network: true, downloads: true, webmcp: true, pdf: true, cdp: true, tracing: true, zoom: false, find: false, pick: false, devtools: false, settings: false, reasons: {} },
    name: "agent-tab",
    title: "Pelican SVG",
    url: "file:///C:/Playground/pelican.html",
    kind: "spawned",
    busy: false,
    frozen: false,
    observable: true,
  };
  const browser = fakeBrowser({
    sessionId: "chat",
    pages: [page("native-1", { title: "Pelican SVG", url: nativeDescriptor.url, descriptor: nativeDescriptor })],
    activePageId: "native-1",
    spaces: [{ id: "shared", name: "Shared" }],
    control: "agent",
    connection: "connected",
    settings: { maxTabs: 16, downloadDirectory: "", askDownloadLocation: false },
    downloads: [],
    permissions: [],
  });
  const store = mount(browser);
  const panel = browserPagePanelId("chat", "native-1");
  await screen.findByRole("tab", { name: /Pelican SVG/ });
  expect(isBrowserPageVisibleInLayout(store.getSnapshot().layout, panel)).toBe(true);

  // Clicking × on a native Agent tab hides the panel instead of closing/killing the Agent's tab.
  fireEvent.click(screen.getByRole("button", { name: "隐藏 Pelican SVG" }));
  await waitFor(() => expect(isBrowserPageVisibleInLayout(store.getSnapshot().layout, panel)).toBe(false));
  expect(browser.commands.some(command => command.action === "close-handoff")).toBe(false);
  expect(store.getSnapshot().layout.hidden[panel]).toBeDefined();

  // Reopening from EvalBody via BrowserRevealProvider brings the hidden tab and right sidebar back.
  const reopen = () => {
    store.dispatch({ type: "browser-page-open", panel, descriptor: { sessionId: "chat", pageId: "native-1", title: "Pelican SVG" }, reveal: true });
    store.dispatch({ type: "browser-page-focus", panel });
  };
  render(
    <I18nProvider forcedLanguage="zh">
      <BrowserRevealProvider value={{ pageCount: 1, activeTitle: "Pelican SVG", activeUrl: nativeDescriptor.url, agentActive: true, visible: false, open: reopen }}>
        <ToolBody tool={{ toolCallId: "eval-browser", toolName: "eval", status: "running", result: { type: "toolResult", toolName: "eval", toolCallId: "eval-browser", isError: false, data: { cells: [{ code: "await browser.open('file:///C:/Playground/pelican.html')" }] } } }} />
      </BrowserRevealProvider>
    </I18nProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "打开实时浏览器" }));
  await waitFor(() => expect(isBrowserPageVisibleInLayout(store.getSnapshot().layout, panel)).toBe(true));
  expect(store.getSnapshot().layout.right.visible).toBe(true);
});

it("does not route another conversation or preview service into the real browser", async () => {
  const browser = fakeBrowser({ sessionId: "chat", pages: [page("dev")], activePageId: "dev", spaces: [{ id: "shared", name: "Shared" }], control: "human", connection: "connected", settings: { maxTabs: 16, downloadDirectory: "", askDownloadLocation: false }, downloads: [], permissions: [] });
  mount(browser);
  await screen.findByRole("tab", { name: "dev" });
  const count = browser.commands.length;
  expect(routeBrowserLink("http://localhost:5173/", true, { reuse: true, sessionId: "other", preview: false })).toBe(false);
  expect(routeBrowserLink("http://localhost:5173/", true, { reuse: true, sessionId: "chat", preview: true })).toBe(false);
  expect(browser.commands).toHaveLength(count);
});

it("finds the page an Agent is already debugging under the service base URL", async () => {
  const browser = fakeBrowser({ sessionId: "chat", pages: [page("dev", { url: "http://localhost:5173/app/settings" })], activePageId: "dev", spaces: [{ id: "shared", name: "Shared" }], control: "agent", connection: "connected", settings: { maxTabs: 16, downloadDirectory: "", askDownloadLocation: false }, downloads: [], permissions: [] });
  mount(browser);
  await screen.findByRole("tab", { name: "dev" });
  act(() => { expect(routeBrowserLink("http://localhost:5173/app/", true, { reuse: true, reuseKey: "agent-server", sessionId: "chat", preview: false })).toBe(true); });
  await waitFor(() => expect(browser.commands.some(command => command.action === "select" && command.pageId === "dev")).toBe(true));
  expect(browser.commands.some(command => command.action === "create" || command.action === "take")).toBe(false);
});

it("restores a pinned native tab from A without querying A through B's Runtime", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const scope = { target: "local", project: "project", session: "A" };
  const panel = browserPagePanelId("A", "docs");
  const store = new DockStore(localStorage);
  store.switchScope(scope, false);
  store.dispatch({ type: "browser-page-open", panel, descriptor: { sessionId: "A", pageId: "docs", title: "Docs" }, reveal: true });
  store.dispatch({ type: "move", panels: [panel], target: { region: "float" } });
  store.setPin(store.getSnapshot().layout.floats[0]!.id, "application");
  store.flush();
  store.dispose();
  const restored = new DockStore(localStorage);
  restored.switchScope({ ...scope, session: "B" }, false);
  const command = vi.fn(async () => ({ requestId: "tabs" }));
  const client = { command, getState: () => ({ commands: { tabs: { status: "completed", result: { result: { tabs: [] } } } } }) } as unknown as StudioClient;
  const capabilities = { capabilities: [{ id: "browser.native.open", grade: "available" }] } as unknown as ClientBootstrap["capabilityManifest"];
  const view = render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled>
    <DockProvider definitions={WORKBENCH_PANELS} store={restored}>
      <BrowserDockInstances client={client} sessionId="B" available capabilities={capabilities} remote={false} onReferences={() => {}} />
    </DockProvider>
  </PreviewModeProvider></I18nProvider>);
  try {
    await act(async () => {});
    expect(command.mock.calls).toEqual([["browser.tabs.get", { sessionId: "B" }]]);
    expect(restored.getSnapshot().layout.browserPages[panel]?.sessionId).toBe("A");
  } finally { view.unmount(); restored.dispose(); }
});

it("does not copy A's browser pages into B while the dock switches ahead of React", async () => {
  const browser = fakeBrowser({ sessionId: "chat", pages: [page("docs", { title: "Docs" })], activePageId: "docs",
    spaces: [], control: "agent", connection: "connected", settings: { maxTabs: 16, downloadDirectory: "", askDownloadLocation: false },
    downloads: [], permissions: [] });
  const store = mount(browser);
  await screen.findByRole("tab", { name: /Docs/ });
  act(() => store.switchScope({ target: "local", project: "project", session: "B" }, false));
  expect(store.getSnapshot().layout.browserPages[browserPagePanelId("chat", "docs")]).toBeUndefined();
});
