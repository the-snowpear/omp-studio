import { readFile, mkdir, writeFile, rename } from "node:fs/promises";
import { dirname, join, posix, win32 } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import type { ClientEvent, WorkspaceListReadModel } from "@omp-studio/client-contract";
import { attachRemote, deployRemote, probeRemote, type RemoteEnvironment, type RemoteInstallation } from "./deploy.js";
import { assertDistroName, listWslDistributions } from "./wsl.js";
import { targetNoun } from "./shared.js";
import { sshArguments, stripInlineSshPassword } from "./platform.js";
import type { RemoteConnectionProfile, RemoteConnectionStatus, RemoteCredentials, RemoteDirectoryList, RemoteInventory, RemoteWorkspaceBookmark } from "./shared.js";
import type { SshRemoteTransport } from "./transport.js";
import { createPasswordAuthentication, type SshAuthentication } from "./authentication.js";
import { connectionCancelled, connectionFailure, RemoteConnectionError } from "./errors.js";
import { RemoteRequestTimeout, type RemoteAttachment } from "./wire.js";
import type { PreparationProgress } from "./environment-installer.js";
import { GatewayDecisions } from "./gateway-decisions.js";
import type { GatewayReview, GatewaySelection } from "./shared.js";
import type { GatewayAttachment } from "./gateway-attachment.js";
import { desktopText } from "../desktop-language-shared.js";

interface StoredRemoteConnectionProfile extends RemoteConnectionProfile {
  localProxyNeedsUpdate?: true;
}

function proxyCredentialsMessage(): string {
  return desktopText("本机代理地址不能包含认证信息，请改用系统代理后重新保存连接", "Local proxy addresses cannot contain credentials. Switch to the system proxy and save this connection again.");
}
function hasProxyCredentials(proxy: URL | null): boolean {
  return Boolean(proxy?.username || proxy?.password);
}

function wslProfile(distro: string, previous?: RemoteConnectionProfile): RemoteConnectionProfile {
  return { kind: "wsl", id: "wsl-" + distro, name: distro, host: distro, distro, networkMode: "remote-first", workspaces: [],
    ...(previous?.installationApproved === true ? { installationApproved: true } : {}),
    ...(typeof previous?.lastDirectory === "string" && previous.lastDirectory ? { lastDirectory: previous.lastDirectory } : {}),
    ...(typeof previous?.platform === "string" ? { platform: previous.platform } : {}),
    ...(typeof previous?.arch === "string" ? { arch: previous.arch } : {}) };
}
function readSshProfile(value: RemoteConnectionProfile): RemoteConnectionProfile {
  const { kind, id, name, host, user, port, platform, arch, authMode, installRoot, networkMode, localProxyUrl, installationApproved, lastDirectory } = value;
  if (typeof id !== "string" || !id || typeof host !== "string") throw new Error("Invalid saved SSH connection");
  const destination = stripInlineSshPassword(host);
  const profile: RemoteConnectionProfile = {
    id, name: typeof name === "string" && name.trim() ? name.replaceAll(host, destination) : destination, host: destination,
    ...(kind === "ssh" ? { kind } : {}),
    ...(typeof user === "string" ? { user } : {}),
    ...(typeof port === "number" ? { port } : {}),
    ...(typeof platform === "string" ? { platform } : {}),
    ...(typeof arch === "string" ? { arch } : {}),
    ...(typeof authMode === "string" ? { authMode } : {}),
    ...(typeof installRoot === "string" ? { installRoot } : {}),
    ...(typeof networkMode === "string" ? { networkMode } : {}),
    ...(typeof localProxyUrl === "string" ? { localProxyUrl } : {}),
    ...(typeof installationApproved === "boolean" ? { installationApproved } : {}),
    ...(typeof lastDirectory === "string" ? { lastDirectory } : {}),
  };
  sshArguments(profile);
  return profile;
}
function bookmarkText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && !value.includes("\0");
}
function readWorkspaces(value: unknown): RemoteWorkspaceBookmark[] {
  if (!Array.isArray(value)) return [];
  const workspaces = new Map<string, RemoteWorkspaceBookmark>();
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const { workspaceId, name, root, lastOpenedAt } = item as Record<string, unknown>;
    if (!bookmarkText(workspaceId) || !bookmarkText(name) || !bookmarkText(root) || workspaces.has(workspaceId)) continue;
    if (!posix.isAbsolute(root) && !win32.isAbsolute(root)) continue;
    const opened = typeof lastOpenedAt === "string" && Number.isFinite(Date.parse(lastOpenedAt));
    workspaces.set(workspaceId, { workspaceId, name, root, ...(opened ? { lastOpenedAt } : {}) });
  }
  return [...workspaces.values()];
}
function wslDisconnected(): string {
  return desktopText("WSL 已断开。发行版空闲后可能停止，未完成的任务会中断。", "WSL disconnected. The distribution may stop when idle and interrupt unfinished tasks.");
}
interface PreparedRemote extends RemoteInstallation { environment: RemoteEnvironment; attachment: RemoteAttachment; instanceId?: string; }
export interface LiveRemote extends RemoteInstallation { interactive?: boolean; attachment?: RemoteAttachment; transport: SshRemoteTransport; environment: RemoteEnvironment; generation: number; connectedAt: number; healthVersion: number; hostRestarted: boolean; }
export interface RemoteManagerOptions {
  requireApproval?: boolean;
  readModels?: () => Promise<import("./gateway-catalog.js").ModelSource>;
  prepare?: (profile: RemoteConnectionProfile, environment: RemoteEnvironment, authentication: SshAuthentication | undefined, signal: AbortSignal, progress: PreparationProgress) => Promise<RemoteInstallation>;
  connected?: (id: string, remote: LiveRemote, signal: AbortSignal, report: (patch: Partial<RemoteConnectionStatus>) => void) => Promise<() => void>;
}
interface ConnectionAttempt { promise: Promise<void>; controller: AbortController; }
interface RecoveryBudget { startedAt: number; attempts: number; }
export interface RemoteRecoveryPolicy { maxAttempts: number; budgetMs: number; delaysMs: readonly number[]; stableMs: number; random(): number; }
export const REMOTE_RECOVERY_POLICY: RemoteRecoveryPolicy = { maxAttempts: 5, budgetMs: 120_000, delaysMs: [1_000, 2_000, 4_000, 8_000, 15_000], stableMs: 60_000, random: Math.random };
export interface RemoteMaintenance {
  disconnect(): Promise<void>;
  reconnect(): Promise<void>;
  progress(message: string): void;
}
const backend = { probeRemote, deployRemote, attachRemote, createPasswordAuthentication };

export class RemoteConnectionManager {
  readonly #existingProfiles = new Set<string>();
  readonly #profiles = new Map<string, StoredRemoteConnectionProfile>();
  readonly #status = new Map<string, RemoteConnectionStatus>();
  readonly #prepared = new Map<string, PreparedRemote>();
  readonly #live = new Map<string, LiveRemote>();
  readonly #connecting = new Map<string, ConnectionAttempt>();
  readonly #disconnecting = new Map<string, Promise<void>>();
  readonly #wanted = new Set<string>();
  readonly #budgets = new Map<string, RecoveryBudget>();
  readonly #listeners = new Set<() => void>();
  readonly #events = new Set<(value: { id: string; generation: number; event: ClientEvent }) => void>();
  readonly #maintenance = new Map<string, Promise<unknown>>();
  readonly #authentication = new Map<string, SshAuthentication>();
  readonly #approvals = new Map<string, () => void>();
  readonly #resources = new Map<string, () => void>();
  readonly #gateways = new Map<string, GatewayAttachment>();
  readonly gatewayDecisions: GatewayDecisions;
  #loaded: Promise<void> | undefined;
  #writes: Promise<void> = Promise.resolve();
  #closed = false;
  #generation = 0;
  activeId: string | null = null;

  constructor(readonly path: string, readonly bundleDirectory: string, readonly services = backend, readonly helperDirectory = join(dirname(bundleDirectory), "ssh-askpass"), readonly recovery = REMOTE_RECOVERY_POLICY, readonly options: RemoteManagerOptions = {}) {
    this.gatewayDecisions = new GatewayDecisions(join(dirname(path), "model-gateway.json"));
  }

  bindGateway(id: string, connection: GatewayAttachment): () => void {
    this.#gateways.set(id, connection);
    return () => { if (this.#gateways.get(id) === connection) this.#gateways.delete(id); };
  }

  existingProfile(id: string): boolean { return this.#existingProfiles.has(id); }

  gatewayCandidates(id: string): Promise<GatewayReview> {
    return this.#gateways.get(id)?.candidates() ?? this.#offlineGateway(id);
  }

  gatewayDecide(id: string, input: GatewaySelection): Promise<GatewayReview> {
    return this.#gateways.get(id)?.decide(input) ?? this.#offlineGateway(id, input);
  }

  async #offlineGateway(id: string, selection?: GatewaySelection): Promise<GatewayReview> {
    await this.#load();
    const profile = this.profile(id);
    const remoteTargetId = await this.gatewayDecisions.savedInstallation(profile);
    if (!remoteTargetId || remoteTargetId === "legacy" || !this.options.readModels)
      throw new Error(desktopText("请先连接目标以核对模型授权", "Connect to this target to review model access."));
    const source = await this.options.readModels();
    if (this.#profiles.get(id) !== profile || this.#connecting.has(id) || this.#live.has(id))
      throw new Error(desktopText("连接状态已变化，请重新核对", "Connection changed. Review the current selection."));
    return (await this.gatewayDecisions.resolve(profile, remoteTargetId, source, selection)).review;
  }
  onChanged(listener: () => void): () => void { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; }
  onEvent(listener: (value: { id: string; generation: number; event: ClientEvent }) => void): () => void { this.#events.add(listener); return () => { this.#events.delete(listener); }; }
  async list(): Promise<RemoteInventory> {
    await this.#load();
    const statuses = [...this.#status.values()].map(status =>
      status.state === "failed" && this.#profiles.get(status.id)?.localProxyNeedsUpdate
        ? { ...status, message: proxyCredentialsMessage() }
        : status
    );
    return { profiles: [...this.#profiles.values()], statuses, activeId: this.activeId };
  }

  async ensureWsl(distro: string): Promise<RemoteConnectionProfile> {
    assertDistroName(distro);
    const { distributions } = await listWslDistributions();
    const found = distributions.find(item => item.name === distro);
    if (!found) throw new RemoteConnectionError("configuration", desktopText("WSL 发行版不存在或已被移除", "WSL distribution does not exist or was removed"));
    if (found.version !== 2) throw new RemoteConnectionError("configuration", desktopText("需要 WSL 2", "Requires WSL 2"));
    return this.save({ kind: "wsl", name: distro, host: distro, distro });
  }
  async save(input: Omit<RemoteConnectionProfile, "id"> & { id?: string }): Promise<RemoteConnectionProfile> {
    await this.#load();
    if (input.localProxyUrl) {
      const proxy = URL.parse(input.localProxyUrl);
      if (hasProxyCredentials(proxy)) throw new Error(proxyCredentialsMessage());
      if (!proxy || !["http:", "https:", "socks5:", "socks5h:"].includes(proxy.protocol)) throw new Error(desktopText("不支持的本机代理类型", "Unsupported local proxy type"));
    }
    if (input.kind === "wsl") {
      assertDistroName(input.distro);
      const profile = wslProfile(input.distro);
      const existing = this.#profiles.get(profile.id);
      if (existing) return existing;
      this.#profiles.set(profile.id, profile);
      this.#status.set(profile.id, { id: profile.id, state: "disconnected" });
      await this.#flush();
      this.#changed();
      return profile;
    }
    sshArguments(input);
    if (!input.name?.trim() || input.name.length > 80) throw new Error("Connection name is required");
    if (input.networkMode && !["remote-first", "remote-only", "local-only"].includes(input.networkMode)) throw new Error("Unsupported network mode");
    if (input.authMode !== undefined && input.authMode !== "agent" && input.authMode !== "password") throw new Error("Unsupported SSH authentication method");
    if (input.authMode === "password" && !input.user?.trim()) throw new Error(desktopText("账密连接需要填写用户名", "Username is required for password authentication"));
    if (input.user?.trim() && input.host.includes("@")) throw new Error(desktopText("使用独立用户名字段时，主机中请勿重复填写 user@", "Do not include user@ in Host when using the separate Username field"));
    const id = input.id ?? randomUUID();
    this.assertWritable(id);
    if (input.id && !this.#profiles.has(input.id)) throw new Error("Unknown SSH connection");
    if (this.#live.has(id) || this.#connecting.has(id) || this.#disconnecting.has(id) || this.#wanted.has(id) || this.activeId === id) throw new Error("Switch away and disconnect before editing this connection");
    const old = this.#profiles.get(id);
    const sameTarget = old?.host === input.host && old?.user === input.user?.trim() && old?.port === input.port && old?.installRoot === input.installRoot;
    const profile: RemoteConnectionProfile = {
      id, name: input.name.trim(), host: input.host, authMode: input.authMode ?? "agent", networkMode: input.networkMode ?? "remote-first",
      ...(input.user ? { user: input.user.trim() } : {}),
      ...(input.port ? { port: input.port } : {}),
      ...(input.installRoot ? { installRoot: input.installRoot } : {}),
      ...(input.localProxyUrl ? { localProxyUrl: input.localProxyUrl } : {}),
      ...(sameTarget && old?.lastDirectory ? { lastDirectory: old.lastDirectory } : {}),
      ...(sameTarget && old?.installationApproved ? { installationApproved: true } : {}),
      ...(sameTarget && old?.platform ? { platform: old.platform, ...(old.arch ? { arch: old.arch } : {}) } : {}),
      workspaces: sameTarget ? old?.workspaces ?? [] : [],
    };
    if (old && !sameTarget) {
      await this.gatewayDecisions.forget(id);
      this.#existingProfiles.delete(id);
    }
    this.#profiles.set(id, profile);
    this.#prepared.delete(id);
    this.#budgets.delete(id);
    this.#status.set(id, { id, state: "disconnected" });
    await this.#flush();
    this.#changed();
    return profile;
  }

  async remove(id: string): Promise<void> {
    await this.#load();
    this.assertWritable(id);
    if (this.#live.has(id) || this.#connecting.has(id) || this.#disconnecting.has(id) || this.#wanted.has(id) || this.activeId === id) throw new Error("Switch away and disconnect before removing this connection");
    await this.gatewayDecisions.forget(id);
    this.#existingProfiles.delete(id);
    this.#profiles.delete(id);
    this.#status.delete(id);
    this.#prepared.delete(id);
    this.#budgets.delete(id);
    await this.#flush();
    this.#changed();
  }

  async connect(id: string, credentials?: RemoteCredentials, signal?: AbortSignal, interactive = false): Promise<void> {
    try { this.assertWritable(id); await this.#connect(id, credentials, signal, false, false, interactive); }
    finally { if (credentials) credentials.password = ""; }
  }

  async #connect(id: string, credentials?: RemoteCredentials, signal?: AbortSignal, automatic = false, redeploy = false, interactive = false): Promise<void> {
    await this.#load();
    await this.#disconnecting.get(id);
    signal?.throwIfAborted();
    if (this.#closed) throw new Error("Application is shutting down");
    if (this.#live.has(id)) return;
    const pending = this.#connecting.get(id);
    if (pending) return pending.promise;
    if (automatic && !this.#wanted.has(id)) return;
    const profile = this.profile(id);
    this.#wanted.add(id);
    if (!automatic) this.#budgets.delete(id);
    const controller = new AbortController();
    const cancel = (): void => controller.abort();
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    const budget = automatic ? this.#budgets.get(id)! : undefined;
    let exhausted = false;
    const deadline = budget ? setTimeout(() => { exhausted = true; controller.abort(); }, Math.max(0, budget.startedAt + this.recovery.budgetMs - Date.now())) : undefined;
    deadline?.unref();
    const run = Promise.resolve().then(async () => {
      try {
        controller.signal.throwIfAborted();
        if (profile.localProxyNeedsUpdate) throw new RemoteConnectionError("configuration", proxyCredentialsMessage());
        let authentication = this.#authentication.get(id);
        if (profile.authMode === "password" && !authentication) {
          if (automatic || !credentials || typeof credentials.password !== "string") throw new RemoteConnectionError("authentication", desktopText("请在应用内重新输入 SSH 密码", "Please re-enter your SSH password in the app"));
          const preparing = this.services.createPasswordAuthentication(profile, credentials.password, this.helperDirectory, controller.signal);
          credentials.password = "";
          authentication = await preparing;
          this.#authentication.set(id, authentication);
          controller.signal.throwIfAborted();
        }
        if (budget) {
          const prepared = this.#prepared.get(id)!;
          while (budget.attempts < this.recovery.maxAttempts && Date.now() < budget.startedAt + this.recovery.budgetMs) {
            const base = this.recovery.delaysMs[Math.min(budget.attempts, this.recovery.delaysMs.length - 1)] ?? 1_000;
            const wait = Math.round(base * (0.8 + this.recovery.random() * 0.4));
            budget.attempts++;
            this.#setStatus({ id, state: "recovering", arch: prepared.environment.arch, attempt: budget.attempts, maxAttempts: this.recovery.maxAttempts, retryAt: Date.now() + wait, message: desktopText("网络连接中断，正在等待重新附加原 Host；命令不会自动重发", "Network connection interrupted; waiting to reattach to the original Host (commands will not be resent)") });
            await delay(wait, undefined, { signal: controller.signal });
            this.#setStatus({ id, state: "recovering", arch: prepared.environment.arch, attempt: budget.attempts, maxAttempts: this.recovery.maxAttempts, message: desktopText("正在重新附加原 Host，不重新部署或启动任务", "Reattaching to the original Host without redeploying or restarting tasks") });
            try {
              try { await this.#attach(id, profile, prepared, controller.signal, authentication); }
              catch (error) {
                controller.signal.throwIfAborted();
                if (profile.kind !== "wsl" || !(error instanceof RemoteConnectionError) || error.connectionCode !== "host-unavailable" || !this.options.prepare) throw error;
                const installed = await this.options.prepare(profile, prepared.environment, undefined, controller.signal, (stage, message) => this.#setStatus({ ...this.#status.get(id)!, stage, message }));
                Object.assign(prepared, installed);
                if (installed.node) prepared.environment.node = installed.node;
                await this.#attach(id, profile, prepared, controller.signal);
              }
              return;
            }
            catch (error) { controller.signal.throwIfAborted(); if (connectionFailure(error, this.#profiles.get(id)?.kind).connectionCode !== "network") throw error; }
          }
          exhausted = true;
          throw new RemoteConnectionError("network", desktopText("自动恢复已达到次数或时间上限", "Automatic recovery reached the attempt or time limit"));
        }
        this.#setStatus({ id, state: "connecting", message: desktopText(`正在连接 ${targetNoun(profile)}`, `Connecting via ${targetNoun(profile)}`) });
        const prepared = this.#prepared.get(id);
        if (prepared && !redeploy) {
          try { await this.#attach(id, profile, prepared, controller.signal, authentication, interactive); return; }
          catch (error) {
            controller.signal.throwIfAborted();
            if (!["host-unavailable", "protocol"].includes(connectionFailure(error, this.#profiles.get(id)?.kind).connectionCode)) throw error;
          }
        }
        this.#setStatus({ id, state: "connecting", stage: "probe", message: desktopText("正在自动识别远端系统和运行环境", "Detecting remote OS and runtime environment") });
        const environment = await this.services.probeRemote(profile, controller.signal, authentication);
        controller.signal.throwIfAborted();
        profile.platform = environment.platform; profile.arch = environment.arch;
        if (this.options.requireApproval && !profile.installationApproved) {
          this.#setStatus({ id, state: "awaiting-approval", stage: "confirmation", platform: environment.platform, arch: environment.arch, installRoot: environment.root, message: desktopText("体检完成，请确认准备远端运行环境", "Preflight check complete; please confirm preparing the remote runtime environment") });
          await new Promise<void>((resolve, reject) => {
            const abort = () => { this.#approvals.delete(id); reject(connectionCancelled(targetNoun(profile))); };
            this.#approvals.set(id, () => { controller.signal.removeEventListener("abort", abort); this.#approvals.delete(id); resolve(); });
            controller.signal.addEventListener("abort", abort, { once: true });
            if (controller.signal.aborted) abort();
          });
          profile.installationApproved = true;
        }
        await this.#flush();
        const progress: PreparationProgress = (stage, message, receivedBytes, totalBytes) => this.#setStatus({ id, state: "connecting", platform: environment.platform, arch: environment.arch, installRoot: environment.root, stage, message, ...(receivedBytes !== undefined ? { receivedBytes } : {}), ...(totalBytes !== undefined ? { totalBytes } : {}) });
        progress("install", desktopText("正在准备远端 Host", "Preparing remote Host"));
        const installation = this.options.prepare
          ? await this.options.prepare(profile, environment, authentication, controller.signal, progress)
          : await this.services.deployRemote(profile, environment, this.bundleDirectory, controller.signal, authentication);
        if (installation.node) environment.node = installation.node;
        controller.signal.throwIfAborted();
        const next: PreparedRemote = { ...installation, environment, attachment: prepared?.attachment ?? { key: randomBytes(32).toString("base64url"), sequence: 0 }, ...(prepared?.instanceId ? { instanceId: prepared.instanceId } : {}) };
        this.#prepared.set(id, next);
        await this.#attach(id, profile, next, controller.signal, authentication, interactive);
      } catch (error) {
        this.#wanted.delete(id);
        await this.#clearAuthentication(id);
        const failure = exhausted ? new RemoteConnectionError("network", desktopText(`自动恢复已停止（最多 ${this.recovery.maxAttempts} 次 / ${Math.round(this.recovery.budgetMs / 1_000)} 秒）；请手动重连核对任务，未重发命令`, `Auto-recovery stopped (max ${this.recovery.maxAttempts} attempts / ${Math.round(this.recovery.budgetMs / 1_000)}s); please reconnect manually to verify tasks (commands were not resent)`)) : controller.signal.aborted ? connectionCancelled(targetNoun(profile)) : connectionFailure(error, this.#profiles.get(id)?.kind);
        this.#setStatus({ id, state: failure.connectionCode === "cancelled" ? "disconnected" : "failed", message: failure.message });
        throw failure;
      }
    });
    const attempt = { promise: run, controller };
    this.#connecting.set(id, attempt);
    try { await run; }
    finally {
      clearTimeout(deadline);
      if (this.#connecting.get(id) === attempt) this.#connecting.delete(id);
      signal?.removeEventListener("abort", cancel);
    }
  }

  async #attach(id: string, profile: RemoteConnectionProfile, prepared: PreparedRemote, signal: AbortSignal, authentication?: SshAuthentication, interactive = false): Promise<void> {
    let transport: SshRemoteTransport | undefined;
    let disposeResources: (() => void) | undefined;
    try {
      const attachment = { key: prepared.attachment.key, sequence: ++prepared.attachment.sequence };
      transport = await this.services.attachRemote(profile, prepared.environment, prepared, signal, authentication, attachment);
      signal.throwIfAborted();
      if (transport.hello && (transport.hello.platform !== prepared.environment.platform || transport.hello.arch !== prepared.environment.arch)) {
        throw new RemoteConnectionError("environment", desktopText(`目标系统是 ${transport.hello.platform}/${transport.hello.arch}，与体检结果 ${prepared.environment.platform}/${prepared.environment.arch} 不符`, `Target OS is ${transport.hello.platform}/${transport.hello.arch}, which does not match preflight result ${prepared.environment.platform}/${prepared.environment.arch}`));
      }
      this.#setStatus({ id, state: "synchronizing", arch: prepared.environment.arch, message: desktopText(`${targetNoun(profile)} 已连通，正在核对远端快照`, `${targetNoun(profile)} connected; verifying remote snapshot`) });
      signal.throwIfAborted();
      if (this.#closed || !this.#wanted.has(id)) throw connectionCancelled(targetNoun(profile));
      const hostRestarted = Boolean(prepared.instanceId && transport.hello?.instanceId !== prepared.instanceId);
      const live: LiveRemote = { ...prepared, attachment, interactive, transport, generation: ++this.#generation, connectedAt: Date.now(), healthVersion: 0, hostRestarted };
      if (this.options.connected) {
        disposeResources = await this.options.connected(id, live, signal, patch => {
          if (!signal.aborted) this.#setStatus({ ...this.#status.get(id)!, ...patch, id });
        });
        signal.throwIfAborted();
      }
      await transport.bootstrap();
      signal.throwIfAborted();
      if (this.#closed || !this.#wanted.has(id)) throw connectionCancelled(targetNoun(profile));
      this.#live.set(id, live);
      transport.subscribe({ scope: "all" }, event => {
        if (this.#live.get(id) !== live || this.#status.get(id)?.state !== "connected") return;
        for (const listener of this.#events) listener({ id, generation: live.generation, event });
      });
      transport.onHealth(healthy => { void this.#healthChanged(id, live, healthy); });
      transport.onDisconnect(error => this.#transportLost(id, live, error));
      if (this.#live.get(id) !== live) throw new RemoteConnectionError("network", desktopText(`${targetNoun(profile)} 在同步期间断开`, `${targetNoun(profile)} disconnected during synchronization`));
      if (disposeResources) {
        this.#resources.set(id, disposeResources);
        disposeResources = undefined;
      }
      if (transport.hello) prepared.instanceId = transport.hello.instanceId;
      this.#connected(id, live);
      transport.startHealthChecks();
    } catch (error) {
      disposeResources?.();
      if (this.#live.get(id)?.transport === transport) this.#live.delete(id);
      await transport?.close();
      if (error instanceof RemoteRequestTimeout) throw new RemoteConnectionError("network", desktopText("远端快照同步超时，尚未恢复写操作", "Remote snapshot sync timed out; write operations have not resumed"));
      throw error;
    }
  }

  #connected(id: string, live: LiveRemote): void {
    const previous = this.#status.get(id);
    this.#setStatus({
      id, state: "connected", generation: live.generation, platform: live.environment.platform,
      arch: live.environment.arch, installRoot: live.environment.root, hostRestarted: live.hostRestarted,
      ...(previous?.gateway && { gateway: previous.gateway }),
      ...(previous?.gatewayRefresh && { gatewayRefresh: previous.gatewayRefresh }),
      ...(previous?.timeTravelSync && { timeTravelSync: previous.timeTravelSync }),
      ...(previous?.networkRoute && { networkRoute: previous.networkRoute }),
      ...(previous?.networkMessage && { networkMessage: previous.networkMessage }),
      ...(live.hostRestarted && { message: desktopText("远端 Host 已更换实例，已重新读取状态，不能保证原任务仍在运行",
        "Remote Host restarted with a new instance. State was reloaded and prior tasks may no longer be running.") }),
    });
  }
  async #healthChanged(id: string, live: LiveRemote, healthy: boolean): Promise<void> {
    if (this.#live.get(id) !== live || this.#closed) return;
    const version = ++live.healthVersion;
    if (!healthy) { this.#setStatus({ ...this.#status.get(id), id, state: "degraded", generation: live.generation, arch: live.environment.arch, message: desktopText("远端响应迟缓，暂停新的写操作并检查通道；不重启 Host", "Remote host is responding slowly; pausing new write operations and checking channel without restarting the Host") }); return; }
    this.#setStatus({ ...this.#status.get(id), id, state: "synchronizing", generation: live.generation, arch: live.environment.arch, message: desktopText("通道已恢复响应，正在同步远端状态", "Channel recovered; synchronizing remote state") });
    try {
      await live.transport.bootstrap();
      if (this.#live.get(id) !== live || version !== live.healthVersion || this.#closed) return;
      live.generation = ++this.#generation;
      live.connectedAt = Date.now();
      this.#connected(id, live);
    } catch (error) {
      if (this.#live.get(id) === live && version === live.healthVersion) live.transport.peer.close(error instanceof RemoteRequestTimeout ? new RemoteConnectionError("network", desktopText("远端快照同步超时", "Remote snapshot synchronization timed out")) : connectionFailure(error, this.#profiles.get(id)?.kind));
    }
  }
  #transportLost(id: string, live: LiveRemote, error: Error): void {
    if (this.#live.get(id) !== live) return;
    this.#live.delete(id);
    this.#resources.get(id)?.(); this.#resources.delete(id);
    if (this.#closed || !this.#wanted.has(id) || this.#maintenance.has(id)) {
      this.#setStatus({ id, state: "disconnected", message: this.#profiles.get(id)?.kind === "wsl" ? wslDisconnected() : desktopText("SSH 已断开；未停止远端任务", "SSH disconnected; remote tasks were not stopped") });
      return;
    }
    const failure = connectionFailure(error, this.#profiles.get(id)?.kind);
    if (failure.connectionCode !== "network") {
      this.#wanted.delete(id);
      void this.#clearAuthentication(id);
      this.#setStatus({ id, state: "failed", message: failure.message });
      return;
    }
    if (!this.#budgets.has(id) || Date.now() - live.connectedAt >= this.recovery.stableMs) this.#budgets.set(id, { startedAt: Date.now(), attempts: 0 });
    this.#setStatus({ id, state: "recovering", generation: live.generation, arch: live.environment.arch, message: desktopText("连接中断，正在恢复；已发送命令结果未知，未自动重发", "Connection lost; recovering (outcome of sent commands is unknown and they were not resent)") });
    void (async () => {
      await this.#connecting.get(id)?.promise.catch(() => {});
      if (!this.#closed && this.#wanted.has(id) && !this.#live.has(id) && !this.#maintenance.has(id)) await this.#connect(id, undefined, undefined, true);
    })().catch(() => {});
  }

  async disconnect(id: string): Promise<void> {
    this.assertWritable(id);
    const existing = this.#disconnecting.get(id);
    if (existing) return existing;
    this.#wanted.delete(id);
    this.#budgets.delete(id);
    const pending = this.#connecting.get(id);
    pending?.controller.abort();
    const live = this.#live.get(id);
    this.#live.delete(id);
    this.#resources.get(id)?.(); this.#resources.delete(id);
    this.#setStatus({ id, state: "disconnected", message: this.#profiles.get(id)?.kind === "wsl" ? wslDisconnected() : desktopText("连接已取消或断开；未停止远端任务", "Connection cancelled or disconnected; remote tasks were not stopped") });
    const run = Promise.resolve().then(async () => {
      await live?.transport.close();
      await pending?.promise.catch(() => {});
      await this.#clearAuthentication(id);
    });
    this.#disconnecting.set(id, run);
    try { await run; } finally { if (this.#disconnecting.get(id) === run) this.#disconnecting.delete(id); }
  }

  async cancelPending(): Promise<void> {
    const ids = new Set([...this.#connecting.keys(), ...[...this.#status.values()].filter(status => ["recovering", "degraded", "synchronizing"].includes(status.state)).map(status => status.id)]);
    await Promise.all([...ids].filter(id => !this.#maintenance.has(id)).map(id => this.disconnect(id)));
  }
  authentication(id: string): SshAuthentication | undefined { return this.#authentication.get(id); }
  approveDeployment(id: string): void { const approve = this.#approvals.get(id); if (!approve) throw new Error(desktopText("没有等待确认的远端安装", "No remote installation awaiting confirmation")); approve(); }
  async rememberDirectory(id: string, path: string): Promise<void> { this.profile(id).lastDirectory = path; await this.#flush(); }
  async syncWorkspaces(id: string, model: WorkspaceListReadModel): Promise<void> {
    const profile = this.profile(id);
    const workspaces: RemoteWorkspaceBookmark[] = [];
    for (const { workspaceId, name, root, lastOpenedAt } of model.workspaces) {
      if (root) workspaces.push({ workspaceId, name, root, ...(lastOpenedAt ? { lastOpenedAt } : {}) });
    }
    await this.#replaceWorkspaces(profile, workspaces);
  }
  async forgetWorkspace(id: string, workspaceId: string): Promise<void> {
    await this.#load();
    const profile = this.profile(id);
    await this.#replaceWorkspaces(profile, (profile.workspaces ?? []).filter(workspace => workspace.workspaceId !== workspaceId));
  }
  async #replaceWorkspaces(profile: RemoteConnectionProfile, workspaces: RemoteWorkspaceBookmark[]): Promise<void> {
    const previous = profile.workspaces ?? [];
    if (JSON.stringify(previous) === JSON.stringify(workspaces)) return;
    profile.workspaces = workspaces;
    try { await this.#flush(); }
    catch (error) {
      if (profile.workspaces === workspaces) profile.workspaces = previous;
      throw error;
    }
    this.#changed();
  }
  async #clearAuthentication(id: string): Promise<void> {
    const authentication = this.#authentication.get(id);
    this.#authentication.delete(id);
    await authentication?.close();
  }

  async maintenance<T>(id: string, action: (controls: RemoteMaintenance) => Promise<T>): Promise<T> {
    this.assertWritable(id);
    if (this.#connecting.has(id)) throw new Error(desktopText("请等待工作区准备完成", "Wait for workspace preparation to finish"));
    this.get(id);
    const run = Promise.resolve().then(() => action({
      disconnect: async () => {
        const live = this.#live.get(id);
        this.#live.delete(id);
        this.#resources.get(id)?.(); this.#resources.delete(id);
        await live?.transport.close();
        this.#setStatus({ id, state: "disconnected", message: desktopText("正在维护远端 Runtime", "Maintaining remote Runtime") });
      },
      reconnect: async () => { if (!this.#closed) await this.#connect(id, undefined, undefined, false, true); },
      progress: message => this.#setStatus({ ...this.#status.get(id)!, id, message }),
    }));
    this.#maintenance.set(id, run);
    this.#setStatus({ ...this.#status.get(id)!, id, message: desktopText("正在验证 Runtime 制品", "Verifying Runtime artifact") });
    try { return await run; }
    finally {
      this.#maintenance.delete(id);
      if (!this.#live.has(id)) { this.#wanted.delete(id); await this.#clearAuthentication(id); }
      const status = this.#status.get(id);
      if (status) { const { operation: _operation, ...rest } = status; this.#status.set(id, rest); }
      this.#changed();
    }
  }

  assertWritable(id: string): void {
    if (this.#closed) throw new Error("Application is shutting down");
    if (this.#maintenance.has(id)) throw new Error(desktopText("远端正在安装 Runtime，暂时不能修改工作区", "Remote Runtime installation is in progress; workspace cannot be modified yet"));
  }
  select(id: string | null): void { if (id !== null) { this.assertWritable(id); this.get(id); } this.activeId = id; this.#changed(); }
  get(id: string): LiveRemote {
    const remote = this.#live.get(id);
    if (!remote || this.#status.get(id)?.state !== "connected") throw new Error(desktopText(`${targetNoun(this.#profiles.get(id))} 已断开或正在恢复，请等待同步完成`, `${targetNoun(this.#profiles.get(id))} is disconnected or recovering; wait for sync to finish`));
    return remote;
  }
  profile(id: string): StoredRemoteConnectionProfile { const profile = this.#profiles.get(id); if (!profile) throw new Error("Unknown SSH connection"); return profile; }
  directories(id: string, path?: string): Promise<RemoteDirectoryList> { return this.get(id).transport.peer.request("directories", path ? { path } : {}); }

  async close(): Promise<void> {
    this.#closed = true;
    this.#wanted.clear();
    for (const pending of this.#connecting.values()) pending.controller.abort();
    await Promise.allSettled([...this.#connecting.values()].map(value => value.promise));
    await Promise.allSettled([...this.#disconnecting.values()]);
    await Promise.allSettled([...this.#maintenance.values()]);
    const live = [...this.#live.values()]; this.#live.clear();
    for (const dispose of this.#resources.values()) dispose(); this.#resources.clear();
    await Promise.all(live.map(value => value.transport.close()));
    await Promise.all([...this.#authentication.keys()].map(id => this.#clearAuthentication(id)));
    await this.#writes;
  }
  #setStatus(status: RemoteConnectionStatus): void {
    const previous = this.#status.get(status.id);
    const value = { ...(previous?.generation !== undefined ? { generation: previous.generation } : {}), ...status };
    this.#status.set(status.id, this.#maintenance.has(status.id) ? { ...value, operation: "installing-runtime" } : value);
    this.#changed();
  }
  #changed(): void { for (const listener of this.#listeners) listener(); }
  #load(): Promise<void> {
    return this.#loaded ??= (async () => {
      const text = await readFile(this.path, "utf8").catch(error => { if (error.code === "ENOENT") return "[]"; throw error; });
      const values = JSON.parse(text) as StoredRemoteConnectionProfile[];
      for (const value of values) {
        if (!value || typeof value !== "object") continue;
        let profile: StoredRemoteConnectionProfile;
        try {
          if (value.kind === "wsl") {
            assertDistroName(value.distro);
            profile = wslProfile(value.distro, value);
          } else {
            profile = readSshProfile(value);
          }
        } catch { continue; }
        profile.workspaces = readWorkspaces(value.workspaces);
        const hasCredentials = typeof value.localProxyUrl === "string" && hasProxyCredentials(URL.parse(value.localProxyUrl));
        if (hasCredentials || value.localProxyNeedsUpdate === true) {
          delete profile.localProxyUrl;
          profile.localProxyNeedsUpdate = true;
        }
        this.#existingProfiles.add(profile.id);
        this.#profiles.set(profile.id, profile);
        this.#status.set(profile.id, { id: profile.id, state: profile.localProxyNeedsUpdate ? "failed" : "disconnected" });
      }
      if (!isDeepStrictEqual(values, [...this.#profiles.values()])) await this.#flush();
    })();
  }
  #flush(): Promise<void> {
    const text = JSON.stringify([...this.#profiles.values()], null, 2);
    return this.#writes = this.#writes.catch(() => {}).then(async () => {
      await mkdir(dirname(this.path), { recursive: true });
      const temp = `${this.path}.${randomUUID()}.tmp`;
      await writeFile(temp, text, { flag: "wx", mode: 0o600 });
      await rename(temp, this.path);
    });
  }
}
