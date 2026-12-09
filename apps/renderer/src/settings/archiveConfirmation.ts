/** Shared by every conversation in this renderer; never persisted or sent to Host. */
export type ArchiveConfirmationScope = "real" | "preview";

const suppressedUntil: Record<ArchiveConfirmationScope, number> = { real: 0, preview: 0 };
const SUPPRESSION_MS = 5 * 60 * 1000;

export function shouldConfirmArchive(enabled: boolean, scope: ArchiveConfirmationScope): boolean {
  return enabled && Date.now() >= suppressedUntil[scope];
}

/** Called only by an explicit, checked confirmation, not by subsequent archives. */
export function suppressArchiveConfirmation(scope: ArchiveConfirmationScope): void {
  suppressedUntil[scope] = Date.now() + SUPPRESSION_MS;
}

export function clearArchiveConfirmationSuppression(scope: ArchiveConfirmationScope): void {
  suppressedUntil[scope] = 0;
}
