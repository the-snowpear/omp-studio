import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useEffect, useLayoutEffect } from "react";
import { I18nProvider, useI18n } from "../i18n";
import { PreviewSurface } from "../preview/PreviewContext";
import { DockPanelMenu } from "./DockMenus";
import { DockProvider, DockPanel, DockSlot, useDock, useDockEngine } from "./DockContext";
import { PanelInstances, PanelRegistration } from "./PanelRegistration";
import { DockCardRegion, DockFloatingLayer, DockGroupRegion, DockRail } from "./DockRegions";
import { SpatialHitIndex } from "./interaction/SpatialHitIndex";
import { WORKBENCH_PANELS } from "../panels/registry";
import { beginDockDrag } from "./gestures";
import { DockStore } from "./store";
import { createDefaultLayout, locatePanel } from "./model";
import type { DockRegionId } from "./types";
import type { PanelHosts } from "./hosts";

let frame = new Map<number, FrameRequestCallback>(), nextFrame = 0;
function flush() { act(() => { const batch = frame; frame = new Map(); batch.forEach(fn => fn(0)); }); }
afterEach(() => { cleanup(); window.dispatchEvent(new Event("pagehide")); vi.restoreAllMocks(); vi.unstubAllGlobals(); frame.clear(); document.body.innerHTML = ""; });
function geometry() {
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => { const id = ++nextFrame; frame.set(id, fn); return id; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => { frame.delete(id); });
  vi.stubGlobal("PointerEvent", class extends MouseEvent {
    pointerId: number;
    constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; }
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, 0, this.classList.contains("adaptive-workbench") ? 1400 : 400, this.classList.contains("adaptive-workbench") ? 900 : 280);
  });
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 400, 280)] as unknown as DOMRectList);
}

describe("dock content lifetime", () => {
  it("keeps the user's latest scroll position when an open card receives new session definitions", () => {
    geometry();
    const store = new DockStore(null);
    store.dispatch({ type: "move", panels: ["agents"], target: { region: "rail" } });
    store.dispatch({ type: "card", panel: "agents", collapsed: false, height: null });
    const tree = (ownerId: string) => <DockProvider store={store} ownerId={ownerId} definitions={[...WORKBENCH_PANELS]}>
      <div data-conversation-document={ownerId}><DockCardRegion region="rail" /></div>
      <DockPanel id="agents"><div data-testid="roster-scroll" /></DockPanel>
    </DockProvider>;
    const view = render(tree("A"));
    flush(); flush();
    const scroller = view.getByTestId("roster-scroll");
    scroller.scrollTop = 37;
    view.rerender(tree("B"));
    scroller.scrollTop = 80;
    flush(); flush();
    expect(view.getByTestId("roster-scroll")).toBe(scroller);
    expect(scroller.scrollTop).toBe(80);
  });

  it.each(["context-viewer", "annotations", "local-files", "spill-output"] as const)("removes the %s backdrop as soon as a title drag starts", panel => {
    geometry();
    const store = new DockStore(null);
    render(<DockProvider definitions={WORKBENCH_PANELS} store={store}>
      <div className="adaptive-workbench" />
      <DockPanel id={panel}><input aria-label="context draft" defaultValue="keep" /></DockPanel>
      <DockFloatingLayer />
    </DockProvider>);
    act(() => store.dispatch({ type: "open", panel }));
    flush(); flush();
    const title = document.querySelector<HTMLElement>("[data-dock-modal] .dock-float-titlebar")!;
    const rect = locatePanel(store.getSnapshot().layout, panel)?.rect;
    const input = document.querySelector<HTMLInputElement>('[aria-label="context draft"]')!;
    fireEvent.pointerDown(title, { button: 0, pointerId: 1, clientX: 100, clientY: 40 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 103, clientY: 40 });
    expect(store.getSnapshot().modalPanel).toBe(panel);
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 110, clientY: 40 });
    expect(store.getSnapshot().modalPanel).toBeNull();
    expect(document.querySelector(".dock-modal-backdrop")).toBeNull();
    expect(document.querySelector('[aria-label="context draft"]')).toBe(input);
    fireEvent.keyDown(window, { key: "Escape" });
    flush();
    expect(locatePanel(store.getSnapshot().layout, panel)?.rect).toEqual(rect);
    expect(store.getSnapshot().modalPanel).toBeNull();
    act(() => store.dispatch({ type: "hide", panels: [panel] }));
    act(() => store.dispatch({ type: "open", panel }));
    flush(); flush();
    expect(store.getSnapshot().modalPanel).toBe(panel);
    expect(document.querySelector(".dock-modal-backdrop")).not.toBeNull();
    expect(locatePanel(store.getSnapshot().layout, panel)?.rect).toEqual(rect);
    expect(document.querySelector('[aria-label="context draft"]')).toBe(input);
  });

  it.each(["context-viewer", "annotations", "local-files", "spill-output"] as const)("keeps focus in the first %s and returns it when Esc closes the window", panel => {
    geometry();
    const store = new DockStore(null);
    const view = render(<DockProvider definitions={WORKBENCH_PANELS} store={store}>
      <div className="adaptive-workbench"><button aria-label="Context 构成详情">Context</button></div>
      <DockPanel id={panel}><button>Refresh snapshot</button></DockPanel>
      <DockFloatingLayer />
    </DockProvider>);
    const entry = view.getByRole("button", { name: "Context 构成详情" });
    entry.focus();
    act(() => store.dispatch({ type: "open", panel }));
    flush(); flush();
    const dialog = document.querySelector<HTMLElement>('[data-dock-modal]')!;
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(document.querySelector(".dock-modal-backdrop")).not.toBeNull();
    fireEvent.click(document.querySelector(".dock-modal-backdrop")!);
    expect(store.getSnapshot().modalPanel).toBe(panel);
    act(() => entry.focus());
    expect(document.activeElement).not.toBe(entry);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    flush();
    expect(store.getSnapshot().modalPanel).toBeNull();
    expect(document.activeElement).toBe(entry);
  });

  it("keeps the same content through all five placements, hiding and restoring", () => {
    geometry();
    let store!: DockStore;
    const mounted = vi.fn(), unmounted = vi.fn();
    function Body() { useEffect(() => { mounted(); return unmounted; }, []); return <input aria-label="retained draft" defaultValue="keep me" />; }
    function Surface() {
      const dock = useDock(); store = dock.store;
      const location = locatePanel(dock.layout, "terminal");
      return <><div className="adaptive-workbench"><section key={location?.region ?? "hidden"}>{location && <DockSlot id="terminal" />}</section></div><DockPanel id="terminal"><Body /></DockPanel></>;
    }
    render(<DockProvider definitions={WORKBENCH_PANELS}><Surface /></DockProvider>);
    flush(); flush();
    const input = document.querySelector<HTMLInputElement>('[aria-label="retained draft"]')!;
    input.value = "edited";
    for (const region of ["left", "rail", "right", "bottom", "float"] as const) {
      act(() => store.dispatch({ type: "move", panels: ["terminal"], target: { region } }));
      flush();
      expect(document.querySelector('[aria-label="retained draft"]')).toBe(input);
      expect(input.value).toBe("edited");
      expect(document.querySelectorAll('[data-panel="terminal"]')).toHaveLength(1);
    }
    act(() => store.dispatch({ type: "hide", panels: ["terminal"] })); flush();
    expect(input.closest<HTMLElement>('[data-panel]')?.hidden).toBe(true);
    act(() => store.dispatch({ type: "open", panel: "terminal" })); flush(); flush();
    expect(document.querySelector('[aria-label="retained draft"]')).toBe(input);
    expect(mounted).toHaveBeenCalledOnce();
    expect(unmounted).not.toHaveBeenCalled();
  });
});

describe("dock tab chrome", () => {
  it.each([false, true])("closes a diagram from its menu while independent registrations survive locale switches (preview=%s)", preview => {
    geometry();
    const store = new DockStore(null), diagram = "diagram-view:flow" as const, file = "file-view:notes" as const;
    store.switchScope({ target: "local", project: "project", session: "a" }, preview);
    store.dispatch({ type: "file-open", panel: file, descriptor: { targetId: null, workspaceId: "project", path: "notes.md", fileId: "notes", title: "notes.md", scope: "conversation" } });
    store.dispatch({ type: "diagram-open", panel: diagram, descriptor: { code: "flowchart LR; A-->B" } });
    const close = vi.fn(() => store.dispatch({ type: "diagram-close", panels: [diagram] }));
    function Menus({ showFile }: { showFile: boolean }) {
      const { setFileViewDefinitions, setDiagramViewDefinitions } = useDockEngine(), { t } = useI18n();
      useLayoutEffect(() => {
        setFileViewDefinitions(showFile ? [{ id: file, title: "notes.md •", icon: "file" }] : []);
        return () => setFileViewDefinitions([]);
      }, [showFile, setFileViewDefinitions]);
      useLayoutEffect(() => {
        setDiagramViewDefinitions([{ id: diagram, title: t("diagrams.title"), icon: "chart", close: { label: t("diagrams.close"), tip: t("diagrams.close"), run: close } }]);
        return () => setDiagramViewDefinitions([]);
      }, [t, setDiagramViewDefinitions]);
      return <><DockPanelMenu panels={[file]} /><DockPanelMenu panels={[diagram]} /></>;
    }
    const surface = (language: "zh" | "en", showFile = true) => <I18nProvider forcedLanguage={language}><PreviewSurface preview={preview}><DockProvider definitions={WORKBENCH_PANELS} store={store}><Menus showFile={showFile} /></DockProvider></PreviewSurface></I18nProvider>;
    const view = render(surface("zh"));
    expect(view.getByRole("menuitem", { name: "关闭图表" })).toBeDefined();
    expect(view.getByText("notes.md •")).toBeDefined();
    view.rerender(surface("en", false));
    expect(view.getByRole("menuitem", { name: "Close diagram" })).toBeDefined();
    expect(view.getByText("notes.md")).toBeDefined();
    view.rerender(surface("zh", false));
    expect(store.getSnapshot().layout.diagramViews[diagram]?.code).toBe("flowchart LR; A-->B");
    fireEvent.click(view.getByRole("menuitem", { name: "关闭图表" }));
    expect(close).toHaveBeenCalledOnce();
    expect(store.getSnapshot().layout.diagramViews[diagram]).toBeUndefined();
    expect(store.getSnapshot().layout.hidden[diagram]).toBeUndefined();
    expect(store.getSnapshot().layout.fileViews[file]?.path).toBe("notes.md");
    store.dispose();
  });

  function setup() {
    geometry();
    const store = new DockStore(null);
    store.dispatch({ type: "move", panels: ["changes", "git", "browser", "computer"], target: { region: "right" } });
    store.dispatch({ type: "move", panels: ["files"], target: { region: "float" } });
    const mounted = vi.fn(), unmounted = vi.fn();
    function Body() { useEffect(() => { mounted(); return unmounted; }, []); return <input aria-label="floating draft" defaultValue="keep" />; }
    render(<DockProvider definitions={WORKBENCH_PANELS} store={store}><div className="adaptive-workbench"><DockGroupRegion region="right" visible /><DockGroupRegion region="bottom" visible /></div><DockFloatingLayer /><DockPanel id="files"><Body /></DockPanel></DockProvider>);
    flush(); flush();
    const groupId = store.getSnapshot().layout.floats[0]!.id;
    const float = () => document.querySelector<HTMLElement>(`[data-dock-float="${groupId}"]`)!;
    return { store, groupId, float, mounted, unmounted };
  }

  it("uses a standalone page until a second tool joins and preserves its body on collapse", () => {
    const { store, groupId, float, mounted, unmounted } = setup();
    const input = document.querySelector<HTMLInputElement>('[aria-label="floating draft"]')!;
    input.value = "edited";
    expect(float().querySelector('.dock-tab-strip')).toBeNull();
    expect(float().querySelector('.dock-group-body')?.getAttribute('aria-label')).toBe("Explorer");
    act(() => store.dispatch({ type: "move", panels: ["git"], target: { region: "float", groupId } })); flush();
    expect(float().querySelectorAll('[role="tab"]')).toHaveLength(2);
    expect(float().querySelector('.dock-group-grip, .dock-menu-button:not(.dock-pin-button)')).toBeNull();
    const close = float().querySelector<HTMLButtonElement>('[data-dock-tab="git"] .dock-tab-close')!;
    close.focus();
    fireEvent.click(close); flush(); flush();
    expect(float().querySelector('.dock-tab-strip')).toBeNull();
    expect(document.activeElement).toBe(float());
    expect(document.querySelector('[aria-label="floating draft"]')).toBe(input);
    expect(input.value).toBe("edited");
    expect(mounted).toHaveBeenCalledOnce();
    expect(unmounted).not.toHaveBeenCalled();
    act(() => store.dispatch({ type: "move", panels: ["git"], target: { region: "float", groupId } })); flush();
    act(() => store.dispatch({ type: "move", panels: ["git"], target: { region: "right" } })); flush();
    expect(float().querySelector('.dock-tab-strip')).toBeNull();
  });

  it("reveals each strip's left-edge grip only near the edge", () => {
    setup();
    for (const region of ["right", "bottom"]) {
      const strip = document.querySelector<HTMLElement>(`.dock-group-region-${region} .dock-tab-strip`)!;
      const grip = strip.querySelector<HTMLButtonElement>('.dock-group-grip')!;
      const visible = () => strip.classList.contains('is-grip-visible');
      expect(grip).not.toBeNull();
      expect(visible()).toBe(false);
      fireEvent.pointerMove(strip, { clientX: 100, clientY: 16 });
      expect(visible()).toBe(false);
      fireEvent.pointerMove(strip, { clientX: 8, clientY: 16 });
      expect(visible()).toBe(true);
      fireEvent.pointerMove(strip, { clientX: 24, clientY: 16 });
      expect(visible()).toBe(true);
      fireEvent.pointerMove(strip, { clientX: 80, clientY: 16 });
      expect(visible()).toBe(false);
      act(() => grip.focus());
      expect(visible()).toBe(true);
      act(() => strip.querySelector<HTMLButtonElement>('[role="tab"]')!.focus());
      expect(visible()).toBe(false);
    }
  });

  it("opens a new tab from the strip's pinned add button", () => {
    const { store } = setup();
    const strip = document.querySelector<HTMLElement>('.dock-group-region-right .dock-tab-strip')!;
    const add = strip.querySelector<HTMLButtonElement>('.dock-tab-add')!;
    expect(add).not.toBeNull();
    // A sibling of the scroller, so tab overflow can never scroll it away.
    expect(add.closest('[role="tablist"]')).toBeNull();
    // A short row keeps it next to the last tab, not against the strip's end.
    expect(add.previousElementSibling).toBe(strip.querySelector('[role="tablist"]'));
    expect(store.getSnapshot().layout.right.groups[0]!.panels).not.toContain("terminal");

    fireEvent.click(add);
    const items = () => [...document.querySelectorAll<HTMLButtonElement>('[data-dock-menu="popup"] [role="menuitem"]')];
    const terminal = items().find(node => node.textContent?.trim().startsWith("Terminal"))!;
    expect(terminal).toBeDefined();
    // The menu only offers tabs this group does not already hold.
    expect(items().some(node => node.textContent?.trim().startsWith("Changes"))).toBe(false);

    fireEvent.click(terminal);
    const right = store.getSnapshot().layout.right.groups[0]!;
    expect(right.panels).toContain("terminal");
    expect(right.active).toBe("terminal");
    expect(store.getSnapshot().layout.bottom.groups[0]!.panels).not.toContain("terminal");
  });

  it("opens tab and group actions from right-click or the keyboard without a More button", () => {
    const { float } = setup();
    const strip = document.querySelector<HTMLElement>('.dock-group-region-right .dock-tab-strip')!;
    const tab = strip.querySelector<HTMLButtonElement>('[role="tab"]')!;
    const item = (en: string, zh: string) => [...document.querySelectorAll<HTMLButtonElement>('[data-dock-menu="popup"] [role="menuitem"]')].find(node => [en, zh].includes(node.textContent?.trim() ?? ""))!;
    expect(strip.querySelector('.dock-menu-button:not(.dock-tab-add)')).toBeNull();
    fireEvent.contextMenu(tab, { clientX: 100, clientY: 70 });
    expect(document.querySelectorAll('[data-dock-menu="popup"]')).toHaveLength(1);
    fireEvent.click(item("Tab group", "标签组"));
    expect(item("Add tool", "添加工具")).toBeDefined();
    expect(item("Hide right sidebar", "隐藏右侧栏")).toBeDefined();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" }); flush();
    expect(document.activeElement).toBe(tab);
    fireEvent.keyDown(tab, { key: "F10", shiftKey: true });
    expect(document.querySelectorAll('[data-dock-menu="popup"]')).toHaveLength(1);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" }); flush();
    fireEvent.contextMenu(strip, { clientX: 200, clientY: 70 });
    expect(item("Add tool", "添加工具")).toBeDefined();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" }); flush();
    const header = float().querySelector<HTMLElement>('.dock-float-titlebar')!;
    fireEvent.keyDown(header, { key: "ContextMenu" });
    expect(item("Move group to", "整组移动到")).toBeDefined();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" }); flush();
    expect(document.activeElement).toBe(header);
    fireEvent.contextMenu(float().querySelector('.dock-group-body')!);
    expect(document.querySelector('[data-dock-menu="popup"]')).toBeNull();
  });
});

describe("conversation rail", () => {
  it("commits a mode switch even when snapshot capture is suspended", async () => {
    geometry();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const transitions: { update: () => void; skipTransition: ReturnType<typeof vi.fn>; finish: () => void }[] = [];
    Object.defineProperty(document, "startViewTransition", { configurable: true, value: (update: () => void) => {
      let finish!: () => void;
      const finished = new Promise<void>(resolve => { finish = resolve; });
      const skipTransition = vi.fn(finish);
      transitions.push({ update, skipTransition, finish });
      return { ready: new Promise<void>(() => {}), finished, skipTransition };
    } });
    try {
      const store = new DockStore(null);
      store.dispatch({ type: "card", panel: "agents", collapsed: false });
      store.dispatch({ type: "railMode", mode: "expanded" });
      function Surface() {
        const { layout } = useDock();
        return <><div className="adaptive-workbench"><div className="convo-wrap"><DockRail mode={layout.rail.mode} /></div></div><DockPanel id="agents"><input aria-label="animated draft" defaultValue="keep" /></DockPanel></>;
      }
      render(<DockProvider definitions={WORKBENCH_PANELS} store={store}><Surface /></DockProvider>);
      flush(); flush();
      const input = document.querySelector<HTMLInputElement>('[aria-label="animated draft"]')!;
      input.value = "edited";
      const toggle = () => document.querySelector<HTMLButtonElement>(".dock-rail-toolbar > button:nth-of-type(2)")!;
      fireEvent.click(toggle());
      await act(async () => { vi.advanceTimersByTime(100); });
      expect(store.getSnapshot().layout.rail.mode).toBe("compact");
      expect(transitions[0]!.skipTransition).toHaveBeenCalledOnce();
      expect(document.documentElement.hasAttribute("data-dock-rail-transition")).toBe(false);
      fireEvent.click(toggle());
      act(() => transitions[1]!.update());
      flush(); flush();
      act(() => transitions[0]!.update());
      expect(store.getSnapshot().layout.rail.mode).toBe("expanded");
      expect(document.querySelector('[aria-label="animated draft"]')).toBe(input);
      expect(input.value).toBe("edited");
      await act(async () => transitions[1]!.finish());
      expect(document.documentElement.hasAttribute("data-dock-rail-transition")).toBe(false);
      act(() => store.dispatch({ type: "move", panels: ["logs"], target: { region: "rail" } }));
      flush(); flush();
      const title = (id: string) => document.querySelector<HTMLButtonElement>(`.dock-rail-expanded [data-dock-card="${id}"] .dock-card-title`)!;
      fireEvent.click(title("agents"));
      fireEvent.click(title("logs"));
      expect(store.getSnapshot().layout.cards.agents.collapsed).toBe(true);
      act(() => transitions[3]!.update());
      expect(store.getSnapshot().layout.cards.logs.collapsed).toBe(true);
      await act(async () => transitions[3]!.finish());
      fireEvent.click(title("agents"));
      fireEvent.click(title("agents"));
      act(() => transitions[5]!.update());
      expect(store.getSnapshot().layout.cards.agents.collapsed).toBe(true);
      await act(async () => transitions[5]!.finish());
      expect(document.documentElement.hasAttribute("data-dock-rail-transition")).toBe(false);
    } finally {
      delete (document as Partial<Document>).startViewTransition;
      vi.useRealTimers();
    }
  });

  it("opens compact tools and retains drafts when switching the rail mode", () => {
    geometry();
    const store = new DockStore(null);
    store.dispatch({ type: "card", panel: "agents", collapsed: false });
    store.dispatch({ type: "railMode", mode: "compact" });
    function Surface() {
      const { layout } = useDock();
      return <><div className="adaptive-workbench"><div className="convo-wrap"><DockRail mode={layout.rail.mode} /></div></div><DockPanel id="agents"><input aria-label="agent draft" defaultValue="keep" /></DockPanel></>;
    }
    render(<DockProvider definitions={WORKBENCH_PANELS} store={store}><Surface /></DockProvider>);
    flush(); flush();
    const icon = () => document.querySelector<HTMLButtonElement>('[data-dock-rail-icon="agents"]')!;
    fireEvent.click(icon()); flush(); flush();
    const input = document.querySelector<HTMLInputElement>('[aria-label="agent draft"]')!;
    input.value = "edited";
    expect(icon().getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(window, { key: "Escape" }); flush();
    expect(icon().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(icon());
    fireEvent.click(document.querySelector<HTMLButtonElement>(".dock-rail-toolbar > button:nth-of-type(2)")!); flush(); flush();
    expect(store.getSnapshot().layout.rail.mode).toBe("expanded");
    expect(document.querySelector('[aria-label="agent draft"]')).toBe(input);
    expect(input.value).toBe("edited");
    const title = () => document.querySelector<HTMLButtonElement>('.dock-rail-expanded [data-dock-card="agents"] .dock-card-title')!;
    fireEvent.click(title()); flush(); flush();
    expect(title().getAttribute("aria-expanded")).toBe("false");
    expect(input.closest<HTMLElement>('[data-panel]')?.hidden).toBe(true);
    fireEvent.click(title()); flush(); flush();
    expect(title().getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector('[aria-label="agent draft"]')).toBe(input);
    expect(input.value).toBe("edited");
    fireEvent.click(document.querySelector<HTMLButtonElement>(".dock-rail-toolbar > button:nth-of-type(2)")!); flush();
    fireEvent.click(icon()); flush(); flush();
    expect(document.querySelector('[aria-label="agent draft"]')).toBe(input);
    expect(input.value).toBe("edited");
    fireEvent.click(document.querySelector<HTMLButtonElement>(".dock-rail-toolbar > button:last-child")!); flush();
    expect(store.getSnapshot().layout.rail.mode).toBe("hidden");
    expect(document.querySelector(".dock-rail-compact, .dock-rail-expanded")).toBeNull();
  });
});

describe("live dock drag", () => {
  function setup(partial = false, left = false) {
    geometry();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.matches(".adaptive-workbench")) return new DOMRect(60, 50, 1400, 900);
      if (this.matches(".sidebar")) return new DOMRect(60, 50, 272, 900);
      if (this.matches("#sbProjects")) return new DOMRect(60, 150, 272, 750);
      if (this.matches(".sb-footer")) return new DOMRect(60, 900, 272, 50);
      if (this.closest(".dock-groups")) return new DOMRect(1060, 50, 400, 900);
      const floating = this.closest<HTMLElement>(".dock-float");
      if (floating) {
        const x = Number.parseFloat(floating.style.left), y = Number.parseFloat(floating.style.top);
        const w = Number.parseFloat(floating.style.width), h = Number.parseFloat(floating.style.height);
        return this.matches(".dock-slot, .dock-group-body") ? new DOMRect(x, y + 70, w, h - 70) : new DOMRect(x, y, w, h);
      }
      return new DOMRect(60, 50, 400, 280);
    });
    const store = new DockStore(null);
    store.dispatch({ type: "open", panel: "changes" });
    store.dispatch({ type: "move", panels: partial ? ["files", "git"] : ["files"], target: { region: "float", rect: { x: 0, y: 0, width: 560, height: 400 } } });
    let hosts!: PanelHosts;
    const mounted = vi.fn(), unmounted = vi.fn();
    function Body() { useEffect(() => { mounted(); return unmounted; }, []); return <input aria-label="live draft" defaultValue="keep" />; }
    function Surface() {
      hosts = useDockEngine().hosts;
      const { layout } = useDock();
      return <><div className="adaptive-workbench">{left && <aside className="sidebar"><section id="sbProjects">Projects</section><div id="sbDivider" style={{ height: 9 }} hidden />{layout.left.panels.length > 0 && <div className="dock-left-cards"><DockCardRegion region="left" /></div>}<footer className="sb-footer" /></aside>}<DockGroupRegion region="right" visible /></div><DockFloatingLayer /><DockPanel id="files"><Body /></DockPanel><DockPanel id="git"><p>Remaining Git panel</p></DockPanel></>;
    }
    const view = render(<DockProvider definitions={WORKBENCH_PANELS} store={store}><Surface /></DockProvider>);
    flush(); flush();
    Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: () => [] });
    const input = document.querySelector<HTMLInputElement>('[aria-label="live draft"]')!;
    input.value = "edited";
    const host = hosts.get("files").element;
    host.scrollTop = 37;
    const source = document.querySelector<HTMLElement>(partial ? '.dock-float [data-dock-tab="files"] [role="tab"]' : ".dock-float-titlebar")!;
    const start = store.getSnapshot().layout;
    const move = (x: number, y: number) => { fireEvent.pointerMove(window, { pointerId: 1, clientX: x, clientY: y }); flush(); };
    fireEvent.pointerDown(source, { pointerId: 1, button: 0, clientX: 70, clientY: 60 });
    return { store, hosts, input, host, source, start, move, mounted, unmounted, view };
  }

  it("moves the same live content in the same frame and commits only on drop", () => {
    const { store, input, host, start, move, mounted, unmounted } = setup();
    move(110, 100);
    const frame = document.querySelector<HTMLElement>(".dock-floating-layer > .dock-float")!;
    expect(frame.style.transform).toBe("translate3d(40px,40px,0)");
    move(190, 160);
    expect(frame.style.transform).toBe("translate3d(120px,100px,0)");
    expect(frame.style.left).toBe("60px");
    expect(store.getSnapshot().layout).toBe(start);
    expect(document.querySelectorAll('[data-panel="files"]')).toHaveLength(1);
    expect(document.querySelector('[aria-label="live draft"]')).toBe(input);
    expect(input.value).toBe("edited");
    expect(host.scrollTop).toBe(37);
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 210, clientY: 180 });
    expect(store.getSnapshot().layout.floats[0]!.rect).toMatchObject({ x: 140, y: 120 });
    expect(frame.style.transform).toBe("");
    expect(mounted).toHaveBeenCalledOnce();
    expect(unmounted).not.toHaveBeenCalled();
  });

  it("keeps the frame rigid while entering and leaving a drop target", () => {
    const { store, start, move, input } = setup(false, true);
    move(150, 100);
    const frame = document.querySelector<HTMLElement>(".dock-in-flight")!;
    expect(document.querySelector<HTMLElement>(".dock-drop-ghost")?.dataset.destination).toBe("left");
    const width = frame.style.width;
    move(800, 400);
    expect(frame.style.width).toBe(width);
    expect(document.querySelector(".dock-drop-ghost")).toBeNull();
    expect(store.getSnapshot().layout).toBe(start);
    fireEvent.keyDown(window, { key: "Escape" }); flush();
    expect(document.querySelector('[aria-label="live draft"]')).toBe(input);
    expect(input.value).toBe("edited");
    expect(frame.style.transform).toBe("");
  });

  it("borrows a single live tab and returns the same draft on cancellation", () => {
    const { host, move, input, store, start } = setup(true);
    move(790, 390);
    expect(host.closest(".dock-carrier-body")).not.toBeNull();
    expect(host.contains(input)).toBe(true);
    const carrier = host.closest<HTMLElement>(".dock-in-flight")!;
    const width = carrier.style.width;
    move(900, 550);
    expect(carrier.style.width).toBe(width);
    expect(carrier.style.transform).toBe("translate3d(830px,490px,0)");
    fireEvent.keyDown(window, { key: "Escape" }); flush();
    expect(host.closest(".dock-carrier-body")).toBeNull();
    expect(store.getSnapshot().layout).toBe(start);
    expect(document.querySelector('[aria-label="live draft"]')).toBe(input);
  });

  it.each(["escape", "pointercancel", "blur", "scope", "unmount"])("clears transient ownership on %s", reason => {
    const { store, host, start, move, view } = setup();
    move(190, 160);
    if (reason === "escape") fireEvent.keyDown(window, { key: "Escape" });
    else if (reason === "pointercancel") fireEvent.pointerCancel(window, { pointerId: 1 });
    else if (reason === "blur") { fireEvent.blur(window); expect(document.body.classList.contains("dock-dragging")).toBe(true); fireEvent.keyDown(window, { key: "Escape" }); }
    else if (reason === "scope") act(() => store.switchScope({ target: "local", project: null, session: "other" }, false));
    else view.unmount();
    expect(document.querySelector(".dock-in-flight")).toBeNull();
    expect(document.querySelector(".dock-drag-preview, .dock-drag-source")).toBeNull();
    expect(document.body.classList.contains("dock-dragging")).toBe(false);
    if (reason !== "scope" && reason !== "unmount") {
      expect(store.getSnapshot().layout).toBe(start);
      expect(host.style.left).toBe("60px");
      expect(host.style.top).toBe("120px");
    }
    const after = store.getSnapshot().layout;
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 500, clientY: 300 }); flush();
    expect(store.getSnapshot().layout).toBe(after);
  });
});

describe("dock pointer protocol", () => {
  function setup() {
    geometry();
    const store = new DockStore(null);
    function Surface() {
      const { hosts } = useDockEngine();
      return <div className="adaptive-workbench"><header data-testid="source" onPointerDown={event => beginDockDrag(event, store, ["files"], undefined, hosts)}>Files</header><div data-dock-entry="right">Right</div></div>;
    }
    render(<DockProvider definitions={WORKBENCH_PANELS} store={store}><Surface /></DockProvider>);
    const source = document.querySelector("header")!;
    const target = document.querySelector('[data-dock-entry]')!;
    Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: () => [target] });
    return { store, source };
  }
  it("previews hidden shared regions within their actual workbench area", () => {
    geometry();
    render(<div data-dock-workbench><div className="cw-navigation-slot" /><div className="cw-shell-main"><div className="cw-workbench"><div className="cw-right-slot" /></div></div></div>);
    const box = (selector: string, rect: DOMRect) => { document.querySelector<HTMLElement>(selector)!.getBoundingClientRect = vi.fn(() => rect); };
    box("[data-dock-workbench]", new DOMRect(0, 36, 1600, 964));
    box(".cw-navigation-slot", new DOMRect(0, 36, 56, 964));
    box(".cw-shell-main", new DOMRect(328, 36, 1272, 964));
    box(".cw-workbench", new DOMRect(328, 80, 1272, 884));
    box(".cw-right-slot", new DOMRect(1600, 80, 0, 884));
    const layout = createDefaultLayout();
    const entry = document.createElement("div");
    entry.getBoundingClientRect = () => new DOMRect(1300, 40, 32, 32);
    document.body.append(entry);
    for (const region of ["right", "bottom"]) {
      entry.dataset.dockEntry = region;
      const index = new SpatialHitIndex({ surface: document, layout }, () => {});
      expect(index.hit({ x: 1310, y: 55 }, false)?.rect).toEqual(region === "right"
        ? { x: 1120, y: 80, width: 480, height: 884 } : { x: 328, y: 760, width: 1272, height: 240 });
      index.dispose();
    }
  });
  it("keeps the conversation directory unsnapped while retaining left tool targets", () => {
    render(<aside className="sidebar"><section id="sbProjects" /><div data-dock-cards="left" className="dock-card-list" /></aside>);
    const sidebar = document.querySelector<HTMLElement>(".sidebar")!;
    sidebar.getBoundingClientRect = () => new DOMRect(60, 50, 272, 900);
    sidebar.children[0]!.getBoundingClientRect = () => new DOMRect(60, 110, 272, 250);
    sidebar.children[1]!.getBoundingClientRect = () => new DOMRect(60, 400, 272, 200);
    const index = new SpatialHitIndex({ surface: document, layout: createDefaultLayout() }, () => {});
    expect(index.hit({ x: 200, y: 70 }, false)?.target?.region).toBe("left");
    expect(index.hit({ x: 200, y: 250 }, false)).toBeNull();
    expect(index.hit({ x: 200, y: 450 }, false)?.target?.region).toBe("left");
    index.dispose();
  });

  it("does not edit layout until drop, and cancels with Escape", () => {
    const { store, source } = setup();
    const start = store.getSnapshot().layout;
    fireEvent.pointerDown(source, { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 300, clientY: 100 }); flush();
    expect(store.getSnapshot().layout).toBe(start);
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 300, clientY: 100 });
    expect(store.getSnapshot().layout).toBe(start);
    expect(document.querySelector(".dock-drag-preview")).toBeNull();
  });
  it("names distinct region entries and disables snapping for floating", () => {
    setup();
    for (const region of ["left", "rail", "right", "bottom"] satisfies DockRegionId[]) {
      document.querySelector<HTMLElement>('[data-dock-entry]')!.dataset.dockEntry = region;
      const index = new SpatialHitIndex({ surface: document, layout: createDefaultLayout() }, () => {});
      expect(index.hit({ x: 200, y: 100 }, false)?.target?.region).toBe(region);
      expect(index.hit({ x: 200, y: 100 }, true)).toBeNull();
      index.dispose();
    }
  });

  it("gives every tool instance its own body and keeps their drafts apart", () => {
    geometry();
    const store = new DockStore(null);
    render(<DockProvider definitions={WORKBENCH_PANELS} store={store}>
      <div className="adaptive-workbench">
        <div><DockSlot id="files" /></div>
        <div><DockSlot id="files@2" /></div>
      </div>
      <PanelInstances base="files">{id => <input aria-label={`draft ${id}`} defaultValue="" />}</PanelInstances>
    </DockProvider>);
    flush(); flush();
    const primary = document.querySelector<HTMLInputElement>('[aria-label="draft files"]')!;
    fireEvent.change(primary, { target: { value: "left" } });
    act(() => store.openIn("files", { region: "right" }));
    flush(); flush();
    const second = document.querySelector<HTMLInputElement>('[aria-label="draft files@2"]')!;
    expect(second).not.toBe(primary);
    expect(primary.isConnected).toBe(true);
    fireEvent.change(second, { target: { value: "right" } });
    expect(primary.value).toBe("left");
    expect(document.querySelectorAll('[data-panel="files"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-panel="files@2"]')).toHaveLength(1);
  });

  it("registers the same body for a tool's extra instance", () => {
    geometry();
    const store = new DockStore(null);
    store.dispatch({ type: "open", panel: "changes" });
    render(<DockProvider definitions={WORKBENCH_PANELS} store={store}>
      <div className="adaptive-workbench">
        <div><DockSlot id="changes" /></div>
        <div><DockSlot id="changes@2" /></div>
      </div>
      <PanelRegistration panels={{ changes: <input aria-label="changes body" /> }} />
    </DockProvider>);
    flush(); flush();
    act(() => store.openIn("changes", { region: "left" }));
    flush(); flush();
    expect(document.querySelectorAll('[data-panel="changes@2"]')).toHaveLength(1);
    expect(document.querySelectorAll('input[aria-label="changes body"]')).toHaveLength(2);
  });
});
