/// <reference types="vite/client" />

import type { StudioClient } from "@omp-studio/client-contract";
import type { OmpStudioStartupApi } from "../../desktop/src/startup-progress-shared";
import type { OmpStudioDesktopApi, MobileAccessApi } from "@omp-studio/transport-desktop";

declare global {
  var ompWebControlVersion: string | undefined;
  var OMP_STUDIO_WEB_ENTRY: boolean | undefined;
  var ompStudioWebAccess: import("../../desktop/src/web/shared").WebAccessApi | undefined;
  var ompStudioMobileAccess: MobileAccessApi | undefined;
  /**
   * Semantic client injected by the hosting shell (local WebUI bridge or a
   * test harness) before the renderer bundle runs. Optional at runtime:
   * when absent, the Vite entry renders an explicit unavailable state
   * instead of crashing. The renderer never imports a transport.
   */
  var OMP_STUDIO_CLIENT: StudioClient | undefined;

  /**
   * Desktop preload bridge exposed by the Electron shell (frozen
   * `OmpStudioDesktopApi`: bootstrap/query/command/subscribe/close only —
   * no generic invoke). Used by the Vite entry as a fallback: when
   * `OMP_STUDIO_CLIENT` is absent but this is present, the entry wraps it
   * in a desktop transport + `StudioClientImpl` itself.
   */
  var ompStudio: OmpStudioDesktopApi | undefined;
  var ompStudioRemote: import("../../desktop/src/remote/shared").RemoteApi | undefined;

  /**
   * Read-only GPU / low-spec performance profile (P0-6). Absent in a browser
   * and in harnesses, so every reader tolerates `undefined`; the renderer
   * entry then degrades to L0 instead of guessing a machine class.
   */
  var ompStudioPerf: import("../../desktop/src/perf-profile-shared").OmpStudioPerfApi | undefined;
  var ompStudioStartup: OmpStudioStartupApi | undefined;

  /**
   * Window-chrome helpers (not the Host transport). Theme sync talks to the
   * native caption buttons; workspace actions resolve paths in Main and never
   * send a filesystem path back to the Renderer.
   */
  type WorkspaceShellEditorResult =
    | { readonly status: "opened"; readonly editorName?: string }
    | { readonly status: "cancelled" };

  /** Explorer 文件树单个节点的桌面定位（工作区相对路径 + 节点类型）。 */
  type WorkspaceFileTargetInput = {
    readonly targetId?: string;
    readonly workspaceId: string;
    readonly path: string;
    readonly kind: "file" | "dir";
  };

  type WorkspaceFileActionResult =
    | { readonly status: "opened" }
    | { readonly status: "cancelled" }
    | { readonly status: "failed"; readonly message: string };

  type StudioServiceDefinition = { id: string; revision: number; workspaceId: string; updatedAt: string; spec: import("@omp-studio/studio-protocol").StudioServiceSpec };
  type StudioServiceDefinitionsInput = { workspaceId: string; id?: string; revision?: number; spec?: import("@omp-studio/studio-protocol").StudioServiceSpec };
  type StudioServiceDefinitionResult = { ok: true; definitions: StudioServiceDefinition[] } | { ok: false; message: string };
  type StudioArtifactFileResult = { ok: true; cancelled: boolean; artifact?: import("@omp-studio/studio-protocol").ArtifactRecord; storage?: import("@omp-studio/studio-protocol").ArtifactStorageState } | { ok: false; message: string };

  var ompStudioChrome:
    | (Partial<import("../../desktop/src/dictation-audio-shared").DictationAudioApi> & {
        files?: import("../../desktop/src/file-viewer-shared").FileViewerDesktopApi;
        readonly supportsFloatTopmost?: boolean;
        prepareFloatWindow?(input: import("../../desktop/src/floating-windows-shared").FloatWindowPrepare): Promise<import("../../desktop/src/floating-windows-shared").FloatWindowTicket>;
        controlFloatWindow?(input: import("../../desktop/src/floating-windows-shared").FloatWindowControl): Promise<void>;
        onFloatWindow?(listener: (event: import("../../desktop/src/floating-windows-shared").FloatWindowEvent) => void): () => void;
        revealSkillshareToken?(input: { secretId: string; sessionId: string }): Promise<{ ok: boolean; token?: string; name?: string; message?: string }>;
        attachLiveAudio?(input: { audioId: string; sessionId: string }): Promise<{ ok: boolean; message?: string }>;
        attachPrediction?(input: import("@omp-studio/studio-protocol").PredictionChannel): Promise<{ok:boolean;message?:string;channelLost?:true}>;
        predictionInput?(input:{channelId:string;input:Exclude<import("@omp-studio/studio-protocol").PredictionInput,{kind:"import"}>}):Promise<{ok:boolean;message?:string;channelLost?:true}>;
        detachPrediction?(input:{channelId:string}):Promise<{ok:boolean;message?:string}>;
        importPredictionHistory?(input:{channelId:string}):Promise<{ok:boolean;cancelled?:boolean;message?:string;count?:number;truncated?:boolean}>;
        onPrediction?(listener:(event:import("@omp-studio/studio-protocol").PredictionEvent)=>void):()=>void;
        managedBrowser?: import("@omp-studio/studio-protocol").ManagedBrowserApi;
        attachBrowserObservation?(input: { observationId: string; sessionId: string; tabId: string; generation?: string }): Promise<{ ok: boolean; message?: string }>;
        readComputerCapture?(input: { captureId: string; sessionId: string; targetId: string }): Promise<{ ok: true; data: ArrayBuffer; width: number; height: number } | { ok: false; message: string }>;
        readComputerFrame?(input: { scopeSessionId: string; frameId: string; origin: "local" }): Promise<{ ok: true; data: ArrayBuffer; width: number; height: number; mimeType: "image/png"; artifactId?: string } | { ok: false; message: string }>;
        saveComputerFrame?(input: { scopeSessionId: string; frameId: string; origin: "local" }): Promise<{ ok: true; artifactId: string } | { ok: false; message: string }>;
        controlBrowserObservation?(input: { observationId: string; input: import("@omp-studio/studio-protocol").BrowserObservationInput }): Promise<{ ok: boolean; message?: string }>;
        detachBrowserObservation?(input: { observationId: string }): Promise<{ ok: boolean; message?: string }>;
        onBrowserObservation?(listener: (event: import("@omp-studio/studio-protocol").BrowserObservationEvent) => void): () => void;
        appendLiveAudio?(input: { audioId: string; sequence: number; bytes: ArrayBuffer }): Promise<{ ok: boolean; message?: string }>;
        detachLiveAudio?(input: { audioId: string }): Promise<{ ok: boolean; message?: string }>;
        beginMediaUpload?(input: { kind: "audio" | "image" | "video"; name: string; mimeType: string; workspaceId?: string; sessionId?: string }): Promise<{ ok: boolean; uploadId?: string; message?: string }>;
        appendMediaUpload?(input: { uploadId: string; sequence: number; bytes: ArrayBuffer }): Promise<{ ok: boolean; message?: string }>;
        finishMediaUpload?(input: { uploadId: string }): Promise<{ ok: boolean; artifact?: import("@omp-studio/studio-protocol").ArtifactRecord; message?: string }>;
        abortMediaUpload?(input: { uploadId: string }): Promise<{ ok: boolean; message?: string }>;
        listServiceDefinitions?(input: StudioServiceDefinitionsInput): Promise<StudioServiceDefinitionResult>;
        memoryCredentialStatus?(input: import("../../desktop/src/memory-credentials-shared").MemoryCredentialInput): Promise<import("../../desktop/src/memory-credentials-shared").MemoryCredentialResult>;
        setMemoryCredential?(input: import("../../desktop/src/memory-credentials-shared").MemoryCredentialInput & { token: string }): Promise<import("../../desktop/src/memory-credentials-shared").MemoryCredentialResult>;
        removeMemoryCredential?(input: import("../../desktop/src/memory-credentials-shared").MemoryCredentialInput): Promise<import("../../desktop/src/memory-credentials-shared").MemoryCredentialResult>;
        saveServiceDefinition?(input: StudioServiceDefinitionsInput): Promise<StudioServiceDefinitionResult>;
        removeServiceDefinition?(input: StudioServiceDefinitionsInput): Promise<StudioServiceDefinitionResult>;
        chooseArtifactDirectory?(): Promise<StudioArtifactFileResult>;
        importArtifact?(input: { kind: import("@omp-studio/studio-protocol").ArtifactKind; sessionId?: string; workspaceId?: string }): Promise<StudioArtifactFileResult>;
        exportArtifact?(input: { artifactId: string }): Promise<StudioArtifactFileResult>;
        /** Initial workbench health; absent on older installed main/preload versions. */
        reportPayloadHealth?(status: "ready" | "failed"): Promise<boolean>;
        reportPerformanceSample?(sample: import("@omp-studio/studio-protocol").MemorySample): Promise<boolean>;
        setConversationViewState?(state: { runtimeEpoch: number; visibleSessionIds: readonly string[]; blockedSessionIds?: readonly string[] }): Promise<boolean>;
        setTheme(theme: "light" | "dark", tint?: { color: string; symbolColor: string }): Promise<void>;
        setLanguage?(locale: "zh" | "en"): Promise<void>;
        /** Fixed by the preload; read it through `src/platform.ts`. Absent on older installs. */
        readonly platform?: "win32" | "darwin" | "linux";
        /** True when the renderer draws the window minimize / maximize / close buttons (Windows). */
        readonly usesCustomWindowControls?: boolean;
        windowControl?(action: import("../../desktop/src/window-controls-shared").WindowControlAction): Promise<void>;
        getWindowControlsState?(): Promise<import("../../desktop/src/window-controls-shared").WindowControlsState>;
        setWindowMaximizeRect?(rect: import("../../desktop/src/window-controls-shared").WindowMaximizeButtonRect | null): Promise<void>;
        onWindowControlsState?(listener: (state: import("../../desktop/src/window-controls-shared").WindowControlsState) => void): () => void;
        /** macOS menu bar commands (allowlisted ids from Main). */
        onMenuCommand?(listener: (command: "app.settings" | "file.newChat" | "file.openProject" | "view.commandPalette" | "view.toggleSidebar" | "view.toggleBottomPanel" | "view.toggleSkills" | "help.shortcuts" | "help.tutorial") => void): () => void;
        /** macOS microphone permission (TCC); Windows always reports granted. */
        requestMicrophoneAccess?(): Promise<"granted" | "denied">;
        /** Opens System Settings › Privacy & Security › Microphone (macOS only). */
        openMicrophoneSettings?(): Promise<boolean>;
        /** App 级系统通知（统一走 Main 通知服务，含聚焦策略、去重与点击回跳；非 Host / Studio Bridge 面）。 */
        notify(payload: import("../../desktop/src/chrome-notify-shared").ChromeNotifyInput): Promise<void | boolean>;
        /** 同步聚合后的全局活动态到 Main（驱动任务栏角标/进度条/闪烁与系统托盘摘要）。 */
        syncAttention?(snapshot: import("../../desktop/src/chrome-notify-shared").DesktopAttentionSnapshot): Promise<void>;
        /** 读取 Main 持久化的桌面壳/托盘/通知偏好。 */
        getShellPrefs?(): Promise<import("../../desktop/src/chrome-notify-shared").DesktopShellPrefs>;
        /** 更新并持久化桌面壳/托盘/通知偏好。 */
        setShellPrefs?(patch: Partial<import("../../desktop/src/chrome-notify-shared").DesktopShellPrefs>): Promise<import("../../desktop/src/chrome-notify-shared").DesktopShellPrefs>;
        /** 订阅 Main 发回的通知点击 / 托盘快捷动作 / Main 自发通知记录。 */
        onShellAction?(listener: (action: import("../../desktop/src/chrome-notify-shared").DesktopShellAction) => void): () => void;
        /** 用系统默认浏览器打开 https 链接（Main `shell.openExternal`，不是 Electron 窗）。 */
        openUrl(payload: { url: string }): Promise<void>;
        /** 供应商站点图标（Main 抓取，返回小 data: URL）；旧版安装没有。 */
        fetchProviderIcon?(payload: { url: string }): Promise<{ readonly ok: true; readonly icon: string } | { readonly ok: false; readonly reason: "skipped" | "not-found" | "invalid" }>;
        /** 打开 Host 日志目录。路径留在 Main，不回传。 */
        openLogDir(): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>;
        /** 另存近期 Host 日志。路径留在 Main，不回传。 */
        exportLogs(): Promise<
          | { readonly ok: true }
          | { readonly ok: false; readonly cancelled: true }
          | { readonly ok: false; readonly message: string }
        >;
        /** 把处理后的头像写入 `%APPDATA%\omp-studio\profile\`，不回传路径。 */
        saveAvatar(input: { mime: "image/jpeg" | "image/webp" | "image/png"; bytes: Uint8Array }): Promise<
          { readonly ok: true } | { readonly ok: false; readonly message: string }
        >;
        loadAvatar(): Promise<{ readonly mime: "image/jpeg" | "image/webp" | "image/png"; readonly bytes: Uint8Array } | null>;
        clearAvatar(): Promise<void>;
        openProjectInEditor(workspaceId: string, targetId?: string): Promise<WorkspaceShellEditorResult>;
        openProjectDirectory(workspaceId: string, targetId?: string): Promise<void>;
        /** Native folder picker (desktop only). Web falls back to a path-input dialog. */
        pickDirectory?(): Promise<string | undefined>;
        /** Electron `webUtils.getPathForFile` for dropped / pasted File objects. */
        getPathForFile(file: File): string | null;
        /**
         * `scope: "workspace"` → `path` is workspace-relative;
         * `scope: "absolute"` → the drop came from elsewhere on the machine.
         */
        resolveDroppedPaths(
          workspaceId: string,
          paths: readonly string[],
        ): Promise<
          ReadonlyArray<
            | {
                readonly ok: true;
                readonly kind: "file" | "dir" | "image";
                readonly scope: "workspace" | "absolute";
                readonly path: string;
                readonly name: string;
              }
            | { readonly ok: false; readonly reason: "missing" | "invalid" }
          >
        >;
        /**
         * 原生另存为对话框选计划保存位置（Main 弹窗，默认 `<工作区>/PLAN.md`）。
         * `picked` 回传工作区相对路径（正斜杠）；`outside-workspace` = 选到工作区外。
         */
        pickPlanSavePath(input: { workspaceId: string }): Promise<
          | { readonly status: "picked"; readonly relativePath: string }
          | { readonly status: "cancelled" }
          | { readonly status: "outside-workspace"; readonly fileName: string }
        >;
        /** 用系统默认关联程序打开工作区文件（Main 解析绝对路径并校验）。 */
        openFile(input: WorkspaceFileTargetInput): Promise<WorkspaceFileActionResult>;
        systemFileOpen(input: { readonly path: string }): Promise<WorkspaceFileActionResult>;
        systemFileOpenWith(input: { readonly path: string; readonly openerId: "vscode" | "cursor" | "windsurf" | "choose" }): Promise<WorkspaceFileActionResult>;
        systemFileReveal(input: { readonly path: string }): Promise<WorkspaceFileActionResult>;
        /** 用所选编辑器 / 系统「打开方式」打开文件或目录。 */
        openFileWith(
          input: WorkspaceFileTargetInput & { readonly openerId: "vscode" | "cursor" | "windsurf" | "choose" },
        ): Promise<WorkspaceFileActionResult>;
        /** 文件在资源管理器中选中 / 目录在资源管理器中打开。 */
        revealFileInFileManager(input: WorkspaceFileTargetInput): Promise<WorkspaceFileActionResult>;
        /** 解析工作区相对路径为绝对路径（Main 校验存在性与包含性后回传）。 */
        resolveFileAbsolutePath(input: WorkspaceFileTargetInput): Promise<string>;
        /** 本机已安装编辑器清单（「打开方式」子菜单数据）。 */
        listFileOpeners(input: { workspaceId: string }): Promise<
          ReadonlyArray<{ readonly id: string; readonly name: string }>
        >;
        /**
         * 一次进程内存采样（Main 投影自 `app.getAppMetrics()`）。
         * 不含 pid 与可执行路径；不可用时返回 null。
         */
        sampleProcessMemory(): Promise<{
          readonly capturedAt: string;
          readonly platform?: string;
          readonly totalWorkingSetKb: number;
          readonly totalPrivateWorkingSetKb?: number;
          readonly totalPrivateBytesKb?: number;
          readonly rows: ReadonlyArray<{
            readonly kind: string;
            readonly ordinal: number;
            readonly workingSetKb: number;
            readonly peakWorkingSetKb?: number;
            readonly privateWorkingSetKb?: number;
            readonly privateBytesKb?: number;
          }>;
        } | null>;
        copyImage(input: {          mime: "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/svg+xml";
          bytes: Uint8Array;
        }): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>;
        saveImage(input: {
          mime: "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/svg+xml";
          bytes: Uint8Array;
          suggestedName: string;
        }): Promise<
          | { readonly ok: true }
          | { readonly ok: false; readonly cancelled: true }
          | { readonly ok: false; readonly message: string }
        >;
        /** 检查更新索引（应用热更新/全量更新与 Runtime 更新）。 */
        getUpdateSnapshot?(): Promise<import("@omp-studio/runtime-installer").UnifiedUpdateSnapshot | null>;
        prepareUpdates?(target: "all" | "app" | "runtime"): Promise<import("@omp-studio/runtime-installer").UnifiedUpdateSnapshot>;
        subscribeUpdates?(listener: (snapshot: import("@omp-studio/runtime-installer").UnifiedUpdateSnapshot) => void): () => void;
        checkUpdates(): Promise<{
          readonly checkedAt: string;
          readonly app: {
            readonly currentVersion?: string;
            readonly plan: "none" | "hot" | "full";
            readonly version?: string;
            readonly reason?: string;
            readonly sizeBytes?: number;
            readonly releaseNotesUrl?: string;
          };
          readonly runtime: {
            readonly plan: "none" | "available" | "blocked";
            readonly runtimeVersion?: string;
            readonly reason?: string;
            readonly sizeBytes?: number;
          };
          readonly error?: string;
        } | null>;
        /** 从本地文件/目录导入已签名的更新工件。 */
        importLocalUpdate(input: {
          readonly kind: "app" | "runtime";
          readonly source: "file" | "directory";
        }): Promise<{
          readonly ok: boolean;
          readonly jobId?: string;
          readonly cancelled?: boolean;
          readonly runtimeVersion?: string;
          readonly runtimeChannel?: "stable" | "canary";
          readonly message?: string;
        }>;
        /** 取消正在进行中的更新下载或任务。 */
        cancelUpdate(jobId: string): Promise<void>;
        /** 读取更新偏好设置。 */
        getUpdatePrefs(): Promise<{
          readonly mirrorPrefix: string;
          readonly autoCheck: boolean;
  readonly autoDownload?: boolean;
          readonly skippedAppVersion: string;
          readonly runtimeChannel: "stable" | "canary";
          readonly preferHotUpdate: boolean;
          readonly lastIndexSequence: number;
        } | null>;
        /** 写入更新偏好设置。 */
        setUpdatePrefs(patch: {
          readonly mirrorPrefix?: string;
          readonly autoCheck?: boolean;
  readonly autoDownload?: boolean;
          readonly skippedAppVersion?: string;
          readonly runtimeChannel?: "stable" | "canary";
          readonly preferHotUpdate?: boolean;
        }): Promise<{
          readonly mirrorPrefix: string;
          readonly autoCheck: boolean;
  readonly autoDownload?: boolean;
          readonly skippedAppVersion: string;
          readonly runtimeChannel: "stable" | "canary";
          readonly preferHotUpdate: boolean;
          readonly lastIndexSequence: number;
        } | null>;
        /** 启动在线应用热更新下载。 */
        startApp(): Promise<{ readonly ok: boolean; readonly jobId?: string; readonly message?: string }>;
        /** 启动在线 Runtime 下载与验签。 */
        startRuntime(): Promise<{ readonly ok: boolean; readonly jobId?: string; readonly message?: string }>;
        /** 应用已就绪的热更新。 */
        applyUpdate(expected?: { app?: string; runtime?: string }): Promise<{ readonly ok: boolean; readonly deferred?: boolean; readonly message?: string }>;
        getAppVersion(): Promise<{ readonly version: string; readonly bundledVersion: string; readonly payloadVersion?: string }>;
        rollbackRuntimeUpdate(): Promise<{ readonly ok: boolean; readonly deferred?: boolean; readonly message?: string }>;
        pruneRuntimeUpdates(): Promise<{ readonly ok: boolean; readonly deferred?: boolean; readonly message?: string }>;
        /** 回滚当前应用热更新负载。 */
        rollbackUpdate(): Promise<{ readonly ok: boolean; readonly deferred?: boolean; readonly message?: string }>;
        /** 订阅更新进度事件。 */
        subscribeUpdateProgress(
          listener: (event: {
            readonly jobId: string;
            readonly kind: "app" | "runtime";
            readonly phase:
              | "resolving"
              | "downloading"
              | "verifying"
              | "extracting"
              | "installing"
              | "activating"
              | "awaiting-apply"
              | "done"
              | "failed"
              | "cancelled";
            readonly step: number;
            readonly steps: number;
            readonly receivedBytes?: number;
            readonly totalBytes?: number;
            readonly bytesPerSecond?: number;
            readonly message?: string;
          }) => void,
        ): () => void;
      })
    | undefined;

  /**
   * Desktop-chrome local shell (not Host / Studio Bridge). Present only
   * when the Electron preload exposed `ompStudioTerminal`.
   */
  var ompStudioTerminal:
    | (Omit<import("../../desktop/src/terminal-shared").OmpStudioTerminalApi, "recordingStart" | "recordingStop" | "recordingStatus">
      & Partial<Pick<import("../../desktop/src/terminal-shared").OmpStudioTerminalApi, "recordingStart" | "recordingStop" | "recordingStatus">>)
    | undefined;
}

export {};
