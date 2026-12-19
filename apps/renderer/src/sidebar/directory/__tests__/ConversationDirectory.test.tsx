import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioClient, WorkspaceId } from "@omp-studio/client-contract";
import { sessionComposerDraftBook } from "../../../composer/draftStore";
import { snapshotFromText } from "../../../composer/serialize";
import { ConversationWorkspaceStore } from "../../../conversationWorkspace/store";
import { I18nProvider, type Locale } from "../../../i18n";
import { zh } from "../../../i18n/locales/zh";
import { PLATFORM } from "../../../platform";
import { MOTION_MS, MOTION_SLACK_MS } from "../../../motion";
import { clearPreviewConversationTrees, getPreviewConversationTree } from "../../../preview/conversationFixtures";
import { PreviewDirectorySource } from "../../../preview/directoryPreview";
import { PreviewModeProvider } from "../../../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../../../preview/mode";
import type { ExecutionInventorySnapshot } from "../../../workspaces/ExecutionTargets";
import { ConversationDirectory } from "../ConversationDirectory";
import { ConversationDirectoryHub } from "../directoryHub";
import type { DirectoryActions } from "../view";
import { useDirectoryActions } from "../useDirectoryActions";
import type { DirectoryCatalog, TargetId } from "../types";
import { A, B, delivery, draft, entry, host, id, page, resident, threads, time, track } from "./fixture";
import { mountSidebar, setupDirectory } from "./sidebarFixture";

const list = () => document.getElementById("projectList")!;
const button = (title: string) => within(list()).getByText(title).closest<HTMLButtonElement>(".thread")!;
const slot = (element: Element) => element.closest<HTMLElement>("[data-dir-index]")!;
const position = (element: Element) => parseFloat(slot(element).style.transform.split("(")[1]!) - list().scrollTop;
const scroll = (top: number) => { list().scrollTop = top; fireEvent.scroll(list()); };
const viewport = (height: number) => vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
  return this.id === "projectList" ? height : 0;
});
const projects = [A, B].map(workspaceId => ({ workspaceId, name: workspaceId, active: workspaceId === A, lastOpenedAt: time(0) }));
const dataset = Array.from({ length: 1_000 }, (_, i) => entry(`Conversation ${i}`, 2_000 - i));
const noop = () => {};
const shell = (directory: ConversationDirectoryHub | PreviewDirectorySource, actions: DirectoryActions, language: Locale) =>
  <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled>
    <ConversationDirectory directory={directory} actions={actions} />
  </PreviewModeProvider></I18nProvider>;

afterEach(() => {
  clearPreviewConversationTrees();
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute("data-perf-tier");
});

describe("one virtualized conversation directory", () => {
  it("keeps the exact same visible DOM through draft, admission, worktree migration, journal removal, catalog and archive", async () => {
    const view = await mountSidebar({ workspaces: { workspaces: projects } });
    const { target } = view;
    act(() => target.setDrafts([draft("draft")]));
    const node = button("draft");
    const row = node.closest<HTMLElement>(".thread-row")!;
    const wrapper = slot(node);
    const check = (phase: string) => {
      expect(list().querySelectorAll(".thread-row")).toHaveLength(1);
      expect(list().querySelector(".thread")).toBe(node);
      expect(node.closest(".thread-row")).toBe(row);
      expect(slot(node)).toBe(wrapper);
      expect(row.dataset.lifecycle).toBe(phase);
    };
    check("Draft");
    act(() => target.observeOutbox(delivery("preparing", { revision: 1 })));
    check("Submitting");
    const binding = { sourceWorkspaceId: A, workspaceId: B, sessionId: id("saved") };
    act(() => target.observeOutbox(delivery("dispatching", { ...binding, revision: 2 })));
    check("Bound");
    expect(wrapper.dataset.workspace).toBe(B);
    act(() => target.setDrafts([]));
    check("Bound");
    act(() => target.observeOutbox(delivery("submitted", { ...binding, revision: 3 })));
    check("AwaitingCatalog");
    view.server.index.mockReturnValue(page(B, 2, [entry("saved", 300, { title: "Catalog title" })]));
    await act(async () => { await target.reconcile(B); });
    check("Persisted");
    expect(button("Catalog title")).toBe(node);
    const project = view.hub.getProject(null, B)!;
    act(() => project.setArchiving(binding.sessionId, true));
    check("Archiving");
    expect(node.disabled).toBe(true);
    // An earlier catalog push must not remove the node out from under its animation.
    view.server.index.mockReturnValue(page(B, 3, []));
    await act(async () => { await target.reconcile(B); });
    act(() => project.leave(binding.sessionId));
    check("Archiving");
    expect(row.classList.contains("is-leaving")).toBe(true);
    act(() => target.tombstone(B, binding.sessionId));
    expect(wrapper.isConnected).toBe(false);
    act(() => target.observeOutbox(delivery("dispatching", { ...binding, revision: 4 })));
    expect(list().querySelector(".thread")).toBeNull();
  });

  it("bounds mounted rows and keeps the first visible offset through insertion, reordering, removal and folding", async () => {
    viewport(192);
    const view = await mountSidebar({ entries: dataset, limit: 1_020 });
    expect(view.rows().length).toBeLessThanOrEqual(6 + 2 * 5);
    scroll(68 + 32 * 240 + 7);
    const anchor = button("Conversation 240");
    const fixed = () => {
      expect(list().querySelectorAll(".directory-item").length).toBeLessThanOrEqual(6 + 2 * 5);
      expect(button("Conversation 240")).toBe(anchor);
      expect(position(button("Conversation 246"))).toBe(185);
      expect(Math.abs(position(anchor) + 7)).toBeLessThanOrEqual(1);
    };
    fixed();
    const burst = Array.from({ length: 18 }, (_, i) => entry(`Inserted ${i}`, 5_000 + i));
    view.replace([...burst, ...dataset]);
    fixed();
    const parent = entry("Parent", 9_999);
    const child = entry("Child", 9_998, { parentSessionId: parent.sessionId });
    view.replace([parent, child, ...dataset]);
    fixed();
    view.residents([resident("Conversation 370", "waiting")]);
    fixed();
    act(() => view.hub.memory.toggleFolded(threads(view.store).find(row => row.title === "Parent")!.foldKey!));
    fixed();
    act(() => view.hub.memory.toggleFolded(threads(view.store).find(row => row.title === "Parent")!.foldKey!));
    fixed();
    act(() => view.target.tombstone(A, id("Conversation 30")));
    fixed();
    const next = button("Conversation 241");
    const before = position(next);
    act(() => view.target.tombstone(A, id("Conversation 240")));
    expect(Math.abs(position(next) - before)).toBeLessThanOrEqual(1);
    expect(view.rows().length).toBeLessThanOrEqual(6 + 2 * 5);
    expect(anchor.isConnected).toBe(false);
  });

  it("retains keyboard focus, the singleton portal anchor, a drag and a leaving row outside overscan", async () => {
    viewport(192);
    vi.stubGlobal("PointerEvent", MouseEvent);
    const workspace = new ConversationWorkspaceStore(null);
    const view = await mountSidebar({ entries: dataset, limit: 1_000,
      actions: { workspace, run: noop, createProject: noop, pickProject: noop } });
    const first = button("Conversation 0");
    act(() => first.focus());
    scroll(2_200);
    expect(document.activeElement).toBe(first);
    expect(screen.queryByRole("menu")).toBeNull();
    const trigger = within(button("Conversation 68").closest<HTMLElement>(".thread-row")!).getByRole("button", { name: "更多操作" });
    fireEvent.click(trigger);
    expect(screen.getAllByRole("menu")).toHaveLength(1);
    scroll(5_200);
    expect(trigger.isConnected).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const other = button("Conversation 161");
    fireEvent.contextMenu(other, { clientX: 24, clientY: 43 });
    expect(screen.getAllByRole("menu")).toHaveLength(1);
    expect(screen.getByRole("menu").style.top).toBe("43px");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    const dragging = button("Conversation 162");
    const leaving = button("Conversation 163");
    fireEvent.pointerDown(dragging, { button: 0, clientX: 10, clientY: 20 });
    act(() => { view.store.setArchiving(id("Conversation 163"), true); view.store.leave(id("Conversation 163")); });
    scroll(8_000);
    expect(dragging.isConnected).toBe(true);
    expect(leaving.isConnected).toBe(true);
    fireEvent.pointerUp(window);
    expect(dragging.isConnected).toBe(false);
    act(() => view.target.tombstone(A, id("Conversation 163")));
    expect(leaving.isConnected).toBe(false);
    expect(trigger.isConnected).toBe(false);
  });

  it("keeps a running child and its off-page ancestor mounted while another project updates mid-snapshot", async () => {
    const root = entry("Ancestor", 1);
    const child = entry("Running fork", 2, { parentSessionId: root.sessionId });
    const first = dataset.slice(0, 24);
    const running = resident("Running fork", "running");
    const view = await mountSidebar({ workspaces: { workspaces: projects }, residents: [running],
      configure(server) {
        server.index.mockImplementation(({ workspaceId }) => page(workspaceId, 1, workspaceId === A ? [...first, root, child] : []));
      },
    });
    const parentNode = button("Ancestor"), childNode = button("Running fork");
    const verify = () => {
      expect(button("Ancestor")).toBe(parentNode);
      expect(button("Running fork")).toBe(childNode);
      expect(childNode.querySelector(".t-spin")).not.toBeNull();
    };
    const arrived = Promise.withResolvers<void>();
    const tail = Promise.withResolvers<ReturnType<typeof page>>();
    view.server.index.mockImplementation(({ workspaceId, cursor }) => {
      if (workspaceId === B) return page(B, 2, [entry("Other project")]);
      if (!cursor) return page(A, 2, first, { snapshotId: "snapshot", nextCursor: "next", totalSessions: first.length + 2 });
      arrived.resolve();
      return tail.promise;
    });
    await act(async () => { view.server.change(A, 2); await arrived.promise; });
    verify();
    await act(async () => {
      view.server.change(B, 2);
      view.server.emit({ kind: "residents.changed", residents: {
        residents: [running, resident("Other project", "running", { workspaceId: B })], generatedAt: time(2),
      } });
    });
    expect(button("Other project").querySelector(".t-spin")).not.toBeNull();
    verify();
    await act(async () => { tail.resolve(page(A, 2, [root, child], { totalSessions: first.length + 2 })); });
    verify();
  });

  it("keeps the pending focus in an inactive Electron window that has not delivered focusin yet", async () => {
    viewport(192);
    await mountSidebar({ entries: dataset, limit: 1_000 });
    const pending = button("Conversation 0");
    const active = vi.spyOn(document, "activeElement", "get").mockReturnValue(pending);
    scroll(1_200);
    expect(pending.isConnected).toBe(true);
    active.mockRestore();
    scroll(2_400);
    expect(pending.isConnected).toBe(false);
  });

  it("delegates branch highlights and animates only the original explicit expansion batch", async () => {
    vi.useFakeTimers();
    const child = entry("Child", 1, { parentSessionId: id("Root") });
    const rows = [entry("Root", 5000), child, ...dataset.slice(0, 26)];
    const view = await mountSidebar({ entries: rows, limit: 26, active: child.sessionId });
    expect(list().querySelectorAll("[data-directory-enter]")).toHaveLength(0);
    const line = slot(button("Child")).querySelector("[data-wire-key]")!;
    expect(line.hasAttribute("data-wire-active")).toBe(true);
    fireEvent.pointerOver(button("Child"));
    expect(line.hasAttribute("data-wire-hot")).toBe(true);
    fireEvent.pointerLeave(list());
    expect(line.hasAttribute("data-wire-hot")).toBe(false);
    const head = screen.getByRole("button", { name: "omp-studio" });
    fireEvent.click(head);
    fireEvent.click(head);
    expect(list().querySelectorAll("[data-directory-enter]")).toHaveLength(10);
    view.replace([entry("Late", 9000), ...rows]);
    expect(slot(button("Late")).hasAttribute("data-directory-enter")).toBe(false);
    act(() => vi.advanceTimersByTime(MOTION_MS.slower + MOTION_SLACK_MS));
    scroll(640);
    expect(list().querySelectorAll("[data-directory-enter]")).toHaveLength(0);
    scroll(0);
    document.documentElement.dataset.perfTier = "L1";
    const restoredHead = screen.getByRole("button", { name: "omp-studio" });
    fireEvent.click(restoredHead);
    expect(list().querySelector(".thread")).toBeNull();
    fireEvent.click(restoredHead);
    expect(list().querySelectorAll("[data-directory-enter]")).toHaveLength(0);
    expect(button("Root").closest(".thread-row")?.hasAttribute("data-read-motion")).toBe(false);
  });

  it("adapts an expanded path preview row height dynamically as its content resizes", async () => {
    let observedHeight = 96;
    let triggerResize: (() => void) | undefined;
    class FakeResizeObserver {
      constructor(private readonly callback: () => void) { triggerResize = callback; }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const h = this.classList.contains("directory-path-body") ? observedHeight : 32;
      return { x: 0, y: 0, top: 0, left: 0, bottom: h, right: 240, width: 240, height: h, toJSON() { return {}; } };
    });
    const preview = track(new PreviewDirectorySource("zh", false));
    const actions: DirectoryActions = { createProject: noop, pickProject: noop, run: vi.fn() };
    render(shell(preview, actions, "zh"));
    const pathButton = screen.getByRole("button", { name: /预览历史路径.*先跑一遍测试再合并/ });
    const pathSlot = slot(pathButton);
    const nextIndex = Number(pathSlot.dataset.dirIndex) + 1;
    const nextSlot = () => list().querySelector<HTMLElement>(`[data-dir-index="${nextIndex}"]`)!;
    const startBefore = parseFloat(nextSlot().style.transform.split("(")[1]!);

    fireEvent.click(pathButton);
    expect(screen.getByRole("button", { name: /预览历史路径.*先跑一遍测试再合并/ })).toBe(pathButton);
    expect(pathSlot.hasAttribute("data-preview-expanded")).toBe(true);
    expect(pathSlot.style.height).toBe("96px");
    expect(parseFloat(nextSlot().style.transform.split("(")[1]!)).toBe(startBefore + 96 - 32);

    observedHeight = 148;
    act(() => triggerResize?.());
    expect(pathSlot.style.height).toBe("148px");
    expect(parseFloat(nextSlot().style.transform.split("(")[1]!)).toBe(startBefore + 148 - 32);

    observedHeight = 104;
    act(() => triggerResize?.());
    expect(pathSlot.style.height).toBe("104px");
    expect(parseFloat(nextSlot().style.transform.split("(")[1]!)).toBe(startBefore + 104 - 32);

    fireEvent.click(pathButton);
    expect(pathSlot.hasAttribute("data-preview-expanded")).toBe(false);
    expect(parseFloat(nextSlot().style.transform.split("(")[1]!)).toBe(startBefore);
    rectSpy.mockRestore();
  });
});

async function remoteDirectory() {
  const local = host(), remote = host(), wsl = host(), scoped = host();
  local.bootstrap({ ...local.boot, surface: { ...local.boot.surface, fileReveal: true, terminalAttach: true } });
  remote.bootstrap({ ...remote.boot, surface: { ...remote.boot.surface, fileReveal: false, terminalAttach: true } });
  wsl.bootstrap({ ...wsl.boot, surface: { ...wsl.boot.surface, fileReveal: true, terminalAttach: true } });
  scoped.bootstrap({ ...scoped.boot, snapshot: { ...scoped.boot.snapshot!, sessionId: id("shared") },
    selected: { workspaceId: A, sessionId: id("shared") } });
  const listeners = new Set<() => void>();
  const index = (title: string) => page(A, 1, [entry("shared", 3, { title })]);
  local.index.mockReturnValue(index("Local"));
  remote.index.mockReturnValue(index("Remote"));
  wsl.index.mockReturnValue(index("WSL"));
  const workspaces = { workspaces: [projects[0]!] };
  let online = true;
  let generation = 1;
  const connected = () => [{ targetId: null, client: local.client, generation: 0 },
    ...(online ? [{ targetId: "ssh", client: remote.client, generation }] : []),
    { targetId: "wsl", client: wsl.client, generation: 1 }];
  const inventory = (): ExecutionInventorySnapshot => ({
    inventory: {
      profiles: [
        ...(["ssh", "cold"].map(id => ({ id, name: id, host: id, kind: "ssh" as const,
          workspaces: [{ workspaceId: A, name: id + " project", root: "/project" }] }))),
        { id: "wsl", name: "Ubuntu", host: "wsl://Ubuntu", kind: "wsl" as const, distro: "Ubuntu",
          workspaces: [{ workspaceId: A, name: "wsl project", root: "/home/project" }] },
      ],
      statuses: [
        { id: "ssh", state: online ? "connected" : "disconnected", generation },
        { id: "cold", state: "disconnected" },
        { id: "wsl", state: "connected", generation: 1 },
      ],
    },
    targetCatalogs: new Map([[null, workspaces]]), connected: connected(),
  });
  const update = (value: boolean) => { online = value; generation++; for (const notify of listeners) notify(); };
  const connect = vi.fn(async () => update(true));
  const readyClient = vi.fn(async (target: TargetId): Promise<StudioClient> => target === "ssh" ? remote.client : target === "wsl" ? wsl.client : local.client);
  vi.spyOn(remote.client, "supportsContexts", "get").mockReturnValue(true);
  const open = vi.spyOn(remote.client, "openContext").mockResolvedValue(scoped.client);
  const localOpen = vi.spyOn(local.client, "openContext");
  const pin = vi.fn(), selected = vi.fn();
  const retained = new Map<string, DirectoryCatalog>();
  const create = () => track(new ConversationDirectoryHub({ language: "zh", connect, retained, actions: { pin, open: selected },
    targets: { readyClient, getInventorySnapshot: inventory, listConnectedTargets: connected,
      subscribeInventory: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } } }));
  const hub = create();
  await Promise.all(connected().map(link => hub.getTarget(link.targetId)!.connect(link.client, link.generation)));
  const actions: DirectoryActions = { createProject: noop, pickProject: noop,
    run: async (action, target) => { if (action === "open" || action === "pin") await hub.dispatch(action, target); } };
  return { hub, create, actions, update, selected, localOpen, pin, open, scoped, connect, readyClient };
}

describe("host and language isolation", () => {
  it("keeps the offline catalog across preview disposal without retaining a live Hub or mixing identical IDs", async () => {
    const { hub, create, update, connect } = await remoteDirectory();
    update(false);
    hub.dispose();
    const preview = track(new PreviewDirectorySource("en", false));
    expect(preview.getProject("ssh", A)).toBeUndefined();
    preview.dispose();
    const restored = create();
    const cached = restored.getProject("ssh", A)!;
    expect(cached.getSnapshot().headerRow.capabilities.connection).toBe("offline-cached");
    expect(threads(cached).map(row => row.title)).toEqual(["Remote"]);
    expect(restored.getProject("cold", A)!.getSnapshot().headerRow.capabilities.connection).toBe("offline-empty");
    expect(hub.getRows()).toHaveLength(0);
    expect(connect).not.toHaveBeenCalled();
  });

  it("never routes the remote menu to the local session with the same IDs, and reconnects a cached row in place", async () => {
    const { hub, actions, update, selected, localOpen, pin, open, scoped, connect, readyClient } = await remoteDirectory();
    const view = render(shell(hub, actions, "zh"));
    const remote = button("Remote");
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.contextMenu(screen.getByText("ssh project"));
    expect(screen.getByRole("menuitem", { name: "在外部编辑器中打开项目" }).hasAttribute("disabled")).toBe(true);
    fireEvent.contextMenu(remote);
    expect(screen.getAllByRole("menu")).toHaveLength(1);
    fireEvent.click(screen.getByRole("menuitem", { name: "置顶" }));
    await waitFor(() => expect(pin).toHaveBeenCalledWith(expect.objectContaining({ targetId: "ssh", workspaceId: A,
      sessionId: "shared", historyId: "h:shared", threadId: "t:shared" }), scoped.client));
    expect(open).toHaveBeenCalledWith({ workspaceId: A, sessionId: "shared" });
    expect(readyClient).toHaveBeenCalledWith("ssh");
    expect(localOpen).not.toHaveBeenCalled();
    act(() => update(false));
    expect(button("Remote")).toBe(remote);
    expect(screen.getByText("重新连接")).toBeTruthy();
    expect(screen.getByText("点击连接以查看历史会话")).toBeTruthy();
    fireEvent.contextMenu(remote);
    expect(screen.getByRole("menuitem", { name: "置顶" }).hasAttribute("disabled")).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    const project = hub.getProject(null, A)!;
    act(() => {
      hub.getTarget(null)!.setDrafts([draft("important")]);
      hub.setFocused({ targetId: null, workspaceId: A, draftId: "important" });
      remote.focus();
    });
    const editor = button("important");
    for (const language of ["en", "zh"] as const) {
      act(() => hub.setLanguage(language));
      view.rerender(shell(hub, actions, language));
      expect(screen.getByText(language === "en" ? "Reconnect" : "重新连接")).toBeTruthy();
      expect(button("Remote")).toBe(remote);
      expect(document.activeElement).toBe(remote);
      expect(button("important")).toBe(editor);
      expect(editor.getAttribute("aria-current")).toBe("page");
      expect(project.getSnapshot().headerRow.expanded).toBe(true);
    }
    fireEvent.click(remote);
    await waitFor(() => expect(selected).toHaveBeenCalledWith(expect.objectContaining({ targetId: "ssh", sessionId: "shared" }), scoped.client));
    expect(connect).toHaveBeenCalledExactlyOnceWith("ssh");
    expect(button("Remote")).toBe(remote);
    expect(localOpen).not.toHaveBeenCalled();
  });

  it.each([true, false])("keeps preview state and leaf subscriptions through zh → en → zh, marks=%s", async marks => {
    const { hub, server } = await setupDirectory({ entries: [entry("Real only")] });
    const real = hub.getSnapshot();
    const reads = server.index.mock.calls.length;
    localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
    const preview = track(new PreviewDirectorySource("zh", marks));
    const actions = { createProject: noop, pickProject: noop, run: vi.fn() };
    const view = render(shell(preview, actions, "zh"));
    const p1 = preview.getProject(null, "p1" as WorkspaceId)!;
    const draftBook = sessionComposerDraftBook(null, true);
    act(() => draftBook.set("example", snapshotFromText("Preview draft"), { kind: "new-chat", workspaceId: "p1" }));
    const draftButton = button("Preview draft");
    act(() => draftButton.focus());
    const first = getPreviewConversationTree("t1", true);
    for (const language of ["zh", "en", "zh"] as const) {
      const zh = language === "zh";
      if (!zh) clearPreviewConversationTrees();
      act(() => preview.setLanguage(language, marks));
      view.rerender(shell(preview, actions, language));
      expect(!!list().querySelector(".demo-mark")).toBe(marks);
      expect(list().textContent).not.toContain("Real only");
      expect(screen.getByText(zh ? "项目与对话" : "Projects & Chats")).toBeTruthy();
      expect(button("Preview draft")).toBe(draftButton);
      expect(document.activeElement).toBe(draftButton);
      const tree = getPreviewConversationTree("t1", zh);
      const leaf = tree.currentLeaf() === "ph1-tests" ? "ph1-first" : "ph1-tests";
      act(() => tree.navigate(leaf));
      expect(p1.getSnapshot().bodyRows.find(row => row.kind === "path" && row.active)?.leafId).toBe(leaf);
    }
    const before = p1.getSnapshot();
    act(() => first.navigate("ph1-first"));
    expect(p1.getSnapshot()).toBe(before);
    expect(draftBook.get("example")?.text).toBe("Preview draft");
    act(() => {
      preview.setDeckWait(undefined);
      draftBook.set("remote", snapshotFromText("SSH draft"), { kind: "new-chat", workspaceId: "p4" });
    });
    expect(p1.getSnapshot().waitingCount).toBe(2);
    const remote = preview.getProject("demo-linux", "p4" as WorkspaceId)!;
    expect(threads(remote).find(row => row.title === "SSH draft")?.targetId).toBe("demo-linux");
    expect(threads(p1).some(row => row.title === "SSH draft")).toBe(false);
    expect(hub.getSnapshot()).toBe(real);
    expect(server.index).toHaveBeenCalledTimes(reads);
    expect(actions.run).not.toHaveBeenCalled();
  });

  it("enables editor, terminal and file manager for local and WSL projects while disabling SSH file actions in zh and en", async () => {
    const { hub } = await remoteDirectory();
    const localFiles = vi.fn();
    const onOpenProjectTerminal = vi.fn();
    function Harness({ language }: { language: Locale }) {
      const actions = useDirectoryActions({
        directory: hub, workspace: undefined, targetId: null,
        chrome: { onOpenProjectTerminal } as never,
        go: noop, beginNavigation: () => () => true, openRemoteSession: async () => false,
        desktopReason: undefined, localFiles, openBound: noop,
        rename: noop, archive: noop, remove: noop, discard: noop, pinChanged: noop,
      });
      return <ConversationDirectory directory={hub} actions={actions} />;
    }
    const wrap = (language: Locale) => <I18nProvider forcedLanguage={language}>
      <PreviewModeProvider switchEnabled><Harness language={language} /></PreviewModeProvider>
    </I18nProvider>;
    const view = render(wrap("zh"));

    fireEvent.contextMenu(screen.getByText("wsl project"));
    const wslEditor = screen.getByRole("menuitem", { name: "在外部编辑器中打开项目" }) as HTMLButtonElement;
    const wslTerminal = screen.getByRole("menuitem", { name: "在终端中打开" }) as HTMLButtonElement;
    expect(wslEditor.disabled).toBe(false);
    expect(wslTerminal.disabled).toBe(false);
    fireEvent.click(wslEditor);
    expect(localFiles).toHaveBeenCalledWith("openEditor", expect.objectContaining({ targetId: "wsl", workspaceId: A }));

    fireEvent.contextMenu(screen.getByText("wsl project"));
    const fileManager = PLATFORM === "darwin" ? zh.shell.fileManagerMac : PLATFORM === "linux" ? zh.shell.fileManagerLinux : zh.shell.fileManagerWindows;
    const explorerLabel = zh.shell.openInExplorer.replace("{fileManager}", fileManager);
    const wslReveal = screen.getByRole("menuitem", { name: explorerLabel }) as HTMLButtonElement;
    expect(wslReveal.disabled).toBe(false);
    fireEvent.click(wslReveal);
    expect(localFiles).toHaveBeenCalledWith("reveal", expect.objectContaining({ targetId: "wsl", workspaceId: A }));

    fireEvent.contextMenu(screen.getByText("ssh project"));
    const sshEditorZh = screen.getByRole("menuitem", { name: "在外部编辑器中打开项目" }) as HTMLButtonElement;
    const sshTerminalZh = screen.getByRole("menuitem", { name: "在终端中打开" }) as HTMLButtonElement;
    expect(sshEditorZh.disabled).toBe(true);
    expect(sshEditorZh.getAttribute("data-tip")).toBe("SSH 项目不支持在本机文件管理器或外部编辑器中打开。");
    expect(sshTerminalZh.disabled).toBe(false);

    act(() => hub.setLanguage("en"));
    view.rerender(wrap("en"));
    const sshEditorEn = screen.getByRole("menuitem", { name: "Open in External Editor" }) as HTMLButtonElement;
    expect(sshEditorEn.disabled).toBe(true);
    expect(sshEditorEn.getAttribute("data-tip")).toBe("The system file manager and external editor are not available for SSH projects.");

    act(() => hub.setLanguage("zh"));
    view.rerender(wrap("zh"));
    expect((screen.getByRole("menuitem", { name: "在外部编辑器中打开项目" }) as HTMLButtonElement).getAttribute("data-tip"))
      .toBe("SSH 项目不支持在本机文件管理器或外部编辑器中打开。");
  });
});
