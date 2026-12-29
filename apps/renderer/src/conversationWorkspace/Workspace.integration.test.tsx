import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { isInaccessible } from "@testing-library/dom";
import { useLayoutEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHAT_WORKSPACE_ID, type ClientContextScope, type ClientTransport, type EventCursor, type QueryInput, type SessionId } from "@omp-studio/client-contract";
import type { RemoteApi, RemoteConnectionStatus, RemoteInventory } from "../../../desktop/src/remote/shared";
import { StudioClientImpl } from "@omp-studio/client";
import { contractFixtures } from "@omp-studio/testkit";
import { App } from "../App";
import { __resetAppSettingsForTests, updateAppSettings } from "../settings/appSettings";
import { STARTUP_NOTICE_ID, STARTUP_NOTICE_STORAGE_KEY } from "../settings/startupNotice";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { PREVIEW_PROJECTS } from "../preview/fixtures";
import { TerminalSessionsProvider, useTerminalStore, type TerminalSessions } from "../terminalSessions";
import { ExecutionTargets } from "../workspaces/ExecutionTargets";
import { useConversationView } from "./Context";
import { ConversationWorkspace } from "./Workspace";
import { initializeConversationClient } from "./client";
import { ConversationWorkspaceStore, WORKSPACE_STORAGE_KEY } from "./store";
const ghost = () => document.querySelector<HTMLElement>(".dock-drop-ghost");
import { createDefaultLayout, dockReducer } from "../dock/model";
import { __resetComposerDraftBooksForTests } from "../composer/draftStore";
import { collectRendererResources } from "../rendererResources";
import { unifiedProjectKey } from "../workspaces/unifiedProjects";

// Keep the real shell, dock hosts and Composer; page bodies and PTY contents
// are outside these window flows and have their own suites.
vi.mock("../ModelConfigPage", () => ({ ModelConfigPage: () => null }));
vi.mock("../SettingsPage", () => ({ SettingsPage: () => null }));
vi.mock("../HistoryPage", () => ({ HistoryPage: () => null }));
vi.mock("../TerminalPane", () => ({ TerminalPane: () => null }));

// These full workbench flows include animated moves and mounted preview panels.
vi.setConfig({ testTimeout: 15_000 });

afterEach(() => { cleanup(); __resetComposerDraftBooksForTests(); localStorage.clear(); window.history.replaceState(null, "", "/"); __resetAppSettingsForTests(null); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
function client(options: { delayContext?: Promise<void>; delayTranscript?: Promise<void>; bootstrap?: () => void; openContext?: (scope: ClientContextScope) => void; openProjectContext?: () => void; reportActiveProject?: boolean; reportContextSession?: boolean; historyCount?: number; chatHistory?: boolean } = {}) {
  const workspaceId = contractFixtures.bootstrap.residents!.residents[0]!.workspaceId;
  const transport: ClientTransport = {
    openContext: async scope => { if (scope.sessionId) options.openContext?.(scope); else options.openProjectContext?.(); return { ...transport, bootstrap: async () => {
      options.bootstrap?.();
      await options.delayContext;
      const { snapshot, stateVersion, selected, ...value } = structuredClone(contractFixtures.bootstrap);
      // A fresh context gets its own Runtime session; the real Host reports it in the
      // bootstrap (selected) and the snapshot. reportContextSession mimics that.
      const contextSession = options.reportContextSession ? (scope.sessionId ?? "fresh-session") : undefined;
      return { ...value,
        ...(contextSession && snapshot ? { snapshot: { ...snapshot, sessionId: contextSession as SessionId } } : {}),
        selected: { workspaceId: scope.workspaceId, ...(contextSession ? { sessionId: contextSession as SessionId, threadId: selected.threadId } : {}) } };
    } }; },
    bootstrap: async () => { options.bootstrap?.(); const value = structuredClone(contractFixtures.bootstrap); return { ...value, selected: { ...value.selected, workspaceId } }; },
    query: async request => {
      const response = structuredClone((contractFixtures.queryResponses as Record<string, unknown>)[request.queryName]) as any;
      if (request.queryName === "session.transcript.readPage") {
        if (options.delayTranscript) await options.delayTranscript;
        response.result.sessionId = (request.input as QueryInput<"session.transcript.readPage">).sessionId;
      }
      if (request.queryName === "projects.list") response.result.workspaces = [{ workspaceId, name: "First project", active: true, lastOpenedAt: "2026-11-04T00:00:00.000Z" }, { workspaceId: "ws-second", name: "Second project", active: false, lastOpenedAt: "2026-11-04T00:00:00.000Z" }];
      // The desktop Host also names the active project; the shared fixture omits it.
      if (request.queryName === "projects.list" && options.reportActiveProject) response.result.activeWorkspaceId = workspaceId;
      if (request.queryName === "projects.list" && options.chatHistory) response.result.chatWorkspaceId = CHAT_WORKSPACE_ID;
      if (request.queryName === "history.list") {
        const base = response.result.entries.slice(0, 1)[0] as object;
        if (options.chatHistory && (request.input as QueryInput<"history.list">).workspaceId === CHAT_WORKSPACE_ID) {
          response.result.entries = [{ ...base, sessionId: "pure-chat", threadId: "pure-chat-thread", historyId: "pure-chat-history", sessionKind: "chat", title: "First pure chat" }];
          response.result.total = 1;
        } else if (options.historyCount === undefined) {
          response.result.entries = [base].flatMap((entry: object) => [{ ...entry, sessionId: "second-session", historyId: "second-history", title: "Second conversation" }, { ...entry, sessionId: "third-session", historyId: "third-history", title: "Third conversation" }]);
        } else {
          // N entries so the sidebar list hits its default limit and renders the
          // 「展开」(load more) button; total matches so the button hides at N.
          response.result.entries = Array.from({ length: options.historyCount }, (_, i) => ({ ...base, sessionId: i === 0 ? "second-session" : i === 1 ? "third-session" : `bulk-${i}-session`, historyId: i === 0 ? "second-history" : i === 1 ? "third-history" : `bulk-${i}-history`, title: i === 0 ? "Second conversation" : i === 1 ? "Third conversation" : `Conversation ${i + 1}` }));
          response.result.total = options.historyCount;
        }
      }
      return response;
    },
    command: async request => ({ commandName: request.commandName, requestId: request.requestId, status: "accepted", acceptedAt: new Date().toISOString() }),
    subscribe: () => () => {}, close: async () => {},
  };
  return new StudioClientImpl(transport);
}
async function mount(preview = false, input = client(), workbenchResizes?: Set<() => void>, previewMarks = false) {
  window.history.replaceState(null, "", preview ? (previewMarks ? "?preview=1" : "?preview=1&marks=off") : "/");
  localStorage.setItem(STARTUP_NOTICE_STORAGE_KEY, STARTUP_NOTICE_ID);
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, preview ? "1" : "0");
  // Window flows start from an existing tabbed workspace; factory defaults
  // are covered separately by the layout and App-level region suites.
  let layout = dockReducer(createDefaultLayout(), { type: "hide", panels: ["git-quick", "jobs"] });
  layout = dockReducer(layout, { type: "move", panels: ["changes", "git", "browser", "computer"], target: { region: "right", groupId: "right-main" } });
  layout.right.visible = false;
  layout.rail.mode = "hidden";
  layout.bottom.visible = true;
  for (const panel of ["context", "git-quick", "agents"] as const) layout.cards[panel].collapsed = false;
  layout.presetId = "window-flows";
  localStorage.setItem("omp.dock.v1", JSON.stringify({ version: 1, migrated: true, preferences: { appDefault: layout.presetId }, presets: [{ id: layout.presetId, name: "Tabbed workspace", layout }] }));
  __resetAppSettingsForTests(JSON.stringify({ language: "en", restoreLastSession: false, startupPage: "workbench" }));
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal("ResizeObserver", class {
    deliver?: () => void;
    constructor(readonly notify: ResizeObserverCallback) {}
    observe(target: Element) {
      if (!workbenchResizes || !target.matches(".adaptive-workbench")) return;
      this.deliver = () => this.notify([{ target, contentRect: target.getBoundingClientRect() } as ResizeObserverEntry], this as unknown as ResizeObserver);
      workbenchResizes.add(this.deliver);
    }
    unobserve() {}
    disconnect() { if (this.deliver) workbenchResizes?.delete(this.deliver); }
  });
  // JSDOM has no hit testing; each flow can supply its own elements under the pointer.
  Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: () => [] });
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = () => "blob:content-gallery";
    static revokeObjectURL = () => {};
  });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.scrollTo = vi.fn();
  render(<App client={input} />);
  await waitFor(() => expect(document.querySelectorAll("#workbench")).toHaveLength(1));
  await waitFor(() => expect(document.querySelector('.cw-document [aria-busy="true"]#appRoot')).toBeNull());
}

function remoteProjectHistories(options: { rejectSessionBootstrap?: string; paths?: boolean; reconnect?: boolean } = {}) {
  const workspaceId = contractFixtures.bootstrap.residents!.residents[0]!.workspaceId;
  const ssh = "sidebar-ssh";
  const wsl = "wsl:sidebar-test";
  const profiles: RemoteInventory["profiles"] = [
    { id: ssh, kind: "ssh", name: "SSH server", host: "build.example", workspaces: [{ workspaceId, name: "SSH project", root: "/srv/project" }] },
    { id: wsl, kind: "wsl", name: "Test distro", host: "test-ubuntu", distro: "test-ubuntu", workspaces: [{ workspaceId, name: "WSL project", root: "/home/project" }] },
  ];
  const statuses: RemoteConnectionStatus[] = [
    { id: ssh, state: "connected", generation: 1 },
    { id: wsl, state: "disconnected", generation: 1 },
  ];
  const contexts = new Map<string, ClientContextScope>();
  let nextContext = 0;
  let connectAttempts = 0;
  const inventoryListeners = new Set<() => void>();
  const eventListeners = new Set<Parameters<RemoteApi["onEvent"]>[0]>();
  const disconnect = (id: string) => {
    const status = statuses.find(row => row.id === id)!;
    status.state = "disconnected";
    for (const listener of inventoryListeners) listener();
  };
  const connect = vi.fn(async (id: string) => {
    if (++connectAttempts === 1 && !options.reconnect) throw new Error("test-secret-that-must-not-be-shown");
    const status = statuses.find(row => row.id === id)!;
    status.state = "connected";
    status.generation = 2;
  });
  const openContext = vi.fn(async (id: string, scope: ClientContextScope) => {
    const key = `${id}/${nextContext++}`;
    contexts.set(key, scope);
    return key;
  });
  const query = vi.fn(async (id: string, request: Parameters<ClientTransport["query"]>[0]) => {
    const response = structuredClone((contractFixtures.queryResponses as Record<string, unknown>)[request.queryName]) as any;
    const project = profiles.find(row => row.id === id)!.workspaces![0]!;
    if (request.queryName === "projects.list") response.result = { activeWorkspaceId: workspaceId, workspaces: [{ ...project, active: true, lastOpenedAt: "2026-11-04T00:00:00.000Z" }] };
    if (request.queryName === "history.list") {
      const { limit = 6 } = request.input as QueryInput<"history.list">;
      const prefix = id === ssh ? "SSH" : "WSL";
      const [example] = response.result.entries;
      if (options.paths) {
        const parent = { ...example, title: "Login", sessionId: "remote-parent", threadId: "remote-parent-thread", historyId: "remote-history",
          branches: ["Password", "Email"].map((name, i) => ({ branchId: name, leafId: name, firstPrompt: name,
            depth: 1, lastActiveAt: example.lastActiveAt, isActive: !i })) };
        const child = { ...example, title: "2FA", sessionId: "remote-child", threadId: "remote-child-thread",
          historyId: "child-history", parentSessionId: parent.sessionId, originLeafId: "Email" };
        response.result = { total: 2, entries: [child, parent] };
        return response;
      }
      response.result = { total: 8, entries: Array.from({ length: Math.min(limit, 8) }, (_, i) => ({
        ...example, title: `${prefix} conversation ${i + 1}`, sessionId: `${prefix}-session-${i + 1}`,
        historyId: `${prefix}-history-${i + 1}`, threadId: `${prefix}-thread-${i + 1}`,
      })) };
    }
    if (request.queryName === "session.transcript.readPage") response.result.sessionId = (request.input as QueryInput<"session.transcript.readPage">).sessionId;
    return response;
  });
  const select = vi.fn(async () => {});
  const closeContext = vi.fn(async (_id: string, context: string) => { contexts.delete(context); });
  const command = vi.fn(async (_id: string, request: Parameters<ClientTransport["command"]>[0], _context?: string) =>
    ({ commandName: request.commandName, requestId: request.requestId, status: "accepted", acceptedAt: new Date().toISOString() }));
  vi.stubGlobal("ompStudioRemote", {
    list: async () => structuredClone({ profiles, statuses }), connect, select, openContext, query, command,
    onChanged: (listener: () => void) => { inventoryListeners.add(listener); return () => inventoryListeners.delete(listener); },
    onEvent: (listener: Parameters<RemoteApi["onEvent"]>[0]) => {
      eventListeners.add(listener);
      return () => { eventListeners.delete(listener); };
    }, closeContext,
    bootstrap: async (_id: string, context?: string) => {
      const value = { ...structuredClone(contractFixtures.bootstrap), cursor: "0" as EventCursor };
      const sessionId = context ? contexts.get(context)?.sessionId : undefined;
      if (options.paths && sessionId) {
        return { ...value, snapshot: { ...value.snapshot, sessionId },
          selected: { ...value.selected, workspaceId, sessionId },
          capabilityManifest: { ...value.capabilityManifest, capabilities: [...value.capabilityManifest.capabilities,
            { id: "session.tree.navigate", grade: "stable", version: 1, evidence: "test" }] } };
      }
      if (sessionId && sessionId === options.rejectSessionBootstrap) throw new Error("Remote conversation could not be initialized");
      return { ...value, selected: { ...value.selected, workspaceId, ...(sessionId ? { sessionId } : {}) } };
    },
  });
  return { ssh, wsl, workspaceId, connect, disconnect, query, command, select, openContext, closeContext, eventListeners };
}

function sidebarProject(name: string) {
  return [...document.querySelectorAll<HTMLElement>("#projectList .project-head")].find(row => row.querySelector(".p-name")?.textContent === name)!;
}
const projectList = () => document.querySelector<HTMLElement>("#projectList")!;
function projectItems(name: string, selector: string) {
  const head = sidebarProject(name).closest<HTMLElement>("[data-dir-key]")!.dataset;
  return [...projectList().querySelectorAll<HTMLElement>("[data-dir-key]")]
    .filter(item => item.dataset.workspace === head.workspace && item.dataset.host === head.host)
    .flatMap(item => [...item.querySelectorAll<HTMLElement>(selector)]);
}
function drag(element: Element, cancel = false) {
  const canvas = document.querySelector<HTMLElement>("[data-conversation-canvas]")!;
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(300, 40, 1100, 800));
  fireEvent.pointerDown(element, { button: 0, clientX: 320, clientY: 60 });
  fireEvent.pointerMove(window, { clientX: 550, clientY: 200 });
  if (cancel) fireEvent.keyDown(window, { key: "Escape" });
  else fireEvent.pointerUp(window, { clientX: 550, clientY: 200 });
}
describe("conversation windows", () => {
  it.each([
    { panel: "files", minimized: false }, { panel: "files", minimized: true },
    { panel: "file-view:pdf", minimized: false }, { panel: "file-view:pdf", minimized: true },
  ] as const)("keeps the tool owner's client readable on return to the main view ($panel, minimized=$minimized)", async ({ panel, minimized }) => {
    const target = client({ reportContextSession: true });
    let store!: ConversationWorkspaceStore;
    let terminals!: TerminalSessions;
    function CaptureWorkspace() {
      const view = useConversationView()!;
      const terminalStore = useTerminalStore();
      useLayoutEffect(() => { store = view.store; terminals = terminalStore; }, [view.store, terminalStore]);
      return null;
    }
    render(<TerminalSessionsProvider><ExecutionTargets client={target}>{() =>
      <ConversationWorkspace client={target} renderDocument={() => <CaptureWorkspace />} />
    }</ExecutionTargets></TerminalSessionsProvider>);

    const workspaceId = contractFixtures.bootstrap.residents!.residents[0]!.workspaceId;
    const a = { targetId: null, workspaceId, sessionId: "second-session" as SessionId };
    const b = { ...a, sessionId: "third-session" as SessionId };
    act(() => { store.openFromDirectory(a); });
    const main = store.getSnapshot().activeViewId!;
    const id = store.documentFor(main)!.id;
    const disposeConversation = vi.spyOn(terminals, "disposeConversation");
    const dock = store.hosts.existing(id)!.tools!.store;
    act(() => {
      if (panel === "files") dock.floatPanels([panel]);
      else dock.dispatch({ type: "file-open", panel, descriptor: {
        targetId: null, workspaceId, path: "notes.pdf", fileId: "pdf", title: "notes.pdf", scope: "conversation",
      } });
      if (minimized) {
        const group = dock.getSnapshot().layout.floats.find(group => group.panels.includes(panel))!;
        dock.dispatch({ type: "float", groupId: group.id, minimized: true });
      }
    });
    act(() => { store.openFromDirectory(b); });
    expect(store.documentFor(main)!.ref.sessionId).toBe(b.sessionId);
    const toolClient = store.clientForConversation(a)!;
    await initializeConversationClient(toolClient);
    const close = vi.spyOn(toolClient, "close");

    act(() => { store.openFromDirectory(a); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(store.documentFor(main)!.id).toBe(id);
    expect(store.clientForConversation(a)).toBe(toolClient);
    await expect(toolClient.query("session.transcript.readPage", { sessionId: a.sessionId })).resolves.toMatchObject({ sessionId: a.sessionId });
    expect(close).not.toHaveBeenCalled();
    expect(disposeConversation).not.toHaveBeenCalledWith(id);

    act(() => { dock.dispatch(panel === "files" ? { type: "hide", panels: [panel] } : { type: "file-close", panels: [panel] }); });
    act(() => { store.openFromDirectory(b); });
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(disposeConversation.mock.calls.filter(([conversationId]) => conversationId === id)).toHaveLength(1);
    expect(store.clientForConversation(a)).toBeUndefined();
  });

  it("retires orphaned project windows on startup and persists a usable replacement", async () => {
    const saved = new ConversationWorkspaceStore(localStorage);
    saved.open({ targetId: null, workspaceId: "removed", sessionId: "lost-session" });
    saved.flush();
    const openContext = vi.fn(() => {
      throw new Error("Error invoking remote method 'omp-studio:desktop:open-context': Error: Unknown workspace id");
    });
    await mount(false, client({ openContext, reportActiveProject: true }));
    expect(openContext).toHaveBeenCalledWith({ workspaceId: "removed", sessionId: "lost-session" });
    await waitFor(() => expect(document.querySelector("#projectList")?.textContent).toContain("First project"));
    await waitFor(() => {
      const restored = JSON.parse(localStorage.getItem(WORKSPACE_STORAGE_KEY)!);
      expect(restored.documents).toHaveLength(1);
      expect(restored.documents[0].ref.workspaceId).not.toBe("removed");
    });
    expect(screen.queryByText(/Unknown workspace id/)).toBeNull();
  });

  it("keeps the restored document on a transient context failure", async () => {
    const saved = new ConversationWorkspaceStore(localStorage);
    const ref = { targetId: null, workspaceId: "ws-second", sessionId: "saved-session" };
    saved.open(ref);
    saved.flush();
    await mount(false, client({ openContext() { throw new Error("Connection interrupted"); } }));
    expect(await screen.findByText("Connection interrupted", { selector: ".banner-detail" })).toBeTruthy();
    expect(new ConversationWorkspaceStore(localStorage).viewFor(ref)).toBeDefined();
  });

  it("pins a cold SSH session in its own context without selecting the remote or opening a local context", async () => {
    const remote = remoteProjectHistories();
    const localOpen = vi.fn();
    const sessionId = "SSH-session-2" as SessionId;
    let receipt = 0;
    remote.command.mockImplementation(async (id, { requestId, commandName }, contextId) => {
      const { authorityEpoch, stateVersion, occurredAt } = contractFixtures.events[0]!;
      const cursor = String(++receipt) as EventCursor;
      const snapshot = { ...contractFixtures.bootstrap.snapshot!, sessionId };
      const result = commandName === "session.resume" ? snapshot : { snapshot, result: { targetSessionId: sessionId, pinned: true } };
      for (const notify of remote.eventListeners) notify({
        id, generation: 1, ...(contextId && { contextId }),
        event: { kind: "command.receipt", authorityEpoch, stateVersion, cursor, occurredAt,
          receipt: { requestId, commandName, status: "completed", observedAt: occurredAt, result } },
      });
      return { commandName, requestId, status: "accepted", acceptedAt: occurredAt };
    });
    await mount(false, client({ openContext: localOpen }));
    await waitFor(() => expect(sidebarProject("SSH project")).toBeDefined());
    fireEvent.click(sidebarProject("SSH project"));
    const thread = await within(projectList()).findByText("SSH conversation 2");
    fireEvent.contextMenu(thread);
    fireEvent.click(screen.getByRole("menuitem", { name: "Pin" }));
    await waitFor(() => expect(remote.command).toHaveBeenCalledWith(remote.ssh,
      expect.objectContaining({ commandName: "session.history.pin", input: { sessionId, targetSessionId: sessionId, pinned: true } }),
      expect.any(String)));
    const context = remote.command.mock.calls[0]![2]!;
    expect(remote.openContext).toHaveBeenCalledWith(remote.ssh, { workspaceId: remote.workspaceId, sessionId });
    expect(remote.command).toHaveBeenNthCalledWith(1, remote.ssh,
      expect.objectContaining({ commandName: "session.resume", input: { threadId: "SSH-thread-2" } }), context);
    expect(remote.command.mock.calls[1]![2]).toBe(context);
    await waitFor(() => expect(remote.closeContext).toHaveBeenCalledWith(remote.ssh, context));
    expect(localOpen).not.toHaveBeenCalled();
    expect(remote.select).not.toHaveBeenCalled();
    expect(thread.closest(".thread")?.classList.contains("active")).toBe(false);
  });

  it("keeps the SSH cache mounted and waits for the reconnected target before opening a cached session", async () => {
    const remote = remoteProjectHistories({ reconnect: true });
    const localOpen = vi.fn();
    await mount(false, client({ openContext: localOpen }));
    await waitFor(() => expect(sidebarProject("SSH project")).toBeDefined());
    fireEvent.click(sidebarProject("SSH project"));
    const thread = await within(projectList()).findByText("SSH conversation 1");
    const node = thread.closest(".thread-row")!;
    await act(async () => remote.disconnect(remote.ssh));
    await within(projectList()).findByText("Reconnect");
    expect(node.isConnected).toBe(true);
    expect(node.querySelector(".t-actions")).toBeNull();
    fireEvent.click(thread);
    await waitFor(() => expect(remote.openContext).toHaveBeenCalledWith(remote.ssh,
      { workspaceId: remote.workspaceId, sessionId: "SSH-session-1" }));
    await waitFor(() => expect(node.querySelector(".thread.active")).toBeTruthy());
    expect(remote.connect).toHaveBeenCalledExactlyOnceWith(remote.ssh, undefined);
    expect(localOpen).not.toHaveBeenCalled();
    expect(remote.select).not.toHaveBeenCalled();
  });

  it("previews an SSH path locally, then sends the selected leaf only to its prepared remote context", async () => {
    const remote = remoteProjectHistories({ paths: true });
    const localOpen = vi.fn();
    await mount(false, client({ reportActiveProject: true, openContext: localOpen }));
    await waitFor(() => expect(sidebarProject("SSH project")).toBeDefined());
    fireEvent.click(sidebarProject("SSH project"));
    const ssh = projectList();
    const child = await within(ssh).findByText("2FA");
    expect(within(ssh).queryByText("Email")).toBeNull();
    fireEvent.contextMenu(within(ssh).getByText("Login"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Show history paths (2)" }));
    const parentPath = within(ssh).getByText("Email").closest<HTMLElement>("[data-dir-key]")!;
    const elbow = child.closest("[data-dir-key]")?.querySelector<HTMLElement>("[data-elbow]");
    expect(elbow?.dataset.wireKey).toBe(parentPath.dataset.dirKey);
    fireEvent.click(within(ssh).getByText("Email"));
    expect(remote.openContext).not.toHaveBeenCalled();
    fireEvent.click(within(ssh).getByRole("button", { name: "Switch to this path" }));
    await waitFor(() => expect(remote.openContext).toHaveBeenCalledWith(remote.ssh, { workspaceId: remote.workspaceId, sessionId: "remote-parent" }));
    await waitFor(() => expect(remote.command).toHaveBeenCalledWith(remote.ssh,
      expect.objectContaining({ commandName: "session.tree.navigate", input: { targetId: "Email", exactLeaf: true } }),
      expect.stringContaining(remote.ssh + "/")));
    expect(localOpen).not.toHaveBeenCalled();
  });

  it("cross-target sidebar expands and pages local and SSH history independently without navigating, then opens the SSH session", async () => {
    const remote = remoteProjectHistories();
    const openLocalContext = vi.fn();
    localStorage.setItem("omp.sidebar.expandedProjects", JSON.stringify({ expandedProjects: [remote.workspaceId] }));
    await mount(false, client({ reportActiveProject: true, openContext: openLocalContext }));
    await waitFor(() => expect(sidebarProject("First project")?.getAttribute("aria-expanded")).toBe("true"));
    const directory = projectList();
    const localThread = await within(directory).findByText("Second conversation");
    const owner = document.querySelector(".cw-main-conversation [data-conversation-document]");
    await waitFor(() => expect(sidebarProject("SSH project")).toBeDefined());
    fireEvent.click(sidebarProject("SSH project"));
    const ssh = projectList();
    // The remote bootstrap also carries a running, not-yet-cataloged session.
    await within(ssh).findByText("SSH conversation 5");
    expect(projectItems("SSH project", ".thread")).toHaveLength(6);
    expect(projectItems("SSH project", ".t-spin")).toHaveLength(1);
    expect(within(ssh).queryByText("SSH conversation 6")).toBeNull();
    expect(sidebarProject("First project").getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector(".cw-main-conversation [data-conversation-document]")).toBe(owner);
    expect(remote.select).not.toHaveBeenCalled();
    expect(remote.openContext).not.toHaveBeenCalled();

    fireEvent.click(projectItems("SSH project", ".load-more")[0]!);
    await within(ssh).findByText("SSH conversation 8");
    // One complete legacy index serves both the initial six families and the next page.
    expect(remote.query.mock.calls.filter(([id, request]) => id === remote.ssh && request.queryName === "history.list")).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem("omp.sidebar.expandedProjects")!).expandedProjects).toEqual([
      unifiedProjectKey(null, remote.workspaceId), unifiedProjectKey(remote.ssh, remote.workspaceId),
    ]);
    fireEvent.click(within(ssh).getByText("SSH conversation 8"));
    await waitFor(() => expect(remote.openContext).toHaveBeenCalledWith(remote.ssh, { workspaceId: remote.workspaceId, sessionId: "SSH-session-8" }));
    await waitFor(() => expect(document.querySelector(".tb-crumb [data-remote-kind=ssh]")).not.toBeNull());
    expect(sidebarProject("SSH project").getAttribute("aria-expanded")).toBe("true");

    expect(projectList()).toBe(directory);
    expect(within(directory).getByText("Second conversation")).toBe(localThread);
    fireEvent.click(localThread);
    await waitFor(() => expect(openLocalContext).toHaveBeenCalledWith({ workspaceId: remote.workspaceId, sessionId: "second-session" }));
    expect(projectList()).toBe(directory);
    expect(remote.select).not.toHaveBeenCalled();
  });

  it("keeps the current draft and expanded SSH history when the destination conversation bootstrap fails", async () => {
    const remote = remoteProjectHistories({ rejectSessionBootstrap: "SSH-session-1" });
    await mount(false, client({ reportActiveProject: true }));
    const editor = document.querySelector<HTMLElement>(".cw-main-conversation [contenteditable=true]")!;
    editor.textContent = "keep this draft";
    fireEvent.input(editor);
    await waitFor(() => expect(sidebarProject("SSH project")).toBeDefined());
    fireEvent.click(sidebarProject("SSH project"));
    const project = projectList();
    fireEvent.click(await within(project).findByText("SSH conversation 1"));

    expect((await within(project).findByRole("alert")).textContent).toContain("Could not open the conversation on its host.");
    expect(sidebarProject("SSH project").getAttribute("aria-expanded")).toBe("true");
    expect(within(project).getByText("SSH conversation 1")).toBeTruthy();
    expect(document.querySelector(".cw-main-conversation [contenteditable=true]")).toBe(editor);
    expect(editor.textContent).toBe("keep this draft");
    expect(remote.openContext).toHaveBeenCalledExactlyOnceWith(remote.ssh, { workspaceId: remote.workspaceId, sessionId: "SSH-session-1" });
    expect(remote.closeContext).toHaveBeenCalledExactlyOnceWith(remote.ssh, `${remote.ssh}/0`);
  });

  it("cross-target sidebar retries WSL history connection in place and keeps expansion and draft through language changes", async () => {
    const remote = remoteProjectHistories();
    await mount(false, client({ reportActiveProject: true }));
    const editor = document.querySelector<HTMLElement>(".cw-main-conversation [contenteditable=true]")!;
    editor.textContent = "keep my local draft";
    fireEvent.input(editor);
    await waitFor(() => expect(sidebarProject("WSL project")).toBeDefined());
    fireEvent.click(sidebarProject("WSL project"));
    const wslRow = () => projectList();
    const connectButton = () => wslRow().querySelector<HTMLButtonElement>(".sb-remote-offline-row")!;
    await act(async () => { updateAppSettings({ language: "zh" }); });
    expect(connectButton().textContent).toContain("点击连接以查看历史会话");
    expect(sidebarProject("WSL project").textContent).toContain("Test distro");
    expect(sidebarProject("WSL project").getAttribute("aria-description")).toContain("已断开");
    expect(remote.connect).not.toHaveBeenCalled();
    fireEvent.click(connectButton());
    await within(wslRow()).findByText("无法连接到 Test distro。请重试连接以查看历史会话。");
    expect(document.body.textContent).not.toContain("test-secret-that-must-not-be-shown");
    expect(remote.query.mock.calls.some(([id, request]) => id === remote.wsl && request.queryName === "history.list")).toBe(false);
    await act(async () => { updateAppSettings({ language: "en" }); });
    expect(connectButton().textContent).toContain("Connect to view conversation history");
    expect(sidebarProject("WSL project").getAttribute("data-tip")).toContain("Disconnected");
    await act(async () => { updateAppSettings({ language: "zh" }); });
    expect(connectButton().textContent).toContain("点击连接以查看历史会话");
    expect(sidebarProject("WSL project").getAttribute("aria-expanded")).toBe("true");
    expect(editor.textContent).toBe("keep my local draft");

    fireEvent.click(connectButton());
    await within(wslRow()).findByText("WSL conversation 1");
    expect(sidebarProject("WSL project").getAttribute("aria-description")).toContain("已连接");
    expect(remote.connect).toHaveBeenCalledTimes(2);
    expect(remote.connect).toHaveBeenNthCalledWith(1, remote.wsl, undefined);
    expect(remote.connect).toHaveBeenNthCalledWith(2, remote.wsl, undefined);
    expect(remote.select).not.toHaveBeenCalled();
    expect(remote.openContext).not.toHaveBeenCalled();
    expect(document.querySelector(".cw-main-conversation [contenteditable=true]")).toBe(editor);
    expect(editor.textContent).toBe("keep my local draft");

    fireEvent.click(within(wslRow()).getByText("WSL conversation 1"));
    await waitFor(() => expect(remote.openContext).toHaveBeenCalledWith(remote.wsl, { workspaceId: remote.workspaceId, sessionId: "WSL-session-1" }));
  });

  it.each([true, false])("cross-target sidebar switches to preview project history without touching real expansion (marks=%s)", async marks => {
    const remote = remoteProjectHistories();
    const saved = JSON.stringify({ expandedProjects: [unifiedProjectKey(remote.ssh, remote.workspaceId)] });
    localStorage.setItem("omp.sidebar.expandedProjects", saved);
    await mount(true, client(), undefined, marks);
    fireEvent.click(sidebarProject("prod-api"));
    await within(projectList()).findByText("Investigate remote gRPC pool timeout alert");
    fireEvent.click(sidebarProject("ml-worker"));
    await within(projectList()).findByText("Verify CUDA inference throughput in WSL");
    fireEvent.click(sidebarProject("ml-worker"));
    await act(async () => { updateAppSettings({ language: "zh" }); });
    expect(sidebarProject("ml-worker").getAttribute("aria-expanded")).toBe("false");
    expect(sidebarProject("ml-worker").getAttribute("data-tip")).toContain("已连接");
    expect(document.documentElement.dataset.previewMarks).toBe(marks ? "on" : "off");
    expect(sidebarProject("SSH project")).toBeUndefined();
    expect(remote.query).not.toHaveBeenCalled();
    expect(remote.connect).not.toHaveBeenCalled();
    expect(localStorage.getItem("omp.sidebar.expandedProjects")).toBe(saved);
  });

  it.each([
    { preview: false, chat: false },
    { preview: false, chat: true },
    { preview: true, chat: true },
  ])("starts a new conversation in the focused window and retains its original draft (preview=$preview, chat=$chat)", async ({ preview, chat }) => {
    await mount(preview, client({ chatHistory: chat && !preview }));
    const originalRow = await waitFor(() => {
      const row = document.querySelector<HTMLElement>("#projectList .thread:not(.active)");
      expect(row).not.toBeNull();
      expect(Boolean(row?.closest("[data-chat]"))).toBe(chat);
      return row!;
    });
    const originalTitle = originalRow.querySelector(".t-scroll")!.textContent;
    drag(originalRow);
    await waitFor(() => expect(document.querySelector(".dock-conversation-window [contenteditable=true]")).not.toBeNull());
    const floating = document.querySelector<HTMLElement>(".dock-conversation-window")!;
    const originalDocument = floating.querySelector<HTMLElement>(".cw-document")!.dataset.conversationDocument;
    const editor = floating.querySelector<HTMLElement>("[contenteditable=true]")!;
    editor.focus(); editor.textContent = "keep this unsent draft"; fireEvent.input(editor);
    const windowCount = document.querySelectorAll(".dock-conversation-window").length;
    const position = [floating.style.left, floating.style.top, floating.style.width, floating.style.height];
    fireEvent.keyDown(editor, { key: "o", code: "KeyO", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(floating.querySelector<HTMLElement>(".cw-document")?.dataset.conversationDocument).not.toBe(originalDocument));
    await waitFor(() => expect(floating.querySelector("[contenteditable=true]")).not.toBeNull());
    expect(floating.querySelector("[contenteditable=true]")).toBe(editor);
    expect(document.querySelectorAll(".dock-conversation-window")).toHaveLength(windowCount);
    expect([floating.style.left, floating.style.top, floating.style.width, floating.style.height]).toEqual(position);
    expect(floating.querySelector("[contenteditable=true]")!.textContent).toBe("");
    expect(Boolean(floating.querySelector(".chat-prompt-chip"))).toBe(chat);
    const row = [...document.querySelectorAll<HTMLElement>("#projectList .thread")].find(item => item.querySelector(".t-scroll")?.textContent === originalTitle)!;
    fireEvent.click(row);
    await waitFor(() => {
      const restored = document.querySelector<HTMLElement>(`[data-conversation-document="${originalDocument}"] [contenteditable=true]`);
      expect(restored?.textContent).toBe("keep this unsent draft");
    });
  });

  it("keeps shared sidebar, right and bottom sizes locked for keyboard and double-click resizing", async () => {
    await mount(true);
    fireEvent.click(document.querySelector('.topbar button[aria-controls="sidePanel"]')!);
    const selectors = [".cw-shared-sidebar #sbResizer", ".cw-shared-right #spResizer", ".cw-shared-bottom #bpResizer"];
    await waitFor(() => expect(document.querySelector(".cw-shared-right .side-panel")?.hasAttribute("inert")).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "View" }));
    const lock = screen.getByRole("menuitemcheckbox", { name: "Lock layout" });
    fireEvent.click(lock);
    expect(lock.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "View" }));
    for (const selector of selectors) {
      const control = document.querySelector(selector)!;
      expect(control).not.toBeNull();
      const before = control.getAttribute("aria-valuenow");
      fireEvent.keyDown(control, { key: "End" });
      expect(control.getAttribute("aria-valuenow")).toBe(before);
      fireEvent.doubleClick(control);
      expect(control.getAttribute("aria-valuenow")).toBe(before);
    }
  });

  it.each([false, true])("opens two dragged conversations with animations enabled and preserves the original draft (preview=%s)", async preview => {
    const originalStyle = getComputedStyle;
    vi.stubGlobal("getComputedStyle", (element: Element) => {
      const style = originalStyle(element);
      if (!element.matches(".dock-card-list, .dock-rail-icon-list")) return style;
      return new Proxy(style, { get(target, property) {
        if (property === "transitionTimingFunction") return element.isConnected ? "ease" : "";
        if (property === "transitionDuration") return element.isConnected ? "0.25s" : "";
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      } });
    });
    const originalBox = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function(this: HTMLElement) {
      if (this.matches(".dock-card-list, [data-dock-card]")) return this.isConnected ? new DOMRect(40, 300, 240, 280) : new DOMRect();
      return originalBox.call(this);
    });
    const previousAnimate = Object.getOwnPropertyDescriptor(Element.prototype, "animate");
    const animate = vi.fn(function(this: Element, _keyframes: Keyframe[], options: KeyframeAnimationOptions) {
      if (options.easing === "") throw new TypeError("Easing may not be the empty string");
      return { cancel: vi.fn(), onfinish: null } as unknown as Animation;
    });
    Object.defineProperty(Element.prototype, "animate", { configurable: true, value: animate });
    try {
      await mount(preview);
      const main = document.querySelector<HTMLElement>(".cw-main-conversation .cw-document")!;
      const editor = main.querySelector<HTMLElement>("[contenteditable=true]")!;
      editor.textContent = "多窗口动画保留草稿"; fireEvent.input(editor);
      const canvas = document.querySelector<HTMLElement>("[data-conversation-canvas]")!;
      canvas.getBoundingClientRect = vi.fn(() => new DOMRect(300, 40, 1100, 800));
      document.querySelector<HTMLElement>("[data-dock-workbench]")!.getBoundingClientRect = vi.fn(() => new DOMRect(0, 40, 1400, 900));
      Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: vi.fn(() => []) });
      const titles = preview ? ["Audit and fix OSS", "Fix Git Bash"] : ["Second conversation", "Third conversation"];
      for (const [index, title] of titles.entries()) {
        const row = await waitFor(() => {
          const found = [...document.querySelectorAll("#projectList .thread")].find(element => element.textContent?.includes(title));
          expect(found).toBeDefined();
          return found!;
        });
        fireEvent.pointerDown(row, { button: 0, clientX: 180, clientY: 250 });
        fireEvent.pointerMove(window, { clientX: 760, clientY: 340 });
        await waitFor(() => expect(document.querySelector(".dock-drag-preview")).not.toBeNull());
        fireEvent.pointerUp(window, { clientX: 760, clientY: 340 });
        await waitFor(() => expect(document.querySelectorAll("[data-conversation-view].dock-conversation-window")).toHaveLength(index + 1));
        await waitFor(() => expect(document.querySelector(".dock-drag-preview, .cw-content-loading")).toBeNull());
      }
      expect(document.querySelectorAll(".cw-document")).toHaveLength(3);
      expect(document.querySelector(".cw-main-conversation [contenteditable=true]")).toBe(editor);
      expect(editor.textContent).toBe("多窗口动画保留草稿");
      expect(document.querySelectorAll("#sidebar, #sidePanel, #bottomPanel, .bp-reveal")).toHaveLength(4);
      expect(animate.mock.calls.every(([, options]) => options.easing !== "")).toBe(true);
    } finally {
      if (previousAnimate) Object.defineProperty(Element.prototype, "animate", previousAnimate);
      else Reflect.deleteProperty(Element.prototype, "animate");
    }
  });
  it.each([false, true])("previews an unopened sidebar conversation over left tools, cancels and floats it (preview=%s)", async preview => {
    const openContext = vi.fn();
    await mount(preview, client({ openContext }));
    const main = document.querySelector<HTMLElement>(".cw-main-conversation .cw-document")!;
    const editor = main.querySelector<HTMLElement>("[contenteditable=true]")!;
    editor.textContent = "拖出其他对话时保留草稿"; fireEvent.input(editor);
    vi.spyOn(document.querySelector<HTMLElement>("[data-conversation-canvas]")!, "getBoundingClientRect").mockReturnValue(new DOMRect(300, 40, 1100, 800));
    vi.spyOn(document.querySelector<HTMLElement>("[data-dock-workbench]")!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 40, 1400, 900));
    const left = document.querySelector<HTMLElement>('.cw-shared-sidebar .dock-card-list[data-dock-cards="left"]')!;
    vi.spyOn(left, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 300, 240, 480));
    vi.spyOn(left, "getClientRects").mockReturnValue([new DOMRect(40, 300, 240, 480)] as unknown as DOMRectList);
    const files = left.querySelector<HTMLElement>('[data-dock-card="files"]')!;
    vi.spyOn(files, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 300, 240, 280));
    const underPointer = vi.fn((): Element[] => [left]);
    Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: underPointer });
    const title = preview ? "Audit and fix OSS" : "Second conversation";
    const row = await waitFor(() => {
      const found = [...document.querySelectorAll("#projectList .thread")].find(element => element.textContent?.includes(title));
      expect(found).toBeDefined();
      return found!;
    });
    const start = async () => {
      fireEvent.pointerDown(row, { button: 0, clientX: 180, clientY: 250 });
      fireEvent.pointerMove(window, { clientX: 150, clientY: 600 });
      await waitFor(() => expect(ghost()?.dataset.destination).toBe("left"));
      expect(left.querySelector(".dock-card-placeholder")).toBeNull();
      expect(document.querySelector(".dock-drag-preview")?.textContent).toContain(title);
      expect(document.querySelector(".cw-main-conversation .cw-document")).toBe(main);
      expect(document.querySelectorAll(".cw-document")).toHaveLength(1);
    };
    await start();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(document.querySelector(".dock-drag-preview, .dock-card-placeholder")).toBeNull());
    expect(document.querySelectorAll("[data-conversation-view].dock-conversation-window")).toHaveLength(0);
    await start();
    underPointer.mockReturnValue([]);
    fireEvent.pointerMove(window, { clientX: 760, clientY: 340 });
    await waitFor(() => expect(left.querySelector(".dock-card-placeholder")).toBeNull());
    fireEvent.pointerUp(window, { clientX: 760, clientY: 340 });
    await waitFor(() => expect(document.querySelectorAll("[data-conversation-view].dock-conversation-window")).toHaveLength(1));
    await waitFor(() => expect(document.querySelector(".dock-drag-preview, .cw-content-loading")).toBeNull());
    expect(document.querySelector(".dock-conversation-window .dock-float-titlebar")?.textContent).toContain(title);
    expect(document.querySelector(".cw-main-conversation [contenteditable=true]")).toBe(editor);
    expect(editor.textContent).toBe("拖出其他对话时保留草稿");
    expect(left.querySelector('[data-dock-card="files"]')).toBe(files);
    if (preview) expect(openContext).not.toHaveBeenCalled();
    else expect(openContext).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "second-session" }));
  });
  it.each([false, true])("floats over the conversation directory and drags again without docking or jumping (preview=%s)", async preview => {
    await mount(preview);
    const canvas = document.querySelector<HTMLElement>("[data-conversation-canvas]")!;
    const bounds = new DOMRect(0, 40, 1400, 900);
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(300, 80, 1100, 800));
    vi.spyOn(document.querySelector<HTMLElement>("[data-dock-workbench]")!, "getBoundingClientRect").mockReturnValue(bounds);
    const sidebar = document.querySelector<HTMLElement>("#sidebar")!;
    vi.spyOn(sidebar, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 40, 300, 900));
    vi.spyOn(sidebar, "getClientRects").mockReturnValue([sidebar.getBoundingClientRect()] as unknown as DOMRectList);
    const directory = document.querySelector<HTMLElement>("#projectList")!;
    vi.spyOn(directory, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 120, 300, 500));
    const body = document.querySelector<HTMLElement>(".cw-main-conversation .cw-document")!;
    const editor = body.querySelector<HTMLElement>("[contenteditable=true]")!;
    editor.textContent = "列表上的浮窗草稿"; fireEvent.input(editor);
    const leftPanels = [...document.querySelectorAll('.cw-shared-sidebar [data-dock-card]')].map(card => card.getAttribute("data-dock-card"));
    fireEvent.pointerDown(document.querySelector(".topbar")!, { button: 0, clientX: 700, clientY: 60 });
    fireEvent.pointerMove(window, { clientX: 200, clientY: 250 });
    await waitFor(() => expect(document.querySelector(".dock-in-flight")).not.toBeNull());
    expect(ghost()).toBeNull();
    fireEvent.pointerUp(window, { clientX: 200, clientY: 250 });
    await waitFor(() => expect(document.querySelector(".dock-drag-preview")).toBeNull());
    const frame = document.querySelector<HTMLElement>(".dock-conversation-window")!;
    expect(frame).not.toBeNull();
    expect(frame.querySelector(".cw-document")).toBe(body);
    expect([...document.querySelectorAll('.cw-shared-sidebar [data-dock-card]')].map(card => card.getAttribute("data-dock-card"))).toEqual(leftPanels);
    const rect = { x: Number.parseFloat(frame.style.left), y: Number.parseFloat(frame.style.top), width: Number.parseFloat(frame.style.width), height: Number.parseFloat(frame.style.height) };
    vi.spyOn(frame, "getBoundingClientRect").mockReturnValue(new DOMRect(rect.x, rect.y, rect.width, rect.height));
    const x = rect.x + 180, y = rect.y + 18;
    fireEvent.pointerDown(frame.querySelector(".dock-float-titlebar")!, { button: 0, clientX: x, clientY: y });
    fireEvent.pointerMove(window, { clientX: x + 12, clientY: y + 12 });
    await waitFor(() => expect(document.querySelector<HTMLElement>(".dock-in-flight")?.style.transform).toContain("12px,12px"));
    expect(ghost()).toBeNull();
    fireEvent.pointerUp(window, { clientX: x + 12, clientY: y + 12 });
    await waitFor(() => expect(document.querySelector(".dock-drag-preview")).toBeNull());
    expect(document.querySelector(".dock-conversation-window .cw-document")).toBe(body);
    expect(body.querySelector("[contenteditable=true]")).toBe(editor);
    expect(editor.textContent).toBe("列表上的浮窗草稿");
  });
  it("opens a sidebar conversation directly in a tool region and preserves the main conversation", async () => {
    await mount(true);
    const first = document.querySelector(".cw-main-conversation .cw-document")!;
    const canvas = document.querySelector<HTMLElement>("[data-conversation-canvas]")!;
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(300, 40, 1100, 800));
    vi.spyOn(document.querySelector<HTMLElement>("[data-dock-workbench]")!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 40, 1400, 900));
    vi.spyOn(document.querySelector(".bp-reveal")!, "getBoundingClientRect").mockReturnValue(new DOMRect(1250, 840, 120, 50));
    const row = [...document.querySelectorAll("#projectList .thread")].find(element => element.textContent?.includes("Audit and fix OSS"))!;
    fireEvent.pointerDown(row, { button: 0, clientX: 180, clientY: 250 });
    fireEvent.pointerMove(window, { clientX: 1300, clientY: 860 });
    fireEvent.pointerUp(window, { clientX: 1300, clientY: 860 });
    await waitFor(() => expect(document.querySelector('.cw-shared-bottom [data-dock-slot^="conversation:"] .cw-document')).not.toBeNull());
    await waitFor(() => expect(document.querySelector('.dock-drag-preview')).toBeNull());
    expect(document.querySelector('.cw-main-conversation .cw-document')).toBe(first);
    expect(document.querySelectorAll('.cw-document')).toHaveLength(2);
    const docked = document.querySelector('.cw-shared-bottom [data-dock-slot^="conversation:"] .cw-document')!;
    const editor = docked.querySelector<HTMLElement>('[contenteditable=true]')!;
    editor.textContent = "侧栏停靠草稿"; fireEvent.input(editor);
    fireEvent.click(document.querySelector('#bottomPanel [data-dock-tab="terminal"] [role=tab]')!);
    expect(document.querySelector('#bottomPanel [data-dock-slot=terminal]')?.hasAttribute('data-conversation-view')).toBe(false);
    fireEvent.click(document.querySelector('#bottomPanel [data-dock-tab^="conversation:"] [role=tab]')!);
    await waitFor(() => expect(document.querySelector('.cw-shared-bottom [contenteditable=true]')).toBe(editor));
    expect(editor.textContent).toBe("侧栏停靠草稿");
  });
  it.each([
    { preview: false, region: "left" }, { preview: true, region: "left" },
    { preview: false, region: "right" }, { preview: true, region: "right" },
    { preview: false, region: "bottom" }, { preview: true, region: "bottom" },
  ] as const)("docks and detaches the same conversation through the $region tool region (preview=$preview)", async ({ preview, region }) => {
    const bootstrap = vi.fn(), openContext = vi.fn();
    await mount(preview, client({ bootstrap, openContext }));
    const canvas = document.querySelector<HTMLElement>("[data-conversation-canvas]")!;
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(300, 40, 1100, 800));
    vi.spyOn(document.querySelector<HTMLElement>("[data-dock-workbench]")!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 40, 1400, 900));
    const body = document.querySelector<HTMLElement>(".cw-main-conversation .cw-document")!;
    const editor = body.querySelector<HTMLElement>("[contenteditable=true]")!;
    editor.textContent = "停靠前的草稿"; fireEvent.input(editor);
    const calls = bootstrap.mock.calls.length;
    const entry = document.querySelector<HTMLElement>(region === "left" ? '[data-dock-cards="left"]' : `[data-dock-entry="${region}"]`)!;
    vi.spyOn(entry, "getBoundingClientRect").mockReturnValue(new DOMRect(region === "left" ? 100 : 1200, region === "bottom" ? 850 : 100, 180, 180));
    const underPointer = vi.fn(() => [entry]);
    Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: underPointer });
    const start = () => {
      fireEvent.pointerDown(document.querySelector(".topbar")!, { button: 0, clientX: 700, clientY: 60 });
      fireEvent.pointerMove(window, { clientX: region === "left" ? 150 : 1300, clientY: region === "bottom" ? 860 : 200 });
    };
    start();
    await waitFor(() => expect(document.querySelector(".dock-drag-preview .cw-document")).toBe(body));
    expect(document.querySelector(".dock-drag-preview .dock-float-titlebar")).not.toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(document.querySelector(".cw-main-conversation .cw-document")).toBe(body));
    start();
    fireEvent.pointerUp(window, { clientX: region === "left" ? 150 : 1300, clientY: region === "bottom" ? 860 : 200 });
    await waitFor(() => expect(document.querySelector(".dock-drag-preview")).toBeNull());
    const shared = region === "left" ? "sidebar" : region;
    await waitFor(() => expect(document.querySelector(`.cw-shared-${shared} [data-dock-slot^="conversation:"] .cw-document`)).toBe(body));
    expect(document.querySelector(".cw-main-conversation")).toBeNull();
    expect(body.querySelector("[contenteditable=true]")).toBe(editor);
    expect(editor.textContent).toBe("停靠前的草稿");
    expect(document.querySelectorAll("#sidebar, #sidePanel, #bottomPanel, .bp-reveal, .topbar")).toHaveLength(5);
    const handle = document.querySelector(region === "left" ? '[data-dock-card^="conversation:"] .dock-card-title' : `[data-dock-tab^="conversation:"] [role="tab"]`)!;
    underPointer.mockReturnValue([]);
    fireEvent.pointerDown(handle, { button: 0, clientX: 650, clientY: 200 });
    fireEvent.pointerMove(window, { clientX: 780, clientY: 440 });
    fireEvent.pointerUp(window, { clientX: 780, clientY: 440 });
    await waitFor(() => expect(document.querySelector(".dock-drag-preview")).toBeNull());
    await waitFor(() => expect(document.querySelector(".dock-conversation-window .cw-document")).toBe(body));
    expect(editor.textContent).toBe("停靠前的草稿");
    expect(bootstrap).toHaveBeenCalledTimes(calls);
    expect(openContext).not.toHaveBeenCalled();
  });
  it.each([
    { preview: false, floating: false }, { preview: true, floating: false },
    { preview: false, floating: true }, { preview: true, floating: true },
  ])("keeps independent pages free of workbench chrome and restores the same draft (preview=$preview, floating=$floating)", async ({ preview, floating }) => {
    const bootstrap = vi.fn(), openContext = vi.fn();
    await mount(preview, client({ bootstrap, openContext }));
    const editor = document.querySelector<HTMLElement>("[contenteditable=true]")!;
    editor.textContent = "切换独立页面保留草稿"; fireEvent.input(editor);
    if (floating) {
      drag(document.querySelector(".topbar")!);
      await waitFor(() => expect(document.querySelector(".dock-drag-preview")).toBeNull());
    }
    const sidebar = document.querySelector<HTMLElement>("#sidebar")!;
    const right = document.querySelector<HTMLElement>("#sidePanel")!;
    const bottom = document.querySelector<HTMLElement>("#bottomPanel")!;
    const reveal = document.querySelector<HTMLElement>(".bp-reveal")!;
    const topbar = document.querySelector<HTMLElement>(".topbar")!;
    if (!right.classList.contains("open")) fireEvent.click(topbar.querySelector("[data-dock-entry=right]")!);
    if (reveal.getAttribute("aria-expanded") !== "true") fireEvent.click(reveal);
    const panels = [sidebar, right, bottom, reveal, topbar];
    const initialBootstrapCount = bootstrap.mock.calls.length;
    const initialContextCount = openContext.mock.calls.length;
    for (const route of ["model-config", "settings", "history"]) {
      fireEvent.click(document.querySelector(`.app-rail-btn[data-route="${route}"]`)!);
      await waitFor(() => expect(document.querySelector("#pageBody")?.getAttribute("data-route")).toBe(route));
      // Wait for attachment and visibility state without recomputing styles on every mutation.
      await waitFor(() => expect(panels.every(panel => !panel.isConnected || panel.closest("[hidden]"))).toBe(true));
      for (const panel of panels) if (panel.isConnected) expect(isInaccessible(panel)).toBe(true);
      for (const selector of [".cw-sidebar-slot", ".cw-conversation-title-row", ".cw-right-slot", ".cw-bottom-slot"]) {
        const slot = document.querySelector(selector)!;
        expect(slot.hasAttribute("hidden")).toBe(true);
        expect(slot.hasAttribute("inert")).toBe(true);
        expect(isInaccessible(slot)).toBe(true);
      }
      expect(isInaccessible(document.querySelector("#pageBody")!)).toBe(false);
      expect(screen.getByRole("navigation", { name: "Primary" })).toBeDefined();
      expect(document.querySelector(".dock-conversation-window")).toBeNull();
    }
    fireEvent.click(document.querySelector('.app-rail-btn[data-route="workbench"]')!);
    await waitFor(() => expect(document.querySelector("#pageBody")).toBeNull());
    await waitFor(() => expect(panels.every(panel => panel.isConnected && !panel.closest("[hidden], [inert]"))).toBe(true));
    for (const panel of panels) expect(isInaccessible(panel)).toBe(false);
    expect(document.querySelectorAll("#sidebar, #sidePanel, #bottomPanel, .bp-reveal, .topbar")).toHaveLength(5);
    expect(document.querySelector("[contenteditable=true]")).toBe(editor);
    expect(editor.textContent).toBe("切换独立页面保留草稿");
    expect(right.classList.contains("open")).toBe(true);
    expect(reveal.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelectorAll(".dock-conversation-window")).toHaveLength(floating ? 1 : 0);
    expect(bootstrap).toHaveBeenCalledTimes(initialBootstrapCount);
    expect(openContext).toHaveBeenCalledTimes(initialContextCount);
  });
  it.each([false, true])("keeps dragging a tool card when the window preview replaces its source with a compact rail (preview=%s)", async preview => {
    const resizes = new Set<() => void>();
    vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function(this: Element) {
      return this.matches(".adaptive-workbench") ? this.closest(".dock-layout-preview") ? 694 : 1392 : 0;
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function(this: HTMLElement) {
      if (this.matches("[data-dock-workbench]")) return new DOMRect(56, 36, 2144, 964);
      if (this.matches(".cw-navigation-slot")) return new DOMRect(0, 36, 56, 964);
      if (this.matches("[data-conversation-canvas]")) return new DOMRect(328, 80, 1392, 884);
      const projected = !!this.closest(".dock-layout-preview");
      if (this.matches(".adaptive-workbench, .convo-wrap")) return new DOMRect(328, 80, projected ? 694 : 1392, 884);
      const rail = this.closest(".dock-rail-expanded, .dock-rail-compact");
      if (rail) {
        const width = rail.classList.contains("dock-rail-compact") ? 40 : 320;
        const x = (projected ? 1010 : 1708) - width;
        return new DOMRect(x, 130, width, this.matches("[data-dock-card]") ? 46 : 700);
      }
      return new DOMRect(1720, 80, 480, 884);
    });
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(function(this: HTMLElement) {
      return [this.getBoundingClientRect()] as unknown as DOMRectList;
    });
    const bootstrap = vi.fn();
    await mount(preview, client({ bootstrap }), resizes);
    fireEvent.click(screen.getByRole("button", { name: /^Conversation tools$/ }));
    await waitFor(() => expect(document.querySelector(".dock-rail-expanded")).not.toBeNull());
    Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: () => [] });
    const body = document.querySelector<HTMLElement>(".cw-main-conversation .cw-document")!;
    const editor = body.querySelector<HTMLElement>("[contenteditable=true]")!;
    editor.textContent = "工具卡吸附保留草稿"; fireEvent.input(editor);
    const calls = bootstrap.mock.calls.length;
    for (const cancel of [true, false]) {
      const source = document.querySelector('.dock-rail-expanded [data-dock-card="environment"] .dock-card-title')!;
      fireEvent.pointerDown(source, { button: 0, clientX: 1450, clientY: 146 });
      fireEvent.pointerMove(window, { clientX: 350, clientY: 440 });
      await waitFor(() => expect(ghost()?.style.left).toBe("328px"));
      act(() => { for (const deliver of resizes) deliver(); });
      expect(source.isConnected).toBe(true);
      fireEvent.pointerMove(window, { clientX: 352, clientY: 442 });
      expect(document.querySelector(".cw-main-conversation .cw-document")).toBe(body);
      if (cancel) fireEvent.keyDown(window, { key: "Escape" });
      else fireEvent.pointerUp(window, { clientX: 352, clientY: 442 });
      await waitFor(() => expect(ghost()).toBeNull());
      act(() => { for (const deliver of resizes) deliver(); });
      await waitFor(() => expect(body.closest(cancel ? ".cw-main-conversation" : ".cw-snap-surface .dock-conversation-window")).not.toBeNull());
      if (cancel) await waitFor(() => expect(document.querySelector(".dock-rail-expanded")).not.toBeNull());
      else expect(document.querySelector('.cw-snap-surface [data-dock-float] [data-dock-slot="environment"]')).not.toBeNull();
      expect(body.querySelector("[contenteditable=true]")).toBe(editor);
      expect(editor.textContent).toBe("工具卡吸附保留草稿");
    }
    expect(bootstrap).toHaveBeenCalledTimes(calls);
  });
  it.each([false, true])("previews and docks the context viewer beside a full-height main conversation without recreating it (preview=%s)", async preview => {
    await mount(preview);
    const canvas = document.querySelector<HTMLElement>("[data-conversation-canvas]")!;
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(300, 40, 1100, 800));
    vi.spyOn(document.querySelector<HTMLElement>("[data-dock-workbench]")!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 40, 1400, 900));
    Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: vi.fn(() => []) });
    const main = document.querySelector<HTMLElement>(".cw-main-conversation")!;
    const body = main.querySelector<HTMLElement>(".cw-document")!;
    const editor = body.querySelector<HTMLElement>("[contenteditable=true]")!;
    editor.textContent = "上下文窗口迁移保留草稿"; fireEvent.input(editor);
    fireEvent.click(screen.getByRole("button", { name: "Context Composition Details" }));
    fireEvent.click(screen.getByRole("button", { name: "Open Context Viewer" }));
    await waitFor(() => expect(document.querySelector("[data-dock-modal]")).not.toBeNull());
    const source = document.querySelector<HTMLElement>("[data-dock-modal] .dock-float-titlebar")!;
    const before = main.style.cssText;
    const start = () => {
      fireEvent.pointerDown(source, { button: 0, clientX: 650, clientY: 180 });
      fireEvent.pointerMove(window, { clientX: 360, clientY: 100 });
    };
    start();
    await waitFor(() => expect(ghost()?.style.height).toBe("400px"));
    expect(main.style.cssText).toBe(before);
    expect(main.querySelector(".cw-document")).toBe(body);
    expect(document.querySelectorAll(".topbar")).toHaveLength(1);
    fireEvent.keyDown(window, { key: "Control", ctrlKey: true, metaKey: true });
    await waitFor(() => expect(ghost()).toBeNull());
    expect(main.querySelector(".cw-document")).toBe(body);
    fireEvent.keyUp(window, { key: "Control", ctrlKey: false, metaKey: false });
    await waitFor(() => expect(ghost()).not.toBeNull());
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(ghost()).toBeNull());
    expect(main.querySelector(".cw-document")).toBe(body);
    expect(body.querySelector("[contenteditable=true]")).toBe(editor);
    expect(editor.textContent).toBe("上下文窗口迁移保留草稿");
    start();
    fireEvent.pointerUp(window, { clientX: 360, clientY: 100 });
    await waitFor(() => expect(document.querySelectorAll(".cw-snap-surface > .dock-float")).toHaveLength(2));
    await waitFor(() => expect(document.querySelector(".dock-drag-preview")).toBeNull());
    expect(ghost()).toBeNull();
    expect(document.querySelector(".cw-main-conversation")).toBeNull();
    expect(body.closest<HTMLElement>(".dock-conversation-window")?.style.height).toBe("800px");
    expect(document.querySelector<HTMLElement>(".cw-snap-surface > [data-dock-float]")?.style.height).toBe("400px");
    expect(body.querySelector("[contenteditable=true]")).toBe(editor);
    expect(editor.textContent).toBe("上下文窗口迁移保留草稿");
    expect(document.querySelectorAll("#sidebar, #sidePanel, #bottomPanel, .bp-reveal")).toHaveLength(4);
  });
  it.each(["left", "right"])("preserves the opposite quarter during %s full-height drag preview, cancellation and drop", async side => {
    await mount(true);
    const canvas = document.querySelector<HTMLElement>("[data-conversation-canvas]")!;
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(300, 40, 1100, 800));
    const quarterX = side === "right" ? 360 : 1340;
    const edgeX = side === "right" ? 1388 : 312;
    const body = document.querySelector<HTMLElement>(".cw-main-conversation .cw-document")!;
    fireEvent.pointerDown(document.querySelector(".topbar")!, { button: 0, clientX: 800, clientY: 30 });
    fireEvent.pointerMove(window, { clientX: quarterX, clientY: 100 });
    fireEvent.pointerUp(window, { clientX: quarterX, clientY: 100 });
    await waitFor(() => expect(document.querySelector(".dock-drag-preview")).toBeNull());
    const before = body.closest<HTMLElement>(".dock-conversation-window")!;
    const rectangle = { left: before.style.left, top: before.style.top, width: before.style.width, height: before.style.height };
    expect(rectangle.height).toBe("400px");
    const row = () => [...document.querySelectorAll("#projectList .thread")].find(element => element.textContent?.includes("Audit and fix"))!;
    const begin = () => {
      fireEvent.pointerDown(row(), { button: 0, clientX: 180, clientY: 250 });
      fireEvent.pointerMove(window, { clientX: edgeX, clientY: 440 });
    };
    begin();
    await waitFor(() => expect(ghost()?.style.height).toBe("800px"));
    expect(before.style.height).toBe("400px");
    fireEvent.keyDown(window, { key: "Escape" });
    expect({ left: before.style.left, top: before.style.top, width: before.style.width, height: before.style.height }).toEqual(rectangle);
    begin();
    fireEvent.pointerUp(window, { clientX: edgeX, clientY: 440 });
    await waitFor(() => expect(document.querySelectorAll(".cw-snap-surface > .dock-conversation-window")).toHaveLength(2));
    const preserved = body.closest<HTMLElement>(".dock-conversation-window")!;
    expect({ left: preserved.style.left, top: preserved.style.top, width: preserved.style.width, height: preserved.style.height }).toEqual(rectangle);
    const incoming = [...document.querySelectorAll<HTMLElement>(".cw-snap-surface > .dock-conversation-window")].find(frame => !frame.contains(body))!;
    expect(incoming.style.height).toBe("800px");
  });
  it("snaps conversations and tool windows well inside the edge and retains previews through pointer drift", async () => {
    await mount(true);
    const canvas = document.querySelector<HTMLElement>("[data-conversation-canvas]")!;
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(300, 40, 1100, 800));
    vi.spyOn(document.querySelector<HTMLElement>("[data-dock-workbench]")!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 40, 1400, 900));
    const row = [...document.querySelectorAll("#projectList .thread")].find(element => element.textContent?.includes("Audit and fix"))!;
    fireEvent.pointerDown(row, { button: 0, clientX: 180, clientY: 250 });
    fireEvent.pointerMove(window, { clientX: 320, clientY: 440 });
    await waitFor(() => expect(ghost()?.style.width).toBe("550px"));
    fireEvent.pointerMove(window, { clientX: 335, clientY: 440 });
    fireEvent.pointerUp(window, { clientX: 335, clientY: 440 });
    await waitFor(() => expect(document.querySelectorAll(".cw-snap-surface > .dock-conversation-window")).toHaveLength(2));
    await waitFor(() => expect(document.querySelector(".dock-drag-preview")).toBeNull());
    await waitFor(() => expect(document.querySelector(".cw-content-loading")).toBeNull());
    Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: vi.fn(() => []) });
    const terminal = document.querySelector('#bottomPanel [data-dock-tab="terminal"] [role="tab"]')!;
    fireEvent.pointerDown(terminal, { button: 0, clientX: 600, clientY: 850 });
    fireEvent.pointerMove(window, { clientX: 360, clientY: 100 });
    await waitFor(() => expect(ghost()?.style.height).toBe("400px"));
    fireEvent.pointerMove(window, { clientX: 380, clientY: 100 });
    fireEvent.keyDown(window, { key: "Control", ctrlKey: true, metaKey: true });
    await waitFor(() => expect(ghost()).toBeNull());
    fireEvent.keyUp(window, { key: "Control", ctrlKey: false, metaKey: false });
    fireEvent.pointerMove(window, { clientX: 360, clientY: 100 });
    await waitFor(() => expect(ghost()?.style.height).toBe("400px"));
    fireEvent.pointerUp(window, { clientX: 380, clientY: 100 });
    await waitFor(() => expect(document.querySelectorAll(".cw-snap-surface > .dock-float")).toHaveLength(3));
    expect(document.querySelectorAll('#bottomPanel [data-dock-tab="terminal"]')).toHaveLength(0);
    expect(document.querySelectorAll("#sidebar, #sidePanel, #bottomPanel, .bp-reveal")).toHaveLength(4);
  });
  it.each([false, true])("shows the full canvas when a tool is dragged to maximize (preview=%s)", async preview => {
    await mount(preview);
    const canvas = document.querySelector<HTMLElement>("[data-conversation-canvas]")!;
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(300, 40, 1100, 800));
    vi.spyOn(document.querySelector<HTMLElement>("[data-dock-workbench]")!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 40, 1400, 900));
    Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: () => [] });
    const terminal = document.querySelector('#bottomPanel [data-dock-tab="terminal"] [role="tab"]')!;
    fireEvent.pointerDown(terminal, { button: 0, clientX: 600, clientY: 850 });
    fireEvent.pointerMove(window, { clientX: 850, clientY: 60 });
    await waitFor(() => expect(ghost()?.style.width).toBe("1100px"));
    expect(ghost()?.style.height).toBe("800px");
    fireEvent.pointerUp(window, { clientX: 850, clientY: 60 });
    await waitFor(() => expect(document.querySelector(".dock-float.is-maximized")).not.toBeNull());
  });
  it("returns from a window preview to the conversation tools under the pointer", async () => {
    await mount(true);
    const canvas = document.querySelector<HTMLElement>("[data-conversation-canvas]")!;
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(300, 40, 1100, 800));
    vi.spyOn(document.querySelector<HTMLElement>("[data-dock-workbench]")!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 40, 1400, 900));
    fireEvent.click(screen.getByRole("button", { name: /^Conversation tools$/ }));
    const rail = await waitFor(() => {
      const element = document.querySelector<HTMLElement>(".dock-rail-expanded, .dock-rail-compact");
      expect(element).not.toBeNull();
      return element!;
    });
    const list = rail.querySelector<HTMLElement>('.dock-card-list[data-dock-cards="rail"], .dock-rail-icon-list')!;
    const toolbar = rail.querySelector<HTMLElement>(".dock-rail-toolbar")!;
    vi.spyOn(rail, "getBoundingClientRect").mockReturnValue(new DOMRect(1080, 40, 320, 800));
    vi.spyOn(list, "getBoundingClientRect").mockReturnValue(new DOMRect(1080, 80, 320, 760));
    vi.spyOn(list, "getClientRects").mockReturnValue([new DOMRect(1080, 80, 320, 760)] as unknown as DOMRectList);
    Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: (x: number) => x >= 1080 ? [toolbar] : [] });
    const terminal = document.querySelector('#bottomPanel [data-dock-tab="terminal"] [role="tab"]')!;
    fireEvent.pointerDown(terminal, { button: 0, clientX: 600, clientY: 850 });
    fireEvent.pointerMove(window, { clientX: 360, clientY: 100 });
    await waitFor(() => expect(ghost()).not.toBeNull());
    fireEvent.pointerMove(window, { clientX: 1300, clientY: 60 });
    await waitFor(() => expect(ghost()?.dataset.destination).toBe("rail"));
    fireEvent.keyDown(window, { key: "Escape" });
  });
  it.each([false, true])("restores the expanded rail before hit-testing a drag from the right sidebar (preview=%s)", async preview => {
    const resizes = new Set<() => void>();
    vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function(this: Element) {
      return this.matches(".adaptive-workbench") ? this.closest(".dock-layout-preview") ? 694 : 1392 : 0;
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function(this: HTMLElement) {
      if (this.matches("[data-dock-workbench]")) return new DOMRect(56, 36, 2144, 964);
      if (this.matches(".cw-navigation-slot")) return new DOMRect(0, 36, 56, 964);
      if (this.matches("[data-conversation-canvas]")) return new DOMRect(328, 80, 1392, 884);
      const projected = !!this.closest(".dock-layout-preview");
      if (this.matches(".adaptive-workbench, .convo-wrap")) return new DOMRect(328, 80, projected ? 694 : 1392, 884);
      const rail = this.closest(".dock-rail-expanded, .dock-rail-compact");
      if (rail) {
        const compact = rail.classList.contains("dock-rail-compact");
        const width = compact ? 40 : 320;
        const x = (projected ? 1010 : 1708) - width;
        if (this === rail) return new DOMRect(x, 88, width, 864);
        const card = this.closest<HTMLElement>("[data-dock-card]");
        const index = card ? [...card.parentElement!.children].indexOf(card) : 0;
        return new DOMRect(x + 1, 130 + index * 56, width - 2, card ? 46 : 700);
      }
      return new DOMRect(1720, 80, 480, 884);
    });
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(function(this: HTMLElement) {
      return [this.getBoundingClientRect()] as unknown as DOMRectList;
    });
    await mount(preview, client(), resizes);
    fireEvent.click(screen.getByRole("button", { name: /^Conversation tools$/ }));
    await waitFor(() => expect(document.querySelector(".dock-rail-expanded")).not.toBeNull());
    Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: (x: number, y: number) => {
      const list = document.querySelector('.dock-card-list[data-dock-cards="rail"], .dock-rail-icon-list');
      const rect = list?.getBoundingClientRect();
      return rect && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom ? [list!] : [];
    } });
    const body = document.querySelector(".cw-main-conversation .cw-document");
    const git = document.querySelector('#sidePanel [data-dock-tab="git"] [role="tab"]')!;
    for (const cancel of [true, false]) {
      fireEvent.pointerDown(git, { button: 0, clientX: 1880, clientY: 96 });
      fireEvent.pointerMove(window, { clientX: 1690, clientY: 400 });
      await waitFor(() => expect(ghost()?.dataset.destination).toBe("rail"));
      expect(ghost()?.dataset.snapKey).toBeUndefined();
      fireEvent.pointerMove(window, { clientX: 1710, clientY: 400 });
      await waitFor(() => expect(ghost()).not.toBeNull());
      const snapped = ghost();
      for (const x of [1709, 1711, 1710]) {
        fireEvent.pointerMove(window, { clientX: x, clientY: 400 });
        await new Promise(requestAnimationFrame);
        expect(ghost()).toBe(snapped);
        expect(ghost()?.dataset.destination).toBe("snap");
      }
      act(() => { for (const deliver of resizes) deliver(); });
      expect(document.querySelector(".dock-rail-expanded")).not.toBeNull();
      fireEvent.pointerMove(window, { clientX: 1651, clientY: 400 });
      await waitFor(() => expect(ghost()?.dataset.destination).toBe("rail"));
      expect(ghost()?.style.width).toBe("318px");
      if (cancel) fireEvent.keyDown(window, { key: "Escape" });
      else fireEvent.pointerUp(window, { clientX: 1651, clientY: 400 });
      await waitFor(() => expect(ghost()).toBeNull());
      expect(document.querySelector(".cw-main-conversation .cw-document")).toBe(body);
      expect(document.querySelector('.dock-rail-expanded [data-dock-card="git-quick"]') !== null).toBe(!cancel);
    }
  });
  it.each([false, true])("opens a sidebar conversation in another window without replacing the focused body (preview=%s)", async preview => {
    await mount(preview);
    if (!preview) await waitFor(() => expect([...document.querySelectorAll("#projectList .thread")].some(row => row.textContent?.includes("Second conversation"))).toBe(true));
    const body = document.querySelector(".cw-main-conversation .cw-document")!;
    drag(document.querySelector(".topbar")!);
    await waitFor(() => expect(document.querySelector(".dock-drag-preview")).toBeNull());
    const first = body.closest<HTMLElement>(".dock-conversation-window")!;
    const firstEditor = first.querySelector<HTMLElement>("[contenteditable=true]")!;
    firstEditor.focus(); firstEditor.textContent = "First window draft"; fireEvent.input(firstEditor);
    const rowTitle = preview ? "Audit and fix OSS" : "Second conversation";
    const row = () => [...document.querySelectorAll("#projectList .thread")].find(element => element.textContent?.includes(rowTitle))!;
    fireEvent.click(row());
    await waitFor(() => expect(document.querySelectorAll(".dock-conversation-window")).toHaveLength(2));
    await waitFor(() => expect(document.querySelector(".cw-content-loading")).toBeNull());
    expect(first.querySelector(".cw-document")).toBe(body);
    const second = [...document.querySelectorAll<HTMLElement>(".dock-conversation-window")].find(element => element !== first)!;
    const secondEditor = second.querySelector<HTMLElement>("[contenteditable=true]")!;
    secondEditor.focus(); secondEditor.textContent = "Second window draft"; fireEvent.input(secondEditor);
    fireEvent.pointerDown(firstEditor); firstEditor.focus();
    const owners = [...document.querySelectorAll<HTMLElement>(".dock-conversation-window .cw-document")].map(element => element.dataset.conversationDocument);
    fireEvent.click(row());
    expect(document.querySelectorAll(".dock-conversation-window")).toHaveLength(2);
    expect(second.contains(document.activeElement)).toBe(true);
    expect(firstEditor.textContent).toBe("First window draft");
    expect(secondEditor.textContent).toBe("Second window draft");
    expect([...document.querySelectorAll<HTMLElement>(".dock-conversation-window .cw-document")].map(element => element.dataset.conversationDocument)).toEqual(owners);
    expect(document.querySelectorAll("#sidebar, #sidePanel, #bottomPanel, .bp-reveal")).toHaveLength(4);
  });
  it("offers a workspace launcher that brings the existing conversation back without recreating its editor", async () => {
    await mount(true);
    const editor = document.querySelector<HTMLElement>("[contenteditable=true]")!;
    editor.textContent = "空白工作区保留草稿"; fireEvent.input(editor);
    drag(document.querySelector(".topbar")!);
    await waitFor(() => expect(document.querySelector(".dock-drag-preview")).toBeNull());
    const empty = screen.getByRole("region", { name: "Conversation workspace" });
    expect(within(empty).getByRole("button", { name: "New conversation window" })).toBeDefined();
    fireEvent.click(within(empty).getByRole("button", { name: "Bring conversation back" }));
    expect(document.querySelector(".cw-idle")).toBeNull();
    expect(document.querySelector(".cw-main-conversation [contenteditable=true]")).toBe(editor);
    expect(editor.textContent).toBe("空白工作区保留草稿");
  });
  it("keeps the shell and cached directory present during delayed context loading without reconnecting on focus", async () => {
    const context = Promise.withResolvers<void>(), archive = Promise.withResolvers<void>();
    const bootstrap = vi.fn(), openContext = vi.fn();
    await mount(false, client({ delayContext: context.promise, delayTranscript: archive.promise, bootstrap, openContext }));
    await waitFor(() => expect([...document.querySelectorAll("#projectList .thread")].some(row => row.textContent?.includes("Second conversation"))).toBe(true));
    const main = document.querySelector<HTMLElement>(".cw-main-conversation")!;
    const rows = document.querySelectorAll("#projectList .thread").length;
    drag([...document.querySelectorAll("#projectList .thread")].find(row => row.textContent?.includes("Second conversation"))!);
    await waitFor(() => expect(openContext).toHaveBeenCalledTimes(1));
    expect(document.querySelectorAll("#sidebar, #sidePanel, #bottomPanel, .bp-reveal")).toHaveLength(4);
    expect(document.querySelectorAll("#projectList .thread").length).toBeGreaterThanOrEqual(rows);
    expect(document.querySelectorAll(".topbar")).toHaveLength(1);
    expect(document.querySelector(".dock-conversation-window .cw-content-loading")).not.toBeNull();
    expect(document.querySelector(".dock-conversation-window .topbar")).toBeNull();
    expect(screen.queryByText("Requesting bootstrap…")).toBeNull();
    const floating = document.querySelector<HTMLElement>(".dock-conversation-window")!;
    await act(async () => archive.resolve());
    await waitFor(() => expect(floating.querySelector(".convo-body")?.textContent).toContain("world"));
    expect(floating.querySelector(".cw-content-loading")).toBeNull();
    expect(floating.querySelector("#appRoot")?.getAttribute("aria-busy")).toBe("true");
    await act(async () => context.resolve());
    await waitFor(() => expect(floating.querySelector("#appRoot")?.getAttribute("aria-busy")).toBe("false"));
    const calls = bootstrap.mock.calls.length;
    for (let index = 0; index < 3; index++) { fireEvent.pointerDown(main); fireEvent.pointerDown(floating); }
    drag(floating.querySelector(".dock-float-titlebar")!, true);
    expect(openContext.mock.calls.filter(([scope]) => scope.sessionId)).toHaveLength(1);
    expect(bootstrap).toHaveBeenCalledTimes(calls);
  });
  it("maximizes the last visible conversation back to the ordinary main area with the same editor", async () => {
    await mount(true);
    const editor = document.querySelector<HTMLElement>("[contenteditable=true]")!;
    editor.textContent = "单窗还原保留草稿"; fireEvent.input(editor);
    drag(document.querySelector(".topbar")!);
    await waitFor(() => expect(document.querySelector(".dock-conversation-window")).not.toBeNull());
    const frame = document.querySelector<HTMLElement>(".dock-conversation-window")!;
    fireEvent.click(within(frame).getByRole("button", { name: "Maximize window" }));
    await waitFor(() => expect(document.querySelector(".dock-conversation-window")).toBeNull());
    expect(document.querySelector(".cw-main-conversation [contenteditable=true]")).toBe(editor);
    expect(editor.textContent).toBe("单窗还原保留草稿");
    expect(document.querySelectorAll(".topbar")).toHaveLength(1);
  });
  it("retains the original single conversation chrome without a second title or layout toolbar", async () => {
    await mount();
    expect(document.querySelectorAll(".topbar")).toHaveLength(1);
    expect(document.querySelectorAll(".dock-conversation-window, .cw-layoutbar, .cw-view-title, .cw-split")).toHaveLength(0);
    expect(document.querySelectorAll("#sidebar")).toHaveLength(1);
    expect(document.querySelectorAll("#sidePanel")).toHaveLength(1);
    expect(document.querySelectorAll("#bottomPanel")).toHaveLength(1);
    expect(document.querySelectorAll(".bp-reveal")).toHaveLength(1);
    expect(document.querySelector(".bp-reveal")?.closest(".cw-canvas")).not.toBeNull();
    expect(document.querySelector(".topbar")?.closest(".cw-conversation-title-slot")).not.toBeNull();
    expect(document.querySelector("#sidePanel")?.closest(".cw-right-slot")).not.toBeNull();
  });
  it("drags an original sidebar row into a float while keeping one shared left, right and bottom region", async () => {
    await mount();
    await waitFor(() => expect(document.querySelector("#projectList .thread")).not.toBeNull());
    const first = document.querySelector(".cw-main-conversation .cw-document")!;
    drag(document.querySelector("#projectList .thread")!);
    await waitFor(() => expect(document.querySelectorAll("#workbench")).toHaveLength(2));
    expect(document.querySelector(".cw-main-conversation .cw-document")).toBe(first);
    expect(document.querySelectorAll(".dock-conversation-window > .dock-float-titlebar")).toHaveLength(1);
    expect(document.querySelectorAll(".dock-conversation-window > .dock-float-resizer")).toHaveLength(8);
    expect(document.querySelectorAll("#sidebar")).toHaveLength(1);
    expect(document.querySelectorAll("#sidePanel")).toHaveLength(1);
    expect(document.querySelectorAll("#bottomPanel")).toHaveLength(1);
    expect(document.querySelectorAll(".bp-reveal")).toHaveLength(1);
    const floating = document.querySelector<HTMLElement>(".dock-conversation-window")!;
    expect(floating.querySelector("#sidebar, #sidePanel, #bottomPanel, .bp-reveal, .topbar")).toBeNull();
    expect(document.querySelectorAll(".topbar")).toHaveLength(1);
    expect(document.querySelector<HTMLElement>(".cw-shared-conversationTitle")?.dataset.conversationOwner).toBe(floating.querySelector<HTMLElement>(".cw-document")!.dataset.conversationDocument);
    await new Promise(resolve => setTimeout(resolve, 0));
    const workbenchWidth = vi.spyOn(document.querySelector<HTMLElement>(".cw-workbench")!, "clientWidth", "get").mockReturnValue(700);
    const workspace = document.querySelector<HTMLElement>(".conversation-workspace")!;
    const preferredWidth = workspace.style.getPropertyValue("--panel-w");
    const wasSideOpen = document.querySelector("#sidePanel")!.classList.contains("open");
    fireEvent.click(document.querySelector(".topbar [data-dock-entry=right]")!);
    expect(document.querySelector("#sidePanel")?.classList.contains("open")).toBe(!wasSideOpen);
    if (wasSideOpen) fireEvent.click(document.querySelector(".topbar [data-dock-entry=right]")!);
    expect(document.querySelector("#sidePanel")?.classList.contains("open")).toBe(true);
    expect(document.querySelector("#spResizer")?.getAttribute("aria-valuenow")).toBe("360");
    expect(workspace.style.getPropertyValue("--panel-w")).toBe(preferredWidth);
    workbenchWidth.mockReturnValue(1400);
    fireEvent.keyDown(document.querySelector("#spResizer")!, { key: "End" });
    expect(document.querySelector("#spResizer")?.getAttribute("aria-valuenow")).toBe("840");
    expect(document.querySelector("#spResizer")?.getAttribute("aria-valuemax")).toBe("840");
    const panelResizer = document.querySelector<HTMLElement>("#spResizer")!;
    panelResizer.setPointerCapture = vi.fn();
    vi.spyOn(document.querySelector<HTMLElement>("#sidePanel")!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 840, 800));
    fireEvent.pointerDown(panelResizer, { button: 0, clientX: 200 });
    fireEvent.pointerMove(panelResizer, { clientX: 300 });
    await waitFor(() => expect(document.querySelector<HTMLElement>(".conversation-workspace")!.style.getPropertyValue("--panel-w")).toBe("740px"));
    fireEvent.pointerMove(panelResizer, { clientX: 50 });
    await waitFor(() => expect(document.querySelector<HTMLElement>(".conversation-workspace")!.style.getPropertyValue("--panel-w")).toBe("840px"));
    fireEvent.pointerUp(panelResizer);
    const ownedDocument = floating.querySelector<HTMLElement>(".cw-document")!.dataset.conversationDocument;
    const originalBounds = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function(this: HTMLElement) {
      return this.classList.contains("adaptive-workbench") ? new DOMRect(300, 40, 600, 600) : originalBounds.call(this);
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    fireEvent.click(within(floating).getByRole("button", { name: "Conversation window options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Offline token counter" }));
    await waitFor(() => expect(document.querySelector("[data-dock-float] .dock-float-titlebar")).not.toBeNull());
    await waitFor(() => expect(document.querySelectorAll("#projectList .thread").length).toBeGreaterThan(1));
    drag(document.querySelectorAll("#projectList .thread")[1]!);
    await waitFor(() => expect(document.querySelectorAll("#workbench")).toHaveLength(3));
    fireEvent.pointerDown(first);
    expect(document.querySelector<HTMLElement>(".cw-shared-sidebar")?.dataset.conversationOwner).toBe((first as HTMLElement).dataset.conversationDocument);
    expect(document.querySelector<HTMLElement>(".cw-shared-right")?.dataset.conversationOwner).toBe((first as HTMLElement).dataset.conversationDocument);
    expect(document.querySelector("#spResizer")?.getAttribute("aria-valuenow")).toBe("840");
    const conversationOrder = Number(floating.style.zIndex);
    fireEvent.pointerDown(document.querySelector("[data-dock-float] .dock-float-titlebar")!);
    expect(document.querySelector<HTMLElement>(".cw-shared-sidebar")?.dataset.conversationOwner).toBe(ownedDocument);
    expect(document.querySelector<HTMLElement>(".cw-shared-right")?.dataset.conversationOwner).toBe(ownedDocument);
    expect(document.querySelector<HTMLElement>(".cw-shared-bottom")?.dataset.conversationOwner).toBe(ownedDocument);
    expect(document.querySelector<HTMLElement>(".cw-shared-conversationTitle")?.dataset.conversationOwner).toBe(ownedDocument);
    expect(Number(floating.style.zIndex)).toBeLessThanOrEqual(conversationOrder);
    expect(document.querySelectorAll("#sidePanel, #bottomPanel, .bp-reveal")).toHaveLength(3);
    const bottomPanel = document.querySelector("#bottomPanel")!;
    const wasClosed = bottomPanel.classList.contains("closed");
    fireEvent.click(document.querySelector(".bp-reveal")!);
    expect(bottomPanel.classList.contains("closed")).toBe(!wasClosed);
    expect(document.querySelector<HTMLElement>(".cw-shared-bottom")?.dataset.conversationOwner).toBe(ownedDocument);
    const tool = document.querySelector<HTMLElement>("[data-dock-float]")!;
    expect(Number(tool.style.zIndex)).toBeGreaterThan(Math.max(...[...document.querySelectorAll<HTMLElement>(".dock-conversation-window")].map(frame => Number(frame.style.zIndex))));
    const engineCount = collectRendererResources()["engines.active"]!;
    fireEvent.click(within(floating).getByRole("button", { name: "Close conversation view" }));
    await waitFor(() => expect(floating.isConnected).toBe(false));
    await waitFor(() => expect(tool.isConnected).toBe(true));
    const remainingEditors = [...document.querySelectorAll("[contenteditable=true]")];
    const retainedOwner = () => [...document.querySelectorAll<HTMLElement>(".cw-document")].find(node => node.dataset.conversationDocument === ownedDocument);
    expect(retainedOwner()?.isConnected).toBe(true);
    expect(retainedOwner()?.querySelector("[contenteditable=true]")).toBeNull();
    await waitFor(() => expect(collectRendererResources()["engines.active"]).toBe(engineCount - 1));
    await waitFor(() => expect(window.ompSessionPerf.snapshot(true).counters["real.detachedNodes"]).toBe(0));
    fireEvent.pointerDown(tool);
    expect(document.querySelector<HTMLElement>(".cw-shared-conversationTitle")?.dataset.conversationOwner).toBe(ownedDocument);
    expect(document.querySelector<HTMLElement>(".cw-shared-right")?.dataset.conversationOwner).toBe(ownedDocument);
    fireEvent.click(within(tool).getByRole("button", { name: "Hide window group" }));
    await waitFor(() => expect(retainedOwner()).toBeUndefined());
    for (const editor of remainingEditors) expect(editor.isConnected).toBe(true);
    expect(window.ompSessionPerf.snapshot(true).counters["real.detachedNodes"]).toBe(0);
  }, 10_000);
  it("expands, collapses and re-expands the active project from its sidebar row", async () => {
    // Regression: the toggle routed a collapsed project through selectProject,
    // which returned early for the already-active workspace before expanding,
    // so once collapsed the active project could never be opened again.
    localStorage.setItem("omp.sidebar.expandedProjects", JSON.stringify({ expandedProjects: [] }));
    await mount(false, client({ reportActiveProject: true }));
    const head = () => [...document.querySelectorAll<HTMLElement>("#projectList .project-head")].find(node => node.textContent?.includes("First project"));
    await waitFor(() => expect(head()?.getAttribute("aria-expanded")).toBe("false"));
    fireEvent.click(head()!);
    await waitFor(() => expect(head()?.getAttribute("aria-expanded")).toBe("true"));
    fireEvent.click(head()!);
    await waitFor(() => expect(head()?.getAttribute("aria-expanded")).toBe("false"));
    fireEvent.click(head()!);
    await waitFor(() => expect(head()?.getAttribute("aria-expanded")).toBe("true"));
  });
  it("keeps the original preview project and conversation rows when opening and focusing floats", async () => {
    const savedRealLayout = JSON.stringify({ savedRealLayout: true });
    localStorage.setItem(WORKSPACE_STORAGE_KEY, savedRealLayout);
    await mount(true);
    const projectNames = () => [...document.querySelectorAll("#projectList .project-head .p-name")].map(node => node.textContent);
    expect(projectNames()).toEqual(PREVIEW_PROJECTS.map(project => project.name));
    expect(document.querySelector(".cw-directory")).toBeNull();
    expect(screen.queryByRole("button", { name: "刷新目录" })).toBeNull();
    const first = document.querySelector(".cw-main-conversation .cw-document")!;
    drag(within(document.querySelector<HTMLElement>("#projectList")!).getByRole("button", { name: /Audit and fix OSS/ }));
    await waitFor(() => expect(document.querySelector(".dock-conversation-window")).not.toBeNull());
    const floating = document.querySelector(".dock-conversation-window")!;
    const owner = floating.querySelector<HTMLElement>(".cw-document")!.dataset.conversationDocument;
    expect(projectNames()).toEqual(PREVIEW_PROJECTS.map(project => project.name));
    expect(document.querySelectorAll("#sidebar, #sidePanel, #bottomPanel, .bp-reveal")).toHaveLength(4);
    const activeRow = document.querySelector<HTMLElement>("#projectList .thread.active")!;
    fireEvent.pointerDown(first);
    await new Promise(resolve => setTimeout(resolve, 0));
    fireEvent.click([...document.querySelectorAll<HTMLElement>("#projectList .thread")].find(row => row.textContent === activeRow.textContent)!);
    expect(document.querySelector<HTMLElement>(".cw-shared-right")?.dataset.conversationOwner).toBe(owner);
    expect(document.querySelectorAll(".dock-conversation-window")).toHaveLength(1);
    expect(localStorage.getItem(WORKSPACE_STORAGE_KEY)).toBe(savedRealLayout);
  });
  it("drags the main title into the shared window frame and restores the same editor", async () => {
    await mount(true);
    const content = document.querySelector(".cw-document")!;
    const editor = document.querySelector<HTMLElement>("[contenteditable=true]")!;
    editor.textContent = "拖动后保留的草稿"; fireEvent.input(editor);
    const row = document.querySelector("#projectList .thread.active")!;
    drag(row, true);
    expect(document.querySelector(".dock-conversation-window")).toBeNull();
    drag(document.querySelector(".topbar")!);
    await waitFor(() => expect(document.querySelector(".dock-conversation-window .cw-document")).toBe(content));
    expect(document.querySelector("[contenteditable=true]")).toBe(editor);
    expect(editor.textContent).toBe("拖动后保留的草稿");
    expect(document.querySelectorAll("#sidebar, #sidePanel, #bottomPanel, .bp-reveal")).toHaveLength(4);
    expect(document.querySelector("#sidePanel")?.closest(".dock-conversation-window")).toBeNull();
    expect(document.querySelector(".topbar")?.closest(".dock-conversation-window")).toBeNull();
    expect(document.querySelectorAll(".topbar")).toHaveLength(1);
    // A drag suppresses its synthetic click until the next event-loop turn.
    await new Promise(resolve => setTimeout(resolve, 0));
    await waitFor(() => expect(document.querySelector(".dock-drag-preview")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Conversation window options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Return to conversation area" }));
    await waitFor(() => expect(document.querySelector(".cw-main-conversation .cw-document")).toBe(content));
    expect(document.querySelector("[contenteditable=true]")).toBe(editor);
    expect(editor.textContent).toBe("拖动后保留的草稿");
    expect(document.querySelector(".dock-conversation-window")).toBeNull();
    expect(document.querySelector(".topbar")?.closest(".cw-conversation-title-slot")).not.toBeNull();
  });
  it("translates the original frame with its body and complete header and restores them on Escape", async () => {
    await mount(true);
    drag(within(document.querySelector<HTMLElement>("#projectList")!).getByRole("button", { name: /Audit and fix OSS/ }));
    await waitFor(() => expect(document.querySelector('.dock-conversation-window .cw-document #appRoot[aria-busy="false"]')).not.toBeNull());
    await landed();
    const floating = document.querySelector<HTMLElement>("[data-conversation-view].dock-conversation-window")!;
    const body = floating.querySelector<HTMLElement>(".cw-document")!;
    const editor = body.querySelector<HTMLElement>("[contenteditable=true]")!;
    const title = floating.querySelector<HTMLElement>(".cw-window-title-content")!;
    const actions = floating.querySelector<HTMLElement>(".cw-window-actions-content")!;
    const previous = floating.style.cssText;
    editor.textContent = "中文草稿与附件入口"; fireEvent.input(editor);
    fireEvent.pointerDown(floating.querySelector(".dock-float-titlebar")!, { button: 0, clientX: 550, clientY: 200 });
    fireEvent.pointerMove(window, { clientX: 730, clientY: 340 });
    await waitFor(() => expect(document.querySelector(".dock-in-flight .cw-document")).toBe(body));
    expect(floating.classList.contains("dock-in-flight")).toBe(true);
    expect(document.querySelectorAll(`[data-conversation-document="${body.dataset.conversationDocument}"]`)).toHaveLength(1);
    expect(document.querySelector(".dock-in-flight .cw-window-title-content")).toBe(title);
    expect(document.querySelector(".dock-in-flight .cw-window-actions-content")).toBe(actions);
    expect(document.querySelectorAll(".dock-in-flight > .dock-float-titlebar")).toHaveLength(1);
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(document.querySelector(".dock-in-flight")).toBeNull());
    expect(floating.querySelector(".cw-document")).toBe(body);
    expect(floating.querySelector(".cw-window-title-content")).toBe(title);
    expect(floating.style.cssText).toBe(previous);
    expect(body.querySelector("[contenteditable=true]")).toBe(editor);
    expect(editor.textContent).toBe("中文草稿与附件入口");
  });
  it("reuses the current conversation when its original sidebar row is dragged out", async () => {
    await mount(true);
    const body = document.querySelector<HTMLElement>(".cw-main-conversation .cw-document")!;
    const editor = body.querySelector("[contenteditable=true]");
    await waitFor(() => expect(document.querySelector("#projectList .thread.active")).not.toBeNull());
    drag(document.querySelector("#projectList .thread.active")!);
    await waitFor(() => expect(document.querySelector(".dock-drag-preview")).toBeNull());
    expect(document.querySelector(".cw-main-conversation")).toBeNull();
    expect(document.querySelectorAll("[data-conversation-view].dock-conversation-window")).toHaveLength(1);
    expect(document.querySelectorAll("[data-conversation-document]")).toHaveLength(1);
    expect(document.querySelector(".dock-conversation-window .cw-document")).toBe(body);
    expect(body.querySelector("[contenteditable=true]")).toBe(editor);
  });
  it("clicking the unsent draft row reopens the draft document with its composer text", async () => {
    // A fresh context gets its own Runtime session, which the Host reports in the
    // context bootstrap; the document ref must be re-keyed to that session, or the
    // sidebar draft row (keyed by session id) opens a new empty document and the
    // per-document composer book no longer shares the draft.
    await mount(false, client({ reportContextSession: true }));
    const project = sidebarProject("First project").closest(".project-head-row")!;
    fireEvent.click(project.querySelector("button[aria-label='New chat in this project']")!);
    const editor = () => document.querySelector(".cw-main-conversation [contenteditable=true]")!;
    await waitFor(() => expect(editor()).not.toBeNull());
    editor().textContent = "unsent draft row";
    fireEvent.input(editor());
    await waitFor(() => {
      expect([...document.querySelectorAll<HTMLElement>("#projectList .thread")].some(row => row.textContent?.includes("unsent draft row"))).toBe(true);
    });
    // Switch to another conversation; the draft row stays in the sidebar.
    fireEvent.click([...document.querySelectorAll<HTMLElement>("#projectList .thread")].find(row => row.textContent?.includes("Second conversation"))!);
    await waitFor(() => expect(editor().textContent).not.toBe("unsent draft row"));
    expect([...document.querySelectorAll<HTMLElement>("#projectList .thread")].some(row => row.textContent?.includes("unsent draft row"))).toBe(true);
    // Clicking the draft row must reuse the draft document and restore its text;
    // without the ref promotion a new document is opened and its book is empty.
    fireEvent.click([...document.querySelectorAll<HTMLElement>("#projectList .thread")].find(row => row.textContent?.includes("unsent draft row"))!);
    await waitFor(() => expect(editor().textContent).toBe("unsent draft row"));
    // The draft document is presented again as a single conversation (no duplicate window).
    expect(document.querySelectorAll("[data-conversation-document]")).toHaveLength(1);
  });
  it("keeps project expansion shared with background documents (no stale per-document collapse)", async () => {
    // Each document is a full app shell whose AppShell renders the shared
    // sidebar. A document left open in the background (a floating window)
    // keeps its own mounted state; project expansion must be shared per
    // target so focusing such a document does not re-show the stale set it
    // had when it was mounted (the project appearing to "auto-collapse").
    localStorage.setItem("omp.sidebar.expandedProjects", JSON.stringify({ expandedProjects: ["ws-second"] }));
    await mount(false);
    const projectHeader = (name: string) => [...document.querySelectorAll<HTMLElement>("#projectList .project-head")].find(node => node.textContent?.includes(name))!;
    const rowsIn = (project: string) => projectItems(project, ".thread");
    const rowIn = (project: string, title: string) => [...rowsIn(project)].find(row => row.textContent?.includes(title))!;
    // Startup restored memory: the second project is expanded, the first collapsed.
    await waitFor(() => expect(projectHeader("Second project").getAttribute("aria-expanded")).toBe("true"));
    expect(projectHeader("First project").getAttribute("aria-expanded")).toBe("false");
    // Drag a conversation into a floating window: its document stays mounted
    // in the background while the main document keeps working.
    drag(rowIn("Second project", "Second conversation"));
    await waitFor(() => expect(document.querySelector(".dock-conversation-window")).not.toBeNull());
    // Refocus the main document and expand the first project there.
    fireEvent.pointerDown(document.querySelector(".cw-main-conversation")!);
    fireEvent.click(projectHeader("First project"));
    await waitFor(() => expect(projectHeader("First project").getAttribute("aria-expanded")).toBe("true"));
    // Focus the floating document: its sidebar chrome shows the shared
    // expansion state, not the stale set from its mount time.
    fireEvent.pointerDown(document.querySelector(".dock-conversation-window")!);
    await waitFor(() => expect(projectHeader("First project").getAttribute("aria-expanded")).toBe("true"));
  });
  it("keeps the loaded thread count when switching conversations (the 「展开」count survives the document switch)", async () => {
    // 「展开 +N」loads more sessions for the project; the count is shared per
    // target. Clicking a conversation opens a new document whose sidebar must
    // keep the loaded count instead of snapping back to the default 6 (the
    // list appearing to "auto-collapse").
    localStorage.setItem("omp.sidebar.expandedProjects", JSON.stringify({ expandedProjects: ["ws-second"] }));
    await mount(false, client({ historyCount: 8 }));
    const rowsInProject = () => projectItems("Second project", ".thread");
    const loadMore = () => projectItems("Second project", ".load-more")[0] ?? null;
    // Default limit (6) of the 8 sessions: the 「展开」button offers the rest.
    await waitFor(() => expect(rowsInProject().length).toBe(6));
    expect(loadMore()).not.toBeNull();
    fireEvent.click(loadMore()!);
    await waitFor(() => expect(rowsInProject().length).toBe(8));
    expect(loadMore()).toBeNull();
    // Switch to another conversation: the new document keeps the loaded count.
    fireEvent.click([...rowsInProject()].find(row => row.textContent?.includes("Third conversation"))!);
    await waitFor(() => expect(rowsInProject().length).toBe(8));
    expect(loadMore()).toBeNull();
  });
  it("drags main A while the shared title represents B, cancels to B and disables dragging when main is empty", async () => {
    await mount(true);
    const main = document.querySelector<HTMLElement>(".cw-main-conversation")!;
    const body = main.querySelector<HTMLElement>(".cw-document")!;
    const owner = body.dataset.conversationDocument;
    drag(within(document.querySelector<HTMLElement>("#projectList")!).getByRole("button", { name: /Audit and fix OSS/ }));
    await waitFor(() => expect(document.querySelectorAll("[data-conversation-view].dock-conversation-window")).toHaveLength(1));
    const bOwner = document.querySelector<HTMLElement>(".cw-shared-conversationTitle")!.dataset.conversationOwner;
    expect(bOwner).not.toBe(owner);
    drag(document.querySelector(".topbar")!, true);
    expect(document.querySelector<HTMLElement>(".cw-shared-conversationTitle")!.dataset.conversationOwner).toBe(bOwner);
    expect(main.querySelector(".cw-document")).toBe(body);
    drag(document.querySelector(".topbar")!);
    await waitFor(() => expect(document.querySelectorAll("[data-conversation-view].dock-conversation-window")).toHaveLength(2));
    expect(document.querySelector(".cw-main-conversation")).toBeNull();
    expect(document.querySelector<HTMLElement>(".cw-shared-conversationTitle")!.dataset.conversationOwner).toBe(owner);
    expect(body.closest(".dock-conversation-window")).not.toBeNull();
    drag(document.querySelector(".topbar")!);
    expect(document.querySelectorAll("[data-conversation-view].dock-conversation-window")).toHaveLength(2);
    expect(document.querySelectorAll("#sidePanel, #bottomPanel, .bp-reveal")).toHaveLength(3);
  });
  it("snaps B and automatically places main A beside it, resizes together and restores after maximizing", async () => {
    await mount(true);
    const mainBody = document.querySelector<HTMLElement>(".cw-main-conversation .cw-document")!;
    const mainEditor = mainBody.querySelector<HTMLElement>("[contenteditable=true]")!;
    mainEditor.textContent = "并排之后保留"; fireEvent.input(mainEditor);
    drag(within(document.querySelector<HTMLElement>("#projectList")!).getByRole("button", { name: /Audit and fix OSS/ }));
    await waitFor(() => expect(document.querySelector("[data-conversation-view].dock-conversation-window")).not.toBeNull());
    const floating = document.querySelector<HTMLElement>("[data-conversation-view].dock-conversation-window")!;
    await new Promise(resolve => setTimeout(resolve, 0));
    fireEvent.keyDown(within(floating).getByRole("button", { name: "Maximize window" }), { key: "ArrowDown" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Two equal columns · Position 1" }));
    await waitFor(() => expect(floating.isConnected).toBe(false));
    expect(mainBody.closest(".cw-main-conversation")).toBeNull();
    expect(screen.queryByRole("region", { name: "Fill window layout" })).toBeNull();
    await waitFor(() => expect(document.querySelectorAll(".cw-snap-surface > .dock-conversation-window")).toHaveLength(2));
    expect(document.querySelector(".cw-main-conversation")).toBeNull();
    expect(mainBody.querySelector("[contenteditable=true]")).toBe(mainEditor);
    expect(mainEditor.textContent).toBe("并排之后保留");
    const frames = [...document.querySelectorAll<HTMLElement>(".cw-snap-surface > .dock-conversation-window")];
    const before = frames.map(frame => Number.parseFloat(frame.style.width));
    fireEvent.keyDown(screen.getByRole("separator", { name: "Resize window partitions" }), { key: "ArrowRight" });
    const after = frames.map(frame => Number.parseFloat(frame.style.width));
    expect(after[0]! - before[0]!).toBe(-(after[1]! - before[1]!));
    expect(after).not.toEqual(before);
    const a = mainBody.closest<HTMLElement>(".dock-conversation-window")!;
    const b = frames.find(frame => frame !== a)!;
    const previousWidth = a.style.width;
    fireEvent.click(within(a).getByRole("button", { name: "Maximize window" }));
    await waitFor(() => expect(mainBody.closest(".cw-main-conversation.is-maximized")).not.toBeNull());
    // The covered sibling and partition divider stay out of paint/focus while the maximized view covers the canvas.
    expect(b.hidden).toBe(true);
    expect(b.hasAttribute("inert")).toBe(true);
    expect(screen.queryByRole("separator", { name: "Resize window partitions" })).toBeNull();
    // Raising the sibling via its window tab reveals it above the maximized view without losing state.
    const tabs = within(screen.getByRole("tablist", { name: "Window tabs" })).getAllByRole("tab");
    const tabForB = tabs.find(tab => tab.getAttribute("aria-selected") !== "true")!;
    const tabForA = tabs.find(tab => tab.getAttribute("aria-selected") === "true")!;
    fireEvent.click(tabForB);
    await waitFor(() => expect(b.hidden).toBe(false));
    expect(b.hasAttribute("inert")).toBe(false);
    fireEvent.click(tabForA);
    await waitFor(() => expect(b.hidden).toBe(true));
    expect(b.hasAttribute("inert")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Restore window" }));
    await waitFor(() => expect(mainBody.closest(".cw-snap-surface > .dock-conversation-window")?.classList.contains("is-maximized")).toBe(false));
    expect(b.hidden).toBe(false);
    expect(b.hasAttribute("inert")).toBe(false);
    expect(screen.getByRole("separator", { name: "Resize window partitions" })).not.toBeNull();
    expect(mainBody.closest<HTMLElement>(".dock-conversation-window")!.style.width).toBe(previousWidth);
    expect(mainBody.querySelector("[contenteditable=true]")).toBe(mainEditor);
    expect(document.querySelectorAll("#sidebar, #sidePanel, #bottomPanel, .bp-reveal")).toHaveLength(4);
  });
  it("keeps title-menu keyboard input, drag cancellation and window controls independent", async () => {
    await mount(true);
    drag(within(document.querySelector<HTMLElement>("#projectList")!).getByRole("button", { name: /Audit and fix OSS/ }));
    await waitFor(() => expect(document.querySelector(".cw-window-title-menu")).not.toBeNull());
    const floating = document.querySelector<HTMLElement>(".dock-conversation-window")!;
    const title = within(floating).getByRole("button", { name: /Audit and fix OSS/ });
    await new Promise(resolve => setTimeout(resolve, 0));
    fireEvent.keyDown(title, { key: "ArrowDown" });
    expect(screen.getByRole("menuitem", { name: /Fork/ }).hasAttribute("disabled")).toBe(false);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    const editor = floating.querySelector("[contenteditable=true]");
    const rect = floating.style.cssText;
    drag(title, true);
    expect(floating.style.cssText).toBe(rect);
    expect(floating.querySelector("[contenteditable=true]")).toBe(editor);
    fireEvent.doubleClick(title);
    expect(document.querySelector(".cw-main-conversation.is-maximized [contenteditable=true]")).toBe(editor);
    fireEvent.click(screen.getByRole("button", { name: "Restore window" }));
    expect(document.querySelector(".dock-conversation-window [contenteditable=true]")).toBe(editor);
  });
  it("restores the most recently used visible window after close and minimize without reacting to hover", async () => {
    await mount(true);
    const main = document.querySelector<HTMLElement>(".cw-main-conversation")!;
    const mainOwner = main.querySelector<HTMLElement>(".cw-document")!.dataset.conversationDocument;
    drag(within(document.querySelector<HTMLElement>("#projectList")!).getByRole("button", { name: /Audit and fix OSS/ }));
    await waitFor(() => expect(document.querySelectorAll(".dock-conversation-window")).toHaveLength(1));
    const first = document.querySelector<HTMLElement>(".dock-conversation-window")!;
    const owner = first.querySelector<HTMLElement>(".cw-document")!.dataset.conversationDocument;
    drag([...document.querySelectorAll<HTMLElement>("#projectList .thread")].find(row => !row.classList.contains("active") && !row.textContent?.includes("pi-web updates"))!);
    await waitFor(() => expect(document.querySelectorAll(".dock-conversation-window")).toHaveLength(2));
    const second = [...document.querySelectorAll<HTMLElement>(".dock-conversation-window")].find(frame => frame !== first)!;
    const closedEditor = second.querySelector<HTMLElement>("[contenteditable=true]")!;
    const engines = collectRendererResources()["engines.active"] ?? 0;
    fireEvent.pointerDown(first);
    fireEvent.pointerDown(second);
    fireEvent.pointerEnter(main);
    expect(document.querySelector<HTMLElement>(".cw-shared-right")?.dataset.conversationOwner).toBe(second.querySelector<HTMLElement>(".cw-document")!.dataset.conversationDocument);
    fireEvent.click(within(second).getByRole("button", { name: "Close conversation view" }));
    await waitFor(() => expect(document.querySelector<HTMLElement>(".cw-shared-right")?.dataset.conversationOwner).toBe(owner));
    await waitFor(() => expect(closedEditor.isConnected).toBe(false));
    await waitFor(() => expect(collectRendererResources()["engines.active"] ?? 0).toBeLessThan(engines));
    fireEvent.click(within(first).getByRole("button", { name: "Minimize window" }));
    await waitFor(() => expect(document.querySelector<HTMLElement>(".cw-shared-right")?.dataset.conversationOwner).toBe(mainOwner));
    expect(document.querySelectorAll("#sidebar, #sidePanel, #bottomPanel, .bp-reveal")).toHaveLength(4);
  });
  const windows = () => document.querySelectorAll<HTMLElement>("[data-conversation-view].dock-conversation-window");
  const windowTabs = () => within(screen.getByRole("tablist", { name: "Window tabs" })).getAllByRole("tab");
  // A dropped window borrows its body and title until the landing animation ends.
  const landed = () => waitFor(() => expect(document.querySelector(".dock-drag-preview")).toBeNull());
  it("keeps sidebar clicks and project + in main after minimizing a maximized conversation", async () => {
    await mount(false);
    const row = (title: string) => [...document.querySelectorAll("#projectList .thread")].find(el => el.textContent?.includes(title))!;
    await waitFor(() => expect(row("Second conversation")).toBeDefined());
    const main = document.querySelector<HTMLElement>(".cw-main-conversation")!;
    drag(row("Second conversation"));
    await landed();
    fireEvent.click(within(windows()[0]!).getByRole("button", { name: "Maximize window" }));
    fireEvent.click(screen.getByRole("button", { name: "Minimize window" }));
    expect(main.hidden).toBe(false);
    const selected = () => main.querySelector<HTMLElement>(".cw-document")!.dataset.conversationDocument;
    const first = selected();
    fireEvent.click(row("Third conversation"));
    await waitFor(() => expect(selected()).not.toBe(first));
    const third = selected();
    fireEvent.click(within(sidebarProject("First project").closest<HTMLElement>(".project-head-row")!).getByRole("button", { name: "New chat in this project" }));
    await waitFor(() => expect(selected()).not.toBe(third));
    expect(windows()).toHaveLength(0);
    fireEvent.click(row("Second conversation"));
    await waitFor(() => expect(main.hidden).toBe(true));
    expect(windowTabs()).toHaveLength(2);
  });
  it.each([false, true])("stacks maximized conversations above main and returns to their drafts and geometry (preview=%s)", async preview => {
    await mount(preview);
    const row = (title: string) => [...document.querySelectorAll("#projectList .thread")].find(el => el.textContent?.includes(title))!;
    const second = preview ? "Audit and fix OSS" : "Second conversation";
    const third = preview ? "Fix Git Bash" : "Third conversation";
    await waitFor(() => expect(row(second)).toBeDefined());
    const frontEditor = () => document.querySelector(".cw-main-conversation:not([hidden]) [contenteditable=true]");
    const first = frontEditor()!;
    first.textContent = "draft A"; fireEvent.input(first);
    drag(row(second));
    await landed();
    const floating = windows()[0]!;
    const rect = (frame: HTMLElement) => [frame.style.left, frame.style.top, frame.style.width, frame.style.height];
    const before = rect(floating);
    const editor = await waitFor(() => {
      const input = floating.querySelector("[contenteditable=true]");
      expect(input).not.toBeNull();
      return input!;
    });
    editor.textContent = "draft B"; fireEvent.input(editor);
    fireEvent.click(within(floating).getByRole("button", { name: "Maximize window" }));
    expect(windows()).toHaveLength(0);
    expect(frontEditor()).toBe(editor);
    expect(windowTabs()).toHaveLength(2);
    fireEvent.click(windowTabs()[0]!);
    expect(frontEditor()).toBe(first);
    expect(first.textContent).toBe("draft A");
    fireEvent.click(windowTabs()[1]!);
    expect(frontEditor()).toBe(editor);
    fireEvent.click(row(third));
    await waitFor(() => expect(windows()).toHaveLength(1));
    expect(frontEditor()).toBe(editor);
    expect(windowTabs()).toHaveLength(3);
    expect(windows()[0]!.hidden).toBe(false);
    // Focusing the maximized view hides the lower floating window so it cannot bleed through a translucent backdrop.
    fireEvent.click(windowTabs()[1]!);
    await waitFor(() => expect(windows()[0]!.hidden).toBe(true));
    expect(windows()[0]!.hasAttribute("inert")).toBe(true);
    // Raising the floating window from its tab brings it cleanly back on top.
    fireEvent.click(windowTabs()[2]!);
    await waitFor(() => expect(windows()[0]!.hidden).toBe(false));
    expect(windows()[0]!.hasAttribute("inert")).toBe(false);
    fireEvent.click(within(windows()[0]!).getByRole("button", { name: "Close conversation view" }));
    const maximizedTab = () => within(document.querySelector<HTMLElement>(".cw-tab.is-maximized")!);
    for (const language of ["zh", "en", "zh"] as const) {
      await act(async () => { updateAppSettings({ language }); });
      expect(maximizedTab().getByRole("button", { name: language === "zh" ? "还原浮窗" : "Restore window" })).toBeDefined();
      expect(frontEditor()).toBe(editor);
    }
    fireEvent.click(maximizedTab().getByRole("button", { name: "还原浮窗" }));
    expect(frontEditor()).toBe(first);
    expect(rect(windows()[0]!)).toEqual(before);
    expect(windows()[0]!.contains(editor)).toBe(true);
    expect(editor.textContent).toBe("draft B");
  });
  it("moves the breadcrumb into window title rows and lists conversation tabs only once the main area is empty", async () => {
    await mount(true);
    drag(within(document.querySelector<HTMLElement>("#projectList")!).getByRole("button", { name: /Audit and fix OSS/ }));
    await waitFor(() => expect(windows()).toHaveLength(1));
    await landed();
    expect(document.querySelector(".topbar .tb-left")).not.toBeNull();
    expect(screen.queryByRole("tablist", { name: "Window tabs" })).toBeNull();
    expect(document.querySelector(".dock-conversation-window .cw-window-crumb")).toBeNull();
    drag(document.querySelector(".topbar")!);
    await waitFor(() => expect(windows()).toHaveLength(2));
    await landed();
    expect(windowTabs()).toHaveLength(2);
    expect(document.querySelector(".topbar .tb-left")).toBeNull();
    expect(document.querySelectorAll(".dock-conversation-window .cw-window-crumb")).toHaveLength(2);
    expect(within(windows()[0]!).getByRole("button", { name: "Project" })).toBeDefined();
    expect(document.querySelector(".topbar [data-dock-entry=right]")).not.toBeNull();
    expect(document.querySelector('.topbar [aria-label="Agent Hub"]')).not.toBeNull();
    await new Promise(resolve => setTimeout(resolve, 0));
    fireEvent.click(within(windows()[0]!).getByRole("button", { name: "Conversation window options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Return to conversation area" }));
    await waitFor(() => expect(document.querySelector(".topbar .tb-left")).not.toBeNull());
    expect(screen.queryByRole("tablist", { name: "Window tabs" })).toBeNull();
    expect(document.querySelector(".dock-conversation-window .cw-window-crumb")).toBeNull();
  });
  it("restores, focuses and closes conversation windows from the tabs without capsules or a replacement draft", async () => {
    await mount(true);
    drag(within(document.querySelector<HTMLElement>("#projectList")!).getByRole("button", { name: /Audit and fix OSS/ }));
    await waitFor(() => expect(windows()).toHaveLength(1));
    await landed();
    drag(document.querySelector(".topbar")!);
    await waitFor(() => expect(windows()).toHaveLength(2));
    await landed();
    await new Promise(resolve => setTimeout(resolve, 0));
    const documents = [...windows()].map(frame => frame.querySelector<HTMLElement>(".cw-document")!.dataset.conversationDocument);
    for (const frame of [...windows()]) fireEvent.click(within(frame).getByRole("button", { name: "Minimize window" }));
    await waitFor(() => expect(windows()).toHaveLength(0));
    expect(windowTabs()).toHaveLength(2);
    expect(screen.queryByRole("group", { name: "最小化的对话" })).toBeNull();
    expect(screen.getByRole("region", { name: "Conversation workspace" })).toBeDefined();
    fireEvent.click(windowTabs()[1]!);
    await waitFor(() => expect(windows()).toHaveLength(1));
    await landed();
    const restored = windows()[0]!;
    const owner = restored.querySelector<HTMLElement>(".cw-document")!.dataset.conversationDocument;
    expect(documents).toContain(owner);
    expect(document.querySelector<HTMLElement>(".cw-shared-right")?.dataset.conversationOwner).toBe(owner);
    expect(windowTabs()[1]!.getAttribute("aria-selected")).toBe("true");
    fireEvent.click(within(screen.getByRole("tablist", { name: "Window tabs" })).getAllByRole("button", { name: /^Close / })[0]!);
    await waitFor(() => expect(windowTabs()).toHaveLength(1));
    expect(restored.isConnected).toBe(true);
    expect(windows()).toHaveLength(1);
  });
  it("keeps the tabs usable while a new conversation window is still loading", async () => {
    let finish!: () => void;
    const delayContext = new Promise<void>(resolve => { finish = resolve; });
    await mount(false, client({ delayContext, delayTranscript: delayContext }));
    await waitFor(() => expect([...document.querySelectorAll("#projectList .thread")].some(row => row.textContent?.includes("Second conversation"))).toBe(true));
    drag(document.querySelector(".topbar")!);
    await waitFor(() => expect(windows()).toHaveLength(1));
    await landed();
    const first = windows()[0]!.querySelector<HTMLElement>(".cw-document")!.dataset.conversationDocument;
    drag([...document.querySelectorAll("#projectList .thread")].find(row => row.textContent?.includes("Second conversation"))!);
    await waitFor(() => expect(document.querySelector(".dock-conversation-window .cw-content-loading")).not.toBeNull());
    expect(windowTabs()).toHaveLength(2);
    expect(screen.getByRole("tablist", { name: "Window tabs" }).closest("[inert]")).toBeNull();
    fireEvent.click(windowTabs()[0]!);
    expect(document.querySelector<HTMLElement>(".cw-shared-right")?.dataset.conversationOwner).toBe(first);
    finish();
    await waitFor(() => expect(document.querySelector(".cw-content-loading")).toBeNull());
  });
  it("lists tool windows beside conversations and opens a tool or a conversation from the tab bar's +", async () => {
    await mount(true);
    drag(within(document.querySelector<HTMLElement>("#projectList")!).getByRole("button", { name: /Audit and fix OSS/ }));
    await waitFor(() => expect(windows()).toHaveLength(1));
    await landed();
    drag(document.querySelector(".topbar")!);
    await waitFor(() => expect(windows()).toHaveLength(2));
    await landed();
    await new Promise(resolve => setTimeout(resolve, 0));
    const strip = () => document.querySelector<HTMLElement>(".cw-tab-strip")!;
    const tablist = () => screen.getByRole("tablist", { name: "Window tabs" });
    const tool = () => document.querySelector<HTMLElement>("[data-dock-float]");
    fireEvent.click(within(strip()).getByRole("button", { name: "New tab" }));
    const menu = screen.getByRole("menu", { name: "New tab" });
    expect(within(menu).getAllByRole("menuitem")[0]!.textContent).toContain("New project conversation");
    expect(within(menu).getByRole("menuitem", { name: "New chat" })).toBeDefined();
    fireEvent.click(within(menu).getByRole("menuitem", { name: /^Changes/ }));
    await waitFor(() => expect(windowTabs()).toHaveLength(3));
    const toolTab = () => within(tablist()).getByRole("tab", { name: /^Changes · / });
    expect(toolTab().getAttribute("aria-selected")).toBe("true");
    await waitFor(() => expect(tool()).not.toBeNull());
    fireEvent.click(within(tool()!).getByRole("button", { name: "Minimize window" }));
    await waitFor(() => expect(tool()).toBeNull());
    expect(windowTabs()).toHaveLength(3);
    expect(document.querySelector(".dock-capsules:not([hidden]), .dock-pinned-capsules")).toBeNull();
    fireEvent.click(toolTab());
    await waitFor(() => expect(tool()).not.toBeNull());
    fireEvent.click(within(tablist()).getByRole("button", { name: /^Close Changes · / }));
    await waitFor(() => expect(tool()).toBeNull());
    expect(windowTabs()).toHaveLength(2);
    fireEvent.click(within(strip()).getByRole("button", { name: "New tab" }));
    fireEvent.click(within(screen.getByRole("menu", { name: "New tab" })).getByRole("menuitem", { name: "New project conversation" }));
    await waitFor(() => expect(windows()).toHaveLength(3));
    expect(windowTabs()).toHaveLength(3);
  });
});

describe("dragging onto the input box", () => {
  const rowFor = (title: string) => waitFor(() => {
    const found = [...document.querySelectorAll("#projectList .thread")].find(element => element.textContent?.includes(title));
    expect(found).toBeDefined();
    return found!;
  });
  const geometry = () => {
    vi.spyOn(document.querySelector<HTMLElement>("[data-conversation-canvas]")!, "getBoundingClientRect").mockReturnValue(new DOMRect(300, 40, 1100, 800));
    vi.spyOn(document.querySelector<HTMLElement>("[data-dock-workbench]")!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 40, 1400, 900));
  };
  const under = (elements: () => Element[]) => Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: vi.fn(elements) });

  it.each([false, true])("turns a sidebar conversation into a capsule in the input box without opening a window (preview=%s)", async preview => {
    const openContext = vi.fn();
    await mount(preview, client({ openContext }));
    geometry();
    const editor = document.querySelector<HTMLElement>(".cw-main-conversation [contenteditable=true]")!;
    editor.textContent = "compare with"; fireEvent.input(editor);
    vi.spyOn(editor, "getBoundingClientRect").mockReturnValue(new DOMRect(600, 680, 400, 60));
    const title = preview ? "Audit and fix OSS" : "Second conversation";
    fireEvent.pointerDown(await rowFor(title), { button: 0, clientX: 180, clientY: 250 });
    fireEvent.pointerMove(window, { clientX: 760, clientY: 700 });
    await waitFor(() => expect(document.querySelector(".capsule-ghost")?.textContent).toContain(title));
    expect(editor.closest(".composer")?.hasAttribute("data-capsule-over")).toBe(true);
    fireEvent.pointerUp(window, { clientX: 760, clientY: 700 });
    await waitFor(() => expect(editor.querySelector(".cm-chip-session")?.textContent).toContain(title));
    expect(editor.textContent).toContain("compare with");
    expect(editor.closest(".composer")?.hasAttribute("data-capsule-over")).toBe(false);
    expect(document.querySelector(".capsule-ghost")).toBeNull();
    expect(document.querySelectorAll("[data-conversation-view].dock-conversation-window")).toHaveLength(0);
    expect(openContext).not.toHaveBeenCalled();
  });

  it("drops a conversation window into another input box and leaves the window where it was", async () => {
    await mount(false);
    geometry();
    under(() => []);
    fireEvent.pointerDown(await rowFor("Second conversation"), { button: 0, clientX: 180, clientY: 250 });
    fireEvent.pointerMove(window, { clientX: 760, clientY: 340 });
    fireEvent.pointerUp(window, { clientX: 760, clientY: 340 });
    const frame = await waitFor(() => { const found = document.querySelector<HTMLElement>("[data-conversation-view].dock-conversation-window"); expect(found).not.toBeNull(); return found!; });
    await waitFor(() => expect(document.querySelector(".dock-drag-preview, .cw-content-loading")).toBeNull());
    const before = { left: frame.style.left, top: frame.style.top };
    const main = document.querySelector<HTMLElement>(".cw-main-conversation [contenteditable=true]")!;
    const own = frame.querySelector<HTMLElement>("[contenteditable=true]");
    vi.spyOn(main, "getBoundingClientRect").mockReturnValue(new DOMRect(785, 680, 200, 60));
    if (own) vi.spyOn(own, "getBoundingClientRect").mockReturnValue(new DOMRect(750, 680, 35, 60));
    fireEvent.pointerDown(frame.querySelector(".dock-float-titlebar")!, { button: 0, clientX: 760, clientY: 350 });
    fireEvent.pointerMove(window, { clientX: 780, clientY: 700 });
    await waitFor(() => expect(frame.classList.contains("dock-in-flight")).toBe(true));
    // Its own input box is not a target: the window keeps its shape.
    expect(document.querySelector(".capsule-ghost")).toBeNull();
    under(() => [main]);
    fireEvent.pointerMove(window, { clientX: 790, clientY: 710 });
    await waitFor(() => expect(document.querySelector(".capsule-ghost")?.textContent).toContain("Second conversation"));
    fireEvent.pointerUp(window, { clientX: 790, clientY: 710 });
    await waitFor(() => expect(main.querySelector(".cm-chip-session")?.textContent).toContain("Second conversation"));
    await waitFor(() => expect(document.querySelector(".dock-drag-preview")).toBeNull());
    expect(frame.isConnected).toBe(true);
    expect({ left: frame.style.left, top: frame.style.top }).toEqual(before);
    expect(frame.classList.contains("dock-drag-source")).toBe(false);
  });

  it("opens a session capsule dragged out of the input box and takes it out of the box", async () => {
    const openContext = vi.fn();
    await mount(false, client({ openContext }));
    geometry();
    const editor = document.querySelector<HTMLElement>(".cw-main-conversation [contenteditable=true]")!;
    vi.spyOn(editor, "getBoundingClientRect").mockReturnValue(new DOMRect(600, 680, 400, 60));
    fireEvent.pointerDown(await rowFor("Third conversation"), { button: 0, clientX: 180, clientY: 250 });
    fireEvent.pointerMove(window, { clientX: 760, clientY: 700 });
    await waitFor(() => expect(document.querySelector(".capsule-ghost")).not.toBeNull());
    fireEvent.pointerUp(window, { clientX: 760, clientY: 700 });
    const chip = await waitFor(() => { const found = editor.querySelector<HTMLElement>(".cm-chip-session"); expect(found).not.toBeNull(); return found!; });
    fireEvent.pointerDown(chip, { button: 0, clientX: 760, clientY: 700 });
    fireEvent.pointerMove(window, { clientX: 770, clientY: 705 });
    expect(chip.classList.contains("is-drag-origin")).toBe(true);
    under(() => []);
    fireEvent.pointerMove(window, { clientX: 760, clientY: 340 });
    await waitFor(() => expect(document.querySelector(".dock-drag-preview")?.textContent).toContain("Third conversation"));
    fireEvent.pointerUp(window, { clientX: 760, clientY: 340 });
    await waitFor(() => expect(document.querySelectorAll("[data-conversation-view].dock-conversation-window")).toHaveLength(1));
    expect(editor.querySelector(".cm-chip-session")).toBeNull();
    expect(openContext).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "third-session" }));
  });

});
