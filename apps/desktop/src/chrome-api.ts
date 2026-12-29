import { FILE_VIEWER_CHANNELS, type FileViewerDesktopApi } from "./file-viewer-shared.js";
import { PREDICTION_CHANNELS, type PredictionAttach, type PredictionControl, type PredictionResult, type PredictionEvent } from "./prediction-shared.js";
import { FLOAT_WINDOW_CHANNELS, type FloatWindowPrepare, type FloatWindowTicket, type FloatWindowControl, type FloatWindowEvent } from "./floating-windows-shared.js";
import { supportsNativeFloatChrome, usesCustomWindowControls } from "./platform/window-chrome.js";
import {
  WINDOW_CONTROLS_CHANNELS,
  type WindowControlAction,
  type WindowControlsState,
  type WindowMaximizeButtonRect,
} from "./window-controls-shared.js";
import { SKILLSHARE_TOKEN_CHANNEL, type SkillshareTokenReveal } from "./chrome-skillshare-shared.js";
import { LIVE_AUDIO_CHANNELS, type LiveAudioAttach, type LiveAudioChunk, type LiveAudioResult } from "./live-audio-shared.js";
import { DICTATION_AUDIO_CHANNELS, type DictationAudioApi, type DictationAudioAttach, type DictationAudioResult, type DictationDesktopEvent } from "./dictation-audio-shared.js";
import { BROWSER_OBSERVATION_CHANNELS, type BrowserObservationAttach, type BrowserObservationControl, type BrowserObservationEvent, type BrowserObservationResult } from "./browser-observation-shared.js";
import type { ManagedBrowserApi, ManagedBrowserEvent, ManagedBrowserState, BrowserPageInspection } from "@omp-studio/studio-protocol";
import { MANAGED_BROWSER_CHANNELS } from "./managed-browser-shared.js";
import { COMPUTER_FRAME_CHANNELS, type ComputerFrameRequest, type ComputerFrameReadResult, type ComputerFrameSaveResult } from "./computer-frames-shared.js";
import { CHROME_SERVICE_CHANNELS, type ServiceDefinitionResult, type ServiceDefinitionsInput } from "./chrome-services-shared.js";
import { PAYLOAD_HEALTH_CHANNEL, type PayloadHealthStatus } from "./payload-health-shared.js";
import { CHROME_ARTIFACT_CHANNELS, type ArtifactFileResult, type ArtifactImportInput, type ClipboardMediaPasteInput, type ClipboardMediaPasteResult } from "./chrome-artifacts-shared.js";
import { TITLEBAR_OVERLAY_CHANNEL } from "./titlebar-overlay-shared.js";
import { DESKTOP_LANGUAGE_CHANNEL, type DesktopLocale } from "./desktop-language-shared.js";
import { CHROME_PERFORMANCE_CHANNEL } from "./chrome-performance-shared.js";
import type { MemorySample } from "@omp-studio/studio-protocol";
import { CONVERSATION_VIEW_CHANNEL, type ConversationViewState } from "./conversation-views.js";
import {
  CHROME_ATTENTION_SYNC_CHANNEL,
  CHROME_NOTIFY_CHANNEL,
  CHROME_SHELL_ACTION_CHANNEL,
  CHROME_SHELL_PREFS_CHANNEL,
  CHROME_SHELL_PREFS_GET_CHANNEL,
  isDesktopShellAction,
  type ChromeNotifyInput,
  type DesktopAttentionSnapshot,
  type DesktopShellAction,
  type DesktopShellPrefs,
} from "./chrome-notify-shared.js";
import { CHROME_OPEN_URL_CHANNEL } from "./chrome-open-url-shared.js";
import { PROVIDER_ICON_CHANNEL, type ProviderIconResult } from "./provider-icon-shared.js";
import {
  CHROME_LOGS_CHANNELS,
  type ChromeLogsResult,
} from "./chrome-logs-shared.js";
import {
  CHROME_METRICS_CHANNELS,
  type ProcessMemorySample,
} from "./chrome-metrics-shared.js";
import {
  CHROME_IMAGE_CHANNELS,
  type ChromeImageInput,
  type ChromeImageResult,
} from "./chrome-image-shared.js";
import {
  CHROME_PROFILE_CHANNELS,
  type ChromeAvatarBytes,
  type ChromeAvatarSaveResult,
} from "./chrome-profile-shared.js";
import {
  CHROME_APP_UPDATE_CHANNELS,
  type AppUpdateInfo,
} from "./chrome-app-update-shared.js";
import {
  WORKSPACE_SHELL_IPC_CHANNELS,
  type FileOpenWithInput,
  type FileOpener,
  type PlanSavePathPickResult,
  type ResolvedDroppedPath,
  type WorkspaceFileActionResult,
  type WorkspaceFileTargetInput,
  type WorkspaceShellEditorResult,
  type SystemFileTargetInput,
  type SystemFileOpenWithInput,
} from "./workspace-shell-shared.js";
import {
  CHROME_UPDATES_CHANNELS,
  type ChromeUpdatesImportInput,
  type ChromeUpdatesPrefsSetInput,
  type UpdateApplyResult,
  type UpdateCheckResult,
  type UpdateImportResult,
  type UpdateProgressEvent,
  type UpdateStartResult,
} from "./chrome-updates-shared.js";
import type { UpdatePrefs } from "./update-prefs-store.js";
import { MEDIA_UPLOAD_CHANNELS, type MediaUploadInput, type MediaUploadResult } from "./media-upload-shared.js";
import { APP_MENU_COMMAND_CHANNEL, isAppMenuCommand, type AppMenuCommand } from "./app-menu-shared.js";
import { CHROME_MEDIA_ACCESS_CHANNELS, type MicrophoneAccess } from "./chrome-media-access-shared.js";
import { MEMORY_CREDENTIAL_CHANNELS, type MemoryCredentialInput, type MemoryCredentialResult } from "./memory-credentials-shared.js";

/** The OS the renderer runs on; anything but Windows and macOS reports "linux". */
export type ChromePlatform = "win32" | "darwin" | "linux";

export function chromePlatform(platform: string): ChromePlatform {
  return platform === "win32" || platform === "darwin" ? platform : "linux";
}

export interface IpcRendererLike {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  on(channel: string, listener: (event: unknown, ...args: unknown[]) => void): void;
  removeListener(channel: string, listener: (event: unknown, ...args: unknown[]) => void): void;
}

export interface WebUtilsLike {
  getPathForFile(file: File): string;
}

export function subscribeChannel<T>(
  ipc: IpcRendererLike,
  channel: string,
  listener: (payload: T) => void,
): () => void {
  const wrapped = (_event: unknown, payload: unknown): void => {
    listener(payload as T);
  };
  ipc.on(channel, wrapped);
  return () => {
    ipc.removeListener(channel, wrapped);
  };
}

export function createOmpStudioChromeApi(ipcRenderer: IpcRendererLike, webUtils?: WebUtilsLike, platform: string = process.platform) {
  return Object.freeze({
    files: Object.freeze<FileViewerDesktopApi>({
      open: input => ipcRenderer.invoke(FILE_VIEWER_CHANNELS.open, input) as ReturnType<FileViewerDesktopApi["open"]>,
      release: id => ipcRenderer.invoke(FILE_VIEWER_CHANNELS.release, id) as Promise<void>,
      export: input => ipcRenderer.invoke(FILE_VIEWER_CHANNELS.export, input) as Promise<boolean>,
      officeState: check => ipcRenderer.invoke(FILE_VIEWER_CHANNELS.officeState, check) as ReturnType<FileViewerDesktopApi["officeState"]>,
      officeInstall: () => ipcRenderer.invoke(FILE_VIEWER_CHANNELS.officeInstall) as ReturnType<FileViewerDesktopApi["officeInstall"]>,
      officeCancel: () => ipcRenderer.invoke(FILE_VIEWER_CHANNELS.officeCancel) as Promise<void>,
      officeUninstall: () => ipcRenderer.invoke(FILE_VIEWER_CHANNELS.officeUninstall) as ReturnType<FileViewerDesktopApi["officeUninstall"]>,
      officePreview: id => ipcRenderer.invoke(FILE_VIEWER_CHANNELS.officePreview, id) as ReturnType<FileViewerDesktopApi["officePreview"]>,
      onOfficeState: listener => subscribeChannel(ipcRenderer, FILE_VIEWER_CHANNELS.officeChanged, listener),
      setDirty: count => ipcRenderer.invoke(FILE_VIEWER_CHANNELS.dirty, count) as Promise<void>,
      onCloseRequested: listener => subscribeChannel(ipcRenderer, FILE_VIEWER_CHANNELS.closeRequested, listener),
      finishClose: (id, allow) => ipcRenderer.invoke(FILE_VIEWER_CHANNELS.finishClose, id, allow) as Promise<void>,
    }),
    prepareFloatWindow(input: FloatWindowPrepare): Promise<FloatWindowTicket> { return ipcRenderer.invoke(FLOAT_WINDOW_CHANNELS.prepare, input) as Promise<FloatWindowTicket>; },
    controlFloatWindow(input: FloatWindowControl): Promise<void> { return ipcRenderer.invoke(FLOAT_WINDOW_CHANNELS.control, input) as Promise<void>; },
    onFloatWindow(listener: (event: FloatWindowEvent) => void): () => void { return subscribeChannel(ipcRenderer, FLOAT_WINDOW_CHANNELS.changed, listener); },
    /** Fixed at preload time; renderer code reads it through `apps/renderer/src/platform.ts`. */
    platform: chromePlatform(platform),
    /** True when the renderer owns the minimize / maximize / close buttons (Windows). */
    usesCustomWindowControls: usesCustomWindowControls(chromePlatform(platform)),
    supportsFloatTopmost: supportsNativeFloatChrome(chromePlatform(platform)),
    windowControl(action: WindowControlAction): Promise<void> {
      return ipcRenderer.invoke(WINDOW_CONTROLS_CHANNELS.action, action) as Promise<void>;
    },
    getWindowControlsState(): Promise<WindowControlsState> {
      return ipcRenderer.invoke(WINDOW_CONTROLS_CHANNELS.getState) as Promise<WindowControlsState>;
    },
    setWindowMaximizeRect(rect: WindowMaximizeButtonRect | null): Promise<void> {
      return ipcRenderer.invoke(WINDOW_CONTROLS_CHANNELS.setMaximizeRect, rect) as Promise<void>;
    },
    onWindowControlsState(listener: (state: WindowControlsState) => void): () => void {
      return subscribeChannel<WindowControlsState>(ipcRenderer, WINDOW_CONTROLS_CHANNELS.stateChanged, listener);
    },
    /** macOS menu bar commands; ids outside the allowlist are dropped here. */
    onMenuCommand(listener: (command: AppMenuCommand) => void): () => void {
      return subscribeChannel<unknown>(ipcRenderer, APP_MENU_COMMAND_CHANNEL, (command) => {
        if (isAppMenuCommand(command)) listener(command);
      });
    },
    requestMicrophoneAccess(): Promise<MicrophoneAccess> {
      return ipcRenderer.invoke(CHROME_MEDIA_ACCESS_CHANNELS.microphone) as Promise<MicrophoneAccess>;
    },
    openMicrophoneSettings(): Promise<boolean> {
      return ipcRenderer.invoke(CHROME_MEDIA_ACCESS_CHANNELS.openMicrophoneSettings) as Promise<boolean>;
    },
    revealSkillshareToken(input: { secretId: string; sessionId: string }): Promise<SkillshareTokenReveal> { return ipcRenderer.invoke(SKILLSHARE_TOKEN_CHANNEL, input) as Promise<SkillshareTokenReveal>; },
    controlLiveAudio(input: import("./live-audio-shared.js").LiveAudioControl): Promise<LiveAudioResult> { return ipcRenderer.invoke(LIVE_AUDIO_CHANNELS.control, input) as Promise<LiveAudioResult>; },
    attachLiveAudio(input: LiveAudioAttach): Promise<LiveAudioResult> { return ipcRenderer.invoke(LIVE_AUDIO_CHANNELS.attach, input) as Promise<LiveAudioResult>; },
    attachDictationAudio(input: DictationAudioAttach): Promise<DictationAudioResult> { return ipcRenderer.invoke(DICTATION_AUDIO_CHANNELS.attach, input) as Promise<DictationAudioResult>; },
    controlDictationAudio(input: Parameters<DictationAudioApi["controlDictationAudio"]>[0]): Promise<DictationAudioResult> { return ipcRenderer.invoke(DICTATION_AUDIO_CHANNELS.input, input) as Promise<DictationAudioResult>; },
    appendDictationAudio(input: Parameters<DictationAudioApi["appendDictationAudio"]>[0]): Promise<DictationAudioResult> { return ipcRenderer.invoke(DICTATION_AUDIO_CHANNELS.chunk, input) as Promise<DictationAudioResult>; },
    drainDictationAudio(input: { audioId: string }): Promise<DictationAudioResult> { return ipcRenderer.invoke(DICTATION_AUDIO_CHANNELS.drain, input) as Promise<DictationAudioResult>; },
    getDictationRecovery(): Promise<DictationAudioResult> { return ipcRenderer.invoke(DICTATION_AUDIO_CHANNELS.recovery) as Promise<DictationAudioResult>; },
    replayDictationAudio(input: { audioId: string }): Promise<DictationAudioResult> { return ipcRenderer.invoke(DICTATION_AUDIO_CHANNELS.replay, input) as Promise<DictationAudioResult>; },
    retainDictationAudio(input: { audioId: string }): Promise<DictationAudioResult> { return ipcRenderer.invoke(DICTATION_AUDIO_CHANNELS.retain, input) as Promise<DictationAudioResult>; },
    releaseDictationAudio(input: { audioId: string }): Promise<DictationAudioResult> { return ipcRenderer.invoke(DICTATION_AUDIO_CHANNELS.release, input) as Promise<DictationAudioResult>; },
    onDictationAudio(listener: (event: DictationDesktopEvent) => void): () => void { return subscribeChannel(ipcRenderer, DICTATION_AUDIO_CHANNELS.event, listener); },
    attachPrediction(input:PredictionAttach):Promise<PredictionResult>{return ipcRenderer.invoke(PREDICTION_CHANNELS.attach,input) as Promise<PredictionResult>;},
    predictionInput(input:PredictionControl):Promise<PredictionResult>{return ipcRenderer.invoke(PREDICTION_CHANNELS.input,input) as Promise<PredictionResult>;},
    detachPrediction(input:{channelId:string}):Promise<PredictionResult>{return ipcRenderer.invoke(PREDICTION_CHANNELS.detach,input) as Promise<PredictionResult>;},
    importPredictionHistory(input:{channelId:string}):Promise<PredictionResult>{return ipcRenderer.invoke(PREDICTION_CHANNELS.import,input) as Promise<PredictionResult>;},
    onPrediction(listener:(event:PredictionEvent)=>void):()=>void{return subscribeChannel<unknown>(ipcRenderer,PREDICTION_CHANNELS.event,event=>listener(event as PredictionEvent));},
    managedBrowser: Object.freeze<ManagedBrowserApi>({
      available: () => ipcRenderer.invoke(MANAGED_BROWSER_CHANNELS.available) as Promise<boolean>,
      read: sessionId => ipcRenderer.invoke(MANAGED_BROWSER_CHANNELS.read, sessionId) as Promise<ManagedBrowserState>,
      execute: command => ipcRenderer.invoke(MANAGED_BROWSER_CHANNELS.execute, command) as Promise<ManagedBrowserState>,
      snapshot: input => ipcRenderer.invoke(MANAGED_BROWSER_CHANNELS.snapshot, input) as Promise<string | null>,
      present: presentation => ipcRenderer.invoke(MANAGED_BROWSER_CHANNELS.present, presentation) as Promise<void>,
      inspect: request => ipcRenderer.invoke(MANAGED_BROWSER_CHANNELS.inspect, request) as Promise<BrowserPageInspection>,
      openRelayExtensionDirectory: directory => ipcRenderer.invoke(MANAGED_BROWSER_CHANNELS.openRelayExtensionDirectory, directory) as Promise<void>,
      subscribe: listener => subscribeChannel<ManagedBrowserEvent>(ipcRenderer, MANAGED_BROWSER_CHANNELS.event, listener),
    }),
    attachBrowserObservation(input: BrowserObservationAttach): Promise<BrowserObservationResult> { return ipcRenderer.invoke(BROWSER_OBSERVATION_CHANNELS.attach, input) as Promise<BrowserObservationResult>; },
    readComputerFrame(input: ComputerFrameRequest): Promise<ComputerFrameReadResult> { return ipcRenderer.invoke(COMPUTER_FRAME_CHANNELS.read, input) as Promise<ComputerFrameReadResult>; },
    saveComputerFrame(input: ComputerFrameRequest): Promise<ComputerFrameSaveResult> { return ipcRenderer.invoke(COMPUTER_FRAME_CHANNELS.save, input) as Promise<ComputerFrameSaveResult>; },
    controlBrowserObservation(input: BrowserObservationControl): Promise<BrowserObservationResult> { return ipcRenderer.invoke(BROWSER_OBSERVATION_CHANNELS.input, input) as Promise<BrowserObservationResult>; },
    detachBrowserObservation(input: { observationId: string }): Promise<BrowserObservationResult> { return ipcRenderer.invoke(BROWSER_OBSERVATION_CHANNELS.detach, input) as Promise<BrowserObservationResult>; },
    onBrowserObservation(listener: (event: BrowserObservationEvent) => void): () => void { return subscribeChannel<unknown>(ipcRenderer, BROWSER_OBSERVATION_CHANNELS.event, event => listener(event as BrowserObservationEvent)); },
    appendLiveAudio(input: LiveAudioChunk): Promise<LiveAudioResult> { return ipcRenderer.invoke(LIVE_AUDIO_CHANNELS.chunk, input) as Promise<LiveAudioResult>; },
    detachLiveAudio(input: { audioId: string }): Promise<LiveAudioResult> { return ipcRenderer.invoke(LIVE_AUDIO_CHANNELS.detach, input) as Promise<LiveAudioResult>; },
    beginMediaUpload(input: MediaUploadInput): Promise<MediaUploadResult> { return ipcRenderer.invoke(MEDIA_UPLOAD_CHANNELS.begin, input) as Promise<MediaUploadResult>; },
    appendMediaUpload(input: { uploadId: string; sequence: number; bytes: ArrayBuffer }): Promise<MediaUploadResult> { return ipcRenderer.invoke(MEDIA_UPLOAD_CHANNELS.chunk, input) as Promise<MediaUploadResult>; },
    finishMediaUpload(input: { uploadId: string }): Promise<MediaUploadResult> { return ipcRenderer.invoke(MEDIA_UPLOAD_CHANNELS.finish, input) as Promise<MediaUploadResult>; },
    abortMediaUpload(input: { uploadId: string }): Promise<MediaUploadResult> { return ipcRenderer.invoke(MEDIA_UPLOAD_CHANNELS.abort, input) as Promise<MediaUploadResult>; },
    listServiceDefinitions(input: ServiceDefinitionsInput): Promise<ServiceDefinitionResult> { return ipcRenderer.invoke(CHROME_SERVICE_CHANNELS.list, input) as Promise<ServiceDefinitionResult>; },
    memoryCredentialStatus(input: MemoryCredentialInput): Promise<MemoryCredentialResult> { return ipcRenderer.invoke(MEMORY_CREDENTIAL_CHANNELS.status, input) as Promise<MemoryCredentialResult>; },
    setMemoryCredential(input: MemoryCredentialInput & { token: string }): Promise<MemoryCredentialResult> { return ipcRenderer.invoke(MEMORY_CREDENTIAL_CHANNELS.set, input) as Promise<MemoryCredentialResult>; },
    removeMemoryCredential(input: MemoryCredentialInput): Promise<MemoryCredentialResult> { return ipcRenderer.invoke(MEMORY_CREDENTIAL_CHANNELS.remove, input) as Promise<MemoryCredentialResult>; },
    saveServiceDefinition(input: ServiceDefinitionsInput): Promise<ServiceDefinitionResult> { return ipcRenderer.invoke(CHROME_SERVICE_CHANNELS.save, input) as Promise<ServiceDefinitionResult>; },
    removeServiceDefinition(input: ServiceDefinitionsInput): Promise<ServiceDefinitionResult> { return ipcRenderer.invoke(CHROME_SERVICE_CHANNELS.remove, input) as Promise<ServiceDefinitionResult>; },
    chooseArtifactDirectory(): Promise<ArtifactFileResult> {
      return ipcRenderer.invoke(CHROME_ARTIFACT_CHANNELS.chooseDirectory, {}) as Promise<ArtifactFileResult>;
    },
    importArtifact(input: ArtifactImportInput): Promise<ArtifactFileResult> {
      return ipcRenderer.invoke(CHROME_ARTIFACT_CHANNELS.import, input) as Promise<ArtifactFileResult>;
    },
    exportArtifact(input: { artifactId: string }): Promise<ArtifactFileResult> {
      return ipcRenderer.invoke(CHROME_ARTIFACT_CHANNELS.export, input) as Promise<ArtifactFileResult>;
    },
    pasteClipboardMedia(input: ClipboardMediaPasteInput): Promise<ClipboardMediaPasteResult> {
      return ipcRenderer.invoke(CHROME_ARTIFACT_CHANNELS.pasteClipboard, input) as Promise<ClipboardMediaPasteResult>;
    },
    setConversationViewState(state: ConversationViewState): Promise<boolean> {
      return ipcRenderer.invoke(CONVERSATION_VIEW_CHANNEL, state) as Promise<boolean>;
    },
    reportPerformanceSample(sample: MemorySample): Promise<boolean> {
      return ipcRenderer.invoke(CHROME_PERFORMANCE_CHANNEL, sample) as Promise<boolean>;
    },
    setTheme(theme: "light" | "dark", tint?: { color: string; symbolColor: string }): Promise<void> {
      if (theme !== "light" && theme !== "dark") return Promise.resolve();
      return ipcRenderer.invoke(TITLEBAR_OVERLAY_CHANNEL, tint === undefined ? { theme } : { theme, tint }) as Promise<void>;
    },
    setLanguage(locale: DesktopLocale): Promise<void> {
      return ipcRenderer.invoke(DESKTOP_LANGUAGE_CHANNEL, { locale }) as Promise<void>;
    },
    notify(payload: ChromeNotifyInput): Promise<boolean> {
      return ipcRenderer.invoke(CHROME_NOTIFY_CHANNEL, payload) as Promise<boolean>;
    },
    syncAttention(snapshot: DesktopAttentionSnapshot): Promise<void> {
      return ipcRenderer.invoke(CHROME_ATTENTION_SYNC_CHANNEL, snapshot) as Promise<void>;
    },
    getShellPrefs(): Promise<DesktopShellPrefs> {
      return ipcRenderer.invoke(CHROME_SHELL_PREFS_GET_CHANNEL) as Promise<DesktopShellPrefs>;
    },
    setShellPrefs(patch: Partial<DesktopShellPrefs>): Promise<DesktopShellPrefs> {
      return ipcRenderer.invoke(CHROME_SHELL_PREFS_CHANNEL, patch) as Promise<DesktopShellPrefs>;
    },
    onShellAction(listener: (action: DesktopShellAction) => void): () => void {
      return subscribeChannel<unknown>(ipcRenderer, CHROME_SHELL_ACTION_CHANNEL, (action) => {
        if (isDesktopShellAction(action)) listener(action);
      });
    },
    openUrl(payload: { url: string }): Promise<void> {
      return ipcRenderer.invoke(CHROME_OPEN_URL_CHANNEL, payload) as Promise<void>;
    },
    /** A provider site's icon as a small `data:` URL; local and bare-IP hosts are skipped. */
    fetchProviderIcon(payload: { url: string }): Promise<ProviderIconResult> {
      return ipcRenderer.invoke(PROVIDER_ICON_CHANNEL, payload) as Promise<ProviderIconResult>;
    },
    openLogDir(): Promise<ChromeLogsResult> {
      return ipcRenderer.invoke(CHROME_LOGS_CHANNELS.openDir, {}) as Promise<ChromeLogsResult>;
    },
    exportLogs(): Promise<ChromeLogsResult> {
      return ipcRenderer.invoke(CHROME_LOGS_CHANNELS.exportLogs, {}) as Promise<ChromeLogsResult>;
    },
    sampleProcessMemory(): Promise<ProcessMemorySample | null> {
      return ipcRenderer.invoke(CHROME_METRICS_CHANNELS.sample, {}) as Promise<ProcessMemorySample | null>;
    },
    saveAvatar(input: ChromeAvatarBytes): Promise<ChromeAvatarSaveResult | { ok: false; message: string }> {
      return ipcRenderer.invoke(CHROME_PROFILE_CHANNELS.saveAvatar, input) as Promise<
        ChromeAvatarSaveResult | { ok: false; message: string }
      >;
    },
    loadAvatar(): Promise<ChromeAvatarBytes | null> {
      return ipcRenderer.invoke(CHROME_PROFILE_CHANNELS.loadAvatar) as Promise<ChromeAvatarBytes | null>;
    },
    clearAvatar(): Promise<void> {
      return ipcRenderer.invoke(CHROME_PROFILE_CHANNELS.clearAvatar) as Promise<void>;
    },
    openProjectInEditor(workspaceId: string, targetId?: string): Promise<WorkspaceShellEditorResult> {
      return ipcRenderer.invoke(WORKSPACE_SHELL_IPC_CHANNELS.openInEditor, { workspaceId, ...(targetId ? { targetId } : {}) }) as Promise<WorkspaceShellEditorResult>;
    },
    openProjectDirectory(workspaceId: string, targetId?: string): Promise<void> {
      return ipcRenderer.invoke(WORKSPACE_SHELL_IPC_CHANNELS.revealInFileManager, { workspaceId, ...(targetId ? { targetId } : {}) }) as Promise<void>;
    },
    getPathForFile(file: File): string | null {
      try {
        const path = webUtils?.getPathForFile(file);
        return typeof path === "string" && path.length > 0 ? path : null;
      } catch {
        return null;
      }
    },
    resolveDroppedPaths(workspaceId: string, paths: readonly string[]): Promise<ReadonlyArray<ResolvedDroppedPath>> {
      return ipcRenderer.invoke(WORKSPACE_SHELL_IPC_CHANNELS.resolveDroppedPaths, {
        workspaceId,
        paths,
      }) as Promise<ReadonlyArray<ResolvedDroppedPath>>;
    },
    pickDirectory(): Promise<string | undefined> {
      return ipcRenderer.invoke(WORKSPACE_SHELL_IPC_CHANNELS.pickDirectory) as Promise<string | undefined>;
    },
    pickPlanSavePath(input: { workspaceId: string }): Promise<PlanSavePathPickResult> {
      return ipcRenderer.invoke(WORKSPACE_SHELL_IPC_CHANNELS.pickPlanSavePath, input) as Promise<PlanSavePathPickResult>;
    },
    openFile(input: WorkspaceFileTargetInput): Promise<WorkspaceFileActionResult> {
      return ipcRenderer.invoke(WORKSPACE_SHELL_IPC_CHANNELS.fileOpen, input) as Promise<WorkspaceFileActionResult>;
    },
    systemFileOpen(input: SystemFileTargetInput): Promise<WorkspaceFileActionResult> {
      return ipcRenderer.invoke(WORKSPACE_SHELL_IPC_CHANNELS.systemFileOpen, input) as Promise<WorkspaceFileActionResult>;
    },
    systemFileOpenWith(input: SystemFileOpenWithInput): Promise<WorkspaceFileActionResult> {
      return ipcRenderer.invoke(WORKSPACE_SHELL_IPC_CHANNELS.systemFileOpenWith, input) as Promise<WorkspaceFileActionResult>;
    },
    systemFileReveal(input: SystemFileTargetInput): Promise<WorkspaceFileActionResult> {
      return ipcRenderer.invoke(WORKSPACE_SHELL_IPC_CHANNELS.systemFileReveal, input) as Promise<WorkspaceFileActionResult>;
    },
    openFileWith(input: FileOpenWithInput): Promise<WorkspaceFileActionResult> {
      return ipcRenderer.invoke(WORKSPACE_SHELL_IPC_CHANNELS.fileOpenWith, input) as Promise<WorkspaceFileActionResult>;
    },
    revealFileInFileManager(input: WorkspaceFileTargetInput): Promise<WorkspaceFileActionResult> {
      return ipcRenderer.invoke(WORKSPACE_SHELL_IPC_CHANNELS.fileReveal, input) as Promise<WorkspaceFileActionResult>;
    },
    resolveFileAbsolutePath(input: WorkspaceFileTargetInput): Promise<string> {
      return ipcRenderer.invoke(WORKSPACE_SHELL_IPC_CHANNELS.fileAbsolutePath, input) as Promise<string>;
    },
    listFileOpeners(input: { workspaceId: string }): Promise<ReadonlyArray<FileOpener>> {
      return ipcRenderer.invoke(WORKSPACE_SHELL_IPC_CHANNELS.fileOpeners, input) as Promise<ReadonlyArray<FileOpener>>;
    },
    copyImage(input: Pick<ChromeImageInput, "mime" | "bytes">): Promise<ChromeImageResult> {
      return ipcRenderer.invoke(CHROME_IMAGE_CHANNELS.copyImage, input) as Promise<ChromeImageResult>;
    },
    saveImage(input: ChromeImageInput): Promise<ChromeImageResult> {
      return ipcRenderer.invoke(CHROME_IMAGE_CHANNELS.saveImage, input) as Promise<ChromeImageResult>;
    },
    reportPayloadHealth(status: PayloadHealthStatus): Promise<boolean> {
      return ipcRenderer.invoke(PAYLOAD_HEALTH_CHANNEL, status) as Promise<boolean>;
    },
    checkAppUpdate(): Promise<AppUpdateInfo | null> {
      return ipcRenderer.invoke(CHROME_APP_UPDATE_CHANNELS.check) as Promise<AppUpdateInfo | null>;
    },
    getUpdateSnapshot(): Promise<import("@omp-studio/runtime-installer").UnifiedUpdateSnapshot | null> {
      return ipcRenderer.invoke(CHROME_UPDATES_CHANNELS.snapshot) as Promise<import("@omp-studio/runtime-installer").UnifiedUpdateSnapshot | null>;
    },
    prepareUpdates(target: "all" | "app" | "runtime"): Promise<import("@omp-studio/runtime-installer").UnifiedUpdateSnapshot> {
      return ipcRenderer.invoke(CHROME_UPDATES_CHANNELS.prepare, target) as Promise<import("@omp-studio/runtime-installer").UnifiedUpdateSnapshot>;
    },
    subscribeUpdates(listener: (snapshot: import("@omp-studio/runtime-installer").UnifiedUpdateSnapshot) => void): () => void {
      return subscribeChannel(ipcRenderer, CHROME_UPDATES_CHANNELS.changed, listener);
    },
    checkUpdates(): Promise<UpdateCheckResult | null> {
      return ipcRenderer.invoke(CHROME_UPDATES_CHANNELS.check) as Promise<UpdateCheckResult | null>;
    },
    getAppVersion(): Promise<{ version: string; bundledVersion: string; payloadVersion?: string }> {
      return ipcRenderer.invoke(CHROME_UPDATES_CHANNELS.versionGet) as Promise<{ version: string; bundledVersion: string; payloadVersion?: string }>;
    },
    importLocalUpdate(input: ChromeUpdatesImportInput): Promise<UpdateImportResult> {
      return ipcRenderer.invoke(CHROME_UPDATES_CHANNELS.importLocal, input) as Promise<UpdateImportResult>;
    },
    cancelUpdate(jobId: string): Promise<void> {
      return ipcRenderer.invoke(CHROME_UPDATES_CHANNELS.cancel, { jobId }) as Promise<void>;
    },
    getUpdatePrefs(): Promise<UpdatePrefs | null> {
      return ipcRenderer.invoke(CHROME_UPDATES_CHANNELS.prefsGet) as Promise<UpdatePrefs | null>;
    },
    setUpdatePrefs(patch: ChromeUpdatesPrefsSetInput): Promise<UpdatePrefs | null> {
      return ipcRenderer.invoke(CHROME_UPDATES_CHANNELS.prefsSet, patch) as Promise<UpdatePrefs | null>;
    },
    startApp(): Promise<UpdateStartResult> {
      return ipcRenderer.invoke(CHROME_UPDATES_CHANNELS.startApp) as Promise<UpdateStartResult>;
    },
    startRuntime(): Promise<UpdateStartResult> {
      return ipcRenderer.invoke(CHROME_UPDATES_CHANNELS.startRuntime) as Promise<UpdateStartResult>;
    },
    applyUpdate(expected?: import("./update-coordinator.js").ReadyUpdateVersions): Promise<UpdateApplyResult> {
      return ipcRenderer.invoke(CHROME_UPDATES_CHANNELS.apply, expected) as Promise<UpdateApplyResult>;
    },
    rollbackUpdate(): Promise<UpdateApplyResult> {
      return ipcRenderer.invoke(CHROME_UPDATES_CHANNELS.rollback) as Promise<UpdateApplyResult>;
    },
    rollbackRuntimeUpdate(): Promise<UpdateApplyResult> {
      return ipcRenderer.invoke(CHROME_UPDATES_CHANNELS.rollbackRuntime) as Promise<UpdateApplyResult>;
    },
    pruneRuntimeUpdates(): Promise<UpdateApplyResult> {
      return ipcRenderer.invoke(CHROME_UPDATES_CHANNELS.pruneRuntime) as Promise<UpdateApplyResult>;
    },
    subscribeUpdateProgress(listener: (e: UpdateProgressEvent) => void): () => void {
      return subscribeChannel<UpdateProgressEvent>(ipcRenderer, CHROME_UPDATES_CHANNELS.progress, listener);
    },
  });
}

export type OmpStudioChromeApi = ReturnType<typeof createOmpStudioChromeApi>;
