import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { parse, stringify } from "yaml";
import { connectRemoteServices } from "../src/remote/connected-services.js";
import type { RemoteHost } from "../src/remote/host.js";
import { LocalCredentialVault } from "../src/remote/local-vault.js";
import { RemoteConnectionManager } from "../src/remote/manager.js";
import { RemoteNetworkProxy } from "../src/remote/network-proxy.js";
import { RemoteProvisioner, type ProvisioningReceipt, type RemoteProvisioning } from "../src/remote/provisioning.js";
import { connectRemoteEndpoint, serveRemoteHost, type RemoteHello } from "../src/remote/server.js";
import { SshRemoteTransport } from "../src/remote/transport.js";
import type { GatewayChoice } from "../src/remote/shared.js";
import type { RemotePeer } from "../src/remote/wire.js";

function catalog(proxyUrl: string, base: string) {
  const url = new URL(proxyUrl);
  const key = Buffer.from(url.username + ":" + url.password).toString("base64");
  return new Promise<number>((resolve, reject) => {
    const req = request(
      {
        hostname: url.hostname,
        port: url.port,
        method: "GET",
        path: base + "/models",
        agent: false,
        headers: { "proxy-authorization": "Basic " + key, host: new URL(base).host },
      },
      response => {
        response.resume();
        response.once("end", () => resolve(response.statusCode!));
      },
    );
    req.once("error", reject);
    req.end();
  });
}

test(
  "authenticated control + network peers isolate takeover, reconnect, live credentials and persistent target identity",
  { timeout: 30000 },
  async t => {
    const root = await mkdtemp(join(tmpdir(), "gateway-session-"));
    const state = join(root, "state"),
      targetModels = join(state, "agent", "models.yml");
    const before = { url: process.env.OMP_AUTH_BROKER_URL, token: process.env.OMP_AUTH_BROKER_TOKEN };
    const calls: string[] = [];
    const origin = createServer((req, res) => {
      calls.push(req.headers.authorization!);
      res.writeHead(200, { "content-type": "application/json" }).end('{"data":[]}');
    });
    let brokerDown = false;
    const broker = createServer((req, res) => {
      if (brokerDown && req.url === "/v1/snapshot") {
        res.writeHead(503).end();
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(
        req.url === "/v1/snapshot"
          ? JSON.stringify({
              credentials: [
                { id: 1, provider: "magpie", credential: { type: "api_key", key: "secret-native" } },
                { id: 2, provider: "unrelated", credential: { type: "api_key", key: "ordinary" } },
              ],
            })
          : "{}",
      );
    });
    const peers: RemotePeer[] = [],
      managers: RemoteConnectionManager[] = [],
      vaults: LocalCredentialVault[] = [];
    const network = new RemoteNetworkProxy();
    const provisioning = new RemoteProvisioner(state, network, async () => "applied");
    const receipts: ProvisioningReceipt[] = [];
    const bootstraps: string[] = [];
    const host = {
      network,
      close: async () => {},
      detachModels: () => provisioning.detach(),
      async provision(input: RemoteProvisioning) {
        const receipt = await provisioning.apply(input);
        receipts.push(receipt);
        return receipt;
      },
      composition: {
        facade: { hasPendingCommands: false },
        isBusy: () => false,
        transport: {
          query: async () => ({}),
          subscribe: () => () => {},
          bootstrap: async () => {
            bootstraps.push(await readFile(targetModels, "utf8"));
            return {};
          },
        },
      },
    } as unknown as RemoteHost;
    let service: Awaited<ReturnType<typeof serveRemoteHost>> | undefined;
    t.after(async () => {
      for (const manager of managers) await manager.close();
      for (const peer of peers) peer.close();
      for (const vault of vaults) vault.close();
      await service?.close();
      await network.close();
      for (const server of [broker, origin]) {
        server.closeAllConnections();
        server.close();
      }
      if (before.url === undefined) delete process.env.OMP_AUTH_BROKER_URL;
      else process.env.OMP_AUTH_BROKER_URL = before.url;
      if (before.token === undefined) delete process.env.OMP_AUTH_BROKER_TOKEN;
      else process.env.OMP_AUTH_BROKER_TOKEN = before.token;
      await rm(root, { recursive: true, force: true });
    });
    origin.listen(3425, "127.73.3.1");
    await once(origin, "listening");
    broker.listen(0, "127.0.0.1");
    await once(broker, "listening");
    await network.start();
    await mkdir(join(state, "agent"), { recursive: true });
    await writeFile(
      targetModels,
      "providers: { magpie: { baseUrl: 'http://127.73.3.1:3425/v1', apiKey: legacy-secret } }",
    );
    service = await serveRemoteHost(host, state);
    const remoteId = await readFile(join(state, "target-id"), "utf8");

    async function desktop(machine: string) {
      const home = join(root, machine);
      await mkdir(home);
      const brokerFile = join(home, "broker.json");
      await writeFile(
        brokerFile,
        JSON.stringify({ url: "http://127.0.0.1:" + (broker.address() as AddressInfo).port, token: "local-only" }),
      );
      const configure = (key: string) =>
        writeFile(
          join(home, "models.yml"),
          stringify({
            providers: {
              magpie: {
                baseUrl: "http://127.73.3.1:3425/v1",
                api: "openai-responses",
                apiKey: key,
                models: [{ id: "same-id", contextWindow: 16000, preferWebsockets: true }],
              },
            },
          }),
        );
      await configure(machine + "-secret");
      const vault = new LocalCredentialVault({
        agentDirectory: () => home,
        brokerFile: async () => brokerFile,
        runtimeExecutable: async () => "",
      });
      vaults.push(vault);
      const profilePath = join(home, "profiles.json");
      await writeFile(
        profilePath,
        JSON.stringify([
          { id: "same", host: "test", name: "dev", platform: process.platform, networkMode: "remote-only" },
        ]),
      );
      const manager: RemoteConnectionManager = new RemoteConnectionManager(
        profilePath,
        home,
        {
          probeRemote: async () => ({
            platform: process.platform as "linux" | "win32" | "darwin",
            arch: process.arch,
            home,
            node: "node",
            version: "24",
            root: home,
          }),
          deployRemote: async () => ({ entry: "unused", state }),
          attachRemote: async (_p, _env, _i, _s, _a, attachment, channel) => {
            const peer = await connectRemoteEndpoint(state, false, attachment, channel);
            peers.push(peer);
            const transport = new SshRemoteTransport(peer, () => {}, !channel);
            transport.hello = await peer.request<RemoteHello>("hello");
            assert(transport.hello.capabilities?.includes("modelGateway.v1"));
            assert.equal(transport.hello.remoteTargetId, remoteId);
            return transport;
          },
          createPasswordAuthentication: async () => {
            throw new Error("not used");
          },
        },
        home,
        undefined,
        {
          readModels: () => vault.readSource(),
          connected: (id, live, signal, report) =>
            connectRemoteServices(manager, id, live, signal, report, vault, async () => "DIRECT"),
        },
      );
      managers.push(manager);
      const choose = async (choice: GatewayChoice) => {
        const { version } = await manager.gatewayCandidates("same");
        return manager.gatewayDecide("same", { version, decisions: [{ providerId: "magpie", choice }] });
      };
      return { manager, configure, choose };
    }

    const a = await desktop("alpha"),
      b = await desktop("bravo");
    await a.manager.connect("same");
    assert.doesNotMatch(bootstraps[0]!, /3425|magpie|legacy-secret|secret-native/);
    assert.match(bootstraps[0]!, /unrelated/);
    assert((await a.manager.gatewayCandidates("same")).migration);
    await a.choose("on-host");
    const first = await readFile(targetModels, "utf8");
    const baseA = parse(first).providers.magpie.baseUrl;
    assert.doesNotMatch(first, /alpha-secret|legacy-secret|secret-native|3425/);
    assert.equal(await catalog(network.modelProxyUrl, baseA), 200);
    assert.equal(await catalog(network.proxyUrl, baseA), 403);
    const remoteConfig = parse(await readFile(join(state, "agent", "config.yml"), "utf8"));
    const endpoint = remoteConfig.auth.broker;
    const summary = await fetch(endpoint.url + "/v1/snapshot", {
      headers: { authorization: "Bearer " + endpoint.token },
    });
    assert.equal(summary.status, 200);
    assert.doesNotMatch(await summary.text(), /magpie|secret-native|local-only/);
    for (const version of ["19.4.3-studio.50", "19.5.0-studio.38", "19.8.2", "studio.39"]) {
      await assert.rejects(provisioning.access.launch(undefined, version), /Runtime/);
    }
    const launchA = await provisioning.access.launch(undefined, "19.5.0-studio.39");
    await provisioning.access.remember("retained", launchA.OMP_STUDIO_MODEL_OWNER);
    const mtime = (await stat(targetModels)).mtimeMs;
    const count = receipts.length;
    await a.configure("rotated-secret");
    for (let attempt = 0; attempt < 100 && receipts.length === count; attempt++) await delay(50);
    assert(receipts.length > count);
    assert.equal(receipts.at(-1)?.configWritten, false);
    assert.equal(receipts.at(-1)?.brokerUpdated, false);
    assert.equal((await stat(targetModels)).mtimeMs, mtime);
    assert.equal(await catalog(network.modelProxyUrl, baseA), 200);
    await a.manager.disconnect("same");
    await delay(30);
    assert.equal(await catalog(network.modelProxyUrl, baseA), 403);
    await a.manager.connect("same");
    assert.equal((await stat(targetModels)).mtimeMs, mtime);
    assert.equal(receipts.at(-1)?.brokerUpdated, true);
    const renewed = parse(await readFile(join(state, "agent", "config.yml"), "utf8")).auth.broker;
    assert.notEqual(renewed.token, endpoint.token);
    const readBroker = (token: string) =>
      fetch(renewed.url + "/v1/snapshot", { headers: { authorization: "Bearer " + token } });
    assert.equal((await readBroker(endpoint.token)).status, 401);
    const currentView = await readBroker(renewed.token);
    assert.equal(currentView.status, 200);
    assert.doesNotMatch(await currentView.text(), /magpie|secret-native|local-only/);
    assert.equal(receipts.at(-1)?.runtimeRefresh, "not-needed");
    await a.manager.disconnect("same");
    await delay(30);
    await b.manager.connect("same");
    assert.equal((await b.manager.gatewayCandidates("same")).candidates[0]?.state, "pending");
    await b.choose("on-host");
    const baseB = parse(await readFile(targetModels, "utf8")).providers.magpie.baseUrl;
    assert.notEqual(baseB, baseA);
    assert.equal(
      (await provisioning.access.launch("retained", "19.8.2-studio.1")).OMP_STUDIO_MODEL_OWNER,
      launchA.OMP_STUDIO_MODEL_OWNER,
    );
    assert.notEqual(
      (await provisioning.access.launch(undefined, "19.8.2-studio.1")).OMP_STUDIO_MODEL_OWNER,
      launchA.OMP_STUDIO_MODEL_OWNER,
    );
    assert.equal(await catalog(network.modelProxyUrl, baseA), 403);
    assert.equal(await catalog(network.modelProxyUrl, baseB), 200);
    await b.choose("disabled");
    assert.equal(await catalog(network.modelProxyUrl, baseB), 403);
    assert.doesNotMatch(await readFile(targetModels, "utf8"), /magpie|secret/);
    assert.deepEqual(calls, ["Bearer alpha-secret", "Bearer rotated-secret", "Bearer bravo-secret"]);
    // Explicit direct access may provision a key. A concurrent failure of the local
    // credential source must not prevent removing that key and blocking the held model.
    await b.choose("on-target");
    assert.match(await readFile(targetModels, "utf8"), /bravo-secret/);
    brokerDown = true;
    await assert.rejects(b.choose("disabled"));
    const protectedModels = await readFile(targetModels, "utf8");
    assert.doesNotMatch(protectedModels, /bravo-secret|secret-native|magpie|3425/);
    assert.match(protectedModels, /ordinary/);
    assert.deepEqual(JSON.parse(await readFile(provisioning.access.path, "utf8")).disabled, ["magpie"]);
    const failedStatus = (await b.manager.list()).statuses[0]?.gateway?.[0];
    assert.equal(failedStatus?.choice, "disabled");
    assert.equal(failedStatus?.error, "sync");
    brokerDown = false;
    await b.manager.disconnect("same");
    await a.choose("disabled");
    await service.close();
    service = await serveRemoteHost(host, state);
    assert.equal(await readFile(join(state, "target-id"), "utf8"), remoteId);
    await a.manager.connect("same");
    assert.equal((await a.manager.gatewayCandidates("same")).candidates[0]?.state, "disabled");
  },
);
