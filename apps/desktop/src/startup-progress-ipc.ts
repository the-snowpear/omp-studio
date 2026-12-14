import { STARTUP_CHANNELS, type StartupSnapshot } from "./startup-progress-shared.js";

interface WindowContents {
  getURL(): string;
  isDestroyed(): boolean;
  isCrashed(): boolean;
  send(channel: string, snapshot: StartupSnapshot): void;
}

export function registerStartupProgressIpc({ ipcMain, windowContents, current, trustedUrl }: {
  ipcMain: {
    handle(channel: string, listener: (event: { sender: WindowContents }) => StartupSnapshot | null): void;
    removeHandler(channel: string): void;
  };
  windowContents: WindowContents;
  current(): StartupSnapshot;
  trustedUrl(url: string): boolean;
}) {
  let disposed = false;
  const available = () => !disposed && !windowContents.isDestroyed() && !windowContents.isCrashed()
    && trustedUrl(windowContents.getURL());
  ipcMain.handle(STARTUP_CHANNELS.snapshot, ({ sender }) => sender === windowContents && available() ? current() : null);
  return {
    push(snapshot: StartupSnapshot) {
      if (!available()) return;
      try { windowContents.send(STARTUP_CHANNELS.changed, snapshot); }
      catch { /* Navigation raced delivery. The next document reads current(). */ }
    },
    dispose() {
      disposed = true;
      ipcMain.removeHandler(STARTUP_CHANNELS.snapshot);
    },
  };
}
