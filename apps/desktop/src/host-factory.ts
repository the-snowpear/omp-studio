/**
 * Desktop Host factory (FRONTEND_INTEGRATION.md §9.2).
 *
 * `createDesktopHostFactory` wires the real Win32 seam classes
 * (Win32PlatformPort, Win32AuthorityLock, Win32PrivateEndpoint) plus the
 * HostBackend resolver environment from injected native services, then
 * delegates to `createDesktopHostComposition`. `createProductionHostFactory`
 * supplies the production pure-Node realizations of those services so the
 * desktop Main entry stays decoupled from Win32 seam details.
 *
 * Realizations implemented here:
 * - app data directory: `%APPDATA%\omp-studio` / `~/Library/Application
 *   Support/omp-studio` (platform/desktop-paths.ts) — the profile/state
 *   directory owned by the current user;
 * - authority lock: atomic `wx` exclusive-create, strict read and
 *   compare-and-remove over the lock file; owner liveness is a process-lifetime
 *   exclusive named pipe / unix socket. A crashed owner is treated as dead so
 *   the next instance can take over; a live owner still fails closed.
 * - private endpoint: `whoami` SID lookup, CSPRNG authority, exclusive
 *   registry reservation under `%APPDATA%\omp-studio-endpoints` and an
 *   owner-only ACL (`icacls`) on the reservation;
 * - resolver: the real `createProcessProbe` (the probe is the only runtime
 *   execution this slice performs, and only for verification).
 *
 * The Runtime session port (spawning the trusted executable, Bridge
 * bootstrap/handshake, session controller) is a Main/native seam injected
 * through `DesktopHostFactoryOptions.runtimeSession`; until it is wired the
 * production composition resolves the runtime but opens read-only.
 *
 * Secrets policy: no Bridge token, endpoint, PID/process handle or
 * executable/session path ever crosses the returned composition's public
 * surface; native values stay inside this module and the composition.
 */

import { windowsJobs } from "./platform/windows-process.js";
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, open, readFile, rm, unlink, writeFile, type FileHandle } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { CHAT_WORKSPACE_ID, type ArchId, type WorkspaceId } from "@omp-studio/client-contract";
import type { RuntimePreference } from "@omp-studio/studio-protocol";
import { createOmpWorkspaceService } from "@omp-studio/host-client-api/workspaces";
import type { Win32PlatformServices, Win32AuthorityLockServices, Win32EndpointProviders } from "@omp-studio/platform-win32";
import { Win32PlatformPort, Win32AuthorityLock, Win32PrivateEndpoint } from "@omp-studio/platform-win32";
import type { DarwinPlatformServices, DarwinEndpointProviders } from "@omp-studio/platform-darwin";
import { DarwinPlatformPort, DarwinPrivateEndpoint } from "@omp-studio/platform-darwin";
import { CanvasProjectStore, SessionCatalogIndex, WorkspaceRegistry, StudioHostError, createProcessProbe, ensurePrivateSocketDirectory, resolveCurrentWindowsUserSid, scanSessionCatalog, workspacePathKey, type RuntimeResolverEnvironment } from "@omp-studio/studio-host";
import { artifactLibraryForProfile } from "./artifact-library.js";
import { runtimeMediaFilesForLibrary } from "./runtime-media-files.js";
import { startCanvasMedia } from "./canvas-media.js";
import { createSmokeTestRunner } from "@omp-studio/runtime-installer";
import type { PlatformPort } from "@omp-studio/platform";

import {
  createDesktopHostComposition,
  type DesktopFacadeSeams,
  type DesktopRuntimeSessionPort,
} from "./host-composition.js";
import { createHostFileLog, defaultHostLogsDirectory, type HostLog } from "./host-log.js";
import { desktopText } from "./desktop-language-shared.js";
import { startHostPerformance } from "./desktop-performance.js";
import { createDesktopGitService } from "./git-service.js";
import { createDesktopGithubService } from "./github-service.js";
import { DesktopGitLabService } from "./gitlab-service.js";
import { GitWriteQueue, HostProcessRunner } from "./git-process.js";
import { createDesktopRuntimeSessionPort, isUsableWorkspaceDirectory, type DesktopRuntimeSessionPortOptions } from "./runtime-session.js";
import type { MemoryCredentialProvider } from "./memory-credentials.js";
import { createWorkspaceFileService } from "./workspace-files.js";
import { createSystemFileService } from "./system-files.js";
import { createWorkspaceSessionCatalog } from "./session-commands.js";
import {
  createPendingArtifactRegistry,
  packagedRuntimeInstallLayout,
  type DesktopManagedInstallOptions,
} from "./runtime-install.js";
import type { ReportStartup } from "./startup-progress-shared.js";
import type { DesktopHostComposition, DesktopHostFactory } from "./types.js";
import { desktopPaths, desktopSocketTmpRoot } from "./platform/desktop-paths.js";
import type { LoginEnvironmentStatus } from "./platform/login-env.js";
import { withCodeSignatureCheck } from "./platform/code-signature.js";
import { clearQuarantine } from "./platform/quarantine.js";
import { createPosixAuthorityLiveness, createWin32AuthorityLiveness } from "./authority-liveness.js";

const execFileAsync = promisify(execFile);

/** Environment scope recorded in the authority lock metadata. */
const DEFAULT_ENVIRONMENT_KEY = "desktop";

/** Injectable inputs for {@link createDesktopHostFactory} (Windows). */
export interface DesktopHostFactoryOptionsWin32 {
  readonly platform: "win32";
  /** Native platform operations backing Win32PlatformPort. */
  readonly services: Win32PlatformServices;
  /** Native filesystem/liveness/clock/random operations backing the authority lock. */
  readonly authorityLockServices: Win32AuthorityLockServices;
  /** Native SID/authority/reservation/ACL operations backing Win32PrivateEndpoint. */
  readonly endpointProviders: Win32EndpointProviders;
  /** Environment scope recorded in the lock metadata; defaults to "desktop". */
  readonly environmentKey?: string;
  /** Resolver environment injected into HostBackend (probe included). */
  readonly resolver?: Omit<RuntimeResolverEnvironment, "managedLookup">;
  /** Runtime resolution preference; defaults to `{ kind: "managed" }`. */
  readonly preference?: RuntimePreference;
  readonly deferredRuntime?: boolean;
  /** Client-visible arch; defaults from the running process. */
  readonly arch?: ArchId;
  /** Runtime start/stop port; absent means the composition stays read-only. */
  readonly runtimeSession?: DesktopRuntimeSessionPort;
  /** When set, wires a real `runtime.install` against local signed artifacts. */
  readonly managedInstall?: DesktopManagedInstallOptions;
  /** Facade seam providers; absent slots fail closed. */
  readonly facade?: DesktopFacadeSeams;
}

/** Injectable inputs for {@link createDesktopHostFactory} (macOS and Linux). */
export interface DesktopHostFactoryOptionsDarwin {
  readonly platform: "darwin" | "linux";
  /** Native platform operations backing DarwinPlatformPort. */
  readonly services: DarwinPlatformServices;
  /** Native filesystem/liveness/clock/random operations backing the authority lock. */
  readonly authorityLockServices: Win32AuthorityLockServices;
  /** Native authority/reservation/permission operations backing DarwinPrivateEndpoint. */
  readonly endpointProviders: DarwinEndpointProviders;
  /** Environment scope recorded in the lock metadata; defaults to "desktop". */
  readonly environmentKey?: string;
  /** Resolver environment injected into HostBackend (probe included). */
  readonly resolver?: Omit<RuntimeResolverEnvironment, "managedLookup">;
  /** Runtime resolution preference; defaults to `{ kind: "managed" }`. */
  readonly preference?: RuntimePreference;
  readonly deferredRuntime?: boolean;
  /** Client-visible arch; defaults from the running process. */
  readonly arch?: ArchId;
  /** Runtime start/stop port; absent means the composition stays read-only. */
  readonly runtimeSession?: DesktopRuntimeSessionPort;
  /** When set, wires a real `runtime.install` against local signed artifacts. */
  readonly managedInstall?: DesktopManagedInstallOptions;
  /** Facade seam providers; absent slots fail closed. */
  readonly facade?: DesktopFacadeSeams;
}

/** Injectable inputs for {@link createDesktopHostFactory}. */
export type DesktopHostFactoryOptions = DesktopHostFactoryOptionsWin32 | DesktopHostFactoryOptionsDarwin;

/**
 * Wires the real platform seam classes around the injected native services and
 * delegates composition to {@link createDesktopHostComposition}.
 */
export function createDesktopHostFactory(options: DesktopHostFactoryOptions): DesktopHostFactory {
  return {
    async create(): Promise<DesktopHostComposition> {
      let platform: PlatformPort;
      let authorityLock: any;
      let privateEndpoint: any;

      if (options.platform === "win32") {
        platform = new Win32PlatformPort(options.services);
        const profileDirectory = await platform.appDataDirectory();
        // The production authority lock creates its metadata file directly
        // with `wx`; provision the per-user profile directory first.
        await mkdir(profileDirectory, { recursive: true });
        authorityLock = new Win32AuthorityLock({
          profileDirectory,
          environmentKey: options.environmentKey ?? DEFAULT_ENVIRONMENT_KEY,
          services: options.authorityLockServices,
        });
        privateEndpoint = new Win32PrivateEndpoint(options.endpointProviders);
      } else {
        platform = new DarwinPlatformPort(options.services, options.platform);
        const profileDirectory = await platform.appDataDirectory();
        await mkdir(profileDirectory, { recursive: true });
        authorityLock = new Win32AuthorityLock({
          profileDirectory,
          environmentKey: options.environmentKey ?? DEFAULT_ENVIRONMENT_KEY,
          services: options.authorityLockServices,
          pathStyle: "posix",
        });
        privateEndpoint = new DarwinPrivateEndpoint(options.endpointProviders);
      }

      return await createDesktopHostComposition({
        platform,
        authorityLock,
        privateEndpoint,
        ...(options.runtimeSession === undefined ? {} : { runtimeSession: options.runtimeSession }),
        ...(options.resolver === undefined ? {} : { resolver: options.resolver }),
        ...(options.preference === undefined ? {} : { preference: options.preference }),
        ...(options.deferredRuntime === undefined ? {} : { deferredRuntime: options.deferredRuntime }),
        ...(options.arch === undefined ? {} : { arch: options.arch }),
        ...(options.managedInstall === undefined ? {} : { managedInstall: options.managedInstall }),
        ...(options.facade === undefined ? {} : { facade: options.facade }),
      });
    },
  };
}

/** Production workspace registry path (paths live only in the Host). */
function productionWorkspaceRegistryPath(): string {
  return join(desktopPaths().stateRoot, "workspaces.json");
}

/** Production pure-Node realizations of the native platform operations (Windows). */
function createProductionWin32PlatformServices(): Win32PlatformServices {
  return {
    async appDataDirectory(): Promise<string> {
      return desktopPaths().stateRoot;
    },
    async createCurrentUserOnlyEndpoint(profileDirectory: string): Promise<string> {
      // PlatformPort path: reserve a fresh authority in the shared registry
      // and apply the owner-only ACL, mirroring Win32PrivateEndpoint's flow.
      const providers = createProductionWin32EndpointProviders();
      const sid = await providers.currentUserSid();
      const authority = await providers.generateEndpointAuthority();
      const reserved = await providers.reserveEndpoint(authority, profileDirectory);
      if (!reserved) {
        throw new Error("private endpoint reservation collided; failing closed");
      }
      try {
        await providers.applyOwnerOnlyAcl(authority, sid);
      } catch (error) {
        await bestEffort(() => providers.releaseEndpoint(authority));
        throw error;
      }
      return authority;
    },
    async revealInExplorer(path: string): Promise<void> {
      await execFileAsync("explorer.exe", [`/select,${path}`]);
    },
    async openExternal(url: string): Promise<void> {
      await execFileAsync("explorer.exe", [url]);
    },
  };
}

/** Production pure-Node realizations of the native platform operations (POSIX). */
function createProductionDarwinPlatformServices(platform: "darwin" | "linux" = "darwin"): DarwinPlatformServices {
  return {
    async appDataDirectory(): Promise<string> {
      return desktopPaths().stateRoot;
    },
    async createCurrentUserOnlyEndpoint(profileDirectory: string): Promise<string> {
      // PlatformPort path: reserve a fresh authority in the shared registry
      // and apply owner-only permissions, mirroring DarwinPrivateEndpoint's flow.
      const providers = createProductionDarwinEndpointProviders();
      const authority = await providers.generateEndpointAuthority();
      const reserved = await providers.reserveEndpoint(authority, profileDirectory);
      if (!reserved) {
        throw new Error("private endpoint reservation collided; failing closed");
      }
      try {
        await providers.applyOwnerOnlyPermissions(authority);
      } catch (error) {
        await bestEffort(() => providers.releaseEndpoint(authority));
        throw error;
      }
      return authority;
    },
    async revealInFinder(path: string): Promise<void> {
      if (platform === "linux") {
        await execFileAsync("xdg-open", [dirname(path)]);
        return;
      }
      await execFileAsync("open", ["-R", path]);
    },
    async openExternal(url: string): Promise<void> {
      if (platform === "linux") {
        await execFileAsync("xdg-open", [url]);
        return;
      }
      await execFileAsync("open", [url]);
    },
  };
}

function environmentKeyFromLockContent(content: string): string {
  const parsed = JSON.parse(content) as { environmentKey?: unknown };
  if (typeof parsed.environmentKey !== "string" || parsed.environmentKey.length === 0) {
    throw new Error("authority lock content is missing environmentKey");
  }
  return parsed.environmentKey;
}

/** Production authority lock services over the profile lock file. */
function createProductionAuthorityLockServices(): Win32AuthorityLockServices {
  const liveness = process.platform === "win32"
    ? createWin32AuthorityLiveness()
    : createPosixAuthorityLiveness({
        // macOS has a per-user temp root; Linux shares /tmp and needs a uid scope.
        socketDirectory: async () => ensurePrivateSocketDirectory(
          process.platform === "linux" ? `authority-${process.getuid!()}` : "authority",
          { tmpRoot: await desktopSocketTmpRoot() },
        ),
      });
  return {
    async createExclusive(lockFilePath: string, content: string): Promise<boolean> {
      let handle: FileHandle;
      try {
        handle = await open(lockFilePath, "wx");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
          return false;
        }
        throw error;
      }
      try {
        await handle.writeFile(content, "utf8");
      } finally {
        await handle.close();
      }
      const environmentKey = environmentKeyFromLockContent(content);
      if (!(await liveness.acquire(environmentKey))) {
        await bestEffort(() => unlink(lockFilePath));
        return false;
      }
      return true;
    },
    async read(lockFilePath: string): Promise<string | null> {
      try {
        return await readFile(lockFilePath, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          return null;
        }
        throw error;
      }
    },
    async compareAndRemove(lockFilePath: string, expectedContent: string): Promise<boolean> {
      let current: string;
      try {
        current = await readFile(lockFilePath, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          return false;
        }
        throw error;
      }
      if (current !== expectedContent) {
        return false;
      }
      try {
        await unlink(lockFilePath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          return false;
        }
        throw error;
      }
      await liveness.release(environmentKeyFromLockContent(expectedContent));
      return true;
    },
    async isOwnerAlive(metadata): Promise<boolean> {
      return liveness.isHeld(metadata.environmentKey);
    },
    nowIso: () => new Date().toISOString(),
    randomId: () => randomBytes(16).toString("base64url"),
  };
}

/** Production private-endpoint providers over the shared reservation registry (Windows). */
function createProductionWin32EndpointProviders(): Win32EndpointProviders {
  const registryRoot = (): string => desktopPaths().endpointRegistryRoot;
  const reservationPath = (authority: string): string => join(registryRoot(), authority);
  return {
    currentUserSid: resolveCurrentWindowsUserSid,
    generateEndpointAuthority: () => randomBytes(24).toString("base64url"),
    async reserveEndpoint(authority: string, profileDirectory: string): Promise<boolean> {
      const path = reservationPath(authority);
      try {
        await mkdir(registryRoot(), { recursive: true });
        await mkdir(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
          return false;
        }
        throw error;
      }
      try {
        await writeFile(join(path, "reservation.json"), JSON.stringify({ profileDirectory, createdAt: new Date().toISOString() }), {
          encoding: "utf8",
          flag: "wx",
        });
      } catch (error) {
        await bestEffort(() => rm(path, { recursive: true, force: true }));
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
          return false;
        }
        throw error;
      }
      return true;
    },
    async applyOwnerOnlyAcl(authority: string, sid: string): Promise<void> {
      // The reservation registry entry is the owned resource; the runtime
      // pipe itself inherits current-user protection from the spawning user.
      const icacls = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "icacls.exe");
      await execFileAsync(icacls, [reservationPath(authority), "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`], { windowsHide: true });
    },
    async releaseEndpoint(authority: string): Promise<void> {
      try {
        await rm(reservationPath(authority), { recursive: true, force: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw error;
        }
      }
    },
  };
}

/** Production private-endpoint providers over the shared reservation registry (macOS). */
function createProductionDarwinEndpointProviders(): DarwinEndpointProviders {
  const registryRoot = (): string => desktopPaths().endpointRegistryRoot;
  const reservationPath = (authority: string): string => join(registryRoot(), authority);
  return {
    generateEndpointAuthority: () => randomBytes(24).toString("base64url"),
    async reserveEndpoint(authority: string, profileDirectory: string): Promise<boolean> {
      const path = reservationPath(authority);
      try {
        await mkdir(registryRoot(), { recursive: true, mode: 0o700 });
        await mkdir(path, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
          return false;
        }
        throw error;
      }
      try {
        await writeFile(join(path, "reservation.json"), JSON.stringify({ profileDirectory, createdAt: new Date().toISOString() }), {
          encoding: "utf8",
          flag: "wx",
          mode: 0o600,
        });
      } catch (error) {
        await bestEffort(() => rm(path, { recursive: true, force: true }));
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
          return false;
        }
        throw error;
      }
      return true;
    },
    async applyOwnerOnlyPermissions(authority: string): Promise<void> {
      // mkdir/writeFile modes are filtered by the umask: set them explicitly,
      // then fail closed unless both entries are this user's, owner-only.
      const directory = reservationPath(authority);
      const reservation = join(directory, "reservation.json");
      await chmod(directory, 0o700);
      await chmod(reservation, 0o600);
      const uid = process.getuid?.();
      for (const [path, mode] of [[directory, 0o700], [reservation, 0o600]] as const) {
        const metadata = await lstat(path);
        if (metadata.isSymbolicLink() || (uid !== undefined && metadata.uid !== uid) || (metadata.mode & 0o777) !== mode) {
          throw new Error("endpoint reservation is not owner-only");
        }
      }
    },
    async releaseEndpoint(authority: string): Promise<void> {
      try {
        await rm(reservationPath(authority), { recursive: true, force: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw error;
        }
      }
    },
  };
}

export const pendingRuntimeArtifact = createPendingArtifactRegistry();

/** Packaged extraFiles layout; unpackaged keeps AppData runtimes + repo artifact discovery. */
function productionManagedInstall(hostLog: HostLog, options: ProductionHostOptions): DesktopManagedInstallOptions {
  const layout = options.installLayout;
  return {
    seedOnStart: true,
    pendingArtifact: pendingRuntimeArtifact,
    // Packaged builds trust only the keys they ship; env overrides are for development.
    environmentTrustedKeys: !options.packaged,
    activateOptions: {
      selfCheck: withCodeSignatureCheck(createSmokeTestRunner({
        timeoutMs: 240_000,
        onOutput: (stream, text) => {
          for (const line of text.split(/\r?\n/u)) {
            if (line.trim().length > 0) hostLog.write("info", `runtime.self_check.${stream}`, line);
          }
        },
      })),
    },
    ...(process.platform === "darwin"
      ? { prepareStaging: (directory: string) => clearQuarantine(directory, { warn: (detail) => hostLog.write("warn", "runtime.quarantine_clear", detail) }) }
      : {}),
    ...(layout === undefined
      ? {}
      : {
          installDirectory: layout.installDirectory,
          artifactRoot: layout.artifactRoot,
          trustedKeysDirectory: layout.keysDirectory,
        }),
  };
}

export interface ProductionDesktopHostFactory extends DesktopHostFactory {
  readonly log: HostLog;
  /** Resolve an opaque workspaceId to its Host-owned canonical cwd. */
  resolveWorkspaceCwd(workspaceId: string): Promise<string>;
  /** Current active workspace cwd, used by the local PTY manager. */
  activeWorkspaceCwd(): string | undefined;
  isBusy(): boolean;
  scheduledPromptsCount(): number;
  updateRestartBlocker(): string | undefined;
  rollbackRuntime(): Promise<void>;
  pruneRuntimes(): Promise<void>;
  shutdownForUpdate(onShutdownStarted: () => void): Promise<void>;
}

/**
 * Production factory plus the narrow Main-only workspace lookup used by
 * Desktop chrome (external editor / file manager / local terminal cwd).
 * These methods stay in the Main process and never cross the Host facade.
 * Packaged builds keep the live `omp.exe` under `$INSTDIR\runtime`.
 */
export interface ProductionHostOptions {
  readonly reportStartup?: ReportStartup;
  readonly onPtyInputWait?: DesktopRuntimeSessionPortOptions["onPtyInputWait"];
  readonly environmentKey?: string;
  readonly packaged?: boolean;
  readonly installLayout?: ReturnType<typeof packagedRuntimeInstallLayout>;
  readonly pickDirectory?: () => Promise<string | undefined>;
  readonly systemFiles?: Pick<import("./system-files.js").SystemFileServiceOptions, "knownFolders" | "trash">;
  readonly managedBrowser?: boolean;
  readonly memoryCredentials?: MemoryCredentialProvider;
  /** Settles once `process.env` is ready to spawn with (the macOS login shell). */
  readonly loginEnvironment?: Promise<LoginEnvironmentStatus>;
  readonly beforeCreate?: () => Promise<void>;
  readonly afterCreate?: (composition: DesktopHostComposition, workspaceSelected: boolean) => Promise<boolean>;
  readonly openUrl?: (url: string) => Promise<void>;
  readonly revealDirectory?: (absDir: string) => Promise<void>;
}

export function createProductionHostFactory(options: ProductionHostOptions = {}): ProductionDesktopHostFactory {
  const registry = new WorkspaceRegistry(productionWorkspaceRegistryPath());
  let registryReady: Promise<void> | undefined;
  const ensureRegistry = (): Promise<void> => {
    registryReady ??= registry.load().then(() => {
      for (const workspace of registry.list()) if (workspace.unavailable) hostLog.write("warn", "workspace.stale", `workspace=${workspace.workspaceId}`);
    });
    return registryReady;
  };
  const pickDirectory = options.pickDirectory ?? (async () => { throw new Error(desktopText("请使用项目路径打开文件夹", "Open a folder using its project path")); });
  const hostLog = createHostFileLog({
    directory: defaultHostLogsDirectory(),
  });
  let stopPerformance: (() => void) | undefined;
  let loginEnvironmentLogged = false;
  const awaitLoginEnvironment = async (): Promise<void> => {
    const status = await options?.loginEnvironment;
    if (status === undefined || status === "skipped" || loginEnvironmentLogged) return;
    loginEnvironmentLogged = true;
    hostLog.write(status === "resolved" ? "info" : "warn", "desktop.login_env", status);
  };
  const stateRoot = desktopPaths().stateRoot;
  const chatRoot = join(stateRoot, "chat");
  const chatCwd = join(chatRoot, "work");
  const chatWorkspace = {
    get cwd() { return registry.get(CHAT_WORKSPACE_ID)?.canonicalPath ?? chatCwd; },
    async ensure() {
      await ensureRegistry();
      await mkdir(chatRoot, { recursive: true, mode: 0o700 });
      if (!(await isUsableWorkspaceDirectory(chatRoot))) {
        throw new StudioHostError("INVALID_ARGUMENT", desktopText("纯对话工作区不可用", "The Chat workspace is unavailable"));
      }
      await mkdir(chatCwd, { recursive: true, mode: 0o700 });
      return (await registry.upsertByPath(chatCwd, undefined, "Chat", false, "chat")).canonicalPath;
    },
  };
  const catalogIndex = new SessionCatalogIndex({
    cacheDirectory: join(stateRoot, "cache"),
    hasExclusiveAuthorityLock: true,
    resolveWorkspaceId: (cwdKey) => {
      if (workspacePathKey(chatWorkspace.cwd) === cwdKey) return CHAT_WORKSPACE_ID;
      const match = registry.list().find((entry) => entry.managed !== "canvas" && workspacePathKey(entry.canonicalPath) === cwdKey);
      return match?.workspaceId;
    },
    onDiagnostic: (info) => hostLog.write(info.level, info.event, info.detail),
  });
  // Runtime 进程由 Host 生命周期管理；Worker 的停驻/唤醒由 OMP Runtime
  // 内部 AgentLifecycleManager 负责。桌面层不因空闲或容量淘汰 Runtime，
  // 避免后台切换时把 Worker 内存维护表现成 Bridge 断开。
  const runtimeSession = createDesktopRuntimeSessionPort({ log: hostLog, workspaces: registry, chatWorkspace, onCatalogMutated: hint => catalogIndex.notifyMutated(hint), ...(options.onPtyInputWait ? { onPtyInputWait: options.onPtyInputWait } : {}), ...(options?.managedBrowser ? { managedBrowser: true } : {}), ...(options?.memoryCredentials ? { memoryCredentials: options.memoryCredentials } : {}) });
  const gitProcessRunner = new HostProcessRunner();
  const gitWriteQueue = new GitWriteQueue();
  const git = createDesktopGitService({
    registry,
    pickDirectory,
    preferencesPath: join(desktopPaths().stateRoot, "git-preferences.json"),
    runner: gitProcessRunner,
    queue: gitWriteQueue,
  });
  const github = createDesktopGithubService({ registry, runner: gitProcessRunner, queue: gitWriteQueue });
  let activeComposition: DesktopHostComposition | undefined;
  const deleteSessions = async (cwd: string, retainForWorkspace?: string) => {
    if (!activeComposition?.deleteWorkspaceSessions) throw new Error(desktopText("此 Host 无法删除项目会话", "Session cleanup is unavailable on this Host"));
    return activeComposition.deleteWorkspaceSessions(cwd, retainForWorkspace);
  };
  const canvasWorkspace = async (workspaceId: string) => {
    await ensureRegistry();
    const workspace = registry.get(workspaceId);
    if (workspace && workspace.managed !== "canvas") throw new Error(desktopText("画布工作区已不再由 Studio 管理", "The canvas workspace is no longer managed by Studio"));
    return workspace;
  };
  const canvas = new CanvasProjectStore(join(stateRoot, "canvas", "v1"), {
    registerWorkspace: async (dir, name) => {
      await ensureRegistry();
      return (await registry.upsertByPath(dir, new Date().toISOString(), name, false, "canvas")).workspaceId;
    },
    removeWorkspace: async id => { if (await canvasWorkspace(id)) await registry.remove(id); },
    workspaceCwd: async id => (await canvasWorkspace(id))?.canonicalPath,
    openSession: async (workspaceId, bound) => {
      if (!activeComposition) throw new Error(desktopText("此 Host 无法启动画布会话", "Canvas session startup is unavailable on this Host"));
      await activeComposition.whenRuntimeReady?.();
      const workspace = await canvasWorkspace(workspaceId);
      if (!workspace) throw new Error(desktopText("画布工作区已不存在", "The canvas workspace no longer exists"));
      const previous = bound ? runtimeSession.sessionFor!(bound, workspaceId) : undefined;
      const session = await runtimeSession.openContextSession!({ workspaceId, cwd: workspace.canonicalPath },
        bound ? { kind: "resume", sessionId: bound } : { kind: "fresh" });
      const sessionId = session?.controller.publication()?.snapshot.sessionId;
      if (!sessionId) throw new Error(desktopText("无法启动画布会话；原会话保持不变", "Unable to start the canvas session; its previous binding is unchanged"));
      return {
        sessionId,
        ...(session !== previous ? { rollback: async () => { await runtimeSession.evacuateResident!(sessionId, { replaceActive: false }); } } : {}),
      };
    },
    deleteSessions,
    startMedia: async (project, submissionId, request) => {
      const workspace = await canvasWorkspace(project.workspaceId);
      if (!workspace || !project.sessionId) throw new Error(desktopText("画布会话不可用", "Canvas session is unavailable"));
      const session = await runtimeSession.openContextSession!({ workspaceId: project.workspaceId, cwd: workspace.canonicalPath },
        { kind: "resume", sessionId: project.sessionId });
      if (!session) throw new Error(desktopText("画布会话正在重连", "The canvas session is reconnecting"));
      return startCanvasMedia(session, runtimeMediaFilesForLibrary(artifactLibraryForProfile(stateRoot)), project, submissionId, request);
    },
    deleteArtifacts: async workspaceId => {
      const library = artifactLibraryForProfile(stateRoot);
      for (;;) {
        const page = await library.list({ workspaceId, limit: 200 });
        for (const artifact of page.artifacts) await library.remove(artifact.artifactId);
        if (!page.nextCursor) break;
      }
    },
  });
  const workspaceCwd: { current: string | undefined } = { current: undefined };
  // Accepted Runtime workspace bindings also move Main's local chrome cwd.
  const workspaces = createOmpWorkspaceService({
    registry,
    chatWorkspaceId: CHAT_WORKSPACE_ID,
    pickDirectory,
    isRuntimeBound: workspaceId => {
      if (activeComposition?.status !== "ready") return false;
      const { activeSessionId, residents } = runtimeSession.listResidents!();
      return residents.some(row => row.sessionId === activeSessionId && row.workspaceId === workspaceId);
    },
    onActivated: async (stored) => {
      workspaceCwd.current = stored.canonicalPath;
      await activeComposition?.rebindWorkspace({
        workspaceId: stored.workspaceId,
        cwd: stored.canonicalPath,
      }, { launchIfMissing: false });
    },
    onDeactivated: async () => {
      workspaceCwd.current = undefined;
      await activeComposition?.rebindWorkspace(undefined);
    },
    // Sweep a project's session records when `workspace.remove` asks for it.
    // Reads the live composition lazily; the sweep is mostly disk work, so it
    // does not require the Runtime to be ready (resident sessions, if any, are
    // evacuated by the sweep itself).
    deleteWorkspaceSessions: deleteSessions,
    async moveWorkspace(id, destination) {
      if (!activeComposition?.moveWorkspace) throw new Error(desktopText("此 Host 不支持移动项目文件夹", "This Host cannot move project folders"));
      await activeComposition.moveWorkspace(registry, id, destination);
    },
  });
  const facade: DesktopFacadeSeams = {
    ...(options.reportStartup === undefined ? {} : { reportStartup: options.reportStartup }),
    chatWorkspace,
    async resolveForkWorkspace(workspaceId) {
      await ensureRegistry();
      const project = registry.get(workspaceId);
      if (!project || project.managed || !(await isUsableWorkspaceDirectory(project.canonicalPath))) return undefined;
      return project.canonicalPath;
    },
    canvas: {
      list: async () => ({ projects: await canvas.list() }),
      read: ({ projectId }) => canvas.read(projectId),
      runs: async ({ projectId }) => ({ runs: await canvas.runs(projectId) }),
      create: async ({ name, seedArtifactIds = [] }) => {
        const library = artifactLibraryForProfile(stateRoot);
        const seedArtifacts = await Promise.all(seedArtifactIds.map(async artifactId => {
          const { record: { kind, name, mimeType } } = await library.resolve(artifactId);
          if (kind !== "image" && kind !== "audio" && kind !== "video") throw new Error(desktopText("请选择图片、音频或视频", "Choose an image, audio or video artifact"));
          return { artifactId, kind, name, mimeType } as const;
        }));
        return { project: await canvas.create({ name, seedArtifacts }) };
      },
      rename: async ({ projectId, name }) => ({ project: await canvas.rename(projectId, name) }),
      ensureSession: ({ projectId }) => canvas.ensureSession(projectId),
      start: async ({ projectId, nodeId, baseRevision, request }) => ({ binding: await canvas.start(projectId, nodeId, baseRevision, request) }),
      releaseRun: async ({ projectId, jobId }) => { await canvas.releaseRun(projectId, jobId); return { released: true }; },
      save: ({ projectId, document, baseRevision }) => canvas.save(projectId, document, baseRevision),
      delete: async ({ projectId, deleteArtifacts }) => { await canvas.delete(projectId, deleteArtifacts); return { projectId, deleted: true }; },
    },
    resolveImportWorkspace: async (workspaceId) => {
      await ensureRegistry();
      const stored = registry.get(workspaceId);
      return stored?.managed === "chat" ? undefined : stored?.canonicalPath;
    },
    registerImportedWorkspace: async (cwd) => { await ensureRegistry(); return (await registry.upsertByPath(cwd, new Date().toISOString(), undefined, false)).workspaceId; },
    hostLog,
    managedSkillSources: async sessionIds => {
      await ensureRegistry();
      const workspaces = registry.list().filter(entry => !entry.managed);
      const { sessions } = await scanSessionCatalog({ includeCliSessions: true, locate: { workspaces, sessionIds } });
      return {
        workspaces: workspaces.map(entry => ({ workspaceId: entry.workspaceId, root: entry.canonicalPath })),
        sessions: sessions.map(entry => ({
          workspaceId: entry.workspaceId!,
          sessionId: entry.sessionId,
          ...(entry.title ? { label: entry.title } : {}),
        })),
      };
    },
    catalog: createWorkspaceSessionCatalog(
      () => workspaceCwd.current,
      async (workspaceId) => {
        await ensureRegistry();
        if (workspaceId === CHAT_WORKSPACE_ID) return chatWorkspace.cwd;
        return registry.get(workspaceId)?.canonicalPath;
      },
      async () => { await ensureRegistry(); return registry.list().filter(entry => entry.managed !== "canvas"); },
      catalogIndex,
    ),
    ...(options?.openUrl === undefined ? {} : { openUrl: options.openUrl }),
    ...(options?.revealDirectory === undefined ? {} : { revealDirectory: options.revealDirectory }),
    workspaces,
    workspaceFiles: createWorkspaceFileService({ registry }),
    systemFiles: createSystemFileService({ registry, ...options.systemFiles }),
    git,
    github,
    gitlab: new DesktopGitLabService(registry, git, gitProcessRunner),
    disposeHostOperations: () => {
      stopPerformance?.(); stopPerformance = undefined;
      gitProcessRunner.cancelAll();
      git.dispose();
      void catalogIndex.dispose();
    },
    getWorkspaceCwd: () => workspaceCwd.current,
    onRuntimeWorkspaceChanged: workspace => { workspaceCwd.current = workspace.cwd; },
    getActiveWorkspace: () => {
      const activeId = registry.activeWorkspaceId;
      if (activeId === undefined) {
        return undefined;
      }
      const stored = registry.get(activeId);
      if (stored === undefined) {
        return undefined;
      }
      return { workspaceId: stored.workspaceId, cwd: stored.canonicalPath };
    },
  };
  const baseOptions = {
    environmentKey: options.environmentKey ?? `desktop-${createHash("sha256").update(process.platform === "win32" ? desktopPaths().stateRoot.toLowerCase() : desktopPaths().stateRoot).digest("hex").slice(0, 24)}`,
    authorityLockServices: createProductionAuthorityLockServices(),
    resolver: {
      probe: createProcessProbe({
        ...(windowsJobs && { containment: windowsJobs }),
        onLaunch: ({ kind, queueMs, createMs }) => hostLog.write("info", "runtime.create",
          `kind=${kind} queueMs=${queueMs.toFixed(2)} createMs=${createMs.toFixed(2)}`),
        onOutput: (stream, text) => {
          for (const line of text.split(/\r?\n/u)) {
            if (line.trim().length > 0) hostLog.write("info", `runtime.probe.${stream}`, line);
          }
        },
      }),
    },
    runtimeSession,
    deferredRuntime: true,
    managedInstall: productionManagedInstall(hostLog, options),
    facade,
  };
  if (process.platform !== "win32" && process.platform !== "darwin" && process.platform !== "linux") {
    throw new Error(`OMP Studio does not support ${process.platform}`);
  }
  const factory = createDesktopHostFactory({
    ...(process.platform === "win32"
      ? {
          platform: "win32" as const,
          services: createProductionWin32PlatformServices(),
          endpointProviders: createProductionWin32EndpointProviders(),
        }
      : {
          platform: process.platform,
          services: createProductionDarwinPlatformServices(process.platform),
          endpointProviders: createProductionDarwinEndpointProviders(),
        }),
    ...baseOptions,
  });
  return {
    log: hostLog,
    async create(): Promise<DesktopHostComposition> {
      try {
        await awaitLoginEnvironment();
        await options.beforeCreate?.();
        options.reportStartup?.("host");
        // The registry file is loaded once, before the first composition can
        // serve any renderer query.
        await ensureRegistry();
        const activeId = registry.activeWorkspaceId;
        if (activeId !== undefined) {
          const stored = registry.list().find((entry) => entry.workspaceId === activeId);
          if (stored !== undefined) workspaceCwd.current = stored.canonicalPath;
        }
        let composition = await factory.create();
        if (await options.afterCreate?.(composition, workspaceCwd.current !== undefined)) {
          options.reportStartup?.("host");
          composition = await factory.create();
        }
        activeComposition = composition;
        stopPerformance ??= startHostPerformance(hostLog);
        return composition;
      } catch (error) {
        options.reportStartup?.("failed");
        throw error;
      }
    },
    async resolveWorkspaceCwd(workspaceId: string): Promise<string> {
      await ensureRegistry();
      const stored = registry.get(workspaceId);
      if (stored === undefined || stored.managed === "chat") {
        throw new Error(`desktop workspace shell: unknown workspace id ${workspaceId}`);
      }
      return stored.canonicalPath;
    },
    activeWorkspaceCwd(): string | undefined {
      return workspaceCwd.current;
    },
    isBusy(): boolean {
      return activeComposition?.isBusy() ?? false;
    },
    scheduledPromptsCount(): number {
      return activeComposition?.scheduledPromptsCount?.() ?? 0;
    },
    updateRestartBlocker(): string | undefined {
      return activeComposition?.updateRestartBlocker?.();
    },
    async rollbackRuntime(): Promise<void> {
      if (!activeComposition?.rollbackRuntime) throw new Error("Managed Runtime maintenance is unavailable");
      await activeComposition.rollbackRuntime();
    },
    async pruneRuntimes(): Promise<void> {
      if (!activeComposition?.pruneRuntimes) throw new Error("Managed Runtime maintenance is unavailable");
      await activeComposition.pruneRuntimes();
    },
    async shutdownForUpdate(onShutdownStarted: () => void): Promise<void> {
      if (activeComposition?.prepareUpdateRestart) await activeComposition.prepareUpdateRestart(onShutdownStarted);
      else onShutdownStarted();
      await activeComposition?.shutdown();
    },
  };
}

async function bestEffort(run: () => void | Promise<void>): Promise<void> {
  try {
    // Normalize sync seam callbacks (void) to a promise so cleanup failures
    // stay caught here; the caller rethrows the original failure.
    await Promise.resolve(run());
  } catch {
    // Cleanup must not mask the original failure.
  }
}
