/**
 * Pure, Electron-free desktop notification policy engine.
 *
 * All notification entrypoints (Renderer IPC, PTY wait, managed browser
 * downloads, first hide-to-tray, repeat quit hint) route through this service
 * for unified DND, focus policy, bounded deduplication, storm cooldown,
 * click-to-focus deep linking, and Renderer inbox mirroring.
 */

import {
  DEFAULT_DESKTOP_SHELL_PREFS,
  type ChromeNotifyInput,
  type DesktopNotificationKind,
  type DesktopNotificationTarget,
  type DesktopShellAction,
  type DesktopShellPrefs,
} from "./chrome-notify-shared.js";
import { desktopText } from "./desktop-language-shared.js";

export interface NotificationLike {
  on?(event: "click" | "close", listener: () => void): void;
  once?(event: "click" | "close", listener: () => void): void;
  show(): void;
  close?(): void;
}

export interface NotificationCreateOptions {
  readonly title: string;
  readonly body?: string;
  readonly silent?: boolean;
  readonly urgency?: "normal" | "critical" | "low";
}

export interface DesktopNotificationServiceOptions {
  readonly isSupported: () => boolean;
  readonly createNotification: (options: NotificationCreateOptions) => NotificationLike;
  readonly isAppFocused: () => boolean;
  readonly getFocusedSessionId?: () => string | undefined;
  readonly onActivateWindow: () => void;
  readonly onShellAction?: (action: DesktopShellAction) => void;
  readonly onAttentionCue?: () => void;
  readonly initialPrefs?: DesktopShellPrefs;
  readonly now?: () => number;
}

const DEDUPE_TTL_MS = 60_000;
const DEDUPE_MAX_ENTRIES = 128;
const STORM_COOLDOWN_MS = 3_000;

const URGENT_KINDS = new Set<DesktopNotificationKind>(["confirm", "pty", "error"]);

export class DesktopNotificationService {
  readonly #options: DesktopNotificationServiceOptions;
  readonly #active = new Set<NotificationLike>();
  readonly #dedupe = new Map<string, number>();
  readonly #cooldown = new Map<string, number>();
  #prefs: DesktopShellPrefs;

  constructor(options: DesktopNotificationServiceOptions) {
    this.#options = options;
    this.#prefs = options.initialPrefs ?? DEFAULT_DESKTOP_SHELL_PREFS;
  }

  get prefs(): DesktopShellPrefs {
    return this.#prefs;
  }

  setPrefs(next: DesktopShellPrefs): void {
    this.#prefs = next;
  }

  clearDedupe(dedupeKey: string): void {
    this.#dedupe.delete(dedupeKey);
  }

  notify(
    input: ChromeNotifyInput,
    options: { readonly mirrorToInbox?: boolean } = {},
  ): boolean {
    const kind: DesktopNotificationKind = input.kind ?? "system";
    const now = this.#options.now?.() ?? Date.now();

    if (!input.force && input.dedupeKey !== undefined) {
      this.#pruneMap(this.#dedupe, now, DEDUPE_TTL_MS);
      const last = this.#dedupe.get(input.dedupeKey);
      if (last !== undefined && now - last < DEDUPE_TTL_MS) return false;
      this.#remember(this.#dedupe, input.dedupeKey, now);
    }

    if (options.mirrorToInbox === true) {
      this.#options.onShellAction?.({
        kind: "notification-record",
        record: {
          kind,
          title: input.title,
          ...(input.body === undefined ? {} : { body: input.body }),
          ...(input.target === undefined ? {} : { target: input.target }),
          occurredAt: new Date(now).toISOString(),
        },
      });
    }

    if (!this.#options.isSupported()) return false;

    if (!input.force) {
      if (this.#prefs.notifyDoNotDisturb && kind !== "system") return false;
      if (kind === "pty" && !this.#prefs.notifyPtyWait) return false;
      if (kind === "download" && !this.#prefs.notifyDownloads) return false;
      if (!this.#passesFocusPolicy(kind, input.activeSession)) return false;

      if (kind !== "system") {
        const stormKey = `${kind}:${input.target?.sessionId ?? "global"}`;
        this.#pruneMap(this.#cooldown, now, STORM_COOLDOWN_MS);
        const lastStorm = this.#cooldown.get(stormKey);
        if (lastStorm !== undefined && now - lastStorm < STORM_COOLDOWN_MS) return false;
        this.#remember(this.#cooldown, stormKey, now);
      }
    }

    const silent = input.silent ?? !this.#prefs.notifySound;
    const notification = this.#options.createNotification({
      title: input.title,
      ...(input.body === undefined ? {} : { body: input.body }),
      silent,
      ...(input.urgency === undefined ? {} : { urgency: input.urgency }),
    });

    this.#active.add(notification);
    const release = (): void => {
      this.#active.delete(notification);
    };
    const bind = notification.once?.bind(notification) ?? notification.on?.bind(notification);
    bind?.("close", release);
    bind?.("click", () => {
      release();
      this.#options.onActivateWindow();
      if (input.target !== undefined) {
        this.#options.onShellAction?.({ kind: "navigate", target: input.target });
      }
    });

    notification.show();
    if (URGENT_KINDS.has(kind)) {
      this.#options.onAttentionCue?.();
    }
    return true;
  }

  notifyPtyInputWait(wait: {
    readonly command: string;
    readonly waiting: boolean;
    readonly notify: boolean;
    readonly sessionId?: string;
    readonly toolCallId?: string;
  }): boolean {
    if (!wait.waiting || !wait.notify) return false;
    const focusedSessionId = this.#options.getFocusedSessionId?.();
    const activeSession = Boolean(wait.sessionId && focusedSessionId && wait.sessionId === focusedSessionId);
    const target: DesktopNotificationTarget = {
      ...(wait.sessionId ? { sessionId: wait.sessionId } : {}),
      route: "workbench",
      panel: "terminal",
      focusKind: "pty",
      ...(wait.toolCallId ? { itemKey: wait.toolCallId } : {}),
    };
    return this.notify(
      {
        kind: "pty",
        title: desktopText("终端等待输入", "Terminal is waiting for input"),
        body: wait.command,
        dedupeKey: `pty:${wait.sessionId ?? ""}:${wait.toolCallId ?? wait.command}`,
        urgency: "critical",
        activeSession,
        target,
      },
      { mirrorToInbox: true },
    );
  }

  notifyDownloadComplete(download: {
    readonly id: string;
    readonly name: string;
    readonly sessionId?: string;
  }): boolean {
    return this.notify(
      {
        kind: "download",
        title: desktopText("下载完成", "Download complete"),
        body: download.name,
        dedupeKey: `download:${download.id}`,
        activeSession: false,
        target: {
          ...(download.sessionId ? { sessionId: download.sessionId } : {}),
          route: "workbench",
          panel: "browser",
          focusKind: "download",
          itemKey: download.id,
        },
      },
      { mirrorToInbox: true },
    );
  }

  notifySystem(
    title: string,
    body: string | undefined,
    options: { readonly force?: boolean; readonly dedupeKey?: string; readonly mirrorToInbox?: boolean } = {},
  ): boolean {
    return this.notify(
      {
        kind: "system",
        title,
        ...(body === undefined ? {} : { body }),
        ...(options.force ? { force: true } : {}),
        ...(options.dedupeKey ? { dedupeKey: options.dedupeKey } : {}),
      },
      { mirrorToInbox: options.mirrorToInbox === true },
    );
  }

  dispose(): void {
    for (const item of [...this.#active]) {
      item.close?.();
    }
    this.#active.clear();
    this.#dedupe.clear();
    this.#cooldown.clear();
  }

  #passesFocusPolicy(kind: DesktopNotificationKind, activeSession: boolean | undefined): boolean {
    if (kind === "system") return true;
    if (!this.#options.isAppFocused()) return true;
    const policy = this.#prefs.notifyPolicy;
    if (policy === "always") return true;
    if (policy === "unfocused") return false;
    // "smart": never pop an OS toast for the session the user is actively looking at;
    // when focused elsewhere, only raise OS notifications for urgent interrupts.
    if (activeSession === true) return false;
    return URGENT_KINDS.has(kind);
  }

  #pruneMap(map: Map<string, number>, now: number, ttlMs: number): void {
    for (const [key, timestamp] of map) {
      if (now - timestamp >= ttlMs) map.delete(key);
    }
  }

  #remember(map: Map<string, number>, key: string, timestamp: number): void {
    map.delete(key);
    map.set(key, timestamp);
    while (map.size > DEDUPE_MAX_ENTRIES) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }
}
