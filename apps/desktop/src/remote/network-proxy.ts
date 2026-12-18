import { Agent, createServer, request, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import { connect, isIP, type Socket, type TcpNetConnectOpts } from "node:net";
import { randomBytes } from "node:crypto";
import type { Duplex } from "node:stream";
import type { GatewayBinding } from "./provisioning.js";
import type { NetworkStreams, NetworkDestination, ModelDestination } from "./network-stream.js";
import type { RemoteNetworkMode } from "./shared.js";
import { desktopText } from "../desktop-language-shared.js";

export function connectTcp(host: string, port: number, timeoutMs = 10_000, lookup?: TcpNetConnectOpts["lookup"]): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port, ...(lookup ? { lookup } : {}) });
    const timeout = setTimeout(() => { socket.destroy(); reject(Object.assign(new Error(desktopText("连接目标超时", "Connection to target timed out")), { code: "ETIMEDOUT" })); }, timeoutMs);
    socket.once("connect", () => { clearTimeout(timeout); socket.off("error", reject); resolve(socket); });
    socket.once("error", error => { clearTimeout(timeout); reject(error); });
  });
}
export function remotePrivateHost(host: string): boolean {
  const bracketless = host.trim().replace(/^\[|\]$/gu, "").toLowerCase();
  const zone = bracketless.indexOf("%");
  const name = (zone >= 0 ? bracketless.slice(0, zone) : bracketless).replace(/\.$/u, "");
  if (
    !name || gatewayHost(name) ||
    name === "localhost" ||
    name.endsWith(".localhost") ||
    name.endsWith(".local") ||
    /^(?:0\.|127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|192\.0\.0\.|198\.1[89]\.|(?:22[4-9]|23\d|24\d|25[0-5])\.)/u.test(name)
  ) {
    return true;
  }
  if (isIP(name) !== 6) return false;
  let address: string;
  try {
    address = new URL(`http://[${name}]`).hostname.slice(1, -1);
  } catch {
    return true;
  }
  if (address === "::" || address === "::1" || /^(?:fc|fd|fe[89ab]|ff|64:ff9b:)/u.test(address)) return true;
  const v4Tail = /^(?:::ffff:|::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/u.exec(address);
  if (v4Tail) {
    const high = Number.parseInt(v4Tail[1]!, 16);
    const low = Number.parseInt(v4Tail[2]!, 16);
    return remotePrivateHost(`${high >>> 8}.${high & 255}.${low >>> 8}.${low & 255}`);
  }
  return false;
}
function gatewayHost(host: string): boolean {
  return /(?:^|\.)gateway\.omp\.invalid\.?$/iu.test(host);
}
function proxyAuth(password: string) {
  return "Basic " + Buffer.from("omp-studio:" + password).toString("base64");
}
export class RemoteNetworkProxy {
  private channel: NetworkStreams | undefined;
  private mode: RemoteNetworkMode = "remote-first";
  private readonly localHosts = new Set<string>();
  private readonly sockets = new Set<Duplex>();
  private readonly server: Server;
  private readonly broker: Server;
  private readonly proxyPassword = randomBytes(32).toString("base64url");
  private readonly proxyAuthorization = proxyAuth(this.proxyPassword);
  private readonly modelPassword = randomBytes(32).toString("base64url");
  private readonly modelAuthorization = proxyAuth(this.modelPassword);
  private readonly gateways = new Map<string, ModelDestination>();
  private readonly activeModels = new Map<ServerResponse, string>();
  modelProxyUrl = "";
  proxyUrl = "";
  brokerUrl = "";
  report: (route: "remote" | "local") => void = () => {};
  constructor(readonly dialRemote = connectTcp) {
    this.server = createServer((req, res) => {
      if (!this.authorized(req)) { res.writeHead(407, { "Proxy-Authenticate": "Basic realm=\"OMP Studio\"" }); res.end(); return; }
      void this.http(req, res);
    });
    this.server.on("connect", (req, socket, head) => {
      let socketClosed = false;
      const onEarlyError = () => { socketClosed = true; socket.destroy(); };
      socket.on("error", onEarlyError);
      socket.once("close", () => { socketClosed = true; });
      if (!this.authorized(req)) {
        if (!socket.destroyed) socket.end("HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"OMP Studio\"\r\nConnection: close\r\n\r\n");
        return;
      }
      void (async () => {
        const url = new URL(`http://${req.url}`);
        if (gatewayHost(url.hostname)) { socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); return; }
        const upstream = await this.open({ host: url.hostname.replace(/^\[|\]$/gu, ""), port: Number(url.port || 443) });
        if (socketClosed || socket.destroyed) { upstream.destroy(); return; }
        socket.off("error", onEarlyError);
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n"); if (head.length) upstream.write(head);
        this.pipe(socket, upstream);
      })().catch(() => { if (!socket.destroyed) socket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n"); });
    });
    this.broker = createServer((req, res) => { void this.http(req, res, true); });
  }
  async start(): Promise<void> {
    const listen = (server: Server) => new Promise<string>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(`http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`); }); });
    const proxy = new URL(await listen(this.server));
    proxy.username = "omp-studio"; proxy.password = this.proxyPassword;
    this.proxyUrl = proxy.href.replace(/\/$/u, "");
    proxy.password = this.modelPassword;
    this.modelProxyUrl = proxy.href.replace(/\/$/u, "");
    this.brokerUrl = await listen(this.broker);
  }
  private authorized(req: IncomingMessage): boolean {
    const auth = req.headers["proxy-authorization"];
    return auth === this.proxyAuthorization || auth === this.modelAuthorization;
  }

  attach(channel: NetworkStreams): void {
    this.detach();
    this.channel = channel;
    channel.peer.onClose(() => { if (this.channel === channel) this.detach(); });
  }

  detach(): void {
    this.replaceGateways([], 0);
    const previous = this.channel;
    this.channel = undefined;
    previous?.peer.close();
    this.report = () => {};
  }

  replaceGateways(bindings: readonly GatewayBinding[], revision: number): void {
    this.gateways.clear();
    for (const { gatewayHost, routeId } of bindings)
      this.gateways.set(gatewayHost, { service: "model-gateway", routeId, revision });
    for (const [response, host] of this.activeModels) if (!this.gateways.has(host)) response.destroy();
  }
  configure(mode: RemoteNetworkMode): void { this.mode = mode; this.localHosts.clear(); }
  reset(): void { this.localHosts.clear(); }
  async open(destination: NetworkDestination): Promise<Duplex> {
    if (destination.service) return this.local(destination);
    if (gatewayHost(destination.host)) throw new Error("Reserved model gateway destination");
    const privateHost = remotePrivateHost(destination.host);
    const key = `${destination.host}:${destination.port}`;
    if (!privateHost && (this.mode === "local-only" || this.localHosts.has(key))) return this.local(destination);
    try { const stream = await this.dialRemote(destination.host, destination.port); this.report("remote"); return stream; }
    catch (error) {
      if (privateHost || this.mode === "remote-only") throw error;
      const code = (error as NodeJS.ErrnoException).code;
      if (!["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ETIMEDOUT", "ENETUNREACH", "EHOSTUNREACH", "ECONNRESET"].includes(code ?? "")) throw error;
      const stream = await this.local(destination); this.localHosts.add(key); return stream;
    }
  }
  private async local(destination: NetworkDestination, signal?: AbortSignal): Promise<Duplex> {
    if (!this.channel) throw new Error(desktopText("远端无法联网，本机联网通道尚未连接", "Remote host has no network access and the local network channel is not connected"));
    const stream = await this.channel.open(destination, signal); if (!destination.service) this.report("local"); return stream;
  }
  private pipe(a: Duplex, b: Duplex): void {
    this.sockets.add(a); this.sockets.add(b);
    a.on("error", () => b.destroy()); b.on("error", () => a.destroy());
    a.on("close", () => { this.sockets.delete(a); b.destroy(); }); b.on("close", () => { this.sockets.delete(b); a.destroy(); });
    a.pipe(b).pipe(a);
  }
  private async http(req: IncomingMessage, res: ServerResponse, broker = false): Promise<void> {
    let stream: Duplex | undefined;
    let upstream: ReturnType<typeof request> | undefined;
    const controller = new AbortController();
    const release = () => {
      this.activeModels.delete(res);
      controller.abort();
      upstream?.destroy();
      stream?.destroy();
    };
    req.once("error", release);
    res.once("close", release);
    let model = false;
    try {
      const url = new URL(req.url!, broker ? "http://broker" : undefined);
      const headers = { ...req.headers };
      delete headers["proxy-authorization"];
      delete headers["proxy-connection"];
      model = !broker && gatewayHost(url.hostname);
      if (model) {
        const route = this.gateways.get(url.hostname);
        const raw = req.url!.slice(req.url!.indexOf("/", req.url!.indexOf("://") + 3));
        if (!route || req.headers["proxy-authorization"] !== this.modelAuthorization ||
            url.protocol !== "http:" || url.port || url.username || url.password || raw !== url.pathname) {
          res.writeHead(403).end();
          return;
        }
        headers.host = url.hostname;
        this.activeModels.set(res, url.hostname);
        stream = await this.local(route, controller.signal);
      } else {
        stream = await this.open(broker ? { host: "broker", port: 80, service: "broker" }
          : { host: url.hostname, port: Number(url.port || 80) });
      }
      if (controller.signal.aborted) { stream.destroy(); return; }
      // A dedicated Agent is required here: `agent: false` bypasses `createConnection`
      // and would let Node resolve/connect to the model host on the remote machine.
      const agent = new Agent({ keepAlive: false });
      agent.createConnection = () => {
        const socket = stream as Socket & { setNoDelay(): Socket; setKeepAlive(): Socket; ref(): Socket; unref(): Socket };
        socket.setNoDelay ??= () => socket;
        socket.setKeepAlive ??= () => socket;
        socket.ref ??= () => socket;
        socket.unref ??= () => socket;
        return socket;
      };
      upstream = request({ host: url.hostname, port: Number(url.port || 80), method: req.method, path: url.pathname + url.search, headers, agent }, response => {
        response.once("error", () => res.destroy());
        res.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(res);
      });
      upstream.once("close", () => agent.destroy());
      upstream.once("error", () => {
        if (res.headersSent) { res.destroy(); return; }
        res.writeHead(502).end(desktopText("联网请求失败，未自动重发", "Network request failed. No retry was attempted."));
      });
      req.pipe(upstream);
    } catch {
      stream?.destroy();
      if (res.headersSent) { res.destroy(); return; }
      res.writeHead(502).end(model ? desktopText("本机模型网关不可用", "Local model gateway unavailable")
        : desktopText("远端及本机网络出口均不可用", "Neither remote nor local network egress is available"));
    }
  }
  async close(): Promise<void> {
    this.detach(); for (const socket of this.sockets) socket.destroy();
    await Promise.all([this.server, this.broker].map(server => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); })));
  }
}
