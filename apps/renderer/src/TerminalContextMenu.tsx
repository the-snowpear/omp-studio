import { useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { Terminal } from "@xterm/xterm";
import { routeBrowserLink } from "./browser/browserLinks";
import { surfaceWindow, useSurfaceDocument } from "./dock/SurfaceContext";
import { useI18n } from "./i18n";
import { formatShortcut } from "./keyboard/shortcuts";
import { MenuItem, useRowMenuAnchor } from "./menus";
import { detectPlatform, nativeMenuOwnsShortcuts } from "./platform";
import type { TerminalRightClickBehavior } from "./settings/appSettings";
import { attachTerminalShortcuts, copyTerminalSelection, copyTextWithToast, pasteIntoTerminal, resolveTerminalRightClick, TERMINAL_COPY_SHORTCUT, TERMINAL_PASTE_SHORTCUT } from "./terminalInteractions";
import { pushGlobalToast } from "./ToastHost";

const MENU_OPEN_EVENT = "omp:terminal-context-menu-open";

export interface TerminalContextMenuProps {
  point: { x: number; y: number };
  url?: string | null;
  hasSelection: boolean;
  canPaste: boolean;
  pasteDisabledReason?: string | undefined;
  onCopy(): void;
  onPaste(): void;
  onSelectAll(): void;
  onClear(): void;
  onClose(restoreFocus?: boolean): void;
}

export function TerminalContextMenu({ point, url, hasSelection, canPaste, pasteDisabledReason, onCopy, onPaste, onSelectAll, onClear, onClose }: TerminalContextMenuProps) {
  const { t, resolvedLanguage } = useI18n();
  const surface = useSurfaceDocument(), win = surfaceWindow(surface);
  const anchorPoint = useMemo(() => ({ ...point }), [point, resolvedLanguage]);
  const { menuRef, anchor } = useRowMenuAnchor(true, anchorPoint, win);
  const instance = useId();
  const close = useRef(onClose); close.current = onClose;
  const platform = detectPlatform(win.ompStudioChrome, win.navigator);

  useEffect(() => {
    const dismiss = (event: Event) => {
      if (!menuRef.current?.contains(event.target as Node)) close.current(false);
    };
    const otherMenu = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== instance) close.current(false);
    };
    const blur = () => close.current(false);
    const key = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault(); event.stopPropagation(); close.current();
      } else if (event.key === "Tab") {
        close.current(false);
      } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
        const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
        if (!items.length) return;
        event.preventDefault(); event.stopPropagation();
        const current = items.indexOf(surface.activeElement as HTMLButtonElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
          : event.key === "ArrowDown" ? (current + 1) % items.length : (current < 0 ? items.length - 1 : (current + items.length - 1) % items.length);
        items[next]?.focus();
      }
    };
    win.addEventListener("pointerdown", dismiss, true);
    win.addEventListener("mousedown", dismiss, true);
    win.addEventListener("contextmenu", dismiss, true);
    win.addEventListener("keydown", key, true);
    win.addEventListener("blur", blur);
    win.addEventListener(MENU_OPEN_EVENT, otherMenu);
    win.dispatchEvent(new win.CustomEvent(MENU_OPEN_EVENT, { detail: instance }));
    menuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    return () => {
      win.removeEventListener("pointerdown", dismiss, true);
      win.removeEventListener("mousedown", dismiss, true);
      win.removeEventListener("contextmenu", dismiss, true);
      win.removeEventListener("keydown", key, true);
      win.removeEventListener("blur", blur);
      win.removeEventListener(MENU_OPEN_EVENT, otherMenu);
    };
  }, [instance, menuRef, surface, win]);

  const run = (action: () => void, restoreFocus = true) => { action(); close.current(restoreFocus); };
  return createPortal(<div
    ref={menuRef}
    className="menu title-menu-popover terminal-context-menu"
    role="menu"
    aria-label={t("terminal.contextMenu.aria")}
    style={{ top: anchor.top, left: anchor.left }}
    onMouseDown={event => { event.preventDefault(); event.stopPropagation(); }}
    onClick={event => event.stopPropagation()}
    onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }}
  >
    {url ? <>
      <MenuItem icon="globe" onClick={() => {
        const handled = routeBrowserLink(url, true);
        if (!handled) pushGlobalToast({ message: t("terminal.contextMenu.managedBrowserUnavailable"), icon: "alert" }, surface);
        close.current(!handled);
      }}>{t("terminal.contextMenu.openManagedBrowser")}</MenuItem>
      <MenuItem icon="external" onClick={() => run(() => { win.open(url, "_blank", "noopener,noreferrer"); }, false)}>{t("terminal.contextMenu.openSystemBrowser")}</MenuItem>
      <MenuItem icon="link" onClick={() => run(() => { void copyTextWithToast(url, surface, t("terminal.contextMenu.copyFailed")); })}>{t("terminal.contextMenu.copyLink")}</MenuItem>
      <div className="menu-sep" role="separator" />
    </> : null}
    <MenuItem icon="copy" kbd={formatShortcut(TERMINAL_COPY_SHORTCUT, "kbd", platform)} disabled={!hasSelection} onClick={() => run(onCopy)}>{t("terminal.contextMenu.copy")}</MenuItem>
    <MenuItem icon="doc" kbd={formatShortcut(TERMINAL_PASTE_SHORTCUT, "kbd", platform)} disabled={!canPaste} title={pasteDisabledReason} onClick={() => run(onPaste)}>{t("terminal.contextMenu.paste")}</MenuItem>
    <MenuItem icon="layers" onClick={() => run(onSelectAll)}>{t("terminal.contextMenu.selectAll")}</MenuItem>
    <div className="menu-sep" role="separator" />
    <MenuItem icon="trash" onClick={() => run(onClear)}>{t("terminal.clear")}</MenuItem>
  </div>, surface.body);
}

/** Shared by ordinary PTYs and tmux panes, including adopted xterm hosts. */
export function useTerminalSurfaceMenu({ getTerminal, hoveredLink, behavior, writable, ended, visible = true }: {
  getTerminal(): Terminal | undefined;
  hoveredLink: RefObject<string | null>;
  behavior: TerminalRightClickBehavior;
  writable: boolean;
  ended: boolean;
  visible?: boolean;
}) {
  const doc = useSurfaceDocument(), win = surfaceWindow(doc);
  const { t } = useI18n();
  const messages = {
    copyFailed: t("terminal.contextMenu.copyFailed"),
    pasteFailed: t("terminal.contextMenu.pasteFailed"),
    pasteDisabledEnded: t("terminal.contextMenu.pasteDisabledEnded"),
    pasteDisabledReadOnly: t("terminal.contextMenu.pasteDisabledReadOnly"),
  };
  const context = { getTerminal, hoveredLink, behavior, writable, ended, doc, messages,
    platform: detectPlatform(win.ompStudioChrome, win.navigator),
    nativeMenuOwnsShortcuts: nativeMenuOwnsShortcuts(win.ompStudioChrome),
  };
  const current = useRef(context); current.current = context;
  const [menuState, setMenuState] = useState<{ point: { x: number; y: number }; url: string | null; hasSelection: boolean }>();
  const closeMenu = useCallback((restoreFocus = true) => {
    setMenuState(undefined);
    if (restoreFocus) current.current.getTerminal()?.focus();
  }, []);
  const bindTerminal = useCallback((term: Terminal) => attachTerminalShortcuts(term, () => current.current), []);
  const onContextMenu = useCallback((event: MouseEvent<HTMLDivElement>) => {
    const context = current.current;
    const term = context.getTerminal();
    if (!term) return;
    const url = context.hoveredLink.current, hasSelection = term.hasSelection();
    event.preventDefault();
    const action = resolveTerminalRightClick({ ...context, mouseTrackingMode: term.modes.mouseTrackingMode, shiftKey: event.shiftKey, hoveredLink: url, hasSelection });
    if (action === "passthrough-tui") return;
    event.stopPropagation();
    if (action === "open-menu") {
      setMenuState({ point: { x: event.clientX, y: event.clientY }, url, hasSelection });
    } else if (action === "copy") {
      void copyTerminalSelection(term, context.doc, context.messages);
    } else {
      void pasteIntoTerminal(term, context.doc, { ...context, notifyUnavailable: true, getState: () => current.current });
    }
  }, []);
  useEffect(() => { if (!visible) setMenuState(undefined); }, [visible]);

  const menu = menuState && visible ? <TerminalContextMenu
    point={menuState.point}
    url={menuState.url}
    hasSelection={menuState.hasSelection}
    canPaste={!ended && writable}
    pasteDisabledReason={ended ? messages.pasteDisabledEnded : !writable ? messages.pasteDisabledReadOnly : undefined}
    onCopy={() => {
      const context = current.current, term = context.getTerminal();
      if (term) void copyTerminalSelection(term, context.doc, context.messages);
    }}
    onPaste={() => {
      const context = current.current, term = context.getTerminal();
      if (term) void pasteIntoTerminal(term, context.doc, { ...context, getState: () => current.current });
    }}
    onSelectAll={() => current.current.getTerminal()?.selectAll()}
    onClear={() => current.current.getTerminal()?.clear()}
    onClose={closeMenu}
  /> : null;
  return { onContextMenu, bindTerminal, menu };
}
