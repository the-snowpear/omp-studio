/**
 * Main-process controller for custom-drawn window controls (minimize,
 * maximize/restore, close) and Windows 11 native Snap Layouts (`HTMAXBUTTON`).
 *
 * Main-only: preload must never import this file.
 */

import type { IpcMain, WebContents } from "electron";

import {
  attachWin32SnapLayout,
  type Win32SnapLayoutAddon,
  type Win32SnapLayoutHandle,
  type Win32SnapLayoutSignal,
  type Win32SnapLayoutWindowLike,
} from "./platform/windows-snap-layout.js";
import { usesCustomWindowControls } from "./platform/window-chrome.js";
import {
  DEFAULT_WINDOW_CONTROLS_STATE,
  WINDOW_CONTROLS_CHANNELS,
  parseMaximizeButtonRect,
  parseWindowControlAction,
  type WindowControlsState,
  type WindowSnapButtonState,
} from "./window-controls-shared.js";

export interface ControlledWindowLike extends Win32SnapLayoutWindowLike {
  readonly webContents: Pick<WebContents, "isDestroyed" | "send">;
  isMaximized(): boolean;
  isFocused(): boolean;
  minimize(): void;
  maximize(): void;
  unmaximize(): void;
  close(): void;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener(event: string, listener: (...args: unknown[]) => void): unknown;
}

interface AttachedWindow {
  readonly window: ControlledWindowLike;
  readonly snap: Win32SnapLayoutHandle | null;
  snapButtonState: WindowSnapButtonState;
  lastSent: WindowControlsState | null;
  readonly dispose: () => void;
}

export interface WindowControlsRegistry {
  attach(window: ControlledWindowLike, options?: { readonly customChrome?: boolean }): () => void;
  dispose(): void;
}

export function registerWindowControlsIpc(options: {
  readonly ipc: Pick<IpcMain, "handle" | "removeHandler">;
  readonly isTrustedSender: (sender: Pick<WebContents, "isDestroyed" | "getURL">) => boolean;
  readonly windowFromSender: (sender: WebContents) => ControlledWindowLike | null;
  readonly platform?: NodeJS.Platform;
  readonly snapAddon?: Win32SnapLayoutAddon | null;
}): WindowControlsRegistry {
  const { ipc, windowFromSender } = options;
  const platform = options.platform ?? process.platform;
  const attached = new Map<ControlledWindowLike, AttachedWindow>();

  const readState = (window: ControlledWindowLike): WindowControlsState => {
    if (window.isDestroyed()) return DEFAULT_WINDOW_CONTROLS_STATE;
    const entry = attached.get(window);
    return {
      maximized: window.isMaximized(),
      focused: window.isFocused(),
      snapLayoutActive: entry?.snap !== null && entry?.snap !== undefined,
      snapButtonState: entry?.snapButtonState ?? "idle",
    };
  };

  const pushState = (entry: AttachedWindow): void => {
    const { window } = entry;
    if (window.isDestroyed() || window.webContents.isDestroyed()) return;
    const next = readState(window);
    const prev = entry.lastSent;
    if (
      prev !== null
      && prev.maximized === next.maximized
      && prev.focused === next.focused
      && prev.snapLayoutActive === next.snapLayoutActive
      && prev.snapButtonState === next.snapButtonState
    ) {
      return;
    }
    entry.lastSent = next;
    try {
      window.webContents.send(WINDOW_CONTROLS_CHANNELS.stateChanged, next);
    } catch {
      // WebContents may have just torn down.
    }
  };

  const toggleMaximize = (window: ControlledWindowLike): void => {
    if (window.isDestroyed()) return;
    if (window.isMaximized()) window.unmaximize();
    else window.maximize();
  };

  const attach = (
    window: ControlledWindowLike,
    attachOptions?: { readonly customChrome?: boolean },
  ): (() => void) => {
    const existing = attached.get(window);
    if (existing) return existing.dispose;

    const enableSnap = (attachOptions?.customChrome ?? usesCustomWindowControls(platform)) && platform === "win32";
    let entry!: AttachedWindow;

    const onSnapSignal = (signal: Win32SnapLayoutSignal): void => {
      if (window.isDestroyed()) return;
      switch (signal) {
        case "hover-enter":
          entry.snapButtonState = "hover";
          pushState(entry);
          break;
        case "hover-leave":
          entry.snapButtonState = "idle";
          pushState(entry);
          break;
        case "press-start":
          entry.snapButtonState = "active";
          pushState(entry);
          break;
        case "press-cancel":
          entry.snapButtonState = "idle";
          pushState(entry);
          break;
        case "click":
          entry.snapButtonState = "idle";
          pushState(entry);
          toggleMaximize(window);
          break;
      }
    };

    const snap = enableSnap
      ? (options.snapAddon !== undefined
          ? attachWin32SnapLayout(window, onSnapSignal, options.snapAddon)
          : attachWin32SnapLayout(window, onSnapSignal))
      : null;

    const onSync = (): void => pushState(entry);
    const onBlur = (): void => {
      entry.snapButtonState = "idle";
      pushState(entry);
    };

    let disposed = false;
    const dispose = (): void => {
      if (disposed) return;
      disposed = true;
      attached.delete(window);
      snap?.detach();
      if (!window.isDestroyed()) {
        window.removeListener("maximize", onSync);
        window.removeListener("unmaximize", onSync);
        window.removeListener("enter-full-screen", onSync);
        window.removeListener("leave-full-screen", onSync);
        window.removeListener("focus", onSync);
        window.removeListener("blur", onBlur);
        window.removeListener("closed", dispose);
      }
    };

    entry = {
      window,
      snap,
      snapButtonState: "idle",
      lastSent: null,
      dispose,
    };
    attached.set(window, entry);

    window.on("maximize", onSync);
    window.on("unmaximize", onSync);
    window.on("enter-full-screen", onSync);
    window.on("leave-full-screen", onSync);
    window.on("focus", onSync);
    window.on("blur", onBlur);
    window.on("closed", dispose);

    return dispose;
  };

  ipc.removeHandler(WINDOW_CONTROLS_CHANNELS.getState);
  ipc.handle(WINDOW_CONTROLS_CHANNELS.getState, (event) => {
    if (event.sender.isDestroyed() || !options.isTrustedSender(event.sender)) {
      return DEFAULT_WINDOW_CONTROLS_STATE;
    }
    const window = windowFromSender(event.sender);
    if (window === null || window.isDestroyed()) return DEFAULT_WINDOW_CONTROLS_STATE;
    return readState(window);
  });

  ipc.removeHandler(WINDOW_CONTROLS_CHANNELS.action);
  ipc.handle(WINDOW_CONTROLS_CHANNELS.action, (event, rawAction: unknown) => {
    if (event.sender.isDestroyed() || !options.isTrustedSender(event.sender)) return;
    const action = parseWindowControlAction(rawAction);
    if (action === undefined) return;
    const window = windowFromSender(event.sender);
    if (window === null || window.isDestroyed()) return;
    switch (action) {
      case "minimize":
        window.minimize();
        break;
      case "toggleMaximize":
        toggleMaximize(window);
        break;
      case "close":
        window.close();
        break;
    }
  });

  ipc.removeHandler(WINDOW_CONTROLS_CHANNELS.setMaximizeRect);
  ipc.handle(WINDOW_CONTROLS_CHANNELS.setMaximizeRect, (event, rawRect: unknown) => {
    if (event.sender.isDestroyed() || !options.isTrustedSender(event.sender)) return;
    const rect = parseMaximizeButtonRect(rawRect);
    if (rect === undefined) return;
    const window = windowFromSender(event.sender);
    if (window === null || window.isDestroyed()) return;
    attached.get(window)?.snap?.setMaximizeRect(rect);
  });

  return {
    attach,
    dispose() {
      for (const entry of [...attached.values()]) {
        entry.dispose();
      }
      attached.clear();
      ipc.removeHandler(WINDOW_CONTROLS_CHANNELS.getState);
      ipc.removeHandler(WINDOW_CONTROLS_CHANNELS.action);
      ipc.removeHandler(WINDOW_CONTROLS_CHANNELS.setMaximizeRect);
    },
  };
}
