import { randomBytes } from "node:crypto";
import { lookup } from "node:dns";
import { createServer, request, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import { request as secureRequest } from "node:https";
import type { TcpNetConnectOpts } from "node:net";
import type { Duplex } from "node:stream";
import { desktopText } from "../desktop-language-shared.js";
import { loopbackName } from "./gateway-catalog.js";
import type { GatewayUpstream } from "./gateway-projection.js";
import type { ModelDestination } from "./network-stream.js";
import type { GatewayBinding } from "./provisioning.js";
import type { GatewayFailure } from "./shared.js";

const limits = { receive: 300_000, connect: 15_000, firstByte: 15 * 60_000, idle: 180_000 };
type Timings = typeof limits;
type Route = { binding: GatewayBinding; upstream: GatewayUpstream; revision: number };
interface ActiveRequest {
  route: Route;
  controller: AbortController;
  timer: NodeJS.Timeout;
  received: boolean;
}

const localLookup: NonNullable<TcpNetConnectOpts["lookup"]> = (name, options, callback) => {
  lookup(name, { all: true, order: "ipv4first" }, (error, addresses) => {
    const allowed = addresses?.filter(row => loopbackName(row.address)) ?? [];
    if (error || !allowed.length) {
      callback(error ?? new Error("No loopback address"), "", 0);
      return;
    }
    callback(null, options.all ? allowed : allowed[0]!.address, allowed[0]!.family);
  });
};

function allowed(binding: GatewayBinding, method: string, path: string): boolean {
  const base = binding.basePath === "/" ? "" : binding.basePath;
  if (!path.startsWith(base + "/") || /[?#\\]|%(?:2e|2f|5c|25|00)|\.\./iu.test(path)) return false;
  const relative = path.slice(base.length);
  if (method === "GET" && (relative === "/models" || (!base.endsWith("/v1") && relative === "/v1/models"))) return true;
  if (binding.api === "openai-completions") return method === "POST" && relative === "/chat/completions";
  if (binding.api !== "openai-responses") return false;
  // OMP's native compact helper adds /v1 to a custom prefix when it is missing.
  if (method === "POST")
    return (
      relative === "/responses" ||
      relative === "/responses/compact" ||
      (!base.endsWith("/v1") && relative === "/v1/responses/compact")
    );
  return method === "GET" && relative !== "/responses/compact" && /^\/responses\/[A-Za-z0-9_-]{1,256}$/u.test(relative);
}

const requestHeaders = [
  "accept",
  "content-type",
  "content-length",
  "content-encoding",
  "accept-encoding",
  "openai-beta",
];
const responseHeaders = [
  "content-type",
  "content-length",
  "content-encoding",
  "cache-control",
  "retry-after",
  "x-request-id",
];
function pick(headers: IncomingHttpHeaders, names: string[]) {
  const connection = headers.connection?.toLowerCase().split(/\s*,\s*/u);
  return Object.fromEntries(
    names.filter(key => headers[key] !== undefined && !connection?.includes(key)).map(key => [key, headers[key]!]),
  );
}

function httpFailure(status: number): GatewayFailure | undefined {
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 429) return "rate-limit";
  if (status >= 300) return "upstream";
  return undefined;
}

/** Per-attachment HTTP parser. No listening socket, no generic tunnel or outbound retry. */
export class GatewayForwarder {
  readonly #routes = new Map<string, Route>();
  readonly #active = new Map<Duplex, ActiveRequest>();
  readonly #server;
  readonly #timeouts: Timings;

  constructor(
    private readonly report: (providerId: string, error?: GatewayFailure) => void,
    timeouts: Partial<Timings> = {},
  ) {
    this.#timeouts = { ...limits, ...timeouts };
    this.#server = createServer(
      {
        headersTimeout: Math.min(30_000, this.#timeouts.receive),
        requestTimeout: this.#timeouts.receive,
      },
      (req, res) => void this.#forward(req, res),
    );
    this.#server.maxRequestsPerSocket = 1;
    this.#server.on("connect", (_req, socket) => socket.destroy());
    this.#server.on("upgrade", (_req, socket) => socket.destroy());
    this.#server.on("clientError", (_error, socket) => socket.destroy());
  }

  replace(hosts: ReadonlyMap<string, GatewayUpstream>, revision: number): GatewayBinding[] {
    this.#routes.clear();
    for (const [socket, { route }] of this.#active) if (!hosts.has(route.binding.gatewayHost)) socket.destroy();
    for (const [gatewayHost, upstream] of hosts) {
      const routeId = randomBytes(24).toString("base64url");
      const binding = {
        routeId,
        gatewayHost,
        providerId: upstream.providerId,
        api: upstream.api,
        basePath: upstream.url.pathname,
      };
      this.#routes.set(routeId, { binding, upstream, revision });
    }
    return [...this.#routes.values()].map(route => route.binding);
  }

  revoke(providers?: ReadonlySet<string>): void {
    for (const [id, route] of this.#routes)
      if (!providers || providers.has(route.binding.providerId)) this.#routes.delete(id);
    for (const [socket, { route }] of this.#active)
      if (!providers || providers.has(route.binding.providerId)) socket.destroy();
  }

  accept(destination: ModelDestination, stream: Duplex): void {
    const route = this.#routes.get(destination.routeId);
    if (!route || destination.revision !== route.revision)
      throw new Error(desktopText("模型网关授权已失效", "Model gateway access has expired"));
    const controller = new AbortController();
    const receiveTimeout = setTimeout(() => {
      this.report(route.binding.providerId, "timeout");
      stream.destroy();
    }, this.#timeouts.receive);
    const entry = { route, controller, received: false, timer: receiveTimeout };
    this.#active.set(stream, entry);
    stream.once("close", () => {
      this.#active.delete(stream);
      clearTimeout(entry.timer);
      controller.abort();
    });
    this.#server.emit("connection", stream);
  }

  async #forward(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const stream = req.socket;
    const entry = this.#active.get(stream);
    if (!entry || entry.received) {
      stream.destroy();
      return;
    }
    entry.received = true;
    const { route, controller } = entry;
    const { binding, upstream } = route;
    const { signal } = controller;
    res.shouldKeepAlive = false;
    req.on("error", () => stream.destroy());
    res.on("error", () => stream.destroy());
    if (
      this.#routes.get(binding.routeId) !== route ||
      req.headers.host !== binding.gatewayHost ||
      !allowed(binding, req.method!, req.url!)
    ) {
      res.writeHead(403).end();
      return;
    }
    let done = false,
      dispatched = false;
    const fail = (error: GatewayFailure, status = 502) => {
      if (done || signal.aborted || stream.destroyed) return;
      done = true;
      this.report(
        binding.providerId,
        res.headersSent || (dispatched && error === "unreachable") ? "interrupted" : error,
      );
      controller.abort();
      if (res.headersSent) res.destroy();
      else res.writeHead(status).end();
    };
    const timeout = (duration: number) => {
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => fail("timeout", 504), duration);
    };
    const { url } = upstream;
    let auth: Record<string, string>;
    try {
      auth = await upstream.headers(signal);
    } catch {
      fail("credentials");
      return;
    }
    if (signal.aborted || stream.destroyed || done) return;
    if (this.#routes.get(binding.routeId) !== route) {
      res.writeHead(403).end();
      return;
    }

    const secure = url.protocol === "https:";
    const send = secure ? secureRequest : request;
    try {
      const outgoing = send(
        {
          hostname: url.hostname.replace(/^\[|\]$/gu, ""),
          port: url.port || (secure ? 443 : 80),
          path: req.url,
          method: req.method,
          agent: false,
          lookup: localLookup,
          signal,
          headers: { ...pick(req.headers, requestHeaders), ...auth },
        },
        response => {
          clearTimeout(entry.timer);
          const status = response.statusCode ?? 502;
          res.writeHead(status, pick(response.headers, responseHeaders));
          timeout(this.#timeouts.firstByte);
          response.on("data", () => timeout(this.#timeouts.idle));
          response.on("error", () => fail("interrupted"));
          response.once("end", () => {
            if (done || signal.aborted) return;
            done = true;
            clearTimeout(entry.timer);
            this.report(binding.providerId, httpFailure(status));
          });
          response.pipe(res);
        },
      );
      const connectTimer = setTimeout(() => fail("timeout", 504), this.#timeouts.connect);
      outgoing.once("socket", socket => {
        socket.once(secure ? "secureConnect" : "connect", () => clearTimeout(connectTimer));
      });
      outgoing.once("close", () => clearTimeout(connectTimer));
      outgoing.once("error", () => fail("unreachable"));
      outgoing.once("finish", () => {
        dispatched = true;
        if (!done && !res.headersSent) timeout(this.#timeouts.firstByte);
      });
      req.pipe(outgoing);
    } catch {
      fail("credentials");
    }
  }
}
