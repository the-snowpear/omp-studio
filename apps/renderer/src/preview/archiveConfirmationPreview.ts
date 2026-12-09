import { useSyncExternalStore } from "react";
import { clearArchiveConfirmationSuppression } from "../settings/archiveConfirmation";

// Only this preview preference is shared across Settings and conversation shells.
// It does not write appSettings or affect real archive confirmations.
let confirmBeforeArchive = true;
const listeners = new Set<() => void>();

export function getPreviewArchiveConfirmation(): boolean {
  return confirmBeforeArchive;
}

export function setPreviewArchiveConfirmation(enabled: boolean): void {
  confirmBeforeArchive = enabled;
  clearArchiveConfirmationSuppression("preview");
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function usePreviewArchiveConfirmation(): boolean {
  return useSyncExternalStore(subscribe, getPreviewArchiveConfirmation, getPreviewArchiveConfirmation);
}
