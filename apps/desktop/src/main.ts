import { resolveSystemShellTarget } from "./system-files.js";
import { FileResources } from "./file-resources.js";
import { OfficeComponent } from "./office-component.js";
import { registerFileViewerIpc } from "./file-viewer-ipc.js";
import { installRemoteRuntime } from "./remote/install.js";
import { RemoteTerminalManager } from "./remote/terminal.js";
import { RemoteConnectionManager } from "./remote/manager.js";
import { registerRemoteIpc } from "./remote/ipc.js";
import { RemoteEnvironmentInstaller } from "./remote/environment-installer.js";
import { LocalCredentialVault } from "./remote/local-vault.js";
import { connectRemoteServices } from "./remote/connected-services.js";
import { timeTravelService } from "./time-travel-service.js";
import { RuntimeInstaller } from "@omp-studio/runtime-installer";
import { createOmpModelsService } from "@omp-studio/host-client-api/models";
import { defaultOmpAgentDir } from "@omp-studio/studio-host";
import { DesktopPrediction, registerPredictionIpc } from "./prediction.js";
import { registerSkillshareTokenIpc } from "./chrome-skillshare.js";
import { DesktopLiveAudio, registerLiveAudioIpc } from "./live-audio.js";
import { DesktopDictationAudio, registerDictationAudioIpc } from "./dictation-audio.js";
import { DesktopBrowserObservation, registerBrowserObservationIpc } from "./browser-observation.js";
import { DesktopManagedBrowser } from "./managed-browser.js";
import { ManagedBrowserRelay } from "./managed-browser-relay.js";
import { registerManagedBrowserIpc } from "./managed-browser-ipc.js";
import { registerComputerCaptureIpc } from "./computer-observation.js";
import { ComputerFrameStore, registerComputerFrameIpc } from "./computer-frames.js";
import { runtimeMediaFilesForLibrary } from "./runtime-media-files.js";
/**
 * Electron Main entry for the OMP Studio Windows Desktop shell
 * (FRONTEND_INTEGRATION.md §9.2).
 *
 * Thin production wiring only: the lifecycle is composed by
 * `createDesktopApplication` (src/composition.ts) over injected Electron
 * seams; the Host composition and the IPC layer are injected from
 * src/host-factory.ts and src/ipc.ts. This module imports Electron and
 * must not be imported by headless tests.
 *
 * Secrets policy: Main may hold secrets internally, but nothing here (and
 * nothing passed to the Renderer) ever carries Bridge tokens, private
 * endpoints, PIDs, process handles or session/workspace paths — the window
 * context is just a transport plus a coarse availability status.
 */

import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, net, Notification, powerMonitor, powerSaveBlocker, protocol, safeStorage, session, shell, systemPreferences, Tray, type NativeImage, type WebContents } from "electron";
import { registerServiceDefinitionsIpc } from "./chrome-services.js";
import { ServiceDefinitionStore } from "./service-definitions.js";
import { localMemoryCredentialProvider, MemoryCredentialStore } from "./memory-credentials.js";
import { registerMemoryCredentialIpc } from "./memory-credentials-ipc.js";
import { activeArtifactLibrary, activeMediaDirectory, activeProfileDirectory } from "./artifact-library.js";
import { runtimeSocketDirectory } from "./runtime-session.js";
import { artifactResponse, registerArtifactIpc } from "./chrome-artifacts.js";
import { graphicAssetResponse } from "./graphic-protocol.js";
import {
  TITLEBAR_OVERLAY,
  registerTitleBarOverlayIpc, applyTitleBarOverlay,
  type TitlebarTheme,
  type TitlebarThemePayload,
} from "./titlebar-overlay.js";
import {
  getDesktopLanguage,
  initDesktopLanguage,
  onDesktopLanguageChange,
  registerDesktopLanguageIpc,
} from "./desktop-language.js";
import { desktopText } from "./desktop-language-shared.js";
import { resolveAppIconPath, resolveAppUserModelId, resolveTrayIconPath } from "./app-icon.js";
import { APP_MENU_COMMAND_CHANNEL, type AppMenuCommand } from "./app-menu-shared.js";
import { registerMediaAccessIpc } from "./chrome-media-access.js";
import { buildApplicationMenuTemplate } from "./platform/app-menu.js";
import { installDevelopmentTools } from "./development-tools.js";
import { handleMainWindowClose, moveToApplicationsMarkerPath, moveToApplicationsStrings, relaunchArguments, shouldOfferMoveToApplications } from "./platform/app-lifecycle.js";
import { startAppNapGuard } from "./platform/app-nap.js";
import { canRecolorTitleBarOverlay, usesCustomWindowControls, windowChromeOptions } from "./platform/window-chrome.js";
import { registerWindowControlsIpc, type WindowControlsRegistry } from "./window-controls.js";
import { registerChromeImageIpc } from "./chrome-image.js";
import {
  CHROME_SHELL_ACTION_CHANNEL,
  type DesktopAttentionSnapshot,
  type DesktopShellAction,
  type DesktopShellPrefs,
} from "./chrome-notify-shared.js";
import {
  createElectronNotificationService,
  notifyPtyInputWait,
  registerChromeNotifyIpc,
  setActiveNotificationService,
} from "./chrome-notify.js";
import { createTaskbarController, createWindowTaskbarSurface, type TaskbarController } from "./platform/taskbar.js";
import { createTrayToneIconProvider } from "./platform/taskbar-icons.js";
import {
  readDesktopShellPrefsSync,
  readPersistedWindowThemeSync,
  writeDesktopShellPrefs,
  writePersistedWindowTheme,
} from "./shell-prefs-store.js";
import { registerChromeOpenUrlIpc } from "./chrome-open-url.js";
import { registerProviderIconIpc } from "./provider-icon.js";
import { registerChromeLogsIpc } from "./chrome-logs.js";
import { registerChromeMetricsIpc } from "./chrome-metrics.js";
import { windowsPrivateWorkingSets } from "./platform/windows-process-memory.js";
import { registerChromePerformanceIpc } from "./chrome-performance.js";
import { logRendererPerformance } from "./desktop-performance.js";
import { CONVERSATION_VIEW_CHANNEL } from "./conversation-views.js";
import { registerChromeProfileIpc } from "./chrome-profile.js";
import { resolveProfilePersistRoot } from "./chrome-profile-store.js";
import { registerPayloadHealthIpc } from "./payload-health.js";
import { createRendererRecovery } from "./renderer-recovery.js";
import { registerChromeAppUpdateIpc } from "./chrome-app-update.js";
import { registerChromeUpdatesIpc } from "./chrome-updates.js";
import { UpdateCoordinator } from "./update-coordinator.js";
import { MAC_APP_ID, macBundlePath } from "./mac-app-installer.js";
import { macSwapMarkers } from "./mac-app-swap.js";
import { registerUnifiedUpdatesIpc } from "./unified-updates-ipc.js";
import { CHROME_UPDATES_CHANNELS } from "./chrome-updates-shared.js";
import { createUpdatePrefsStore } from "./update-prefs-store.js";
import {
  defaultRuntimeKeysDirectory,
  loadInstallerTrustedKeys,
  packagedRuntimeInstallLayout,
} from "./runtime-install.js";
import { createAppTray, quitBusyDialogStrings, quitBusyMessageBoxOptions, type TrayStatusTone } from "./tray.js";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { cpus, homedir, totalmem } from "node:os";
import { createRequire } from "node:module";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";

import { acquireDesktopInstanceLock, createDesktopApplication } from "./composition.js";
import { registerDesktopIpc } from "./ipc.js";
import { registerMobileAccessIpc } from "./mobile-access-ipc.js";
import { screen } from "electron";
import { registerFloatingWindows } from "./floating-windows.js";
import {
  createDevicePermissionHandler,
  createPermissionCheckHandler,
  createPermissionRequestHandler,
  createSecureWindow,
  installCspHeaders,
  isTrustedRendererUrl,
  rendererOriginFor,
  loadRendererTarget,
  rendererCspFor,
  rendererDevServerUrl,
} from "./security.js";
import type { DesktopTray, DesktopWindowFactory, DesktopWindowSurface } from "./types.js";
import { createSharedDesktopHostFactory, SharedHostConnection } from "./web/client.js";
import { connectLocalChannel } from "./web/local-channel.js";
import { registerWebAccessIpc } from "./web/ipc.js";
import { defaultHostLogsDirectory } from "./host-log.js";
import { TmuxControlManager } from "./tmux/manager.js";
import { desktopPaths } from "./platform/desktop-paths.js";
import { applyLoginEnvironment } from "./platform/login-env.js";
import {
  externalEditorCommandForPath,
  launchExternalEditor,
  listExternalEditorCommands,
  resolveExternalEditorCommand,
} from "./external-editor.js";
import { wslLinuxPath, wslUncPath } from "./remote/wsl-paths.js";
import { registerWorkspaceShellIpc } from "./workspace-shell-ipc.js";
import type {
  FileOpener,
  WorkspaceFileActionResult,
  WorkspaceFileTargetInput,
  WorkspaceShellEditorResult,
} from "./workspace-shell-shared.js";
import { resolveDroppedPaths } from "./dropped-paths.js";
import { PAYLOAD_DIR, resolveAppResourceLayout } from "./payload-root.js";
import { resolveRendererEntryFrom } from "./security.js";
import { AppPayloadInstaller, createSmokeTestRunner, type UnifiedUpdateSnapshot } from "@omp-studio/runtime-installer";
import { withCodeSignatureCheck } from "./platform/code-signature.js";
import { planSaveRelativeTarget } from "./plan-save-path.js";
import { registerPerfProfileIpc } from "./perf-profile-ipc.js";
import { createStartupProgress } from "./startup-progress.js";
import type { StartupSnapshot } from "./startup-progress-shared.js";
import { registerStartupProgressIpc } from "./startup-progress-ipc.js";
import { extractGlRenderer, PerfProfileService } from "./perf-profile.js";
import { PERF_PROFILE_CHANNELS } from "./perf-profile-shared.js";
import { registerTerminalIpc } from "./terminal-ipc.js";
import { TerminalSessionManager, createNodePtySpawner } from "./terminal-pty.js";
import { TerminalRecordingManager } from "./terminal-recording.js";
import { MediaUploadManager, registerMediaUploadIpc } from "./media-upload.js";
import { configureStartupChromiumSwitches } from "./startup-switches.js";

configureStartupChromiumSwitches(app.commandLine, { platform: process.platform, env: process.env });
protocol.registerSchemesAsPrivileged([
  { scheme: "omp-file", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  { scheme: "omp-artifact", privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } },
  { scheme: "omp-graphics", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

/** Developer-only override for the renderer entry (Vite dev server). */
const RENDERER_DEV_URL = rendererDevServerUrl(app.isPackaged, process.env.OMP_RENDERER_DEV_URL);
const NODE_PTY_VERSION = (createRequire(import.meta.url)("node-pty/package.json") as { version: string }).version;
const PROJECT_REPOSITORY_URL = "https://github.com/the-snowpear/omp-studio";

/**
 * macOS: a packaged app run from the disk image or Downloads cannot update
 * itself, so offer the move once. true when the app is relaunching from
 * /Applications and this instance must stop.
 */
let fileResources: FileResources | undefined;
let fileViewerIpc: ReturnType<typeof registerFileViewerIpc> | undefined;

async function offerMoveToApplications(): Promise<boolean> {
  if (process.platform !== "darwin" || !app.isPackaged) return false;
  const marker = moveToApplicationsMarkerPath(desktopPaths().stateRoot);
  const offer = shouldOfferMoveToApplications({
    platform: process.platform,
    isPackaged: app.isPackaged,
    inApplicationsFolder: app.isInApplicationsFolder(),
    declined: existsSync(marker),
  });
  if (!offer) return false;
  const strings = moveToApplicationsStrings(app.getLocale());
  const { response } = await dialog.showMessageBox({
    type: "question",
    message: strings.message,
    detail: strings.detail,
    buttons: [strings.move, strings.later],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) {
    try {
      return app.moveToApplicationsFolder();
    } catch (error) {
      console.error(`[omp-studio] move to Applications failed: ${String(error)}`);
      return false;
    }
  }
  await mkdir(dirname(marker), { recursive: true })
    .then(() => writeFile(marker, new Date().toISOString(), "utf8"))
    .catch(() => undefined);
  return false;
}

export async function main(): Promise<void> {
  const migrationIndex = process.argv.indexOf("--omp-migrate-runtime");
  if (migrationIndex !== -1) {
    const legacyInstallRoot = process.argv[migrationIndex + 1];
    // Only the Windows installer migrates a legacy per-machine Runtime.
    if (process.platform !== "win32" || !app.isPackaged || !legacyInstallRoot || !isAbsolute(legacyInstallRoot)) throw new Error("Invalid Runtime migration request");
    const keys = await loadInstallerTrustedKeys([join(process.execPath, "..", "runtime-keys")], { environment: false });
    if (!keys) throw new Error("Missing migration trust root");
    const { migrateLegacyRuntime } = await import("./migrate-runtime.js");
    await migrateLegacyRuntime({ legacyInstallRoot, userRuntimeRoot: desktopPaths().runtimesRoot, trustedKeys: keys.trustedKeys });
    app.exit(0); return;
  }
  if (process.argv.includes("--omp-print-abi")) {
    process.stdout.write(
      JSON.stringify(
        {
          electron: process.versions.electron,
          modules: process.versions.modules,
          nodePty: NODE_PTY_VERSION,
        },
        null,
        2,
      ) + "\n",
    );
    app.exit(0);
    return;
  }
  if (!await acquireDesktopInstanceLock({ requestSingleInstanceLock: () => app.requestSingleInstanceLock() })) {
    app.quit();
    return;
  }
  // A pending desktop update watches for this version's main process.
  const macBundle = process.platform === "darwin" && app.isPackaged ? macBundlePath(process.execPath) : undefined;
  const macSwapDirectory = join(desktopPaths().updatesV2Root, "mac-swap");
  const appImage = process.platform === "linux" && app.isPackaged && process.env.APPIMAGE && isAbsolute(process.env.APPIMAGE) ? process.env.APPIMAGE : undefined;
  const debInstalled = process.platform === "linux" && app.isPackaged && appImage === undefined && await (await import("./linux-deb-installer.js")).isLinuxDebInstallation(process.execPath, app.getVersion());
  const linuxSwapDirectory = debInstalled ? join(desktopPaths().updatesV2Root, "deb", "swap") : join(desktopPaths().updatesV2Root, "linux-appimage-swap");
  const desktopSwap = macBundle !== undefined ? macSwapMarkers(macSwapDirectory, { version: app.getVersion(), bundlePath: macBundle })
    : appImage !== undefined || debInstalled ? macSwapMarkers(linuxSwapDirectory, { version: app.getVersion(), bundlePath: appImage ?? process.execPath }) : undefined;
  if (process.platform === "win32") {
    app.setAppUserModelId(resolveAppUserModelId());
  }
  if (process.platform === "linux") app.setDesktopName("omp-studio.desktop");
  const ready = app.whenReady().then(() => initDesktopLanguage(app.getLocale()));
  if (process.platform !== "win32") {
    await ready;
    if (await offerMoveToApplications()) return;
  }
  const loginEnvironment = process.platform === "win32" ? applyLoginEnvironment() : applyLoginEnvironment({ locale: app.getLocale() });

  const runtimeInstallLayout = packagedRuntimeInstallLayout({
    isPackaged: app.isPackaged,
    execPath: process.execPath,
    resourcesPath: process.resourcesPath,
  });
  const keysDirs = [
    ...(runtimeInstallLayout !== undefined ? [runtimeInstallLayout.keysDirectory] : []),
    defaultRuntimeKeysDirectory(),
    join(app.getAppPath(), "packaging", "keys"),
    join(app.getAppPath(), "..", "packaging", "keys"),
  ];
  const keysReady = loadInstallerTrustedKeys(keysDirs, { environment: !app.isPackaged }).then(keys => keys?.trustedKeys ?? {});

  const payloadRoot = resolve(app.getAppPath(), "..", PAYLOAD_DIR);

  const appIcon = resolveAppIconPath({ appPath: app.getAppPath(), platform: process.platform });
  const appNativeIcon = appIcon !== undefined ? nativeImage.createFromPath(appIcon) : undefined;
  const validAppIcon = appNativeIcon !== undefined && !appNativeIcon.isEmpty() ? appNativeIcon : undefined;
  // Packaged Mac apps take the Dock icon from the bundle; a dev run shows Electron's otherwise.
  if (process.platform === "darwin" && !app.isPackaged && validAppIcon !== undefined) app.dock?.setIcon(validAppIcon);

  let updateCoordinator: UpdateCoordinator | undefined;
  let pushStartup: ((snapshot: StartupSnapshot) => void) | undefined;
  const startupProgress = createStartupProgress(snapshot => pushStartup?.(snapshot));
  const memoryCredentials = new MemoryCredentialStore(join(app.getPath("userData"), "hindsight-credentials.enc"), {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: value => safeStorage.encryptString(value), decrypt: value => safeStorage.decryptString(value),
  });
  const hostFactory = createSharedDesktopHostFactory({
    executable: process.execPath,
    entry: join(app.getAppPath(), "dist", "web-host", "host.mjs"),
    rendererDirectory: join(app.getAppPath(), "..", "renderer", "dist"),
    packaged: app.isPackaged,
    ...(runtimeInstallLayout ? { installLayout: runtimeInstallLayout } : {}),
  }, {
    onPtyInputWait: notifyPtyInputWait,
    startupProgress,
    memoryCredentials: localMemoryCredentialProvider(memoryCredentials, "local"),
    loginEnvironment,
    pickDirectory: async () => {
      const selected = await dialog.showOpenDialog({ properties: ["openDirectory", "createDirectory"] });
      return selected.canceled ? undefined : selected.filePaths[0];
    },
    openUrl: async url => {
      if (!/^https?:\/\//iu.test(url)) throw new Error("Unsupported login URL");
      await shell.openExternal(url);
    },
    revealDirectory: async path => { const error = await shell.openPath(path); if (error) throw new Error(error); },
    systemFiles: {
      knownFolders: { home: app.getPath("home"), desktop: app.getPath("desktop"), downloads: app.getPath("downloads"), documents: app.getPath("documents"), pictures: app.getPath("pictures") },
      trash: path => shell.trashItem(path),
    },
    beforeCreate: async () => { if (!canStartWithoutJournal) await updatesInitialized; },
    afterCreate: async (composition, workspaceSelected) => {
      if (!updateCoordinator?.hasRuntimeTrial || !workspaceSelected) return false;
      await composition.whenRuntimeReady?.();
      if (composition.status !== "ready") await hostFactory.stopForRuntimeRecovery();
      return updateCoordinator.completeStartup(composition.status === "ready", workspaceSelected);
    },
  });
  const syncMemoryCredentials = () => hostFactory.syncMemoryCredentials(() => memoryCredentials.list("local"));
  memoryCredentials.subscribe(target => { if (target === "local") void syncMemoryCredentials().catch(error => hostFactory.log.write("warn", "memory.credentials", String(error))); });
  void ready
    .then(() => createOmpModelsService({ agentDir: defaultOmpAgentDir() }).syncCatalogOnStartup?.())
    .then(result => {
      if (result && (result.updated || (result.backfilledModels ?? 0) > 0)) {
        hostFactory.log?.write("info", "models.catalog.startup", result.message);
      }
    })
    .catch(error => {
      hostFactory.log?.write("warn", "models.catalog.startup", error instanceof Error ? error.message : String(error));
    });
  // P0-6: GPU / low-spec probe. `getGPUInfo("basic")` cannot distinguish
  // hardware from software compositing (its fields are identical), so the
  // grading reads `app.getGPUFeatureStatus()` and only falls back to the
  // `getGPUInfo("complete")` renderer string when that status is inconclusive.
  // Hardware acceleration is never disabled here: Chromium deprecated the
  // silent SwiftShader fallback, and the answer to software compositing is
  // fewer draw operations, not less hardware.
  const perfProfileCachePath = join(desktopPaths().stateRoot, "perf-profile.json");
  // Chromium publishes its GPU verdict asynchronously: until the first
  // `gpu-info-update`, `getGPUFeatureStatus()` reports `disabled_software` even
  // on a hardware-compositing machine (observed here: first snapshot software,
  // next event hardware). The probe therefore treats the status as unknown
  // until it settles, and only a settled verdict is cached or broadcast.
  let gpuStatusSettled = false;
  const perfProfiles = new PerfProfileService({
    getGPUFeatureStatus: () => app.getGPUFeatureStatus() as unknown as Readonly<Record<string, string>>,
    getGLRenderer: async () => extractGlRenderer(await app.getGPUInfo("complete")),
    cores: () => cpus().length,
    totalMemoryBytes: () => totalmem(),
    onBattery: () => powerMonitor.isOnBatteryPower(),
    now: () => new Date(),
    async readCache() {
      return JSON.parse(await readFile(perfProfileCachePath, "utf8")) as unknown;
    },
    async writeCache(snapshot) {
      await mkdir(dirname(perfProfileCachePath), { recursive: true });
      await writeFile(perfProfileCachePath, `${JSON.stringify(snapshot)}\n`, "utf8");
    },
    log: (level, event, detail) => hostFactory.log?.write(level, event, detail),
    onChanged: (snapshot) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.webContents.send(PERF_PROFILE_CHANNELS.changed, snapshot);
      }
    },
    gpuStatusSettled: () => gpuStatusSettled,
  });
  // The cached snapshot must exist before the first window's preload runs, so
  // the Renderer can pick its tier for the very first paint.
  const cachedProfile = perfProfiles.load();
  const settleGpuStatus = (): void => {
    gpuStatusSettled = true;
    void perfProfiles.refresh(true);
  };
  app.on("gpu-info-update", settleGpuStatus);
  // App bundle and AppImage updates commit once the renderer is ready.
  let confirmDesktop: (() => Promise<void>) | undefined;
  const canStartWithoutJournal = process.platform === "win32" && (!app.isPackaged || !existsSync(join(desktopPaths().updatesV2Root, "transaction-v2.json")));
  let updatesHydrated = false;
  const broadcastUpdates = (snapshot: UnifiedUpdateSnapshot) => {
    for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.webContents.send(CHROME_UPDATES_CHANNELS.changed, snapshot);
  };
  const updatesConfigured = configureUpdates();
  const updatesInitialized = updatesConfigured.then(async () => {
    if (!updateCoordinator) return;
    await updateCoordinator.initialize();
    updatesHydrated = true;
    broadcastUpdates(updateCoordinator.state);
  });
  async function configureUpdates(): Promise<void> {
    if (!app.isPackaged || !runtimeInstallLayout || !(process.platform === "win32" || macBundle !== undefined || process.platform === "linux" && process.arch === "x64")) return;
    const trustedKeys = await keysReady;
    const { PreparedNsisUpdater, electronDifferentialDownload } = await import("./electron-update-adapter.js");
    const shared = {
      root: desktopPaths().updatesV2Root,
      // Without a journal, this check runs in parallel with Host startup. Only
      // the Host should update the shared progress in that case.
      ...(!canStartWithoutJournal && { reportStartup: startupProgress.report }),
      runtimeRoot: runtimeInstallLayout.installDirectory,
      bundledRuntimeRoot: runtimeInstallLayout.artifactRoot,
      repo: "the-snowpear/omp-studio", platform: `${process.platform}-${process.arch}`, appVersion: app.getVersion(), keys: trustedKeys,
      prefs: createUpdatePrefsStore({ appDataDirectory: join(app.getPath("appData"), "omp-studio") }),
      // A recovered transaction must be the baseline, never an idle → ready live transition.
      snapshotChanged: (snapshot: UnifiedUpdateSnapshot) => { if (updatesHydrated) broadcastUpdates(snapshot); },
      isBusy: () => hostFactory.isBusy(), getRestartBlocker: () => fileViewerIpc?.hasDirty() ? desktopText("请先保存或关闭有未保存修改的文件，再重启更新。", "Save or close files with unsaved changes before restarting to update.") : hostFactory.updateRestartBlocker(),
      scheduledPromptsCount: () => hostFactory.scheduledPromptsCount(),
      confirmScheduledPromptsPause: async (warning: string) => {
        const options = {
          type: "warning" as const,
          title: desktopText("重启更新", "Restart to update"),
          message: warning,
          buttons: [desktopText("取消", "Cancel"), desktopText("重启更新", "Restart to update")],
          defaultId: 0, cancelId: 0, noLink: true,
        };
        const owner = rendererWindow !== null && !rendererWindow.isDestroyed() ? rendererWindow : undefined;
        const picked = owner ? await dialog.showMessageBox(owner, options) : await dialog.showMessageBox(options);
        return picked.response === 1;
      },
      beforeQuit: (onShutdownStarted: () => void) => hostFactory.shutdownForUpdate(onShutdownStarted),
      fetcher: net.fetch.bind(net) as typeof fetch, log: hostFactory.log,
      restart: () => { app.relaunch({ args: relaunchArguments(process.argv), ...(appImage ? { execPath: appImage } : {}) }); app.quit(); }, quit: () => app.quit(), differential: electronDifferentialDownload,
    };
    if (process.platform === "linux") {
      if (debInstalled) {
        const { LinuxDebInstaller } = await import("./linux-deb-installer.js");
        const installer = new LinuxDebInstaller({ target: process.execPath, resourcesPath: process.resourcesPath, swapDirectory: linuxSwapDirectory, pid: process.pid, launchArguments: relaunchArguments(process.argv) });
        const coordinator = updateCoordinator = new UpdateCoordinator({
          ...shared, root: join(desktopPaths().updatesV2Root, "deb"), linuxDesktopFormat: "deb",
          installDesktop: (path, release, rollback, envelope, previous) => installer.install(path, release, rollback, envelope, previous),
          preflightDesktop: () => installer.preflight(), desktopCommit: "confirmed",
          desktopInstallOutcome: () => installer.consumeOutcome(), trackAppBaselineWithoutBase: true, desktopRequiresRollbackBase: true,
        });
        let confirmed: Promise<void> | undefined;
        confirmDesktop = () => confirmed ??= (async () => { desktopSwap?.healthy(); await coordinator.confirmDesktopStartup(); })()
          .catch((error) => console.error("[omp-studio] confirming the Linux deb update failed", error));
      } else if (appImage === undefined) updateCoordinator = new UpdateCoordinator({ ...shared, manualDesktopDownload: "firstInstall" });
      else {
        const { LinuxAppImageInstaller } = await import("./linux-appimage-installer.js");
        const installer = new LinuxAppImageInstaller({ target: appImage, swapDirectory: linuxSwapDirectory, pid: process.pid, launchArguments: relaunchArguments(process.argv) });
        const coordinator = updateCoordinator = new UpdateCoordinator({
          ...shared, initialInstallerPath: appImage,
          installDesktop: (path, release, rollback) => installer.install(path, release, rollback),
          preflightDesktop: () => installer.preflight(),
          desktopCommit: "confirmed", desktopInstallOutcome: () => installer.consumeOutcome(),
          trackAppBaselineWithoutBase: true,
        });
        let confirmed: Promise<void> | undefined;
        confirmDesktop = () => confirmed ??= (async () => {
          desktopSwap?.healthy();
          await coordinator.confirmDesktopStartup();
          await installer.cleanup(app.getVersion());
        })().catch((error) => console.error("[omp-studio] confirming the Linux update failed", error));
      }
    } else if (macBundle === undefined) {
      const updater = new PreparedNsisUpdater();
      updateCoordinator = new UpdateCoordinator({
        ...shared,
        initialInstallerPath: join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "@omp-studiodesktop-updater", "installer.exe"),
        installDesktop: (path) => updater.installPrepared(path),
      });
    } else {
      const { MacAppInstaller } = await import("./mac-app-installer.js");
      const macInstaller = new MacAppInstaller({ bundlePath: macBundle, swapDirectory: macSwapDirectory, appId: MAC_APP_ID, execPath: process.execPath, pid: process.pid });
      const coordinator = updateCoordinator = new UpdateCoordinator({
        ...shared,
        installDesktop: (path, release) => macInstaller.install(path, release),
        preflightDesktop: () => macInstaller.preflight(),
        desktopCommit: "confirmed",
        desktopInstallOutcome: () => macInstaller.consumeOutcome(),
        trackAppBaselineWithoutBase: true,
        activateOptions: { selfCheck: withCodeSignatureCheck(createSmokeTestRunner()) },
      });
      let confirmed: Promise<void> | undefined;
      confirmDesktop = () => confirmed ??= (async () => {
        desktopSwap?.healthy();
        await coordinator.confirmDesktopStartup();
        await macInstaller.cleanup();
      })().catch((error) => console.error("[omp-studio] confirming the macOS update failed", error));
    }
  }
  const remoteBundle = join(app.getAppPath(), "dist", "remote-host");
  const remoteHelpers = app.isPackaged ? join(process.resourcesPath, "ssh-askpass") : join(app.getAppPath(), "dist", "ssh-askpass");
  const remoteInstaller = keysReady.then(keys => new RemoteEnvironmentInstaller({ logEnvironmentFallback: () => hostFactory.log?.write("warn", "wsl.login_environment", "Login shell environment unavailable; using the distribution environment"), cache: join(desktopPaths().stateRoot, "remote-packages"), repo: "the-snowpear/omp-studio", appVersion: app.getVersion(), keys, fetcher: net.fetch.bind(net) as typeof fetch,
    mirror: async () => (await createUpdatePrefsStore({ appDataDirectory: desktopPaths().stateRoot }).read()).mirrorPrefix }));
  let remoteVaultInstaller: RuntimeInstaller | undefined;
  const remoteVault = new LocalCredentialVault({
    agentDirectory: () => defaultOmpAgentDir(),
    brokerFile: async () => join(await runtimeSocketDirectory(activeProfileDirectory()), "auth-broker.json"),
    runtimeExecutable: async () => {
      const trustedKeys = await keysReady;
      const installer = remoteVaultInstaller ??= new RuntimeInstaller(
        runtimeInstallLayout?.installDirectory ?? join(app.getPath("appData"), "omp-studio", "runtimes"),
        { trustedKeys },
      );
      const current = await installer.currentManifest();
      if (!current) throw new Error(desktopText("请先安装本机 Runtime，以同步模型登录和凭证", "Install the local Runtime first to sync model logins and credentials"));
      return current.entrypointPath;
    },
  });
  const remoteConnections: RemoteConnectionManager = new RemoteConnectionManager(join(desktopPaths().stateRoot, "ssh-connections.json"), remoteBundle, undefined, remoteHelpers, undefined, {
    requireApproval: true,
    prepare: async (profile, environment, authentication, signal, progress) => (await remoteInstaller).prepare(profile, environment, authentication, signal, progress),
    connected: (id, remote, signal, report) => connectRemoteServices(remoteConnections, id, remote, signal, report, remoteVault, url => session.defaultSession.resolveProxy(url), memoryCredentials, timeTravelService(activeProfileDirectory())),
  });
  const remoteTerminals = new RemoteTerminalManager(remoteConnections);
  const tmux = new TmuxControlManager({ connections: remoteConnections, log: (level, event, detail) => hostFactory.log?.write(level, event, JSON.stringify(detail)) });
  const terminalRecordings = new TerminalRecordingManager(activeArtifactLibrary);
  const mediaUploads = new MediaUploadManager(activeArtifactLibrary);
  const dictationAudio = new DesktopDictationAudio({
    directory: activeMediaDirectory,
    files: () => runtimeMediaFilesForLibrary(activeArtifactLibrary()),
    socketDirectory: () => runtimeSocketDirectory(activeProfileDirectory()),
  });
  const liveAudio = new DesktopLiveAudio({
    directory: activeMediaDirectory,
    files: () => runtimeMediaFilesForLibrary(activeArtifactLibrary()),
    socketDirectory: () => runtimeSocketDirectory(activeProfileDirectory()),
  });
  const prediction = new DesktopPrediction({directory:activeMediaDirectory,socketDirectory:()=>runtimeSocketDirectory(activeProfileDirectory()),chooseHistory:async sender=>{const owner=BrowserWindow.fromWebContents(sender as WebContents);const options={title:desktopText("导入提示词历史", "Import prompt history"),filters:[{name:"JSONL history",extensions:["jsonl"]}],properties:["openFile"] as const};const result=owner?await dialog.showOpenDialog(owner,{...options,properties:[...options.properties]}):await dialog.showOpenDialog({...options,properties:[...options.properties]});return result.canceled?undefined:result.filePaths[0];}});
  const browserObservation = new DesktopBrowserObservation({ directory: activeMediaDirectory, socketDirectory: () => runtimeSocketDirectory(activeProfileDirectory()) });
  let managedBrowser: DesktopManagedBrowser | undefined;
  const terminalManager = new TerminalSessionManager({
    recording: terminalRecordings,
    spawner: createNodePtySpawner(),
    // GUI launches on POSIX may start in "/"; open an unbound terminal in the home folder.
    resolveCwd: () => hostFactory.activeWorkspaceCwd() ?? (process.platform === "win32" ? process.cwd() : homedir()),
  });

  const editorDialogFilters = (platform: NodeJS.Platform): Array<{ name: string; extensions: string[] }> => {
    if (platform === "darwin") {
      return [
        { name: desktopText("应用程序 (*.app)", "Applications (*.app)"), extensions: ["app"] },
        { name: desktopText("所有文件", "All Files"), extensions: ["*"] },
      ];
    }
    if (platform === "win32") {
      return [
        { name: desktopText("应用程序 (*.exe)", "Applications (*.exe)"), extensions: ["exe"] },
        { name: desktopText("所有文件", "All Files"), extensions: ["*"] },
      ];
    }
    return [{ name: desktopText("所有文件", "All Files"), extensions: ["*"] }];
  };

  const showOpenWithPicker = async (title: string): Promise<string | undefined> => {
    const detected = resolveExternalEditorCommand();
    // macOS picks .app bundles; a detected CLI shim inside a bundle is not a useful start.
    const defaultPath = process.platform === "darwin"
      ? "/Applications"
      : detected !== undefined && isAbsolute(detected.file) ? detected.file : undefined;
    const pickerOptions: Electron.OpenDialogOptions = {
      title,
      buttonLabel: desktopText("用所选程序打开", "Open with Selected"),
      properties: ["openFile"],
      ...(defaultPath === undefined ? {} : { defaultPath }),
      filters: editorDialogFilters(process.platform),
    };
    const owner = BrowserWindow.getFocusedWindow();
    const picked = owner === null
      ? await dialog.showOpenDialog(pickerOptions)
      : await dialog.showOpenDialog(owner, pickerOptions);
    return picked.canceled ? undefined : picked.filePaths[0];
  };

  const wslDistro = (targetId: string | undefined) => {
    if (targetId === undefined) return;
    const profile = remoteConnections.profile(targetId);
    if (profile.kind !== "wsl") throw new Error(desktopText("SSH 工作区不支持在本机打开", "Not available for SSH workspaces"));
    return profile.distro!;
  };
  const openInExternalEditor = async (cwd: string, targetId?: string): Promise<WorkspaceShellEditorResult> => {
    const file = await showOpenWithPicker(desktopText("选择用于打开项目的编辑器", "Select an Editor to Open the Project"));
    if (file === undefined) {
      return { status: "cancelled" };
    }
    const distro = wslDistro(targetId);
    const command = (distro && listExternalEditorCommands().find(item => item.file.toLowerCase() === file.toLowerCase())) || externalEditorCommandForPath(file);
    await launchExternalEditor(command, cwd, distro ? { wslDistro: distro } : {});
    return { status: "opened", editorName: basename(file) };
  };

  /**
   * Resolve a Renderer-supplied workspace-relative tree path to its absolute
   * form, enforcing containment inside the workspace root plus existence and
   * kind checks. Absolute paths never travel inbound from the Renderer.
   */
  const resolveWorkspaceFileTarget = async (cwd: string, target: WorkspaceFileTargetInput): Promise<string> => {
    const root = resolve(cwd);
    const absolute = resolve(root, target.path);
    if (absolute !== root && !absolute.startsWith(root.endsWith(sep) ? root : root + sep)) {
      throw new Error(desktopText("目标路径超出工作区范围", "Target path is outside the workspace"));
    }
    let info: Awaited<ReturnType<typeof stat>>;
    try {
      info = await stat(absolute);
    } catch {
      throw new Error(desktopText(
        `未找到${target.kind === "dir" ? "目录" : "文件"} ${target.path}`,
        `${target.kind === "dir" ? "Directory" : "File"} not found: ${target.path}`,
      ));
    }
    if ((target.kind === "dir") !== info.isDirectory()) {
      throw new Error(desktopText(
        `${target.path} 不是${target.kind === "dir" ? "目录" : "文件"}`,
        `${target.path} is not a ${target.kind === "dir" ? "directory" : "file"}`,
      ));
    }
    return absolute;
  };

  const openAbsoluteFile = async (absolute: string): Promise<WorkspaceFileActionResult> => {
    const error = await shell.openPath(absolute);
    return error.length > 0 ? { status: "failed", message: error } : { status: "opened" };
  };

  const openAbsoluteFileWith = async (
    absolute: string,
    kind: "file" | "dir",
    openerId: string,
    distro?: string,
  ): Promise<WorkspaceFileActionResult> => {
    if (openerId === "choose") {
      if (process.platform === "win32" && kind === "file") {
        // Native Windows "How do you want to open this file?" dialog.
        const child = spawn("rundll32.exe", ["shell32.dll,OpenAs_RunDLL", absolute], {
          detached: true,
          stdio: "ignore",
        });
        await new Promise<void>((resolveSpawn, rejectSpawn) => {
          let settled = false;
          const fail = (error: Error): void => {
            if (settled) return;
            settled = true;
            rejectSpawn(error);
          };
          child.once("error", fail);
          child.once("spawn", () => {
            if (settled) return;
            settled = true;
            child.unref();
            resolveSpawn();
          });
        });
        return { status: "opened" };
      }
      const picked = await showOpenWithPicker(
        kind === "dir"
          ? desktopText("选择用于打开目录的程序", "Select an Application to Open Directory")
          : desktopText("选择用于打开文件的程序", "Select an Application to Open File"),
      );
      if (picked === undefined) return { status: "cancelled" };
      await launchExternalEditor(externalEditorCommandForPath(picked), absolute);
      return { status: "opened" };
    }
    const command = listExternalEditorCommands().find((candidate) => candidate.id === openerId);
    if (command === undefined) {
      return { status: "failed", message: desktopText("未找到所选编辑器，请确认其已安装", "Selected editor was not found. Make sure it is installed.") };
    }
    await launchExternalEditor(command, absolute, distro ? { wslDistro: distro } : {});
    return { status: "opened" };
  };

  const revealAbsoluteFile = async (absolute: string, kind: "file" | "dir"): Promise<WorkspaceFileActionResult> => {
    if (kind === "dir") {
      const error = await shell.openPath(absolute);
      return error.length > 0 ? { status: "failed", message: error } : { status: "opened" };
    }
    shell.showItemInFolder(absolute);
    return { status: "opened" };
  };

  const listFileOpeners = async (): Promise<ReadonlyArray<FileOpener>> =>
    listExternalEditorCommands().map((command): FileOpener => ({ id: command.id ?? command.label, name: command.label }));

  // Close-to-tray: closing the window only hides it once the tray exists;
  // without a tray the close keeps the legacy destroy-and-quit behavior.
  let trayRef: DesktopTray | null = null;
  let closeToTrayEnabled = false;
  let rendererWindow: BrowserWindow | null = null;
  let graphicRendererDist: string | undefined;
  let mobileAccess: ReturnType<typeof registerMobileAccessIpc> | undefined;
  let shellPrefs: DesktopShellPrefs = readDesktopShellPrefsSync(desktopPaths().stateRoot);
  let taskbarController: TaskbarController | null = null;
  let latestAttention: DesktopAttentionSnapshot | null = null;

  const showMainWindow = (): void => {
    const win = rendererWindow;
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.focus();
  };

  const sendShellAction = (action: DesktopShellAction): void => {
    const win = rendererWindow;
    if (!win || win.isDestroyed() || win.webContents.isDestroyed() || win.webContents.isCrashed()) return;
    win.webContents.send(CHROME_SHELL_ACTION_CHANNEL, action);
  };

  const notificationService = createElectronNotificationService({
    isAppFocused: () => BrowserWindow.getFocusedWindow() !== null,
    getFocusedSessionId: () => latestAttention?.focusedSessionId,
    onActivateWindow: showMainWindow,
    onShellAction: sendShellAction,
    onAttentionCue: () => taskbarController?.requestAttentionCue(),
    initialPrefs: shellPrefs,
  });
  setActiveNotificationService(notificationService);

  const updateShellPrefs = (patch: Partial<DesktopShellPrefs>): DesktopShellPrefs => {
    shellPrefs = { ...shellPrefs, ...patch };
    notificationService.setPrefs(shellPrefs);
    taskbarController?.setPrefs(shellPrefs);
    trayRef?.setPrefs?.(shellPrefs);
    void writeDesktopShellPrefs(desktopPaths().stateRoot, shellPrefs).catch(() => undefined);
    return shellPrefs;
  };

  const createWindow: DesktopWindowFactory = async (context) => {
    const [trustedKeys] = await Promise.all([keysReady, ready, cachedProfile, updatesConfigured]);
    const appPayloadInstaller = new AppPayloadInstaller(payloadRoot, { trustedKeys });
    powerMonitor.on("on-battery", () => { void perfProfiles.refresh(true); });
    powerMonitor.on("on-ac", () => { void perfProfiles.refresh(true); });
    void syncMemoryCredentials().catch(error => hostFactory.log.write("warn", "memory.credentials", String(error)));
    const windowStarted = performance.now();
    // Payload boot accounting belongs to the instance that acquired the lock.
    const layout = await resolveAppResourceLayout({
      appPath: app.getAppPath(),
      isPackaged: app.isPackaged,
      bundledVersion: app.getVersion(),
      // A macOS hot payload would live inside the signed bundle; the bundle is the only layout there.
      forceBaseline: process.argv.includes("--omp-baseline") || process.platform !== "win32",
      runtime: {
        electron: process.versions.electron,
        modules: process.versions.modules,
        nodePty: NODE_PTY_VERSION,
      },
      platform: `${process.platform}-${process.arch}`,
      trustedKeys,
      payloadRoot,
    });

    const target = resolveRendererEntryFrom(layout.rendererDist, RENDERER_DEV_URL);
    graphicRendererDist = layout.rendererDist;
    if (!(await protocol.isProtocolHandled("omp-graphics"))) {
      protocol.handle("omp-graphics", request => graphicRendererDist === undefined ? new Response(null, { status: 503 }) : graphicAssetResponse(request, graphicRendererDist));
    }
    fileResources = new FileResources(id => id ? remoteConnections.get(id).transport : context.transport);
    if (!(await protocol.isProtocolHandled("omp-file"))) protocol.handle("omp-file", request => fileResources ? fileResources.response(request, target.kind === "url" ? new URL(target.url).origin : "null") : new Response(null, { status: 503 }));
    if (!(await protocol.isProtocolHandled("omp-artifact"))) {
      const origin = target.kind === "url" ? new URL(target.url).origin : "null";
      protocol.handle("omp-artifact", request => artifactResponse(request, activeArtifactLibrary(), origin));
    }
    const allowedOrigin = rendererOriginFor(target);
    const preloadPath = layout.preloadPath;
    // Only Studio's own document gets the renderer policy: the session hook also
    // sees framed responses, and stamping the statistics dashboard with
    // `frame-ancestors 'none'` is what blanked that page.
    installCspHeaders(session.defaultSession, rendererCspFor(target), (url) => isTrustedRendererUrl(url, allowedOrigin));
    // One allow-list for requests, synchronous checks and device access: an
    // unknown or unused permission is denied instead of approved by default.
    session.defaultSession.setPermissionRequestHandler(createPermissionRequestHandler(allowedOrigin));
    session.defaultSession.setPermissionCheckHandler(createPermissionCheckHandler(allowedOrigin));
    session.defaultSession.setDevicePermissionHandler(createDevicePermissionHandler());

    // Use the persisted app theme (matching renderer default "light") before
    // constructing BrowserWindow so Windows never flashes the opposite OS theme.
    const initialTheme: TitlebarTheme = readPersistedWindowThemeSync(desktopPaths().stateRoot) ?? "light";
    nativeTheme.themeSource = initialTheme;
    let persistedTheme: TitlebarTheme = initialTheme;
    let lastMainThemePayload: TitlebarThemePayload = { theme: initialTheme };
    const window = createSecureWindow({
      BrowserWindow,
      windowOptions: {
        width: 1280,
        height: 800,
        show: false,
        title: "OMP Studio",
        ...(validAppIcon !== undefined ? { icon: validAppIcon } : appIcon !== undefined ? { icon: appIcon } : {}),
        backgroundColor: TITLEBAR_OVERLAY[initialTheme].color,
        ...windowChromeOptions(process.platform, initialTheme),
      },
      preloadPath,
      target,
      allowedOrigin,
      deferLoad: true,
      openExternal: (url) => { void shell.openExternal(url); },
    });
    const windowSurface = window as typeof window & DesktopWindowSurface;
    installDevelopmentTools((window as BrowserWindow).webContents, process.platform !== "darwin" && !app.isPackaged);
    if (validAppIcon !== undefined && typeof window.setIcon === "function") {
      window.setIcon(validAppIcon);
    }
    // Fixed named channels only; every payload validated at this boundary.
    // `dispose` removes handlers before Host shutdown on app quit.
    let hasVisibleFloatingWindow = false;
    const syncBackgroundThrottling = (): void => {
      if (window.webContents.isDestroyed() || window.webContents.isCrashed()) return;
      const hasActiveAttention = latestAttention !== null && (
        latestAttention.runningCount > 0
        || latestAttention.waitingCount > 0
        || latestAttention.backgroundJobCount > 0
        || latestAttention.ptyWaitCount > 0
        || latestAttention.progressRatio !== undefined
      );
      window.webContents.setBackgroundThrottling(!(hasVisibleFloatingWindow || hasActiveAttention));
    };
    let windowControls: WindowControlsRegistry | undefined;
    const floatingWindows = registerFloatingWindows({
      initialTheme, applyTheme: (child, theme, overlay) => applyTitleBarOverlay(child, theme, process.platform, { overlay }),
      parent: window as BrowserWindow, ipcMain, allowedOrigin, preloadPath,
      restoreMainOnLastClose: process.platform === "linux",
      areas: () => screen.getAllDisplays().map(display => display.workArea),
      isQuitting: context.isQuitting, openExternal: url => { void shell.openExternal(url); },
      onThrottleChange: visible => { hasVisibleFloatingWindow = visible; syncBackgroundThrottling(); },
      onVisibility: child => {
        const visible = child.isVisible() && !child.isMinimized();
        dictationAudio.setVisible(child.webContents.id, visible);
        if (!visible) { liveAudio.disposeWindow(child.webContents.id); browserObservation.disposeWindow(child.webContents.id); prediction.disposeWindow(child.webContents.id); }
      },
      onCreated: (child, chrome) => {
        windowControls?.attach(child, { customChrome: chrome === "custom-hidden" });
      },
      onClosed: contents => browserObservation.disposeWindow(contents.id),
      onWillClose: child => managedBrowser?.detachWindow(child),
    });
    const onDisplayRemoved = () => floatingWindows.rehomeOffscreen();
    screen.on("display-removed", onDisplayRemoved);
    managedBrowser = new DesktopManagedBrowser({
      directory: join(activeProfileDirectory(), "browser"),
      downloadsDirectory: app.getPath("downloads"),
      windowFor: floatingWindows.windowFor,
      language: () => getDesktopLanguage(),
      onDownloadComplete: (download) => { notificationService.notifyDownloadComplete(download); },
    });
    new ManagedBrowserRelay({ manager: managedBrowser, directory: activeMediaDirectory });
    window.on("close", () => { if (context.isQuitting()) managedBrowser?.detachWindow(window as BrowserWindow); });
    const isTrustedSender = (sender: { getURL(): string }) => (sender === window.webContents || floatingWindows.owns(sender)) && isTrustedRendererUrl(sender.getURL(), allowedOrigin);
    // These fixed IPC methods are local desktop capabilities. Each request already carries its session/workspace; a sibling SSH view cannot disable them.
    const isTrustedLocalSender = isTrustedSender;
    const disposeMemoryCredentials = registerMemoryCredentialIpc({ ipcMain, isTrustedSender, store: memoryCredentials, activeTarget: () => remoteConnections.activeId,
      supportsSync: target => { if (target === null) return true; try { return remoteConnections.get(target).transport.hello?.capabilities?.includes("memory.credentials") === true; } catch { return false; } },
    });
    const payloadHealth = registerPayloadHealthIpc({
      ipcMain: {
        handle(channel, listener) {
          ipcMain.handle(channel, (event, status: unknown) => listener({ sender: event.sender }, status));
        },
        removeHandler: (channel) => ipcMain.removeHandler(channel),
      },
      isTrustedSender,
      noteBootSuccess: async () => {
        if (layout.payloadVersion !== undefined) await appPayloadInstaller.noteBootSuccess(layout.payloadVersion);
        await confirmDesktop?.();
      },
    });
    const logWindowStage = (stage: string) => hostFactory.log.write("info", "desktop.startup", `stage=${stage} elapsedMs=${Math.round(performance.now() - windowStarted)}`);
    let gpuStatusFallback: NodeJS.Timeout | undefined;
    window.once("show", () => {
      logWindowStage("window-show");
      if (!gpuStatusSettled) {
        gpuStatusFallback = setTimeout(() => {
          if (!gpuStatusSettled) settleGpuStatus();
        }, 500).unref();
      }
    });
    window.webContents.once("did-finish-load", () => {
      logWindowStage("window-load");
      void payloadHealth.didFinishLoad().catch((error) => console.error("[omp-studio] payload health persistence failed", error));
    });
    const ipc = registerDesktopIpc({ facade: context.transport, isTrustedSender });
    const webAccess = registerWebAccessIpc({ connection: () => hostFactory.connection(), isTrustedSender });
    const mobile = registerMobileAccessIpc({
      host: context.transport,
      createHost: async () => {
        const client = new SharedHostConnection(await connectLocalChannel(desktopPaths().stateRoot));
        await client.initialize();
        const transport = client.transport();
        return {
          transport,
          paired: async () => { await client.takeControl(desktopText("手机访问", "Mobile access")); },
          revoked: () => { void client.call("control.release").catch(() => {}); },
          close: async () => { await transport.close(); await client.close(); },
        };
      },
      isTrustedSender,
      profileDirectory: join(app.getPath("userData"), "mobile-access"),
      rendererDirectory: layout.rendererDist,
    });
    mobileAccess = mobile;
    const startupIpc = registerStartupProgressIpc({
      ipcMain, current: startupProgress.current, windowContents: (window as BrowserWindow).webContents,
      trustedUrl: url => isTrustedRendererUrl(url, allowedOrigin),
    });
    pushStartup = startupIpc.push;
    const disposePerfProfile = registerPerfProfileIpc({
      ipcMain: {
        handle(channel, listener) {
          ipcMain.handle(channel, (event) => listener({ sender: event.sender }));
        },
        removeHandler(channel) {
          ipcMain.removeHandler(channel);
        },
        on(channel, listener) {
          ipcMain.on(channel, listener);
        },
        removeListener(channel, listener) {
          ipcMain.removeListener(channel, listener as never);
        },
      },
      isTrustedSender,
      service: perfProfiles,
    });
    const remoteIpc = registerRemoteIpc({ ipc: ipcMain, manager: remoteConnections, isTrusted: isTrustedSender, installRuntime: async id => {
      const picked = await dialog.showOpenDialog(window, { title: desktopText("选择匹配远端系统的签名 Runtime ZIP", "Select Signed Runtime ZIP Matching the Remote OS"), properties: ["openFile"], filters: [{ name: "OMP Studio Runtime", extensions: ["zip"] }] });
      if (picked.canceled || !picked.filePaths[0]) return { installed: false };
      if (remoteTerminals.hasTarget(id) || tmux.hasTarget(id)) throw new Error(desktopText("请先关闭这个 SSH 目标的终端，再安装 Runtime", "Close terminals for this SSH target before installing the Runtime"));
      await installRemoteRuntime(remoteConnections, id, picked.filePaths[0], trustedKeys);
      return { installed: true };
    } });
    const disposeChrome = registerTitleBarOverlayIpc({
      isTrustedSender,
      hasTitleBarOverlay: sender => (sender === window.webContents && canRecolorTitleBarOverlay(process.platform)) || floatingWindows.hasTitleBarOverlay(sender),
      onTheme: (sender, payload) => {
        if (sender !== window.webContents) return;
        lastMainThemePayload = payload;
        floatingWindows.updateTheme(payload);
        if (payload.theme !== persistedTheme) {
          persistedTheme = payload.theme;
          void writePersistedWindowTheme(desktopPaths().stateRoot, payload.theme).catch(() => undefined);
        }
      },
    });
    const resyncNativeOverlay = (): void => {
      if (!canRecolorTitleBarOverlay(process.platform) || window.isDestroyed()) return;
      applyTitleBarOverlay(window, lastMainThemePayload, process.platform, { overlay: true });
    };
    window.on("maximize", resyncNativeOverlay);
    window.on("unmaximize", resyncNativeOverlay);
    window.on("restore", resyncNativeOverlay);
    windowControls = registerWindowControlsIpc({
      ipc: ipcMain,
      isTrustedSender,
      windowFromSender: sender => BrowserWindow.fromWebContents(sender),
    });
    windowControls.attach(window, { customChrome: usesCustomWindowControls(process.platform) });
    const disposeLanguage = registerDesktopLanguageIpc({ isTrustedSender });
    taskbarController = createTaskbarController({
      platform: process.platform,
      locale: getDesktopLanguage(),
      initialPrefs: shellPrefs,
      surface: createWindowTaskbarSurface({
        window: window as BrowserWindow,
        app,
        createImageFromBuffer: (buf) => nativeImage.createFromBuffer(buf),
      }),
    });
    const onAppFocusChange = (): void => {
      taskbarController?.setFocused(BrowserWindow.getFocusedWindow() !== null);
    };
    app.on("browser-window-focus", onAppFocusChange);
    app.on("browser-window-blur", onAppFocusChange);
    onAppFocusChange();
    const disposeNotify = registerChromeNotifyIpc({
      isTrustedSender,
      service: notificationService,
      onAttentionSync: (snapshot) => {
        latestAttention = snapshot;
        taskbarController?.setAttention(snapshot);
        trayRef?.setAttention?.(snapshot);
        syncBackgroundThrottling();
      },
      getShellPrefs: () => shellPrefs,
      onShellPrefsPatch: updateShellPrefs,
    });
    syncBackgroundThrottling();
    const disposeOpenUrl = registerChromeOpenUrlIpc({
      ipcMain: {
        handle(channel, listener) {
          ipcMain.handle(channel, (event, payload: unknown) => listener({ sender: event.sender }, payload));
        },
        removeHandler(channel) {
          ipcMain.removeHandler(channel);
        },
      },
      isTrustedSender,
      openExternal: (url) => shell.openExternal(url),
    });
    const disposeProviderIcon = registerProviderIconIpc({
      ipcMain: {
        handle(channel, listener) {
          ipcMain.handle(channel, (event, payload: unknown) => listener({ sender: event.sender }, payload));
        },
        removeHandler(channel) {
          ipcMain.removeHandler(channel);
        },
      },
      isTrustedSender,
      // Electron's net honours the system proxy; no cookies are needed for a public site icon.
      fetch: (url, init) => net.fetch(url, { signal: init.signal, credentials: "omit", redirect: "error" }),
      shrink: (bytes) => {
        const image = nativeImage.createFromBuffer(Buffer.from(bytes));
        if (image.isEmpty()) return undefined;
        const size = image.getSize();
        return new Uint8Array((size.width > 64 || size.height > 64 ? image.resize(size.width >= size.height ? { width: 64, quality: "best" } : { height: 64, quality: "best" }) : image).toPNG());
      },
    });
    const disposeMetrics = registerChromeMetricsIpc({
      ipcMain: {
        handle(channel, listener) {
          ipcMain.handle(channel, (event, payload: unknown) => listener({ sender: event.sender }, payload));
        },
        removeHandler(channel) {
          ipcMain.removeHandler(channel);
        },
      },
      isTrustedSender,
      actions: {
        appMetrics: () => app.getAppMetrics(),
        platform: process.platform,
        privateWorkingSets: windowsPrivateWorkingSets,
        now: () => new Date(),
      },
    });
    const disposePerformance = registerChromePerformanceIpc({ ipcMain, isTrustedSender, emit: logRendererPerformance });
    const disposeMediaAccess = registerMediaAccessIpc({
      ipcMain: {
        handle(channel, listener) {
          ipcMain.handle(channel, (event) => listener({ sender: event.sender }));
        },
        removeHandler(channel) {
          ipcMain.removeHandler(channel);
        },
      },
      isTrustedSender,
      platform: process.platform,
      preferences: systemPreferences,
      openExternal: (url) => shell.openExternal(url),
    });
    const refreshWindowVisibility = () => {
      const visible = windowSurface.isVisible() && !windowSurface.isMinimized();
      const id = window.webContents.id;
      dictationAudio.setVisible(id, visible);
      if (!visible) { liveAudio.disposeWindow(id); browserObservation.disposeWindow(id); prediction.disposeWindow(id); }
    };
    const retainDictation = () => dictationAudio.retainWindow(window.webContents.id);
    const cancelRemotePreparation = () => { void remoteIpc.cancelPending().catch(() => {}); };
    const cancelRemoteNavigation = (_event: unknown, _url: string, isInPlace: boolean, isMainFrame: boolean) => { if (isMainFrame && !isInPlace) cancelRemotePreparation(); };
    const releaseBrowserObservation = () => browserObservation.disposeWindow(window.webContents.id);
    window.on("show", refreshWindowVisibility);
    window.on("hide", refreshWindowVisibility);
    window.on("minimize", refreshWindowVisibility);
    window.on("restore", refreshWindowVisibility);
    window.webContents.on("did-start-navigation", cancelRemoteNavigation);
    window.webContents.on("destroyed", releaseBrowserObservation);
    window.webContents.on("destroyed", cancelRemotePreparation);
    ipcMain.handle(CONVERSATION_VIEW_CHANNEL, async ({ sender }, input: unknown) =>
      !sender.isDestroyed() && isTrustedLocalSender(sender) && (await hostFactory.connection()).call("view.report", input));
    const logsDirectory = defaultHostLogsDirectory();
    const disposeLogs = registerChromeLogsIpc({
      ipcMain: {
        handle(channel, listener) {
          ipcMain.handle(channel, (event, payload: unknown) => listener({ sender: event.sender }, payload));
        },
        removeHandler(channel) {
          ipcMain.removeHandler(channel);
        },
      },
      isTrustedSender,
      actions: {
        logsDirectory,
        mkdirLogs: () => mkdir(logsDirectory, { recursive: true }).then(() => undefined),
        openDirectory: () => shell.openPath(logsDirectory),
        listBasenames: async () => {
          const entries = await readdir(logsDirectory, { withFileTypes: true });
          return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
        },
        readFile: (name) => readFile(join(logsDirectory, name), "utf8"),
        async showSaveDialog(sender, options) {
          const owner = BrowserWindow.fromWebContents(sender as WebContents);
          const dialogOptions = {
            title: desktopText("导出 Host 日志", "Export Host Logs"),
            defaultPath: options.defaultPath,
            filters: [{ name: desktopText("文本文件", "Text Files"), extensions: ["txt"] }],
          };
          const picked = owner
            ? await dialog.showSaveDialog(owner, dialogOptions)
            : await dialog.showSaveDialog(dialogOptions);
          return { canceled: picked.canceled, ...(picked.filePath === undefined ? {} : { filePath: picked.filePath }) };
        },
        writeFile(filePath, text) {
          return writeFile(filePath, text, "utf8");
        },
      },
    });
    const disposeServiceDefinitions = registerServiceDefinitionsIpc({ ipcMain, isTrustedSender: isTrustedLocalSender,
      store: new ServiceDefinitionStore(join(app.getPath("userData"), "service-definitions.enc"), {
        available: () => safeStorage.isEncryptionAvailable(),
        encrypt: value => safeStorage.encryptString(value), decrypt: value => safeStorage.decryptString(value),
      }),
    });
    const disposeProfile = registerChromeProfileIpc({ isTrustedSender });
    const disposeArtifacts = registerArtifactIpc({
      ipcMain,
      isTrustedSender: isTrustedLocalSender,
      library: activeArtifactLibrary,
      async chooseDirectory(sender) {
        const owner = BrowserWindow.fromWebContents(sender as WebContents);
        const options = { title: desktopText("产物保存位置", "Artifact Save Location"), properties: ["openDirectory", "createDirectory"] as Array<"openDirectory" | "createDirectory"> };
        const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
        return result.canceled ? undefined : result.filePaths[0];
      },
      async chooseFile(sender, kind) {
        const owner = BrowserWindow.fromWebContents(sender as WebContents);
        const extensions = kind === "graphic" ? ["svg", "mermaid", "mmd", "chart", "obj", "ply", "wrl", "x3dv", "stl", "gltf", "glb", "usda", "zip"] : kind === "image" ? ["png", "jpg", "jpeg", "webp", "gif", "svg"] : kind === "audio" ? ["wav", "mp3", "ogg", "opus", "flac"] : kind === "video" ? ["mp4", "webm"] : kind === "recording" ? ["ompcast", "studiocast"] : ["*"];
        const options = { title: desktopText("导入文件", "Import File"), properties: ["openFile"] as Array<"openFile">, filters: [{ name: kind, extensions }] };
        const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
        return result.canceled ? undefined : result.filePaths[0];
      },
      async chooseExport(sender, name) {
        const owner = BrowserWindow.fromWebContents(sender as WebContents);
        const options = { title: desktopText("另存为", "Save As"), defaultPath: name };
        const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
        return result.canceled ? undefined : result.filePath;
      },
    });
    const disposeSkillshareTokens = registerSkillshareTokenIpc({ ipcMain, isTrustedSender: isTrustedLocalSender, directory: activeMediaDirectory });
    const disposeMediaUploads = registerMediaUploadIpc({ ipcMain, isTrustedSender: isTrustedLocalSender, manager: mediaUploads });
    const disposeDictationAudio = registerDictationAudioIpc({ ipcMain, isTrustedSender: isTrustedLocalSender, manager: dictationAudio, isVisible: sender => { const owner = BrowserWindow.fromWebContents(sender as WebContents); return !!owner && owner.isVisible() && !owner.isMinimized(); } });
    const disposeLiveAudio = registerLiveAudioIpc({ ipcMain, isTrustedSender: isTrustedLocalSender, manager: liveAudio, isVisible: sender => { const owner = BrowserWindow.fromWebContents(sender as WebContents); return !!owner && owner.isVisible() && !owner.isMinimized(); } });
    const disposePrediction = registerPredictionIpc({ipcMain,isTrustedSender: isTrustedLocalSender,manager:prediction,isVisible:sender=>{const owner=BrowserWindow.fromWebContents(sender as WebContents);return !!owner&&owner.isVisible()&&!owner.isMinimized();}});
    const disposeBrowserObservation = registerBrowserObservationIpc({ ipcMain, isTrustedSender: isTrustedLocalSender, manager: browserObservation, isVisible: sender => { const owner = BrowserWindow.fromWebContents(sender as WebContents); return !!owner && owner.isVisible() && !owner.isMinimized(); } });
    const disposeManagedBrowser = registerManagedBrowserIpc({ ipcMain, isTrustedSender, isLocal: () => true, manager: managedBrowser });
    const disposeComputerCapture = registerComputerCaptureIpc({ ipcMain, isTrustedSender: isTrustedLocalSender, directory: activeMediaDirectory, isVisible: sender => { const owner = BrowserWindow.fromWebContents(sender as WebContents); return !!owner && owner.isVisible() && !owner.isMinimized(); } });
    const disposeComputerFrames = registerComputerFrameIpc({
      ipcMain,
      store: new ComputerFrameStore({ directory: activeMediaDirectory, library: activeArtifactLibrary }),
      isTrustedSender: isTrustedLocalSender,
      isVisible: sender => { const owner = BrowserWindow.fromWebContents(sender as WebContents); return !!owner && owner.isVisible() && !owner.isMinimized(); },
    });
    const disposeImage = registerChromeImageIpc({
      ipcMain: {
        handle(channel, listener) {
          ipcMain.handle(channel, (event, payload: unknown) => listener({ sender: event.sender }, payload));
        },
        removeHandler(channel) {
          ipcMain.removeHandler(channel);
        },
      },
      isTrustedSender,
      actions: {
        copyImageToClipboard(bytes) {
          const image = nativeImage.createFromBuffer(Buffer.from(bytes));
          if (image.isEmpty()) return false;
          clipboard.writeImage(image);
          return true;
        },
        async showSaveDialog(sender, options) {
          const owner = BrowserWindow.fromWebContents(sender as WebContents);
          const dialogOptions = {
            title: desktopText("保存图片", "Save Image"),
            defaultPath: options.defaultPath,
            filters: options.filters.map((filter) => ({
              name: filter.name,
              extensions: [...filter.extensions],
            })),
          };
          const result = owner
            ? await dialog.showSaveDialog(owner, dialogOptions)
            : await dialog.showSaveDialog(dialogOptions);
          return {
            canceled: result.canceled === true,
            ...(typeof result.filePath === "string" ? { filePath: result.filePath } : {}),
          };
        },
        writeFile(filePath, bytes) {
          return writeFile(filePath, bytes);
        },
      },
    });
    const disposeTerminal = registerTerminalIpc({
      shared: () => hostFactory.connection(),
      ipcMain: {
        handle(channel, listener) {
          ipcMain.handle(channel, (event, payload: unknown) => listener({ sender: event.sender }, payload));
        },
        removeHandler(channel) {
          ipcMain.removeHandler(channel);
        },
      },
      isTrustedSender,
      manager: terminalManager,
      remote: remoteTerminals,
      tmux,
      activeRemote: () => remoteConnections.activeId,
      resolveWorkspaceCwd: workspaceId => hostFactory.resolveWorkspaceCwd(workspaceId),
      recordings: terminalRecordings,
    });
    fileViewerIpc = registerFileViewerIpc({
      ipc: ipcMain, trusted: isTrustedSender, resources: fileResources!,
      office: new OfficeComponent(join(app.getPath("userData"), "components", "office-preview"), trustedKeys),
      pickExport: async name => { const result = await dialog.showSaveDialog({ defaultPath: name }); return result.canceled ? undefined : result.filePath; },
      show: sender => {
        const owner = sender ? BrowserWindow.fromWebContents(sender as WebContents) : null;
        const targetWindow = owner && !owner.isDestroyed() ? owner : window;
        if (targetWindow.isMinimized()) targetWindow.restore();
        targetWindow.show();
        targetWindow.focus();
      },
    });
    const disposeWorkspaceShell = registerWorkspaceShellIpc({
      ipcMain: {
        handle(channel, listener) {
          ipcMain.handle(channel, (event, payload: unknown) => listener({ sender: event.sender }, payload));
        },
        removeHandler(channel) {
          ipcMain.removeHandler(channel);
        },
      },
      isTrustedSender,
      actions: {
        resolveWorkspaceCwd: async (workspaceId, targetId) => {
          const distro = wslDistro(targetId);
          if (!distro) return hostFactory.resolveWorkspaceCwd(workspaceId);
          const { path } = await remoteConnections.get(targetId!).transport.peer.request<{ path: string }>("workspace.path", { workspaceId });
          return wslUncPath(distro, path);
        },
        openInExternalEditor,
        revealInFileManager: async (cwd) => {
          const error = await shell.openPath(cwd);
          if (error.length > 0) throw new Error(error);
        },
        resolveDroppedPaths: (cwd, paths) => resolveDroppedPaths(cwd, paths),
        openFile: async (cwd, target) => openAbsoluteFile(await resolveWorkspaceFileTarget(cwd, target)),
        openFileWith: async (cwd, target, openerId) => openAbsoluteFileWith(await resolveWorkspaceFileTarget(cwd, target), target.kind, openerId, wslDistro(target.targetId)),
        revealFileInFileManager: async (cwd, target) => revealAbsoluteFile(await resolveWorkspaceFileTarget(cwd, target), target.kind),
        systemFileOpen: async input => openAbsoluteFile((await resolveSystemShellTarget(input.path)).path),
        systemFileOpenWith: async input => { const target = await resolveSystemShellTarget(input.path); return openAbsoluteFileWith(target.path, target.kind, input.openerId); },
        systemFileReveal: async input => { const target = await resolveSystemShellTarget(input.path); return revealAbsoluteFile(target.path, target.kind); },
        resolveFileAbsolutePath: async (cwd, target) => {
          const path = await resolveWorkspaceFileTarget(cwd, target);
          const distro = wslDistro(target.targetId);
          return distro ? wslLinuxPath(distro, path) : path;
        },
        listFileOpeners,
        async pickDirectory(sender) {
          const owner = BrowserWindow.fromWebContents(sender as WebContents);
          const options: Electron.OpenDialogOptions = {
            title: desktopText("选择会话工作目录", "Choose a Session Working Directory"),
            properties: ["openDirectory"],
          };
          const picked = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
          return picked.canceled ? undefined : picked.filePaths[0];
        },
        async pickPlanSavePath(cwd) {
          const picked = await dialog.showSaveDialog({
            title: desktopText("保存计划", "Save Plan"),
            defaultPath: join(cwd, "PLAN.md"),
            filters: [{ name: "Markdown", extensions: ["md"] }],
          });
          if (picked.canceled || picked.filePath === undefined || picked.filePath.length === 0) {
            return { status: "cancelled" };
          }
          return planSaveRelativeTarget(cwd, picked.filePath);
        },
      },
    });
    const disposeUpdates = registerChromeUpdatesIpc({
      ipcMain: {
        handle(channel, listener) {
          ipcMain.handle(channel, (event, payload: unknown) => listener({ sender: event.sender }, payload));
        },
        removeHandler(channel) {
          ipcMain.removeHandler(channel);
        },
      },
      isTrustedSender,
      send: (channel, payload) => {
        if (!window.webContents.isDestroyed()) {
          window.webContents.send(channel, payload);
        }
      },
      prefs: createUpdatePrefsStore({ appDataDirectory: join(app.getPath("appData"), "omp-studio") }),
      stagingRoot: desktopPaths().legacyStagingRoot,
      trustedKeys,
      platform: `${process.platform}-${process.arch}`,
      runtime: { electron: process.versions.electron, modules: process.versions.modules, nodePty: NODE_PTY_VERSION },
      pendingArtifact: { peek: () => undefined, set: async directory => { await (await hostFactory.connection()).call("runtime.artifact", directory); } },
      showOpenDialog: (options) => dialog.showOpenDialog(window, options),
      appVersion: layout.effectiveVersion,
      bundledAppVersion: app.getVersion(),
      ...(layout.payloadVersion === undefined ? {} : { payloadVersion: layout.payloadVersion }),
      appPayloadInstaller,
      isBusy: () => hostFactory.isBusy(),
      relaunch: (options) => app.relaunch(options),
      openPath: (path) => shell.openPath(path),
      rollbackRuntime: async () => {
        await hostFactory.rollbackRuntime();
        app.relaunch({ args: relaunchArguments(process.argv), ...(appImage ? { execPath: appImage } : {}) });
        app.quit();
      },
      pruneRuntimes: () => hostFactory.pruneRuntimes(),
      quit: () => app.quit(),
      getInstalledRuntimeVersion: async () => {
        const installDir =
          runtimeInstallLayout?.installDirectory ?? join(app.getPath("appData"), "omp-studio", "runtimes");
        try {
          const raw = await readFile(join(installDir, "current.json"), "utf8");
          const parsed = JSON.parse(raw) as { runtimeVersion?: string };
          return typeof parsed.runtimeVersion === "string" ? parsed.runtimeVersion : undefined;
        } catch {
          return undefined;
        }
      },
    });
    const disposeUnifiedUpdates = updateCoordinator ? registerUnifiedUpdatesIpc({ ipcMain, isTrustedSender }, updateCoordinator, updatesInitialized) : undefined;
    const disposeAppUpdate = registerChromeAppUpdateIpc({
      ipcMain: {
        handle(channel, listener) {
          ipcMain.handle(channel, (event, payload: unknown) => listener({ sender: event.sender }, payload));
        },
        removeHandler(channel) {
          ipcMain.removeHandler(channel);
        },
      },
      isTrustedSender,
      currentVersion: layout.effectiveVersion,
    });
    rendererWindow = window;
    // Close hides to the tray (streaming keeps running in background); the
    // real quit path releases this through `isQuitting`.
    // macOS always hides to the Dock; a full-screen window leaves its Space first.
    window.on("close", (event) => handleMainWindowClose(event, {
      platform: process.platform, quitting: context.isQuitting(), closeToTray: closeToTrayEnabled,
      closeWindowBehavior: shellPrefs.closeWindowBehavior,
      hasFloatingWindows: floatingWindows.hasWindows(), requestQuit: () => application.requestQuit(),
      hide: () => {
        if (process.platform === "darwin" && window.isFullScreen()) {
          window.once("leave-full-screen", () => window.hide());
          window.setFullScreen(false);
        } else {
          window.hide();
        }
        trayRef?.notifyHiddenToTray?.();
      },
    }));
    window.webContents?.on?.("did-fail-load", (_event: unknown, errorCode: number, errorDescription: string, validatedURL: string) => {
      console.error(`[omp-studio] renderer failed to load (${errorCode}): ${errorDescription} ${validatedURL}`);
    });
    window.webContents?.on?.("console-message", (event) => {
      if (event.level !== "warning" && event.level !== "error") return;
      console.error(`[omp-studio] renderer console ${event.sourceId}:${event.lineNumber}: ${event.message}`);
    });
    const windowId = window.id;
    const recovery = createRendererRecovery({
      active: () => !context.isQuitting() && !window.isDestroyed() && !window.webContents.isDestroyed(),
      visible: () => window.isVisible() && !window.isMinimized(),
      load: () => loadRendererTarget(window, target),
      loaded: syncBackgroundThrottling,
      askReload: async () => {
        const result = await dialog.showMessageBox(window, {
          type: "warning", title: desktopText("恢复 OMP Studio 窗口", "Recover OMP Studio window"),
          message: desktopText("工作台暂时无法显示。要重新加载窗口吗？", "The workbench could not be displayed. Reload the window?"),
          detail: desktopText("重新加载窗口会重新连接后台会话。选择“稍后”后，可重新打开窗口再试。", "Reloading reconnects to your background sessions. Choose Later to try again when you reopen the window."),
          buttons: [desktopText("重新加载", "Reload"), desktopText("稍后", "Later")], defaultId: 0, cancelId: 1, noLink: true,
        });
        return result.response === 0;
      },
      log: (level, message) => hostFactory.log.write(level, "desktop.renderer", `windowId=${windowId} ${message}`),
    });
    const rendererGone = (_event: Electron.Event, details: Electron.RenderProcessGoneDetails) => {
      payloadHealth.failed();
      cancelRemotePreparation();
      retainDictation();
      releaseBrowserObservation();
      recovery.gone(details.reason, details.exitCode);
    };
    const offerRecovery = () => { void recovery.opened(); };
    window.webContents.on("render-process-gone", rendererGone);
    window.on("show", offerRecovery);
    window.on("restore", offerRecovery);
    void recovery.start();
    return {
      show: () => {
        if (windowSurface.isMinimized()) windowSurface.restore();
        if (!windowSurface.isVisible()) windowSurface.show();
        windowSurface.focus();
        offerRecovery();
      },
      focus: () => {
        if (windowSurface.isMinimized()) windowSurface.restore();
        windowSurface.focus();
      },
      close: () => {
        windowSurface.close();
      },
      dispose: () => {
        recovery.dispose();
        window.webContents.removeListener("render-process-gone", rendererGone);
        window.removeListener("show", offerRecovery);
        window.removeListener("restore", offerRecovery);
        clearTimeout(gpuStatusFallback);
        floatingWindows.dispose();
        screen.removeListener("display-removed", onDisplayRemoved);
        disposeUpdates.dispose();
        disposeUnifiedUpdates?.();
        updateCoordinator?.dispose();
        disposeAppUpdate.dispose();
        payloadHealth.dispose();
        fileViewerIpc?.dispose(); fileViewerIpc = undefined;
        disposeWorkspaceShell.dispose();
        disposeTerminal.dispose();
        disposeImage.dispose();
        disposeArtifacts.dispose();
        disposeMediaUploads.dispose();
        disposeSkillshareTokens.dispose();
        disposeDictationAudio.dispose();
        disposeLiveAudio.dispose();
        disposePrediction.dispose();
        disposeBrowserObservation.dispose();
        disposeManagedBrowser.dispose();
        disposeComputerCapture.dispose();
        disposeComputerFrames.dispose();
        disposeServiceDefinitions.dispose();
        disposeMemoryCredentials.dispose();
        disposeLogs.dispose();
        disposeMetrics.dispose();
        disposePerformance.dispose();
        disposePerfProfile.dispose();
        startupIpc.dispose();
        pushStartup = undefined;
        disposeMediaAccess.dispose();
        ipcMain.removeHandler(CONVERSATION_VIEW_CHANNEL);
        window.removeListener("show", refreshWindowVisibility);
        window.removeListener("hide", refreshWindowVisibility);
        window.removeListener("minimize", refreshWindowVisibility);
        window.removeListener("restore", refreshWindowVisibility);
        window.webContents.removeListener("did-start-navigation", cancelRemoteNavigation);
        window.webContents.removeListener("destroyed", releaseBrowserObservation);
        window.webContents.removeListener("destroyed", cancelRemotePreparation);
        disposeProfile();
        disposeOpenUrl.dispose();
        disposeProviderIcon.dispose();
        app.removeListener("browser-window-focus", onAppFocusChange);
        app.removeListener("browser-window-blur", onAppFocusChange);
        taskbarController?.clear();
        taskbarController = null;
        disposeNotify();
        window.removeListener("maximize", resyncNativeOverlay);
        window.removeListener("unmaximize", resyncNativeOverlay);
        window.removeListener("restore", resyncNativeOverlay);
        windowControls?.dispose();
        disposeLanguage();
        disposeChrome();
        remoteIpc.dispose();
        mobile.dispose();
        webAccess.dispose();
        ipc.dispose();
      },
    };
  };

  // App Nap would throttle a turn streaming in a window closed to the Dock.
  const stopAppNapGuard = process.platform === "darwin"
    ? startAppNapGuard({ isBusy: () => hostFactory.isBusy(), blocker: powerSaveBlocker })
    : undefined;

  const application = createDesktopApplication({
    confirmInputExit: async () => {
      const options = {
        type: "question" as const,
        title: desktopText("退出 OMP Studio？", "Quit OMP Studio?"),
        message: desktopText("退出应用将结束本机正在执行的任务。", "Quitting ends work running in this application."),
        buttons: [desktopText("取消", "Cancel"), desktopText("退出应用", "Quit application")],
        defaultId: 0, cancelId: 0, noLink: true,
      };
      const picked = rendererWindow && !rendererWindow.isDestroyed()
        ? await dialog.showMessageBox(rendererWindow, options) : await dialog.showMessageBox(options);
      return picked.response === 1;
    },
    showRepeatExitHint: () => {
      notificationService.notifySystem(
        "OMP Studio",
        desktopText("再次执行退出操作以退出应用", "Repeat the quit action to exit the application"),
        { force: true },
      );
    },
    confirmBeforeQuit: () => fileViewerIpc?.requestClose() ?? Promise.resolve(true),
    beforeShutdown: async () => {
      updateCoordinator?.dispose();
      notificationService.dispose();
      setActiveNotificationService(undefined);
      await mobileAccess?.stop();
      await managedBrowser?.dispose();
      remoteTerminals.disposeAll();
      await tmux.disposeAll();
      await remoteConnections.close();
      remoteVault.close();
      desktopSwap?.cleanExit();
      stopAppNapGuard?.();
      dictationAudio.dispose();
      liveAudio.dispose();
      browserObservation.dispose();
      prediction.dispose();
      mediaUploads.dispose();
      await terminalRecordings.dispose();
    },
    hostFactory,
    createWindow,
    platform: process.platform,
    ...(process.platform === "darwin"
      ? {
          onActivate: (listener: () => void) => {
            app.on("activate", listener);
          },
          onSystemShutdown: (listener: (event: { preventDefault(): void }) => void) => {
            // Electron passes an event whose preventDefault() delays the shutdown; its typings omit it.
            const onShutdown = (event: { preventDefault(): void }): void => listener({ preventDefault: () => event.preventDefault() });
            powerMonitor.on("shutdown", onShutdown as unknown as () => void);
          },
        }
      : {}),
    requestSingleInstanceLock: () => app.hasSingleInstanceLock(),
    onSingleInstanceAcquired: () => {
      desktopSwap?.started(process.pid);
    },
    onSecondInstance: (listener) => {
      app.on("second-instance", listener);
    },
    onBeforeQuit: (listener) => {
      app.on("before-quit", (event: { preventDefault(): void }) => {
        listener({ preventDefault: () => event.preventDefault() });
      });
    },
    onAllWindowsClosed: (listener) => {
      app.on("window-all-closed", listener);
    },
    createTray: ({ openWindow, requestQuit }) => {
      // Tray construction can fail on Linux. A successful object still does
      // not prove visibility; handleMainWindowClose owns the close policy.
      try {
        const iconForTone = createTrayToneIconProvider<NativeImage>((buf, opts) => nativeImage.createFromBitmap(buf, opts));
        const tray = createAppTray({
          electron: {
            createImageFromPath: (iconPath) => nativeImage.createFromPath(iconPath),
            buildMenu: (template) => Menu.buildFromTemplate([...template]),
            createTrayFromImage: (image) => {
              const electronTray = new Tray(image as NativeImage);
              return {
                setToolTip: (toolTip: string) => electronTray.setToolTip(toolTip),
                setContextMenu: (menu: object) => electronTray.setContextMenu(menu as Menu),
                setTitle: (title: string) => { if (typeof electronTray.setTitle === "function") electronTray.setTitle(title); },
                setImage: (next: object) => electronTray.setImage(next as NativeImage),
                on: (event: "click", listener: () => void) => electronTray.on(event, listener),
                displayBalloon: (options: { icon?: object; title: string; content: string }) =>
                  electronTray.displayBalloon({ ...options, icon: image as NativeImage }),
                isDestroyed: () => electronTray.isDestroyed(),
                destroy: () => electronTray.destroy(),
              };
            },
          },
          iconPath: resolveTrayIconPath({ appPath: app.getAppPath(), platform: process.platform }),
          persistRoot: resolveProfilePersistRoot(app.getPath("appData")),
          locale: getDesktopLanguage(),
          initialPrefs: shellPrefs,
          onOpen: openWindow,
          onQuit: requestQuit,
          onNewChat: () => {
            openWindow();
            sendShellAction({ kind: "new-chat" });
          },
          onOpenSession: (session) => {
            openWindow();
            sendShellAction({
              kind: "navigate",
              target: {
                workspaceId: session.workspaceId,
                sessionId: session.sessionId,
                ...(session.targetId === undefined ? {} : { targetId: session.targetId }),
                route: "workbench",
                ...(session.waitKind === "plan"
                  ? { focusKind: "plan" as const }
                  : session.waitKind === "pty"
                    ? { panel: "terminal", focusKind: "pty" as const }
                    : session.phase === "waiting"
                      ? { focusKind: "interaction" as const }
                      : {}),
              },
            });
          },
          onToggleDnd: (enabled) => {
            updateShellPrefs({ notifyDoNotDisturb: enabled });
            sendShellAction({ kind: "toggle-dnd", enabled });
          },
          onFirstHideNotify: (copy) => {
            notificationService.notifySystem(copy.title, copy.content, { force: true, dedupeKey: "tray:first-hide" });
          },
          iconForTone: (tone, base) => iconForTone(tone, base as NativeImage),
        });
        if (tray === undefined) {
          console.log("[omp-studio] tray unavailable; window close keeps quit behavior");
          return undefined;
        }
        if (latestAttention !== null) tray.setAttention?.(latestAttention);
        closeToTrayEnabled = true;
        trayRef = tray;
        return tray;
      } catch (error) {
        if (process.platform !== "linux") throw error;
        console.warn(`[omp-studio] tray unavailable: ${String(error)}`);
        return undefined;
      }
    },
    confirmQuitWhileBusy: async (context) => {
      const options = quitBusyMessageBoxOptions(quitBusyDialogStrings(getDesktopLanguage(), context));
      const owner = rendererWindow !== null && !rendererWindow.isDestroyed() ? rendererWindow : undefined;
      const picked = owner !== undefined
        ? await dialog.showMessageBox(owner, options)
        : await dialog.showMessageBox(options);
      return picked.response === 1;
    },
    quit: () => {
      app.quit();
    },
    log: (message) => {
      console.log(`[omp-studio] ${message}`);
    },
  });

  const applyAppMenu = (locale: string): void => {
    if (process.platform !== "darwin") return;
    const sendMenuCommand = (command: AppMenuCommand): void => {
      const target = rendererWindow;
      if (target === null || target.isDestroyed()) return;
      if (!target.isVisible()) target.show();
      target.webContents.send(APP_MENU_COMMAND_CHANNEL, command);
    };
    Menu.setApplicationMenu(Menu.buildFromTemplate(buildApplicationMenuTemplate({
      isPackaged: app.isPackaged,
      locale,
      dispatch: sendMenuCommand,
      openRepository: () => { void shell.openExternal(PROJECT_REPOSITORY_URL); },
      requestQuit: () => application.requestQuit(),
    })));
  };

  if (process.platform === "darwin") {
    app.setAboutPanelOptions({ applicationName: "OMP Studio", applicationVersion: app.getVersion(), copyright: "Copyright © 2026 OMP Studio" });
    applyAppMenu(getDesktopLanguage());
  }

  onDesktopLanguageChange((locale) => {
    trayRef?.setLocale?.(locale);
    taskbarController?.setLocale(locale);
    applyAppMenu(locale);
  });

  await Promise.all([application.start(), updatesInitialized]);
  if (application.acquiredLock) updateCoordinator?.startBackground();
}

main().catch((error: unknown) => {
  console.error(`[omp-studio] fatal startup failure: ${String(error)}`);
  app.exit(1);
});
