/**
 * Cross-platform OS Taskbar / Dock attention controller (Electron-free core).
 *
 * Projects the aggregated `DesktopAttentionSnapshot` + `DesktopShellPrefs` +
 * window focus state onto Windows taskbar overlay/progress/flash, macOS Dock
 * badge/bounce/progress, and Linux badge/flash.
 *
 * Design principle — quiet by default:
 * - While the user is focused on the app and normal streaming runs, keep the
 *   taskbar calm (no distracting indeterminate bar unless opted in via
 *   `taskbarProgress`).
 * - Waiting for confirmation (approval / ask / plan / PTY) and errors get
 *   immediate amber / red visual signals + a single unfocused attention cue
 *   (`flashFrame` / `dock.bounce`) that auto-clears on focus.
 */

import type { DesktopAttentionSnapshot, DesktopShellPrefs } from "../chrome-notify-shared.js";
import { DEFAULT_DESKTOP_SHELL_PREFS, EMPTY_ATTENTION_SNAPSHOT } from "../chrome-notify-shared.js";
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

function overlayDescription(tone: BadgeTone, count: number, locale: string): string {
  const zh = isZh(locale);
  if (tone === "waiting") {
    return zh ? `${count} 项等待确认` : `${count} item(s) waiting for confirmation`;
  }
  if (tone === "error") {
    return zh ? `${count} 项执行出错` : `${count} error(s)`;
  }
  return zh ? `${count} 项任务运行中` : `${count} task(s) running`;
}

/** Pure state projection, directly unit-testable across all platforms. */
export function computeTaskbarVisualState(input: {
  readonly attention: DesktopAttentionSnapshot;
  readonly prefs: DesktopShellPrefs;
  readonly focused: boolean;
  readonly locale: string;
}): TaskbarVisualState {
  const { attention, prefs, focused, locale } = input;
  const waitingTotal = attention.waitingCount + attention.ptyWaitCount;
  const runningTotal = attention.runningCount + attention.backgroundJobCount;

  // 1. Badge / Overlay projection (controlled independently by `taskbarBadges`).
  let overlay: TaskbarOverlaySpec | null = null;
  let badgeCount = 0;
  let badgeLabel = "";
  if (prefs.taskbarBadges) {
    if (waitingTotal > 0) {
      overlay = { tone: "waiting", count: waitingTotal, description: overlayDescription("waiting", waitingTotal, locale) };
      badgeCount = waitingTotal;
      badgeLabel = waitingTotal > 99 ? "99+" : String(waitingTotal);
    } else if (attention.errorCount > 0) {
      overlay = { tone: "error", count: attention.errorCount, description: overlayDescription("error", attention.errorCount, locale) };
      badgeCount = attention.errorCount;
      badgeLabel = attention.errorCount > 99 ? "99+" : String(attention.errorCount);
    } else if (runningTotal > 0 && !focused) {
      overlay = { tone: "running", count: 0, description: overlayDescription("running", runningTotal, locale) };
    }
  }

  // 2. Progress bar projection: attention tint when badges are enabled,
  //    determinate progress (updates), or opted-in indeterminate running bar.
  let progressValue = -1;
  let progressMode: ProgressBarMode = "none";
  const hasDeterminate = attention.progressRatio !== undefined && attention.progressRatio >= 0 && attention.progressRatio < 1;
  if (prefs.taskbarBadges && waitingTotal > 0) {
    progressValue = 1;
    progressMode = "paused";
  } else if (prefs.taskbarBadges && attention.errorCount > 0) {
    progressValue = 1;
    progressMode = "error";
  } else if (hasDeterminate && (prefs.taskbarBadges || prefs.taskbarProgress)) {
    progressValue = attention.progressRatio!;
    progressMode = "normal";
  } else if (prefs.taskbarProgress && runningTotal > 0) {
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
  /** Manually trigger a single unfocused attention cue (e.g. direct Main notification). */
  requestAttentionCue(): void;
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
  let previousWaiting = 0;
  let previousErrors = 0;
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
      const nextWaiting = next.waitingCount + next.ptyWaitCount;
      const nextErrors = next.errorCount;
      const escalated = nextWaiting > previousWaiting || nextErrors > previousErrors;
      previousWaiting = nextWaiting;
      previousErrors = nextErrors;
      attention = next;
      apply();
      if (escalated) triggerCue();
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
    requestAttentionCue() {
      triggerCue();
    },
    clear() {
      stopFlash();
      attention = EMPTY_ATTENTION_SNAPSHOT;
      previousWaiting = 0;
      previousErrors = 0;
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
