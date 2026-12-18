// Bun imports the pinned OMP sources. No project config, production broker or paid inference.
import assert from "node:assert/strict";
import { join } from "node:path";
import { stat, rename } from "node:fs/promises";
const env = process.env;
const load = file => import(join(env.OMP_POC_VENDOR, "packages", file + ".ts"));

const nativeFetch = globalThis.fetch;
const trapFetch = (url, init) => nativeFetch(url, { ...init, proxy: env.POC_TRAP });
let handshakes = 0,
  dispatches = 0;
globalThis.WebSocket = new Proxy(globalThis.WebSocket, {
  construct(target, args) {
    handshakes++;
    return Reflect.construct(target, args);
  },
});
const control = op => nativeFetch(env.POC_CONTROL + "/" + op).then(r => r.json());
const urlOf = input => new URL(input instanceof Request ? input.url : input);
const isolatedFetch = (input, init) => {
  const url = urlOf(input);
  if (url.hostname.endsWith(".gateway.omp.invalid") && url.pathname === "/v1/responses") dispatches++;
  if (!url.hostname.endsWith(".gateway.omp.invalid") && url.origin !== new URL(env.POC_TARGET).origin)
    return Promise.resolve(new Response("Not a fixture", { status: 404 }));
  return nativeFetch(input, init);
};
globalThis.fetch = isolatedFetch;
await load("utils/src/env");
const { installGlobalProxyFetch, getProxyForProvider } = await load("ai/src/utils/proxy");
installGlobalProxyFetch();
const { transportFetch } = await load("ai/src/utils/transport-fetch");
if (env.POC_CHILD) {
  // Real transport with a supplied fetch that would send to the trap.
  const row = { provider: "magpie", api: "openai-responses", id: "dynamic", baseUrl: env.POC_B };
  const response = await transportFetch(row, trapFetch)(row.baseUrl + "/models", { proxy: env.POC_TRAP });
  assert.equal((await response.json()).side, "B");
  process.exit(0);
}
const { AuthStorage } = await load("ai/src/auth-storage");
const { RemoteAuthCredentialStore } = await load("ai/src/auth-broker/remote-store");
const { ModelRegistry, kNoAuth } = await load("coding-agent/src/config/model-registry");
const { cfgExtendedContext } = await load("coding-agent/src/session/context-settings");
const { Settings } = await load("coding-agent/src/config/settings");
const { Agent } = await load("agent/src/agent");
const { AgentSession } = await load("coding-agent/src/session/agent-session");
const { SessionManager } = await load("coding-agent/src/session/session-manager");
const { PromptScheduler } = await load("coding-agent/src/session/scheduled-prompts");
const { StudioModelRosterService } = await load("coding-agent/src/studio/services/model-roster-service");
const { resolveResponsesWebSocketPreference } = await load("catalog/src/compat/responses-websocket");
const { pollOpenAIResponsesResultForCompletion } = await load("ai/src/providers/openai-responses");
const { requestOpenAiRemoteCompaction } = await load("agent/src/compaction/openai");
const { streamSimple } = await load("ai/src/stream");
let file = join(process.cwd(), "models.yml");
const config = async (baseUrl, contextWindow = 16000) => {
  await Bun.sleep(12);
  await Bun.write(
    file,
    JSON.stringify({
      providers: baseUrl
        ? {
            magpie: {
              api: "openai-responses",
              baseUrl,
              auth: "none",
              models: [
                { id: "probe", contextWindow, maxTokens: 2048, preferWebsockets: false },
                { id: "alternate", baseUrl: "http://alternate.gateway.omp.invalid/v1", preferWebsockets: false },
              ],
              modelOverrides: {
                override: { baseUrl: "http://override.gateway.omp.invalid/v1", preferWebsockets: false },
              },
              discovery: { type: "openai-models-list" },
            },
          }
        : {},
    }),
  );
};
function broker(include) {
  const initialSnapshot = {
    generation: 1,
    generatedAt: Date.now(),
    serverNowMs: Date.now(),
    refresher: { enabled: false, intervalMs: 0, skewMs: 0, nextSweepInMs: 0 },
    credentials: include
      ? [
          {
            id: 1,
            provider: "magpie",
            credential: { type: "api_key", key: "stale-broker" },
            identityKey: null,
            rotatesInMs: null,
          },
        ]
      : [],
  };
  return new AuthStorage(
    new RemoteAuthCredentialStore({
      initialSnapshot,
      backgroundIdleMs: 0,
      streamSnapshots: false,
      client: {
        async fetchSnapshot() {
          return { status: 304, generation: 1 };
        },
      },
    }),
    { copilotBillingProbe: false },
  );
}
function setup(auth, label) {
  const settings = Settings.isolated({
    "retry.enabled": false,
    "compaction.enabled": false,
    modelRoles: { smol: "magpie/probe" },
  });
  const registry = new ModelRegistry(auth, file, {
    settings,
    fetch: globalThis.fetch,
    cacheDbPath: join(process.cwd(), label + ".db"),
  });
  function session(model, agentId, sessionManager = SessionManager.inMemory(process.cwd())) {
    return new AgentSession({
      agent: new Agent({ initialState: { model, systemPrompt: ["Probe"], tools: [], messages: [] } }),
      settings,
      sessionManager,
      modelRegistry: registry,
      toolRegistry: new Map(),
      rebindModelAfterDiscovery: true,
      agentId,
    });
  }
  return { registry, session, settings };
}
await config(env.POC_A);
const auth = await AuthStorage.create(":memory:", { copilotBillingProbe: false });
await auth.credentials.set("magpie", { type: "api_key", key: "stale-local" });
const oldBroker = broker(true);
await oldBroker.credentials.reload();
const stale = setup(auth, "local");
const old = setup(oldBroker, "broker");
const m = stale.registry.find("magpie", "probe");
assert(m);
const leaked = [];
for (const [label, fixture] of [
  ["local", stale],
  ["broker", old],
]) {
  if ((await fixture.registry.getApiKey(m)) === "stale-" + label) leaked.push(label);
}
const send = transportFetch(m, isolatedFetch);
const baseline = [];
for (const init of [{}, { proxy: env.POC_TRAP }]) baseline.push((await send(env.POC_A + "/models", init)).status);
assert.deepEqual(leaked, ["local", "broker"]);
assert.deepEqual(baseline, [403, 403]);
console.log("P0-1 control", { dotenvOverride: getProxyForProvider("magpie") === env.POC_TRAP, leaked, baseline });
assert.equal((await (await isolatedFetch(m.baseUrl + "/models", { proxy: env.PI_PROXY })).json()).side, "A");
const original = stale.session(m);
await control("off");
await control("B");
await config(env.POC_B, 32000);
stale.registry.refreshInBackground("offline");
await stale.registry.awaitInitialBackgroundRefresh();
await Bun.sleep(120);
assert.equal(original.model.baseUrl, env.POC_B);
console.log(
  "P0-2 control: post-discovery context change rebound to B",
  original.model.baseUrl === env.POC_B,
  original.model.contextWindow,
);

// Require the real worker guard for the protected half of the experiment.
const accessFile = join(process.cwd(), "model-access.json");
async function policy(owner, mode) {
  env.OMP_STUDIO_MODEL_ACCESS = accessFile;
  const access = {
    owner,
    hosted: mode === "on-host" ? ["magpie"] : [],
    direct: mode === "on-target" ? { magpie: [env.POC_TARGET] } : {},
    disabled: mode === "disabled" ? ["magpie"] : [],
  };
  await Bun.write(accessFile + ".tmp", JSON.stringify(access));
  await rename(accessFile + ".tmp", accessFile);
}
const call = (model, path = "/models", init) => transportFetch(model, isolatedFetch)(model.baseUrl + path, init);
const retired = await isolatedFetch(env.POC_A + "/models", { proxy: env.PI_PROXY });
assert.equal(retired.ok, false);
env.OMP_STUDIO_MODEL_OWNER = "A";
await policy("A", "on-host");
await config(env.POC_A, 16000);
const protectedAuth = broker(false);
const activeA = setup(protectedAuth, "active-A");
await activeA.registry.refresh("offline", { refreshCommandCredentials: true });
const retained = activeA.session(activeA.registry.find("magpie", "probe"));
const history = join(process.cwd(), "private-history");
const savedA = SessionManager.create(process.cwd(), history);
savedA.appendModelChange("magpie/probe", "default");
await control("A");
const questionA = { role: "user", content: "synthetic A history", timestamp: Date.now() };
const answerA = await streamSimple(
  retained.model,
  { messages: [questionA] },
  { apiKey: kNoAuth, fetch: trapFetch, signal: AbortSignal.timeout(8000) },
).result();
assert.equal(answerA.stopReason, "toolUse");
savedA.appendMessage(questionA);
savedA.appendMessage(answerA);
await savedA.flush();
const historyPath = savedA.getSessionFile();
await savedA.close();
assert((await stat(historyPath)).size > 0);
await control("off");
await control("B");
assert.equal(retained.model.baseUrl, env.POC_A);
await policy("B", "on-host");
await config(env.POC_B, 32000);
activeA.registry.refreshInBackground("offline");
await activeA.registry.awaitInitialBackgroundRefresh();
cfgExtendedContext.set(activeA.settings, true);
await Bun.sleep(100);
assert.equal(retained.model.baseUrl, env.POC_A);
assert.equal(activeA.registry.find("magpie", "probe"), undefined);
await retained.dispose();
protectedAuth.close();
const restored = broker(false);
const afterTakeover = setup(restored, "recovered");
assert.equal(afterTakeover.registry.find("magpie", "probe"), undefined);
const resumedA = afterTakeover.session(m, undefined, SessionManager.create(process.cwd(), history));
const beforeResume = (await control("metrics")).B.length;
await assert.rejects(resumedA.switchSession(historyPath), /Could not restore model magpie\/probe/);
assert.equal(resumedA.model.baseUrl, env.POC_A);
assert.equal((await control("metrics")).B.length, beforeResume);
await resumedA.dispose();
console.log("P0-2 file-backed switchSession rejected cross-owner selector without calling B");
async function refused(row) {
  const response = await call(row);
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error.code, "MODEL_ACCESS_REVOKED");
}
for (const row of [m, original.model]) await refused(row);
restored.close();
env.OMP_STUDIO_MODEL_OWNER = "B";
await policy("B", "on-host");
for (const storage of [auth, oldBroker]) {
  const held = setup(storage, "managed");
  assert.equal(await held.registry.getApiKey(m), kNoAuth);
  assert.equal(await held.registry.getApiKeyForProvider("magpie"), kNoAuth);
}
await original.dispose();
auth.close();
oldBroker.close();
const filtered = broker(false);
const current = setup(filtered, "filtered");
await current.registry.refresh("offline", { refreshCommandCredentials: true });
const selected = current.registry.find("magpie", "probe");
assert.equal(await current.registry.getApiKey(selected), kNoAuth);
assert.equal(await current.registry.getApiKeyForProvider("magpie"), kNoAuth);
const traps = (await control("metrics")).override;
await current.registry.refreshProvider("magpie", "online");
const child = Bun.spawn([process.execPath, "--no-env-file", import.meta.path, "--child"], {
  env: { ...env, POC_CHILD: "1" },
  stdout: "inherit",
  stderr: "inherit",
});
assert.equal(await child.exited, 0);
for (const id of ["probe", "override", "alternate", "dynamic"]) {
  const entry = current.registry.find("magpie", id);
  assert(entry, "missing " + id);
  console.log(
    "P1-2",
    id,
    "ws preference",
    entry.preferWebsockets,
    "effective",
    resolveResponsesWebSocketPreference(entry),
  );
  assert.equal(resolveResponsesWebSocketPreference(entry), false);
  if (id === "alternate" || id === "override") assert.equal(entry.baseUrl, "http://" + id + ".gateway.omp.invalid/v1");
}
for (const init of [{}, { proxy: env.POC_TRAP }])
  assert.equal((await (await call(selected, "/models", init)).json()).side, "B");
const parent = current.session(selected);
const sub = current.session(selected, "worker");
assert.equal(sub.model.baseUrl, selected.baseUrl);
console.log("P0-2 denied old host, rebound selector and restored selector; B reached B");
const stream = streamSimple(
  selected,
  {
    messages: [{ role: "user", content: "call weather", timestamp: Date.now() }],
  },
  { apiKey: kNoAuth, fetch: trapFetch, signal: AbortSignal.timeout(8000) },
);
const result = await stream.result();
console.log(
  "P1-1 real Responses result",
  result.stopReason,
  result.content.map(x => x.type),
);
assert.equal(
  result.content.some(x => x.type === "toolCall" && x.name === "weather"),
  true,
);
const recovered = await pollOpenAIResponsesResultForCompletion({
  fetchImpl: transportFetch(selected, trapFetch),
  url: selected.baseUrl + "/responses/resp_1",
  headers: {},
  responseId: "resp_1",
  wait: async () => {},
});
assert.equal(recovered?.status, "completed");
const compact = row =>
  requestOpenAiRemoteCompaction(
    row,
    kNoAuth,
    [{ type: "message", role: "user", content: [{ type: "input_text", text: "test" }] }],
    "summarize",
    AbortSignal.timeout(8000),
    { fetch: trapFetch },
  );
assert.equal((await compact(selected)).compactionItem.encrypted_content, "opaque-history");
await control("chat");
const chat = await streamSimple(
  { ...selected, api: "openai-completions" },
  {
    messages: [{ role: "user", content: "one word", timestamp: Date.now() }],
  },
  { apiKey: kNoAuth, fetch: trapFetch, signal: AbortSignal.timeout(8000) },
).result();
assert.equal(chat.content.find(item => item.type === "text")?.text, "fixture");
await control("B");
console.log("P1-1 native poll, compaction and Chat Completions succeeded");
for (const status of [401, 429, 503, 307]) {
  const before = await control("fault-" + status);
  let retries = 0;
  const initial = dispatches;
  const attempt = await streamSimple(
    selected,
    {
      messages: [{ role: "user", content: "fault probe", timestamp: Date.now() }],
    },
    {
      apiKey: kNoAuth,
      fetch: trapFetch,
      onProviderRetry: () => {
        retries++;
      },
      signal: AbortSignal.timeout(20000),
    },
  ).result();
  const after = await control("fault-0");
  const sent = dispatches - initial;
  const received = after.B.length - before.B.length;
  console.log("A5 real Responses", { status, retries, sent, received, result: attempt.stopReason });
  assert.equal(received, sent);
  assert.equal(sent, retries + 1);
  assert.equal(attempt.stopReason, retries ? "toolUse" : "error");
  assert.equal(after.target.length, 0);
}
const abort = new AbortController();
const sse = await call(selected, "/responses", {
  method: "POST",
  headers: { "content-type": "application/cancel" },
  signal: abort.signal,
});
const reader = sse.body.getReader();
assert.match(new TextDecoder().decode((await reader.read()).value), /first/);
abort.abort();
await reader.cancel().catch(() => {});
for (let i = 0; i < 80 && !(await control("metrics")).cancelled; i++) await Bun.sleep(20);
const counts = await control("metrics");
assert.equal(counts.cancelled, 1);
assert.equal(counts.stale, 0);
assert.equal(handshakes, 0);
assert.equal(counts.override, traps);
assert.equal(counts.target.length, 0);
console.log("P0-1/P1-1 pass: discovery, explicit fetch, SSE tool, poll, compact, cancellation");
const stamp = (await stat(file)).mtimeMs;
const previous = parent.model;
await control("off");
await control("B");
assert.equal((await call(previous)).ok, true);
assert.equal((await stat(file)).mtimeMs, stamp);
assert.equal(parent.model, previous);
console.log("P1-2 reattach kept address, mtime and model object");
await parent.dispose();
await sub.dispose();
filtered.close();

async function revoke(mode, baseUrl) {
  await Bun.write(join(process.cwd(), "config.yml"), "{}\n");
  file = join(process.cwd(), mode, "models.yml");
  await config(baseUrl);
  await policy("B", mode);
  const storage = broker(false);
  const runtime = setup(storage, mode);
  if (!runtime.registry.find("magpie", "probe")) await runtime.registry.refreshProvider("magpie", "online");
  const model = runtime.registry.find("magpie", "probe");
  assert(model, "missing direct model: " + runtime.registry.getError?.());
  const session = runtime.session(model);
  const child = runtime.session(model, "subagent");
  const role = session.resolveRoleModel("smol");
  assert.equal(role?.baseUrl, model.baseUrl);
  const roster = new StudioModelRosterService(session);
  let now = Date.now(),
    fire;
  const delivered = Promise.withResolvers();
  const scheduled = new PromptScheduler({
    entries: () => [],
    persist: () => {},
    clock: {
      now: () => now,
      setTimer: fn => {
        fire = fn;
        return () => {
          fire = undefined;
        };
      },
    },
    deliver: async () => {
      delivered.resolve(await probe(model));
      return "done";
    },
  });
  async function deniedInference(row) {
    const before = await control("metrics");
    let retries = 0;
    const error = await streamSimple(
      row,
      {
        messages: [{ role: "user", content: "must never reach a model", timestamp: Date.now() }],
      },
      { apiKey: kNoAuth, fetch: isolatedFetch, signal: AbortSignal.timeout(8000), onProviderRetry: () => retries++ },
    ).result();
    assert.equal(retries, 0);
    const after = await control("metrics");
    assert.equal(error.stopReason, "error");
    assert.match(error.errorMessage, /MODEL_ACCESS_REVOKED/);
    assert.equal(after.B.length, before.B.length);
    assert.equal(after.target.length, before.target.length);
    assert.equal(after.override, before.override);
  }
  async function probe(row) {
    delete env.OMP_STUDIO_MODEL_ACCESS;
    const before = await transportFetch(
      row,
      mode === "on-host" ? (url, init) => isolatedFetch(url, { ...init, proxy: env.PI_PROXY }) : isolatedFetch,
    )(row.baseUrl + "/models");
    env.OMP_STUDIO_MODEL_ACCESS = accessFile;
    await refused(row);
    await deniedInference(row);
    return before.status;
  }
  scheduled.start();
  scheduled.add("probe", now + 2000);
  assert((await call(model)).ok);
  await policy("B", "disabled");
  await control("off");
  await config(null);
  await Bun.write(join(process.cwd(), "config.yml"), "disabledProviders: [magpie]\n");
  await roster.refreshAll(session.sessionId);
  await roster.refreshAll(session.sessionId, true);
  assert.equal(runtime.registry.find("magpie", "probe"), undefined);
  assert.equal(await runtime.registry.getApiKey(model), undefined);
  const codes = [await probe(session.model), await probe(child.model)];
  now += 3000;
  fire();
  codes.push(await delivered.promise);
  assert(codes.every(code => (mode === "on-host" ? code >= 400 : code === 200)));
  await deniedInference(role);
  const currentRole = session.resolveRoleModel("smol");
  if (currentRole?.provider === "magpie") await deniedInference(currentRole);
  console.log("P0-3", mode, "after refresh only (session, subagent, scheduler)", codes, "blocked 3/3 + smol inference");
  if (mode === "on-target") {
    const prior = (await control("metrics")).target.length;
    await assert.rejects(compact(model), /MODEL_ACCESS_REVOKED/);
    console.log("P0-3 compact after direct revocation denied");
    assert.equal((await control("metrics")).target.length, prior);
  }
  scheduled.stop();
  roster.dispose();
  await child.dispose();
  await session.dispose();
  storage.close();
}
await revoke("on-host", env.POC_B);
await revoke("on-target", env.POC_TARGET);
process.exit(0);
