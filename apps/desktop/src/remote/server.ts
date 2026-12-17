import { randomUUID } from "node:crypto";
import type { ClientTransport, ClientContextScope } from "@omp-studio/client-contract";
import { timingSafeEqual, randomBytes } from "node:crypto";
import { chmod, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve, dirname, join, isAbsolute } from "node:path";
import { connect, createServer, type Server, type Socket } from "node:net";
import { parseClientCommandRequest, parseClientQueryRequest, parseSubscriptionScope } from "@omp-studio/transport-desktop";
import { createWindowsBridgeAclPort, ensurePrivateSocketDirectory, privateSocketPath } from "@omp-studio/studio-host";
import type { ClientBootstrap } from "@omp-studio/client-contract";
import type { RemoteHost } from "./host.js";
import { remotePlatform, secureRemoteDirectory } from "./platform.js";
import { RemotePeer, REMOTE_PROTOCOL_VERSION, type RemoteAttachment } from "./wire.js";
import { RemoteConnectionError } from "./errors.js";
import { NetworkStreams } from "./network-stream.js";
import { remoteWorkspaceName, type RemoteNetworkMode } from "./shared.js";
import type { RemoteProvisioning } from "./provisioning.js";
import type { MemoryCredentialEntry } from "../memory-credentials.js";
import { desktopText, parseDesktopLanguagePayload, setDesktopLanguage } from "../desktop-language-shared.js";

export interface RemoteHello {
  readonly protocolVersion: number;
  readonly platform: "linux" | "win32" | "darwin";
  readonly arch: string;
  readonly bundleVersion: string;
  readonly instanceId: string;
  readonly remoteTargetId?: string;
  readonly capabilities?: readonly string[];
}

export function hasActiveRemoteWork(bootstrap: ClientBootstrap): boolean {
  return Boolean(bootstrap.pendingInteraction || bootstrap.snapshot?.isStreaming || bootstrap.snapshot?.isCompacting || bootstrap.residents?.residents.some(row => row.phase !== "idle" || row.pendingMessages > 0));
}

interface EndpointFile { endpoint: string; token: string }
const ENDPOINT_FILE = "remote-endpoint.json";

export async function serveRemoteHost(host: RemoteHost, stateDirectory: string, onShutdown?: () => void, bundleVersion = "development"): Promise<{ close(): Promise<void> }> {
  await secureRemoteDirectory(stateDirectory);
  const identityFile = join(stateDirectory, "target-id");
  const remoteTargetId = await readFile(identityFile, "utf8").catch(async error => {
    if (error.code !== "ENOENT") throw error;
    const id = randomUUID();
    await writeFile(identityFile, id, { flag: "wx", mode: 0o600 });
    return id;
  });
  const name = randomBytes(12).toString("hex");
  const endpoint = process.platform === "win32"
    ? `\\\\.\\pipe\\omp-studio-remote-${name}`
    : privateSocketPath(await ensurePrivateSocketDirectory(`remote-wire:${stateDirectory}`), `${name}.sock`);
  const token = randomBytes(32).toString("base64url");
  const peers = new Set<RemotePeer>();
  let attached: RemotePeer | undefined;
  let lastAttachment: RemoteAttachment | undefined;
  let stopping = false;
  let pendingWrites = 0;
  let idleSince = Date.now();
  let checkingIdle = false;
  const busy = async (): Promise<boolean> => {
    const snapshot = await host.composition.transport.bootstrap();
    return pendingWrites > 0 || host.composition.facade.hasPendingCommands || host.composition.isBusy() || hasActiveRemoteWork(snapshot);
  };
  const idleTimer = setInterval(() => {
    if (peers.size || stopping) { idleSince = Date.now(); return; }
    if (checkingIdle) return;
    checkingIdle = true;
    void busy().then(active => {
      if (active || peers.size) idleSince = Date.now();
      else if (Date.now() - idleSince > 30 * 60_000) { stopping = true; onShutdown?.(); }
    }).catch(() => { idleSince = Date.now(); }).finally(() => { checkingIdle = false; });
  }, 60_000);
  idleTimer.unref();
  const hello: RemoteHello = { protocolVersion: REMOTE_PROTOCOL_VERSION, platform: remotePlatform(process.platform), arch: process.arch, bundleVersion, instanceId: name, remoteTargetId, capabilities: ["desktop.language", ...(host.network && host.provision ? ["modelGateway.v1"] : []), ...(host.replaceMemoryCredentials ? ["memory.credentials"] : []), ...(host.composition.transport.openContext ? ["session.contexts"] : []), ...(host.updateTimeTravelSettings ? ["timeTravel.settings"] : [])] };
  const server = createServer(socket => {
    const peer = new RemotePeer(socket, socket);
    peers.add(peer);
    let authenticated = false;
    let observer = false;
    let networkChannel = false;
    let peerHistoryEvents = false;
    let unsubscribe: (() => void) | undefined;
    const contexts = new Map<string, { transport: ClientTransport; off?: () => void }>();
    const timer = setTimeout(() => peer.close(new Error("Remote authentication timed out")), 5_000);
    peer.onClose(() => {
      clearTimeout(timer); unsubscribe?.(); peers.delete(peer);
      for (const context of contexts.values()) { context.off?.(); void context.transport.close(); }
      contexts.clear();
      if (attached === peer) {
        host.composition.transport.pauseOutbox?.();
        attached = undefined;
        host.network?.detach();
        host.detachModels?.();
        host.replaceMemoryCredentials?.([]);
      }
    });
    peer.handle(async (method, input, signal) => {
      if (stopping) throw new Error("Remote Host is shutting down");
      if (!authenticated) {
        const supplied = input && typeof input === "object" && "token" in input ? input.token : undefined;
        if (method !== "hello" || typeof supplied !== "string" || Buffer.byteLength(supplied) !== Buffer.byteLength(token) || !timingSafeEqual(Buffer.from(supplied), Buffer.from(token))) {
          peer.close(new Error("Remote authentication failed"));
          throw new Error("Remote authentication failed");
        }
        observer = Boolean(input && typeof input === "object" && "observe" in input && input.observe === true);
        peerHistoryEvents = Boolean(input && typeof input === "object" && "historyEvents" in input && input.historyEvents === true);
        const attachment = input && typeof input === "object" && "attachment" in input ? input.attachment as RemoteAttachment | undefined : undefined;
        networkChannel = Boolean(input && typeof input === "object" && "networkChannel" in input && input.networkChannel);
        if (attachment && (typeof attachment.key !== "string" || !/^[A-Za-z0-9_-]{43}$/u.test(attachment.key) || !Number.isSafeInteger(attachment.sequence) || attachment.sequence < 1)) throw new RemoteConnectionError("protocol", "Invalid remote attachment identity");
        if (networkChannel) {
          if (!host.network || !attached || !attachment || attachment.key !== lastAttachment?.key || attachment.sequence !== lastAttachment.sequence) throw new RemoteConnectionError("replaced", desktopText("联网通道必须属于当前 SSH 连接", "Network channel must belong to the current SSH connection"));
          const streams = new NetworkStreams(peer);
          host.network.attach(streams);
          host.network.report = route => peer.publish({ channel: "network-route", route });
        } else if (!observer) {
          const sameOwner = attachment && lastAttachment && attachment.key === lastAttachment.key;
          if (sameOwner && attachment && lastAttachment && attachment.sequence <= lastAttachment.sequence) throw new RemoteConnectionError("replaced", desktopText("这条 SSH 通道已被更新的连接取代", "This SSH channel was replaced by a newer connection"));
          // Only a newer channel holding this desktop's attachment key may replace its orphaned attach.
          if (attached && !sameOwner) throw new RemoteConnectionError("host-busy", desktopText("远端 Host 已被其他桌面连接占用；不会强制断开对方", "Remote Host is already in use by another desktop connection and will not be forcibly disconnected"));
          attached?.close(new RemoteConnectionError("replaced", desktopText("这条 SSH 通道已被更新的连接取代", "This SSH channel was replaced by a newer connection")));
          attached = peer;
          lastAttachment = attachment;
        }
        authenticated = true;
        clearTimeout(timer);
        return hello;
      }
      if (observer && method !== "hello" && method !== "shutdown") throw new Error("A status connection cannot access the workspace");
      if (networkChannel && method !== "hello" && method !== "ping") throw new Error("Network channel cannot control the workspace");
      const contextId = input && typeof input === "object" && "contextId" in input ? String(input.contextId) : undefined;
      const bound = contextId ? contexts.get(contextId) : undefined;
      if (contextId && !bound) throw new Error("Conversation context is closed");
      const transport = bound?.transport ?? host.composition.transport;
      const payload = contextId && input && typeof input === "object" && "input" in input ? input.input : input;
      switch (method) {
        case "desktop.language.set": {
          if (peer !== attached) throw new Error("Only the attached desktop can change language");
          const locale = parseDesktopLanguagePayload(input);
          if (locale === undefined) throw new Error("Invalid desktop language");
          setDesktopLanguage(locale);
          return { applied: true };
        }
        case "context.open": {
          if (!host.composition.transport.openContext) throw new Error("Concurrent conversations are unavailable");
          const transport = await host.composition.transport.openContext(input as ClientContextScope);
          const id = randomUUID(); contexts.set(id, { transport }); return id;
        }
        case "context.close": {
          bound?.off?.(); await bound?.transport.close(); if (contextId) contexts.delete(contextId); return { closed: true };
        }
        case "hello": return hello;
        case "ping": return { instanceId: hello.instanceId };
        case "network.configure": {
          const { mode } = input as { mode: RemoteNetworkMode };
          if (!["remote-first", "remote-only", "local-only"].includes(mode)) throw new Error("Unsupported network mode");
          host.network?.configure(mode); return { configured: true };
        }
        case "network.reset": host.network?.reset(); return { reset: true };
        case "timeTravel.settings.sync": {
          if (!host.updateTimeTravelSettings) throw new Error("Time Travel settings are unavailable");
          await host.updateTimeTravelSettings(input as import("../time-travel-service.js").TimeTravelSettings);
          return { applied: true };
        }
        case "provisioning.apply": {
          if (!host.provision) throw new Error("Remote provisioning is unavailable");
          if (peer !== attached) throw new Error(desktopText("远端控制连接已失效", "Remote control attachment expired"));
          return host.provision(input as RemoteProvisioning);
        }
        case "memory.credentials.replace": {
          if (!host.replaceMemoryCredentials || !Array.isArray(input)) throw new Error("Memory credential channel is unavailable");
          host.replaceMemoryCredentials(input as MemoryCredentialEntry[]);
          return { applied: true };
        }
        case "network.open": throw new Error("Network streams require the dedicated channel");
        case "bootstrap":
          await transport.query({ queryName: "projects.list", input: {} });
          return transport.bootstrap();
        case "query": return transport.query(parseClientQueryRequest(payload), signal);
        case "command":
          pendingWrites++;
          try { return await transport.command(parseClientCommandRequest(payload)); }
          finally { pendingWrites--; }
        case "subscribe": {
          const payloadHistoryEvents = Boolean(
            payload && typeof payload === "object" && "historyEvents" in payload && payload.historyEvents === true,
          );
          const acceptHistoryChanged = payloadHistoryEvents || peerHistoryEvents;
          const subOptions = acceptHistoryChanged ? { acceptHistoryChanged: true } : undefined;
          if (bound) {
            bound.off?.();
            bound.off = transport.subscribe(
              parseSubscriptionScope(payload),
              event => peer.publish({ contextId, event }),
              subOptions,
            );
          } else {
            unsubscribe?.();
            unsubscribe = transport.subscribe(
              parseSubscriptionScope(payload),
              event => peer.publish(event),
              subOptions,
            );
          }
          return { subscribed: true };
        }
        case "workspace.path":
          if (!input || typeof input !== "object" || !("workspaceId" in input) || typeof input.workspaceId !== "string") throw new Error("Workspace identity is required");
          return { path: host.workspacePath(input.workspaceId) };
        case "directories": {
          const requested = input && typeof input === "object" && "path" in input && typeof input.path === "string" ? input.path : homedir();
          if (requested !== "~" && !isAbsolute(requested)) throw new Error("Remote directory must be an absolute path");
          const path = await realpath(resolve(requested === "~" ? homedir() : requested));
          const entries = await readdir(path, { withFileTypes: true });
          return { path, parent: dirname(path), directories: entries.filter(entry => entry.isDirectory() && !entry.isSymbolicLink()).slice(0, 1000).map(entry => ({ name: entry.name, path: join(path, entry.name) })).sort((a, b) => a.name.localeCompare(b.name)) };
        }
        case "shutdown":
          if (observer && attached) throw new Error("Disconnect the other desktop before updating the remote Host");
          stopping = true;
          try {
            if (await busy()) throw new Error("Remote work or an approval is still pending; finish it before stopping the Host");
          } catch (error) { stopping = false; throw error; }
          setTimeout(() => onShutdown?.(), 50);
          return { stopping: true };
        case "workspace.register":
          if (!input || typeof input !== "object" || !("path" in input) || typeof input.path !== "string") throw new Error("Remote workspace path is required");
          pendingWrites++;
          try { return await host.registerWorkspace(input.path, remoteWorkspaceName("name" in input ? input.name : undefined)); }
          finally { pendingWrites--; }
      }
    });
  });
  try {
    await listen(server, endpoint);
    if (process.platform !== "win32") await chmod(endpoint, 0o600);
    const contents = JSON.stringify({ endpoint, token } satisfies EndpointFile);
    const path = join(stateDirectory, ENDPOINT_FILE);
    // The Host authority lease protects replacement of stale endpoint metadata.
    await rm(path, { force: true });
    if (process.platform === "win32") await createWindowsBridgeAclPort().createSecureTokenFile(path, contents);
    else await writeFile(path, contents, { encoding: "utf8", flag: "wx", mode: 0o600 });
  } catch (error) {
    clearInterval(idleTimer);
    for (const peer of peers) peer.close();
    await closeServer(server);
    throw error;
  }
  let closed = false;
  return { async close() {
    if (closed) return;
    closed = true;
    stopping = true;
    clearInterval(idleTimer);
    for (const peer of peers) peer.close();
    await closeServer(server);
    await host.close();
    const path = join(stateDirectory, ENDPOINT_FILE);
    const current = await readFile(path, "utf8").catch(() => "");
    if (current === JSON.stringify({ endpoint, token })) await rm(path, { force: true });
  } };
}

export async function connectRemoteEndpoint(stateDirectory: string, observe = false, attachment?: RemoteAttachment, networkChannel = false): Promise<RemotePeer> {
  let data: EndpointFile;
  try { data = JSON.parse(await readFile(join(stateDirectory, ENDPOINT_FILE), "utf8")) as EndpointFile; }
  catch (error) { if (!observe && (error as NodeJS.ErrnoException).code === "ENOENT") throw new RemoteConnectionError("host-unavailable", desktopText("远端 Host 已停止或端点不存在；请手动重新连接，自动恢复不会重启任务", "Remote Host has stopped or its endpoint is missing; please reconnect manually (auto-recovery will not restart tasks)")); throw error; }
  if (typeof data.endpoint !== "string" || typeof data.token !== "string") throw new Error("Invalid remote Host endpoint file");
  const socket = await new Promise<Socket>((resolve, reject) => {
    const connection = connect(data.endpoint);
    const timer = setTimeout(() => { connection.destroy(); reject(new Error("Remote Host connection timed out")); }, 5_000);
    connection.once("connect", () => { clearTimeout(timer); resolve(connection); });
    connection.once("error", error => {
      clearTimeout(timer);
      reject(!observe && ["ENOENT", "ECONNREFUSED"].includes((error as NodeJS.ErrnoException).code ?? "") ? new RemoteConnectionError("host-unavailable", desktopText("远端 Host 已停止；请手动重新连接，自动恢复不会重启任务", "Remote Host has stopped; please reconnect manually (auto-recovery will not restart tasks)")) : error);
    });
  });
  const peer = new RemotePeer(socket, socket);
  try { await peer.request("hello", { token: data.token, observe, ...(attachment ? { attachment } : {}), ...(networkChannel ? { networkChannel: true } : {}) }); return peer; }
  catch (error) { peer.close(); throw error; }
}

function listen(server: Server, endpoint: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(endpoint, () => { server.off("error", reject); resolve(); });
  });
}
function closeServer(server: Server): Promise<void> { return new Promise(resolve => server.close(() => resolve())); }
