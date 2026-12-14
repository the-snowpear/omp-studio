import { useEffect } from "react";
import { AppUpdateDialog } from "./AppUpdateDialog";
import { useI18n } from "./i18n";
import { activityHub } from "./notifications/activityStore";
import { getPreviewAppUpdate } from "./preview/fixtures";
import { usePreviewMode } from "./preview/PreviewContext";
import { useAppUpdate } from "./settings/appUpdate";
import { closeAppUpdateDialog, useAppUpdateDialogOpen } from "./settings/updateDialogState";

/** One dialog for the desktop window, independent of the active MDI document. */
export function AppUpdateDialogHost() {
  const open = useAppUpdateDialogOpen();
  const { preview } = usePreviewMode();
  const { resolvedLanguage } = useI18n();
  const { state, downloadAndInstall, apply, cancel, skip } = useAppUpdate();
  const available = preview || state.hasAvailableUpdate;
  useEffect(() => {
    if (open && state.hydrated && !available) closeAppUpdateDialog();
  }, [open, state.hydrated, available]);
  if (!open || !available) return null;
  const update = preview ? getPreviewAppUpdate(resolvedLanguage === "zh") : state.updateInfo;
  if (!update) return null;
  return <AppUpdateDialog update={update} preview={preview} onClose={closeAppUpdateDialog}
    onOpenComponents={() => { closeAppUpdateDialog(); activityHub.openSettings("maintenance", "office-preview"); }}
    {...(!preview && {
      components: state.components, activeComponent: state.activeComponent, progressRatio: state.progressRatio,
      isDownloading: state.downloading, isApplying: state.applying, readyToApply: state.readyToApply, allTargetsReady: state.allTargetsReady,
      receivedBytes: state.receivedBytes, totalBytes: state.totalBytes, checkError: state.checkError, downloadError: state.downloadError,
      applyError: state.applyError, cancelError: state.cancelError, applyNotice: state.applyNotice,
      onDownloadAndInstall: downloadAndInstall, onApply: apply, onCancel: cancel,
      onSkip: skip,
    })} />;
}
