import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { HostRuntimeHelloView } from "@omp-studio/host-client-api";
import { InMemorySessionLeaseStore, WorkspaceRegistry, type SessionLeaseStore } from "@omp-studio/studio-host";
import { createOmpWorkspaceService } from "@omp-studio/host-client-api/workspaces";
import type {
  OperatorStateSnapshot,
  RuntimeEpoch,
  SessionId,
  StateVersion,
  StudioOperation,
  StudioForkGrantOperation,
  StudioForkGrantPackage,
  StudioReceipt,
} from "@omp-studio/studio-protocol";

import type { DesktopRuntimeSession, DesktopRuntimeSessionPort } from "../src/host-composition.js";
import { createDesktopRuntimeSessionPort } from "../src/runtime-session.js";
import type { DesktopRuntimeSessionPortOptions } from "../src/runtime-session-types.js";
import { UpdateRestartBlockedError } from "../src/update-restart.js";
import { SessionWorkspaceConflictError } from "../src/runtime-session-shared.js";

const T0 = "2026-08-15T21:30:00.000Z";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function snapshot(sessionId: string, runtimeEpoch: number, streaming = false): OperatorStateSnapshot {
  return {
    runtimeId: `runtime-${sessionId}` as never,
    runtimeEpoch: runtimeEpoch as RuntimeEpoch,
    stateVersion: 1 as StateVersion,
    sessionId: sessionId as SessionId,
    isStreaming: streaming,
    isCompacting: false,
    activeMode: "normal", approvalMode: "yolo",
    plan: { status: "off" },
    goal: { status: "off" },
    pause: { paused: false },
    pendingMessages: 0,
    activeCommandIds: [],
    agentsRevision: 0,
    jobsRevision: 0,
    agents: [],
    jobs: [],
  };
}

function fakeWorkerFactory(state: {
  runtimeVersion?: string;
  snapshotPatch?: Partial<OperatorStateSnapshot>;
  readonly created: Array<{ sessionId: string; epoch: number }>;
  readonly stopped: string[];
  readonly streaming: Set<string>;
  readonly failInvoke: Set<string>;
  readonly dead: Set<string>;
  readonly failStartEpoch?: Set<number>;
  readonly failStop?: Set<string>;
  forkGrants?: ((sessionId: string, operation: StudioForkGrantOperation) => Promise<unknown>) | undefined;
  readonly invokes: Array<{ sessionId: string; operation: StudioOperation }>;
  readonly launchedIn: Array<{ sessionId: string; workspaceId: string; cwd: string }>;
}, beforeStart?: (sessionId: string, signal: AbortSignal) => Promise<void>): NonNullable<DesktopRuntimeSessionPortOptions["workerPortFactory"]> {
  let fresh = 0;
  return ({ resumeSessionId, sessionId: requestedId, nextRuntimeEpoch }) => {
    const sessionId = resumeSessionId ?? requestedId ?? `fresh-${++fresh}`;
    const epoch = nextRuntimeEpoch();
    const runtimeVersion = state.runtimeVersion;
    state.created.push({ sessionId, epoch });
    state.dead.delete(sessionId);
    let alive = true;
    const current = () => ({ ...snapshot(sessionId, epoch, state.streaming.has(sessionId)), ...state.snapshotPatch });
    const session = {
      controller: {
        publication: () => ({ commitSeq: 1, publishedAt: T0, snapshot: current(), terminalOutcomes: [] }),
        forkGrants: (operation: StudioForkGrantOperation) => state.forkGrants?.(sessionId, operation),
        invoke: async (request: { requestId: string; operation: StudioOperation }): Promise<StudioReceipt> => {
          if (state.failInvoke.has(sessionId)) {
            throw new Error(`invoke failed for ${sessionId}`);
          }
          state.invokes.push({ sessionId, operation: request.operation });
          return {
            type: "studio.receipt",
            requestId: request.requestId,
            runtimeEpoch: epoch,
            stateVersion: 1,
            status: "completed",
            result: {},
          } as StudioReceipt;
        },
      },
      hello: () =>
        alive && !state.dead.has(sessionId)
          ? ({ runtimeId: `runtime-${sessionId}`, runtimeEpoch: epoch, classification: "managed", ...(runtimeVersion === undefined ? {} : { runtimeVersion }) } satisfies HostRuntimeHelloView)
          : undefined,
      capabilityManifest: () => state.forkGrants ? { capabilities: [{ id: "studio.forkGrants", grade: "stable" }] } : undefined,
      commandManifest: () => undefined,
      onPublication: () => () => undefined,
    } as unknown as DesktopRuntimeSession;
    return {
      async start(launchContext, signal) {
        await beforeStart?.(sessionId, signal);
        signal.throwIfAborted();
        if (state.failStartEpoch?.has(epoch)) {
          throw new Error(`start failed for ${sessionId} epoch ${epoch}`);
        }
        // A Runtime binds its cwd at spawn; record what this Worker was
        // actually launched under so tests can prove no Session migrates.
        if (launchContext.workspace !== undefined) {
          state.launchedIn.push({
            sessionId,
            workspaceId: launchContext.workspace.workspaceId,
            cwd: launchContext.workspace.cwd,
          });
        }
        return session;
      },
      async stop() {
        if (state.failStop?.has(sessionId)) throw new Error(`stop failed for ${sessionId}`);
        if (!alive) return;
        alive = false;
        state.stopped.push(sessionId);
      },
    };
  };
}

function createHarness(
  maxResidentSessions?: number,
  beforeStart?: (sessionId: string, signal: AbortSignal) => Promise<void>,
  workspaces?: DesktopRuntimeSessionPortOptions["workspaces"],
) {
  const state = {
    runtimeVersion: "1.0.0",
    snapshotPatch: {} as Partial<OperatorStateSnapshot>,
    created: [] as Array<{ sessionId: string; epoch: number }>,
    stopped: [] as string[],
    streaming: new Set<string>(),
    failInvoke: new Set<string>(),
    dead: new Set<string>(),
    failStartEpoch: new Set<number>(),
    failStop: new Set<string>(),
    forkGrants: undefined as ((sessionId: string, operation: StudioForkGrantOperation) => Promise<unknown>) | undefined,
    invokes: [] as Array<{ sessionId: string; operation: StudioOperation }>,
    launchedIn: [] as Array<{ sessionId: string; workspaceId: string; cwd: string }>,
    adopted: [] as Array<{ workspaceId: string; cwd: string }>,
  };
  const port = createDesktopRuntimeSessionPort({
    ...(maxResidentSessions === undefined ? {} : { maxResidentSessions }),
    ownerId: "broker-test",
    sessionLeaseStore: new InMemorySessionLeaseStore(),
    workerPortFactory: fakeWorkerFactory(state, beforeStart),
    ...(workspaces ? { workspaces } : {}),
  });
  port.attachWorkspaceSink?.((workspace) => {
    state.adopted.push({ ...workspace });
  });
  return { port, state };
}

test("scoped launches overlap without blocking reads and shut down in reverse launch order", async () => {
  const started = deferred<void>(), release = deferred<void>();
  const h = createHarness(3, async sessionId => {
    if (sessionId === "fresh-2") { started.resolve(); await release.promise; }
  });
  try {
    await h.port.start(context);
    const launchA = h.port.openContextSession!(WORKSPACE_A, { kind: "fresh" });
    await started.promise;
    const connected = h.port.connectedSessionForWorkspace!(WORKSPACE_A.workspaceId);
    assert.ok(connected);
    const launchB = h.port.openContextSession!(WORKSPACE_B, { kind: "resume", sessionId: "saved-b" });
    const result = await Promise.race([
      launchB,
      new Promise<"blocked">(resolve => setTimeout(() => resolve("blocked"), 250)),
    ]);
    assert.notEqual(result, "blocked");
    if (result === "blocked") throw new Error("Worker B startup was blocked by Worker A");
    assert.equal(result?.controller.publication()?.snapshot.sessionId, "saved-b");
    release.resolve();
    assert.equal((await launchA)?.controller.publication()?.snapshot.sessionId, "fresh-2");
  } finally { release.resolve(); await h.port.stop(); }
  // The last Worker to become ready was not the last one launched. Later
  // sessions still need the earlier process tree's lease daemon on exit.
  assert.deepEqual(h.state.stopped, ["saved-b", "fresh-2", "fresh-1"]);
});

test("a slow start renews its lease, stops on ownership loss and cannot publish the stale Worker", async () => {
  const { state } = createHarness();
  let renewed = 0;
  const lost = new Error("reserved writer lost its lease");
  const port = createDesktopRuntimeSessionPort({
    ownerId: "slow-start",
    sessionLeaseStore: { acquire: ({ sessionId, ownerId }) => ({
      sessionId, ownerId, leaseEpoch: 1,
      heartbeat: () => { if (++renewed === 2) throw lost; },
      release() {},
    }) },
    leaseHeartbeatIntervalMs: 5,
    workerPortFactory: fakeWorkerFactory(state, async (id, signal) => {
      if (id === "cold") await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Missing startup heartbeat")), 2000);
        signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
      });
    }),
  });
  try {
    const { workspace: _, ...withoutSelection } = context;
    await port.start(withoutSelection);
    const task = port.openContextSession!(WORKSPACE_B, { kind: "resume", sessionId: "cold" });
    await assert.rejects(task, lost);
    assert.equal(renewed, 2);
    assert.equal(port.isResident?.("cold"), false);
    assert.deepEqual(state.stopped, ["cold"]);
  } finally { await port.stop(); }
});

test("blocked foreground startup lets another context and stricter approvals through", async () => {
  const entered = deferred(), release = deferred();
  const { port, state } = createHarness(4, async id => {
    if (id === "fresh-2") { entered.resolve(); await release.promise; }
  });
  try {
    await port.start(context);
    const originalPolicy = port.approvalRevision!();
    const next = port.switchSession!({ kind: "fresh" });
    await entered.promise;
    const change = port.applyApprovalMode!("always-ask");
    const unrelated = port.openContextSession!(WORKSPACE_B, { kind: "resume", sessionId: "peer" });
    const result = await Promise.race([
      Promise.all([unrelated, change]), new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), 250)),
    ]);
    assert.equal(result?.[0]?.controller.publication()?.snapshot.sessionId, "peer");
    assert.equal(result?.[1].syncStatus, "complete");
    release.resolve();
    const fresh = await next;
    assert.ok(fresh);
    const applied = await port.applyApprovalMode!("yolo", fresh, originalPolicy);
    assert.equal(applied.mode, "always-ask");
    assert.equal(applied.appliedSessions, 0);
    assert.ok(!state.invokes.some(({ operation }) => operation.kind === "permissions.mode.set" && operation.mode === "yolo"));
    assert.ok(state.invokes.some(({ sessionId, operation }) => sessionId === "fresh-2" &&
      operation.kind === "permissions.mode.set" && operation.mode === "always-ask"));
  } finally { release.resolve(); await port.stop(); }
});

test("a late foreground launch is retired when a different project wins selection", async () => {
  const entered = deferred(), release = deferred();
  const { port, state } = createHarness(4, async id => {
    if (id === "fresh-2") { entered.resolve(); await release.promise; }
  });
  try {
    await port.start(context);
    const first = port.switchSession!({ kind: "fresh" });
    await entered.promise;
    const latest = await port.rebind!(WORKSPACE_B);
    release.resolve();
    await assert.rejects(first, /superseded|已选择/u);
    assert.equal(port.listResidents!().activeSessionId, latest?.controller.publication()?.snapshot.sessionId);
    assert.deepEqual(state.stopped, ["fresh-2"]);
  } finally { release.resolve(); await port.stop(); }
});

test("a single cancelled startup cannot take the foreground or retire a sibling", async () => {
  const entered = deferred(), release = deferred();
  const { port, state } = createHarness(3, async id => {
    if (id === "cold") { entered.resolve(); await release.promise; }
  });
  try {
    const active = await port.start(context);
    const abort = new AbortController();
    const task = port.openContextSession!(WORKSPACE_B, { kind: "resume", sessionId: "cold" }, { signal: abort.signal });
    await entered.promise;
    abort.abort();
    release.resolve();
    await assert.rejects(task, { name: "AbortError" });
    assert.equal(port.listResidents!().activeSessionId, active?.controller.publication()?.snapshot.sessionId);
    assert.deepEqual(state.stopped, ["cold"]);
    assert.ok(await port.openContextSession!(WORKSPACE_B, { kind: "resume", sessionId: "cold" }));
  } finally { await port.stop(); }
});

test("pending Worker launches reserve resident capacity before their startup completes", async () => {
  const started = deferred<void>(), release = deferred<void>();
  const h = createHarness(2, async sessionId => {
    if (sessionId === "fresh-2") { started.resolve(); await release.promise; }
  });
  try {
    await h.port.start(context);
    const launchA = h.port.openContextSession!(WORKSPACE_A, { kind: "fresh" });
    await started.promise;
    await assert.rejects(
      h.port.openContextSession!(WORKSPACE_B, { kind: "fresh" }),
      /capacity is exhausted/,
    );
    assert.equal(h.state.created.length, 2);
    release.resolve();
    await launchA;
  } finally { release.resolve(); await h.port.stop(); }
});

test("stop cancels a pending context startup without waiting for its Worker start promise", async () => {
  const started = deferred<void>();
  const h = createHarness(3, async (sessionId, signal) => {
    if (sessionId === "fresh-2") {
      started.resolve();
      await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
    }
  });
  try {
    await h.port.start(context);
    const launch = h.port.openContextSession!(WORKSPACE_A, { kind: "fresh" });
    await started.promise;
    const cancelled = assert.rejects(launch, /cancelled by stop/);
    const stopped = await Promise.race([
      h.port.stop().then(() => true),
      new Promise<false>(resolve => setTimeout(() => resolve(false), 250)),
    ]);
    assert.equal(stopped, true);
    await cancelled;
    assert.equal(h.port.listResidents!().residents.length, 0);
  } finally { await h.port.stop(); }
});

test("stop cancels an already queued launch before admission", async () => {
  const { port, state } = createHarness();
  try {
    await port.start(context);
    const launch = port.openContextSession!(WORKSPACE_A, { kind: "fresh" });
    const cancelled = assert.rejects(launch, /cancelled by stop/);
    await port.stop();
    await cancelled;
    assert.equal(state.created.length, 1);
    assert.deepEqual(port.listResidents!().residents, []);
  } finally { await port.stop(); }
});

test("concurrent stop calls cancel and stop a pending worker launch only once", async () => {
  const started = deferred<void>();
  let pendingStops = 0;
  let workerCount = 0;
  const h = createHarness();
  const baseFactory = fakeWorkerFactory(h.state, async (sessionId, signal) => {
    if (sessionId === "fresh-2") {
      started.resolve();
      await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
    }
  });
  const port = createDesktopRuntimeSessionPort({
    ownerId: "stop-idempotent-test",
    sessionLeaseStore: new InMemorySessionLeaseStore(),
    workerPortFactory: input => {
      const id = ++workerCount;
      const worker = baseFactory(input);
      const originalStop = worker.stop.bind(worker);
      return {
        ...worker,
        stop: async () => {
          if (id === 2) pendingStops++;
          return originalStop();
        },
      };
    },
  });
  try {
    await port.start(context);
    const launch = port.openContextSession!(WORKSPACE_A, { kind: "fresh" });
    await started.promise;
    const cancelled = assert.rejects(launch, /cancelled by stop/);
    await Promise.all([port.stop(), port.stop()]);
    await cancelled;
    assert.equal(pendingStops, 1);
  } finally { await port.stop(); }
});

async function waitFor(predicate: () => boolean, timeoutMs = 500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("timed out waiting for Worker lifecycle");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const context = {
  resolution: { classification: "managed" } as never,
  endpoint: { kind: "private", authority: "test" } as never,
  profileDirectory: "C:/profile",
  runtimeInstallDirectory: "C:/runtime",
  workspace: { workspaceId: "workspace-a", cwd: "C:/workspace" },
};

const WORKSPACE_A = { workspaceId: "workspace-a", cwd: "C:/workspace" };
const WORKSPACE_B = { workspaceId: "workspace-b", cwd: "C:/other" };

test("evaluation-only preparation uses the trusted context without starting or selecting a chat", async () => {
  const { port, state } = createHarness();
  const session = await port.openEvaluation!(WORKSPACE_B, context);
  assert.ok(session);
  assert.equal(state.created.length, 1);
  assert.equal(state.launchedIn[0]?.workspaceId, WORKSPACE_B.workspaceId);
  assert.equal(port.listResidents?.().activeSessionId, undefined);
  assert.deepEqual(state.adopted, []);
  await port.stop();
  assert.equal(state.stopped.length, 1);
});

function forkGrantHarness() {
  const h = createHarness();
  const calls: Array<{ sessionId: string; operation: StudioForkGrantOperation }> = [];
  let mapPackage = (value: StudioForkGrantPackage): StudioForkGrantPackage | null => value;
  let beforeImport = async (): Promise<void> => {};
  const imported = new Set<string>();
  h.state.forkGrants = async (sessionId, operation) => {
    calls.push({ sessionId, operation });
    if (operation.kind === "export") return { package: mapPackage({
      transferId: `transfer-${operation.newSessionId}`, sourceRuntimeInstanceId: `runtime-${sessionId}` as never,
      sourceRuntimeEpoch: 1 as RuntimeEpoch, sourceSessionId: sessionId, newSessionId: operation.newSessionId,
      expiresAt: Date.now() + 60_000, grants: [{ id: "ephemeral-1", value: "private-fixture-value", ephemeral: true, n: 1 }],
    }) };
    if (operation.kind === "prepare") return { importToken: "private-import-token" };
    await beforeImport();
    imported.add(sessionId);
    return { imported: true };
  };
  return { ...h, calls, imported,
    setPackage(fn: typeof mapPackage) { mapPackage = fn; },
    beforeImport(fn: typeof beforeImport) { beforeImport = fn; },
  };
}

for (const mode of ["context", "switch"] as const) {
  test(`fork grants install before ${mode} exposure, independent of the stopped source`, async () => {
    const h = forkGrantHarness();
    const importing = deferred(), release = deferred();
    const views: unknown[] = [];
    h.port.attachResidentsSink?.(change => {
      if (change.residents.some(row => row.sessionId === "clone")) assert.equal(h.imported.has("clone"), true);
      views.push(change);
    });
    h.port.attachSessionSink?.(session => {
      if (session?.controller.publication()?.snapshot.sessionId === "clone") assert.equal(h.imported.has("clone"), true);
    });
    try {
      const source = (await h.port.start(context))!;
      h.state.streaming.add("fresh-1");
      await h.port.stageForkSecretTransfer!(source, "clone");
      assert.equal(source.controller.publication()?.snapshot.isStreaming, true);
      assert.equal(source.controller.publication()?.snapshot.sessionId, "fresh-1");
      assert.deepEqual(h.state.invokes, []);
      await h.port.evacuateResident!("fresh-1", { replaceActive: false });
      assert.equal(source.hello(), undefined);
      h.beforeImport(async () => { importing.resolve(); await release.promise; });
      const launch = mode === "context"
        ? h.port.openContextSession!(WORKSPACE_A, { kind: "resume", sessionId: "clone" })
        : h.port.switchSession!({ kind: "resume", sessionId: "clone" });
      await importing.promise;
      assert.equal(h.port.sessionFor!("clone"), undefined);
      assert.equal(h.port.listResidents!().residents.some(row => row.sessionId === "clone"), false);
      release.resolve();
      const clone = await launch;
      assert.equal(clone?.controller.publication()?.snapshot.sessionId, "clone");
      assert.deepEqual(h.calls.map(call => call.operation.kind), ["export", "prepare", "import"]);
      const prepare = h.calls[1]!.operation;
      assert.equal(prepare.kind, "prepare");
      if (prepare.kind === "prepare") assert.equal("grants" in prepare.binding, false);
      assert.doesNotMatch(JSON.stringify(views), /private-fixture-value|private-import-token|grants/);
    } finally { release.resolve(); await h.port.stop(); }
  });
}

for (const failure of ["prepare", "import", "workspace", "destination"] as const) {
  test(`a failed ${failure} handoff stops the unexposed candidate and cannot replay grants`, async () => {
    const h = forkGrantHarness();
    try {
      const source = (await h.port.start(context))!;
      await h.port.stageForkSecretTransfer!(source, "clone");
      if (failure === "prepare" || failure === "import") {
        const original = h.state.forkGrants!;
        h.state.forkGrants = async (id, operation) => {
          if (operation.kind === failure) {
            h.calls.push({ sessionId: id, operation });
            throw new Error("private-fixture-value private-import-token");
          }
          return original(id, operation);
        };
      }
      if (failure === "destination") h.state.snapshotPatch = { sessionId: "continued-clone" as SessionId, continuationOf: "clone" as SessionId };
      await assert.rejects(h.port.openContextSession!(failure === "workspace" ? WORKSPACE_B : WORKSPACE_A,
        { kind: "resume", sessionId: "clone" }), error => {
          assert.ok(error instanceof Error);
          assert.match(error.message, /secret authorization|秘密授权/);
          assert.doesNotMatch(error.message, /private-fixture-value|private-import-token/);
          return true;
        });
      assert.equal(h.port.isResident!("clone"), false);
      assert.equal(h.port.isResident!("continued-clone"), false);
      assert.ok(h.state.stopped.includes("clone"));
      assert.equal(h.imported.size, 0);
      assert.doesNotMatch(JSON.stringify(h.port.lastUnavailable?.()), /private-fixture-value|private-import-token/);
      const count = h.calls.length;
      h.state.snapshotPatch = {};
      await h.port.openContextSession!(WORKSPACE_A, { kind: "resume", sessionId: "clone" });
      assert.equal(h.calls.length, count);
      assert.equal(h.imported.size, 0); // Native reauthorization, never an automatic resend.
    } finally { await h.port.stop(); }
  });
}

test("fork grant memory is capped, expires within 60 seconds, and releases on discard/stop", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_800_000_000_000 });
  const h = forkGrantHarness();
  try {
    const source = (await h.port.start(context))!;
    h.setPackage(value => ({ ...value, expiresAt: Date.now() + 120_000 }));
    for (let index = 0; index < 32; index++) await h.port.stageForkSecretTransfer!(source, `clone-${index}`);
    await assert.rejects(h.port.stageForkSecretTransfer!(source, "overflow"));
    assert.equal(h.calls.length, 32);
    h.port.discardForkSecretTransfer!("clone-0");
    await h.port.stageForkSecretTransfer!(source, "replacement");
    t.mock.timers.tick(60_001);
    const count = h.calls.length;
    await h.port.openContextSession!(WORKSPACE_A, { kind: "resume", sessionId: "clone-1" });
    assert.equal(h.calls.length, count); assert.equal(h.imported.size, 0);
    await h.port.stageForkSecretTransfer!(source, "after-expiry");
    await h.port.stop();
    await h.port.start(context);
    await h.port.openContextSession!(WORKSPACE_A, { kind: "resume", sessionId: "after-expiry" });
    assert.equal(h.imported.size, 0);
  } finally { await h.port.stop(); }
});

test("expiry during prepare never sends an import or exposes the candidate", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_800_000_000_000 });
  const h = forkGrantHarness();
  try {
    const source = (await h.port.start(context))!;
    await h.port.stageForkSecretTransfer!(source, "clone");
    const original = h.state.forkGrants!;
    h.state.forkGrants = async (id, operation) => {
      const result = await original(id, operation);
      if (operation.kind === "prepare") t.mock.timers.tick(60_001);
      return result;
    };
    await assert.rejects(h.port.openContextSession!(WORKSPACE_A, { kind: "resume", sessionId: "clone" }));
    assert.deepEqual(h.calls.map(call => call.operation.kind), ["export", "prepare"]);
    assert.equal(h.port.isResident!("clone"), false);
    assert.ok(h.state.stopped.includes("clone"));
  } finally { await h.port.stop(); }
});

test("deleting the source clears its staged clones without a private import", async () => {
  const h = forkGrantHarness();
  try {
    const source = (await h.port.start(context))!;
    await h.port.stageForkSecretTransfer!(source, "clone");
    h.port.discardForkSecretTransfer!("fresh-1");
    await h.port.openContextSession!(WORKSPACE_A, { kind: "resume", sessionId: "clone" });
    assert.deepEqual(h.calls.map(call => call.operation.kind), ["export"]);
    assert.equal(h.imported.size, 0);
  } finally { await h.port.stop(); }
});

test("oversize and expired packages never survive staging; no-grant forks use no slot", async () => {
  const h = forkGrantHarness();
  try {
    const source = (await h.port.start(context))!;
    h.setPackage(value => ({ ...value, grants: [{ id: "big", value: "x".repeat(256 * 1024), ephemeral: true }] }));
    await assert.rejects(h.port.stageForkSecretTransfer!(source, "oversize"));
    h.setPackage(value => ({ ...value, expiresAt: Date.now() - 1 }));
    await assert.rejects(h.port.stageForkSecretTransfer!(source, "expired"));
    h.setPackage(() => null);
    for (let index = 0; index < 40; index++) await h.port.stageForkSecretTransfer!(source, `empty-${index}`);
    const count = h.calls.length;
    for (const sessionId of ["oversize", "expired", "empty-0"]) await h.port.openContextSession!(WORKSPACE_A, { kind: "resume", sessionId });
    assert.equal(h.calls.length, count); assert.equal(h.imported.size, 0);
  } finally { await h.port.stop(); }
});

test("a legacy Runtime receives no private export and still creates an unauthorised clone", async () => {
  const h = createHarness();
  try {
    const source = (await h.port.start(context))!;
    await h.port.stageForkSecretTransfer!(source, "clone");
    await h.port.openContextSession!(WORKSPACE_A, { kind: "resume", sessionId: "clone" });
    assert.deepEqual(h.state.invokes, []);
    assert.equal(h.port.isResident!("clone"), true);
  } finally { await h.port.stop(); }
});

test("project relocation fences launches until scoped residents stop and native work completes", async () => {
  const { port, state } = createHarness();
  await port.start(context);
  const nested = { workspaceId: "nested", cwd: join(WORKSPACE_A.cwd, "nested") };
  await port.openContextSession!(nested, { kind: "resume", sessionId: "nested-session" });
  await port.openContextSession!(WORKSPACE_B, { kind: "resume", sessionId: "other-session" });
  await assert.rejects(port.withWorkspaceMove!({ source: WORKSPACE_A.cwd, destination: WORKSPACE_B.cwd }, async () => {
    assert.fail("destination conflict must be checked before invoking the native move");
  }), /resident session/i);
  assert.deepEqual(state.stopped, []);

  const destination = join("C:/", "relocated");
  await port.withWorkspaceMove!({ source: WORKSPACE_A.cwd, destination }, async () => {
    assert.deepEqual(state.stopped, ["fresh-1", "nested-session"]);
    assert.equal(port.isResident?.("other-session"), true);
  });
  assert.equal(state.adopted.at(-1)?.cwd, destination);
  await port.switchSession!({ kind: "resume", sessionId: "fresh-1" });
  assert.equal(state.launchedIn.at(-1)?.cwd, destination);
  await port.stop();
});

test("new conversation Workers receive the explicitly selected model at launch", async () => {
  const h = createHarness();
  const selected: Array<string | undefined> = [];
  const factory = fakeWorkerFactory(h.state);
  const port = createDesktopRuntimeSessionPort({
    ownerId: "model-selection-test", sessionLeaseStore: new InMemorySessionLeaseStore(),
    workerPortFactory: input => { selected.push(input.model); return factory(input); },
  });
  try {
    await port.start(context);
    await port.openContextSession!(WORKSPACE_B, { kind: "fresh", model: "test/chosen" });
    await port.switchSession!({ kind: "fresh", model: "test/other" });
    assert.deepEqual(selected, [undefined, "test/chosen", "test/other"]);
    assert.equal(h.state.launchedIn[1]?.workspaceId, WORKSPACE_B.workspaceId);
  } finally { await port.stop(); }
});

test("explicit session launches validate options, honor writer leases, and reject resident duplication", async () => {
  const h = createHarness();
  const leases = new InMemorySessionLeaseStore();
  const factory = fakeWorkerFactory(h.state);
  const launches: Array<{ preset?: string; sessionId?: string }> = [];
  const port = createDesktopRuntimeSessionPort({ ownerId: "launch-options", sessionLeaseStore: leases,
    workerPortFactory: input => { launches.push(input); return factory(input); } });
  const sessionId = "aabbccdd-1122-3344-5566-778899aabbcc";
  const held = await leases.acquire({ sessionId, ownerId: "other-writer" });
  try {
    await port.start(context);
    for (const input of [{ preset: "--exec=evil" }, { preset: "good --exec evil" }, { sessionId: "../transcript" }, { sessionId: "--resume" }]) {
      await assert.rejects(port.switchSession!({ kind: "fresh", ...input }));
    }
    const before = h.state.launchedIn.length;
    await assert.rejects(port.switchSession!({ kind: "fresh", preset: "Review_fast-2", sessionId }));
    assert.equal(h.state.launchedIn.length, before, "a held writer lease must reject before worker start");
    await held.release();
    const result = await port.switchSession!({ kind: "fresh", preset: "Review_fast-2", sessionId });
    assert.equal(result?.controller.publication()?.snapshot.sessionId, sessionId);
    assert.equal(launches.at(-1)?.preset, "Review_fast-2");
    assert.equal(launches.at(-1)?.sessionId, sessionId);
    const count = launches.length;
    await assert.rejects(port.switchSession!({ kind: "fresh", sessionId }));
    assert.equal(launches.length, count, "a resident identity must not spawn twice");
  } finally { await held.release(); await port.stop(); }
});

test("pending scheduled prompts are counted across residents without becoming busy", async () => {
  const { port, state } = createHarness();
  state.snapshotPatch.scheduledPromptsCount = 2;
  try {
    await port.start(context);
    await port.switchSession!({ kind: "fresh" });
    assert.equal(port.scheduledPromptsCount?.(), 4);
    assert.equal(port.listResidents?.().residents.some(row => row.phase === "running" || row.phase === "compacting"), false);
    assert.equal(port.updateRestartBlocker?.(), undefined);
  } finally { await port.stop(); }
});

test("opening background conversation contexts preserves foreground and each worker workspace", async () => {
  const { port, state } = createHarness();
  try {
    await port.start(context);
    const active = port.listResidents!().activeSessionId;
    const first = await port.openContextSession!(WORKSPACE_A, { kind: "resume", sessionId: "context-a" });
    const second = await port.openContextSession!(WORKSPACE_B, { kind: "resume", sessionId: "context-b" });
    assert.equal(port.listResidents!().activeSessionId, active);
    assert.equal(port.sessionFor!("context-a"), first);
    assert.equal(port.sessionFor!("context-b", WORKSPACE_B.workspaceId), second);
    assert.equal(port.sessionFor!("context-b", WORKSPACE_A.workspaceId), undefined);
    assert.equal(await port.openContextSession!(WORKSPACE_A, { kind: "resume", sessionId: "context-a" }), first);
    assert.equal(state.launchedIn.find(row => row.sessionId === "context-b")?.cwd, WORKSPACE_B.cwd);
    assert.equal(state.stopped.length, 0);
  } finally { await port.stop(); }
});

for (const foreground of [false, true]) test(`forced context restart replaces only the ${foreground ? "foreground" : "background"} Worker`, async () => {
  const { port, state } = createHarness();
  const selected: Array<DesktopRuntimeSession | undefined> = [];
  port.attachSessionSink!(session => selected.push(session));
  try {
    const active = (await port.start(context))!;
    const background = (await port.openContextSession!(WORKSPACE_B, { kind: "resume", sessionId: "background" }))!;
    const target = foreground ? active : background;
    const workspace = foreground ? WORKSPACE_A : WORKSPACE_B;
    const sessionId = target.controller.publication()!.snapshot.sessionId;
    const intent = { kind: "resume" as const, sessionId };
    assert.equal(await port.openContextSession!(workspace, intent), target, "ordinary reconnect reuses the live Worker");
    const before = state.created.length;
    const next = (await port.openContextSession!(workspace, intent, { force: true }))!;
    assert.notEqual(next, target);
    assert.equal(next.controller.publication()!.snapshot.sessionId, sessionId);
    assert.ok(next.hello()!.runtimeEpoch > target.controller.publication()!.snapshot.runtimeEpoch);
    assert.deepEqual(state.stopped, [sessionId]);
    assert.equal(state.created.length, before + 1);
    assert.equal(port.sessionFor!(foreground ? "background" : "fresh-1"), foreground ? background : active);
    assert.equal(port.listResidents!().activeSessionId, "fresh-1");
    assert.deepEqual(selected, foreground ? [undefined, next] : []);
  } finally { await port.stop(); }
});

test("a conflicting context cannot force-restart or replace an unhealthy Worker in a different project", async () => {
  const { port, state } = createHarness();
  try {
    const active = await port.start(context);
    await assert.rejects(
      port.openContextSession!(WORKSPACE_B, { kind: "resume", sessionId: "fresh-1" }, { force: true }),
      SessionWorkspaceConflictError,
    );
    state.dead.add("fresh-1");
    await assert.rejects(
      port.openContextSession!(WORKSPACE_B, { kind: "resume", sessionId: "fresh-1" }),
      SessionWorkspaceConflictError,
    );
    assert.equal(port.sessionFor!("fresh-1", WORKSPACE_A.workspaceId), active);
    assert.equal(state.created.length, 1);
    assert.deepEqual(state.stopped, []);
    assert.equal(port.lastUnavailable?.(), undefined);
  } finally { await port.stop(); }
});

test("a same-directory context adopts the current registry identity without replacing its Worker", async () => {
  const { port, state } = createHarness();
  try {
    const active = await port.start(context);
    const target = { workspaceId: "replacement-id", cwd: join(WORKSPACE_A.cwd, ".") };
    assert.equal(await port.openContextSession!(target, { kind: "resume", sessionId: "fresh-1" }), active);
    assert.equal(port.sessionFor!("fresh-1", target.workspaceId), active);
    assert.equal(port.listResidents!().residents[0]!.workspaceId, target.workspaceId);
    assert.equal(state.created.length, 1);
    assert.deepEqual(state.stopped, []);
  } finally { await port.stop(); }
});

test("Windows case-only directory rename and project re-registration preserve the resident session", { skip: process.platform !== "win32" }, async () => {
  const profileDirectory = await mkdtemp(join(tmpdir(), "omp-project-reregister-"));
  const registry = new WorkspaceRegistry(join(profileDirectory, "workspaces.json"));
  const { port, state } = createHarness(undefined, undefined, registry);
  const originalPath = join(profileDirectory, "ProjectCase"), currentPath = join(profileDirectory, "projectcase");
  try {
    await mkdir(originalPath);
    const original = await registry.upsertByPath(originalPath);
    const session = await port.start({ ...context, profileDirectory, workspace: { workspaceId: original.workspaceId, cwd: original.canonicalPath } });
    const service = createOmpWorkspaceService({ registry, pickDirectory: async () => currentPath,
      onActivated: async row => { await port.rebind!({ workspaceId: row.workspaceId, cwd: row.canonicalPath }, { launchIfMissing: false }); },
      onDeactivated: async () => { await port.rebind!(undefined); },
    });
    await service.remove!({ workspaceId: original.workspaceId as never });
    await rename(originalPath, currentPath);
    const model = await service.openPath!({ path: currentPath });
    const current = registry.get(model.activeWorkspaceId!)!;
    assert.notEqual(current.workspaceId, original.workspaceId);
    assert.equal(port.sessionFor!("fresh-1", current.workspaceId), session);
    assert.equal(await port.openContextSession!({ workspaceId: current.workspaceId, cwd: current.canonicalPath }, { kind: "resume", sessionId: "fresh-1" }), session);
    assert.equal(state.created.length, 1);
    assert.deepEqual(state.stopped, []);
  } finally { await port.stop(); await rm(profileDirectory, { recursive: true, force: true }); }
});

for (const removed of [false, true]) test(`restart restoration ${removed ? "does not resurrect a removed project" : "resolves a re-registered project instead of its saved id"}`, async () => {
  const profileDirectory = await mkdtemp(join(tmpdir(), "omp-restore-workspace-"));
  const registry = new WorkspaceRegistry(join(profileDirectory, "workspaces.json"));
  const { port, state } = createHarness(undefined, undefined, registry);
  try {
    const projectPath = join(profileDirectory, "project"), fallbackPath = join(profileDirectory, "fallback");
    await mkdir(projectPath); await mkdir(fallbackPath);
    const old = await registry.upsertByPath(projectPath);
    await registry.remove(old.workspaceId);
    const current = removed ? undefined : await registry.upsertByPath(projectPath);
    const fallback = await registry.upsertByPath(fallbackPath);
    const restorePath = join(profileDirectory, "update-session-restore.json");
    await writeFile(restorePath, JSON.stringify({ activeSessionId: "saved", residents: [
      { sessionId: "saved", workspace: { workspaceId: old.workspaceId, cwd: old.canonicalPath } },
    ] }));
    const session = await port.start({ ...context, profileDirectory, workspace: { workspaceId: fallback.workspaceId, cwd: fallback.canonicalPath } });
    assert.ok(session);
    assert.ok(session.hello());
    assert.equal(state.launchedIn.length, 1);
    assert.equal(state.launchedIn[0]!.workspaceId, (current ?? fallback).workspaceId);
    if (current) {
      assert.equal(session.controller.publication()!.snapshot.sessionId, "saved");
      assert.equal(await port.openContextSession!({ workspaceId: current.workspaceId, cwd: current.canonicalPath }, { kind: "resume", sessionId: "saved" }), session);
    } else {
      assert.equal(port.isResident!("saved"), false);
      assert.equal(registry.list().some(row => row.canonicalPath === old.canonicalPath), false);
    }
    await assert.rejects(readFile(restorePath), /ENOENT/);
  } finally { await port.stop(); await rm(profileDirectory, { recursive: true, force: true }); }
});

test("model reads select only a healthy resident in the requested workspace", async () => {
  const { port, state } = createHarness();
  try {
    const first = await port.start(context);
    const recent = await port.openContextSession!(WORKSPACE_A, { kind: "resume", sessionId: "recent-a" });
    const other = await port.openContextSession!(WORKSPACE_B, { kind: "resume", sessionId: "recent-b" });
    await port.switchSession!({ kind: "resume", sessionId: "recent-a" });
    await port.switchSession!({ kind: "resume", sessionId: "recent-b" });
    const before = port.listResidents!();
    assert.equal(port.connectedSessionForWorkspace!(WORKSPACE_A.workspaceId), recent);
    assert.equal(port.connectedSessionForWorkspace!(WORKSPACE_B.workspaceId), other);
    assert.equal(port.connectedSessionForWorkspace!("missing-workspace"), undefined);
    assert.deepEqual(port.listResidents!().residents.map(row => row.sessionId), before.residents.map(row => row.sessionId));
    state.dead.add("recent-b");
    assert.equal(port.connectedSessionForWorkspace!(WORKSPACE_B.workspaceId), undefined);
    recent!.controller.publication = () => undefined;
    assert.equal(port.connectedSessionForWorkspace!(WORKSPACE_A.workspaceId), first);
    state.dead.add(first!.controller.publication()!.snapshot.sessionId);
    assert.equal(port.connectedSessionForWorkspace!(WORKSPACE_A.workspaceId), undefined);
    assert.equal(port.listResidents!().activeSessionId, before.activeSessionId);
    assert.equal(state.created.length, 3);
    assert.equal(state.stopped.length, 0);
  } finally { await port.stop(); }
});

test("model reads skip a stopping resident immediately while the lifecycle queue is occupied", async () => {
  const { state } = createHarness();
  const factory = fakeWorkerFactory(state);
  let releaseStop!: () => void, stopping!: () => void;
  const stopGate = new Promise<void>(resolve => { releaseStop = resolve; });
  const stopStarted = new Promise<void>(resolve => { stopping = resolve; });
  const port = createDesktopRuntimeSessionPort({
    sessionLeaseStore: new InMemorySessionLeaseStore(),
    workerPortFactory: input => {
      const worker = factory(input);
      return { ...worker, stop: async () => {
        if (input.resumeSessionId === "stopping-b") { stopping(); await stopGate; }
        await worker.stop();
      } };
    },
  });
  try {
    const active = await port.start(context);
    const background = await port.openContextSession!(WORKSPACE_B, { kind: "resume", sessionId: "stopping-b" });
    const before = port.listResidents!();
    const removal = port.evacuateResident!("stopping-b");
    await stopStarted;
    assert.ok(background!.hello(), "the stopping Worker has not disconnected yet");
    assert.equal(port.connectedSessionForWorkspace!(WORKSPACE_B.workspaceId), undefined);
    assert.equal(port.connectedSessionForWorkspace!(WORKSPACE_A.workspaceId), active);
    assert.equal(port.listResidents!().activeSessionId, before.activeSessionId);
    assert.equal(state.created.length, 2);
    releaseStop();
    await removal;
  } finally { releaseStop(); await port.stop(); }
});

function callbackHarness() {
  const workers: Array<{
    session: DesktopRuntimeSession;
    recover: (session: DesktopRuntimeSession | undefined) => void;
    disconnected: boolean;
    unavailable: boolean;
  }> = [];
  const port = createDesktopRuntimeSessionPort({
    sessionLeaseStore: new InMemorySessionLeaseStore(),
    workerPortFactory: ({ resumeSessionId, nextRuntimeEpoch }) => {
      const sessionId = resumeSessionId ?? `callback-${workers.length + 1}`;
      const epoch = nextRuntimeEpoch();
      let sink: ((session: DesktopRuntimeSession | undefined) => void) | undefined;
      const worker = {
        disconnected: false,
        unavailable: false,
        session: undefined as unknown as DesktopRuntimeSession,
        recover: (session: DesktopRuntimeSession | undefined) => sink?.(session),
      };
      worker.session = callbackSession(sessionId, epoch, () => !worker.disconnected);
      workers.push(worker);
      return {
        async start() {
          // A factory is allowed to notify before launch admission populated
          // the residents map. That must not replace the previously bound view.
          sink?.(worker.session);
          return worker.session;
        },
        async stop() { worker.disconnected = true; sink?.(undefined); },
        attachSessionSink(listener) { sink = listener; },
        lastDisconnect: () => worker.disconnected ? { code: "pipe-closed", reason: "Worker disconnected" } : undefined,
        lastUnavailable: () => worker.unavailable ? { code: "launch-failed", reason: "Worker recovery failed" } : undefined,
      } satisfies DesktopRuntimeSessionPort;
    },
  });
  return { port, workers };
}

function callbackSession(sessionId: string, epoch: number, live = () => true, runtimeId = `runtime-${sessionId}`): DesktopRuntimeSession {
  const current = { ...snapshot(sessionId, epoch), runtimeId: runtimeId as OperatorStateSnapshot["runtimeId"] };
  return {
    controller: { publication: () => ({ commitSeq: 1, publishedAt: T0, snapshot: current, terminalOutcomes: [] }) },
    hello: () => live() ? { runtimeId: current.runtimeId, runtimeEpoch: epoch, classification: "managed" } : undefined,
    capabilityManifest: () => undefined,
    commandManifest: () => undefined,
    onPublication: () => () => undefined,
  } as unknown as DesktopRuntimeSession;
}

test("Worker callbacks update only their owner and cannot bind a background or unregistered Session", async () => {
  const { port, workers } = callbackHarness();
  const bindings: Array<DesktopRuntimeSession | undefined> = [];
  port.attachSessionSink?.(session => bindings.push(session));
  try {
    await port.start(context);
    await port.switchSession?.({ kind: "fresh" });
    assert.deepEqual(bindings, [], "launch return owns initial selection, not early callbacks");
    const [background, active] = workers;
    assert.ok(background && active);
    active.disconnected = true;
    active.unavailable = true;
    active.recover(undefined);
    const disconnect = port.lastDisconnect?.();
    const unavailable = port.lastUnavailable?.();
    assert.deepEqual(bindings, [undefined]);

    background.recover(callbackSession("callback-1", 3));
    background.recover(undefined);
    assert.deepEqual(bindings, [undefined]);
    assert.deepEqual(port.lastDisconnect?.(), disconnect);
    assert.deepEqual(port.lastUnavailable?.(), unavailable);
    assert.equal(port.listResidents?.().activeSessionId, "callback-2");
    const selected = await port.switchSession?.({ kind: "resume", sessionId: "callback-1" });
    assert.equal(selected?.hello()?.runtimeEpoch, 3, "background recovery updates the owning resident");

    const same = selected!;
    background.recover(same);
    const changed = callbackSession("callback-1", 4, () => true, "replacement-runtime");
    background.recover(changed);
    assert.deepEqual(bindings, [undefined, same, changed]);
    assert.equal(port.lastUnavailable?.(), undefined);
    assert.equal(port.lastDisconnect?.(), undefined);

    background.recover(callbackSession("callback-2", 5));
    assert.equal(bindings.at(-1), undefined, "a different Session identity stays fenced");
    assert.equal(port.lastUnavailable?.()?.code, "launch-failed");
    assert.equal(port.listResidents?.().activeSessionId, "callback-1");
    assert.equal(active.session.hello(), undefined);

    await port.evacuateResident?.("callback-2");
    const count = bindings.length;
    active.recover(callbackSession("callback-2", 6));
    active.recover(undefined);
    assert.equal(bindings.length, count, "disposed callbacks cannot replace or clear the active view");
  } finally { await port.stop(); }
});

test("update restart persists and restores resident sessions with their original workspaces", async () => {
  const profileDirectory = await mkdtemp(join(tmpdir(), "omp-restart-residents-"));
  const first = createHarness(), second = createHarness();
  const launch = { ...context, profileDirectory };
  try {
    await first.port.start(launch);
    await first.port.rebind?.(WORKSPACE_B);
    const before = first.port.listResidents!().residents.map(r => r.sessionId).sort();
    await first.port.prepareRestart?.();
    const stored = JSON.parse(await readFile(join(profileDirectory, "update-session-restore.json"), "utf8"));
    assert.deepEqual(stored.residents.map((r: { sessionId: string }) => r.sessionId).sort(), before);
    await assert.rejects(() => first.port.switchSession!({ kind: "fresh" }), /restarting/);
    await first.port.stop();
    await second.port.start(launch);
    assert.deepEqual(second.port.listResidents!().residents.map(r => r.sessionId).sort(), before);
    assert.deepEqual(second.state.launchedIn.map(r => r.workspaceId).sort(), ["workspace-a", "workspace-b"]);
    await assert.rejects(readFile(join(profileDirectory, "update-session-restore.json")), /ENOENT/);
  } finally { await first.port.stop(); await second.port.stop(); await rm(profileDirectory, { recursive: true, force: true }); }
});

test("a failed restart preparation keeps the Runtime usable and retains the restore intent", async () => {
  const profileDirectory = await mkdtemp(join(tmpdir(), "omp-restart-failed-"));
  const { port, state } = createHarness();
  try {
    await port.start({ ...context, profileDirectory });
    const resident = port.listResidents!().residents[0]!;
    state.failStop.add(resident.sessionId);
    await assert.rejects(port.prepareRestart!(), /stop failed/);
    // The restart guard must not latch: the Runtime keeps serving lifecycle calls.
    const resumed = await port.switchSession!({ kind: "resume", sessionId: resident.sessionId });
    assert.equal(resumed?.controller.publication()?.snapshot.sessionId, resident.sessionId);
    assert.deepEqual(port.listResidents!().residents.map(r => r.sessionId), [resident.sessionId]);
    const stored = JSON.parse(await readFile(join(profileDirectory, "update-session-restore.json"), "utf8"));
    assert.deepEqual(stored.residents.map((r: { sessionId: string }) => r.sessionId), [resident.sessionId]);
  } finally { state.failStop.clear(); await port.stop(); await rm(profileDirectory, { recursive: true, force: true }); }
});

test("update restart postpones interactions, queued commands and background work without stopping residents", async () => {
  const profileDirectory = await mkdtemp(join(tmpdir(), "omp-restart-blocked-"));
  const { port, state } = createHarness();
  const blockers: Array<[Partial<OperatorStateSnapshot>, RegExp]> = [
    [{ isStreaming: true }, /Tasks are still running/],
    [{ isCompacting: true }, /compacting/],
    [{ pendingInteraction: { interactionId: "approval" } as never }, /interactions/],
    [{ plan: { status: "review" } as never }, /plan review/],
    [{ pendingMessages: 1 }, /Queued messages/],
    [{ activeCommandIds: ["command" as never] }, /Commands/],
    ...["starting", "running", "reviving"].map(status => [
      { agents: [{ status, activeJobIds: [] }] as never }, /Background tasks/,
    ] as [Partial<OperatorStateSnapshot>, RegExp]),
    [{ agents: [{ status: "idle", activeJobIds: ["job"] }] as never }, /Background tasks/],
    ...["queued", "running"].map(status => [
      { jobs: [{ status }] as never }, /Background tasks/,
    ] as [Partial<OperatorStateSnapshot>, RegExp]),
  ];
  try {
    await port.start({ ...context, profileDirectory });
    await port.rebind?.(WORKSPACE_B);
    for (const [patch, message] of blockers) {
      state.snapshotPatch = patch;
      assert.match(port.updateRestartBlocker!()!, message);
      await assert.rejects(() => port.prepareRestart!(
        () => assert.fail("a blocked restart must not begin shutdown"),
      ), error => error instanceof UpdateRestartBlockedError && message.test(error.message));
      assert.deepEqual(state.stopped, []);
    }
    // A session that is merely open keeps its root agent registered as
    // `running`; that registration default is not work and must not hold the
    // update back. The turn in flight is covered by `isStreaming` instead.
    state.snapshotPatch = { agents: [{ agentId: "Main", kind: "main", displayName: "Main", status: "running", hasLiveSession: true, activeJobIds: [] }] as never };
    assert.equal(port.updateRestartBlocker!(), undefined);
    // A subagent that lost its session cannot still be working.
    state.snapshotPatch = { agents: [{ agentId: "Ghost", kind: "sub", displayName: "Ghost", status: "running", hasLiveSession: false, activeJobIds: [] }] as never };
    assert.equal(port.updateRestartBlocker!(), undefined);
    // A live subagent and a queued job still postpone the restart, and the
    // message names them so the user knows what to finish.
    state.snapshotPatch = { agents: [{ agentId: "Worker", kind: "sub", displayName: "Worker", status: "running", hasLiveSession: true, activeJobIds: [] }] as never };
    assert.match(port.updateRestartBlocker!()!, /Worker/);
    state.snapshotPatch = { jobs: [{ jobId: "job-1", label: "npm run dev", status: "running" }] as never };
    assert.match(port.updateRestartBlocker!()!, /npm run dev/);
    state.snapshotPatch = {};
    assert.equal(port.updateRestartBlocker!(), undefined);
    let began = false;
    await port.prepareRestart!(async () => {
      assert.equal(JSON.parse(await readFile(join(profileDirectory, "update-session-restore.json"), "utf8")).residents.length, 2);
      assert.deepEqual(state.stopped, []);
      began = true;
    });
    assert.equal(began, true);
    assert.equal(state.stopped.length, 2);
  } finally { await port.stop(); await rm(profileDirectory, { recursive: true, force: true }); }
});

test("a postponed restart discards restore intent so a normal start follows the latest workspace", async () => {
  const profileDirectory = await mkdtemp(join(tmpdir(), "omp-restart-postponed-"));
  const first = createHarness(), second = createHarness();
  const restorePath = join(profileDirectory, "update-session-restore.json");
  try {
    await first.port.start({ ...context, profileDirectory });
    await assert.rejects(() => first.port.prepareRestart!(async () => {
      // The final facade check finds a command accepted during the file write.
      assert.equal(JSON.parse(await readFile(restorePath, "utf8")).residents[0].workspace.workspaceId, WORKSPACE_A.workspaceId);
      throw new UpdateRestartBlockedError("仍有命令未完成，请完成后重启更新");
    }), UpdateRestartBlockedError);
    assert.deepEqual(first.state.stopped, []);
    await assert.rejects(readFile(restorePath), /ENOENT/);

    await first.port.rebind?.(WORKSPACE_B);
    await first.port.stop();
    await second.port.start({ ...context, profileDirectory, workspace: WORKSPACE_B });
    assert.deepEqual(second.state.launchedIn.map(row => row.workspaceId), [WORKSPACE_B.workspaceId]);
  } finally { await first.port.stop(); await second.port.stop(); await rm(profileDirectory, { recursive: true, force: true }); }
});

test("update restoration isolates missing sessions and keeps healthy residents usable", async () => {
  const profileDirectory = await mkdtemp(join(tmpdir(), "omp-restart-partial-"));
  const { port, state } = createHarness();
  const restorePath = join(profileDirectory, "update-session-restore.json");
  const unavailable = { sessionId: "missing", workspace: WORKSPACE_B };
  try {
    await writeFile(restorePath, JSON.stringify({ activeSessionId: "healthy", residents: [
      unavailable, { sessionId: "healthy", workspace: WORKSPACE_A },
    ] }));
    state.failStartEpoch.add(1);
    const session = await port.start({ ...context, profileDirectory });
    assert.equal(session?.controller.publication()?.snapshot.sessionId, "healthy");
    assert.deepEqual(port.listResidents!().residents.map(r => r.sessionId), ["healthy"]);
    assert.equal(port.lastUnavailable?.(), undefined);
    await assert.rejects(readFile(restorePath), /ENOENT/);
    const diagnostics = (await readdir(profileDirectory)).find(name => name.startsWith("update-session-restore.failed-"))!;
    assert.deepEqual(JSON.parse(await readFile(join(profileDirectory, diagnostics), "utf8")).residents, [unavailable]);
    await port.stop();
    await port.start({ ...context, profileDirectory });
    assert.equal(state.created.filter(row => row.sessionId === "missing").length, 1);
  } finally { await port.stop(); await rm(profileDirectory, { recursive: true, force: true }); }
});

for (const freshFails of [false, true]) {
  test(`update restoration ${freshFails ? "retains intent for Runtime rollback" : "opens a fresh session when every saved session is stale"}`, async () => {
    const profileDirectory = await mkdtemp(join(tmpdir(), "omp-restart-stale-"));
    const { port, state } = createHarness();
    const restorePath = join(profileDirectory, "update-session-restore.json");
    const restore = { activeSessionId: "missing", residents: [{ sessionId: "missing", workspace: WORKSPACE_A }] };
    try {
      await writeFile(restorePath, JSON.stringify(restore));
      state.failStartEpoch.add(1);
      if (freshFails) state.failStartEpoch.add(2);
      if (freshFails) {
        await assert.rejects(port.start({ ...context, profileDirectory }), /start failed/);
        assert.deepEqual(JSON.parse(await readFile(restorePath, "utf8")), restore);
      } else {
        assert.ok(await port.start({ ...context, profileDirectory }));
        await assert.rejects(readFile(restorePath), /ENOENT/);
      }
    } finally { await port.stop(); await rm(profileDirectory, { recursive: true, force: true }); }
  });
}

test("maintenance stops every idle worker, restores session cwd and selects the original view on the new version", async () => {
  const { port, state } = createHarness();
  try {
    await port.start(context);
    await port.rebind?.(WORKSPACE_B);
    await port.rebind?.(WORKSPACE_A);
    const result = await port.withRuntimeMaintenance?.(async () => {
      // Reselecting the first Worker must not shut down its shared daemon ahead of the second.
      assert.deepEqual(state.stopped, ["fresh-2", "fresh-1"]);
      assert.equal(port.listResidents?.().residents.length, 0);
      state.runtimeVersion = "2.0.0";
      return "installed";
    }, () => "2.0.0");
    assert.equal(result, "installed");
    assert.equal(state.created.length, 4);
    assert.deepEqual(state.launchedIn.slice(2), state.launchedIn.slice(0, 2));
    assert.equal(port.listResidents?.().activeSessionId, "fresh-1");
    assert.equal((await port.ensure?.())?.hello()?.runtimeVersion, "2.0.0");
  } finally { await port.stop(); }
});

test("maintenance rejects a busy background worker before invoking installation", async () => {
  const { port, state } = createHarness();
  try {
    await port.start(context);
    await port.rebind?.(WORKSPACE_B);
    state.streaming.add("fresh-1");
    let installed = false;
    await assert.rejects(port.withRuntimeMaintenance!(async () => { installed = true; }), /Finish active sessions/);
    assert.equal(installed, false);
    assert.deepEqual(state.stopped, []);
  } finally { await port.stop(); }
});

test("failed installation restores the previous sessions and reports failure", async () => {
  const { port, state } = createHarness();
  try {
    await port.start(context);
    await assert.rejects(port.withRuntimeMaintenance!(async () => { throw new Error("activation failed"); }), /activation failed/);
    assert.equal(state.created.length, 2);
    assert.equal(port.listResidents?.().activeSessionId, "fresh-1");
    assert.equal((await port.ensure?.())?.hello()?.runtimeVersion, "1.0.0");
  } finally { await port.stop(); }
});

test("failed candidate session startup restores the previous Runtime and original sessions", async () => {
  const { port, state } = createHarness();
  try {
    await port.start(context);
    await port.rebind?.(WORKSPACE_B);
    await port.rebind?.(WORKSPACE_A);
    await assert.rejects(port.withRuntimeMaintenance!(async () => {
      state.runtimeVersion = "unexpected-candidate";
    }, () => "2.0.0", undefined, async () => {
      assert.equal(port.listResidents?.().residents.length, 0);
      state.runtimeVersion = "1.0.0";
      return "1.0.0";
    }), /previous Runtime and sessions were restored/);
    assert.equal(port.listResidents?.().residents.length, 2);
    assert.equal(port.listResidents?.().activeSessionId, "fresh-1");
    assert.deepEqual(state.launchedIn.slice(-2), state.launchedIn.slice(0, 2));
    assert.equal((await port.ensure?.())?.hello()?.runtimeVersion, "1.0.0");
  } finally { await port.stop(); }
});

test("maintenance rejects pending interactions, queued messages and background agent work", async () => {
  const patches: Array<Partial<OperatorStateSnapshot>> = [
    { pendingMessages: 1 }, { activeCommandIds: ["command" as never] },
    { plan: { status: "review" } as never },
    ...["starting", "running", "reviving"].map((status) => ({ agents: [{ status, activeJobIds: [] }] as never })),
    { agents: [{ status: "idle", activeJobIds: ["job"] }] as never },
    ...["queued", "running"].map((status) => ({ jobs: [{ status }] as never })),
  ];
  for (const patch of patches) {
    const { port, state } = createHarness();
    try {
      await port.start(context);
      state.snapshotPatch = patch;
      await assert.rejects(port.withRuntimeMaintenance!(async () => { assert.fail("must not install while work is active"); }), /Finish active sessions/);
      assert.deepEqual(state.stopped, []);
    } finally { await port.stop(); }
  }
});

test("maintenance rejects a restored worker reporting the wrong Runtime version", async () => {
  const { port } = createHarness();
  try {
    await port.start(context);
    await assert.rejects(port.withRuntimeMaintenance!(async () => undefined, () => "2.0.0"), /could not restore all sessions/);
    assert.equal(port.listResidents?.().residents.length, 0);
  } finally { await port.stop(); }
});

test("workspace and session changes wait until Runtime maintenance finishes", async () => {
  const { port, state } = createHarness();
  try {
    await port.start(context);
    let finish!: () => void;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    const update = port.withRuntimeMaintenance!(async () => { entered(); await gate; state.runtimeVersion = "2.0.0"; }, () => "2.0.0");
    await started;
    const change = port.rebind!(WORKSPACE_B);
    assert.equal(state.created.length, 1);
    finish();
    await update;
    assert.equal((await change)?.hello()?.runtimeVersion, "2.0.0");
    assert.deepEqual(state.created.map((row) => row.sessionId), ["fresh-1", "fresh-1", "fresh-2"]);
  } finally { await port.stop(); }
});

test("rebind to another workspace keeps the previous project's Workers resident", async () => {
  const { port, state } = createHarness();
  const inA = await port.start(context);
  assert.equal(inA?.controller.publication()?.snapshot.sessionId, "fresh-1");
  const inB = await port.rebind?.(WORKSPACE_B);
  assert.equal(inB?.controller.publication()?.snapshot.sessionId, "fresh-2");
  // The whole point: opening B does not stop A's Worker.
  assert.deepEqual(state.stopped, []);
  assert.equal(port.isResident?.("fresh-1"), true);
  assert.equal(port.isResident?.("fresh-2"), true);
  assert.deepEqual(state.launchedIn, [
    { sessionId: "fresh-1", workspaceId: "workspace-a", cwd: "C:/workspace" },
    { sessionId: "fresh-2", workspaceId: "workspace-b", cwd: "C:/other" },
  ]);
  await port.stop();
});

test("rebind back to a resident workspace selects its Worker without spawning", async () => {
  const { port, state } = createHarness();
  const inA = await port.start(context);
  await port.rebind?.(WORKSPACE_B);
  const backInA = await port.rebind?.(WORKSPACE_A);
  assert.equal(backInA, inA);
  assert.equal(state.created.length, 2);
  assert.deepEqual(state.stopped, []);
  await port.stop();
});

test("read-only workspace rebind adopts cwd without cold-starting a Worker", async () => {
  const { port, state } = createHarness();
  await port.start(context);
  const inB = await port.rebind?.(WORKSPACE_B, { launchIfMissing: false });
  assert.equal(inB, undefined);
  assert.equal(state.created.length, 1);
  assert.deepEqual(state.adopted.at(-1), WORKSPACE_B);
  assert.equal(port.listResidents?.().activeSessionId, undefined);
  assert.equal(port.lastDisconnect?.(), undefined);
  assert.equal(port.lastUnavailable?.(), undefined);
  const fresh = await port.switchSession?.({ kind: "fresh" });
  assert.equal(fresh?.controller.publication()?.snapshot.sessionId, "fresh-2");
  assert.deepEqual(state.launchedIn.at(-1), {
    sessionId: "fresh-2",
    workspaceId: "workspace-b",
    cwd: "C:/other",
  });
  await port.stop();
});

test("hasResidentForWorkspace reports live Workers per workspace", async () => {
  const { port, state } = createHarness();
  await port.start(context);
  assert.equal(port.hasResidentForWorkspace?.("workspace-a"), true);
  assert.equal(port.hasResidentForWorkspace?.("workspace-b"), false);
  await port.rebind?.(WORKSPACE_B);
  assert.equal(port.hasResidentForWorkspace?.("workspace-b"), true);
  // A Worker whose hello is gone no longer counts as resident, so the
  // composition treats the next rebind as a restart rather than a switch.
  state.dead.add("fresh-1");
  assert.equal(port.hasResidentForWorkspace?.("workspace-a"), false);
  await port.stop();
});

test("active lease loss clears the facade Session when Worker relaunch fails", async () => {
  let failNextHeartbeat = true;
  let leaseEpoch = 0;
  const leaseStore: SessionLeaseStore = {
    acquire({ sessionId, ownerId }) {
      leaseEpoch += 1;
      return {
        sessionId,
        ownerId,
        leaseEpoch,
        heartbeat: async () => {
          if (!failNextHeartbeat) return;
          failNextHeartbeat = false;
          throw new Error("lease heartbeat failed");
        },
        release: () => undefined,
      };
    },
  };
  const state = {
    created: [] as Array<{ sessionId: string; epoch: number }>,
    stopped: [] as string[],
    streaming: new Set<string>(),
    failInvoke: new Set<string>(),
    dead: new Set<string>(),
    failStartEpoch: new Set([2]),
    invokes: [] as Array<{ sessionId: string; operation: StudioOperation }>,
    launchedIn: [] as Array<{ sessionId: string; workspaceId: string; cwd: string }>,
  };
  const port = createDesktopRuntimeSessionPort({
    ownerId: "broker-lease-loss-test",
    sessionLeaseStore: leaseStore,
    leaseHeartbeatIntervalMs: 5,
    workerPortFactory: fakeWorkerFactory(state),
  });
  const sink: Array<DesktopRuntimeSession | undefined> = [];
  port.attachSessionSink?.((session) => sink.push(session));
  await port.start(context);
  await waitFor(() => state.created.length >= 2);

  assert.deepEqual(sink, [undefined]);
  assert.equal(port.isResident?.("fresh-1"), false);
  assert.equal(port.listResidents?.().activeSessionId, undefined);
  assert.deepEqual(state.stopped, ["fresh-1", "fresh-1"]);
  assert.deepEqual(state.created, [
    { sessionId: "fresh-1", epoch: 1 },
    { sessionId: "fresh-1", epoch: 2 },
  ]);
  await port.stop();
});

test("rebind replaces a dead Worker of the target workspace only", async () => {
  const { port, state } = createHarness();
  await port.start(context);
  await port.rebind?.(WORKSPACE_B);
  state.dead.add("fresh-1");
  const relaunched = await port.rebind?.(WORKSPACE_A);
  assert.equal(relaunched?.controller.publication()?.snapshot.sessionId, "fresh-3");
  assert.deepEqual(state.stopped, ["fresh-1"]);
  assert.equal(port.isResident?.("fresh-2"), true);
  assert.deepEqual(
    state.launchedIn.filter((entry) => entry.sessionId === "fresh-3"),
    [{ sessionId: "fresh-3", workspaceId: "workspace-a", cwd: "C:/workspace" }],
  );
  await port.stop();
});

test("a fresh Session lands in the workspace currently bound to the view", async () => {
  const { port, state } = createHarness();
  await port.start(context);
  await port.rebind?.(WORKSPACE_B);
  await port.switchSession?.({ kind: "fresh" });
  assert.deepEqual(
    state.launchedIn.filter((entry) => entry.sessionId === "fresh-3"),
    [{ sessionId: "fresh-3", workspaceId: "workspace-b", cwd: "C:/other" }],
  );
  await port.stop();
});

test("resuming a Session of another project moves the active workspace with it", async () => {
  const { port, state } = createHarness();
  await port.start(context); // fresh-1 in A
  await port.rebind?.(WORKSPACE_B); // fresh-2 in B
  state.adopted.length = 0;
  await port.switchSession?.({ kind: "resume", sessionId: "fresh-1" });
  assert.deepEqual(state.adopted, [WORKSPACE_A]);
  // A subsequent fresh Session must follow the adopted workspace, not B.
  await port.switchSession?.({ kind: "fresh" });
  assert.deepEqual(
    state.launchedIn.filter((entry) => entry.sessionId === "fresh-3"),
    [{ sessionId: "fresh-3", workspaceId: "workspace-a", cwd: "C:/workspace" }],
  );
  await port.stop();
});

test("relaunching a dead resident keeps it in its own workspace", async () => {
  const { port, state } = createHarness();
  await port.start(context); // fresh-1 in A
  await port.rebind?.(WORKSPACE_B); // fresh-2 in B, active workspace is B
  state.dead.add("fresh-1");
  await port.switchSession?.({ kind: "resume", sessionId: "fresh-1" });
  assert.deepEqual(state.stopped, ["fresh-1"]);
  assert.deepEqual(
    state.launchedIn.filter((entry) => entry.sessionId === "fresh-1"),
    [
      { sessionId: "fresh-1", workspaceId: "workspace-a", cwd: "C:/workspace" },
      { sessionId: "fresh-1", workspaceId: "workspace-a", cwd: "C:/workspace" },
    ],
  );
  await port.stop();
});

test("evacuating the active Session relaunches inside its own workspace", async () => {
  const { port, state } = createHarness();
  await port.start(context); // fresh-1 in A
  await port.rebind?.(WORKSPACE_B); // fresh-2 in B is active
  const result = await port.evacuateResident?.("fresh-2");
  assert.equal(result?.found, true);
  assert.equal(result?.active?.controller.publication()?.snapshot.sessionId, "fresh-3");
  assert.deepEqual(
    state.launchedIn.filter((entry) => entry.sessionId === "fresh-3"),
    [{ sessionId: "fresh-3", workspaceId: "workspace-b", cwd: "C:/other" }],
  );
  assert.equal(port.isResident?.("fresh-1"), true);
  await port.stop();
});

test("evacuating the active Session publishes one atomic replacement handoff", async () => {
  const { port } = createHarness();
  await port.start(context); // fresh-1
  const sessionTransitions: Array<string | undefined> = [];
  const residentTransitions: Array<{ active?: string; sessions: string[] }> = [];
  port.attachSessionSink?.((session) => {
    sessionTransitions.push(session?.controller.publication()?.snapshot.sessionId);
  });
  const unsubscribe = port.attachResidentsSink?.((model) => {
    residentTransitions.push({
      ...(model.activeSessionId === undefined ? {} : { active: String(model.activeSessionId) }),
      sessions: model.residents.map((resident) => String(resident.sessionId)),
    });
  });
  residentTransitions.length = 0; // discard the sink's initial snapshot

  const result = await port.evacuateResident?.("fresh-1");

  assert.equal(result?.active?.controller.publication()?.snapshot.sessionId, "fresh-2");
  assert.deepEqual(sessionTransitions, [undefined, "fresh-2"]);
  assert.deepEqual(residentTransitions, [{ active: "fresh-2", sessions: ["fresh-2"] }]);
  unsubscribe?.();
  await port.stop();
});

test("deleting a project's active Session leaves its workspace without a replacement worker", async () => {
  const { port, state } = createHarness();
  await port.start(context);
  await port.rebind?.(WORKSPACE_B);

  assert.deepEqual(await port.evacuateResident?.("fresh-2", { replaceActive: false }), { found: true });
  assert.equal(port.listResidents?.().activeSessionId, undefined);
  assert.deepEqual(state.launchedIn.map(worker => worker.sessionId), ["fresh-1", "fresh-2"]);
  assert.equal(port.isResident?.("fresh-1"), true);
  await port.stop();
});

test("a failed active Session replacement still publishes the real empty state", async () => {
  const { port, state } = createHarness();
  await port.start(context); // fresh-1, epoch 1
  state.failStartEpoch.add(2);
  const sessionTransitions: Array<string | undefined> = [];
  const residentTransitions: Array<{ active?: string; sessions: string[] }> = [];
  port.attachSessionSink?.((session) => {
    sessionTransitions.push(session?.controller.publication()?.snapshot.sessionId);
  });
  const unsubscribe = port.attachResidentsSink?.((model) => {
    residentTransitions.push({
      ...(model.activeSessionId === undefined ? {} : { active: String(model.activeSessionId) }),
      sessions: model.residents.map((resident) => String(resident.sessionId)),
    });
  });
  residentTransitions.length = 0;

  await assert.rejects(() => port.evacuateResident!("fresh-1"), /start failed/u);

  assert.deepEqual(sessionTransitions, [undefined]);
  assert.deepEqual(residentTransitions, [{ sessions: [] }]);
  unsubscribe?.();
  await port.stop();
});

test("force ensure relaunches the active Session in its own workspace", async () => {
  const { port, state } = createHarness();
  await port.start(context); // fresh-1 in A
  await port.rebind?.(WORKSPACE_B); // fresh-2 in B is active
  await port.ensure?.({ force: true });
  assert.deepEqual(state.stopped, ["fresh-2"]);
  assert.deepEqual(
    state.launchedIn.filter((entry) => entry.sessionId === "fresh-2"),
    [
      { sessionId: "fresh-2", workspaceId: "workspace-b", cwd: "C:/other" },
      { sessionId: "fresh-2", workspaceId: "workspace-b", cwd: "C:/other" },
    ],
  );
  assert.equal(port.isResident?.("fresh-1"), true);
  await port.stop();
});

test("capacity never evicts a background Runtime Worker", async () => {
  const { port, state } = createHarness(3);
  await port.start(context); // fresh-1 in A
  await port.switchSession?.({ kind: "fresh" }); // fresh-2 in A
  await port.rebind?.(WORKSPACE_B); // fresh-3 in B, B is active
  await assert.rejects(() => port.switchSession!({ kind: "fresh" }), /no Runtime Worker may be evicted/);
  assert.deepEqual(state.stopped, []);
  await port.stop();
});

test("desktop multi-session port keeps A and B resident when selecting A again", async () => {
  const { port, state } = createHarness();
  const fresh = await port.start(context);
  assert.equal(fresh?.controller.publication()?.snapshot.sessionId, "fresh-1");
  const sessionB = await port.switchSession?.({ kind: "resume", sessionId: "session-b" });
  const sessionA = await port.switchSession?.({ kind: "resume", sessionId: "fresh-1" });
  assert.equal(sessionB?.controller.publication()?.snapshot.sessionId, "session-b");
  assert.equal(sessionA, fresh);
  assert.deepEqual(state.created, [
    { sessionId: "fresh-1", epoch: 1 },
    { sessionId: "session-b", epoch: 2 },
  ]);
  assert.deepEqual(state.stopped, []);
  await port.stop();
  assert.deepEqual(new Set(state.stopped), new Set(["fresh-1", "session-b"]));
});

test("capacity rejects without stopping the least-recently-selected idle background Session", async () => {
  const { port, state } = createHarness(2);
  await port.start(context);
  await port.switchSession?.({ kind: "resume", sessionId: "session-b" });
  await assert.rejects(() => port.switchSession!({ kind: "resume", sessionId: "session-c" }), /no Runtime Worker may be evicted/);
  assert.deepEqual(state.stopped, []);
  assert.deepEqual(state.created.map((entry) => entry.sessionId), ["fresh-1", "session-b"]);
  await port.stop();
});

test("capacity never evicts a streaming background Session", async () => {
  const { port, state } = createHarness(2);
  state.streaming.add("fresh-1");
  await port.start(context);
  await port.switchSession?.({ kind: "resume", sessionId: "session-b" });
  await assert.rejects(
    () => port.switchSession!({ kind: "resume", sessionId: "session-c" }),
    /capacity is exhausted/,
  );
  assert.deepEqual(state.stopped, []);
  assert.deepEqual(state.created.map((entry) => entry.sessionId), ["fresh-1", "session-b"]);
  await port.stop();
});

test("default Worker residency has no application-level count cap", async () => {
  const { port, state } = createHarness();
  await port.start(context);
  await port.switchSession?.({ kind: "resume", sessionId: "session-b" });
  await port.switchSession?.({ kind: "resume", sessionId: "session-c" });
  await port.switchSession?.({ kind: "resume", sessionId: "session-d" });
  assert.equal(state.created.length, 4);
  assert.deepEqual(state.stopped, []);
  await port.stop();
});

test("completed idle background Workers remain attached while Runtime owns parking", async () => {
  const { port, state } = createHarness();
  await port.start(context);
  await port.switchSession?.({ kind: "resume", sessionId: "session-b" });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(state.stopped, []);
  assert.equal(port.isResident?.("fresh-1"), true);
  await port.stop();
});

test("the active idle Runtime stays resident while OMP workers own memory parking", async () => {
  const { port, state } = createHarness();
  await port.start(context);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(state.stopped, []);
  assert.equal(port.listResidents?.().activeSessionId, "fresh-1");
  assert.deepEqual(port.listResidents?.().residents.map((resident) => resident.sessionId), ["fresh-1"]);
  assert.deepEqual(state.created.map((entry) => entry.sessionId), ["fresh-1"]);
  await port.stop();
});

test("background Runtime stays resident while its Worker is streaming or idle", async () => {
  const { port, state } = createHarness();
  state.streaming.add("fresh-1");
  await port.start(context);
  await port.switchSession?.({ kind: "resume", sessionId: "session-b" });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(state.stopped, []);
  state.streaming.delete("fresh-1");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(state.stopped, []);
  await port.stop();
});

test("desktop idle TTL does not stop a Runtime after its Worker becomes idle", async () => {
  const ttl = 80;
  const { port, state } = createHarness();
  state.streaming.add("fresh-1");
  await port.start(context);
  await port.switchSession?.({ kind: "resume", sessionId: "session-b" });
  await new Promise((resolve) => setTimeout(resolve, ttl + 10));
  state.streaming.delete("fresh-1");
  await new Promise((resolve) => setTimeout(resolve, ttl + 20));
  assert.equal(state.stopped.includes("fresh-1"), false);
  await port.stop();
});

test("applyApprovalMode persists on the active Runtime and overrides siblings", async () => {
  const { port, state } = createHarness();
  await port.start(context); // fresh-1 active
  await port.switchSession?.({ kind: "resume", sessionId: "session-b" }); // session-b active
  const result = await port.applyApprovalMode?.("write");
  assert.deepEqual(result, { mode: "write", syncStatus: "complete", appliedSessions: 2, failedSessions: 0 });
  const bySession = Object.fromEntries(
    state.invokes.map((entry) => [entry.sessionId, entry.operation]),
  );
  assert.deepEqual(bySession["session-b"], { kind: "permissions.mode.set", mode: "write", persist: true });
  assert.deepEqual(bySession["fresh-1"], { kind: "permissions.mode.set", mode: "write", persist: false });
  await port.stop();
});

test("an approval setting from a scoped conversation persists without a foreground Runtime", async () => {
  const { port, state } = createHarness();
  try {
    await port.start(context);
    await port.rebind!(undefined, { launchIfMissing: false });
    const source = await port.openContextSession!(WORKSPACE_B, { kind: "fresh" });
    assert.equal(port.listResidents!().activeSessionId, undefined);
    await port.applyApprovalMode!("write", source);
    assert.deepEqual(state.invokes.find(entry => entry.sessionId === "fresh-2")?.operation,
      { kind: "permissions.mode.set", mode: "write", persist: true });
  } finally { await port.stop(); }
});

test("applyApprovalMode reports partial when a sibling fails and stops that Worker", async () => {
  const { port, state } = createHarness();
  await port.start(context); // fresh-1 active
  await port.switchSession?.({ kind: "resume", sessionId: "session-b" }); // session-b active
  state.failInvoke.add("fresh-1");
  const result = await port.applyApprovalMode?.("always-ask");
  assert.deepEqual(result, { mode: "always-ask", syncStatus: "partial", appliedSessions: 1, failedSessions: 1 });
  assert.deepEqual(state.stopped, ["fresh-1"]);
  assert.equal(port.isResident?.("fresh-1"), false);
  // Resume relaunches the stopped sibling; the durable persist already landed
  // on the active Worker, so the new Worker reads that mode from disk.
  state.failInvoke.delete("fresh-1");
  await port.switchSession?.({ kind: "fresh" });
  await waitFor(() =>
    state.invokes.some(
      (entry) => entry.sessionId === "fresh-2" && entry.operation.kind === "permissions.mode.set",
    ),
  );
  const reapply = state.invokes.find(
    (entry) => entry.sessionId === "fresh-2" && entry.operation.kind === "permissions.mode.set",
  );
  assert.deepEqual(reapply?.operation, { kind: "permissions.mode.set", mode: "always-ask", persist: true });
  await port.stop();
});

test("applyApprovalMode stops failed background residents so they cannot stay on a stale mode", async () => {
  const { port, state } = createHarness();
  await port.start(context); // fresh-1
  await port.switchSession?.({ kind: "resume", sessionId: "session-b" });
  await port.switchSession?.({ kind: "resume", sessionId: "session-c" }); // active
  state.failInvoke.add("fresh-1");
  state.failInvoke.add("session-b");
  const first = await port.applyApprovalMode?.("always-ask");
  assert.deepEqual(first, {
    mode: "always-ask",
    syncStatus: "partial",
    appliedSessions: 1,
    failedSessions: 2,
  });
  assert.equal(state.stopped.includes("fresh-1"), true);
  assert.equal(state.stopped.includes("session-b"), true);
  assert.equal(port.isResident?.("fresh-1"), false);
  assert.equal(port.isResident?.("session-b"), false);

  state.failInvoke.delete("session-b");
  state.failInvoke.delete("fresh-1");
  await port.switchSession?.({ kind: "resume", sessionId: "session-b" });
  assert.equal(
    state.created.some((entry) => entry.sessionId === "session-b" && entry.epoch > 2),
    true,
  );
  assert.equal(
    state.invokes.some(
      (entry) =>
        entry.sessionId === "session-b" &&
        entry.operation.kind === "permissions.mode.set" &&
        entry.operation.persist === true,
    ),
    true,
  );
  await port.stop();
});

test("evacuateResident stops a background Worker without switching the active session", async () => {
  const { port, state } = createHarness();
  await port.start(context);
  await port.switchSession?.({ kind: "resume", sessionId: "session-b" });
  assert.equal(port.isResident?.("fresh-1"), true);
  const result = await port.evacuateResident?.("fresh-1");
  assert.deepEqual(result, { found: true });
  assert.equal(port.isResident?.("fresh-1"), false);
  assert.equal(port.isResident?.("session-b"), true);
  assert.deepEqual(state.stopped, ["fresh-1"]);
  await port.stop();
});

test("evacuateResident still removes the resident when the lease release fails", async () => {
  const state = {
    created: [] as Array<{ sessionId: string; epoch: number }>,
    stopped: [] as string[],
    streaming: new Set<string>(),
    failInvoke: new Set<string>(),
    dead: new Set<string>(),
    invokes: [] as Array<{ sessionId: string; operation: StudioOperation }>,
    launchedIn: [] as Array<{ sessionId: string; workspaceId: string; cwd: string }>,
  };
  const failingLeaseStore: SessionLeaseStore = {
    acquire: ({ sessionId, ownerId }) => ({
      sessionId,
      ownerId,
      leaseEpoch: 1,
      release: () => {
        throw new Error("lease file corrupted");
      },
    }),
  };
  const port = createDesktopRuntimeSessionPort({
    ownerId: "broker-test",
    sessionLeaseStore: failingLeaseStore,
    workerPortFactory: fakeWorkerFactory(state),
  });
  await port.start(context);
  assert.equal(port.isResident?.("fresh-1"), true);
  const result = await port.evacuateResident?.("fresh-1");
  assert.equal(result?.found, true);
  assert.equal(port.isResident?.("fresh-1"), false, "the resident must leave the map despite the lease error");
  assert.ok(state.stopped.includes("fresh-1"));
  await port.stop();
});

test("evacuateResident force-stops a crashed Worker whose stale snapshot still claims streaming", async () => {
  const { port, state } = createHarness();
  await port.start(context);
  state.streaming.add("fresh-1");
  state.dead.add("fresh-1");
  const result = await port.evacuateResident?.("fresh-1");
  assert.equal(result?.found, true);
  assert.equal(port.isResident?.("fresh-1"), false);
  assert.deepEqual(
    state.invokes.filter((entry) => entry.operation.kind === "core.abort"),
    [],
    "no abort is attempted on a Worker without a live hello",
  );
  assert.ok(state.stopped.includes("fresh-1"));
  await port.stop();
});

test("evacuateResident still stops the Worker when the abort invoke fails", async () => {
  const { port, state } = createHarness();
  await port.start(context);
  state.streaming.add("fresh-1");
  state.failInvoke.add("fresh-1");
  const result = await port.evacuateResident?.("fresh-1");
  assert.equal(result?.found, true);
  assert.equal(port.isResident?.("fresh-1"), false);
  assert.ok(state.stopped.includes("fresh-1"));
  await port.stop();
});

test("applyApprovalMode fails closed without any resident Runtime", async () => {
  const { port } = createHarness();
  await assert.rejects(() => port.applyApprovalMode!("yolo"), /No Runtime session is available/);
});

test("ensure is a no-op when the active Runtime hello is still live", async () => {
  const { port, state } = createHarness();
  const first = await port.start(context);
  assert.equal(first?.controller.publication()?.snapshot.sessionId, "fresh-1");
  const next = await port.ensure!();
  assert.equal(next, first);
  assert.deepEqual(state.created, [{ sessionId: "fresh-1", epoch: 1 }]);
  assert.deepEqual(state.stopped, []);
  await port.stop();
});

test("ensure force relaunches even when hello is still live", async () => {
  const { port, state } = createHarness();
  const first = await port.start(context);
  const next = await port.ensure!({ force: true });
  assert.notEqual(next, first);
  assert.equal(next?.controller.publication()?.snapshot.sessionId, "fresh-1");
  assert.deepEqual(state.stopped, ["fresh-1"]);
  assert.deepEqual(state.created, [
    { sessionId: "fresh-1", epoch: 1 },
    { sessionId: "fresh-1", epoch: 2 },
  ]);
  await port.stop();
});

test("ensure relaunches the active session when its hello is gone", async () => {
  const { port, state } = createHarness();
  await port.start(context);
  state.dead.add("fresh-1");
  const next = await port.ensure!();
  assert.equal(next?.controller.publication()?.snapshot.sessionId, "fresh-1");
  assert.deepEqual(state.stopped, ["fresh-1"]);
  assert.deepEqual(state.created, [
    { sessionId: "fresh-1", epoch: 1 },
    { sessionId: "fresh-1", epoch: 2 },
  ]);
  await port.stop();
});
