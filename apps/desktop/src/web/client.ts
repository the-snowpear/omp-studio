import { spawnInWorker } from "@omp-studio/studio-host";
import { mkdir, readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { createHash } from "node:crypto";
import { randomUUID } from "node:crypto";
import { CLIENT_CONTRACT_VERSION, type ClientTransport } from "@omp-studio/client-contract";
import { logicalHostView } from "./logical-view.js";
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
  getDesktopLanguage, desktopText,
  onDesktopLanguageChange,
} from "../desktop-language-shared.js";
import { attachArtifactLibrary } from "../artifact-library.js";
import { SharedArtifactLibrary } from "./artifacts.js";
import { connectLocalChannel, type HostCall } from "./local-channel.js";
import type { ControlState } from "./control.js";
import { resolveDesktopHostMode } from "./host-mode.js";
import type { SharedHostDesktopHooks } from "./daemon.js";
import type { MemoryCredentialEntry } from "../memory-credentials.js";
import { processAlive, waitForHostExit, watchProcess } from "./process-lifetime.js";

export interface SharedHostLaunch {
  desktopPid?: number;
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
  const start = performance.now();
  const child = spawnInWorker(options.executable, [options.entry, "serve", "--options", JSON.stringify(options)], {
    detached: true, windowsHide: true, stdio: "ignore",
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    onCreated: ms => log.write("info", "host.start", `createMs=${ms.toFixed(2)}`),
  });
  let failure: Error | undefined;
  child.once("error", error => { failure = error; });
  child.once("exit", code => { failure = new Error(`Host exited (${code}). See ${logsRoot}`); });
  child.once("spawn", () => child.unref());
  const peer = await waitForSharedHost(state, version, logsRoot, () => failure);
  log.write("info", "host.connected", `elapsedMs=${(performance.now() - start).toFixed(2)}`);
  return peer;
}

export class SharedHostConnection {
  control: ControlState = { version: "" };
  id = "";
  pid = 0;
  authorityEpoch = 0;
  instanceId = "";
  readonly #listeners = new Set<(event: any) => void>();
  readonly #links = new Set<(connected: boolean) => void>();
  #peer: RemotePeer;
  #offPeer: () => void;
  constructor(peer: RemotePeer) {
    this.#peer = peer;
    this.#offPeer = this.#listen(peer);
  }
  get peer() { return this.#peer; }
  #listen(peer: RemotePeer) {
    const events = peer.onEvent(event => {
      const value = event as any;
      if (value.kind === "control.changed") this.control = value.control;
      for (const listener of this.#listeners) listener(value);
    });
    const close = peer.onClose(() => {
      this.control = { version: "" };
      for (const listener of this.#links) listener(false);
    });
    return () => { events(); close(); };
  }
  onLink(listener: (connected: boolean) => void) {
    this.#links.add(listener);
    return () => { this.#links.delete(listener); };
  }
  /** Adopt an already attached and authorized pipe without replacing clients. */
  adopt(next: SharedHostConnection) {
    next.#offPeer();
    this.#offPeer();
    this.#peer = next.peer;
    this.#offPeer = this.#listen(next.peer);
    this.id = next.id;
    this.pid = next.pid;
    this.instanceId = next.instanceId;
    this.authorityEpoch = next.authorityEpoch;
    this.control = next.control;
    for (const listener of this.#listeners) listener({ kind: "control.changed", control: this.control });
    for (const listener of this.#links) listener(true);
    void this.call("terminals.list").then(rows => {
      for (const listener of this.#listeners) listener({ kind: "terminal.snapshot", rows });
    }).catch(() => {});
  }
  async initialize(takeIfFree = false, desktop = false): Promise<void> {
    const identity = await this.call<{ id: string; control: ControlState; pid: number; instanceId: string; authorityEpoch: number;
      contractVersion?: number; features?: string[] }>("identity");
    if (desktop && (identity.contractVersion !== CLIENT_CONTRACT_VERSION ||
        !["desktop.attach", "context.open", "language", "memory.credentials"].every(key => identity.features?.includes(key))))
      throw new Error(desktopText("Host 与桌面版本不兼容。", "The Host and desktop are incompatible."));
    this.id = identity.id;
    this.pid = identity.pid;
    this.authorityEpoch = identity.authorityEpoch;
    this.instanceId = identity.instanceId;
    this.control = identity.control;
    if (takeIfFree) await this.takeControlIfFree();
  }
  async takeControlIfFree(): Promise<void> {
    if (!this.control.owner) this.control = await this.call("control.take", { onlyIfFree: true });
  }
  async takeControl(name = "Desktop"): Promise<ControlState> {
    this.control = await this.call("control.take", { name });
    return this.control;
  }
  async call<T = unknown>(
    action: string,
    input?: unknown,
    contextId?: string,
    signal?: AbortSignal,
  ): Promise<T> {
    const peer = this.#peer;
    const result = await peer.request<T>(
      "host.call",
      {
        action,
        input,
        ...(contextId ? { contextId } : {}),
        version: this.control.version,
      } satisfies HostCall,
      240_000,
      signal,
    );
    if (peer !== this.#peer) throw new Error(desktopText("旧连接的结果已失效。", "The previous connection expired."));
    return result;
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
  }
  transport(): ClientTransport { return logicalHostView(this); }
}

export interface SharedDesktopHostFactory extends ProductionDesktopHostFactory {
  connection(): Promise<SharedHostConnection>;
  stopForRuntimeRecovery(): Promise<void>;
  syncMemoryCredentials(read: () => Promise<MemoryCredentialEntry[]>): Promise<void>;
}

async function connectDesktopHost(launch: SharedHostLaunch, version: string, allowLaunch: () => boolean): Promise<SharedHostConnection> {
  const { stateRoot } = desktopPaths();
  const existing = await connectExistingSharedHost(stateRoot, version);
  if (existing) return new SharedHostConnection(existing);
  const mode = await resolveDesktopHostMode({ stateDirectory: stateRoot, env: process.env });
  if (!allowLaunch()) throw new Error(desktopText("Host 已停止", "Host is stopped"));
  return new SharedHostConnection(await launchStandaloneHost(
    mode === "exclusive" ? { ...launch, desktopPid: process.pid } : launch, version,
  ));
}

export function createSharedDesktopHostFactory(
  launch: SharedHostLaunch,
  { beforeCreate, afterCreate, loginEnvironment, ...hooks }: SharedHostDesktopHooks &
    Pick<ProductionHostOptions, "beforeCreate" | "afterCreate" | "loginEnvironment"> = {},
): SharedDesktopHostFactory {
  const { stateRoot, logsRoot } = desktopPaths();
  const log = createHostFileLog({ directory: logsRoot });
  let connecting: Promise<SharedHostConnection> | undefined;
  let retiring = false;
  let recovering: Promise<void> | undefined;
  let credentials: (() => Promise<MemoryCredentialEntry[]>) | undefined;
  let credentialRevision = 0;
  let transport: ClientTransport | undefined;
  let snapshot: {
    busy: boolean;
    cwd?: string;
    restartBlocker?: string;
    scheduledPromptsCount?: number;
    runtimeStatus: "ready" | "read-only";
  } = { busy: false, runtimeStatus: "read-only" };
  let timer: ReturnType<typeof setInterval> | undefined;
  type Previous = { client: SharedHostConnection; watch: ReturnType<typeof watchProcess> };
  async function attach(version: string, previous?: Previous) {
    // A lost pipe is not a death certificate. Until the original process
    // exits we may only reattach to that exact, authenticated Host.
    const result = await connectDesktopHost(launch, version, () => !retiring && !previous?.watch.alive());
    let watch: ReturnType<typeof watchProcess> | undefined;
    try {
      await result.initialize(false, true);
      if (previous?.watch.alive() && (result.pid !== previous.client.pid ||
          result.instanceId !== previous.client.instanceId || result.authorityEpoch !== previous.client.authorityEpoch))
        throw new Error(desktopText("原 Host 仍在运行。", "The original Host is still running."));
      watch = watchProcess(result.pid);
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
      const follow = hooks.startupProgress?.followHost();
      result.peer.onEvent(raw => {
        const event = raw as { kind: string; snapshot: StartupSnapshot; instanceId: string };
        if (event.kind === "startup.changed") follow?.(event.snapshot);
        if (event.kind === "host.stopping" && event.instanceId === result.instanceId) retiring = true;
      });
      const initial = await result.call<StartupSnapshot>("desktop.attach", { pid: process.pid });
      follow?.(initial);
      await result.takeControlIfFree();
      const offLanguage = onDesktopLanguageChange(locale => {
        void result.call("language", locale).catch(error => log.write("warn", "host.language", String(error)));
      });
      result.peer.onClose(offLanguage);
      await result.call("language", getDesktopLanguage());
      if (previous) {
        if (credentials) await syncCredentials(result);
        await refresh(result);
      }
      if (result.peer.input.destroyed) throw new Error("Host disconnected during attach");
      return { client: result, watch };
    } catch (error) {
      watch?.close();
      await result.close();
      throw error;
    }
  }
  async function syncCredentials(client: SharedHostConnection) {
    while (credentials) {
      const revision = credentialRevision;
      const entries = await credentials();
      if (revision === credentialRevision) return client.call<void>("memory.credentials", entries);
    }
  }
  function supervise(live: Previous, version: string) {
    const { client, watch } = live;
    client.peer.onClose(() => {
      if (retiring) {
        watch.close();
        clearInterval(timer);
        timer = undefined;
        connecting = undefined;
        return;
      }
      snapshot = { ...snapshot, busy: true, runtimeStatus: "read-only",
        restartBlocker: desktopText("正在恢复与 Host 的连接。", "Reconnecting to the Host.") };
      recovering = recover(live, version).finally(() => { watch.close(); });
    });
  }
  async function recover(previous: Previous, version: string) {
    for (let attempt = 0; !retiring; attempt++) {
      await delay(Math.min(50 * 2 ** attempt, 2000));
      if (retiring) return;
      try {
        if (await bundleVersion(launch.entry) !== version)
          throw new Error(desktopText("Host 已更新，请重启桌面。", "Host updated. Restart the desktop."));
        const next = await attach(version, previous);
        if (retiring) {
          next.watch.close();
          await drain(next.client, "desktop.detach");
          return;
        }
        const client = previous.client;
        const rebuilt = next.client.instanceId !== client.instanceId;
        client.adopt(next.client);
        supervise({ client, watch: next.watch }, version);
        log.write("info", "host.reconnected", `rebuilt=${rebuilt} attempts=${attempt + 1}`);
        return;
      } catch (error) {
        if (attempt === 0 || attempt % 30 === 0) log.write("warn", "host.reconnect", String(error));
      }
    }
  }
  const connection = () =>
    (connecting ??= (async () => {
      await beforeCreate?.();
      await loginEnvironment;
      const version = await bundleVersion(launch.entry);
      const live = await attach(version);
      attachArtifactLibrary(stateRoot, new SharedArtifactLibrary(stateRoot, live.client));
      supervise(live, version);
      return live.client;
    })().catch(error => {
      connecting = undefined;
      hooks.startupProgress?.report("failed");
      throw error;
    }));
  const refresh = async (client: SharedHostConnection, waitForRuntime = false) => {
    snapshot = await client.call("status", { waitForRuntime });
  };
  async function drain(client: SharedHostConnection, action: "desktop.detach" | "shutdown", update = false) {
    const watch = watchProcess(client.pid);
    retiring = true;
    try {
      const result = await client.call<{ stopping: boolean }>(action, { update });
      if (result.stopping) {
        await waitForHostExit(client.pid, watch);
      }
      await client.close();
    } catch (error) {
      retiring = false;
      throw error;
    } finally { watch.close(); }
  }
  async function detach(client: SharedHostConnection) {
    retiring = true;
    clearInterval(timer);
    timer = undefined;
    await recovering;
    if (!client.peer.input.destroyed) return drain(client, "desktop.detach");
    // Closing while between pipes must still release our private daemon.
    // An explicit detach may reconnect, but can never launch or take control.
    if (!processAlive(client.pid)) return;
    const peer = await connectExistingSharedHost(stateRoot, await bundleVersion(launch.entry));
    if (!peer) return; // The desktop PID watchdog also covers loss of the endpoint.
    const existing = new SharedHostConnection(peer);
    try {
      await existing.initialize(false, true);
      if (existing.instanceId !== client.instanceId) return;
      await existing.call("desktop.attach", { pid: process.pid });
      await drain(existing, "desktop.detach");
    } finally { await existing.close(); }
  }
  const stop = async (onShutdownStarted?: () => void) => {
    const client = await connection();
    if (client.peer.input.destroyed) throw new Error(desktopText("请等待 Host 恢复后重试。", "Wait for the Host to reconnect and retry."));
    await drain(client, "shutdown", Boolean(onShutdownStarted));
    if (onShutdownStarted) onShutdownStarted();
    else retiring = false;
  };
  return {
    log,
    connection,
    stopForRuntimeRecovery: () => stop(),
    async syncMemoryCredentials(read) {
      credentials = read;
      credentialRevision++;
      await syncCredentials(await connection());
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
      const shutdown = async () => {
        if (transport !== view) return;
        transport = undefined;
        const close = detach(client);
        await view.close().catch(() => {});
        await close;
        connecting = undefined;
      };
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
        shutdown,
        confirmClose: () => client.call("confirmClose"),
        inputPreferences: () => client.call("inputPreferences"),
        isBusy: () => snapshot.busy,
        scheduledPromptsCount: () => snapshot.scheduledPromptsCount ?? 0,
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
    scheduledPromptsCount: () => snapshot.scheduledPromptsCount ?? 0,
    updateRestartBlocker: () => snapshot.restartBlocker,
    rollbackRuntime: async () => (await connection()).call("runtime.rollback"),
    pruneRuntimes: async () => (await connection()).call("runtime.prune"),
    shutdownForUpdate: stop,
  };
}
