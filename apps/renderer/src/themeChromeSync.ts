/**
 * Root-level desktop chrome theme synchronization.
 *
 * Keeps Electron Main's `nativeTheme.themeSource`, window `backgroundColor`,
 * persisted startup theme, and (on Linux) native `titleBarOverlay` synchronized
 * with `appSettings.theme` regardless of whether MDI's `shellBridge` or
 * `AppBackgroundLayer` is currently mounted.
 */

export type ChromeTheme = "light" | "dark";

export interface ChromeTitlebarTint {
  readonly color: string;
  readonly symbolColor: string;
}

let activeBackdropTint: ChromeTitlebarTint | undefined;

export function syncDesktopChromeTheme(theme: ChromeTheme): void {
  void globalThis.ompStudioChrome?.setTheme?.(theme, activeBackdropTint);
}

export function setBackdropTitlebarTint(theme: ChromeTheme, tint: ChromeTitlebarTint | undefined): void {
  activeBackdropTint = tint;
  void globalThis.ompStudioChrome?.setTheme?.(theme, tint);
}

export function clearBackdropTitlebarTint(theme: ChromeTheme): void {
  if (activeBackdropTint === undefined) return;
  activeBackdropTint = undefined;
  void globalThis.ompStudioChrome?.setTheme?.(theme, undefined);
}
