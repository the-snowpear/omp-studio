/**
 * Root-level desktop chrome bridge for notifications, taskbar, and tray actions.
 *
 * Mounted once in `App.tsx`:
 * - Syncs persisted desktop shell preferences to Main on startup.
 * - Subscribes to Main-initiated shell actions (notification clicks, tray quick
 *   jumps, tray DND toggle, Main-originated PTY/download notification records).
 * - Projects active app/runtime update download progress into `activityHub` so
 *   both the OS taskbar progress bar and in-app Activity Center reflect it.
 */

import { useEffect, useRef, useState } from "react";
import { ToastHost } from "../ToastHost";
import { usePreviewMode } from "../preview/PreviewContext";
import { usePreviewUpdate, dismissPreviewUpdateToast } from "../preview/updatePreview";
import { notifyUpdateReady } from "../settings/desktopNotice";
import { isAppUpdateDialogOpen } from "../settings/updateDialogState";
import {
  desktopShellPrefsFromSettings,
  getAppSettings,
  getDesktopShellPrefsRevision,
  syncDesktopShellPrefs,
  updateAppSettings,
  useAppSettings,
} from "../settings/appSettings";
import { syncDesktopChromeTheme } from "../themeChromeSync";
import { connectAppUpdateStream, useAppUpdate } from "../settings/appUpdate";
import { activityHub, projectUpdateActivity, updateReadyTitle } from "./activityStore";
import { useI18n } from "../i18n";

export function DesktopShellBridge() {
  const { t } = useI18n();
  const { settings } = useAppSettings();
  const { preview } = usePreviewMode();
  const { state } = useAppUpdate();
  const demo = usePreviewUpdate();
  const baseline = useRef<{ unified: boolean; ready: boolean; key: string | null } | null>(null);
  const notified = useRef(new Set<string>());
  const [toast, setToast] = useState<{ targetKey: string; version: string | undefined } | null>(null);

  useEffect(() => {
    syncDesktopChromeTheme(settings.theme);
  }, [settings.theme]);

  useEffect(() => {
    let cancelled = false;
    const chrome = globalThis.ompStudioChrome;
    const revisionBeforeFetch = getDesktopShellPrefsRevision();
    if (typeof chrome?.getShellPrefs === "function") {
      // Main's `shell-prefs.json` is authoritative for desktop shell preferences
      // (tray DND toggles and pre-mount close-to-tray behavior persist there).
      void chrome.getShellPrefs().then((prefs) => {
        if (cancelled || !prefs || getDesktopShellPrefsRevision() !== revisionBeforeFetch) return;
        updateAppSettings(prefs, { syncDesktop: false });
      }).catch(() => undefined);
    } else {
      syncDesktopShellPrefs(desktopShellPrefsFromSettings(getAppSettings()));
    }
    const off = chrome?.onShellAction?.((action) => {
      if (action.kind === "toggle-dnd") {
        updateAppSettings({ notifyDoNotDisturb: action.enabled }, { syncDesktop: false });
        return;
      }
      activityHub.handleDesktopAction(action);
    });
    return () => {
      cancelled = true;
      off?.();
    };
  }, []);

  useEffect(() => preview ? undefined : connectAppUpdateStream(), [preview]);

  useEffect(() => {
    window.addEventListener("storage", activityHub.syncServiceDismissals);
    // Other windows can dismiss failures while this client is still connecting.
    activityHub.syncServiceDismissals();
    return () => window.removeEventListener("storage", activityHub.syncServiceDismissals);
  }, []);

  useEffect(() => {
    activityHub.setUpdateProgress(preview ? null : projectUpdateActivity(state, t));
  }, [preview, state, t]);

  useEffect(() => {
    if (preview) { baseline.current = null; setToast(null); return; }
    if (!state.hydrated) return;
    const { unified, allTargetsReady: ready, rollbackReady, targetKey } = state;
    const last = baseline.current;
    baseline.current = { unified, ready, key: targetKey };
    if (!ready || rollbackReady || !targetKey || state.checkError || state.downloadError || state.applyError) return;
    // A persisted transaction is an entry point, not a new notification.
    if (!last || unified !== last.unified) { notified.current.add(targetKey); return; }
    if ((last.ready && last.key === targetKey) || notified.current.has(targetKey)) return;
    notified.current.add(targetKey);
    if (isAppUpdateDialogOpen()) return;
    const version = state.hasDualComponents ? undefined : state.updateInfo?.version;
    const foreground = document.visibilityState === "visible" && document.hasFocus();
    notifyUpdateReady({ targetKey, version, background: !foreground, title: updateReadyTitle(version, t), body: t("appUpdate.readyNotificationBody") });
    if (foreground) setToast({ targetKey, version });
  }, [preview, state, t]);

  const visibleToast = preview ? demo.toast : toast;
  return visibleToast ? <ToastHost message={updateReadyTitle(preview ? undefined : toast?.version, t)} icon="update"
    onDismiss={preview ? dismissPreviewUpdateToast : () => setToast(null)}
    action={{ label: t("appUpdate.viewUpdate"), onClick: () => activityHub.navigate({ focusKind: "app-update", itemKey: visibleToast.targetKey }) }} /> : null;
}
