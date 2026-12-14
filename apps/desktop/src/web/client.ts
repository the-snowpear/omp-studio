import { execFile, spawn } from "node:child_process";
import { mkdir, open, readFile, writeFile, rm } from "node:fs/promises";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { ClientTransport, ClientEvent } from "@omp-studio/client-contract";
import { eventMatchesScope } from "@omp-studio/client";
import { desktopPaths } from "../platform/desktop-paths.js";
import { createHostFileLog } from "../host-log.js";
import type {
  ProductionDesktopHostFactory,
  ProductionHostOptions,
} from "../host-factory.js";
import type { DesktopHostComposition } from "../types.js";
import type { StartupSnapshot } from "../startup-progress-shared.js";
import type { RemotePeer } from "../remote/wire.js";
import {
  getDesktopLanguage,
  onDesktopLanguageChange,
} from "../desktop-language-shared.js";
import { attachArtifactLibrary } from "../artifact-library.js";
import { SharedArtifactLibrary } from "./artifacts.js";
import { connectLocalChannel, type HostCall } from "./local-channel.js";
import type { ControlState } from "./control.js";
import { resolveDesktopHostMode } from "./host-mode.js";
import type { startSharedHost, SharedHostDesktopHooks } from "./daemon.js";
import type { MemoryCredentialEntry } from "../memory-credentials.js";
import { AuthorityAlreadyOwnedError } from "@omp-studio/platform-win32";

type InProcessHost = Awaited<ReturnType<typeof startSharedHost>>;

export interface SharedHostLaunch {
  port?: number;
  executable: string;
  entry: string;
  rendererDirectory: string;
  installLayout?: ProductionHostOptions["installLayout"];
  packaged?: boolean;
}

function isLocalChannelUnavailable(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ECONNREFUSED";
}

async function waitForSharedHost(
  state: string,
  expectedVersion: string,
  logPath: string,
  launchFailure?: () => Error | undefined,
): Promise<RemotePeer> {
  const deadline = performance.now() + 60_000;
  const initialDelays = [25, 25, 50, 50, 100, 100];
  for (let attempt = 0; performance.now() < deadline; attempt++) {
    const peer = await connectExistingSharedHost(state, expectedVersion);
    if (peer) return peer;
    const failure = launchFailure?.();
    if (failure) throw failure;
    const remaining = deadline - performance.now();
    if (remaining <= 0) break;
    await delay(Math.min(initialDelays[attempt] ?? 250, remaining));
  }
  throw new Error(`Shared Host did not become ready. See ${logPath}`);
}

async function bundleVersion(entry: string): Promise<string> {
  return createHash("sha256").update(await readFile(entry)).digest("hex");
}

async function connectExistingSharedHost(state: string, expectedVersion: string): Promise<RemotePeer | undefined> {
  let existing: RemotePeer;
  try {
    existing = await connectLocalChannel(state);
  } catch (error) {
    if (isLocalChannelUnavailable(error)) return undefined;
    throw error;
  }
  try {
    const identity = await existing.request<{ bundleVersion: string }>(
      "host.call",
      { action: "identity" },
    );
    if (identity.bundleVersion === expectedVersion) return existing;
    throw new Error(
      "The running Host has a different version. Finish its tasks and terminals, run omp-studio-web stop, then reopen Studio.",
    );
  } catch (error) {
    existing.close();
    throw error;
  }
}

export async function ensureSharedHost(options: SharedHostLaunch): Promise<RemotePeer> {
  const version = await bundleVersion(options.entry);
  return await connectExistingSharedHost(desktopPaths().stateRoot, version) ?? launchStandaloneHost(options, version);
}

async function launchStandaloneHost(options: SharedHostLaunch, version: string): Promise<RemotePeer> {
  const { stateRoot: state, logsRoot } = desktopPaths();
  const log = createHostFileLog({ directory: logsRoot });
  await mkdir(logsRoot, { recursive: true });
  log.write("info", "host.start", "Starting shared Host");
  if (process.platform === "win32") {
    const launchFile = join(logsRoot, `host-launch-${randomUUID()}.json`);
    await writeFile(launchFile, JSON.stringify(options), { mode: 0o600 });
    const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
    const argumentsText = [options.entry, "serve", "--options-file", launchFile]
      .map(value => `"${value.replace(/(\\*)"/gu, '$1$1\\"').replace(/\\+$/u, '$&$&')}"`).join(" ");
    // Match the remote Host launcher. WMI starts outside Electron's process
    // lifetime, while an inherited child can hold Chromium's Windows teardown.
    const commandLine = `"${options.executable}" ${argumentsText}`;
    const script = `$env:ELECTRON_RUN_AS_NODE='1';$environment=[string[]]@(Get-ChildItem Env: | ForEach-Object { $_.Name+'='+$_.Value });$startup=New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ShowWindow=[uint16]0;EnvironmentVariables=$environment};$result=Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine=${quote(commandLine)};CurrentDirectory=${quote(process.cwd())};ProcessStartupInformation=$startup};if($result.ReturnValue -ne 0){throw ('Shared Host start failed: '+$result.ReturnValue)}`;
    try {
      await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { windowsHide: true, timeout: 15_000 });
      return await waitForSharedHost(state, version, logsRoot);
    } finally { await rm(launchFile, { force: true }); }
  }
  const logPath = join(logsRoot, "shared-host.log");
  const output = await open(logPath, "a", 0o600);
  try {
    const child = spawn(
      options.executable,
      [
        options.entry,
        "serve",
        "--options",
        JSON.stringify({ ...options, bundleVersion: version }),
      ],
      {
        detached: true,
        windowsHide: true,
        stdio: ["ignore", output.fd, output.fd],
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      },
    );
    let failure: Error | undefined;
    child.once("error", (error) => {
      failure = error;
    });
    child.once("exit", (code) => {
      failure = new Error(`Shared Host exited (${code}). See ${logPath}`);
    });
    child.unref();
    return await waitForSharedHost(state, version, logPath, () => failure);
  } finally {
    await output.close();
  }
}

export class SharedHostConnection {
  control: ControlState = { version: "" };
  id = "";
  readonly #listeners = new Set<(event: any) => void>();
  constructor(readonly peer: RemotePeer, readonly inProcessHost?: InProcessHost) {
    peer.onEvent((event) => {
      const value = event as any;
      if (value.kind === "control.changed") this.control = value.control;
      for (const listener of this.#listeners) listener(value);
    });
  }
  async initialize(takeIfFree = false): Promise<void> {
    const identity = await this.call<{ id: string; control: ControlState }>(
      "identity",
    );
    this.id = identity.id;
    this.control = identity.control;
    if (takeIfFree && !identity.control.owner) await this.takeControl();
  }
  async takeControl(name = "Desktop"): Promise<ControlState> {
    this.control = await this.call("control.take", { name });
    return this.control;
  }
  call<T = unknown>(
    action: string,
    input?: unknown,
    contextId?: string,
  ): Promise<T> {
    return this.peer.request<T>(
      "host.call",
      {
        action,
        input,
        ...(contextId ? { contextId } : {}),
        version: this.control.version,
      } satisfies HostCall,
      240_000,
    );
  }
  onEvent(listener: (event: any) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
  async close(): Promise<void> {
    if (!this.peer.input.closed) {
      const closed = new Promise<void>(resolve => this.peer.input.once("close", () => resolve()));
      this.peer.close();
      await closed;
    }
    await this.inProcessHost?.close();
  }
  transport(contextId?: string): ClientTransport {
    const listeners = new Set<(event: ClientEvent) => void>();
    const off = this.onEvent((event) => {
      if (event.kind === "host.event" && event.contextId === (contextId ?? ""))
        for (const listener of listeners) listener(event.event);
    });
    let subscribed: Promise<unknown> | undefined;
    const subscribe = () =>
      (subscribed ??= this.call("subscribe", undefined, contextId));
    return {
      supportsContexts: true,
      openContext: async (scope) => {
        const result = await this.call<{ contextId: string }>(
          "context.open",
          scope,
        );
        return this.transport(result.contextId);
      },
      bootstrap: async () => {
        await subscribe();
        return this.call("bootstrap", undefined, contextId);
      },
      query: (request) => this.call("query", request, contextId),
      command: (request) => this.call("command", request, contextId),
      subscribe: (scope, listener) => {
        const selected = (event: ClientEvent) => {
          if (eventMatchesScope(event, scope)) listener(event);
        };
        listeners.add(selected);
        void subscribe().catch(() => {});
        return () => {
          listeners.delete(selected);
        };
      },
      close: async () => {
        off();
        listeners.clear();
        if (contextId) await this.call("context.close", undefined, contextId);
      },
    };
  }
}

export interface SharedDesktopHostFactory extends ProductionDesktopHostFactory {
  connection(): Promise<SharedHostConnection>;
  stopForRuntimeRecovery(): Promise<void>;
  syncMemoryCredentials(read: () => Promise<MemoryCredentialEntry[]>): Promise<void>;
}

async function connectDesktopHost(launch: SharedHostLaunch, desktopHooks: SharedHostDesktopHooks): Promise<SharedHostConnection> {
  const { stateRoot, logsRoot } = desktopPaths();
  const version = await bundleVersion(launch.entry);
  const existing = await connectExistingSharedHost(stateRoot, version);
  if (existing) return new SharedHostConnection(existing);
  const mode = await resolveDesktopHostMode({ stateDirectory: stateRoot, env: process.env });
  if (mode === "standalone") return new SharedHostConnection(await launchStandaloneHost(launch, version));

  const { startSharedHost } = await import("./daemon.js");
  let host: InProcessHost;
  try {
    host = await startSharedHost({ ...launch, bundleVersion: version, desktopHooks });
  } catch (error) {
    if (!(error instanceof AuthorityAlreadyOwnedError)) throw error;
    return new SharedHostConnection(await waitForSharedHost(stateRoot, version, logsRoot));
  }
  try {
    return new SharedHostConnection(await connectLocalChannel(stateRoot), host);
  } catch (error) {
    await host.close();
    throw error;
  }
}

export function createSharedDesktopHostFactory(
  launch: SharedHostLaunch,
  { beforeCreate, afterCreate, loginEnvironment, ...hooks }: SharedHostDesktopHooks &
    Pick<ProductionHostOptions, "beforeCreate" | "afterCreate" | "loginEnvironment"> = {},
): SharedDesktopHostFactory {
  const { stateRoot, logsRoot } = desktopPaths();
  const log = createHostFileLog({ directory: logsRoot });
  let connecting: Promise<SharedHostConnection> | undefined;
  let releasing: Promise<void> | undefined;
  let transport: ClientTransport | undefined;
  let inProcessHost: InProcessHost | undefined;
  let snapshot: {
    busy: boolean;
    cwd?: string;
    restartBlocker?: string;
    scheduledPromptsCount?: number;
    runtimeStatus: "ready" | "read-only";
  } = { busy: false, runtimeStatus: "read-only" };
  let timer: ReturnType<typeof setInterval> | undefined;
  const connection = () =>
    (connecting ??= (async () => {
      // Window services and the Host composition share this startup barrier.
      await beforeCreate?.();
      await loginEnvironment;
      await releasing;
      const result = await connectDesktopHost(launch, hooks);
      result.peer.handle(async (method, raw) => {
        const call = raw as HostCall;
        if (method !== "host.call")
          throw new Error("Unsupported desktop callback");
        switch (call.action) {
          case "ptyInputWait":
            return hooks.onPtyInputWait?.(call.input);
          case "pickDirectory":
            return hooks.pickDirectory?.();
          case "openUrl":
            return hooks.openUrl?.(call.input);
          case "revealDirectory":
            return hooks.revealDirectory?.(call.input);
          case "trash":
            return hooks.systemFiles?.trash?.(call.input);
          case "knownFolders": {
            const folders = hooks.systemFiles?.knownFolders;
            return typeof folders === "function" ? folders() : folders;
          }
          default:
            throw new Error("Unsupported desktop callback");
        }
      });
      const offLanguage = result.inProcessHost ? undefined : onDesktopLanguageChange(locale => {
        void result.call("language", locale).catch(error => log.write("warn", "host.language", String(error)));
      });
      const follow = result.inProcessHost ? undefined : hooks.startupProgress?.followHost();
      const offStartup = follow && result.onEvent(event => {
        if (event.kind === "startup.changed") follow(event.snapshot);
      });
      try {
        const initial = await result.call<StartupSnapshot>("desktop.attach");
        follow?.(initial);
        await result.initialize(true);
        inProcessHost = result.inProcessHost;
        if (!result.inProcessHost) await result.call("language", getDesktopLanguage());
      } catch (error) {
        offStartup?.();
        offLanguage?.();
        await result.close();
        throw error;
      }
      if (!result.inProcessHost) attachArtifactLibrary(stateRoot, new SharedArtifactLibrary(stateRoot, result));
      result.peer.onClose(() => {
        clearInterval(timer);
        timer = undefined;
        offStartup?.();
        offLanguage?.();
        if (hooks.startupProgress && hooks.startupProgress.current().stage !== "settled") {
          hooks.startupProgress.report("failed");
        }
        connecting = undefined;
        inProcessHost = undefined;
        if (result.inProcessHost) {
          const pending = result.close()
            .catch(error => log.write("error", "host.close", String(error)))
            .finally(() => {
              if (releasing === pending) releasing = undefined;
            });
          releasing = pending;
        }
      });
      return result;
    })().catch(error => {
      connecting = undefined;
      hooks.startupProgress?.report("failed");
      throw error;
    }));
  const refresh = async (client: SharedHostConnection, waitForRuntime = false) => {
    snapshot = await client.call("status", { waitForRuntime });
  };
  const disconnect = async (client: SharedHostConnection) => {
    await transport?.close();
    transport = undefined;
    await client.close();
  };
  const stop = async (onShutdownStarted?: () => void) => {
    const client = await connection();
    const options = { update: Boolean(onShutdownStarted) };
    if (client.inProcessHost) {
      await client.inProcessHost.prepareStop(options, onShutdownStarted);
      await disconnect(client);
    } else {
      let offClose: (() => void) | undefined;
      const stopped = new Promise<void>(resolve => {
        if (client.peer.input.closed) resolve();
        else offClose = client.peer.onClose(() => resolve());
      });
      try {
        await client.call("shutdown", options);
        await stopped;
      } finally {
        offClose?.();
      }
      onShutdownStarted?.();
    }
  };
  return {
    log,
    connection,
    stopForRuntimeRecovery: () => stop(),
    async syncMemoryCredentials(read) {
      const client = await connection();
      if (!client.inProcessHost || !hooks.memoryCredentials) await client.call("memory.credentials", await read());
    },
    async create() {
      const client = await connection();
      await refresh(client);
      timer ??= setInterval(() => {
        void refresh(client).catch(() => {});
      }, 2000);
      timer.unref();
      const view = client.transport();
      transport = view;
      const composition: DesktopHostComposition = {
        facade: Object.defineProperty(view, "hasPendingCommands", {
          get: () => snapshot.busy,
        }) as DesktopHostComposition["facade"],
        transport: view,
        get status() {
          return snapshot.runtimeStatus;
        },
        // A view can bootstrap with "connecting". Update trials need the pool's actual verdict.
        whenRuntimeReady: () => refresh(client, true),
        reload: async () => composition,
        rebindWorkspace: async (workspace) => {
          if (workspace)
            await view.command({
              commandName: "workspace.open",
              input: {
                workspaceId:
                  workspace.workspaceId as import("@omp-studio/client-contract").WorkspaceId,
              },
              requestId: randomUUID() as any,
              idempotencyKey: randomUUID() as any,
            });
        },
        shutdown: () => disconnect(client),
        confirmClose: () => client.inProcessHost?.confirmClose() ?? Promise.resolve(true),
        isBusy: () => snapshot.busy,
        scheduledPromptsCount: () => inProcessHost?.scheduledPromptsCount() ?? snapshot.scheduledPromptsCount ?? 0,
        rollbackRuntime: () => client.call("runtime.rollback"),
        pruneRuntimes: () => client.call("runtime.prune"),
        updateRestartBlocker: () => snapshot.restartBlocker,
      };
      if (await afterCreate?.(composition, Boolean(snapshot.cwd)))
        return this.create();
      return composition;
    },
    resolveWorkspaceCwd: async (workspaceId) =>
      (await connection()).call("workspace.path", { workspaceId }),
    activeWorkspaceCwd: () => snapshot.cwd,
    isBusy: () => snapshot.busy,
    scheduledPromptsCount: () => inProcessHost?.scheduledPromptsCount() ?? snapshot.scheduledPromptsCount ?? 0,
    updateRestartBlocker: () => snapshot.restartBlocker,
    rollbackRuntime: async () => (await connection()).call("runtime.rollback"),
    pruneRuntimes: async () => (await connection()).call("runtime.prune"),
    shutdownForUpdate: stop,
  };
}
