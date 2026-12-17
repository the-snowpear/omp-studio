import { windowsJobs } from "../platform/windows-process.js";
import { randomUUID } from "node:crypto";
import { join, resolve, isAbsolute } from "node:path";
import { privateEndpoint, type PlatformPort } from "@omp-studio/platform";
import { SessionCatalogIndex, WorkspaceRegistry, createProcessProbe, workspacePathKey } from "@omp-studio/studio-host";
import { createOmpWorkspaceService } from "@omp-studio/host-client-api/workspaces";
import type { WorkspaceId, WorkspaceListReadModel } from "@omp-studio/client-contract";
import { createDesktopHostComposition } from "../host-composition.js";
import { createDesktopRuntimeSessionPort } from "../runtime-session.js";
import { createDesktopGitService } from "../git-service.js";
import { createDesktopGithubService } from "../github-service.js";
import { DesktopGitLabService } from "../gitlab-service.js";
import { GitWriteQueue, HostProcessRunner } from "../git-process.js";
import { createWorkspaceFileService } from "../workspace-files.js";
import { createSystemFileService } from "../system-files.js";
import { createWorkspaceSessionCatalog } from "../session-commands.js";
import { createHostFileLog } from "../host-log.js";
import { loadInstallerTrustedKeys } from "../runtime-install.js";
import { remoteAuthority } from "./authority.js";
import type { DesktopHostComposition } from "../types.js";
import { remotePlatform, secureRemoteDirectory } from "./platform.js";
import { RemoteNetworkProxy } from "./network-proxy.js";
import { applyRemoteProvisioning, type RemoteProvisioning } from "./provisioning.js";
import { TransientMemoryCredentials, type MemoryCredentialEntry } from "../memory-credentials.js";
import { timeTravelService, type TimeTravelSettings } from "../time-travel-service.js";

export interface RemoteHostOptions {
  readonly stateDirectory: string;
  readonly runtimeDirectory: string;
  readonly trustedKeysDirectory: string;
}

export interface RemoteHost {
  updateTimeTravelSettings?(settings: TimeTravelSettings): Promise<void>;
  readonly network?: RemoteNetworkProxy;
  provision?(input: RemoteProvisioning): Promise<void>;
  replaceMemoryCredentials?(entries: MemoryCredentialEntry[]): void;
  readonly composition: DesktopHostComposition;
  workspacePath(workspaceId: string): string;
  registerWorkspace(path: string, name?: string): Promise<WorkspaceListReadModel>;
  close(): Promise<void>;
}

/** Headless composition shares domain services, never imports the Electron factory. */
export async function createRemoteHost(options: RemoteHostOptions): Promise<RemoteHost> {
  const platform = remotePlatform(process.platform);
  const network = new RemoteNetworkProxy();
  await network.start();
  // These belong only to this private Host and its children, never the user's shell configuration.
  for (const name of ["PI_PROXY", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]) process.env[name] = network.proxyUrl;
  process.env.NO_PROXY = "localhost,127.0.0.1,::1";
  const stateDirectory = resolve(options.stateDirectory);
  await secureRemoteDirectory(stateDirectory);
  const registry = new WorkspaceRegistry(join(stateDirectory, "workspaces.json"));
  await registry.load();
  const log = createHostFileLog({ directory: join(stateDirectory, "logs") });
  const catalogIndex = new SessionCatalogIndex({
    cacheDirectory: join(stateDirectory, "cache"),
    hasExclusiveAuthorityLock: true,
    resolveWorkspaceId: (cwdKey) =>
      registry.list().find((entry) => entry.managed !== "canvas" && workspacePathKey(entry.canonicalPath) === cwdKey)?.workspaceId,
    onDiagnostic: (info) => log.write(info.level, info.event, info.detail),
  });
  const memoryCredentials = new TransientMemoryCredentials();
  const runtimes = createDesktopRuntimeSessionPort({ log, memoryCredentials, workspaces: registry, onCatalogMutated: hint => catalogIndex.notifyMutated(hint) });
  const runner = new HostProcessRunner();
  const queue = new GitWriteQueue();
  const pickDirectory = async (): Promise<undefined> => { throw new Error("Choose a remote directory with workspace.register"); };
  const git = createDesktopGitService({ registry, runner, queue, pickDirectory, preferencesPath: join(stateDirectory, "git-preferences.json") });
  const github = createDesktopGithubService({ registry, runner, queue });
  let cwd = registry.activeWorkspaceId ? registry.get(registry.activeWorkspaceId)?.canonicalPath : undefined;
  let composition: DesktopHostComposition | undefined;
  const offWorkspace = runtimes.attachWorkspaceSink?.(workspace => { cwd = workspace.cwd; });
  const workspaces = createOmpWorkspaceService({
    registry,
    pickDirectory,
    onActivated: async stored => {
      cwd = stored.canonicalPath;
      await composition?.rebindWorkspace({ workspaceId: stored.workspaceId, cwd }, { launchIfMissing: false });
    },
    onDeactivated: async () => {
      cwd = undefined;
      await composition?.rebindWorkspace(undefined);
    },
    deleteWorkspaceSessions: path => composition!.deleteWorkspaceSessions!(path),
    moveWorkspace: (id, destination) => composition!.moveWorkspace!(registry, id, destination),
  });
  const { key: authorityKey, liveness } = remoteAuthority(stateDirectory);
  const unavailable = async (): Promise<never> => { throw new Error("Desktop system actions are unavailable on this remote Host"); };
  const port: PlatformPort = {
    platform,
    appDataDirectory: async () => stateDirectory,
    runtimeExecutableName: () => platform === "win32" ? "omp.exe" : "omp",
    createPrivateEndpoint: async () => privateEndpoint(platform === "win32" ? "named-pipe" : "unix-socket", randomUUID()),
    revealPath: unavailable,
    openExternal: unavailable,
  };
  const dispose = (): void => { offWorkspace?.(); runner.cancelAll(); git.dispose(); void catalogIndex.dispose(); };
  try {
    const installer = await loadInstallerTrustedKeys(options.trustedKeysDirectory, { environment: false }) ?? { trustedKeys: {} };
    composition = await createDesktopHostComposition({
      platform: port,
      authorityLock: { acquire: async () => {
        if (!await liveness.acquire(authorityKey)) throw new Error("A remote Host already owns this profile");
        return { authorityId: randomUUID(), epoch: randomUUID(), release: () => liveness.release(authorityKey) };
      } },
      privateEndpoint: { createCurrentUserOnly: async () => ({ endpoint: await port.createPrivateEndpoint(stateDirectory), release: async () => {} }) },
      installer,
      managedInstall: { installDirectory: resolve(options.runtimeDirectory), trustedKeysDirectory: resolve(options.trustedKeysDirectory), environmentTrustedKeys: false, locateArtifact: async () => undefined },
      resolver: { probe: createProcessProbe(windowsJobs ? { containment: windowsJobs } : {}) },
      runtimeSession: runtimes,
      deferredRuntime: true,
      facade: {
        hostLog: log,
        workspaces,
        workspaceFiles: createWorkspaceFileService({ registry }),
        systemFiles: createSystemFileService({ registry }),
        git, github,
        gitlab: new DesktopGitLabService(registry, git, runner),
        catalog: createWorkspaceSessionCatalog(() => cwd, workspaceId => registry.get(workspaceId)?.canonicalPath, () => registry.list(), catalogIndex),
        getWorkspaceCwd: () => cwd,
        getActiveWorkspace: () => {
          const stored = registry.activeWorkspaceId ? registry.get(registry.activeWorkspaceId) : undefined;
          return stored ? { workspaceId: stored.workspaceId, cwd: stored.canonicalPath } : undefined;
        },
        resolveImportWorkspace: async workspaceId => registry.get(workspaceId)?.canonicalPath,
        registerImportedWorkspace: async path => (await registry.upsertByPath(path, undefined, undefined, false)).workspaceId,
        disposeHostOperations: dispose,
      },
    });
    const host = composition;
    return {
      updateTimeTravelSettings: async settings => { await timeTravelService(stateDirectory).updateSettings(settings); },
      network,
      provision: input => applyRemoteProvisioning(stateDirectory, network.brokerUrl, input),
      replaceMemoryCredentials: entries => memoryCredentials.replace(entries),
      composition: host,
      workspacePath(workspaceId) {
        const stored = registry.get(workspaceId);
        if (!stored) throw new Error("Unknown remote workspace");
        return stored.canonicalPath;
      },
      async registerWorkspace(path, name) {
        if (!isAbsolute(path)) throw new Error("Remote workspace path must be absolute on the remote system");
        const stored = await registry.upsertByPath(path, undefined, name?.trim() || undefined, false);
        return workspaces.open({ workspaceId: stored.workspaceId as WorkspaceId });
      },
      close: async () => { await host.shutdown(); await network.close(); },
    };
  } catch (error) { dispose(); await network.close(); throw error; }
}
