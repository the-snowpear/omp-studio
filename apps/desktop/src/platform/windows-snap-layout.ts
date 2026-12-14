/**
 * Windows 11 native Snap Layouts bridge (`win32-snap-layout.node`).
 *
 * Loads the pure N-API addon on Windows and exposes a safe, per-window
 * `HTMAXBUTTON` subclass handle. When the native binary is unavailable (non-
 * Windows hosts, or an older installer receiving a JS-only hot payload), all
 * callers degrade gracefully to ordinary DOM button clicks.
 *
 * Main-only: preload must never import this file.
 */

import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { WindowMaximizeButtonRect } from "../window-controls-shared.js";

export type Win32SnapLayoutSignal = "hover-enter" | "hover-leave" | "press-start" | "press-cancel" | "click";

export interface Win32SnapLayoutWindowInfo {
  readonly clientScreenX: number;
  readonly clientScreenY: number;
  readonly clientWidth: number;
  readonly clientHeight: number;
  readonly dpi: number;
  readonly zoomed: boolean;
}

export interface Win32SnapLayoutAddon {
  attach(hwndBuffer: Buffer, onEvent: (signal: string) => void): boolean;
  setMaximizeRect(hwndBuffer: Buffer, rect: WindowMaximizeButtonRect | null): void;
  detach(hwndBuffer: Buffer): void;
  inspectWindow?(hwndBuffer: Buffer): Win32SnapLayoutWindowInfo | null;
}

export interface Win32SnapLayoutWindowLike {
  getNativeWindowHandle(): Buffer;
  isDestroyed(): boolean;
  once(event: "closed", listener: () => void): unknown;
}

export interface Win32SnapLayoutHandle {
  setMaximizeRect(rect: WindowMaximizeButtonRect | null): void;
  detach(): void;
}

const VALID_SIGNALS = new Set<Win32SnapLayoutSignal>([
  "hover-enter",
  "hover-leave",
  "press-start",
  "press-cancel",
  "click",
]);

let cachedAddon: Win32SnapLayoutAddon | null | undefined;

function candidateBinaryPaths(): string[] {
  const here = dirname(fileURLToPath(import.meta.url));
  const primary = join(here, "..", "..", "native", "win32-snap-layout.node");
  const candidates = [primary];
  // Packaged apps unpack `.node` files next to `app.asar` in `app.asar.unpacked`.
  if (primary.includes("app.asar") && !primary.includes("app.asar.unpacked")) {
    candidates.unshift(primary.replace("app.asar", "app.asar.unpacked"));
  }
  return candidates;
}

export function loadWin32SnapLayoutAddon(platform: NodeJS.Platform = process.platform): Win32SnapLayoutAddon | null {
  if (platform !== "win32") return null;
  if (cachedAddon !== undefined) return cachedAddon;
  const require = createRequire(import.meta.url);
  for (const candidate of candidateBinaryPaths()) {
    if (!existsSync(candidate)) continue;
    try {
      const mod = require(candidate) as Partial<Win32SnapLayoutAddon>;
      if (
        typeof mod.attach === "function"
        && typeof mod.setMaximizeRect === "function"
        && typeof mod.detach === "function"
      ) {
        cachedAddon = mod as Win32SnapLayoutAddon;
        return cachedAddon;
      }
    } catch {
      // Fall through to next candidate or graceful DOM fallback.
    }
  }
  cachedAddon = null;
  return null;
}

export function attachWin32SnapLayout(
  window: Win32SnapLayoutWindowLike,
  onSignal: (signal: Win32SnapLayoutSignal) => void,
  addon: Win32SnapLayoutAddon | null = loadWin32SnapLayoutAddon(),
): Win32SnapLayoutHandle | null {
  if (addon === null || window.isDestroyed()) return null;
  let hwnd: Buffer;
  try {
    hwnd = window.getNativeWindowHandle();
  } catch {
    return null;
  }
  let detached = false;
  try {
    const ok = addon.attach(hwnd, (raw) => {
      if (detached) return;
      if (VALID_SIGNALS.has(raw as Win32SnapLayoutSignal)) {
        onSignal(raw as Win32SnapLayoutSignal);
      }
    });
    if (!ok) return null;
  } catch {
    return null;
  }

  const detach = (): void => {
    if (detached) return;
    detached = true;
    try {
      addon.detach(hwnd);
    } catch {
      // Window may already be destroyed.
    }
  };

  window.once("closed", detach);

  return {
    setMaximizeRect(rect) {
      if (detached || window.isDestroyed()) return;
      try {
        addon.setMaximizeRect(hwnd, rect);
      } catch {
        // Ignore transient HWND errors while closing.
      }
    },
    detach,
  };
}
