import assert from "node:assert/strict";
import test from "node:test";
import type { ClientCommandRequest, CommandReceipt, CommandRequestId, IdempotencyKey, ModelConfigReadModel, PublicAuthorityIdentity } from "@omp-studio/client-contract";
import type { ModelAvailableOperation, ModelAvailablePage, RuntimeAvailableModel, OperatorStateSnapshot } from "@omp-studio/studio-protocol";
import type { HostBackend, StudioRuntimeSessionController } from "@omp-studio/studio-host";
import { SharedRuntimeReadCache, StudioHostClientFacade, createDefaultHostDiagnosticsFactory } from "../src/index.js";
import type { HostModelsService, HostRuntimeAccess, HostSemanticCommandService } from "../src/services.js";
import { RuntimeModelSnapshotReads, type RuntimeModelReadTarget } from "../src/runtime-model-snapshot.js";
import { SharedProjectReads } from "../src/shared-reads.js";

const row = (id: string, price = 1): RuntimeAvailableModel & { kind: "judge" } => ({
  id, selector: `gateway/${id}`, name: id, provider: "gateway", api: "google-decisions", kind: "judge", source: "registry",
  reasoning: false, image: true, tools: false, contextWindow: 32000,
  cost: { input: price, output: 0, cacheRead: 0, cacheWrite: 0 },
  pricingStatus: "fixed", discovery: { source: "provider", status: "ok", optional: false, stale: false },
});
const config = (label = "configuration"): ModelConfigReadModel => ({
  providers: [], presets: [], roles: [{ id: "default", alias: "@default", name: "Default", desc: "", builtin: true, primary: "gateway/deleted", scope: "global", thinking: "high" }],
  cycleOrder: [], availableModels: [], loginProviders: [], generatedModelsYml: "providers: {}\n", generatedConfigYml: label,
  runtimeEffectHint: "", loginAvailable: false, ompAvailable: true, modelRoleStorage: "global", projectScopeAvailable: false,
  modelProviderOrder: [], fallbackChains: {}, fallbackRevertPolicy: "cooldown-expiry",
  webSearch: { enabled: true, order: [], exclude: [], timeoutSeconds: 60, geminiModel: "", providers: [], advanced: { searxng: { endpoint: "", tokenSet: false, basicUsername: "", passwordSet: false }, exa: { enabled: true, searchDelayMs: 1000 } } },
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

/** Fake private Runtime channel: immutable native generations, no second Host authorization policy. */
class ModelRuntime {
  version = "generation-a";
  rows = [row("a"), row("b")];
  opened = 0;
  leases = new Map<string, { version: string; rows: RuntimeAvailableModel[] }>();
  beforeRead?: (operation: ModelAvailableOperation) => void;
  read = async (operation: ModelAvailableOperation): Promise<ModelAvailablePage | { released: boolean }> => {
    this.beforeRead?.(operation);
    if (operation.kind === "models.available.release") return { released: this.leases.delete(operation.snapshotId) };
    let id: string, offset: number;
    if (operation.cursor) {
      const split = operation.cursor.lastIndexOf(":");
      id = operation.cursor.slice(0, split); offset = Number(operation.cursor.slice(split + 1));
    } else {
      id = `lease-${++this.opened}`; offset = 0;
      this.leases.set(id, { version: this.version, rows: structuredClone(this.rows) });
    }
    const lease = this.leases.get(id);
    if (!lease || lease.version !== this.version) throw Object.assign(new Error("Model snapshot expired"), { code: "COMMAND_BLOCKED", retryable: true });
    return {
      sessionId: operation.sessionId, snapshotId: id, version: lease.version, expiresAt: Date.now() + 60_000,
      cursor: `${id}:${offset}`, ...(offset + 1 < lease.rows.length ? { nextCursor: `${id}:${offset + 1}` } : {}),
      total: lease.rows.length, truncated: false, models: lease.rows.slice(offset, offset + 1),
    };
  };
  target(key = "runtime/session/workspace"): RuntimeModelReadTarget {
    return { owner: this, key, sessionId: "session", isCurrent: () => true, read: this.read };
  }
}

test("auth changes during pagination restart the complete snapshot without preserving old ids or prices", async () => {
  const runtime = new ModelRuntime(), reads = new RuntimeModelSnapshotReads();
  let changed = false;
  runtime.beforeRead = operation => {
    if (!changed && operation.kind === "models.available.read" && operation.cursor?.endsWith(":1")) {
      changed = true; runtime.version = "generation-b"; runtime.rows = [row("new-a", 7), row("new-b", 9)];
    }
  };
  const result = await reads.read(runtime.target(), () => config(), new AbortController().signal);
  assert.equal(result.availability?.version, "generation-b");
  assert.deepEqual(result.availableModels.map(model => [model.id, model.cost?.input, model.kind]), [["new-a", 7, "judge"], ["new-b", 9, "judge"]]);
  assert.equal(result.roles[0]?.primary, "gateway/deleted");
  assert.equal(result.roles[0]?.thinking, "high");
  assert.equal(result.roles[0]?.issue?.kind, "model-missing");
  assert.equal(runtime.leases.size, 0);
});

test("a final zero-row proof catches an external change after the last continuation", async () => {
  const runtime = new ModelRuntime(), reads = new RuntimeModelSnapshotReads();
  runtime.beforeRead = operation => {
    if (operation.kind === "models.available.read" && operation.limit === 0 && runtime.opened === 1) {
      runtime.version = "generation-b";
      runtime.rows = [row("replacement")];
    }
  };
  const result = await reads.read(runtime.target(), () => config(), new AbortController().signal);
  assert.deepEqual(result.availableModels.map(model => model.id), ["replacement"]);
  assert.equal(runtime.leases.size, 0);
});

for (const change of ["abort", "switch"] as const) {
  test(`a joined model read stays verified after the first caller's ${change}`, async () => {
    const reads = new RuntimeModelSnapshotReads(), runtime = new ModelRuntime();
    const lifetime = new AbortController(), gate = deferred<ModelConfigReadModel>();
    let current = true;
    const first = reads.read({ ...runtime.target(), isCurrent: () => current }, () => gate.promise, lifetime.signal);
    const rejected = assert.rejects(first, change === "abort" ? { name: "AbortError" } : { code: "STALE_EPOCH" });
    if (change === "switch") await tick(); // Exercise both sides of first-page publication.
    const joined = reads.read(runtime.target(), () => config("independent"), new AbortController().signal);
    await tick();
    assert.equal(runtime.opened, 1);
    if (change === "abort") lifetime.abort();
    else current = false;
    gate.resolve(config("old"));
    await rejected;
    const result = await joined;
    assert.equal(result.availability?.status, "verified");
    assert.equal(result.generatedConfigYml, "independent");
    assert.equal(runtime.opened, 2);
    assert.equal(runtime.leases.size, 0);
  });
}

test("only same-generation ongoing requests merge; external auth changes and sequential reads bypass them", async () => {
  const runtime = new ModelRuntime(), reads = new RuntimeModelSnapshotReads();
  const firstConfig = deferred<ModelConfigReadModel>(), nextConfig = deferred<ModelConfigReadModel>();
  let loads = 0;
  const load = () => ++loads === 1 ? firstConfig.promise : loads === 2 ? nextConfig.promise : config("fresh");
  const signal = new AbortController().signal;
  const a = reads.read(runtime.target(), load, signal), b = reads.read(runtime.target(), load, signal);
  await tick(); assert.equal(loads, 1);
  runtime.version = "generation-b"; runtime.rows = [row("new-account", 8)];
  const c = reads.read(runtime.target(), load, signal);
  await tick(); assert.equal(loads, 2);
  firstConfig.resolve(config("old"));
  await tick();
  nextConfig.resolve(config("new"));
  for (const result of await Promise.all([a, b, c])) {
    assert.equal(result.generatedConfigYml, "new");
    assert.equal(result.availability?.version, "generation-b");
    assert.equal(result.availableModels[0]?.id, "new-account");
  }
  assert.equal(runtime.leases.size, 0);
  const fresh = await reads.read(runtime.target(), load, signal);
  assert.equal(loads, 3); assert.equal(fresh.generatedConfigYml, "fresh");
});

test("identical ids and opaque versions from different Runtime owners never share a flight", async () => {
  const reads = new RuntimeModelSnapshotReads(), a = new ModelRuntime(), b = new ModelRuntime();
  b.rows = [row("other-profile", 99)];
  const gate = deferred<ModelConfigReadModel>();
  let loads = 0;
  const first = reads.read(a.target(), () => { loads++; return gate.promise; }, new AbortController().signal);
  const second = reads.read(b.target(), () => { loads++; return config("other-profile"); }, new AbortController().signal);
  const other = await second;
  assert.equal(loads, 2); assert.equal(other.availableModels[0]?.id, "other-profile");
  gate.resolve(config()); await first;
});

test("closing the consumer releases its lease even while the config read is still pending", async () => {
  const reads = new RuntimeModelSnapshotReads(), runtime = new ModelRuntime(), gate = deferred<ModelConfigReadModel>();
  const lifetime = new AbortController();
  const pending = reads.read(runtime.target(), () => gate.promise, lifetime.signal);
  const rejected = assert.rejects(pending, { name: "AbortError" });
  await tick(); assert.equal(runtime.leases.size, 1);
  lifetime.abort(); await tick(); assert.equal(runtime.leases.size, 0);
  gate.resolve(config()); await rejected;
});

function facade(models: HostModelsService, runtime?: HostRuntimeAccess, invoke?: HostSemanticCommandService["invoke"], sharedRuntimeReads?: SharedRuntimeReadCache) {
  return new StudioHostClientFacade({
    authority: { authorityId: "authority" as PublicAuthorityIdentity["authorityId"], authorityEpoch: 1 as PublicAuthorityIdentity["authorityEpoch"] },
    platform: "win32", arch: "x64", backend: {} as HostBackend,
    capabilityManifest: () => undefined, commandManifest: () => undefined, catalog: { list: () => [] },
    diagnostics: createDefaultHostDiagnosticsFactory(), install: async () => ({ status: "installed", signature: "unknown" }),
    models, projectReads: new SharedProjectReads(), workspaceCwd: () => "workspace",
    ...(sharedRuntimeReads ? { sharedRuntimeReads } : {}),
    ...(invoke ? { commands: { invoke } as HostSemanticCommandService } : {}),
    ...(runtime ? { runtime: { ...runtime, onConversationEvent: () => () => {}, onConversationResync: () => () => {}, onTelemetryEvent: () => () => {}, onBtwEvent: () => () => {}, onComputerEvent: () => () => {} } } : {}),
  });
}

test("draft models.get hits verified workspace cache before reading config or borrowing a Runtime", async () => {
  const runtime = new ModelRuntime();
  let fingerprint = "models-a";
  const cache = new SharedRuntimeReadCache({ fingerprint: async () => fingerprint });
  let configReads = 0;
  const models = { get: () => { configReads++; return config(); }, setRole: async () => ({ applied: true, runtimeEffect: "immediate" as const }) } as unknown as HostModelsService;
  const live = liveModels(runtime);
  const owner = facade(models, live, undefined, cache);
  let borrowed = 0;
  let ensured = 0;
  const draftRuntime: HostRuntimeAccess = {
    hello: () => undefined,
    snapshot: () => undefined,
    deferRuntimeForModelRead: () => true,
    readModelSession: () => { borrowed++; return undefined; },
    ensure: async () => { ensured++; },
  };
  const draft = facade(models, draftRuntime, undefined, cache);
  try {
    const verified = await owner.query({ queryName: "models.get", input: {} });
    assert.ok(verified.ok);
    assert.equal(verified.result.availability?.status, "verified");
    const reads = runtime.opened;

    const cached = await draft.query({ queryName: "models.get", input: {} });
    assert.ok(cached.ok);
    assert.equal(cached.result.availability?.status, "verified");
    assert.deepEqual(cached.result.availableModels.map(model => model.id), ["a", "b"]);
    assert.equal(runtime.opened, reads);
    assert.equal(configReads, 1);
    assert.equal(borrowed, 0);
    assert.equal(ensured, 0);

    fingerprint = "models-b";
    const changedFiles = await draft.query({ queryName: "models.get", input: {} });
    assert.ok(changedFiles.ok);
    assert.equal(changedFiles.result.availability?.status, "unverified");
    assert.equal(borrowed, 1);
    assert.equal(runtime.opened, reads);

    fingerprint = "models-a";
    const writer = facade(models, undefined, undefined, cache);
    try {
      const write = submit(writer, {
        commandName: "models.roles.set", input: { roleId: "default", selector: "gateway/a" },
        requestId: "cache-invalidate" as CommandRequestId, idempotencyKey: "cache-invalidate" as IdempotencyKey,
      });
      await write.accepted;
      const invalidated = await draft.query({ queryName: "models.get", input: {} });
      assert.ok(invalidated.ok);
      assert.equal(invalidated.result.availability?.status, "unverified");
      assert.equal(borrowed, 2);
      assert.equal(runtime.opened, reads);
      assert.equal((await write.receipt).status, "completed");
    } finally { await writer.close(); }
  } finally { await owner.close(); await draft.close(); }
});

test("a draft cannot inherit a session-only role catalog from the shared workspace cache", async () => {
  const cache = new SharedRuntimeReadCache({ fingerprint: async () => "same-files" });
  const scope = { cwd: "workspace", locale: "en" as const };
  const remember = (model: ModelConfigReadModel) => cache.rememberModels(scope, model, cache.modelWriteEpoch, Promise.resolve("same-files"));
  remember(config());
  assert.ok(await cache.getModels(scope));
  remember({ ...config(), modelRoleStorage: "session", availableModels: [row("private")] });
  assert.equal(await cache.getModels(scope), undefined);
  remember({ ...config(), roles: [{ ...config().roles[0]!, scope: "session", primary: "gateway/preset" }] });
  assert.equal(await cache.getModels(scope), undefined);
});

test("shared manifests expose commands and only environment-readonly capabilities to an unbound draft", async () => {
  const cache = new SharedRuntimeReadCache({ fingerprint: async () => "same" });
  const scope = { cwd: "workspace", locale: "en" as const };
  cache.setCommandManifest(scope, { generatedAt: "now", upstreamCommit: "commit", hash: "verified", commands: [], unclassifiedBuiltins: [] });
  cache.setCapabilityManifest(scope, {
    profile: "full-parity-v1", generatedAt: "now", hash: "runtime-hash",
    capabilities: [
      { id: "operator.manifest", grade: "stable", version: 1, evidence: "runtime" },
      { id: "session.model.set", grade: "stable", version: 1, evidence: "runtime" },
    ],
  });
  const draft = facade({ get: () => config() } as unknown as HostModelsService, {
    hello: () => undefined, snapshot: () => undefined, deferRuntimeForModelRead: () => true,
  }, undefined, cache);
  try {
    const commands = await draft.query({ queryName: "commands.getManifest", input: {} });
    assert.ok(commands.ok);
    assert.equal(commands.result.hash, "verified");
    const bootstrap = await draft.bootstrap();
    assert.deepEqual(bootstrap.capabilityManifest.capabilities.map(capability => capability.id), ["operator.manifest"]);
    assert.equal(cache.getCommandManifest({ ...scope, cwd: "other" }), undefined);
    assert.equal(cache.getCommandManifest({ ...scope, locale: "zh" }), undefined);
  } finally { await draft.close(); }
});

test("an in-flight cached read is invalidated by a model write from another facade", async () => {
  const fingerprintStarted = deferred<void>();
  const fingerprintReady = deferred<string>();
  let delayFingerprint = false;
  const cache = new SharedRuntimeReadCache({ fingerprint: async () => {
    if (!delayFingerprint) return "same";
    fingerprintStarted.resolve();
    return fingerprintReady.promise;
  } });
  const models = { get: () => config() } as unknown as HostModelsService;
  const owner = facade(models, liveModels(new ModelRuntime()), undefined, cache);
  const draft = facade(models, { hello: () => undefined, snapshot: () => undefined, deferRuntimeForModelRead: () => true }, undefined, cache);
  try {
    await owner.query({ queryName: "models.get", input: {} });
    const warm = await draft.query({ queryName: "models.get", input: {} });
    assert.ok(warm.ok && warm.result.availability?.status === "verified");
    delayFingerprint = true;
    const read = draft.query({ queryName: "models.get", input: {} });
    await fingerprintStarted.promise;
    cache.invalidateModels();
    fingerprintReady.resolve("same");
    const result = await read;
    assert.ok(result.ok && result.result.availability?.status === "unverified");
  } finally {
    fingerprintReady.resolve("same");
    await owner.close();
    await draft.close();
  }
});

test("shared verified models never cross authority cache instances", async () => {
  const runtime = new ModelRuntime();
  const first = new SharedRuntimeReadCache({ fingerprint: async () => "same" });
  const second = new SharedRuntimeReadCache({ fingerprint: async () => "same" });
  const owner = facade({ get: () => config() } as unknown as HostModelsService, liveModels(runtime), undefined, first);
  const draft = facade({ get: () => config() } as unknown as HostModelsService, {
    hello: () => undefined, snapshot: () => undefined, deferRuntimeForModelRead: () => true,
  }, undefined, second);
  try {
    const verified = await owner.query({ queryName: "models.get", input: {} });
    assert.ok(verified.ok);
    assert.equal(verified.result.availability?.status, "verified");
    const isolated = await draft.query({ queryName: "models.get", input: {} });
    assert.ok(isolated.ok);
    assert.equal(isolated.result.availability?.status, "unverified");
    assert.deepEqual(isolated.result.availableModels, []);
  } finally { await owner.close(); await draft.close(); }
});

function liveModels(runtime: ModelRuntime) {
  const controller = { readRuntimeView: runtime.read } as unknown as StudioRuntimeSessionController;
  const snapshot = { runtimeId: "runtime", runtimeEpoch: 1, sessionId: "session", stateVersion: 1, isStreaming: false, isCompacting: false, activeMode: "normal", approvalMode: "always-ask", pendingMessages: 0, activeCommandIds: [], agentsRevision: 0, jobsRevision: 0, agents: [], jobs: [] } as unknown as OperatorStateSnapshot;
  return {
    hello: () => ({ runtimeId: "runtime", runtimeEpoch: 1, classification: "managed" as const }),
    snapshot: (): OperatorStateSnapshot | undefined => snapshot,
    currentSession: () => controller,
  };
}
test("opening a picker revalidates only the first page and only when the runtime publishes discovery revisions", async () => {
  for (const supported of [false, true]) {
    const runtime = new ModelRuntime(), live = liveModels(runtime);
    if (supported) live.snapshot()!.modelCatalogRevision = 0;
    const requests: ModelAvailableOperation[] = [];
    runtime.beforeRead = operation => requests.push(operation);
    const owner = facade({ get: () => config() } as unknown as HostModelsService, live);
    try {
      const result = await owner.query({ queryName: "models.get", input: { revalidate: true } });
      assert.ok(result.ok);
      assert.equal(result.result.availableModels.length, 2);
      assert.deepEqual(requests.filter(operation => "revalidate" in operation), supported
        ? [{ kind: "models.available.read", sessionId: "session", limit: 200, revalidate: true }] : []);
    } finally { await owner.close(); }
  }
});

function discoveryRequest(id = "model-refresh"): ClientCommandRequest<"models.discovery.refresh"> {
  return { commandName: "models.discovery.refresh", input: {}, requestId: id as CommandRequestId, idempotencyKey: id as IdempotencyKey };
}
function submit(api: StudioHostClientFacade, request: ClientCommandRequest) {
  const terminal = deferred<CommandReceipt>();
  const unsubscribe = api.subscribe({ scope: "all" }, event => {
    if (event.kind === "command.receipt" && event.receipt.requestId === request.requestId) terminal.resolve(event.receipt);
  });
  return { accepted: api.command(request), receipt: terminal.promise.finally(unsubscribe) };
}

test("Host discovery refresh updates the connected Runtime once and reports immediate availability after completion", async () => {
  const runtime = new ModelRuntime(), finish = deferred<void>();
  const calls: Array<{ kind: string; sessionId: string | undefined; requestId: string | undefined }> = [];
  let cliRefreshes = 0;
  const api = facade({ get: () => config(), refreshDiscovery: async () => { cliRefreshes++; throw new Error("Detached CLI refresh is forbidden"); } } as unknown as HostModelsService,
    liveModels(runtime), async (operation, requestId) => {
      calls.push({ kind: operation.kind, sessionId: "sessionId" in operation ? operation.sessionId : undefined, requestId });
      await finish.promise;
      runtime.version = "refreshed-generation"; runtime.rows = [row("refreshed", 12)];
      return { sessionId: "session", refreshed: true };
    });
  const request = discoveryRequest();
  try {
    const before = await api.query({ queryName: "models.get", input: {} });
    assert.ok(before.ok); assert.equal(before.result.availableModels[0]?.id, "a");
    const pending = submit(api, request);
    await pending.accepted;
    await api.command(request);
    assert.deepEqual(calls, [{ kind: "models.available.refresh", sessionId: "session", requestId: request.requestId }]);
    finish.resolve();
    const receipt = await pending.receipt;
    assert.equal(receipt.status, "completed");
    assert.equal(receipt.commandName, "models.discovery.refresh");
    if (receipt.status === "completed") {
      const result = receipt.result as { applied: boolean; runtimeEffect: string };
      assert.equal(result.applied, true); assert.equal(result.runtimeEffect, "immediate");
    }
    const after = await api.query({ queryName: "models.get", input: {} });
    assert.ok(after.ok);
    assert.equal(after.result.availability?.version, "refreshed-generation");
    assert.deepEqual(after.result.availableModels.map(model => [model.id, model.cost?.input]), [["refreshed", 12]]);
    assert.equal(cliRefreshes, 0);
  } finally { finish.resolve(); await api.close(); }
});

for (const phase of ["acceptance", "completion"] as const) {
  test(`a model write fences an in-flight models.get at ${phase}, while receipt replay preserves the fresh read`, async () => {
    const runtime = new ModelRuntime(), stale = deferred<ModelConfigReadModel>(), finish = deferred<void>(), replayRead = deferred<ModelConfigReadModel>();
    let loads = 0, writes = 0, waitingForReplay = false;
    const api = facade({
      get: () => { loads++; return waitingForReplay ? replayRead.promise : loads === 1 ? stale.promise : config("current"); },
      setRole: async () => { writes++; await finish.promise; return { applied: true, runtimeEffect: "immediate" }; },
    } as unknown as HostModelsService, liveModels(runtime));
    const request: ClientCommandRequest<"models.roles.set"> = { commandName: "models.roles.set", input: { roleId: "default", selector: "gateway/a" }, requestId: `write-${phase}` as CommandRequestId, idempotencyKey: `write-${phase}` as IdempotencyKey };
    let pending: ReturnType<typeof submit> | undefined;
    try {
      if (phase === "completion") { pending = submit(api, request); await pending.accepted; }
      const reading = api.query({ queryName: "models.get", input: {} });
      await tick();
      assert.equal(loads, 1);
      if (phase === "acceptance") { pending = submit(api, request); await pending.accepted; }
      else { finish.resolve(); assert.equal((await pending!.receipt).status, "completed"); }
      stale.resolve(config("stale"));
      const result = await reading;
      assert.ok(result.ok);
      assert.equal(result.result.generatedConfigYml, "current");
      assert.equal(result.result.availability?.status, "verified");
      assert.equal(loads, 2);
      finish.resolve();
      assert.equal((await pending!.receipt).status, "completed");
      // Keep another read open across replay: replay must not bump the write generation.
      waitingForReplay = true;
      const acrossReplay = api.query({ queryName: "models.get", input: {} });
      await tick();
      const beforeReplay = loads;
      await api.command({ ...request, requestId: `replay-${phase}` as CommandRequestId });
      replayRead.resolve(config("current"));
      const afterReplay = await acrossReplay;
      assert.ok(afterReplay.ok);
      assert.equal(afterReplay.result.availability?.status, "verified");
      assert.equal(loads, beforeReplay);
      assert.equal(writes, 1);
      assert.equal(runtime.leases.size, 0);
    } finally { stale.resolve(config()); replayRead.resolve(config()); finish.resolve(); await api.close(); }
  });
}

test("device authorization stays query-only and attempt-scoped while the login command is pending", async () => {
  const target = { sessionId: "session", providerId: "github-copilot", attemptId: "active" };
  const deviceCode = { userCode: "TEST-1234", url: "https://example.test/device" };
  const finish = deferred<void>();
  const runtime = liveModels(new ModelRuntime());
  const controller = {
    readRuntimeView: async (op: { kind: string; attemptId: string }) => {
      assert.equal(op.kind, "models.auth.deviceCode.read");
      return op.attemptId === target.attemptId ? { deviceCode } : {};
    },
  } as unknown as StudioRuntimeSessionController;
  const api = facade({ get: () => config() } as unknown as HostModelsService,
    { ...runtime, currentSession: () => controller }, async operation => {
      assert.deepEqual(operation, { ...target, kind: "models.auth.login" });
      await finish.promise;
      return { providerId: target.providerId, authenticated: true, cancelled: false };
    });
  const events: unknown[] = [];
  const unsubscribe = api.subscribe({ scope: "all" }, event => events.push(event));
  try {
    const login = submit(api, { commandName: "models.auth.login", input: target,
      requestId: "login" as CommandRequestId, idempotencyKey: "login" as IdempotencyKey });
    await login.accepted;
    const read = (attemptId: string) => api.query({ queryName: "models.auth.deviceCode.read", input: { ...target, attemptId } });
    const [owner, other] = await Promise.all([read("active"), read("other")]);
    assert.ok(owner.ok && other.ok);
    assert.deepEqual(owner.result, { deviceCode });
    assert.deepEqual(other.result, {});
    finish.resolve();
    assert.equal((await login.receipt).status, "completed");
    assert.ok(!JSON.stringify(events).includes(deviceCode.userCode));
  } finally { finish.resolve(); unsubscribe(); await api.close(); }
});

test("the explicit native model refresh keeps its lightweight result on the normal Runtime command path", async () => {
  const runtime = new ModelRuntime();
  const api = facade({ get: () => config() } as unknown as HostModelsService, liveModels(runtime), operation => {
    assert.deepEqual(operation, { kind: "models.available.refresh", sessionId: "session" });
    return { sessionId: "session", refreshed: true };
  });
  try {
    const pending = submit(api, { commandName: "models.available.refresh", input: { sessionId: "session" }, requestId: "native-refresh" as CommandRequestId, idempotencyKey: "native-refresh" as IdempotencyKey });
    await pending.accepted;
    const receipt = await pending.receipt;
    assert.equal(receipt.status, "completed");
    if (receipt.status === "completed") assert.deepEqual(receipt.result, { sessionId: "session", refreshed: true });
  } finally { await api.close(); }
});

for (const state of ["unsupported", "missing-command-channel", "missing-snapshot"] as const) {
  test(`connected Runtime model refresh failure (${state}) never falls back to a detached CLI`, async () => {
    let cliRefreshes = 0;
    const live = liveModels(new ModelRuntime());
    if (state === "missing-snapshot") live.snapshot = () => undefined;
    const api = facade({ get: () => config(), refreshDiscovery: async () => { cliRefreshes++; return { applied: true, runtimeEffect: "new-session" }; } } as unknown as HostModelsService,
      live, state === "missing-command-channel" ? undefined : async () => { throw { code: "CAPABILITY_UNAVAILABLE", message: "Native refresh is unavailable" }; });
    try {
      const pending = submit(api, discoveryRequest(state));
      await pending.accepted;
      const receipt = await pending.receipt;
      assert.equal(receipt.status, "failed");
      if (receipt.status === "failed") assert.equal(receipt.error.code, "CAPABILITY_UNAVAILABLE");
      assert.equal(cliRefreshes, 0);
    } finally { await api.close(); }
  });
}

test("without a Runtime discovery refresh preserves the explicit CLI fallback and does not verify availability", async () => {
  let cliRefreshes = 0;
  const api = facade({ get: () => config(), refreshDiscovery: async () => { cliRefreshes++; return { applied: true, runtimeEffect: "new-session" }; } } as unknown as HostModelsService);
  try {
    const pending = submit(api, discoveryRequest());
    await pending.accepted;
    const receipt = await pending.receipt;
    assert.equal(receipt.status, "completed");
    if (receipt.status === "completed") assert.deepEqual(receipt.result, { applied: true, runtimeEffect: "new-session" });
    assert.equal(cliRefreshes, 1);
    const result = await api.query({ queryName: "models.get", input: {} });
    assert.ok(result.ok); assert.equal(result.result.availability?.status, "unverified");
  } finally { await api.close(); }
});

test("models.get without Runtime rereads configuration instead of serving the 30-second project cache", async () => {
  let count = 0;
  const api = facade({ get: () => ({ ...config(String(++count)), availableModels: [row("stale-cache")] }) } as unknown as HostModelsService);
  try {
    const first = await api.query({ queryName: "models.get", input: {} });
    const second = await api.query({ queryName: "models.get", input: {} });
    assert.ok(first.ok && second.ok);
    assert.equal(first.result.generatedConfigYml, "1"); assert.equal(second.result.generatedConfigYml, "2");
    assert.deepEqual(second.result.availableModels, []);
    assert.equal(second.result.availability?.status, "unverified");
    assert.equal(second.result.roles[0]?.primary, "gateway/deleted");
    assert.equal(second.result.roles[0]?.issue, undefined);
  } finally { await api.close(); }
});

test("a Runtime restart during models.get retries on the new owner and releases the old snapshot", async () => {
  const old = new ModelRuntime(), next = new ModelRuntime();
  next.rows = [row("new-runtime", 42)];
  const controller = (runtime: ModelRuntime) => ({ readRuntimeView: runtime.read }) as unknown as StudioRuntimeSessionController;
  let current = controller(old), epoch = 1;
  const snapshot = () => ({ runtimeId: `runtime-${epoch}`, runtimeEpoch: epoch, sessionId: "session", stateVersion: 1, isStreaming: false, isCompacting: false, activeMode: "normal", approvalMode: "always-ask", pendingMessages: 0, activeCommandIds: [], agentsRevision: 0, jobsRevision: 0, agents: [], jobs: [] }) as unknown as OperatorStateSnapshot;
  const gate = deferred<ModelConfigReadModel>();
  let count = 0;
  const api = facade({ get: () => ++count === 1 ? gate.promise : config("new-runtime") } as unknown as HostModelsService, {
    hello: () => ({ runtimeId: `runtime-${epoch}`, runtimeEpoch: epoch, classification: "managed" }),
    snapshot, currentSession: () => current,
  });
  try {
    const pending = api.query({ queryName: "models.get", input: {} });
    await tick(); epoch = 2; current = controller(next); gate.resolve(config("old-runtime"));
    const response = await pending;
    assert.ok(response.ok);
    assert.equal(response.result.generatedConfigYml, "new-runtime");
    assert.deepEqual(response.result.availableModels.map(model => model.id), ["new-runtime"]);
    assert.equal(response.result.availability?.status, "verified");
    assert.equal(old.leases.size, 0); assert.equal(next.leases.size, 0);
  } finally { await api.close(); }
});

function detachedModels() {
  const live = liveModels(new ModelRuntime());
  let connected = false, ensures = 0;
  return {
    hello: () => connected ? live.hello() : undefined,
    snapshot: () => connected ? live.snapshot() : undefined,
    currentSession: () => connected ? live.currentSession() : undefined,
    ensure: async () => { ensures++; connected = true; },
    ensureCount: () => ensures,
  };
}

test("a draft borrows verified resident models without connecting or acquiring its session identity", async () => {
  const runtime = new ModelRuntime(), resident = liveModels(runtime);
  let ensures = 0;
  const api = facade({ get: () => config() } as HostModelsService, {
    hello: () => undefined, snapshot: () => undefined, currentSession: () => undefined,
    readModelSession: () => ({ controller: resident.currentSession(), snapshot: resident.snapshot()! }),
    deferRuntimeForModelRead: () => true,
    ensure: async () => { ensures++; },
  });
  try {
    const result = await api.query({ queryName: "models.get", input: {} });
    assert.ok(result.ok);
    assert.equal(result.result.availability?.status, "verified");
    assert.deepEqual(result.result.availableModels.map(model => model.id), ["a", "b"]);
    assert.equal(ensures, 0);
    assert.equal(runtime.leases.size, 0);
    const bootstrap = await api.bootstrap();
    assert.equal(bootstrap.runtime.status, "unavailable");
    assert.equal(bootstrap.selected.sessionId, undefined);
    assert.equal("snapshot" in bootstrap, false);
  } finally { await api.close(); }
});

test("an empty draft returns unverified configuration immediately and connects only after deferral ends", async () => {
  const runtime = detachedModels();
  let draft = true;
  const api = facade({ get: () => ({ ...config(), availableModels: [row("stale-cache")] }) } as unknown as HostModelsService, {
    ...runtime, readModelSession: () => undefined, deferRuntimeForModelRead: () => draft,
  });
  try {
    const pending = api.query({ queryName: "models.get", input: {} });
    const result = await Promise.race([pending, tick().then(() => undefined)]);
    assert.ok(result?.ok, "a draft read must settle without waiting for Runtime startup");
    assert.equal(result.result.availability?.status, "unverified");
    assert.deepEqual(result.result.availableModels, []);
    assert.equal(result.result.roles[0]?.primary, "gateway/deleted");
    assert.equal(runtime.ensureCount(), 0);
    draft = false;
    const connected = await api.query({ queryName: "models.get", input: {} });
    assert.ok(connected.ok);
    assert.equal(connected.result.availability?.status, "verified");
    assert.equal(runtime.ensureCount(), 1);
  } finally { await api.close(); }
});

for (const change of ["resident-replaced", "resident-disconnected", "context-bound"] as const) {
  test(`a borrowed model read retries when ${change} and releases the previous lease`, async () => {
    const old = new ModelRuntime(), next = new ModelRuntime(), gate = deferred<ModelConfigReadModel>();
    next.rows = [row("new-owner", 42)];
    const oldResident = liveModels(old), nextResident = liveModels(next);
    let resident: ReturnType<typeof liveModels> | undefined = oldResident;
    let own: ReturnType<typeof liveModels> | undefined, loads = 0, ensures = 0;
    const api = facade({ get: () => ++loads === 1 ? gate.promise : config("current") } as unknown as HostModelsService, {
      hello: () => own?.hello(), snapshot: () => own?.snapshot(), currentSession: () => own?.currentSession(),
      readModelSession: () => {
        const candidate = resident;
        return candidate ? { controller: candidate.currentSession(), snapshot: candidate.snapshot()!, isCurrent: () => resident === candidate } : undefined;
      },
      deferRuntimeForModelRead: () => own === undefined,
      ensure: async () => { ensures++; },
    });
    try {
      const pending = api.query({ queryName: "models.get", input: {} });
      await tick();
      assert.equal(old.leases.size, 1);
      if (change === "context-bound") own = nextResident;
      else resident = change === "resident-replaced" ? nextResident : undefined;
      gate.resolve(config("stale"));
      const result = await pending;
      assert.ok(result.ok);
      assert.equal(result.result.generatedConfigYml, "current");
      assert.equal(result.result.availability?.status, change === "resident-disconnected" ? "unverified" : "verified");
      assert.deepEqual(result.result.availableModels.map(model => model.id), change === "resident-disconnected" ? [] : ["new-owner"]);
      assert.equal(ensures, 0);
      assert.equal(old.leases.size, 0); assert.equal(next.leases.size, 0);
    } finally { gate.resolve(config()); await api.close(); }
  });
}

test("an attached context uses its own Runtime before consulting resident models", async () => {
  const own = new ModelRuntime();
  let probes = 0;
  const api = facade({ get: () => config() } as HostModelsService, {
    ...liveModels(own),
    readModelSession: () => { probes++; return undefined; },
  });
  try {
    const result = await api.query({ queryName: "models.get", input: {} });
    assert.ok(result.ok);
    assert.equal(result.result.availability?.status, "verified");
    assert.equal(probes, 0);
  } finally { await api.close(); }
});

test("explicit discovery refresh still connects a lazy draft after borrowing resident models", async () => {
  const runtime = detachedModels(), resident = liveModels(new ModelRuntime());
  let nativeRefreshes = 0, cliRefreshes = 0;
  const api = facade({ get: () => config(), refreshDiscovery: async () => { cliRefreshes++; } } as unknown as HostModelsService, {
    ...runtime,
    readModelSession: () => ({ controller: resident.currentSession(), snapshot: resident.snapshot()! }),
    deferRuntimeForModelRead: () => true,
  }, operation => {
    assert.deepEqual(operation, { kind: "models.available.refresh", sessionId: "session" });
    nativeRefreshes++;
    return { sessionId: "session", refreshed: true };
  });
  try {
    const result = await api.query({ queryName: "models.get", input: {} });
    assert.ok(result.ok);
    assert.equal(result.result.availability?.status, "verified");
    assert.equal(runtime.ensureCount(), 0);
    const pending = submit(api, discoveryRequest());
    await pending.accepted;
    assert.equal((await pending.receipt).status, "completed");
    assert.equal(runtime.ensureCount(), 1);
    assert.equal(nativeRefreshes, 1);
    assert.equal(cliRefreshes, 0);
  } finally { await api.close(); }
});

test("a detached workspace connects before reading verified models and reuses that Runtime", async () => {
  const runtime = detachedModels();
  const api = facade({ get: () => config() } as HostModelsService, runtime);
  try {
    for (let i = 0; i < 2; i++) {
      const result = await api.query({ queryName: "models.get", input: {} });
      assert.ok(result.ok);
      assert.equal(result.result.availability?.status, "verified");
      assert.deepEqual(result.result.availableModels.map(model => model.id), ["a", "b"]);
    }
    assert.equal(runtime.ensureCount(), 1);
  } finally { await api.close(); }
});

test("a detached workspace refresh connects and refreshes the same Runtime instead of the CLI", async () => {
  const runtime = detachedModels();
  let nativeRefreshes = 0, cliRefreshes = 0;
  const api = facade({ get: () => config(), refreshDiscovery: async () => { cliRefreshes++; } } as unknown as HostModelsService,
    runtime, operation => {
      assert.deepEqual(operation, { kind: "models.available.refresh", sessionId: "session" });
      nativeRefreshes++;
      return { sessionId: "session", refreshed: true };
    });
  try {
    const pending = submit(api, discoveryRequest());
    await pending.accepted;
    assert.equal((await pending.receipt).status, "completed");
    assert.equal(runtime.ensureCount(), 1);
    assert.equal(nativeRefreshes, 1);
    assert.equal(cliRefreshes, 0);
  } finally { await api.close(); }
});

test("failed workspace connection keeps config editable without authorizing cached models", async () => {
  const runtime = { ...detachedModels(), ensure: async () => { throw new Error("Test Runtime unavailable"); } };
  let cliRefreshes = 0;
  const api = facade({ get: () => ({ ...config(), availableModels: [row("cached")] }), refreshDiscovery: async () => { cliRefreshes++; } } as unknown as HostModelsService, runtime);
  try {
    const result = await api.query({ queryName: "models.get", input: {} });
    assert.ok(result.ok);
    assert.equal(result.result.generatedConfigYml, "configuration");
    assert.equal(result.result.availability?.status, "unverified");
    assert.deepEqual(result.result.availableModels, []);
    assert.match(result.result.availability?.reason ?? "", /Test Runtime unavailable/);
    const pending = submit(api, discoveryRequest());
    await pending.accepted;
    assert.equal((await pending.receipt).status, "failed");
    assert.equal(cliRefreshes, 0);
  } finally { await api.close(); }
});

for (const refresh of [false, true]) {
  test(`stalled model Runtime connection settles ${refresh ? "refresh" : "query"} after its deadline`, async context => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const runtime = { ...detachedModels(), ensure: () => new Promise<void>(() => {}) };
    const api = facade({ get: () => config() } as HostModelsService, runtime);
    try {
      if (refresh) {
        const pending = submit(api, discoveryRequest());
        await pending.accepted;
        context.mock.timers.tick(30_000);
        assert.equal((await pending.receipt).status, "failed");
      } else {
        const pending = api.query({ queryName: "models.get", input: {} });
        await tick();
        context.mock.timers.tick(30_000);
        const result = await pending;
        assert.ok(result.ok);
        assert.equal(result.result.availability?.status, "unverified");
        assert.deepEqual(result.result.availableModels, []);
      }
    } finally { await api.close(); }
  });
}
