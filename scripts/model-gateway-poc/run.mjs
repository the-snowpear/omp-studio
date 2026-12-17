// Isolated hardware-free experiment. Build desktop first. No user profile or real provider is used.
import { spawn } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { duplexPair, PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { RemotePeer } from "../../apps/desktop/dist/src/remote/wire.js";
import { NetworkStreams } from "../../apps/desktop/dist/src/remote/network-stream.js";
import { RemoteNetworkProxy } from "../../apps/desktop/dist/src/remote/network-proxy.js";

const cwd = await mkdtemp(join(tmpdir(), "omp-gateway-"));
const servers = [];
const metrics = { A: [], B: [], target: [], override: 0, denied: 0, ws: 0, cancelled: 0, stale: 0 };
const names = { A: "magpie-scope-a.gateway.omp.invalid", B: "magpie-scope-b.gateway.omp.invalid" };
const ips = { A: "127.73.1.1", B: "127.73.1.2", target: "127.73.1.3" };
let owner = "A";
async function listen(server, host = "127.0.0.1", port = 0) {
  servers.push(server);
  server.listen(port, host);
  await once(server, "listening");
  return "http://" + host + ":" + server.address().port;
}
const model = side => createServer(async (req, res) => {
  for await (const _ of req) { /* consume request like an inference server */ }
  metrics[side].push(req.method + " " + req.url);
  if (req.url === "/v1/responses" && req.headers["x-cancel"]) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write("data: first\n\n");
    res.once("close", () => metrics.cancelled++);
    return;
  }
  if (req.url === "/v1/responses") {
    res.writeHead(200, { "content-type": "text/event-stream" });
    const item = { id: "fc_01", type: "function_call", call_id: "call_1", name: "weather", arguments: "" };
    const response = { id: "resp_1", model: "probe", status: "completed", output: [{ ...item, arguments: "{}" }],
      usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3 } };
    for (const entry of [
      { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
      { type: "response.output_item.added", output_index: 0, item },
      { type: "response.function_call_arguments.delta", output_index: 0, item_id: item.id, delta: "{}" },
      { type: "response.output_item.done", output_index: 0, item: response.output[0] },
      { type: "response.completed", response },
    ]) {
      res.write("event: " + entry.type + "\ndata: " + JSON.stringify(entry) + "\n\n");
      await delay(4);
    }
    res.end();
    return;
  }
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ side, data: [{ id: "dynamic" }, { id: "override" }], status: "completed" }));
});

const a = new PassThrough(), b = new PassThrough();
const remote = new RemotePeer(a, b), host = new RemotePeer(b, a);
const streams = new NetworkStreams(remote);
const proxy = new RemoteNetworkProxy(async () => { throw new Error("unexpected external request"); });
let active = new Set();
const relay = createServer((req, res) => {
  const side = owner;
  if (!side || req.headers.host !== names[side]) return res.writeHead(403).end();
  if (Object.values(req.headers).some(x => String(x).includes("stale-"))) metrics.stale++;
  const upstream = request({ host: ips[side], port: 3425, agent: false, method: req.method, path: req.url,
    headers: { authorization: "Bearer synthetic", ...(req.headers["x-cancel"] && { "x-cancel": "1" }) } },
  result => { res.writeHead(result.statusCode, result.headers); result.pipe(res); });
  res.on("close", () => upstream.destroy());
  upstream.on("error", () => res.destroy());
  req.pipe(upstream);
});
new NetworkStreams(host, async ({ host }) => {
  if (!owner || host !== names[owner]) { metrics.denied++; throw new Error("retired"); }
  const [client, server] = duplexPair();
  active.add(server);
  server.once("close", () => { active.delete(server); client.destroy(); });
  client.once("close", () => server.destroy());
  // The production implementation can hand the ByteStream directly to this parser.
  server.setTimeout = server.setNoDelay = server.setKeepAlive = () => server;
  relay.emit("connection", server);
  return client;
});
try {
  for (const [side, ip] of Object.entries(ips)) await listen(model(side), ip, 3425);
  const trap = await listen(createServer((_, res) => { metrics.override++; res.writeHead(403).end(); }));
  const control = await listen(createServer((req, res) => {
    const op = req.url.slice(1);
    if (["A", "B", "off"].includes(op)) {
      owner = op === "off" ? "" : op;
      for (const socket of active) socket.destroy();
    }
    res.end(JSON.stringify(metrics));
  }));
  proxy.attach(streams);
  proxy.configure("local-only");
  await proxy.start();
  const open = proxy.open.bind(proxy);
  proxy.open = destination => {
    if (destination.port !== 80) metrics.ws++;
    return open(destination);
  };
  await writeFile(join(cwd, ".env"), "PI_PROXY_MAGPIE=" + trap + "\nno_proxy=.gateway.omp.invalid\n");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|PATHEXT|SystemRoot|ComSpec|TEMP|TMP|TMPDIR|BUN_.*CACHE.*)$/i.test(key)));
  Object.assign(env, {
    HOME: cwd, USERPROFILE: cwd, APPDATA: cwd, LOCALAPPDATA: cwd, OMP_AGENT_DIR: cwd, PI_CODING_AGENT_DIR: cwd,
    OMP_POC_VENDOR: resolve(process.env.OMP_POC_VENDOR ?? "omp-patch/vendor/oh-my-pi"), POC_CONTROL: control,
    POC_TARGET: "http://" + ips.target + ":3425/v1", POC_TRAP: trap, PI_PROXY_MAGPIE: trap,
    no_proxy: "*", PI_PROXY: proxy.proxyUrl, POC_A: "http://" + names.A + "/v1", POC_B: "http://" + names.B + "/v1",
  });
  for (const key of Object.keys(env)) if (/^PI_PROXY_|^no_proxy$/i.test(key)) delete env[key];
  env.NO_PROXY = "127.0.0.1,localhost,::1";
  const child = spawn("bun", ["--no-env-file", join(import.meta.dirname, "runtime.mjs")], {
    cwd, env, windowsHide: true, stdio: "inherit", timeout: 120_000,
  });
  const [status] = await once(child, "exit");
  assert.equal(status, 0);
  assert.equal(relay.listening, false);
  console.log("requests", JSON.stringify(metrics));
} finally {
  remote.close(); host.close();
  await proxy.close();
  for (const server of servers) { server.closeAllConnections(); server.close(); }
  await rm(cwd, { recursive: true, force: true });
}

