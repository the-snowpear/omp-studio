/**
 * Cross-platform OS Taskbar / Dock attention controller (Electron-free core).
 *
 * Projects the aggregated `DesktopAttentionSnapshot` + `DesktopShellPrefs` +
 * window focus state onto Windows taskbar overlay/progress/flash, macOS Dock
 * badge/bounce/progress, and Linux badge/flash.
 *
 * Only unread conversations drive badges and flash cues. Activity progress
 * remains independent of the inbox and of the active session list.
 */

import type { DesktopAttentionSnapshot, DesktopShellPrefs } from "../chrome-notify-shared.js";
import { DEFAULT_DESKTOP_SHELL_PREFS, EMPTY_ATTENTION_SNAPSHOT, reminderTone } from "../chrome-notify-shared.js";
import { renderTaskbarOverlayPng, type BadgeTone } from "./taskbar-icons.js";

export type ProgressBarMode = "none" | "normal" | "indeterminate" | "error" | "paused";

export interface TaskbarOverlaySpec {
  readonly tone: BadgeTone;
  readonly count: number;
  readonly description: string;
}

export interface TaskbarVisualState {
  readonly overlay: TaskbarOverlaySpec | null;
  readonly progressValue: number; // -1 clears progress bar
  readonly progressMode: ProgressBarMode;
  readonly badgeCount: number;
  readonly badgeLabel: string;
}

export interface TaskbarElectronSurface {
  setOverlayIcon(png: Buffer | null, description: string): void;
  setProgressBar(value: number, mode: ProgressBarMode): void;
  flashFrame(flag: boolean): void;
  setBadgeCount(count: number): void;
  setDockBadge(text: string): void;
  bounceDock(type: "critical" | "informational"): void;
}

const isZh = (locale: string): boolean => locale.toLowerCase().startsWith("zh");

/** Pure state projection, directly unit-testable across all platforms. */
export function computeTaskbarVisualState(input: {
  readonly attention: DesktopAttentionSnapshot;
  readonly prefs: DesktopShellPrefs;
  readonly focused: boolean;
  readonly locale: string;
}): TaskbarVisualState {
  const { attention, prefs, locale } = input;
  const tone = reminderTone(attention);
  const badgeCount = prefs.taskbarBadges ? attention.unreadSessions : 0;
  const badgeLabel = badgeCount > 99 ? "99+" : badgeCount ? String(badgeCount) : "";
  const overlay: TaskbarOverlaySpec | null = badgeCount && tone !== "idle" ? {
    tone,
    count: badgeCount,
    description: isZh(locale) ? `${badgeCount} 个对话有新提醒` : `${badgeCount} unread conversation${badgeCount === 1 ? "" : "s"}`,
  } : null;

  let progressValue = -1;
  let progressMode: ProgressBarMode = "none";
  const hasDeterminate = attention.progressRatio !== undefined && attention.progressRatio >= 0 && attention.progressRatio < 1;
  if (overlay?.tone === "waiting") {
    progressValue = 1;
    progressMode = "paused";
  } else if (overlay?.tone === "error") {
    progressValue = 1;
    progressMode = "error";
  } else if (hasDeterminate && (prefs.taskbarBadges || prefs.taskbarProgress)) {
    progressValue = attention.progressRatio!;
    progressMode = "normal";
  } else if (prefs.taskbarProgress && attention.runningCount > 0) {
    progressValue = 2;
    progressMode = "indeterminate";
  }

  return { overlay, progressValue, progressMode, badgeCount, badgeLabel };
}

export interface TaskbarController {
  setAttention(attention: DesktopAttentionSnapshot): void;
  setPrefs(prefs: DesktopShellPrefs): void;
  setFocused(focused: boolean): void;
  setLocale(locale: string): void;
  clear(): void;
}

export function createTaskbarController(options: {
  readonly platform: NodeJS.Platform;
  readonly surface: TaskbarElectronSurface;
  readonly locale: string;
  readonly initialPrefs?: DesktopShellPrefs;
}): TaskbarController {
  const { platform, surface } = options;
  let attention: DesktopAttentionSnapshot = EMPTY_ATTENTION_SNAPSHOT;
  let prefs: DesktopShellPrefs = options.initialPrefs ?? DEFAULT_DESKTOP_SHELL_PREFS;
  let focused = true;
  let locale = options.locale;
  let lastVisualKey = "";
  let flashing = false;

  const apply = (): void => {
    const visual = computeTaskbarVisualState({ attention, prefs, focused, locale });
    const key = JSON.stringify(visual);
    if (key === lastVisualKey) return;
    lastVisualKey = key;

    if (platform === "win32") {
      if (visual.overlay === null) {
        surface.setOverlayIcon(null, "");
      } else {
        surface.setOverlayIcon(
          renderTaskbarOverlayPng(visual.overlay.tone, visual.overlay.count),
          visual.overlay.description,
        );
      }
      surface.setProgressBar(visual.progressValue, visual.progressMode);
    } else if (platform === "darwin") {
      surface.setDockBadge(visual.badgeLabel);
      surface.setProgressBar(visual.progressValue, visual.progressMode);
    } else {
      surface.setBadgeCount(visual.badgeCount);
      surface.setProgressBar(visual.progressValue, visual.progressMode);
    }
  };

  const triggerCue = (): void => {
    if (focused || !prefs.taskbarFlash || prefs.notifyDoNotDisturb) return;
    if (platform === "darwin") {
      surface.bounceDock("informational");
    } else {
      flashing = true;
      surface.flashFrame(true);
    }
  };

  const stopFlash = (): void => {
    if (!flashing) return;
    flashing = false;
    surface.flashFrame(false);
  };

  return {
    setAttention(next: DesktopAttentionSnapshot) {
      const fresh = next.reminderSeq !== attention.reminderSeq;
      attention = next;
      apply();
      if (!next.unreadSessions) stopFlash();
      else if (fresh) triggerCue();
    },
    setPrefs(next: DesktopShellPrefs) {
      prefs = next;
      if (!prefs.taskbarFlash || prefs.notifyDoNotDisturb) stopFlash();
      apply();
    },
    setFocused(nextFocused: boolean) {
      focused = nextFocused;
      if (focused) stopFlash();
      apply();
    },
    setLocale(nextLocale: string) {
      locale = nextLocale;
      apply();
    },
    clear() {
      stopFlash();
      attention = EMPTY_ATTENTION_SNAPSHOT;
      lastVisualKey = "";
      if (platform === "win32") {
        surface.setOverlayIcon(null, "");
        surface.setProgressBar(-1, "none");
      } else if (platform === "darwin") {
        surface.setDockBadge("");
        surface.setProgressBar(-1, "none");
      } else {
        surface.setBadgeCount(0);
        surface.setProgressBar(-1, "none");
      }
    },
  };
}

/** Minimal structural subset of Electron `BrowserWindow` + `app` + `nativeImage`. */
export function createWindowTaskbarSurface(deps: {
  readonly window: {
    isDestroyed(): boolean;
    setOverlayIcon?(icon: unknown, description: string): void;
    setProgressBar?(progress: number, options?: { mode: ProgressBarMode }): void;
    flashFrame?(flag: boolean): void;
  };
  readonly app: {
    setBadgeCount?(count: number): boolean;
    readonly dock?: { setBadge(text: string): void; bounce(type?: "critical" | "informational"): number } | undefined;
  };
  readonly createImageFromBuffer: (buffer: Buffer) => { isEmpty(): boolean };
}): TaskbarElectronSurface {
  return {
    setOverlayIcon(png, description) {
      if (deps.window.isDestroyed() || typeof deps.window.setOverlayIcon !== "function") return;
      if (png === null) {
        deps.window.setOverlayIcon(null, "");
        return;
      }
      const img = deps.createImageFromBuffer(png);
      deps.window.setOverlayIcon(img.isEmpty() ? null : img, description);
    },
    setProgressBar(value, mode) {
      if (deps.window.isDestroyed() || typeof deps.window.setProgressBar !== "function") return;
      if (value < 0 || mode === "none") deps.window.setProgressBar(-1);
      else deps.window.setProgressBar(value, { mode });
    },
    flashFrame(flag) {
      if (!deps.window.isDestroyed()) deps.window.flashFrame?.(flag);
    },
    setBadgeCount(count) {
      if (typeof deps.app.setBadgeCount === "function") {
        try { deps.app.setBadgeCount(count); } catch { /* unsupported Linux DE */ }
      }
    },
    setDockBadge(text) {
      deps.app.dock?.setBadge(text);
    },
    bounceDock(type) {
      deps.app.dock?.bounce(type);
    },
  };
}
