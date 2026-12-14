/**
 * Window background, native theme, and Linux X11 caption-button overlay.
 * Windows draws custom caption buttons inside the renderer (with native Snap
 * Layouts via win32-snap-layout.node) and macOS keeps its traffic lights, so
 * only the window background and nativeTheme follow the renderer there.
 * Colors stay in lockstep with renderer `.app-titlebar` (`--bg` / `--text`)
 * unless the renderer sends a background-derived tint.
 * This file is Main-only: preload must not import it (sandbox).
 */
import { BrowserWindow, ipcMain, nativeTheme, type WebContents } from "electron";

import {
  TITLEBAR_OVERLAY,
  TITLEBAR_OVERLAY_CHANNEL,
  TITLEBAR_OVERLAY_HEIGHT,
  parseTitlebarThemePayload,
  type TitlebarThemePayload,
} from "./titlebar-overlay-shared.js";
import { canRecolorTitleBarOverlay } from "./platform/window-chrome.js";

export {
  TITLEBAR_OVERLAY,
  TITLEBAR_OVERLAY_CHANNEL,
  TITLEBAR_OVERLAY_HEIGHT,
  isHexColor,
  parseTitlebarThemePayload,
  type TitlebarTheme,
  type TitlebarThemePayload,
  type TitlebarTint,
} from "./titlebar-overlay-shared.js";

export function applyTitleBarOverlay(
  window: { setTitleBarOverlay?(options: { color: string; symbolColor: string; height: number }): void; setBackgroundColor?(color: string): void },
  payload: TitlebarThemePayload,
  platform: NodeJS.Platform = process.platform,
  options?: { readonly overlay?: boolean },
): void {
  const colors = payload.tint ?? TITLEBAR_OVERLAY[payload.theme];
  // Update nativeTheme before recoloring the window surface so Chromium's
  // frame theme invalidation never overwrites an explicit overlay color.
  nativeTheme.themeSource = payload.theme;
  window.setBackgroundColor?.(colors.color);
  if (options?.overlay !== false && canRecolorTitleBarOverlay(platform)) {
    try {
      window.setTitleBarOverlay?.({ ...colors, height: TITLEBAR_OVERLAY_HEIGHT });
    } catch {
      // Frameless floating windows have no native caption-button overlay.
    }
  }
}

export function registerTitleBarOverlayIpc(options: {
  readonly isTrustedSender: (sender: Pick<WebContents, "isDestroyed" | "getURL">) => boolean;
  readonly onTheme?: (sender: WebContents, payload: TitlebarThemePayload) => void;
  readonly hasTitleBarOverlay?: (sender: WebContents) => boolean;
}): () => void {
  ipcMain.removeHandler(TITLEBAR_OVERLAY_CHANNEL);
  ipcMain.handle(TITLEBAR_OVERLAY_CHANNEL, (event, rawPayload: unknown) => {
    if (event.sender.isDestroyed() || !options.isTrustedSender(event.sender)) return;
    const payload = parseTitlebarThemePayload(rawPayload);
    if (payload === undefined) return;
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window === null) return;
    applyTitleBarOverlay(window, payload, process.platform, {
      overlay: options.hasTitleBarOverlay ? options.hasTitleBarOverlay(event.sender) : true,
    });
    options.onTheme?.(event.sender, payload);
  });
  return () => {
    ipcMain.removeHandler(TITLEBAR_OVERLAY_CHANNEL);
  };
}
