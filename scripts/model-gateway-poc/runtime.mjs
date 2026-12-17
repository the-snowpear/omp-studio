// Bun imports the pinned OMP sources. No project config, production broker or paid inference.
import assert from "node:assert/strict";
import { join } from "node:path";
import { stat } from "node:fs/promises";
const env = process.env;
const load = file => import(join(env.OMP_POC_VENDOR, "packages", file + ".ts"));
let policy = { owner:"B", mode:"on-host", baseUrl:env.POC_B };
const nativeFetch = globalThis.fetch;
const control = op => nativeFetch(env.POC_CONTROL + "/" + op).then(r => r.json());
const urlOf = input => new URL(input instanceof Request ? input.url : input);
const isolatedFetch = (input, init) => {
  const url = urlOf(input);
  if (!url.hostname.endsWith(".gateway.omp.invalid") && url.origin !== new URL(env.POC_TARGET).origin)
    return Promise.resolve(new Response("Not a fixture", { status:404 }));
  return nativeFetch(input, init);
};
globalThis.fetch = isolatedFetch;
await load("utils/src/env");
const { installGlobalProxyFetch, getProxyForProvider } = await load("ai/src/utils/proxy");
installGlobalProxyFetch();
const { transportFetch } = await load("ai/src/utils/transport-fetch");
if (env.POC_CHILD) {
  // Same final dispatch rule in a separately launched Bun process.
  const row = {provider:"magpie", api:"openai-responses", id:"dynamic", baseUrl:env.POC_B};
  const response = await transportFetch(row, securedFetch("B"))(row.baseUrl + "/models", {proxy:env.POC_TRAP});
  assert.equal((await response.json()).side,"B");
  process.exit(0);
}
const { AuthStorage } = await load("ai/src/auth-storage");
const { RemoteAuthCredentialStore } = await load("ai/src/auth-broker/remote-store");
const { ModelRegistry, kNoAuth } = await load("coding-agent/src/config/model-registry");
const { Settings } = await load("coding-agent/src/config/settings");
const { Agent } = await load("agent/src/agent");
const { AgentSession } = await load("coding-agent/src/session/agent-session");
const { SessionManager } = await load("coding-agent/src/session/session-manager");
const { PromptScheduler } = await load("coding-agent/src/session/scheduled-prompts");
const { StudioModelRosterService } = await load("coding-agent/src/studio/services/model-roster-service");
const { resolveResponsesWebSocketPreference } = await load("catalog/src/compat/responses-websocket");
const { streamSimple } = await load("ai/src/stream");
let file = join(process.cwd(), "models.yml");
const config = async (baseUrl, contextWindow = 16000) => {
  await Bun.sleep(12);
  await Bun.write(file, JSON.stringify({
    providers: baseUrl ? { magpie: { api: "openai-responses", baseUrl, auth: "none",
      models: [{ id: "probe", contextWindow, maxTokens: 2048, preferWebsockets: false }],
      modelOverrides: { override: { preferWebsockets: false } }, discovery: { type: "openai-models-list" } } } : {},
  }));
};
function broker(include) {
  const initialSnapshot = { generation:1, generatedAt:Date.now(), serverNowMs:Date.now(),
    refresher: { enabled:false, intervalMs:0, skewMs:0, nextSweepInMs:0 },
    credentials: include ? [{ id:1, provider:"magpie", credential:{ type:"api_key", key:"stale-broker" }, identityKey:null, rotatesInMs:null }] : [] };
  return new AuthStorage(new RemoteAuthCredentialStore({ initialSnapshot, backgroundIdleMs:0, streamSnapshots:false,
    client:{ async fetchSnapshot() { return { status:304, generation:1 }; } } }), { copilotBillingProbe:false });
}
function setup(auth, label) {
  const settings = Settings.isolated({ "retry.enabled": false, "compaction.enabled": false });
  const registry = new ModelRegistry(auth, file, { settings, fetch:globalThis.fetch, cacheDbPath:join(process.cwd(), label + ".db") });
  function session(model, agentId) {
    return new AgentSession({
      agent: new Agent({ initialState: { model, systemPrompt:["Probe"], tools:[], messages:[] } }),
      settings, sessionManager:SessionManager.inMemory(process.cwd()), modelRegistry:registry,
      toolRegistry:new Map(), rebindModelAfterDiscovery:true, agentId,
    });
  }
  return { registry, session, settings };
}
await config(env.POC_A);
const auth = await AuthStorage.create(":memory:", { copilotBillingProbe:false });
await auth.credentials.set("magpie", { type:"api_key", key:"stale-local" });
const oldBroker = broker(true);
await oldBroker.credentials.reload();
const stale = setup(auth, "local");
const old = setup(oldBroker, "broker");
const m = stale.registry.find("magpie", "probe");
assert(m);
const leaked = [];
for (const [label, fixture] of [["local", stale], ["broker", old]]) {
  if ((await fixture.registry.getApiKey(m)) === "stale-" + label) leaked.push(label);
}
const send = transportFetch(m, isolatedFetch);
const baseline = [];
for (const init of [{}, { proxy:env.POC_TRAP }]) baseline.push((await send(env.POC_A + "/models", init)).status);
console.log("P0-1 control", { dotenvOverride:getProxyForProvider("magpie") === env.POC_TRAP, leaked, baseline });
assert.equal((await (await isolatedFetch(m.baseUrl + "/models", {proxy:env.PI_PROXY})).json()).side, "A");
const original = stale.session(m);
await control("off"); await control("B");
await config(env.POC_B, 32000);
stale.registry.refreshInBackground("offline");
await stale.registry.awaitInitialBackgroundRefresh();
await Bun.sleep(120);
console.log("P0-2 control: post-discovery context change rebound to B", original.model.baseUrl === env.POC_B, original.model.contextWindow);
await original.dispose(); auth.close(); oldBroker.close();

// Experimental authorization at the last transport call, with ownership independent
// of the catalog's mutable provider/model pair. A remote request cannot supply this owner.

function securedFetch(owner) {
  return (input, init = {}) => {
    const url = urlOf(input);
    if (!url.hostname.endsWith(".gateway.omp.invalid") && url.origin !== new URL(env.POC_TARGET).origin)
      return isolatedFetch(input, init);
    if (policy.owner !== owner || policy.mode === "disabled" || !url.href.startsWith(policy.baseUrl + "/"))
      return Promise.reject(new Error("revoked"));
    const { unix, proxy, ...options } = init;
    if (policy.mode === "on-host") options.proxy = env.PI_PROXY;
    return isolatedFetch(input, options);
  };
}
const call = (model, owner, path = "/models", init) => transportFetch(model, securedFetch(owner))(model.baseUrl + path, init);
const retired = await isolatedFetch(env.POC_A + "/models", { proxy:env.PI_PROXY });
assert.equal(retired.ok, false);
globalThis.fetch = securedFetch("B");
const filtered = broker(false);
const current = setup(filtered, "filtered");
const selected = current.registry.find("magpie", "probe");
assert.equal(await current.registry.getApiKey(selected), kNoAuth);
assert.equal(await current.registry.getApiKeyForProvider("magpie"), kNoAuth);
const traps = (await control("metrics")).override;
await current.registry.refreshProvider("magpie", "online");
const child = Bun.spawn([process.execPath, "--no-env-file", import.meta.path, "--child"], {
  env: { ...env, POC_CHILD:"1" }, stdout:"inherit", stderr:"inherit",
});
assert.equal(await child.exited, 0);
for (const id of ["probe", "override", "dynamic"]) {
  const entry = current.registry.find("magpie", id);
  assert(entry, "missing " + id);
  console.log("P1-2", id, "ws preference", entry.preferWebsockets, "effective", resolveResponsesWebSocketPreference(entry));
  assert.equal(resolveResponsesWebSocketPreference(entry), false);
}
for (const init of [{}, { proxy:env.POC_TRAP }]) assert.equal((await (await call(selected, "B", "/models", init)).json()).side, "B");
const parent = current.session(selected);
const sub = current.session(selected, "worker");
const before = (await control("metrics")).B.length;
for (const row of [m, selected, parent.model, sub.model]) await assert.rejects(call(row, "A"), /revoked/);
assert.equal((await control("metrics")).B.length, before);
console.log("P0-2 denied old host, rebound selector and restored selector; B reached B");
const stream = streamSimple(selected, {
  messages:[{role:"user",content:"call weather",timestamp:Date.now()}],
}, { apiKey:kNoAuth, fetch:securedFetch("B"), maxRetries:0, signal:AbortSignal.timeout(8000) });
const result = await stream.result();
console.log("P1-1 real Responses result", result.stopReason, result.content.map(x => x.type));
assert.equal(result.content.some(x => x.type === "toolCall" && x.name === "weather"), true);
for (const [method, path] of [["GET", "/responses/resp_1"], ["POST", "/responses/compact"]])
  assert.equal((await (await call(selected, "B", path, {method})).json()).side, "B");
const abort = new AbortController();
const sse = await call(selected, "B", "/responses", {method:"POST",headers:{"x-cancel":"1"},signal:abort.signal});
const reader = sse.body.getReader();
assert.match(new TextDecoder().decode((await reader.read()).value), /first/);
abort.abort();
await reader.cancel().catch(() => {});
for (let i=0; i<80 && !(await control("metrics")).cancelled; i++) await Bun.sleep(20);
const counts = await control("metrics");
assert.equal(counts.cancelled, 1);
assert.equal(counts.stale, 0);
assert.equal(counts.ws, 0);
assert.equal(counts.override, traps);
assert.equal(counts.target.length, 0);
console.log("P0-1/P1-1 pass: discovery, explicit fetch, SSE tool, poll, compact, cancellation");
const stamp = (await stat(file)).mtimeMs;
const previous = parent.model;
await control("off"); await control("B");
assert.equal((await call(previous, "B")).ok, true);
assert.equal((await stat(file)).mtimeMs, stamp);
assert.equal(parent.model, previous);
console.log("P1-2 reattach kept address, mtime and model object");
await parent.dispose(); await sub.dispose(); filtered.close();

async function revoke(mode, baseUrl) {
  await Bun.write(join(process.cwd(), "config.yml"), "{}\n");
  file = join(process.cwd(),mode,"models.yml");
  await config(baseUrl);
  policy = { owner:"B", mode, baseUrl };
  const storage = broker(false);
  const runtime = setup(storage, mode);
  if (!runtime.registry.find("magpie", "probe")) await runtime.registry.refreshProvider("magpie", "online");
  const model = runtime.registry.find("magpie", "probe");
  assert(model, "missing direct model: " + runtime.registry.getError?.());
  const session = runtime.session(model);
  const child = runtime.session(model, "subagent");
  const roster = new StudioModelRosterService(session);
  let now = Date.now(), fire;
  const delivered = Promise.withResolvers();
  const scheduled = new PromptScheduler({ entries:() => [], persist:() => {},
    clock:{ now:() => now, setTimer:fn => {fire = fn; return () => { fire = undefined; };} },
    deliver:async () => { delivered.resolve(await probe(model)); return "done"; } });
  async function probe(row) {
    const before = await transportFetch(row, mode === "on-host" ? (url,init) => isolatedFetch(url,{...init, proxy:env.PI_PROXY}) : isolatedFetch)(row.baseUrl + "/models");
    await assert.rejects(call(row, "B"), /revoked/);
    return before.status;
  }
  scheduled.start(); scheduled.add("probe", now+2000);
  assert((await call(model, "B")).ok);
  policy.mode = "disabled";
  await control("off");
  await config(null);
  await Bun.write(join(process.cwd(), "config.yml"), "disabledProviders: [magpie]\n");
  await roster.refreshAll(session.sessionId);
  now += 3000; fire();
  const codes = [await probe(session.model), await probe(child.model), await delivered.promise];
  assert(codes.every(code => mode === "on-host" ? code >= 400 : code === 200));
  console.log("P0-3", mode, "after refresh only (session, subagent, scheduler)", codes, "dispatch guard blocked 3/3");
  scheduled.stop(); roster.dispose(); await child.dispose(); await session.dispose(); storage.close();
}
await revoke("on-host", env.POC_B);
await revoke("on-target", env.POC_TARGET);
process.exit(0);
