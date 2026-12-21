import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useCallback, useLayoutEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ILink, ILinkProvider } from "@xterm/xterm";
import { __resetAppSettingsForTests, updateAppSettings, useAppSettings } from "./settings/appSettings";
import { applyTypography } from "./settings/typography";
import { TerminalPane } from "./TerminalPane";
import { PENDING_MAX_BYTES, TerminalSessionsProvider, useTerminalSessions } from "./terminalSessions";
import { PreviewModeProvider } from "./preview/PreviewContext";
import { I18nProvider } from "./i18n";
import { pushGlobalToast } from "./ToastHost";
import type { TmuxTopology } from "../../desktop/src/tmux/tmux-shared";

type TerminalMock = {
  cols: number; rows: number;
  options: Record<string, unknown>;
  element: HTMLElement;
  selection: string;
  linkText: string;
  modes: { mouseTrackingMode: "none" | "vt200" };
  keyHandler: (event: KeyboardEvent) => boolean;
  write: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  clearSelection: ReturnType<typeof vi.fn>;
  paste: ReturnType<typeof vi.fn>;
  selectAll: ReturnType<typeof vi.fn>;
  clear: ReturnType<typeof vi.fn>;
  registerLinkProvider: ReturnType<typeof vi.fn<(provider: ILinkProvider) => { dispose(): void }>>;
};
const mocks = vi.hoisted(() => ({ targetId: null as string | null, controlling: true, terminals: [] as TerminalMock[] }));
vi.mock("./workspaces/ExecutionTargets", async importOriginal => ({ ...await importOriginal<typeof import("./workspaces/ExecutionTargets")>(), useExecutionTarget: () => ({ id: mocks.targetId, inventory: { profiles: [], statuses: mocks.targetId ? [{ id: mocks.targetId, state: "connected" }] : [] } }) }));
vi.mock("./web/controlState", async importOriginal => ({ ...await importOriginal<typeof import("./web/controlState")>(), useHostControl: () => mocks.controlling }));
vi.mock("./ToastHost", async importOriginal => ({ ...await importOriginal<typeof import("./ToastHost")>(), pushGlobalToast: vi.fn() }));
vi.mock("@xterm/xterm", () => ({ Terminal: class {
  options: Record<string, unknown>;
  cols = 80; rows = 24;
  element = document.createElement("div");
  selection = ""; linkText = "";
  modes = { mouseTrackingMode: "none" as "none" | "vt200" };
  keyHandler = (_event: KeyboardEvent) => true;
  hasSelection = vi.fn(() => this.selection.length > 0);
  getSelection = vi.fn(() => this.selection);
  clearSelection = vi.fn(() => { this.selection = ""; });
  paste = vi.fn(); selectAll = vi.fn(); clear = vi.fn();
  attachCustomKeyEventHandler = vi.fn((handler: (event: KeyboardEvent) => boolean) => { this.keyHandler = handler; });
  buffer = { active: { length: 1, getLine: (row: number) => row === 0 ? { isWrapped: false, length: this.linkText.length, getCell: (column: number) => ({ getWidth: () => 1, getChars: () => this.linkText[column] ?? "" }) } : undefined } };
  write = vi.fn(); focus = vi.fn(); dispose = vi.fn(); onData = vi.fn(); loadAddon = vi.fn(); resize = vi.fn();
  registerLinkProvider = vi.fn((_provider: ILinkProvider) => ({ dispose: vi.fn() }));
  constructor(options: Record<string, unknown>) { this.options = options; mocks.terminals.push(this); }
  open(node: HTMLElement) { node.append(this.element); }
} }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit = vi.fn(); } }));

function Harness({ visible }: { visible: boolean }) {
  const { settings } = useAppSettings();
  useLayoutEffect(() => { applyTypography(settings); }, [settings]);
  return <TerminalSessionsProvider><TerminalPane visible={visible} /></TerminalSessionsProvider>;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.mocked(pushGlobalToast).mockClear(); mocks.targetId = null; mocks.controlling = true; mocks.terminals.length = 0; __resetAppSettingsForTests(null); window.history.replaceState(null, "", "/"); });

it("waits for retained Host terminals before automatically starting a new Shell", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  let restore!: (rows: import("../../desktop/src/web/terminals").SharedTerminal[]) => void;
  const retained = new Promise<import("../../desktop/src/web/terminals").SharedTerminal[]>(resolve => { restore = resolve; });
  const create = vi.fn(async () => ({ id: "new-shell", name: "Shell", cwd: "/work" }));
  vi.stubGlobal("ompStudioTerminal", {
    persistent: true, list: () => retained, create,
    write: vi.fn(async () => {}), resize: vi.fn(async () => {}), dispose: vi.fn(async () => {}),
    onData: () => () => {}, onExit: () => () => {},
  });
  render(<Harness visible />);
  expect(create).not.toHaveBeenCalled();
  await act(async () => restore([{ id: "retained-shell", name: "Retained Shell", cwd: "/work", status: "running", output: "earlier output", sequence: 1, truncated: false }]));
  await screen.findByRole("option", { name: /Retained Shell/ });
  expect(create).not.toHaveBeenCalled();
});

function tmuxApi() {
  let onTopology: (topology: TmuxTopology) => void = () => {};
  const topology: TmuxTopology = { connectionId: "connection-1", targetId: "remote", workspaceId: "ws", state: "attached", session: { id: "$0", name: "work" }, activeWindowId: "@0", windows: [{ id: "@0", index: 0, name: "shell", zoomed: false, cols: 80, rows: 24, layout: { type: "pane", paneId: "%0", x: 0, y: 0, cols: 80, rows: 24 } }], panes: { "%0": { terminalId: "pane-1", windowId: "@0", active: true, title: "shell", paused: false, dead: false, off: false } } };
  const api = {
    create: vi.fn().mockResolvedValue({ id: "local-shell", name: "Shell", cwd: "/work" }),
    write: vi.fn().mockResolvedValue(undefined), resize: vi.fn().mockResolvedValue(undefined), dispose: vi.fn().mockResolvedValue(undefined),
    onData: vi.fn(() => () => {}), onExit: vi.fn(() => () => {}),
    onTmux: (listener: (topology: TmuxTopology) => void) => { onTopology = listener; return () => {}; },
    tmuxSessions: vi.fn().mockResolvedValue({ available: true, version: "3.2a", sessions: [{ id: "$0", name: "work", windows: 1, attached: 0, createdAt: 1 }] }),
    tmuxAttach: vi.fn(async () => { onTopology(topology); return { connectionId: topology.connectionId }; }),
    tmuxCommand: vi.fn().mockResolvedValue(undefined), tmuxDetach: vi.fn().mockResolvedValue(undefined),
  };
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("ompStudioTerminal", api);
  return api;
}
async function openTmux() {
  const api = tmuxApi(); mocks.targetId = "remote";
  render(<I18nProvider forcedLanguage="en"><TerminalSessionsProvider><TerminalPane visible workspaceId="ws" /></TerminalSessionsProvider></I18nProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Attach tmux…" }));
  fireEvent.click(await screen.findByRole("button", { name: /work.*1 windows/ }));
  await screen.findByRole("button", { name: "Close window shell" });
  return api;
}
it("asks before closing a tmux window, hides without killing, and can restore it", async () => {
  const api = await openTmux();
  fireEvent.click(screen.getByRole("button", { name: "Close window shell" }));
  expect(screen.getByRole("dialog", { name: "Close “shell”" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Hide" }));
  await waitFor(() => expect(api.tmuxCommand).toHaveBeenCalledWith({ connectionId: "connection-1", action: { kind: "setWindowVisible", windowId: "@0", visible: false } }));
  fireEvent.click(screen.getByText("1 hidden windows"));
  fireEvent.click(screen.getByRole("button", { name: "Restore shell" }));
  await waitFor(() => expect(api.tmuxCommand).toHaveBeenCalledWith({ connectionId: "connection-1", action: { kind: "setWindowVisible", windowId: "@0", visible: true } }));
  expect(api.dispose).not.toHaveBeenCalled();
});
it("remembered End window choice skips the next close dialog", async () => {
  const api = await openTmux();
  fireEvent.click(screen.getByRole("button", { name: "Close window shell" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Remember my choice" }));
  fireEvent.click(screen.getByRole("button", { name: "End window" }));
  await waitFor(() => expect(api.tmuxCommand).toHaveBeenCalledWith({ connectionId: "connection-1", action: { kind: "killWindow", windowId: "@0" } }));
  fireEvent.click(screen.getByRole("button", { name: "Close window shell" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.tmuxCommand.mock.calls.filter(([input]) => input.action.kind === "killWindow")).toHaveLength(2);
});
it("explains why local workspaces cannot attach tmux", () => {
  tmuxApi();
  render(<I18nProvider forcedLanguage="en"><Harness visible /></I18nProvider>);
  const entry = screen.getByRole("button", { name: "Attach tmux…" }) as HTMLButtonElement;
  expect(entry.disabled).toBe(true);
  expect(entry.title).toContain("SSH workspaces only");
});
it("one tmux screen belongs to the conversation that attached it, including when reusing a connection", async () => {
  const api = tmuxApi(); mocks.targetId = "remote";
  let nextShell = 0;
  api.create.mockImplementation(async () => ({ id: `shell-${nextShell++}`, name: "Shell", cwd: "/work" }));
  render(<I18nProvider forcedLanguage="en"><TerminalSessionsProvider>
    <section aria-label="First conversation"><TerminalPane visible workspaceId="ws" conversationId="first" /></section>
    <section aria-label="Second conversation"><TerminalPane visible workspaceId="other-ws" conversationId="second" /></section>
  </TerminalSessionsProvider></I18nProvider>);
  const first = screen.getByRole("region", { name: "First conversation" }), second = screen.getByRole("region", { name: "Second conversation" });
  fireEvent.click(within(first).getByRole("button", { name: "Attach tmux…" }));
  fireEvent.click(await screen.findByRole("button", { name: /work.*1 windows/ }));
  await within(first).findByRole("button", { name: "Close window shell" });
  expect(second.querySelector('[data-pane-id="%0"]')).toBeNull();
  const paneTerm = mocks.terminals.find(term => term.options.convertEol === false)!;
  fireEvent.click(within(second).getByRole("button", { name: "Attach tmux…" }));
  fireEvent.click(await screen.findByRole("button", { name: /work.*1 windows/ }));
  await within(second).findByRole("button", { name: "Close window shell" });
  expect(first.querySelector('[data-pane-id="%0"]')).toBeNull();
  expect(second.querySelector('[data-pane-id="%0"]')).not.toBeNull();
  expect(mocks.terminals.filter(term => term.options.convertEol === false)).toEqual([paneTerm]);
  expect(paneTerm.dispose).not.toHaveBeenCalled();
  expect(api.tmuxDetach).not.toHaveBeenCalled();
});
for (const preview of [false, true]) it(`keeps the tmux picker draft while switching zh → en → zh (preview=${preview})`, async () => {
  const api = tmuxApi(); mocks.targetId = "remote";
  window.history.replaceState(null, "", preview ? "/?preview=1&marks=off" : "/");
  const surface = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewModeProvider><TerminalSessionsProvider><TerminalPane visible workspaceId="ws" /></TerminalSessionsProvider></PreviewModeProvider></I18nProvider>;
  const view = render(surface("zh"));
  fireEvent.click(screen.getByRole("button", { name: "附加 tmux…" }));
  const input = await screen.findByRole("textbox");
  fireEvent.change(input, { target: { value: "my-session-draft" } });
  view.rerender(surface("en"));
  expect(screen.getByRole("dialog", { name: "Attach tmux…" })).toBeTruthy();
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "New session name" }).value).toBe("my-session-draft");
  view.rerender(surface("zh"));
  expect(screen.getByRole("dialog", { name: "附加 tmux…" })).toBeTruthy();
  expect(screen.getByRole<HTMLInputElement>("textbox").value).toBe("my-session-draft");
  expect(api.tmuxSessions).toHaveBeenCalledTimes(preview ? 0 : 1);
});
for (const marks of [true, false]) it(`preview tmux draws panes without terminal IPC (marks=${marks})`, async () => {
  const api = tmuxApi();
  window.history.replaceState(null, "", `/?preview=1${marks ? "" : "&marks=off"}`);
  render(<I18nProvider forcedLanguage="en"><PreviewModeProvider><Harness visible /></PreviewModeProvider></I18nProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Attach tmux…" }));
  fireEvent.click(await screen.findByRole("button", { name: /studio-workbench/ }));
  await screen.findByRole("button", { name: "Close window workspace" });
  expect(screen.queryAllByText("Demo pane").length > 0).toBe(marks);
  expect(screen.queryAllByText("Demo").length > 0).toBe(marks);
  expect(api.tmuxAttach).not.toHaveBeenCalled(); expect(api.tmuxSessions).not.toHaveBeenCalled();
  const panes = () => Array.from(document.querySelectorAll(".tmux-window:not([hidden]) .tmux-pane"), pane => pane.getAttribute("data-pane-id"));
  expect(panes()).toEqual(["%0", "%1", "%2"]);
  fireEvent.click(screen.getByRole("button", { name: "Split right" }));
  expect(panes()).toEqual(["%0", "%4", "%1", "%2"]);
  fireEvent.click(screen.getByRole("button", { name: "Split down" }));
  expect(panes()).toEqual(["%0", "%4", "%5", "%1", "%2"]);
  expect(screen.getAllByRole("separator", { name: "Resize pane" })).toHaveLength(4);
  fireEvent.click(screen.getByRole("button", { name: "End pane" }));
  expect(panes()).toEqual(["%0", "%4", "%1", "%2"]);
  expect(screen.getAllByRole("separator", { name: "Resize pane" })).toHaveLength(3);
  expect(api.tmuxCommand).not.toHaveBeenCalled();
});

it("an explicit create on first mount does not also auto-create a shell", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const api = {
    create: vi.fn().mockResolvedValue({ id: "explicit-shell", name: "Shell", cwd: "D:/workspace" }),
    write: vi.fn().mockResolvedValue(undefined), resize: vi.fn().mockResolvedValue(undefined), dispose: vi.fn().mockResolvedValue(undefined),
    onData: vi.fn(() => () => {}), onExit: vi.fn(() => () => {}),
  };
  vi.stubGlobal("ompStudioTerminal", api);
  function ExplicitCreate() {
    const attach = useCallback((handle: import("./TerminalPane").TerminalPaneHandle | null) => { handle?.create(); }, []);
    return <TerminalSessionsProvider><TerminalPane ref={attach} visible /></TerminalSessionsProvider>;
  }
  render(<ExplicitCreate />);
  await waitFor(() => expect(mocks.terminals).toHaveLength(1));
  await act(async () => {});
  expect(api.create).toHaveBeenCalledOnce();
});

it("fits automatic resize without taking focus away from the composer", async () => {
  const observers: Array<() => void> = [];
  vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { observers.push(callback); } observe() {} disconnect() {} });
  const api = {
    create: vi.fn().mockResolvedValue({ id: "resize-shell", name: "Shell", cwd: "D:/workspace" }),
    write: vi.fn().mockResolvedValue(undefined), resize: vi.fn().mockResolvedValue(undefined), dispose: vi.fn().mockResolvedValue(undefined),
    onData: vi.fn(() => () => {}), onExit: vi.fn(() => () => {}),
  };
  vi.stubGlobal("ompStudioTerminal", api);
  render(<><input aria-label="Composer" /><Harness visible /></>);
  await waitFor(() => expect(mocks.terminals).toHaveLength(1));
  await waitFor(() => expect(mocks.terminals[0]!.focus).toHaveBeenCalled());
  const terminal = mocks.terminals[0]!;
  const composer = document.querySelector<HTMLInputElement>('input[aria-label="Composer"]')!;
  composer.focus();
  const focusCalls = terminal.focus.mock.calls.length;
  const resizeCalls = api.resize.mock.calls.length;
  act(() => observers.forEach(resize => resize()));
  await act(async () => { await new Promise(requestAnimationFrame); });
  expect(api.resize.mock.calls).toHaveLength(resizeCalls);
  terminal.cols++;
  act(() => observers.forEach(resize => resize()));
  await waitFor(() => expect(api.resize.mock.calls).toHaveLength(resizeCalls + 1));
  expect(document.activeElement).toBe(composer);
  expect(terminal.focus).toHaveBeenCalledTimes(focusCalls);
  expect(api.create).toHaveBeenCalledTimes(1);
});

it("updates live and hidden terminal fonts without recreating the shell or stealing focus", async () => {
  __resetAppSettingsForTests(null);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  let onData: (event: { id: string; data: string }) => void = () => {};
  const api = {
    create: vi.fn().mockResolvedValue({ id: "shell-1", name: "Shell", cwd: "D:/workspace" }),
    write: vi.fn().mockResolvedValue(undefined), resize: vi.fn().mockResolvedValue(undefined), dispose: vi.fn().mockResolvedValue(undefined),
    onData: vi.fn(listener => { onData = listener; return () => {}; }), onExit: vi.fn(() => () => {}),
  };
  vi.stubGlobal("ompStudioTerminal", api);
  const view = render(<Harness visible />);
  await waitFor(() => expect(mocks.terminals).toHaveLength(1));
  act(() => onData({ id: "shell-1", data: "retained shell output" }));
  const terminal = mocks.terminals[0]!;
  const focusCalls = terminal.focus.mock.calls.length;
  act(() => updateAppSettings({ terminalFontSize: 20, terminalFontFamily: "Consolas" }));
  expect(terminal.options.fontSize).toBe(20);
  expect(terminal.options.fontFamily).toContain("Consolas");
  // The write carries the flow-control ACK callback (P0-4).
  expect(terminal.write).toHaveBeenCalledWith("retained shell output", expect.any(Function));
  expect(terminal.focus).toHaveBeenCalledTimes(focusCalls);
  view.rerender(<Harness visible={false} />);
  act(() => updateAppSettings({ terminalFontSize: 28 }));
  expect(terminal.options.fontSize).toBe(28);
  view.rerender(<Harness visible />);
  expect(mocks.terminals).toHaveLength(1);
  expect(api.create).toHaveBeenCalledTimes(1);
  expect(api.dispose).not.toHaveBeenCalled();
  expect(terminal.dispose).not.toHaveBeenCalled();
});

it("shows a truncation notice instead of dropping a large background backlog silently", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  let emit: (event: { id: string; data: string; bytes?: number }) => void = () => {};
  const api = {
    create: vi.fn().mockResolvedValue({ id: "shell-1", name: "Shell", cwd: "D:/workspace" }),
    write: vi.fn().mockResolvedValue(undefined), resize: vi.fn().mockResolvedValue(undefined), dispose: vi.fn().mockResolvedValue(undefined),
    ack: vi.fn(),
    onData: vi.fn((listener: typeof emit) => { emit = listener; return () => {}; }), onExit: vi.fn(() => () => {}),
  };
  vi.stubGlobal("ompStudioTerminal", api);

  // Create the terminal with no pane rendered at all, so its output has nowhere
  // to go but the bounded backlog (the reviewed defect: this used to be acked
  // and cut to the last 64K characters).
  let store!: ReturnType<typeof useTerminalSessions>["store"];
  function Probe() { store = useTerminalSessions().store; return null; }
  const view = render(<TerminalSessionsProvider><Probe /></TerminalSessionsProvider>);
  const id = await store.create(null);
  const chunk = "z".repeat(64 * 1024);
  const batches = Math.ceil(PENDING_MAX_BYTES / chunk.length) + 2;
  for (let index = 0; index < batches; index += 1) emit({ id, data: chunk });
  expect(store.pending.get(id)?.truncated).toBe(true);
  expect(api.ack).not.toHaveBeenCalled();

  // Mounting the pane drains the retained tail into xterm and shows the notice.
  view.rerender(<TerminalSessionsProvider><Probe /><TerminalPane visible /></TerminalSessionsProvider>);
  await waitFor(() => expect(mocks.terminals).toHaveLength(1));
  await waitFor(() => expect(screenText()).toContain("3 MiB"));
  expect(store.pending.get(id)?.truncated).toBe(false);
  view.unmount();
});

function screenText(): string {
  return document.body.textContent ?? "";
}

it("selects a command terminal created outside the pane and keeps the existing shell", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const api = {
    create: vi.fn().mockResolvedValueOnce({ id: "manual-shell", name: "Manual", cwd: "D:/workspace" })
      .mockResolvedValueOnce({ id: "command-shell", name: "bash", cwd: "D:/workspace" }),
    write: vi.fn().mockResolvedValue(undefined), resize: vi.fn().mockResolvedValue(undefined), dispose: vi.fn().mockResolvedValue(undefined),
    onData: vi.fn(() => () => {}), onExit: vi.fn(() => () => {}),
  };
  vi.stubGlobal("ompStudioTerminal", api);
  let store!: ReturnType<typeof useTerminalSessions>["store"];
  function Probe() { store = useTerminalSessions().store; return null; }
  const view = render(<TerminalSessionsProvider><Probe /><TerminalPane workspaceId="work" sessionId="session" conversationId="chat" visible /></TerminalSessionsProvider>);
  await waitFor(() => expect(mocks.terminals).toHaveLength(1));
  await act(async () => { await store.create(null, "work", "session", "chat", { shell: "bash", text: "pwd" }); });
  await waitFor(() => expect(view.container.querySelector('[role="option"][aria-selected="true"]')?.textContent).toContain("bash"));
  expect(mocks.terminals).toHaveLength(2);
  expect(api.dispose).not.toHaveBeenCalled();
  expect(api.write).not.toHaveBeenCalled();
});

it("reuses a single workspace shell across main-view conversations while keeping conversationId-scoped panes isolated", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const api = {
    create: vi.fn()
      .mockResolvedValueOnce({ id: "ws-shared", name: "Shell", cwd: "D:/workspace" })
      .mockResolvedValueOnce({ id: "float-isolated", name: "Shell", cwd: "D:/workspace" }),
    write: vi.fn().mockResolvedValue(undefined), resize: vi.fn().mockResolvedValue(undefined), dispose: vi.fn().mockResolvedValue(undefined),
    onData: vi.fn(() => () => {}), onExit: vi.fn(() => () => {}),
  };
  vi.stubGlobal("ompStudioTerminal", api);
  const view = render(<TerminalSessionsProvider>
    <section aria-label="Main view"><TerminalPane workspaceId="work" visible /></section>
  </TerminalSessionsProvider>);
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  // Rerendering main view across session switches keeps workspaceId without conversationId/sessionId: zero extra shells.
  view.rerender(<TerminalSessionsProvider>
    <section aria-label="Main view"><TerminalPane workspaceId="work" visible /></section>
    <section aria-label="Floating view"><TerminalPane workspaceId="work" sessionId="s-float" conversationId="doc-float" visible /></section>
  </TerminalSessionsProvider>);
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
  expect(mocks.terminals).toHaveLength(2);
  expect(api.dispose).not.toHaveBeenCalled();
});

async function interactiveTerminal({ writable = true, ended = false, preview = false } = {}) {
  mocks.controlling = writable;
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const clipboard = { writeText: vi.fn().mockResolvedValue(undefined), readText: vi.fn().mockResolvedValue("echo hello\nnext line\r\n") };
  vi.stubGlobal("navigator", { clipboard, platform: "Win32", language: "en" });
  window.history.replaceState(null, "", preview ? "/?preview=1&marks=off" : "/");
  let onExit: (event: { id: string; exitCode: number }) => void = () => {};
  const api = {
    persistent: true,
    list: vi.fn().mockResolvedValue([{ id: "interactive-shell", name: "Shell", cwd: "/work", status: ended ? "ended" : "running", output: "retained output", sequence: 1, truncated: false }]),
    create: vi.fn().mockResolvedValue({ id: "new-shell", name: "Shell", cwd: "/work" }),
    write: vi.fn().mockResolvedValue(undefined), resize: vi.fn().mockResolvedValue(undefined), dispose: vi.fn().mockResolvedValue(undefined),
    onData: vi.fn(() => () => {}), onExit: vi.fn((listener: typeof onExit) => { onExit = listener; return () => {}; }),
  };
  vi.stubGlobal("ompStudioTerminal", api);
  const surface = (language: "zh" | "en", visible = true) => <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled><TerminalSessionsProvider><TerminalPane visible={visible} /></TerminalSessionsProvider></PreviewModeProvider></I18nProvider>;
  const view = render(surface("en"));
  await waitFor(() => expect(mocks.terminals).toHaveLength(1));
  const term = mocks.terminals[0]!;
  await waitFor(() => expect(term.focus).toHaveBeenCalled());
  const node = view.container.querySelector<HTMLElement>(".term-xterm")!;
  const rightClick = (init: MouseEventInit = {}) => fireEvent.contextMenu(node, { button: 2, clientX: 40, clientY: 60, ...init });
  return { view, term, clipboard, rightClick, node, api, surface, exit: () => onExit({ id: "interactive-shell", exitCode: 0 }) };
}

function hoverTerminalLink(term: TerminalMock, url = "https://example.com/path"): ILink {
  term.linkText = url;
  const provider = term.registerLinkProvider.mock.calls.at(-1)![0];
  let link!: ILink;
  provider.provideLinks(1, links => { link = links![0]!; });
  link.hover?.(new MouseEvent("mousemove"), link.text);
  return link;
}

describe("terminal context menu", () => {
  it("opens the default four-item menu with selection-aware copy and only real shortcut badges", async () => {
    const { rightClick } = await interactiveTerminal();
    expect(rightClick()).toBe(false);
    const menu = screen.getByRole("menu", { name: "Terminal menu" });
    expect(menu.classList.contains("title-menu-popover")).toBe(true);
    expect(within(menu).getAllByRole("menuitem").map(item => item.textContent)).toEqual(["CopyCtrl ⇧ C", "PasteCtrl ⇧ V", "Select All", "Clear"]);
    expect(within(menu).getByRole("menuitem", { name: "Copy" })).toHaveProperty("disabled", true);
    expect(within(menu).getByRole("menuitem", { name: "Paste" })).toHaveProperty("disabled", false);
    expect(within(menu).getAllByRole("separator")).toHaveLength(1);
    expect(menu.querySelectorAll(".kbd")).toHaveLength(2);
  });

  it("preserves the selection while clicking Copy, then clears it after the write succeeds", async () => {
    const { term, rightClick, clipboard } = await interactiveTerminal();
    term.selection = "selected output";
    rightClick();
    const copy = screen.getByRole("menuitem", { name: "Copy" });
    expect(fireEvent.mouseDown(copy)).toBe(false);
    expect(term.selection).toBe("selected output");
    fireEvent.click(copy);
    expect(screen.queryByRole("menu")).toBeNull();
    await waitFor(() => expect(term.clearSelection).toHaveBeenCalledOnce());
    expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith("selected output");
    expect(term.focus).toHaveBeenCalled();
  });

  it("retains the selection and reports clipboard write failures", async () => {
    const { term, rightClick, clipboard } = await interactiveTerminal();
    term.selection = "keep me";
    clipboard.writeText.mockRejectedValue(new Error("permission denied"));
    rightClick(); fireEvent.click(screen.getByRole("menuitem", { name: "Copy" }));
    await waitFor(() => expect(pushGlobalToast).toHaveBeenCalledWith({ message: "Could not write to clipboard", icon: "alert" }, document));
    expect(term.clearSelection).not.toHaveBeenCalled();
    expect(term.selection).toBe("keep me");
  });

  it("pastes multiline text through xterm without a confirmation dialog and skips an empty clipboard", async () => {
    const { term, rightClick, clipboard } = await interactiveTerminal();
    rightClick(); fireEvent.click(screen.getByRole("menuitem", { name: "Paste" }));
    await waitFor(() => expect(term.paste).toHaveBeenCalledExactlyOnceWith("echo hello\nnext line\r\n"));
    expect(screen.queryByRole("dialog")).toBeNull();
    clipboard.readText.mockResolvedValue("");
    rightClick(); fireEvent.click(screen.getByRole("menuitem", { name: "Paste" }));
    await waitFor(() => expect(clipboard.readText).toHaveBeenCalledTimes(2));
    expect(term.paste).toHaveBeenCalledOnce();
    expect(term.focus).toHaveBeenCalled();
  });

  it("reports clipboard read failures without sending input", async () => {
    const { term, rightClick, clipboard } = await interactiveTerminal();
    clipboard.readText.mockRejectedValue(new Error("denied"));
    rightClick(); fireEvent.click(screen.getByRole("menuitem", { name: "Paste" }));
    await waitFor(() => expect(pushGlobalToast).toHaveBeenCalledWith({ message: "Could not read clipboard; use keyboard shortcut to paste", icon: "alert" }, document));
    expect(term.paste).not.toHaveBeenCalled();
  });

  it.each([{ writable: false, reason: "Read-only view; take control to paste" }, { ended: true, reason: "Terminal has ended; cannot paste" }])("disables Paste and exposes its reason ($reason)", async state => {
    const { term, rightClick, clipboard } = await interactiveTerminal(state);
    rightClick();
    const paste = screen.getByRole("menuitem", { name: "Paste" });
    expect(paste).toHaveProperty("disabled", true);
    expect(paste.getAttribute("data-tip")).toBe(state.reason);
    fireEvent.click(paste);
    expect(clipboard.readText).not.toHaveBeenCalled(); expect(term.paste).not.toHaveBeenCalled();
  });

  it("selects all or clears the screen and returns focus after either action", async () => {
    const { term, rightClick } = await interactiveTerminal();
    rightClick(); term.focus.mockClear(); fireEvent.click(screen.getByRole("menuitem", { name: "Select All" }));
    expect(term.selectAll).toHaveBeenCalledOnce(); expect(screen.queryByRole("menu")).toBeNull();
    expect(term.focus).toHaveBeenCalledOnce();
    rightClick(); fireEvent.click(screen.getByRole("menuitem", { name: "Clear" }));
    expect(term.clear).toHaveBeenCalledOnce(); expect(screen.queryByRole("menu")).toBeNull();
    expect(term.focus).toHaveBeenCalledTimes(2);
  });

  it("navigates enabled items with arrows, Home and End, then closes on Escape", async () => {
    const { term, rightClick } = await interactiveTerminal();
    rightClick();
    const paste = screen.getByRole("menuitem", { name: "Paste" }), all = screen.getByRole("menuitem", { name: "Select All" }), clear = screen.getByRole("menuitem", { name: "Clear" });
    expect(document.activeElement).toBe(paste);
    fireEvent.keyDown(paste, { key: "ArrowDown" }); expect(document.activeElement).toBe(all);
    fireEvent.keyDown(all, { key: "ArrowUp" }); expect(document.activeElement).toBe(paste);
    fireEvent.keyDown(paste, { key: "End" }); expect(document.activeElement).toBe(clear);
    fireEvent.keyDown(clear, { key: "Home" }); expect(document.activeElement).toBe(paste);
    fireEvent.keyDown(paste, { key: "ArrowUp" }); expect(document.activeElement).toBe(clear);
    term.focus.mockClear();
    fireEvent.keyDown(clear, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull(); expect(term.focus).toHaveBeenCalledOnce();
  });

  it.each(["pointerdown", "mousedown", "contextmenu", "Tab", "blur"])("dismisses on %s without restoring terminal focus", async event => {
    const { term, rightClick, view } = await interactiveTerminal();
    term.element.tabIndex = 0; term.focus.mockImplementation(() => term.element.focus());
    rightClick(); term.focus.mockClear();
    if (event === "Tab") expect(fireEvent.keyDown(document.activeElement!, { key: "Tab" })).toBe(true);
    else if (event === "blur") fireEvent(window, new Event("blur"));
    else {
      const target = document.createElement("input"); view.container.append(target); target.focus();
      expect(fireEvent(target, new MouseEvent(event, { bubbles: true, cancelable: true }))).toBe(true);
      expect(document.activeElement).toBe(target);
    }
    expect(screen.queryByRole("menu")).toBeNull(); expect(term.focus).not.toHaveBeenCalled();
  });

  it("merges link actions, preserves the hover snapshot, and copies the captured URL", async () => {
    const { term, rightClick, clipboard } = await interactiveTerminal();
    const link = hoverTerminalLink(term);
    rightClick(); term.focus.mockClear();
    link.leave?.(new MouseEvent("mouseleave"), link.text);
    const menu = screen.getByRole("menu", { name: "Terminal menu" });
    expect(within(menu).getAllByRole("menuitem")).toHaveLength(7);
    expect(within(menu).getAllByRole("separator")).toHaveLength(2);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy link" }));
    expect(clipboard.writeText).toHaveBeenCalledWith("https://example.com/path");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(term.focus).toHaveBeenCalledOnce();
  });

  it("keeps the captured copy availability when the live selection changes", async () => {
    const { term, rightClick } = await interactiveTerminal();
    term.selection = "selected at right-click"; rightClick();
    term.selection = "";
    expect(screen.getByRole("menuitem", { name: "Copy" })).toHaveProperty("disabled", false);
  });

  it("reports unsupported managed links and returns focus to the terminal", async () => {
    const { term, rightClick } = await interactiveTerminal();
    hoverTerminalLink(term); rightClick(); term.focus.mockClear();
    fireEvent.click(screen.getByRole("menuitem", { name: "Open in managed browser" }));
    expect(pushGlobalToast).toHaveBeenCalledWith({ message: "Managed browser unavailable for this connection", icon: "alert" }, document);
    expect(screen.queryByRole("menu")).toBeNull(); expect(term.focus).toHaveBeenCalledOnce();
  });

  it("keeps focus in the managed browser after opening a link", async () => {
    const { term, rightClick, view } = await interactiveTerminal();
    const browserInput = document.createElement("input"); view.container.append(browserInput);
    term.element.tabIndex = 0; term.focus.mockImplementation(() => term.element.focus());
    const handled = vi.fn((event: Event) => {
      (event as CustomEvent<{ handled: boolean }>).detail.handled = true;
      browserInput.focus();
    });
    hoverTerminalLink(term); rightClick(); term.focus.mockClear();
    window.addEventListener("omp:browser-link", handled, { once: true });
    fireEvent.click(screen.getByRole("menuitem", { name: "Open in managed browser" }));
    expect(handled).toHaveBeenCalledOnce(); expect(pushGlobalToast).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull(); expect(term.focus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(browserInput);
  });

  it("does not reclaim focus after opening a system link, even when window.open returns null", async () => {
    const { term, rightClick, view } = await interactiveTerminal();
    const browserTarget = document.createElement("input"); view.container.append(browserTarget);
    term.element.tabIndex = 0; term.focus.mockImplementation(() => term.element.focus());
    const open = vi.spyOn(window, "open").mockImplementation(() => { browserTarget.focus(); return null; });
    hoverTerminalLink(term); rightClick(); term.focus.mockClear();
    fireEvent.click(screen.getByRole("menuitem", { name: "Open in system browser" }));
    expect(open).toHaveBeenCalledWith("https://example.com/path", "_blank", "noopener,noreferrer");
    expect(screen.queryByRole("menu")).toBeNull(); expect(term.focus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(browserTarget);
    open.mockRestore();
  });
});

describe("terminal smart right-click and shortcut state", () => {
  it("copies selection before a hovered link, then pastes directly outside links", async () => {
    const { term, rightClick, clipboard } = await interactiveTerminal();
    act(() => updateAppSettings({ terminalRightClickBehavior: "copyPaste" }));
    const link = hoverTerminalLink(term); term.selection = "selected output";
    rightClick();
    expect(screen.queryByRole("menu")).toBeNull();
    await waitFor(() => expect(term.clearSelection).toHaveBeenCalledOnce());
    expect(clipboard.writeText).toHaveBeenCalledWith("selected output");
    rightClick(); expect(screen.getByRole("menuitem", { name: "Copy link" })).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    link.leave?.(new MouseEvent("mouseleave"), link.text);
    rightClick();
    await waitFor(() => expect(term.paste).toHaveBeenCalledOnce());
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it.each([{ writable: false, reason: "Read-only view; take control to paste" }, { ended: true, reason: "Terminal has ended; cannot paste" }])("reports unavailable direct paste ($reason)", async state => {
    const { term, rightClick, clipboard } = await interactiveTerminal(state);
    act(() => updateAppSettings({ terminalRightClickBehavior: "copyPaste" }));
    rightClick();
    expect(screen.queryByRole("menu")).toBeNull(); expect(term.paste).not.toHaveBeenCalled(); expect(clipboard.readText).not.toHaveBeenCalled();
    expect(pushGlobalToast).toHaveBeenCalledWith({ message: state.reason, icon: "alert" }, document);
  });

  it.each(["menu", "copyPaste"] as const)("yields ordinary right-click to TUI mouse reporting and supports Shift override (%s)", async behavior => {
    const { term, rightClick, clipboard } = await interactiveTerminal();
    act(() => updateAppSettings({ terminalRightClickBehavior: behavior }));
    term.modes.mouseTrackingMode = "vt200";
    const bubbled = vi.fn(); window.addEventListener("contextmenu", bubbled);
    expect(rightClick()).toBe(false);
    expect(bubbled).toHaveBeenCalledOnce(); window.removeEventListener("contextmenu", bubbled);
    expect(screen.queryByRole("menu")).toBeNull(); expect(clipboard.readText).not.toHaveBeenCalled(); expect(clipboard.writeText).not.toHaveBeenCalled();
    rightClick({ shiftKey: true });
    if (behavior === "menu") expect(screen.getByRole("menu", { name: "Terminal menu" })).toBeTruthy();
    else { await waitFor(() => expect(term.paste).toHaveBeenCalledOnce()); expect(screen.queryByRole("menu")).toBeNull(); }
  });

  it("keeps shortcut handlers current after language, control and terminal-exit changes", async () => {
    const { term, view, surface, clipboard, rightClick, exit } = await interactiveTerminal();
    const handler = term.keyHandler;
    term.selection = "retained selection";
    rightClick(); view.rerender(surface("zh"));
    expect(screen.getByRole("menu", { name: "终端菜单" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "复制" })).toHaveProperty("disabled", false);
    view.rerender(surface("en")); view.rerender(surface("zh"));
    expect(term.selection).toBe("retained selection"); expect(mocks.terminals).toHaveLength(1); expect(term.keyHandler).toBe(handler);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    clipboard.writeText.mockRejectedValue(new Error("denied"));
    expect(handler(new KeyboardEvent("keydown", { key: "c", ctrlKey: true, shiftKey: true, cancelable: true }))).toBe(false);
    await waitFor(() => expect(pushGlobalToast).toHaveBeenCalledWith({ message: "无法写入剪贴板", icon: "alert" }, document));
    mocks.controlling = false; view.rerender(surface("zh"));
    expect(term.keyHandler(new KeyboardEvent("keydown", { key: "v", ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(clipboard.readText).not.toHaveBeenCalled();
    mocks.controlling = true; view.rerender(surface("zh")); act(exit);
    expect(term.keyHandler(new KeyboardEvent("keydown", { key: "v", ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(clipboard.readText).not.toHaveBeenCalled();
    expect(term.keyHandler(new KeyboardEvent("keydown", { key: "c", ctrlKey: true }))).toBe(true);
    expect(mocks.terminals).toHaveLength(1);
  });

  it.each([false, true])("updates an open menu zh → en → zh without resetting the terminal (preview=%s)", async preview => {
    const { term, view, surface, rightClick, api } = await interactiveTerminal({ preview });
    term.selection = "original selection"; hoverTerminalLink(term);
    view.rerender(surface("zh")); rightClick();
    expect(screen.getByRole("menuitem", { name: "在内置浏览器打开" })).toBeTruthy();
    view.rerender(surface("en")); expect(screen.getByRole("menuitem", { name: "Open in managed browser" })).toBeTruthy();
    view.rerender(surface("zh")); expect(screen.getByRole("menuitem", { name: "在内置浏览器打开" })).toBeTruthy();
    expect(term.selection).toBe("original selection"); expect(mocks.terminals).toHaveLength(1); expect(api.create).not.toHaveBeenCalled();
  });

  it("uses macOS shortcut badges and leaves native ⌘C/V and global ⌘K unblocked", async () => {
    vi.stubGlobal("ompStudioChrome", { platform: "darwin" });
    const { term, rightClick, clipboard } = await interactiveTerminal();
    rightClick();
    const menu = screen.getByRole("menu");
    expect(Array.from(menu.querySelectorAll(".kbd"), badge => badge.textContent)).toEqual(["⌘C", "⌘V"]);
    for (const key of ["c", "v"]) {
      const event = new KeyboardEvent("keydown", { key, metaKey: true, cancelable: true });
      expect(term.keyHandler(event)).toBe(false); expect(event.defaultPrevented).toBe(false);
    }
    expect(term.keyHandler(new KeyboardEvent("keydown", { key: "k", metaKey: true }))).toBe(true);
    expect(clipboard.readText).not.toHaveBeenCalled(); expect(clipboard.writeText).not.toHaveBeenCalled();
  });
});
