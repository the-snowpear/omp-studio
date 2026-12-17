import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { desktopText } from "../desktop-language-shared.js";

export interface BrokerEndpoint {
  url: string;
  token: string;
}
interface BrokerRow {
  id: number;
  provider: string;
  credential: { type: string; key?: string };
}
const readable = new Set(["/v1/healthz", "/v1/snapshot", "/v1/usage", "/v1/usage/history", "/v1/credentials/disabled"]);
const maxReportBytes = 1_048_576;

export async function brokerCredentials(endpoint: BrokerEndpoint, cancellation?: AbortSignal) {
  const deadline = AbortSignal.timeout(10_000);
  const signal = cancellation ? AbortSignal.any([deadline, cancellation]) : deadline;
  try {
    const result = await fetch(endpoint.url + "/v1/snapshot", {
      headers: { authorization: "Bearer " + endpoint.token },
      redirect: "error",
      signal,
    });
    if (!result.ok) {
      await result.body?.cancel();
      throw new Error("Broker unavailable");
    }
    const body = (await result.json()) as { credentials?: BrokerRow[] };
    return body.credentials ?? [];
  } catch {
    // Transport and JSON parser errors can contain credential or endpoint fragments.
    cancellation?.throwIfAborted();
    throw new Error(desktopText("无法读取本机模型凭证", "Unable to read local model credentials"));
  }
}

/** A different relay and token for each control attachment. No credential writes or MCP access. */
export class CredentialRelay {
  readonly token = randomBytes(32).toString("base64url");
  readonly http = createServer((request, response) => {
    response.shouldKeepAlive = false;
    void this.#serve(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(502);
      response.end(desktopText("凭据服务不可用", "Credential service unavailable"));
    });
  });
  #blocked: ReadonlySet<string> | undefined;
  #closed = false;
  constructor(private readonly source: () => Promise<BrokerEndpoint>) {}

  replace(blocked: ReadonlySet<string>): void {
    this.#blocked = blocked;
  }

  pause(): void {
    this.#blocked = undefined;
  }

  block(ids: readonly string[]): void {
    if (this.#blocked) this.#blocked = new Set([...this.#blocked, ...ids]);
  }

  allowed(provider: string): boolean {
    return !!this.#blocked && !this.#closed && !provider.startsWith("mcp:") && !this.#blocked.has(provider);
  }

  close(): void {
    this.#closed = true;
    this.#blocked = undefined;
    this.http.closeAllConnections();
    this.http.close();
  }

  async #serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.headers.authorization !== "Bearer " + this.token) {
      res.writeHead(401).end();
      return;
    }
    const { pathname, search, searchParams } = new URL(req.url!, "http://broker");
    if (pathname === "/v1/snapshot/stream") {
      res.writeHead(404).end();
      return;
    }
    const refresh = /^\/v1\/credential\/(\d+)\/refresh$/u.exec(pathname);
    const usage = pathname === "/v1/usage/observed";
    if (
      !(req.method === "GET" && readable.has(pathname)) &&
      !(req.method === "POST" && (refresh || usage || pathname === "/v1/usage/stale"))
    ) {
      res.writeHead(403).end();
      return;
    }
    if (searchParams.getAll("provider").some(id => !this.allowed(id))) {
      res.writeHead(403).end();
      return;
    }

    const controller = new AbortController();
    res.once("close", () => controller.abort());
    const signal = controller.signal;
    const native = await this.source();
    let principal: string | undefined;
    if (refresh) {
      const rows = await brokerCredentials(native, signal);
      principal = rows.find(row => row.id === Number(refresh[1]))?.provider;
      if (!principal || !this.allowed(principal)) {
        res.writeHead(403).end();
        return;
      }
    }
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of req) {
      length += chunk.length;
      if (length > maxReportBytes) {
        res.writeHead(413).end();
        return;
      }
      chunks.push(chunk);
    }
    let body = Buffer.concat(chunks).toString("utf8");
    if (usage && body) {
      const report = JSON.parse(body) as { entries: BrokerRow[] };
      report.entries = report.entries.filter(row => this.allowed(row.provider));
      body = JSON.stringify(report);
    }
    if (!this.#blocked || (principal && !this.allowed(principal))) {
      res.writeHead(403).end();
      return;
    }
    const result = await fetch(native.url + pathname + search, {
      method: req.method!,
      headers: { Authorization: "Bearer " + native.token, "Content-Type": "application/json" },
      signal,
      redirect: "error",
      ...(body && { body }),
    });
    if (!result.ok) {
      await result.body?.cancel();
      res.writeHead(result.status).end();
      return;
    }
    const data = (await result.json()) as Record<string, BrokerRow[]> & { entry?: BrokerRow };
    for (const key of ["credentials", "reports", "entries", "disabled"])
      if (Array.isArray(data[key])) data[key] = data[key].filter(row => this.allowed(row.provider));
    if (principal && (data.entry?.provider !== principal || !this.allowed(principal))) {
      res.writeHead(403).end();
      return;
    }
    res.writeHead(result.status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
  }
}
