import { DEFAULT_APP_SETTINGS, type AppSettings } from "../settings/appSettings";
import { clearArchiveConfirmationSuppression } from "../settings/archiveConfirmation";

type SidebarSettings = Pick<AppSettings, "confirmBeforeArchive" | "completionRetention">;

// Shared by Settings and the preview workspace, never persisted or sent to the Host.
export const DEFAULT_PREVIEW_SIDEBAR_SETTINGS: SidebarSettings = {
  confirmBeforeArchive: DEFAULT_APP_SETTINGS.confirmBeforeArchive,
  completionRetention: DEFAULT_APP_SETTINGS.completionRetention,
};
let current = DEFAULT_PREVIEW_SIDEBAR_SETTINGS;
const listeners = new Set<() => void>();

export function getPreviewSidebarSettings() {
  return current;
}

export function updatePreviewSidebarSettings({ confirmBeforeArchive, completionRetention }: Partial<SidebarSettings>) {
  if (confirmBeforeArchive === undefined && completionRetention === undefined) return;
  if (confirmBeforeArchive !== undefined) clearArchiveConfirmationSuppression("preview");
  current = {
    confirmBeforeArchive: confirmBeforeArchive ?? current.confirmBeforeArchive,
    completionRetention: completionRetention ?? current.completionRetention,
  };
  for (const listener of listeners) listener();
}

export function subscribePreviewSidebarSettings(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
