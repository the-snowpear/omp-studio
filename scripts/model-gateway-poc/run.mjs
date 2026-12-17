// Isolated hardware-free experiment. Build desktop first. No user profile or real provider is used.
import { spawn } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { RemotePeer } from "../../apps/desktop/dist/src/remote/wire.js";
import { NetworkStreams } from "../../apps/desktop/dist/src/remote/network-stream.js";
import { configureRemoteProxy } from "../../apps/desktop/dist/src/remote/host.js";
import { GatewayForwarder } from "../../apps/desktop/dist/src/remote/gateway-forwarder.js";
import { RemoteNetworkProxy, connectTcp } from "../../apps/desktop/dist/src/remote/network-proxy.js";

const cwd = await mkdtemp(join(tmpdir(), "omp-gateway-"));
const servers = [];
const metrics = { A: [], B: [], target: [], override: 0, cancelled: 0, stale: 0 };
const names = { A: "magpie-scope-a.gateway.omp.invalid", B: "magpie-scope-b.gateway.omp.invalid" };
const ips = { A: "127.73.1.1", B: "127.73.1.2", target: "127.73.1.3" };
let owner = "A";
let fault = 0;
async function listen(server, host = "127.0.0.1", port = 0) {
  servers.push(server);
  server.listen(port, host);
  await once(server, "listening");
  return "http://" + host + ":" + server.address().port;
}
const model = side =>
  createServer(async (req, res) => {
    for await (const _ of req) {
      /* consume request like an inference server */
    }
    metrics[side].push(req.method + " " + req.url);
    if (Object.values(req.headers).some(x => String(x).includes("stale-"))) metrics.stale++;
    if (fault && req.url === "/v1/responses") {
      res.writeHead(fault, {
        "content-type": "application/json",
        ...(fault === 307 && { location: "http://" + ips.target + ":3425/v1/responses" }),
      });
      fault = 0; // allow OMP's own retry, if any, to complete
      res.end(JSON.stringify({ error: { message: "synthetic failure", code: "probe" } }));
      return;
    }
    if (req.url === "/v1/chat/completions") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const chunk = (delta, finish_reason) =>
        "data: " +
        JSON.stringify({
          id: "c1",
          object: "chat.completion.chunk",
          model: "probe",
          choices: [{ index: 0, delta, finish_reason }],
        }) +
        "\n\n";
      res.end(chunk({ role: "assistant", content: "fixture" }, null) + chunk({}, "stop") + "data: [DONE]\n\n");
      return;
    }
    if (req.url === "/v1/responses" && req.headers["content-type"] === "application/cancel") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: first\n\n");
      res.once("close", () => metrics.cancelled++);
      return;
    }
    if (req.url === "/v1/responses") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const item = { id: "fc_01", type: "function_call", call_id: "call_1", name: "weather", arguments: "" };
      const response = {
        id: "resp_1",
        model: "probe",
        status: "completed",
        output: [{ ...item, arguments: "{}" }],
        usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3 },
      };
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
    if (req.url === "/v1/responses/resp_1") {
      res.end(
        JSON.stringify({
          side,
          id: "resp_1",
          status: "completed",
          output: [{ type: "message", content: [{ type: "output_text", text: "recovered" }] }],
        }),
      );
      return;
    }
    if (req.url === "/v1/responses/compact") {
      res.end(JSON.stringify({ side, output: [{ type: "compaction", encrypted_content: "opaque-history" }] }));
      return;
    }
    res.end(JSON.stringify({ side, data: [{ id: "dynamic" }, { id: "override" }], status: "completed" }));
  });

const a = new PassThrough(),
  b = new PassThrough();
const remote = new RemotePeer(a, b),
  host = new RemotePeer(b, a);
const streams = new NetworkStreams(remote);
const proxy = new RemoteNetworkProxy(async (host, port) => {
  // Bun's standard HTTP proxy can handle 127/8 aliases outside the explicit NO_PROXY list.
  if (host !== ips.target || port !== 3425) throw new Error("unexpected external request");
  return connectTcp(host, port);
});
const relay = new GatewayForwarder(() => {});
new NetworkStreams(host, async (destination, stream) => relay.accept(destination, stream));
let revision = 0;
function replace(api = "openai-responses") {
  const hosts = new Map();
  if (owner)
    hosts.set(names[owner], {
      providerId: "magpie",
      api,
      url: new URL("http://" + ips[owner] + ":3425/v1"),
      headers: async () => ({ authorization: "Bearer synthetic" }),
    });
  proxy.replaceGateways(relay.replace(hosts, ++revision), revision);
}
try {
  for (const [side, ip] of Object.entries(ips)) await listen(model(side), ip, 3425);
  const trap = await listen(
    createServer((_, res) => {
      metrics.override++;
      res.writeHead(403).end();
    }),
  );
  const control = await listen(
    createServer((req, res) => {
      const op = req.url.slice(1);
      if (op.startsWith("fault-")) fault = Number(op.slice(6));
      if (op === "chat") replace("openai-completions");
      if (["A", "B", "off"].includes(op)) {
        owner = op === "off" ? "" : op;
        replace();
      }
      res.end(JSON.stringify(metrics));
    }),
  );
  proxy.attach(streams);
  proxy.configure("local-only");
  await proxy.start();
  replace();
  await writeFile(
    join(cwd, ".env"),
    "PI_PROXY=" + trap + "\nPI_PROXY_MAGPIE=" + trap + "\nno_proxy=.gateway.omp.invalid\n",
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(PATH|PATHEXT|SystemRoot|ComSpec|TEMP|TMP|TMPDIR|BUN_.*CACHE.*)$/i.test(key),
    ),
  );
  Object.assign(env, {
    HOME: cwd,
    USERPROFILE: cwd,
    APPDATA: cwd,
    LOCALAPPDATA: cwd,
    OMP_AGENT_DIR: cwd,
    PI_CODING_AGENT_DIR: cwd,
    OMP_POC_VENDOR: resolve(process.env.OMP_POC_VENDOR ?? "omp-patch/vendor/oh-my-pi"),
    POC_CONTROL: control,
    POC_TARGET: "http://" + ips.target + ":3425/v1",
    POC_TRAP: trap,
    PI_PROXY_MAGPIE: trap,
    no_proxy: "*",
    PI_PROXY: proxy.modelProxyUrl,
    POC_A: "http://" + names.A + "/v1",
    POC_B: "http://" + names.B + "/v1",
  });
  configureRemoteProxy(env, proxy);
  const child = spawn("bun", ["--no-env-file", join(import.meta.dirname, "runtime.mjs")], {
    cwd,
    env,
    windowsHide: true,
    stdio: "inherit",
    timeout: 120_000,
  });
  const [status] = await once(child, "exit");
  assert.equal(status, 0);
  assert.equal(metrics.stale, 0);
  console.log("requests", JSON.stringify(metrics));
} finally {
  relay.revoke();
  remote.close();
  host.close();
  await proxy.close();
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  await rm(cwd, { recursive: true, force: true });
}
