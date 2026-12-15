import { CHROME_UPDATES_CHANNELS as C, type UpdateCheckResult } from "./chrome-updates-shared.js";
import type { ChromeUpdatesIpcOptions } from "./chrome-updates.js";
import type { ReadyUpdateVersions, UpdateCoordinator } from "./update-coordinator.js";
import { desktopText } from "./desktop-language-shared.js";

export function registerUnifiedUpdatesIpc(options: Pick<ChromeUpdatesIpcOptions, "ipcMain" | "isTrustedSender">, coordinator: UpdateCoordinator, initialized: Promise<void>): () => void {
  const channels = [C.snapshot, C.prepare, C.check, C.apply, C.cancel, C.rollback, C.startApp, C.startRuntime];
  for (const channel of channels) options.ipcMain.removeHandler(channel);
  const bind = (channel: string, action: (value: unknown) => unknown) => options.ipcMain.handle(channel, (event, value) => {
    if (event.sender.isDestroyed() || !options.isTrustedSender(event.sender)) throw new Error("Untrusted sender");
    // The window starts in parallel with journal recovery. Never expose a provisional
    // idle snapshot or accept preparation before checking persisted rollback intent.
    return initialized.then(() => action(value));
  });
  bind(C.snapshot, () => coordinator.state);
  bind(C.prepare, (value) => {
    if (value !== "app" && value !== "runtime" && value !== "all") throw new Error("Invalid update target");
    return coordinator.startPrepare(value);
  });
  bind(C.check, async (): Promise<UpdateCheckResult> => {
    const s = await coordinator.check();
    return {
      checkedAt: new Date().toISOString(),
      app: { currentVersion: s.app.currentVersion, plan: s.app.version ? "full" : "none", version: s.app.version, reason: "restart-update", sizeBytes: s.app.totalBytes, releaseNotesUrl: s.releaseNotesUrl },
      runtime: { plan: s.runtime.version ? s.runtime.blockedReason ? "blocked" : "available" : "none", runtimeVersion: s.runtime.version, sizeBytes: s.runtime.totalBytes, ...(s.runtime.blockedReason ? { reason: s.runtime.blockedReason } : {}) },
      ...(s.error ? { error: s.error } : {}),
    };
  });
  bind(C.apply, value => coordinator.apply(value as ReadyUpdateVersions));
  bind(C.rollback, () => coordinator.rollbackDesktop());
  // Retired online endpoints must not run a second independent updater.
  bind(C.startApp, () => ({ ok: false, message: desktopText("请使用统一更新入口", "Use the unified update entrypoint") }));
  bind(C.startRuntime, () => ({ ok: false, message: desktopText("请使用统一更新入口", "Use the unified update entrypoint") }));
  bind(C.cancel, () => coordinator.cancel());
  return () => { for (const channel of channels) options.ipcMain.removeHandler(channel); };
}
