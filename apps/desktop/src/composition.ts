/**
 * Application-level composition for the OMP Studio Desktop shell.
 *
 * Pure orchestration: no Electron imports. Every OS/Electron seam
 * (single-instance lock, quit hooks, window creation, Host factory) is
 * injected through `DesktopApplicationDeps`, so the lifecycle is fully
 * testable with fakes.
 *
 * Lifecycle rules (FRONTEND_INTEGRATION.md §9.2):
 * - A second instance must never become a second owner: without the
 *   single-instance lock the app quits immediately.
 * - Closing the window hides it to the OS tray (when the tray seam is
 *   available); the tray quit path confirms first while sessions are busy.
 * - Host startup failure fails closed: the window still opens in read-only
 *   environment state and pending renderer requests receive `unavailable`.
 * - Renderer reload never touches the Host composition; only app quit runs
 *   `shutdown()` (client-session close, Host shutdown, authority release).
 * - macOS: closing the last window keeps the app in the Dock, Dock activation
 *   shows it again, and a logout or power-off quits with a bounded Host
 *   shutdown instead of deferring — deferring `before-quit` there would
 *   cancel the user's logout.
 */

import { createDeferredClientTransport } from "./deferred-transport.js";
import type {
  DesktopApplication,
  DesktopApplicationDeps,
  DesktopHostComposition,
  DesktopRuntimeStatus,
  DesktopTray,
  DesktopWindow,
} from "./types.js";

export function acquireDesktopInstanceLock(
  deps: Pick<DesktopApplicationDeps, "requestSingleInstanceLock" | "singleInstanceRetry" | "argv">,
  isQuitting = () => false,
): boolean | Promise<boolean> {
  if (deps.requestSingleInstanceLock()) return true;
  if (!deps.singleInstanceRetry && !(deps.argv ?? process.argv).includes("--omp-restarted")) return false;
  return retry();

  async function retry(): Promise<boolean> {
    const { attempts, delayMs } = deps.singleInstanceRetry ?? { attempts: 10, delayMs: 200 };
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs));
      if (isQuitting()) return false;
      if (deps.requestSingleInstanceLock()) return true;
    }
    return false;
  }
}

export function createDesktopApplication(deps: DesktopApplicationDeps): DesktopApplication {
  let host: DesktopHostComposition | null = null;
  let creatingHost: Promise<DesktopHostComposition> | null = null;
  const connection = createDeferredClientTransport();
  let mainWindow: DesktopWindow | null = null;
  let tray: DesktopTray | null = null;
  let runtimeStatus: DesktopRuntimeStatus = "read-only";
  let quitting = false;
  let quitConfirmInFlight = false;
  let closeCheck: Promise<boolean> | undefined;
  let exitTapAt: number | undefined;
  let started = false;
  let acquiredLock = false;
  let systemShutdown = false;
  let shuttingDown: Promise<void> | null = null;
  let exited = false;
  const darwin = deps.platform === "darwin";

  const log = (message: string): void => {
    deps.log?.(message);
  };

  // A second instance must not become a second owner: show the existing
  // window instead. (The requesting instance has already quit.)
  deps.onSecondInstance(() => {
    log("second instance detected; showing existing window");
    mainWindow?.show();
  });

  // macOS Dock click or reopen: the window was only hidden.
  deps.onActivate?.(() => {
    mainWindow?.show();
  });

  // The OS is logging out or powering off: ask it to wait, shut down within a
  // bound, and let the resulting before-quit through.
  deps.onSystemShutdown?.((event) => {
    systemShutdown = true;
    event.preventDefault();
    log("system shutdown; quitting with a bounded Host shutdown");
    void quit({ deadlineMs: deps.systemShutdownTimeoutMs ?? 5_000 });
  });

  // Defer every quit until the graceful Host shutdown completed; the
  // re-entrant `quit()` below then proceeds without preventing again.
  deps.onBeforeQuit((event) => {
    if (quitting) return;
    if (systemShutdown) {
      void quit({ deadlineMs: deps.systemShutdownTimeoutMs ?? 5_000 });
      return;
    }
    event.preventDefault();
    void quit();
  });

  // Windows shell with tray: closing the window hides it to the tray, so
  // this fires only on the real quit path (Host shutdown happens through
  // the before-quit path above). Without a tray the close still destroys
  // the window and this remains the quit safety net.
  deps.onAllWindowsClosed(() => {
    // macOS apps stay in the Dock without windows; quit() owns the real exit.
    if (darwin) return;
    deps.quit();
  });

  async function shutdownHost(): Promise<void> {
    let current = host;
    if (current === null && creatingHost !== null) {
      try { current = await creatingHost; } catch { return; }
    }
    host = null;
    if (current === null) return;
    try {
      await current.shutdown();
    } catch (error) {
      log(`host shutdown failed: ${String(error)}`);
    }
  }

  async function startHost(): Promise<void> {
    try {
      creatingHost = deps.hostFactory.create();
      const created = await creatingHost;
      if (quitting) return; // shutdownHost owns the late composition.
      host = created;
      runtimeStatus = created.status;
      connection.bind(created.transport);
    } catch (error) {
      connection.cancel();
      log(`host composition failed; window is read-only: ${String(error)}`);
    }
  }

  async function quit(options: { readonly deadlineMs?: number; readonly schedulesConfirmed?: boolean; readonly exitConfirmed?: boolean } = {}): Promise<void> {
    const scheduledPromptsCount = host?.scheduledPromptsCount?.() ?? 0;
    if (!quitting && options.deadlineMs === undefined && (deps.confirmBeforeQuit || host?.confirmClose || host?.inputPreferences || scheduledPromptsCount > 0)) {
      const check = closeCheck ??= (async () => {
        if (!options.exitConfirmed && host?.inputPreferences) {
          let mode: "off" | "double" | "confirm" = "off";
          try { mode = (await host.inputPreferences())?.["input.confirmExit"] ?? "off"; }
          catch (error) { log(`input preferences read failed on quit: ${String(error)}`); }
          if (mode === "double") {
            const now = Date.now();
            if (exitTapAt === undefined || now - exitTapAt >= 500) {
              exitTapAt = now;
              deps.showRepeatExitHint?.();
              return false;
            }
            exitTapAt = undefined;
          }
          const busyPromptPending = !options.schedulesConfirmed && scheduledPromptsCount > 0 && Boolean(deps.confirmQuitWhileBusy);
          if (mode === "confirm" && !busyPromptPending && deps.confirmInputExit && !(await deps.confirmInputExit())) return false;
        }
        if (!options.schedulesConfirmed && scheduledPromptsCount > 0 && deps.confirmQuitWhileBusy &&
          !(await deps.confirmQuitWhileBusy({ busy: host?.isBusy() === true, scheduledPromptsCount }))) return false;
        if (deps.confirmBeforeQuit && !(await deps.confirmBeforeQuit())) return false;
        try { return await (host?.confirmClose?.() ?? true); }
        catch (error) {
          // Native close hooks are fail-open on errors and timeouts; file-save
          // confirmation above keeps its existing refusal/error semantics.
          log(`native close confirmation failed: ${String(error)}`);
          return true;
        }
      })();
      let allowed: boolean;
      try { allowed = await check; }
      finally { if (closeCheck === check) closeCheck = undefined; }
      // A forced system shutdown may have taken over while the reversible
      // check was awaiting a dialog. Its late result no longer owns the exit.
      if (!allowed || quitting) return;
    }
    if (quitting) {
      // A logout or power-off during an unbounded quit (⌘Q, tray) still
      // needs its bound: the OS was already asked to wait for us.
      if (options.deadlineMs === undefined || shuttingDown === null) return;
    } else {
      quitting = true;
      connection.cancel();
      // Release the tray icon and stop serving renderer calls before closing
      // the client session.
      tray?.dispose?.();
      tray = null;
      mainWindow?.dispose?.();
      shuttingDown = (async () => {
        try { await deps.beforeShutdown?.(); } finally { await shutdownHost(); }
      })();
    }
    const shutdown = shuttingDown;
    try {
      if (options.deadlineMs === undefined) await shutdown;
      else {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const deadline = new Promise<void>((resolve) => { timer = setTimeout(resolve, options.deadlineMs); });
        try { await Promise.race([shutdown.catch(() => undefined), deadline]); } finally { clearTimeout(timer); }
      }
    } finally {
      if (!exited) {
        exited = true;
        deps.quit();
      }
    }
  }

  // Tray-initiated quit: while any session is streaming, confirm first —
  // quitting aborts the output. Other quit paths (before-quit from OS
  // shutdown or update installs) never block on a dialog.
  function requestQuit(): void {
    if (quitting || quitConfirmInFlight) return;
    const busy = host?.isBusy() === true;
    const scheduledPromptsCount = host?.scheduledPromptsCount?.() ?? 0;
    if (!busy && scheduledPromptsCount === 0) {
      void quit();
      return;
    }
    quitConfirmInFlight = true;
    void Promise.resolve(deps.confirmQuitWhileBusy ? deps.confirmQuitWhileBusy({ busy, scheduledPromptsCount }) : true)
      .then((confirmed) => {
        if (confirmed) void quit({ schedulesConfirmed: true, exitConfirmed: true });
      })
      .finally(() => {
        quitConfirmInFlight = false;
      });
  }

  return {
    get runtimeStatus(): DesktopRuntimeStatus {
      return runtimeStatus;
    },

    get acquiredLock(): boolean {
      return acquiredLock;
    },

    async start(): Promise<void> {
      if (started || quitting) return;
      started = true;

      const lock = acquireDesktopInstanceLock(deps, () => quitting);
      const hasLock = typeof lock === "boolean" ? lock : await lock;
      if (quitting) return;
      if (!hasLock) {
        log("another instance holds the single-instance lock; quitting");
        deps.quit();
        return;
      }
      acquiredLock = true;
      deps.onSingleInstanceAcquired?.();

      if (quitting) return;
      const hostSettled = startHost();
      const createdWindow = await deps.createWindow({
        transport: connection.transport,
        isQuitting: () => quitting,
      });
      if (quitting) {
        createdWindow.dispose?.();
        createdWindow.close();
        await hostSettled;
        return;
      }
      mainWindow = createdWindow;

      // The tray owns close-to-tray; when it is unavailable the window
      // close keeps the legacy destroy-and-quit behavior.
      try {
        tray = deps.createTray?.({
          openWindow: () => mainWindow?.show(),
          requestQuit,
        }) ?? null;
      } catch (error) {
        log(`tray unavailable; window close keeps quit behavior: ${String(error)}`);
        tray = null;
      }
      await hostSettled;
    },

    quit: () => quit(),
    requestQuit,
  };
}
