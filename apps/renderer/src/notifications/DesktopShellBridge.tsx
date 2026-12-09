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

import { useEffect } from "react";
import {
  desktopShellPrefsFromSettings,
  getAppSettings,
  getDesktopShellPrefsRevision,
  syncDesktopShellPrefs,
  updateAppSettings,
} from "../settings/appSettings";
import { useAppUpdate } from "../settings/appUpdate";
import { activityHub } from "./activityStore";
import { useI18n } from "../i18n";

export function DesktopShellBridge(): null {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const appUpdate = useAppUpdate();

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

  useEffect(() => {
    const { downloading, applying, receivedBytes, totalBytes, updateInfo } = appUpdate.state;
    if (downloading || applying) {
      const ratio = downloading && totalBytes && totalBytes > 0 && receivedBytes !== undefined
        ? Math.max(0, Math.min(0.99, receivedBytes / totalBytes))
        : undefined;
      const version = updateInfo?.version ? ` v${updateInfo.version}` : "";
      activityHub.setUpdateProgress({
        label: applying
          ? (zh ? `正在应用更新${version}` : `Applying update${version}`)
          : (zh ? `正在下载更新${version}` : `Downloading update${version}`),
        phase: applying ? "applying" : "downloading",
        ...(ratio === undefined ? {} : { ratio }),
      });
      return;
    }
    activityHub.setUpdateProgress(null);
  }, [appUpdate.state.downloading, appUpdate.state.applying, appUpdate.state.receivedBytes, appUpdate.state.totalBytes, appUpdate.state.updateInfo?.version, zh]);

  return null;
}
