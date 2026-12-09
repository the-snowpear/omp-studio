/**
 * Electron Main IPC & native Notification bindings for the unified desktop
 * notification system (Main-only; preload must never import this file).
 */

import { BrowserWindow, Notification, ipcMain, type WebContents } from "electron";

import {
  CHROME_ATTENTION_SYNC_CHANNEL,
  CHROME_NOTIFY_CHANNEL,
  CHROME_SHELL_PREFS_CHANNEL,
  CHROME_SHELL_PREFS_GET_CHANNEL,
  DEFAULT_DESKTOP_SHELL_PREFS,
  parseAttentionSnapshot,
  parseChromeNotifyInput,
  parseDesktopShellPrefsPatch,
  type DesktopAttentionSnapshot,
  type DesktopShellAction,
  type DesktopShellPrefs,
} from "./chrome-notify-shared.js";
import { desktopText } from "./desktop-language-shared.js";
import { DesktopNotificationService } from "./notification-service.js";

export {
  DesktopNotificationService,
  type DesktopNotificationServiceOptions,
  type NotificationCreateOptions,
  type NotificationLike,
} from "./notification-service.js";

export function createElectronNotificationService(options: {
  readonly isAppFocused?: () => boolean;
  readonly getFocusedSessionId?: () => string | undefined;
  readonly onActivateWindow: () => void;
  readonly onShellAction?: (action: DesktopShellAction) => void;
  readonly onAttentionCue?: () => void;
  readonly initialPrefs?: DesktopShellPrefs;
}): DesktopNotificationService {
  return new DesktopNotificationService({
    isSupported: () => Notification.isSupported(),
    createNotification: (opts) => new Notification({
      title: opts.title,
      ...(opts.body === undefined ? {} : { body: opts.body }),
      ...(opts.silent === undefined ? {} : { silent: opts.silent }),
      ...(opts.urgency === undefined ? {} : { urgency: opts.urgency }),
    }),
    isAppFocused: options.isAppFocused ?? (() => BrowserWindow.getFocusedWindow() !== null),
    ...(options.getFocusedSessionId ? { getFocusedSessionId: options.getFocusedSessionId } : {}),
    onActivateWindow: options.onActivateWindow,
    ...(options.onShellAction ? { onShellAction: options.onShellAction } : {}),
    ...(options.onAttentionCue ? { onAttentionCue: options.onAttentionCue } : {}),
    ...(options.initialPrefs ? { initialPrefs: options.initialPrefs } : {}),
  });
}

let activeNotificationService: DesktopNotificationService | undefined;

export function setActiveNotificationService(service: DesktopNotificationService | undefined): void {
  activeNotificationService = service;
}

export function registerChromeNotifyIpc(options: {
  readonly isTrustedSender: (sender: Pick<WebContents, "isDestroyed" | "getURL">) => boolean;
  readonly service?: DesktopNotificationService;
  readonly onAttentionSync?: (snapshot: DesktopAttentionSnapshot) => void;
  readonly getShellPrefs?: () => DesktopShellPrefs;
  readonly onShellPrefsPatch?: (patch: Partial<DesktopShellPrefs>) => DesktopShellPrefs;
}): () => void {
  const isTrusted = (sender: WebContents): boolean => !sender.isDestroyed() && options.isTrustedSender(sender);

  ipcMain.removeHandler(CHROME_NOTIFY_CHANNEL);
  ipcMain.handle(CHROME_NOTIFY_CHANNEL, (event, payload: unknown) => {
    if (!isTrusted(event.sender)) return false;
    const input = parseChromeNotifyInput(payload);
    if (input === undefined) return false;
    const target = options.service ?? activeNotificationService;
    if (target) return target.notify(input);
    if (!Notification.isSupported()) return false;
    new Notification({
      title: input.title,
      ...(input.body === undefined ? {} : { body: input.body }),
      ...(input.silent === undefined ? {} : { silent: input.silent }),
    }).show();
    return true;
  });

  ipcMain.removeHandler(CHROME_ATTENTION_SYNC_CHANNEL);
  ipcMain.handle(CHROME_ATTENTION_SYNC_CHANNEL, (event, payload: unknown) => {
    if (!isTrusted(event.sender)) return;
    const snapshot = parseAttentionSnapshot(payload);
    if (snapshot !== undefined) options.onAttentionSync?.(snapshot);
  });

  ipcMain.removeHandler(CHROME_SHELL_PREFS_CHANNEL);
  ipcMain.handle(CHROME_SHELL_PREFS_CHANNEL, (event, payload: unknown) => {
    const current = options.getShellPrefs?.() ?? DEFAULT_DESKTOP_SHELL_PREFS;
    if (!isTrusted(event.sender)) return current;
    const patch = parseDesktopShellPrefsPatch(payload);
    if (patch === undefined) return current;
    return options.onShellPrefsPatch?.(patch) ?? { ...current, ...patch };
  });

  ipcMain.removeHandler(CHROME_SHELL_PREFS_GET_CHANNEL);
  ipcMain.handle(CHROME_SHELL_PREFS_GET_CHANNEL, (event) => {
    if (!isTrusted(event.sender)) return DEFAULT_DESKTOP_SHELL_PREFS;
    return options.getShellPrefs?.() ?? DEFAULT_DESKTOP_SHELL_PREFS;
  });

  return () => {
    ipcMain.removeHandler(CHROME_NOTIFY_CHANNEL);
    ipcMain.removeHandler(CHROME_ATTENTION_SYNC_CHANNEL);
    ipcMain.removeHandler(CHROME_SHELL_PREFS_CHANNEL);
    ipcMain.removeHandler(CHROME_SHELL_PREFS_GET_CHANNEL);
  };
}

/** Native PTY input demand reaches Main through the authenticated shared Host. */
export function notifyPtyInputWait(wait: {
  readonly command: string;
  readonly waiting: boolean;
  readonly notify: boolean;
  readonly sessionId?: string;
  readonly toolCallId?: string;
}): void {
  if (activeNotificationService) {
    activeNotificationService.notifyPtyInputWait(wait);
    return;
  }
  if (!wait.waiting || !wait.notify || BrowserWindow.getFocusedWindow() || !Notification.isSupported()) return;
  new Notification({ title: desktopText("终端等待输入", "Terminal is waiting for input"), body: wait.command }).show();
}
