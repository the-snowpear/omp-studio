import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, useRef, useState } from "react";
import type { Terminal } from "@xterm/xterm";
import { afterEach, expect, it, vi } from "vitest";
import { SurfaceProvider } from "./dock/SurfaceContext";
import { I18nProvider } from "./i18n";
import { TerminalContextMenu, useTerminalSurfaceMenu, type TerminalContextMenuProps } from "./TerminalContextMenu";
import { pushGlobalToast } from "./ToastHost";

vi.mock("./ToastHost", () => ({ pushGlobalToast: vi.fn() }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.mocked(pushGlobalToast).mockClear(); });

function Menu({ onClose = () => {}, ...props }: Partial<TerminalContextMenuProps>) {
  const [open, setOpen] = useState(true);
  return open ? <TerminalContextMenu
    point={{ x: 40, y: 60 }} hasSelection={false} canPaste
    onCopy={() => {}} onPaste={() => {}} onSelectAll={() => {}} onClear={() => {}}
    {...props} onClose={(restoreFocus = true) => { onClose(restoreFocus); setOpen(false); }}
  /> : null;
}

it("closes the previous terminal menu when a new instance opens", () => {
  const firstClosed = vi.fn(), secondClosed = vi.fn();
  const surface = (second: boolean) => <I18nProvider forcedLanguage="en"><Menu onClose={firstClosed} />{second ? <Menu onClose={secondClosed} /> : null}</I18nProvider>;
  const view = render(surface(false));
  expect(screen.getAllByRole("menu")).toHaveLength(1);
  view.rerender(surface(true));
  expect(screen.getAllByRole("menu")).toHaveLength(1);
  expect(firstClosed).toHaveBeenCalledExactlyOnceWith(false); expect(secondClosed).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Paste" }));
});

it("clamps the popover to the viewport and repositions on resize", () => {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(240);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(180);
  vi.stubGlobal("innerWidth", 800); vi.stubGlobal("innerHeight", 600);
  render(<I18nProvider forcedLanguage="en"><Menu point={{ x: 790, y: 590 }} /></I18nProvider>);
  const menu = screen.getByRole("menu");
  expect(menu.style.left).toBe("552px"); expect(menu.style.top).toBe("412px");
  vi.stubGlobal("innerWidth", 640); vi.stubGlobal("innerHeight", 480);
  fireEvent(window, new Event("resize"));
  expect(menu.style.left).toBe("392px"); expect(menu.style.top).toBe("292px");
});

it("reclamps longer translated labels without changing the open menu or keyboard focus", () => {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) { return this.textContent?.includes("Open in managed browser") ? 280 : 220; });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(180);
  vi.stubGlobal("innerWidth", 640); vi.stubGlobal("innerHeight", 480);
  const point = { x: 630, y: 470 };
  const surface = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><Menu point={point} url="https://example.com" /></I18nProvider>;
  const view = render(surface("zh")), menu = screen.getByRole("menu", { name: "终端菜单" });
  const focused = document.activeElement;
  expect(menu.style.left).toBe("412px");
  view.rerender(surface("en"));
  expect(screen.getByRole("menu", { name: "Terminal menu" })).toBe(menu);
  expect(menu.style.left).toBe("352px"); expect(document.activeElement).toBe(focused);
  view.rerender(surface("zh"));
  expect(menu.style.left).toBe("412px"); expect(document.activeElement).toBe(focused);
});

it("portals into the independent surface document and uses its clipboard, window and dismissal events", async () => {
  const frame = document.createElement("iframe"); document.body.append(frame);
  const doc = frame.contentDocument!, win = doc.defaultView!;
  const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) };
  Object.defineProperty(win.navigator, "clipboard", { configurable: true, value: clipboard });
  const open = vi.spyOn(win, "open").mockReturnValue(null), close = vi.fn();
  const surface = (key: string) => <SurfaceProvider document={doc}><I18nProvider forcedLanguage="en"><Menu key={key} url="https://example.com/float" onClose={close} /></I18nProvider></SurfaceProvider>;
  const view = render(surface("copy"));
  const menu = within(doc.body).getByRole("menu", { name: "Terminal menu" });
  expect(menu.parentElement).toBe(doc.body); expect(screen.queryByRole("menu")).toBeNull();
  fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy link" }));
  expect(clipboard.writeText).toHaveBeenCalledWith("https://example.com/float");
  view.rerender(surface("system"));
  fireEvent.click(within(doc.body).getByRole("menuitem", { name: "Open in system browser" }));
  expect(open).toHaveBeenCalledWith("https://example.com/float", "_blank", "noopener,noreferrer");
  view.rerender(surface("dismiss"));
  fireEvent.keyDown(doc.activeElement!, { key: "Escape" });
  expect(within(doc.body).queryByRole("menu")).toBeNull(); expect(close).toHaveBeenCalledTimes(3);
  expect(close).toHaveBeenNthCalledWith(1, true);
  expect(close).toHaveBeenNthCalledWith(2, false);
  expect(close).toHaveBeenNthCalledWith(3, true);
  view.unmount(); frame.remove();
});

it("keeps Escape inside the menu and does not bubble into Dock fullscreen dismissal", () => {
  const bubble = vi.fn(); window.addEventListener("keydown", bubble);
  render(<I18nProvider forcedLanguage="en"><Menu /></I18nProvider>);
  fireEvent.keyDown(screen.getByRole("menuitem", { name: "Paste" }), { key: "Escape" });
  expect(bubble).not.toHaveBeenCalled(); expect(screen.queryByRole("menu")).toBeNull();
  window.removeEventListener("keydown", bubble);
});

it("reports a link-copy failure on the surface document", async () => {
  vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockRejectedValue(new Error("denied")) } });
  render(<I18nProvider forcedLanguage="en"><Menu url="https://example.com" /></I18nProvider>);
  fireEvent.click(screen.getByRole("menuitem", { name: "Copy link" }));
  await Promise.resolve(); await Promise.resolve();
  expect(pushGlobalToast).toHaveBeenCalledWith({ message: "Could not write to clipboard", icon: "alert" }, document);
});

function InteractiveSurface({ term, writable = true }: { term: Terminal; writable?: boolean }) {
  const hoveredLink = useRef<string | null>(null);
  const { bindTerminal, onContextMenu, menu } = useTerminalSurfaceMenu({ getTerminal: () => term, hoveredLink, behavior: "menu", writable, ended: false });
  useEffect(() => bindTerminal(term), [bindTerminal, term]);
  return <><div onContextMenu={onContextMenu} />{menu}</>;
}

it("uses the latest document and write state in an existing shortcut binding after adoption", async () => {
  const frame = document.createElement("iframe"); document.body.append(frame);
  const doc = frame.contentDocument!;
  const mainClipboard = { readText: vi.fn().mockResolvedValue("main text") };
  const floatingClipboard = { readText: vi.fn().mockResolvedValue("floating text") };
  vi.stubGlobal("navigator", { clipboard: mainClipboard, platform: "Win32" });
  Object.defineProperty(doc.defaultView!.navigator, "clipboard", { configurable: true, value: floatingClipboard });
  let handler!: (event: KeyboardEvent) => boolean;
  const paste = vi.fn();
  const term = { element: document.createElement("div"), attachCustomKeyEventHandler: vi.fn((next: typeof handler) => { handler = next; }), hasSelection: () => false, focus: vi.fn(), paste } as unknown as Terminal;
  const surface = (document: Document, writable = true) => <SurfaceProvider document={document}><I18nProvider forcedLanguage="en"><InteractiveSurface term={term} writable={writable} /></I18nProvider></SurfaceProvider>;
  const view = render(surface(document)), original = handler;
  act(() => { expect(handler(new KeyboardEvent("keydown", { key: "v", ctrlKey: true, shiftKey: true }))).toBe(false); });
  await waitFor(() => expect(paste).toHaveBeenCalledWith("main text"));
  doc.body.append(term.element!); view.rerender(surface(doc));
  expect(handler).toBe(original);
  act(() => { handler(new KeyboardEvent("keydown", { key: "v", ctrlKey: true, shiftKey: true })); });
  await waitFor(() => expect(paste).toHaveBeenCalledWith("floating text"));
  expect(mainClipboard.readText).toHaveBeenCalledOnce();
  view.rerender(surface(doc, false));
  expect(handler).toBe(original);
  act(() => { handler(new KeyboardEvent("keydown", { key: "v", ctrlKey: true, shiftKey: true })); });
  expect(floatingClipboard.readText).toHaveBeenCalledOnce();
  view.unmount(); frame.remove();
});
