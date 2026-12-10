import type { Terminal } from "@xterm/xterm";
import { surfaceWindow } from "./dock/SurfaceContext";
import type { ShortcutSpec } from "./keyboard/shortcuts";
import type { RendererPlatform } from "./platform";
import type { TerminalRightClickBehavior } from "./settings/appSettings";
import { pushGlobalToast } from "./ToastHost";

export const TERMINAL_COPY_SHORTCUT = { key: "C", shift: true, mac: { key: "C", shift: false } } satisfies ShortcutSpec;
export const TERMINAL_PASTE_SHORTCUT = { key: "V", shift: true, mac: { key: "V", shift: false } } satisfies ShortcutSpec;

type ClipboardTerminal = Pick<Terminal, "hasSelection" | "getSelection" | "clearSelection" | "paste" | "focus">;

export interface TerminalInteractionMessages {
  copyFailed: string;
  pasteFailed: string;
  pasteDisabledEnded: string;
  pasteDisabledReadOnly: string;
}

interface TerminalWriteState {
  writable: boolean;
  ended: boolean;
}

const clipboardFor = (doc: Document): Clipboard => surfaceWindow(doc).navigator.clipboard ?? navigator.clipboard;

export async function copyTextWithToast(text: string, doc: Document, failedMessage: string): Promise<boolean> {
  try {
    await clipboardFor(doc).writeText(text);
    return true;
  } catch {
    pushGlobalToast({ message: failedMessage, icon: "alert" }, doc);
    return false;
  }
}

export async function copyTerminalSelection(term: ClipboardTerminal, doc: Document, messages: TerminalInteractionMessages): Promise<boolean> {
  if (!term.hasSelection()) return false;
  if (!await copyTextWithToast(term.getSelection(), doc, messages.copyFailed)) return false;
  term.clearSelection();
  term.focus();
  return true;
}

export async function pasteIntoTerminal(term: ClipboardTerminal, doc: Document, options: TerminalWriteState & {
  messages: TerminalInteractionMessages;
  notifyUnavailable?: boolean;
  getState?: () => TerminalWriteState;
}): Promise<boolean> {
  const available = () => {
    const state = options.getState?.() ?? options;
    if (!state.ended && state.writable) return true;
    if (options.notifyUnavailable) {
      pushGlobalToast({ message: state.ended ? options.messages.pasteDisabledEnded : options.messages.pasteDisabledReadOnly, icon: "alert" }, doc);
    }
    return false;
  };
  try {
    if (!available()) return false;
    const text = await clipboardFor(doc).readText();
    // Clipboard permission prompts can outlive a control handoff or PTY exit.
    if (!available()) return false;
    if (text.length > 0) term.paste(text);
    return true;
  } catch {
    pushGlobalToast({ message: options.messages.pasteFailed, icon: "alert" }, doc);
    return false;
  } finally {
    term.focus();
  }
}

export type TerminalRightClickAction = "passthrough-tui" | "open-menu" | "copy" | "paste";

export function resolveTerminalRightClick(state: TerminalWriteState & {
  mouseTrackingMode: Terminal["modes"]["mouseTrackingMode"];
  shiftKey: boolean;
  behavior: TerminalRightClickBehavior;
  hasSelection: boolean;
  hoveredLink: string | null;
}): TerminalRightClickAction {
  if (state.mouseTrackingMode !== "none" && !state.shiftKey) return "passthrough-tui";
  if (state.behavior === "menu") return "open-menu";
  if (state.hasSelection) return "copy";
  return state.hoveredLink ? "open-menu" : "paste";
}

export interface TerminalShortcutContext extends TerminalWriteState {
  doc: Document;
  platform: RendererPlatform;
  nativeMenuOwnsShortcuts: boolean;
  messages: TerminalInteractionMessages;
}

/** Bind once per host attachment; read changing state from the owning surface's ref. */
export function attachTerminalShortcuts(term: ClipboardTerminal & Pick<Terminal, "attachCustomKeyEventHandler" | "element">, getContext: () => TerminalShortcutContext): () => void {
  term.attachCustomKeyEventHandler(event => {
    if (event.type !== "keydown" || event.isComposing) return true;
    const context = getContext();
    const key = event.key.toLowerCase();
    if (context.platform === "darwin") {
      if (!event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || (key !== "c" && key !== "v")) return true;
      if (key === "c" && !context.nativeMenuOwnsShortcuts && term.hasSelection()) {
        event.preventDefault();
        void copyTerminalSelection(term, context.doc, context.messages);
      }
      // Native Edit / browser clipboard events feed xterm. Do not cancel them
      // or read the clipboard again: either would break or duplicate ⌘V.
      return false;
    }
    if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey || (key !== "c" && key !== "v")) return true;
    event.preventDefault();
    if (key === "c") {
      void copyTerminalSelection(term, context.doc, context.messages);
    } else if (!context.ended && context.writable) {
      void pasteIntoTerminal(term, context.doc, { ...context, getState: getContext });
    }
    return false;
  });

  // Registered after xterm's own copy listener: a handled native copy has
  // already put the selection in clipboardData without a second API write.
  const nativeCopy = (event: ClipboardEvent) => {
    const context = getContext();
    if (context.platform === "darwin" && context.nativeMenuOwnsShortcuts && event.defaultPrevented && event.clipboardData && term.hasSelection()) {
      term.clearSelection();
      term.focus();
    }
  };
  const element = term.element;
  element?.addEventListener("copy", nativeCopy);
  return () => {
    element?.removeEventListener("copy", nativeCopy);
    term.attachCustomKeyEventHandler(() => true);
  };
}
