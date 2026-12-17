/**
 * Shared application-level contracts for the OMP Studio Desktop shell
 * (FRONTEND_INTEGRATION.md §9.2).
 *
 * Pure contracts: type-only imports only, no Electron and no Node runtime
 * imports, so this module is safe to import from headless tests.
 *
 * Ownership:
 * - src/main.ts / src/composition.ts / src/security.ts consume these.
 * - src/host-composition.ts / src/host-factory.ts (Host composition) and
 *   src/ipc.ts / src/preload.ts (IPC layer) implement them.
 *
 * The public surface carries only public facts — opaque identities, coarse
 * availability status and the renderer-facing transport. It never exposes
 * Bridge tokens, private endpoints, PIDs, process handles or
 * session/workspace paths (FRONTEND_INTEGRATION.md §8, §9.2).
 */

import type { ClientTransport } from "@omp-studio/client-contract";
import type { WorkspaceRegistry } from "@omp-studio/studio-host";
import type { DesktopAttentionSnapshot, DesktopShellPrefs } from "./chrome-notify-shared.js";

/** Public Host availability as surfaced to the window (no secrets). */
export type DesktopRuntimeStatus = "ready" | "read-only";

/**
 * Host-side composition produced by the injected Host factory.
 *
 * `status` is `"ready"` only when Host and Runtime are fully up; while
 * Runtime prepares, the same facade serves Host reads with connecting truth.
 * `shutdown()` performs the graceful close sequence: renderer
 * client-session close first, then Host shutdown and authority release —
 * it is invoked only on app quit, never on renderer reload.
 */
export interface DesktopHostComposition {
  readonly authority?: import("@omp-studio/client-contract").PublicAuthorityIdentity;
  openView?(): Promise<ClientTransport>;
  /** Facade session serving the renderer's client identity. */
  readonly facade: ClientTransport & { readonly hasPendingCommands: boolean };
  /** Renderer-facing transport the IPC layer serves calls from. */
  readonly transport: ClientTransport;
  readonly status: DesktopRuntimeStatus;
  /** Main-only startup terminal barrier (success or unavailable), for update trials. */
  whenRuntimeReady?(): Promise<void>;
  /** Re-bind to the same Host session without stopping the Runtime. */
  reload(): Promise<DesktopHostComposition>;
  /**
   * Rebind the Host to a new workspace cwd and rebuild the facade's runtime
   * access from the returned session bundle. Callers may keep a workspace
   * read-only when no resident Worker exists. No-op when the runtime session
   * port has no `rebind` seam.
   */
  rebindWorkspace(
    workspace: { workspaceId: string; cwd: string } | undefined,
    options?: { readonly launchIfMissing?: boolean },
  ): Promise<void>;
  /** Main-only reversible native extension gate; never used by forced teardown. */
  confirmClose?(): Promise<boolean>;
  inputPreferences?(): Promise<import("@omp-studio/studio-protocol").InputPreferences | undefined>;
  /** Graceful close: client-session close, Host shutdown, authority release. */
  shutdown(): Promise<void>;
  /**
   * True while any resident session is streaming/compacting. Main-only
   * gate for the tray quit confirmation; never surfaced to the renderer.
   */
  /** Called synchronously when an authenticated writer loses control. */
  pausePendingSubmissions?(): void;
  isBusy(): boolean;
  /** Informational live-snapshot total; pending schedules never make isBusy true. */
  scheduledPromptsCount?(): number;
  /** Main-only maintenance; absent when managed installation is unavailable. */
  rollbackRuntime?(): Promise<void>;
  pruneRuntimes?(): Promise<void>;
  /**
   * Sweep a workspace's session records (active and archived) by cwd. Main-only
   * helper for `workspace.remove` with `deleteSessions`; absent when the Host
   * has no session cleanup wired.
   */
  deleteWorkspaceSessions?(cwd: string, retainForWorkspace?: string): Promise<{ readonly deleted: number; readonly warnings: number }>;
  moveWorkspace?(registry: WorkspaceRegistry, workspaceId: string, destination: string): Promise<void>;
  updateRestartBlocker?(): string | undefined;
  prepareUpdateRestart?(onShutdownStarted?: () => void): Promise<void>;
}

/** Injectable factory that brings the Host composition up (or fails closed). */
export interface DesktopHostFactory {
  create(): Promise<DesktopHostComposition>;
}

/** Context handed to the window factory for one Renderer window. */
export interface DesktopWindowContext {
  /** Waits for Host creation and serves unavailable if it fails. */
  readonly transport: ClientTransport;
  /**
   * True once a real quit started. The window factory uses it to let close
   * events pass during shutdown while intercepting them otherwise
   * (close-to-tray).
   */
  readonly isQuitting: () => boolean;
}

/** Window handle the application tracks for show/focus/second-instance handling. */
export interface DesktopWindow {
  /** Bring the window to the front: show if hidden, restore if minimized, focus. */
  show(): void;
  focus(): void;
  close(): void;
  /**
   * Optional release of per-window resources (e.g. IPC handler removal)
   * before Host shutdown on app quit. Must be safe to call when already
   * released.
   */
  dispose?(): void;
}

export type DesktopWindowFactory = (context: DesktopWindowContext) => Promise<DesktopWindow>;

/** Tray handle the application owns alongside the main window. */
export interface DesktopTray {
  /** Update tray menu and tooltip copy when the active UI language changes. */
  setLocale?(locale: string): void;
  /** Update live tray tooltip, icon badge, and active session shortcuts. */
  setAttention?(attention: DesktopAttentionSnapshot): void;
  /** Update tray preferences (e.g. DND checkbox, session list visibility). */
  setPrefs?(prefs: DesktopShellPrefs): void;
  /**
   * Best-effort one-time notification for the first close-to-tray hide.
   * Optional because non-Windows trays cannot show a balloon.
   */
  notifyHiddenToTray?(): void;
  /** Release the tray icon; safe to call when already released. */
  dispose?(): void;
}

/**
 * Electron window surface the `DesktopWindowFactory` implementation
 * consumes beyond the secure-window base: the minimize/restore/show/
 * focus/close handle methods used for second-instance and tray handling.
 * Structural (no Electron import) so the factory stays testable with fakes.
 */
export interface DesktopWindowSurface {
  isMinimized(): boolean;
  isVisible(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
  close(): void;
}

/** Lifecycle handle returned by `createDesktopApplication`. */
export interface DesktopApplication {
  readonly runtimeStatus: DesktopRuntimeStatus;
  /** True once this process acquired the single-instance lock during `start()`. */
  readonly acquiredLock?: boolean;
  /** Single-instance check, Host start (fail closed), first window. */
  start(): Promise<void>;
  /**
   * Graceful shutdown: host shutdown first, then app quit. Idempotent;
   * renderer reload never routes through this.
   */
  quit(): Promise<void>;
  /** User-initiated quit (tray, ⌘Q): confirms first while a session is busy. */
  requestQuit(): void;
}

/**
 * All Electron/OS coupling injected by src/main.ts; src/composition.ts is
 * pure orchestration and testable with fakes.
 */
export interface DesktopApplicationDeps {
  /** Flush desktop-owned streams before stopping the Host and exiting. */
  readonly beforeShutdown?: () => Promise<void>;
  readonly hostFactory: DesktopHostFactory;
  readonly createWindow: DesktopWindowFactory;
  /** true when this instance holds the single-instance lock. */
  readonly requestSingleInstanceLock: () => boolean;
  /** Invoked once this instance acquires the single-instance lock, before Host startup. */
  readonly onSingleInstanceAcquired?: () => void;
  /** Retry configuration when restarting (e.g. on --omp-restarted) */
  readonly singleInstanceRetry?: { readonly attempts: number; readonly delayMs: number } | undefined;
  /** Optional argv override for testing single-instance restart flags. */
  readonly argv?: readonly string[] | undefined;
  /** Fired when a second instance tried to start; focus the existing window. */
  readonly onSecondInstance: (listener: () => void) => void;
  /** Fired before quit; `preventDefault` defers the quit. */
  readonly onBeforeQuit: (listener: (event: { preventDefault(): void }) => void) => void;
  /** Fired when every window closed (Windows: quit the app; macOS: stay in the Dock). */
  readonly onAllWindowsClosed: (listener: () => void) => void;
  /** Defaults to Windows behaviour; "darwin" keeps the app alive without windows. */
  readonly platform?: NodeJS.Platform;
  /** macOS Dock click / app reopen. */
  readonly onActivate?: (listener: () => void) => void;
  /**
   * macOS logout, restart or power off. `preventDefault` asks the OS to wait
   * while the app shuts down within {@link systemShutdownTimeoutMs}.
   */
  readonly onSystemShutdown?: (listener: (event: { preventDefault(): void }) => void) => void;
  /** Bound on the graceful shutdown once the OS is powering off; default 5 s. */
  readonly systemShutdownTimeoutMs?: number;
  /**
   * Optional OS tray seam. Returns undefined when the tray is unavailable —
   * closing the window then keeps the legacy behavior (quit the app).
   */
  readonly createTray?: (actions: {
    /** Show and focus the existing window (tray left click / menu open). */
    openWindow(): void;
    /** Tray menu quit; routes through the busy-quit confirmation gate. */
    requestQuit(): void;
  }) => DesktopTray | undefined;
  /** Native confirmation before a tray-initiated quit while sessions are busy. */
  readonly confirmBeforeQuit?: () => Promise<boolean>;
  readonly confirmInputExit?: () => Promise<boolean>;
  readonly showRepeatExitHint?: () => void;
  readonly confirmQuitWhileBusy?: (context?: { readonly busy: boolean; readonly scheduledPromptsCount: number }) => Promise<boolean>;
  /** Actually quit the app (Electron `app.quit()` in production). */
  readonly quit: () => void;
  readonly log?: (message: string) => void;
}
