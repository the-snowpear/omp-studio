import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachTerminalShortcuts, copyTerminalSelection, copyTextWithToast, pasteIntoTerminal, resolveTerminalRightClick, type TerminalShortcutContext } from "./terminalInteractions";
import { pushGlobalToast } from "./ToastHost";

vi.mock("./ToastHost", () => ({ pushGlobalToast: vi.fn() }));

const messages = {
  copyFailed: "Could not write to clipboard",
  pasteFailed: "Could not read clipboard; use keyboard shortcut to paste",
  pasteDisabledEnded: "Terminal has ended; cannot paste",
  pasteDisabledReadOnly: "Read-only view; take control to paste",
};
const clipboard = { writeText: vi.fn(), readText: vi.fn() };

beforeEach(() => {
  clipboard.writeText.mockResolvedValue(undefined);
  clipboard.readText.mockResolvedValue("echo hello\nnext line\r\n");
  vi.stubGlobal("navigator", { clipboard, platform: "Win32", language: "en" });
});
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

function terminal() {
  let keyHandler = (_event: KeyboardEvent) => true;
  const term = {
    element: document.createElement("div"),
    selection: "selected output",
    hasSelection: vi.fn(() => term.selection.length > 0),
    getSelection: vi.fn(() => term.selection),
    clearSelection: vi.fn(() => { term.selection = ""; }),
    paste: vi.fn(), focus: vi.fn(),
    attachCustomKeyEventHandler: vi.fn((handler: (event: KeyboardEvent) => boolean) => { keyHandler = handler; }),
    press: (key: string, init: KeyboardEventInit = {}, type = "keydown") => {
      const event = new KeyboardEvent(type, { key, cancelable: true, ...init });
      return { result: keyHandler(event), event };
    },
  };
  return term;
}
const context = (patch: Partial<TerminalShortcutContext> = {}): TerminalShortcutContext => ({ doc: document, platform: "win32", nativeMenuOwnsShortcuts: false, writable: true, ended: false, messages, ...patch });

describe("terminal clipboard actions", () => {
  it("copies the selection, clears it only after a successful write, and restores focus", async () => {
    const term = terminal();
    expect(await copyTerminalSelection(term, document, messages)).toBe(true);
    expect(clipboard.writeText).toHaveBeenCalledWith("selected output");
    expect(term.clearSelection).toHaveBeenCalledOnce();
    expect(term.focus).toHaveBeenCalledOnce();
    expect(await copyTerminalSelection(term, document, messages)).toBe(false);
    expect(clipboard.writeText).toHaveBeenCalledOnce();
  });

  it("keeps the selection and reports a failed clipboard write", async () => {
    clipboard.writeText.mockRejectedValue(new Error("denied"));
    const term = terminal();
    expect(await copyTerminalSelection(term, document, messages)).toBe(false);
    expect(term.selection).toBe("selected output");
    expect(term.clearSelection).not.toHaveBeenCalled();
    expect(pushGlobalToast).toHaveBeenCalledWith({ message: messages.copyFailed, icon: "alert" }, document);
  });

  it("pastes multiline text through xterm unchanged and focuses even for an empty clipboard", async () => {
    const term = terminal();
    await pasteIntoTerminal(term, document, context());
    expect(term.paste).toHaveBeenCalledExactlyOnceWith("echo hello\nnext line\r\n");
    clipboard.readText.mockResolvedValue("");
    await pasteIntoTerminal(term, document, context());
    expect(term.paste).toHaveBeenCalledOnce();
    expect(term.focus).toHaveBeenCalledTimes(2);
  });

  it.each([{ writable: false, ended: false, reason: messages.pasteDisabledReadOnly }, { writable: true, ended: true, reason: messages.pasteDisabledEnded }])("does not read or write when paste is unavailable ($reason)", async state => {
    const term = terminal();
    await pasteIntoTerminal(term, document, { ...context(state), notifyUnavailable: true });
    expect(clipboard.readText).not.toHaveBeenCalled();
    expect(term.paste).not.toHaveBeenCalled();
    expect(pushGlobalToast).toHaveBeenCalledWith({ message: state.reason, icon: "alert" }, document);
  });

  it("reports unavailable clipboard access and restores focus", async () => {
    clipboard.readText.mockRejectedValue(new Error("insecure origin"));
    const term = terminal();
    expect(await pasteIntoTerminal(term, document, context())).toBe(false);
    expect(term.paste).not.toHaveBeenCalled();
    expect(term.focus).toHaveBeenCalledOnce();
    expect(pushGlobalToast).toHaveBeenCalledWith({ message: messages.pasteFailed, icon: "alert" }, document);
  });

  it("does not paste after control is lost while the clipboard request is pending", async () => {
    let resolve!: (text: string) => void;
    clipboard.readText.mockReturnValue(new Promise<string>(done => { resolve = done; }));
    const term = terminal();
    let state = context();
    const pending = pasteIntoTerminal(term, document, { ...state, getState: () => state });
    state = { ...state, writable: false };
    resolve("late text");
    await pending;
    expect(term.paste).not.toHaveBeenCalled();
  });

  it("uses the surface document's clipboard and falls back to the main navigator", async () => {
    const frame = document.createElement("iframe"); document.body.append(frame);
    const doc = frame.contentDocument!;
    const surfaceClipboard = { writeText: vi.fn().mockResolvedValue(undefined), readText: vi.fn().mockResolvedValue("floating paste") };
    Object.defineProperty(doc.defaultView!.navigator, "clipboard", { configurable: true, value: surfaceClipboard });
    const term = terminal();
    await copyTerminalSelection(term, doc, messages);
    await pasteIntoTerminal(term, doc, context());
    expect(surfaceClipboard.writeText).toHaveBeenCalledWith("selected output");
    expect(term.paste).toHaveBeenCalledWith("floating paste");
    expect(clipboard.writeText).not.toHaveBeenCalled();
    Reflect.deleteProperty(doc.defaultView!.navigator, "clipboard");
    await copyTextWithToast("https://example.com", doc, messages.copyFailed);
    expect(clipboard.writeText).toHaveBeenCalledWith("https://example.com");
    frame.remove();
  });
});

describe("right-click priority", () => {
  const base = { mouseTrackingMode: "none", shiftKey: false, behavior: "menu", hasSelection: false, hoveredLink: null, writable: true, ended: false } as const;
  it.each([
    { patch: {}, action: "open-menu" },
    { patch: { behavior: "copyPaste", hasSelection: true, hoveredLink: "https://example.com" }, action: "copy" },
    { patch: { behavior: "copyPaste", hoveredLink: "https://example.com" }, action: "open-menu" },
    { patch: { behavior: "copyPaste" }, action: "paste" },
    { patch: { behavior: "copyPaste", ended: true }, action: "paste" },
    { patch: { mouseTrackingMode: "vt200" }, action: "passthrough-tui" },
    { patch: { mouseTrackingMode: "vt200", behavior: "copyPaste", hasSelection: true }, action: "passthrough-tui" },
    { patch: { mouseTrackingMode: "vt200", shiftKey: true }, action: "open-menu" },
    { patch: { mouseTrackingMode: "vt200", shiftKey: true, behavior: "copyPaste" }, action: "paste" },
  ] as const)("resolves the user action to $action", ({ patch, action }) => {
    expect(resolveTerminalRightClick({ ...base, ...patch })).toBe(action);
  });
});

describe("terminal shortcuts", () => {
  it.each(["win32", "linux"] as const)("handles Ctrl+Shift+C/V and preserves Ctrl+C and global K shortcuts on %s", async platform => {
    const term = terminal();
    attachTerminalShortcuts(term, () => context({ platform }));
    const copy = term.press("C", { ctrlKey: true, shiftKey: true });
    expect(copy.result).toBe(false); expect(copy.event.defaultPrevented).toBe(true);
    await Promise.resolve(); await Promise.resolve();
    expect(clipboard.writeText).toHaveBeenCalledWith("selected output");
    expect(term.clearSelection).toHaveBeenCalledOnce();
    const paste = term.press("V", { ctrlKey: true, shiftKey: true });
    expect(paste.result).toBe(false); expect(paste.event.defaultPrevented).toBe(true);
    await Promise.resolve();
    expect(term.paste).toHaveBeenCalledOnce();
    for (const [key, init] of [["c", { ctrlKey: true }], ["k", { ctrlKey: true }], ["k", { ctrlKey: true, shiftKey: true }]] as const) {
      const press = term.press(key, init);
      expect(press.result).toBe(true); expect(press.event.defaultPrevented).toBe(false);
    }
  });

  it("reads updated write state and ignores composing and non-keydown events", async () => {
    const term = terminal();
    let state = context();
    const dispose = attachTerminalShortcuts(term, () => state);
    state = { ...state, writable: false };
    expect(term.press("v", { ctrlKey: true, shiftKey: true }).result).toBe(false);
    expect(clipboard.readText).not.toHaveBeenCalled();
    state = { ...state, writable: true, ended: true };
    expect(term.press("v", { ctrlKey: true, shiftKey: true }).result).toBe(false);
    expect(clipboard.readText).not.toHaveBeenCalled();
    expect(term.press("v", { ctrlKey: true, shiftKey: true, isComposing: true }).result).toBe(true);
    expect(term.press("v", { ctrlKey: true, shiftKey: true }, "keyup").result).toBe(true);
    dispose();
    expect(term.press("v", { ctrlKey: true, shiftKey: true }).result).toBe(true);
  });

  it("leaves macOS desktop ⌘C to the native Edit menu", () => {
    const term = terminal();
    attachTerminalShortcuts(term, () => context({ platform: "darwin", nativeMenuOwnsShortcuts: true }));
    const copy = term.press("c", { metaKey: true });
    expect(copy.result).toBe(false); expect(copy.event.defaultPrevented).toBe(false);
    expect(clipboard.writeText).not.toHaveBeenCalled();
  });

  it.each([true, false])("does not duplicate macOS ⌘V or intercept ⌘K (native menu=%s)", native => {
    const term = terminal();
    attachTerminalShortcuts(term, () => context({ platform: "darwin", nativeMenuOwnsShortcuts: native }));
    const paste = term.press("v", { metaKey: true });
    expect(paste.result).toBe(false); expect(paste.event.defaultPrevented).toBe(false);
    expect(clipboard.readText).not.toHaveBeenCalled();
    term.element.addEventListener("paste", () => term.paste("native paste"));
    term.element.dispatchEvent(new Event("paste"));
    expect(term.paste).toHaveBeenCalledExactlyOnceWith("native paste");
    expect(term.press("k", { metaKey: true }).result).toBe(true);
    expect(term.press("k", { ctrlKey: true }).result).toBe(true);
    expect(term.press("k", { ctrlKey: true, shiftKey: true }).result).toBe(true);
  });

  it("clears a successful native macOS copy without writing the clipboard twice", () => {
    const term = terminal();
    term.element.addEventListener("copy", event => event.preventDefault());
    attachTerminalShortcuts(term, () => context({ platform: "darwin", nativeMenuOwnsShortcuts: true }));
    const event = new Event("copy", { cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { setData: vi.fn() } });
    term.element.dispatchEvent(event);
    expect(term.clearSelection).toHaveBeenCalledOnce();
    expect(term.focus).toHaveBeenCalledOnce();
    expect(clipboard.writeText).not.toHaveBeenCalled();
  });

  it("provides macOS Web copy as a clipboard API fallback", async () => {
    const term = terminal();
    attachTerminalShortcuts(term, () => context({ platform: "darwin" }));
    const copy = term.press("c", { metaKey: true });
    expect(copy.result).toBe(false); expect(copy.event.defaultPrevented).toBe(true);
    await Promise.resolve(); await Promise.resolve();
    expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith("selected output");
    expect(term.clearSelection).toHaveBeenCalledOnce();
  });
});
