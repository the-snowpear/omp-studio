import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ILink, ILinkProvider } from "@xterm/xterm";
import type { TmuxTopology } from "../../../desktop/src/tmux/tmux-shared";
import { TerminalSessions } from "../terminalSessions";
import { TmuxWindowView } from "./TmuxWindowView";
import { I18nProvider } from "../i18n";
import { __resetAppSettingsForTests, updateAppSettings } from "../settings/appSettings";
import { pushGlobalToast } from "../ToastHost";

type TerminalMock = {
  options: Record<string, unknown>;
  selection: string;
  linkText: string;
  modes: { mouseTrackingMode: "none" | "vt200" };
  keyHandler: (event: KeyboardEvent) => boolean;
  clearSelection: ReturnType<typeof vi.fn>;
  paste: ReturnType<typeof vi.fn>;
  selectAll: ReturnType<typeof vi.fn>;
  clear: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
  registerLinkProvider: ReturnType<typeof vi.fn<(provider: ILinkProvider) => { dispose(): void }>>;
};
const mocks = vi.hoisted(() => ({ options: [] as Record<string, unknown>[], terminals: [] as TerminalMock[] }));
vi.mock("../ToastHost", async importOriginal => ({ ...await importOriginal<typeof import("../ToastHost")>(), pushGlobalToast: vi.fn() }));
vi.mock("@xterm/xterm", () => ({ Terminal: class {
  element = document.createElement("div"); options: Record<string, unknown>;
  selection = ""; linkText = "";
  modes = { mouseTrackingMode: "none" as "none" | "vt200" };
  keyHandler = (_event: KeyboardEvent) => true;
  hasSelection = vi.fn(() => this.selection.length > 0);
  getSelection = vi.fn(() => this.selection);
  clearSelection = vi.fn(() => { this.selection = ""; });
  paste = vi.fn(); selectAll = vi.fn(); clear = vi.fn(); focus = vi.fn();
  attachCustomKeyEventHandler = vi.fn((handler: (event: KeyboardEvent) => boolean) => { this.keyHandler = handler; });
  buffer = { active: { length: 1, getLine: (row: number) => row === 0 ? { isWrapped: false, length: this.linkText.length, getCell: (column: number) => ({ getWidth: () => 1, getChars: () => this.linkText[column] ?? "" }) } : undefined } };
  registerLinkProvider = vi.fn((_provider: ILinkProvider) => ({ dispose: vi.fn() }));
  constructor(options: Record<string, unknown>) { this.options = options; mocks.options.push(options); mocks.terminals.push(this); }
  open(node: HTMLElement) { node.append(this.element); }
  onData() {} resize() {} dispose() {} write() {} loadAddon() {}
} }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} proposeDimensions() { return { cols: 80, rows: 24 }; } } }));
const stores: TerminalSessions[] = [];
afterEach(() => { cleanup(); stores.splice(0).forEach(store => store.close()); vi.unstubAllGlobals(); vi.mocked(pushGlobalToast).mockClear(); mocks.options.length = 0; mocks.terminals.length = 0; __resetAppSettingsForTests(null); });
function topology(): TmuxTopology {
  return { connectionId: "connection", targetId: "remote", workspaceId: "ws", state: "attached", windows: [{ id: "@0", index: 0, name: "shell", cols: 80, rows: 24, zoomed: false, layout: { type: "row", x: 0, y: 0, cols: 80, rows: 24, children: [{ type: "pane", paneId: "%0", x: 0, y: 0, cols: 40, rows: 24 }, { type: "pane", paneId: "%1", x: 41, y: 0, cols: 39, rows: 24 }] } }], panes: { "%0": { terminalId: "pane0", windowId: "@0", active: true, title: "shell", paused: false, dead: false, off: false }, "%1": { terminalId: "pane1", windowId: "@0", active: false, title: "server", paused: true, dead: false, off: false } } };
}
it("places panes in character cells, preserves the border gap, and selects the clicked pane", () => {
  const value = topology(), command = vi.fn(async () => {}), store = new TerminalSessions(undefined);
  const view = render(<I18nProvider forcedLanguage="en"><TmuxWindowView topology={value} window={value.windows[0]!} store={store} active demo command={command} /></I18nProvider>);
  const right = view.container.querySelector<HTMLElement>('[data-pane-id="%1"]')!;
  expect(right.style.left).toBe("328px"); expect(right.style.top).toBe("0px"); expect(right.style.width).toBe("312px"); expect(right.style.height).toBe("384px");
  fireEvent.mouseDown(right);
  expect(command).toHaveBeenCalledWith({ kind: "selectPane", paneId: "%1" });
  expect(view.getByRole("status").textContent).toContain("resynchronizing");
});
it("converts divider movement into cells before requesting resize", () => {
  vi.stubGlobal("PointerEvent", MouseEvent);
  const value = topology(), command = vi.fn(async () => {}), store = new TerminalSessions(undefined);
  const view = render(<TmuxWindowView topology={value} window={value.windows[0]!} store={store} active demo command={command} />);
  const divider = view.getByRole("separator");
  divider.setPointerCapture = vi.fn();
  fireEvent.pointerDown(divider, { clientX: 320, pointerId: 1 });
  fireEvent.pointerMove(divider, { clientX: 344, pointerId: 1 });
  fireEvent.pointerUp(divider, { pointerId: 1 });
  expect(command).toHaveBeenCalledWith({ kind: "resizePane", paneId: "%0", axis: "x", cells: 43 });
});
it("tmux xterms use raw line feeds and native pane dimensions", () => {
  const value = topology(), store = new TerminalSessions(undefined);
  render(<TmuxWindowView topology={value} window={value.windows[0]!} store={store} active={false} demo={false} command={async () => {}} />);
  expect(mocks.options).toHaveLength(2);
  expect(mocks.options[0]).toMatchObject({ convertEol: false, cols: 40, rows: 24 });
  expect(mocks.options[1]).toMatchObject({ convertEol: false, cols: 39, rows: 24 });
  store.close();
});

function interactiveTmux({ state = "attached", dead = false }: { state?: TmuxTopology["state"]; dead?: boolean } = {}) {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const clipboard = { writeText: vi.fn().mockResolvedValue(undefined), readText: vi.fn().mockResolvedValue("tmux paste\nnext line") };
  vi.stubGlobal("navigator", { clipboard, platform: "Win32", language: "en" });
  const original = topology();
  const value: TmuxTopology = { ...original, state, panes: { ...original.panes, "%0": { ...original.panes["%0"]!, dead }, "%1": { ...original.panes["%1"]!, paused: false } } };
  const api = { create: vi.fn(async () => ({ id: "shell", name: "Shell", cwd: "/work" })), write: vi.fn(async () => {}), resize: vi.fn(async () => {}), dispose: vi.fn(async () => {}), onData: () => () => {}, onExit: () => () => {} };
  const store = new TerminalSessions(api); stores.push(store);
  const command = vi.fn(async () => {});
  const surface = (topology = value, language: "zh" | "en" = "en") => <I18nProvider forcedLanguage={language}><TmuxWindowView topology={topology} window={topology.windows[0]!} store={store} active demo={false} command={command} /></I18nProvider>;
  const view = render(surface());
  const term = mocks.terminals.find(term => term.options.convertEol === false)!;
  const node = view.container.querySelector<HTMLElement>('[data-pane-id="%0"] .tmux-xterm')!;
  const rightClick = (init: MouseEventInit = {}) => fireEvent.contextMenu(node, { button: 2, clientX: 32, clientY: 48, ...init });
  return { term, node, rightClick, clipboard, value, view, surface, command };
}

function hoverTmuxLink(term: TerminalMock): ILink {
  term.linkText = "https://example.com/tmux";
  let link!: ILink;
  term.registerLinkProvider.mock.calls.at(-1)![0].provideLinks(1, links => { link = links![0]!; });
  link.hover?.(new MouseEvent("mousemove"), link.text);
  return link;
}

describe("tmux terminal interactions", () => {
  it("uses the same four-item menu and copies without propagating menu clicks to pane selection", async () => {
    const { term, rightClick, clipboard, command } = interactiveTmux();
    rightClick();
    const menu = screen.getByRole("menu", { name: "Terminal menu" });
    expect(within(menu).getAllByRole("menuitem")).toHaveLength(4);
    expect(within(menu).getByRole("menuitem", { name: "Copy" })).toHaveProperty("disabled", true);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    term.selection = "tmux selection"; rightClick();
    const copy = screen.getByRole("menuitem", { name: "Copy" });
    expect(fireEvent.mouseDown(copy)).toBe(false); fireEvent.click(copy);
    await waitFor(() => expect(term.clearSelection).toHaveBeenCalledOnce());
    expect(clipboard.writeText).toHaveBeenCalledWith("tmux selection");
    expect(command).not.toHaveBeenCalled(); expect(term.focus).toHaveBeenCalled();
  });

  it("pastes through xterm and supports select-all and clear", async () => {
    const { term, rightClick } = interactiveTmux();
    rightClick(); fireEvent.click(screen.getByRole("menuitem", { name: "Paste" }));
    await waitFor(() => expect(term.paste).toHaveBeenCalledExactlyOnceWith("tmux paste\nnext line"));
    rightClick(); fireEvent.click(screen.getByRole("menuitem", { name: "Select All" })); expect(term.selectAll).toHaveBeenCalledOnce();
    rightClick(); fireEvent.click(screen.getByRole("menuitem", { name: "Clear" })); expect(term.clear).toHaveBeenCalledOnce();
    expect(screen.queryByRole("menu")).toBeNull(); expect(term.focus).toHaveBeenCalled();
  });

  it("hands the menu to another pane without refocusing the previous terminal", () => {
    const { term, rightClick, view } = interactiveTmux();
    const nextTerm = mocks.terminals.find(candidate => candidate !== term)!;
    const nextPane = view.container.querySelector<HTMLElement>('[data-pane-id="%1"] .tmux-xterm')!;
    rightClick();
    const previousMenu = screen.getByRole("menu");
    term.focus.mockClear(); nextTerm.focus.mockClear();
    fireEvent.contextMenu(nextPane, { button: 2, clientX: 360, clientY: 48 });
    expect(screen.getAllByRole("menu")).toHaveLength(1);
    expect(screen.getByRole("menu")).not.toBe(previousMenu);
    expect(term.focus).not.toHaveBeenCalled();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull(); expect(nextTerm.focus).toHaveBeenCalledOnce();
    expect(term.focus).not.toHaveBeenCalled();
  });

  it("merges links and keeps the captured URL after hover leaves", () => {
    const { term, rightClick, clipboard } = interactiveTmux();
    const link = hoverTmuxLink(term); rightClick(); link.leave?.(new MouseEvent("mouseleave"), link.text);
    expect(screen.getAllByRole("menuitem")).toHaveLength(7);
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy link" }));
    expect(clipboard.writeText).toHaveBeenCalledWith("https://example.com/tmux");
  });

  it("uses smart copy/link/paste priority and preserves a failed copy selection", async () => {
    const { term, rightClick, clipboard } = interactiveTmux();
    act(() => updateAppSettings({ terminalRightClickBehavior: "copyPaste" }));
    const link = hoverTmuxLink(term); term.selection = "selection before URL";
    rightClick();
    await waitFor(() => expect(term.clearSelection).toHaveBeenCalledOnce());
    expect(clipboard.writeText).toHaveBeenCalledWith("selection before URL"); expect(screen.queryByRole("menu")).toBeNull();
    rightClick(); expect(screen.getByRole("menuitem", { name: "Copy link" })).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" }); link.leave?.(new MouseEvent("mouseleave"), link.text);
    rightClick(); await waitFor(() => expect(term.paste).toHaveBeenCalledOnce());
    term.selection = "keep after failure"; clipboard.writeText.mockRejectedValue(new Error("denied"));
    rightClick();
    await waitFor(() => expect(pushGlobalToast).toHaveBeenCalledWith({ message: "Could not write to clipboard", icon: "alert" }, document));
    expect(term.selection).toBe("keep after failure"); expect(term.clearSelection).toHaveBeenCalledOnce();
  });

  it.each(["menu", "copyPaste"] as const)("yields to TUI mouse tracking and supports Shift-right-click (%s)", async behavior => {
    const { term, rightClick, clipboard } = interactiveTmux();
    act(() => updateAppSettings({ terminalRightClickBehavior: behavior })); term.modes.mouseTrackingMode = "vt200";
    expect(rightClick()).toBe(false);
    expect(screen.queryByRole("menu")).toBeNull(); expect(clipboard.readText).not.toHaveBeenCalled(); expect(clipboard.writeText).not.toHaveBeenCalled();
    rightClick({ shiftKey: true });
    if (behavior === "menu") expect(screen.getByRole("menu", { name: "Terminal menu" })).toBeTruthy();
    else await waitFor(() => expect(term.paste).toHaveBeenCalledOnce());
  });

  it.each([{ state: "lost" as const }, { dead: true }])("disables paste when tmux is disconnected or the pane has ended ($state $dead)", state => {
    const { term, rightClick, clipboard } = interactiveTmux(state);
    rightClick();
    const paste = screen.getByRole("menuitem", { name: "Paste" });
    expect(paste).toHaveProperty("disabled", true); expect(paste.getAttribute("data-tip")).toBe("Terminal has ended; cannot paste");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    act(() => updateAppSettings({ terminalRightClickBehavior: "copyPaste" })); rightClick();
    expect(term.paste).not.toHaveBeenCalled(); expect(clipboard.readText).not.toHaveBeenCalled();
    expect(pushGlobalToast).toHaveBeenCalledWith({ message: "Terminal has ended; cannot paste", icon: "alert" }, document);
  });

  it("keeps the shortcut handler current after the pane ends and switches an open menu's language", async () => {
    const { term, rightClick, clipboard, view, value, surface } = interactiveTmux();
    const handler = term.keyHandler;
    term.selection = "original tmux selection"; rightClick();
    view.rerender(surface(value, "zh")); expect(screen.getByRole("menuitem", { name: "复制" })).toBeTruthy();
    view.rerender(surface(value, "en")); expect(screen.getByRole("menuitem", { name: "Copy" })).toBeTruthy();
    view.rerender(surface(value, "zh")); expect(term.selection).toBe("original tmux selection"); expect(term.keyHandler).toBe(handler);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(handler(new KeyboardEvent("keydown", { key: "c", ctrlKey: true, shiftKey: true }))).toBe(false);
    await waitFor(() => expect(term.clearSelection).toHaveBeenCalledOnce());
    view.rerender(surface({ ...value, state: "lost" }, "zh"));
    expect(term.keyHandler).toBe(handler);
    expect(handler(new KeyboardEvent("keydown", { key: "v", ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(clipboard.readText).not.toHaveBeenCalled();
    expect(handler(new KeyboardEvent("keydown", { key: "c", ctrlKey: true }))).toBe(true);
  });
});
