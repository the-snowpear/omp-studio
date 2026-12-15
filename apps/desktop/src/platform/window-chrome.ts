/**
 * Title bar per platform.
 *
 * - Windows: `titleBarStyle: "hidden"` with no native `titleBarOverlay`. The
 *   renderer draws the minimize / maximize / close buttons so theme changes,
 *   view transitions, wallpapers, and floating window tints stay in one paint
 *   system, while a Win32 N-API subclass supplies `HTMAXBUTTON` for native
 *   Windows 11 Snap Layouts.
 * - macOS: keeps native traffic lights on the left; `titleBarOverlay` only
 *   reserves the bar height so `env(titlebar-area-*)` still describes the free
 *   area, and the lights are centred in the bar.
 * - Linux: keeps the colored Window Controls Overlay on X11 and frameless
 *   custom buttons on Wayland floats.
 */
import { TITLEBAR_OVERLAY, TITLEBAR_OVERLAY_HEIGHT, type TitlebarTheme } from "../titlebar-overlay-shared.js";

/** macOS traffic lights are 12 px discs; centre them vertically in the bar. Calibrate on a real Mac. */
export const TRAFFIC_LIGHT_POSITION = Object.freeze({ x: 14, y: Math.round((TITLEBAR_OVERLAY_HEIGHT - 12) / 2) });

export type WindowChromeOptions =
  | {
      readonly titleBarStyle: "hidden";
    }
  | {
      readonly titleBarStyle: "hidden";
      readonly titleBarOverlay: { readonly color: string; readonly symbolColor: string; readonly height: number };
    }
  | {
      readonly titleBarStyle: "hidden";
      readonly titleBarOverlay: { readonly height: number };
      readonly trafficLightPosition: { readonly x: number; readonly y: number };
    };

export type FloatChromeKind = "native-hidden" | "custom-hidden" | "frameless";

/** Windows draws caption buttons in the renderer so they stay in lockstep with the app theme. */
export function usesCustomWindowControls(platform: NodeJS.Platform): boolean {
  return platform === "win32";
}

export function windowChromeOptions(platform: NodeJS.Platform, theme: TitlebarTheme = "light"): WindowChromeOptions {
  if (platform === "darwin") {
    return {
      titleBarStyle: "hidden",
      titleBarOverlay: { height: TITLEBAR_OVERLAY_HEIGHT },
      trafficLightPosition: { ...TRAFFIC_LIGHT_POSITION },
    };
  }
  if (usesCustomWindowControls(platform)) {
    return {
      titleBarStyle: "hidden",
    };
  }
  const colors = TITLEBAR_OVERLAY[theme];
  return {
    titleBarStyle: "hidden",
    titleBarOverlay: { color: colors.color, symbolColor: colors.symbolColor, height: TITLEBAR_OVERLAY_HEIGHT },
  };
}

/** `setTitleBarOverlay` colors caption buttons; macOS uses traffic lights and Windows uses custom renderer controls. */
export function canRecolorTitleBarOverlay(platform: NodeJS.Platform): boolean {
  return platform !== "darwin" && !usesCustomWindowControls(platform);
}

/** Wayland compositors cannot reliably supply caption buttons or keep-above. */
export function supportsNativeFloatChrome(platform: NodeJS.Platform, env: NodeJS.ProcessEnv = process.env): boolean {
  return platform !== "linux" || (env.XDG_SESSION_TYPE ? env.XDG_SESSION_TYPE !== "wayland" : !env.WAYLAND_DISPLAY);
}

export function floatWindowChromeKind(platform: NodeJS.Platform, env: NodeJS.ProcessEnv = process.env): FloatChromeKind {
  if (!supportsNativeFloatChrome(platform, env)) return "frameless";
  return usesCustomWindowControls(platform) ? "custom-hidden" : "native-hidden";
}

export function floatWindowChromeOptions(platform: NodeJS.Platform, theme: TitlebarTheme, env: NodeJS.ProcessEnv = process.env) {
  if (!supportsNativeFloatChrome(platform, env)) {
    return { frame: false } as const;
  }
  if (platform === "darwin") {
    return { titleBarStyle: "hiddenInset", trafficLightPosition: { ...TRAFFIC_LIGHT_POSITION } } as const;
  }
  return windowChromeOptions(platform, theme);
}
