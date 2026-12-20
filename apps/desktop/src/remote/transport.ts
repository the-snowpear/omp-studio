import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { spawn } from "../platform/shell-process.js";
import type { ClientBootstrap, ClientCommandAccepted, ClientCommandRequest, ClientEvent, ClientQueryRequest, ClientQueryResponse, ClientTransport, CommandName, QueryName, SubscriptionScope, Unsubscribe, WorkspaceListReadModel } from "@omp-studio/client-contract";
import { eventMatchesScope } from "@omp-studio/client";
import { remoteLaunchCommand, type RemotePlatform, type RemoteShell, type SshConnection } from "./platform.js";
import { RemotePeer, RemoteRequestTimeout, REMOTE_PROTOCOL_VERSION, type RemoteAttachment } from "./wire.js";
import type { RemoteHello } from "./server.js";
import { type SshAuthentication } from "./authentication.js";
import { RemoteConnectionError, connectionCancelled, sshFailure, wslFailure } from "./errors.js";
import { Transform } from "node:stream";
import { remoteSpawn } from "./channel.js";
import { targetNoun } from "./shared.js";
import { desktopText, getDesktopLanguage, onDesktopLanguageChange, type DesktopLocale } from "../desktop-language-shared.js";

export interface SshRemoteOptions {
  readonly networkChannel?: boolean;
  readonly connection: SshConnection;
  readonly authentication?: SshAuthentication;
  readonly attachment?: RemoteAttachment;
  readonly shell: RemoteShell;
  readonly executable: string;
  readonly args: readonly string[];
  readonly expectedPlatform: RemotePlatform;
  readonly expectedBundleVersion?: string;
  readonly signal?: AbortSignal;
  readonly launchCommand?: string;
  readonly spawnProcess?: typeof spawn;
  readonly sshExecutable?: string;
}

export interface RemoteHealthPolicy { intervalMs: number; timeoutMs: number; missedChecks: number; }
const HEALTH_POLICY: RemoteHealthPolicy = { intervalMs: 15_000, timeoutMs: 15_000, missedChecks: 2 };

export class SshRemoteTransport implements ClientTransport {
  readonly #listeners = new Set<(event: ClientEvent) => void>();
  readonly #disconnected = new Set<(error: Error) => void>();
  readonly #healthListeners = new Set<(healthy: boolean) => void>();
  #subscription: Promise<unknown> | undefined;
  #closed: Error | undefined;
  #termination: Promise<void> = Promise.resolve();
  #healthPolicy: RemoteHealthPolicy | undefined;
  #healthTimer: ReturnType<typeof setTimeout> | undefined;
  #checking = false;
  #missed = 0;
  #healthy = true;
  hello: RemoteHello | undefined;

  constructor(readonly peer: RemotePeer, readonly terminate: () => void | Promise<void> = () => {}, private readonly languageSync = true, private readonly noun = "SSH") {
    const offLanguage = onDesktopLanguageChange(locale => {
      void this.setLanguage(locale).catch(error => console.warn("Remote language sync failed", error));
    });
    const offEvent = peer.onEvent(event => { if (event && typeof event === "object" && "contextId" in event) return; for (const listener of this.#listeners) listener(event as ClientEvent); });
    peer.onTimeout(method => {
      if (!this.#healthPolicy || method === "ping") return;
      this.#setHealth(false);
      void this.#checkHealth();
    });
    peer.onClose(error => {
      offLanguage();
      this.#closed = error;
      clearTimeout(this.#healthTimer);
      offEvent();
      this.#listeners.clear();
      this.#healthListeners.clear();
      this.#termination = Promise.resolve(terminate());
      for (const listener of this.#disconnected) listener(error);
      this.#disconnected.clear();
    });
  }

  static async connect(options: SshRemoteOptions): Promise<SshRemoteTransport> {
    options.signal?.throwIfAborted();
    const launch = remoteSpawn(options.connection, options.launchCommand ?? remoteLaunchCommand(options.shell, options.executable, options.args), options.authentication, { sshExecutable: options.sshExecutable });
    const wsl = options.connection.kind === "wsl";
    const noun = targetNoun(options.connection);
    const failure = wsl ? wslFailure : sshFailure;
    let child: ChildProcessWithoutNullStreams;
    try { child = (options.spawnProcess ?? spawn)(launch.file, launch.args, { stdio: "pipe", windowsHide: true, shell: false, env: launch.env }) as ChildProcessWithoutNullStreams; }
    catch (error) { launch.dispose(); throw failure("", error); }
    let diagnostics = "";
    let exited = false;
    const exit = new Promise<void>(resolve => child.once("close", () => { exited = true; resolve(); }));
    // wsl.exe writes launch diagnostics to stdout before the Linux process starts.
    // A genuine wire frame starts with a bounded, big-endian length.
    let input = child.stdout;
    if (wsl) {
      let diagnostic: boolean | undefined;
      const frames = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          diagnostic ??= chunk[0]! > 1;
          if (diagnostic) diagnostics = (diagnostics + chunk.toString("utf8").replaceAll("\0", "")).slice(-4096);
          done(null, diagnostic ? undefined : chunk);
        },
      });
      child.stdout.once("error", error => frames.destroy(error));
      input = child.stdout.pipe(frames);
    }
    const peer = new RemotePeer(input, child.stdin, 30_000, () => failure(diagnostics, new RemoteConnectionError("network", desktopText(`${noun} 通道已中断；已发送命令结果未知，未自动重发`, `${noun} channel interrupted; outcome of sent commands is unknown and they were not resent`))));
    child.stderr.on("data", (chunk: Buffer) => { diagnostics = (diagnostics + chunk.toString("utf8")).slice(-4096); });
    child.once("error", error => peer.close(failure(diagnostics, error)));
    child.once("close", code => peer.close(failure(diagnostics, undefined, code)));
    const transport = new SshRemoteTransport(peer, async () => {
      if (exited) return;
      child.kill();
      const force = setTimeout(() => { if (!exited) child.kill("SIGKILL"); }, 1_000);
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try { await Promise.race([exit, new Promise<void>(resolve => { timeout = setTimeout(resolve, 2_000); })]); }
      finally { clearTimeout(force); clearTimeout(timeout); }
    }, options.networkChannel !== true, noun);
    const cancel = (): void => peer.close(connectionCancelled(noun));
    options.signal?.addEventListener("abort", cancel, { once: true });
    peer.onClose(() => { options.signal?.removeEventListener("abort", cancel); launch.dispose(); });
    if (options.signal?.aborted) cancel();
    try {
      const hello = await peer.request<RemoteHello>("hello", { ...(options.attachment ? { attachment: options.attachment } : {}), ...(options.networkChannel ? { networkChannel: true } : {}) });
      if (hello.protocolVersion !== REMOTE_PROTOCOL_VERSION) throw new RemoteConnectionError("protocol", desktopText("远端 Host 协议版本与客户端不一致，请手动重新连接以更新 Host", "Remote Host protocol version does not match the client; please reconnect manually to update the Host"));
      if (hello.platform !== options.expectedPlatform) throw new RemoteConnectionError("environment", desktopText(`远端系统是 ${hello.platform}，与配置的 ${options.expectedPlatform} 不符`, `Remote OS is ${hello.platform}, which does not match configured ${options.expectedPlatform}`));
      if (options.expectedBundleVersion !== undefined && hello.bundleVersion !== options.expectedBundleVersion) throw new RemoteConnectionError("protocol", desktopText("远端 Host 版本已改变，请手动重新连接；未覆盖现有 Host", "Remote Host version has changed; please reconnect manually without overwriting the existing Host"));
      transport.hello = hello;
      if (!options.networkChannel) await transport.setLanguage(getDesktopLanguage());
      return transport;
    } catch (error) {
      await transport.close();
      if (options.signal?.aborted) throw connectionCancelled(noun);
      throw failure(diagnostics, error instanceof RemoteRequestTimeout ? new RemoteConnectionError("network", desktopText("远端 Host 握手超时", "Remote Host handshake timed out")) : error, child.exitCode);
    }
  }

  async setLanguage(locale: DesktopLocale): Promise<void> {
    if (!this.languageSync || !this.hello?.capabilities?.includes("desktop.language")) return;
    await this.peer.request("desktop.language.set", { locale });
  }

  onDisconnect(listener: (error: Error) => void): Unsubscribe {
    if (this.#closed) { listener(this.#closed); return () => {}; }
    this.#disconnected.add(listener);
    return () => { this.#disconnected.delete(listener); };
  }
  onHealth(listener: (healthy: boolean) => void): Unsubscribe { this.#healthListeners.add(listener); return () => { this.#healthListeners.delete(listener); }; }
  startHealthChecks(policy = HEALTH_POLICY): void {
    if (this.#closed || this.#healthPolicy) return;
    this.#healthPolicy = policy;
    this.#scheduleHealth(policy.intervalMs);
  }
  #setHealth(healthy: boolean): void {
    if (this.#closed || this.#healthy === healthy) return;
    this.#healthy = healthy;
    for (const listener of this.#healthListeners) listener(healthy);
  }
  #scheduleHealth(delay: number): void {
    clearTimeout(this.#healthTimer);
    this.#healthTimer = setTimeout(() => { void this.#checkHealth(); }, delay);
    this.#healthTimer.unref();
  }
  async #checkHealth(): Promise<void> {
    const policy = this.#healthPolicy;
    if (!policy || this.#closed || this.#checking) return;
    clearTimeout(this.#healthTimer);
    this.#checking = true;
    try {
      await this.peer.request("ping", null, policy.timeoutMs);
      this.#missed = 0;
      this.#setHealth(true);
    } catch (error) {
      if (this.#closed) return;
      this.#setHealth(false);
      if (!(error instanceof RemoteRequestTimeout)) { this.peer.close(this.noun === "WSL" ? wslFailure("", error) : sshFailure("", error)); return; }
      if (++this.#missed >= policy.missedChecks) this.peer.close(new RemoteConnectionError("network", desktopText("远端 Host 连续未响应健康检查，正在恢复通道；未停止远端任务", "Remote Host missed consecutive health checks; recovering channel without stopping remote tasks")));
    } finally {
      this.#checking = false;
      if (!this.#closed) this.#scheduleHealth(this.#missed ? 0 : policy.intervalMs);
    }
  }

  async bootstrap(): Promise<ClientBootstrap> {
    await this.#ensureSubscription();
    return this.#bootstrap();
  }
  async #bootstrap(contextId?: string): Promise<ClientBootstrap> {
    const boot = await this.peer.request<ClientBootstrap>("bootstrap", contextId ? { contextId } : undefined);
    const installation = this.hello?.remoteTargetId;
    return installation ? { ...boot, fileInstallationId: installation } : boot;
  }
  async openContext(scope: import("@omp-studio/client-contract").ClientContextScope): Promise<ClientTransport> {
    if (!this.hello?.capabilities?.includes("session.contexts")) throw new Error("Update this remote Host to open concurrent conversations.");
    const contextId = await this.peer.request<string>("context.open", scope);
    const listeners = new Set<(event: ClientEvent) => void>();
    const off = this.peer.onEvent(value => {
      const envelope = value as { contextId?: string; event?: ClientEvent };
      if (envelope.contextId === contextId && envelope.event) for (const listener of listeners) listener(envelope.event);
    });
    await this.peer.request("subscribe", { contextId, input: { scope: "all", historyEvents: true } });
    return {
      bootstrap: () => this.#bootstrap(contextId),
      query: (input, signal) => this.peer.request("query", { contextId, input }, undefined, signal),
      command: input => this.peer.request("command", { contextId, input }),
      subscribe: (scope, listener) => { const filtered = (event: ClientEvent) => { if (eventMatchesScope(event, scope)) listener(event); }; listeners.add(filtered); return () => { listeners.delete(filtered); }; },
      close: async () => { off(); listeners.clear(); if (!this.#closed) await this.peer.request("context.close", { contextId }); },
    };
  }
  query<T extends QueryName>(request: ClientQueryRequest<T>, signal?: AbortSignal): Promise<ClientQueryResponse<T>> { return this.peer.request("query", request, undefined, signal); }
  command<T extends CommandName>(request: ClientCommandRequest<T>): Promise<ClientCommandAccepted<T>> { return this.peer.request("command", request); }
  registerWorkspace(path: string, name?: string): Promise<WorkspaceListReadModel> { return this.peer.request("workspace.register", { path, name }); }
  subscribe(scope: SubscriptionScope, listener: (event: ClientEvent) => void): Unsubscribe {
    if (this.#closed) throw this.#closed;
    const filtered = (event: ClientEvent): void => { if (eventMatchesScope(event, scope)) listener(event); };
    this.#listeners.add(filtered);
    return () => { this.#listeners.delete(filtered); };
  }
  async close(): Promise<void> { this.peer.close(connectionCancelled(this.noun)); await this.#termination; }

  #ensureSubscription(): Promise<unknown> {
    this.#subscription ??= this.peer.request("subscribe", { scope: "all", historyEvents: true });
    return this.#subscription;
  }
}
