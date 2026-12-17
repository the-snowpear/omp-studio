import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { parse } from "yaml";
import { brokerCredentials, type CredentialRelay } from "../src/remote/credential-relay.js";
import { GatewayDecisions } from "../src/remote/gateway-decisions.js";
import { projectModels } from "../src/remote/gateway-projection.js";
import { LocalCredentialVault } from "../src/remote/local-vault.js";
import { RemoteProvisioner, type GatewayBinding } from "../src/remote/provisioning.js";

async function testEndpoint(relay: CredentialRelay) {
  await new Promise<void>(resolve => relay.http.listen(0, "127.0.0.1", resolve));
  const port = (relay.http.address() as AddressInfo).port;
  return { url: "http://127.0.0.1:" + port, token: relay.token };
}

test("model provisioning preserves unrelated remote settings and never persists OAuth refresh tokens", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-provisioning-"));
  const previousUrl = process.env.OMP_AUTH_BROKER_URL, previousToken = process.env.OMP_AUTH_BROKER_TOKEN;
  try {
    await mkdir(join(root, "agent")); await writeFile(join(root, "agent", "config.yml"), "locale: zh\nmodelRoles:\n  default: old/model\n");
    const provisioning = new RemoteProvisioner(root, { brokerUrl:"http://127.0.0.1:12345", replaceGateways() {} }, async () => "not-needed");
    await provisioning.apply({ modelsYml: "providers:\n  custom:\n    apiKey: fixture-api-key\n", settings: { modelRoles: { default: "custom/new" } }, brokerToken: "temporary-broker-token" });
    const config = await readFile(join(root, "agent", "config.yml"), "utf8");
    assert.match(config, /locale: zh/); assert.match(config, /custom\/new/); assert.doesNotMatch(config, /refresh/);
    assert.match(await readFile(join(root, "agent", "models.yml"), "utf8"), /fixture-api-key/);
  } finally { if (previousUrl === undefined) delete process.env.OMP_AUTH_BROKER_URL; else process.env.OMP_AUTH_BROKER_URL = previousUrl; if (previousToken === undefined) delete process.env.OMP_AUTH_BROKER_TOKEN; else process.env.OMP_AUTH_BROKER_TOKEN = previousToken; await rm(root, { recursive: true, force: true }); }
});
test("the local credential relay filters MCP secrets and refreshes OAuth at the local vault", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-vault-relay-")); let refreshes = 0;
  const server = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/v1/healthz") res.end('{"ok":true}');
    else if (req.url === "/v1/snapshot") res.end(JSON.stringify({ generation: 1, credentials: [{ id: 1, provider: "anthropic", credential: { type: "oauth", access: "access", refresh: "__remote__" } }, { id: 2, provider: "mcp:private", credential: { access: "mcp-secret" } }] }));
    else { refreshes++; res.end('{"entry":{"provider":"anthropic","credential":{"access":"new-access","refresh":"__remote__"}}}'); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const brokerFile = join(root, "broker.json"); await writeFile(brokerFile, JSON.stringify({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: "local-only-secret" }));
  const vault = new LocalCredentialVault({ agentDirectory: () => root, brokerFile: async () => brokerFile, runtimeExecutable: async () => { throw new Error("must use the live Runtime's vault"); } });
  const relay = vault.createRelay();
  relay.replace(new Set());
  try {
    const endpoint = await testEndpoint(relay), headers = { Authorization: `Bearer ${endpoint.token}` };
    const snapshot = await (await fetch(`${endpoint.url}/v1/snapshot`, { headers })).text();
    assert.match(snapshot, /anthropic/); assert.doesNotMatch(snapshot, /mcp-secret|mcp:private|local-only-secret/);
    const refresh = await fetch(`${endpoint.url}/v1/credential/1/refresh`, { method: "POST", headers });
    assert.equal(refresh.status, 200); assert.match(await refresh.text(), /new-access/); assert.equal(refreshes, 1);
    assert.equal((await fetch(`${endpoint.url}/v1/credential/2/refresh`, { method: "POST", headers })).status, 403);
    assert.equal((await fetch(`${endpoint.url}/v1/credential`, { method: "POST", headers })).status, 403);
  } finally { relay.close(); vault.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(root, { recursive: true, force: true }); }
});

for (const modelsYml of ["providers: {}\n", ""]) test(`local credential snapshots copy API keys with ${modelsYml ? "configured" : "empty"} models while keeping OAuth refresh tokens at home`, async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-vault-snapshot-"));
  const server = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/v1/healthz") res.end('{"ok":true}');
    else if (req.url === "/v1/snapshot") res.end(JSON.stringify({ credentials: [
      { id: 1, provider: "openai", credential: { type: "api_key", key: "local-api-key" } },
      { id: 2, provider: "anthropic", credential: { type: "oauth", access: "short-lived", refresh: "must-stay-local" } },
      { id: 3, provider: "mcp:private", credential: { type: "api_key", key: "mcp-secret" } },
    ] }));
    else res.writeHead(404).end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const brokerFile = join(root, "broker.json");
  await writeFile(brokerFile, JSON.stringify({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: "local-only-secret" }));
  await writeFile(join(root, "models.yml"), modelsYml);
  const vault = new LocalCredentialVault({ agentDirectory: () => root, brokerFile: async () => brokerFile, runtimeExecutable: async () => { throw new Error("must use the running local Runtime"); } });
  try {
    const source = await vault.readSource();
    const plan = await new GatewayDecisions(join(root, "access.json")).resolve({ id:"ssh", name:"dev", host:"dev" }, "target", source);
    const snapshot = await projectModels(source, plan, vault);
    const models = parse(snapshot.modelsYml) as { providers: Record<string, { apiKey?: string }> };
    assert.equal(models.providers.openai?.apiKey, "local-api-key");
    assert.equal(models.providers.anthropic?.apiKey, undefined);
    assert.equal(models.providers["mcp:private"], undefined);
    assert.doesNotMatch(snapshot.modelsYml, /must-stay-local|mcp-secret/);
  } finally { vault.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(root, { recursive: true, force: true }); }
});

test("revision fencing separates in-memory routing, broker-only renewals and resident configuration refresh", async t => {
  const root = await mkdtemp(join(tmpdir(),"gateway-refresh-"));
  const originalUrl = process.env.OMP_AUTH_BROKER_URL, originalToken = process.env.OMP_AUTH_BROKER_TOKEN;
  t.after(async () => {
    if (originalUrl === undefined) delete process.env.OMP_AUTH_BROKER_URL; else process.env.OMP_AUTH_BROKER_URL = originalUrl;
    if (originalToken === undefined) delete process.env.OMP_AUTH_BROKER_TOKEN; else process.env.OMP_AUTH_BROKER_TOKEN = originalToken;
    await rm(root,{recursive:true,force:true});
  });
  let updates = 0, active: readonly GatewayBinding[] = [];
  const proxy = { brokerUrl:"http://localhost:1111", replaceGateways(rows:readonly GatewayBinding[]) { active = rows; } };
  const service = new RemoteProvisioner(root,proxy,async () => { updates++; return "applied"; });
  const gatewayHost = "probe-scope.gateway.omp.invalid";
  const first = { revision:1, configDigest:"v1", owner:"ownerA", brokerToken:"opaque-one",
    modelsYml:JSON.stringify({providers:{probe:{baseUrl:"http://" + gatewayHost + "/v1",auth:"none"}}}),
    settings:{thinking:"high"},bindings:[{providerId:"probe",gatewayHost,api:"openai-responses",basePath:"/v1",routeId:"route-one"}] };
  assert.deepEqual(await service.apply(first),{applied:true,revision:1,configWritten:true,brokerUpdated:true,runtimeRefresh:"applied"});
  const models = join(root,"agent","models.yml"), config = join(root,"agent","config.yml");
  const fixed = new Date(100000000);
  for (const file of [models,config]) await utimes(file,fixed,fixed);
  const next = { ...first, revision:2, bindings:first.bindings.map(row => ({...row,routeId:"route-two"})) };
  assert.deepEqual(await service.apply(next),{applied:true,revision:2,configWritten:false,brokerUpdated:false,runtimeRefresh:"not-needed"});
  assert.equal(active[0]?.routeId,"route-two");
  assert.equal((await service.apply(first)).applied,false);
  assert.equal(active[0]?.routeId,"route-two");
  for (const file of [models,config]) assert.equal((await stat(file)).mtimeMs,fixed.getTime());
  const token = {...next,revision:3,brokerToken:"opaque-two"};
  proxy.brokerUrl = "http://localhost:2222";
  assert.deepEqual(await service.apply(token),{applied:true,revision:3,configWritten:false,brokerUpdated:true,runtimeRefresh:"not-needed"});
  assert.equal((await stat(models)).mtimeMs,fixed.getTime());
  assert.equal(parse(await readFile(config,"utf8")).auth.broker.token,"opaque-two");
  assert.equal(process.env.OMP_AUTH_BROKER_URL,proxy.brokerUrl);
  assert.equal(updates,1);
  service.detach();
  assert.equal(active.length,0);
  assert.equal((await service.apply({...token,revision:1})).configWritten,false);
  assert.equal((await service.apply({...token,revision:2,configDigest:"v2",settings:{disabledProviders:["probe"]},bindings:[],modelsYml:"providers: {}"})).runtimeRefresh,"applied");
  assert.equal(active.length,0);
  assert.equal(updates,2);
  assert.doesNotMatch(await readFile(join(root,"model-access.json"),"utf8"),/route-one|route-two|opaque-/);
  // A blocked atomic rename must not keep the last route live.
  await mkdir(models + ".studio-tmp");
  await assert.rejects(service.apply({...first,revision:3}));
  assert.equal(active.length,0);
  assert.equal(parse(await readFile(join(root,"model-access.json"),"utf8")).updating,true);
});

test("isolated broker views filter provider keys, usage, disabled rows and refresh IDs even across live revocation", async t => {
  const root = await mkdtemp(join(tmpdir(),"gateway-grants-"));
  const entries = ["visible","private","mcp:hidden"].map((provider,index) =>
    ({id:index+1,provider,credential:{type:"api_key",key:provider+"-secret"}}));
  let refreshes = 0;
  const server = createServer((req,res) => {
    res.setHeader("content-type","application/json");
    if (req.url?.endsWith("/refresh")) {
      refreshes++;
      res.end(JSON.stringify({entry:entries[Number(req.url.split("/")[3])-1]}));
    } else res.end(JSON.stringify({credentials:entries,reports:entries,entries,disabled:entries}));
  });
  await new Promise<void>(resolve => server.listen(0,"127.0.0.1",resolve));
  const broker = join(root,"broker.json");
  await writeFile(broker,JSON.stringify({url:"http://127.0.0.1:"+(server.address() as AddressInfo).port,token:"local-token"}));
  const vault = new LocalCredentialVault({agentDirectory:() => root,brokerFile:async () => broker,runtimeExecutable:async () => ""});
  const viewA = vault.createRelay(), viewB = vault.createRelay();
  t.after(async () => {
    viewA.close(); viewB.close(); vault.close(); server.closeAllConnections(); server.close();
    await rm(root,{recursive:true,force:true});
  });
  viewA.replace(new Set(["private"]));
  viewB.replace(new Set(["visible"]));
  const a = await testEndpoint(viewA), b = await testEndpoint(viewB);
  const call = (endpoint:typeof a,path:string,token = endpoint.token) => fetch(endpoint.url + path,
    {method:path.endsWith("refresh")?"POST":"GET",headers:{authorization:"Bearer "+token}});
  for (const path of ["/v1/snapshot","/v1/usage","/v1/usage/history","/v1/credentials/disabled"]) {
    const text = await (await call(a,path)).text();
    assert.doesNotMatch(text,/private|mcp:|local-token/);
    assert.match(text,/visible-secret/);
    assert.doesNotMatch(await (await call(b,path)).text(),/visible|mcp:/);
  }
  assert.equal((await call(a,"/v1/snapshot",b.token)).status,401);
  assert.equal((await call(a,"/v1/credential/2/refresh")).status,403);
  assert.equal((await call(b,"/v1/credential/2/refresh")).status,200);
  viewB.replace(new Set(["private","visible"]));
  assert.equal((await call(b,"/v1/credential/2/refresh")).status,403);
  assert.equal(refreshes,1);
});

test("an unreadable broker snapshot cannot leak credential material in the attachment error", async t => {
  const server = createServer((_req, res) => res.end('synthetic-bearer-secret is not JSON'));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  await assert.rejects(brokerCredentials({url, token: "private-token"}), (error: Error) => {
    assert.doesNotMatch(error.message, /synthetic|secret|private-token/);
    return true;
  });
});
