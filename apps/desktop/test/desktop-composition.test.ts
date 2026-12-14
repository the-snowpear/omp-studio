/**
 * Desktop Host composition contract tests (FRONTEND_INTEGRATION.md §9.2).
 *
 * Fakes prove: initialization order, no-runtime read-only bootstrap,
 * trusted-resolution session creation, second-owner rejection, reload
 * preservation, and shutdown ordering with fail-closed error behavior.
 * Nothing here spawns a process or touches real user state; the profile
 * directory is a throwaway temp directory.
 */

import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { PassThrough } from "node:stream";
import { lstat, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { mock, test } from "node:test";

import { CHAT_WORKSPACE_ID, type ClientBootstrap, type ClientError, type CommandReceipt, type CommandRequestId, type EventCursor, type IdempotencyKey, type ModelConfigReadModel, type ResidentsReadModel, type WorkspaceId, type WorkspaceListReadModel } from "@omp-studio/client-contract";
import { privateEndpoint, type PlatformPort } from "@omp-studio/platform";
import { AuthorityAlreadyOwnedError } from "@omp-studio/platform-win32";
import {
  FULL_PARITY_REQUIRED_CAPABILITIES,
  type ModelAvailableOperation,
  type ModelAvailablePage,
  type OperatorCommandManifest,
  type OperatorStateSnapshot,
  type RequestId,
  type RuntimeEpoch,
  type RuntimeId,
  type RuntimeInstanceId,
  type SessionId,
  type StateVersion,
  type StudioEventEnvelope,
  type AgentId,
  type StudioHelloResponse,
} from "@omp-studio/studio-protocol";
import { threadIdFor, type HostModelsService, type HostRuntimeHelloView } from "@omp-studio/host-client-api";
import { createOmpWorkspaceService } from "@omp-studio/host-client-api/workspaces";
import { createWorkspaceSessionCatalog } from "../src/session-commands.js";
import type { RuntimeProbePort, StudioTanForward, StudioBtwForward, StudioComputerForward, StudioConversationForward, StudioRuntimeSessionController, StudioTelemetryForward } from "@omp-studio/studio-host";

import {
  createDesktopHostComposition,
  type DesktopAuthorityLock,
  type DesktopPrivateEndpoint,
  type DesktopRuntimeSession,
  type DesktopRuntimeSessionContext,
  type DesktopRuntimeSessionPort,
} from "../src/host-composition.js";
import type { DesktopHostComposition } from "../src/types.js";
import { createDesktopRuntimeSessionPort } from "../src/runtime-session.js";
import { InMemorySessionLeaseStore, WorkspaceRegistry } from "@omp-studio/studio-host";
import { runtimeEntrypointFor } from "@omp-studio/runtime-installer";
import { UpdateRestartBlockedError } from "../src/update-restart.js";
import { completeDesktopRuntimeTrial } from "../src/runtime-startup.js";
import { createProductionHostFactory } from "../src/host-factory.js";
import { createStartupProgress } from "../src/startup-progress.js";

const UPSTREAM_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const T0 = "2026-08-12T00:00:00.000Z";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const SNAPSHOT: OperatorStateSnapshot = {
  runtimeId: "rt-0001" as RuntimeId,
  runtimeEpoch: 1 as RuntimeEpoch,
  stateVersion: 1 as StateVersion,
  sessionId: "sess-0001" as SessionId,
  isStreaming: false,
  isCompacting: false,
  activeMode: "normal", approvalMode: "yolo",
  pendingMessages: 0,
  activeCommandIds: [],
  agentsRevision: 0,
  jobsRevision: 0,
  agents: [],
  jobs: [],
};

const HELLO_VIEW: HostRuntimeHelloView = {
  runtimeId: "rt-0001",
  runtimeEpoch: 1,
  classification: "compatible-system",
  backend: "studio-host",
  runtimeVersion: "1.2.3",
  upstreamVersion: "0.9.0",
  upstreamCommit: UPSTREAM_COMMIT,
};

const HELLO: StudioHelloResponse = {
  type: "studio.hello.result",
  requestId: "probe-req-1" as RequestId,
  selectedProtocolVersion: 1,
  runtimeVersion: "1.2.3",
  upstreamVersion: "0.9.0",
  upstreamCommit: UPSTREAM_COMMIT,
  runtimeInstanceId: "rt-inst-0001" as RuntimeInstanceId,
  runtimeEpoch: 1 as RuntimeEpoch,
  capabilityManifest: {
    profile: "full-parity-v1",
    generatedAt: T0,
    hash: "cap-hash-0001",
    capabilities: FULL_PARITY_REQUIRED_CAPABILITIES.map((id) => ({
      id,
      grade: "stable" as const,
      version: 1,
      evidence: "probed",
    })),
  },
  commandManifestHash: "cmd-hash-0001",
  stateVersion: 1 as StateVersion,
  challengeProof: "proof-0001",
};

const COMMAND_MANIFEST: OperatorCommandManifest = {
  generatedAt: T0,
  upstreamCommit: UPSTREAM_COMMIT,
  hash: "cmd-hash-0001",
  commands: [],
  unclassifiedBuiltins: [],
};

function fullParityProbe(): RuntimeProbePort {
  return {
    async probe() {
      return {
        hello: HELLO,
        commandManifest: COMMAND_MANIFEST,
        smoke: "passed" as const,
        shutdown: "passed" as const,
      };
    },
  };
}

function fakePlatform(profileDirectory: string): { port: PlatformPort; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    port: {
      platform: "win32",
      appDataDirectory: async () => {
        calls.push("appDataDirectory");
        return profileDirectory;
      },
      runtimeExecutableName: () => "omp.exe",
      createPrivateEndpoint: async () => {
        throw new Error("unused in composition tests");
      },
      revealPath: async () => {},
      openExternal: async () => {},
    },
  };
}

function fakeAuthorityLock(acquireError?: Error): { port: DesktopAuthorityLock; calls: string[]; released: boolean } {
  const calls: string[] = [];
  let released = false;
  return {
    calls,
    get released() {
      return released;
    },
    port: {
      async acquire() {
        calls.push("acquire");
        if (acquireError !== undefined) {
          throw acquireError;
        }
        return {
          authorityId: "auth-0001",
          epoch: "epoch-0001",
          release: async () => {
            calls.push("lease.release");
            released = true;
          },
        };
      },
    },
  };
}

function fakePrivateEndpoint(options: { fail?: boolean; releaseError?: Error } = {}): {
  port: DesktopPrivateEndpoint;
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    port: {
      async createCurrentUserOnly() {
        calls.push("endpoint.create");
        if (options.fail) {
          throw new Error("endpoint creation failed");
        }
        return {
          endpoint: privateEndpoint("in-memory", "authority-0001"),
          release: async () => {
            calls.push("endpoint.release");
            if (options.releaseError !== undefined) {
              throw options.releaseError;
            }
          },
        };
      },
    },
  };
}

function fakeSessionPort(options: {
  ready?: boolean;
  startError?: Error;
  stopError?: Error;
  snapshot?: OperatorStateSnapshot;
  listResidents?: () => ResidentsReadModel;
} = {}): {
  port: DesktopRuntimeSessionPort;
  calls: string[];
  contexts: DesktopRuntimeSessionContext[];
  beforeStop: (hook: () => void) => void;
} {
  const calls: string[] = [];
  const contexts: DesktopRuntimeSessionContext[] = [];
  let beforeStop: (() => void) | undefined;
  return {
    calls,
    contexts,
    beforeStop(hook) {
      beforeStop = hook;
    },
    port: {
      async start(context) {
        calls.push("session.start");
        if (options.startError !== undefined) {
          throw options.startError;
        }
        contexts.push(context);
        if (!options.ready) {
          return undefined;
        }
        const snapshot = options.snapshot ?? SNAPSHOT;
        const session: DesktopRuntimeSession = {
          controller: {
            refresh: async () => ({ commitSeq: 1, publishedAt: T0, snapshot, terminalOutcomes: [] }),
            invoke: async () => {
              throw new Error("unused in composition tests");
            },
            runtimeLost: () => [],
            replayConversationEvents: () => [],
            publication: () => ({ commitSeq: 1, publishedAt: T0, snapshot, terminalOutcomes: [] }),
            dispose: () => {},
          } as unknown as StudioRuntimeSessionController,
          hello: () => HELLO_VIEW,
          capabilityManifest: () => undefined,
          commandManifest: () => undefined,
          onPublication: () => () => {},
        };
        return session;
      },
      async stop() {
        calls.push("session.stop");
        if (beforeStop !== undefined) {
          await beforeStop();
        }
        if (options.stopError !== undefined) {
          throw options.stopError;
        }
      },
      ...(options.listResidents === undefined ? {} : { listResidents: options.listResidents }),
    },
  };
}

async function withTempProfile(run: (profileDirectory: string) => Promise<void>): Promise<void> {
  const profileDirectory = await mkdtemp(join(tmpdir(), "omp-desktop-profile-"));
  try {
    await run(profileDirectory);
  } finally {
    await rm(profileDirectory, { recursive: true, force: true });
  }
}

async function withTempExecutable(run: (executablePath: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "omp-desktop-exe-"));
  const executablePath = join(directory, "omp-test.exe");
  await writeFile(executablePath, "fake runtime payload for fingerprinting");
  try {
    await run(executablePath);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function assertWithoutSnapshot(bootstrap: ClientBootstrap): void {
  assert.equal(bootstrap.runtime.status, "unavailable");
  assert.equal(bootstrap.runtime.classification, "unavailable");
  assert.equal("snapshot" in bootstrap, false);
  assert.equal("stateVersion" in bootstrap, false);
  assert.equal("cursor" in bootstrap, false);
}

function assertWithSnapshot(bootstrap: ClientBootstrap): asserts bootstrap is ClientBootstrap & { snapshot: OperatorStateSnapshot; stateVersion: StateVersion; cursor: EventCursor } {
  assert.ok("snapshot" in bootstrap);
}

/**
 * Assert a rejection matches the closed-facade contract: a structured
 * ClientError object with code "TRANSPORT_ERROR" and a message mentioning "closed".
 */
function assertClosedFacadeError(error: unknown): void {
  assert.equal(typeof error, "object");
  assert.notEqual(error, null);
  const clientError = error as ClientError;
  assert.equal(clientError.code, "TRANSPORT_ERROR");
  assert.match(clientError.message, /closed/u);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

async function withPendingStartup(run: (fixture: {
  composition: DesktopHostComposition;
  stages: string[];
  resolveProbe(): void;
  session: ReturnType<typeof fakeSessionPort>;
  lock: ReturnType<typeof fakeAuthorityLock>;
  endpoint: ReturnType<typeof fakePrivateEndpoint>;
  workspace: { workspaceId: string; cwd: string };
}) => Promise<void>, customize?: (port: DesktopRuntimeSessionPort) => void): Promise<void> {
  await withTempProfile(async profileDirectory => {
    await withTempExecutable(async executablePath => {
      const gate = deferred<void>();
      const session = fakeSessionPort({ ready: true });
      customize?.(session.port);
      const lock = fakeAuthorityLock();
      const endpoint = fakePrivateEndpoint();
      const workspace = { workspaceId: "ws-a", cwd: profileDirectory };
      const stages: string[] = [];
      const composition = await createDesktopHostComposition({
        platform: fakePlatform(profileDirectory).port,
        authorityLock: lock.port,
        privateEndpoint: endpoint.port,
        runtimeSession: session.port,
        deferredRuntime: true,
        resolver: { probe: { probe: async (...args) => { await gate.promise; return fullParityProbe().probe(...args); } } },
        preference: { kind: "system", executable: executablePath, allowLimited: false },
        facade: { getActiveWorkspace: () => workspace, reportStartup: stage => stages.push(stage) },
      });
      try { await run({ composition, stages, resolveProbe: () => gate.resolve(), session, lock, endpoint, workspace }); }
      finally { gate.resolve(); await composition.whenRuntimeReady?.(); await composition.shutdown(); }
    });
  });
}

test("production startup reports a rejected prerequisite without starting Host work or wrapping the error", async () => {
  const stages: string[] = [];
  const failure = new Error("startup transaction failed");
  const factory = createProductionHostFactory({
    beforeCreate: async () => { throw failure; },
    reportStartup: stage => stages.push(stage),
  });
  await assert.rejects(factory.create(), error => error === failure);
  assert.deepEqual(stages, ["failed"]);
});

test("deferred bootstrap is honest connecting and the same facade connects without ensure relaunch", async () => {
  let ensures = 0;
  await withPendingStartup(async ({ composition, resolveProbe, session, stages }) => {
    const facade = composition.facade;
    const initial = await facade.bootstrap();
    assert.equal(initial.runtime.status, "connecting");
    assert.deepEqual(stages, ["resolve"]);
    assert.equal(initial.runtime.runtimeId, undefined);
    assert.equal("snapshot" in initial, false);
    const environment = await facade.query({ queryName: "environment.get", input: {} });
    assert.ok(environment.ok);
    assert.equal(environment.result.runtime.status, "connecting");
    const connections: string[] = [];
    const receipts: string[] = [];
    facade.subscribe({ scope: "all" }, event => {
      if (event.kind === "runtime.changed") connections.push(event.connection.status);
      if (event.kind === "command.receipt") receipts.push(event.receipt.status);
    });
    await Promise.all(["ensure-a", "ensure-b"].map(id => facade.command({
      commandName: "runtime.ensure", input: {}, requestId: id as CommandRequestId, idempotencyKey: id as IdempotencyKey,
    })));
    assert.equal(ensures, 0);
    resolveProbe();
    await composition.whenRuntimeReady?.();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(composition.facade, facade);
    assert.equal((await facade.bootstrap()).runtime.status, "connected");
    assert.deepEqual(session.calls, ["session.start"]);
    assert.equal(ensures, 0);
    assert.deepEqual(connections, ["connected"]);
    assert.equal(receipts.length, 2);
    await composition.reload();
    assert.deepEqual(stages, ["resolve", "launch", "settled"]);
  }, port => { port.ensure = async () => { ensures++; return undefined; }; });
});

test("an early project view queues its Runtime request behind startup and publishes the resulting connection", async () => {
  const opened: string[] = [];
  const worker = fakeSessionPort({ ready: true });
  await withPendingStartup(async ({ composition, resolveProbe, workspace }) => {
    const discarded = await composition.openView!();
    assert.equal((await discarded.bootstrap()).runtime.status, "connecting");
    await discarded.close();
    const view = await composition.transport.openContext!({ workspaceId: workspace.workspaceId as WorkspaceId });
    assert.equal((await view.bootstrap()).runtime.status, "connecting");
    const states: string[] = [];
    view.subscribe({ scope: "all" }, event => {
      if (event.kind === "runtime.changed") states.push(event.connection.status);
    });
    await view.command({ commandName: "runtime.ensure", input: {}, requestId: "early" as CommandRequestId, idempotencyKey: "early" as IdempotencyKey });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(opened, []);
    resolveProbe();
    await composition.whenRuntimeReady?.();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(opened, [workspace.workspaceId]);
    assert.deepEqual(states, ["connected"]);
    await view.close();
  }, port => {
    port.sessionFor = () => undefined;
    port.openContextSession = async workspace => {
      opened.push(workspace.workspaceId);
      return worker.port.start({ workspace } as DesktopRuntimeSessionContext);
    };
  });
});

test("deferred startup failure publishes unavailable without a publication", async () => {
  await withPendingStartup(async ({ composition, resolveProbe, stages }) => {
    const states: string[] = [];
    composition.facade.subscribe({ scope: "all" }, event => {
      if (event.kind === "runtime.changed") states.push(event.connection.status);
    });
    assert.equal((await composition.facade.bootstrap()).runtime.status, "connecting");
    resolveProbe();
    await composition.whenRuntimeReady?.();
    const failed = await composition.facade.bootstrap();
    assert.equal(failed.runtime.status, "unavailable");
    assert.equal(failed.runtime.unavailableCode, "launch-failed");
    assert.deepEqual(states, ["unavailable"]);
    assert.deepEqual(stages, ["resolve", "launch", "failed"]);
  }, port => { port.start = async () => { throw new Error("test Runtime failure"); }; });
});

for (const outcome of ["ready", "empty", "unusable"] as const) {
  test(`deferred startup reports only a real retry and ends on its result (${outcome})`, async () => {
    let retries = 0;
    await withPendingStartup(async ({ composition, resolveProbe, stages }) => {
      resolveProbe();
      await composition.whenRuntimeReady?.();
      assert.equal(retries, outcome === "unusable" ? 0 : 1);
      assert.equal(composition.status, outcome === "ready" ? "ready" : "read-only");
      assert.deepEqual(stages, outcome === "unusable" ? ["resolve", "launch", "failed"]
        : ["resolve", "launch", "retry", outcome === "ready" ? "settled" : "failed"]);
    }, port => {
      const start = port.start;
      let context: DesktopRuntimeSessionContext;
      port.start = async input => { context = input; return undefined; };
      port.ensure = async () => { retries++; return outcome === "ready" ? start(context) : undefined; };
      if (outcome === "unusable") port.lastUnavailable = () => ({ code: "workspace-unusable", reason: "missing" });
    });
  });
}

test("shutdown waits for in-flight launch and stops it before releasing authority", async () => {
  const launched = deferred<void>();
  const finishLaunch = deferred<void>();
  await withPendingStartup(async ({ composition, resolveProbe, session, lock, endpoint, stages }) => {
    const connections: string[] = [];
    composition.facade.subscribe({ scope: "all" }, event => { if (event.kind === "runtime.changed") connections.push(event.connection.status); });
    resolveProbe();
    await launched.promise;
    const closing = composition.shutdown();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(lock.released, false);
    assert.deepEqual(endpoint.calls, ["endpoint.create"]);
    finishLaunch.resolve();
    await closing;
    assert.ok(session.calls.includes("session.stop"));
    assert.equal(lock.released, true);
    assert.deepEqual(connections, []);
    assert.deepEqual(stages, ["resolve", "launch"]);
  }, port => {
    const start = port.start;
    port.start = async context => { launched.resolve(); await finishLaunch.promise; return start(context); };
  });
});

test("workspace switch during launch cannot bind the old bootstrap target", async () => {
  const launched = deferred<void>();
  const finishLaunch = deferred<void>();
  let rebinds = 0;
  await withPendingStartup(async ({ composition, resolveProbe, workspace, stages }) => {
    const ids: Array<string | undefined> = [];
    composition.facade.subscribe({ scope: "all" }, event => { if (event.kind === "runtime.changed") ids.push(event.connection.runtimeId); });
    resolveProbe();
    await launched.promise;
    const switching = composition.rebindWorkspace({ workspaceId: "ws-b", cwd: workspace.cwd }, { launchIfMissing: false });
    finishLaunch.resolve();
    await switching;
    assert.equal(rebinds, 1);
    assert.equal((await composition.facade.bootstrap()).runtime.runtimeId, undefined);
    assert.ok(!ids.includes(HELLO_VIEW.runtimeId));
    assert.deepEqual(stages, ["resolve", "launch", "settled"]);
  }, port => {
    const start = port.start;
    port.start = async context => { launched.resolve(); await finishLaunch.promise; return start(context); };
    port.rebind = async () => { rebinds++; return undefined; };
  });
});

test("session switches queued for an obsolete workspace fail instead of selecting it", async () => {
  let switches = 0;
  await withPendingStartup(async ({ composition, resolveProbe, workspace, stages }) => {
    const receipts: Array<{ requestId: string; status: string }> = [];
    composition.facade.subscribe({ scope: "all" }, event => {
      if (event.kind === "command.receipt") receipts.push(event.receipt);
    });
    await composition.facade.command({ commandName: "session.create", input: {}, requestId: "old-create" as CommandRequestId, idempotencyKey: "old-create" as IdempotencyKey });
    await new Promise(resolve => setImmediate(resolve));
    const changing = composition.rebindWorkspace({ workspaceId: "ws-b", cwd: workspace.cwd }, { launchIfMissing: false });
    resolveProbe(); await changing;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(switches, 0);
    assert.ok(receipts.some(receipt => receipt.requestId === "old-create" && receipt.status === "failed"));
    assert.deepEqual(stages, ["resolve", "settled"]);
  }, port => { port.switchSession = async () => { switches++; return undefined; }; port.rebind = async () => undefined; });
});

test("Runtime maintenance waits for startup before resolving the installed version", async () => {
  await withPendingStartup(async ({ composition, resolveProbe }) => {
    let settled = false;
    const rollback = composition.rollbackRuntime!().then(() => { settled = true; }, () => { settled = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false);
    resolveProbe();
    await rollback;
    assert.equal(settled, true);
  });
});

test("Runtime trial waits for startup terminal success or failure", async () => {
  for (const fail of [false, true]) {
    await withPendingStartup(async ({ composition, resolveProbe, stages }) => {
      const outcomes: boolean[] = [];
      const trial = completeDesktopRuntimeTrial(composition, async ready => {
        assert.equal(stages.at(-1), ready ? "settled" : "failed");
        outcomes.push(ready);
      }, true);
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(outcomes, []);
      resolveProbe();
      assert.equal(await trial, fail);
      assert.deepEqual(outcomes, [!fail]);
    }, fail ? port => { port.start = async () => { throw new Error("trial failed"); }; } : undefined);
  }
});

// ---------------------------------------------------------------------------
// Initialization order + no-runtime read-only bootstrap
// ---------------------------------------------------------------------------

test("separate conversation contexts keep their selected sessions and closing one preserves the shared Host", async () => {
  await withTempProfile(async profileDirectory => withTempExecutable(async executablePath => {
    const first = fakeSessionPort({ ready: true, snapshot: { ...SNAPSHOT, sessionId: "context-a" as SessionId } });
    const second = fakeSessionPort({ ready: true, snapshot: { ...SNAPSHOT, sessionId: "context-b" as SessionId } });
    const dummy = { profileDirectory } as DesktopRuntimeSessionContext;
    const a = (await first.port.start(dummy))!, b = (await second.port.start(dummy))!;
    let evaluationWorkers = 0, releasedEvaluations = 0;
    a.capabilityManifest = () => ({ ...HELLO.capabilityManifest, capabilities: [
      { id: "evaluation.runtime.start", grade: "stable", version: 1, evidence: "test" },
    ] });
    a.controller.invoke = async () => ({ status: "completed", result: { models: [] } }) as Awaited<ReturnType<StudioRuntimeSessionController["invoke"]>>;
    const sessions = new Map([["context-a", a], ["context-b", b]]);
    const composition = await createDesktopHostComposition({
      platform: fakePlatform(profileDirectory).port, authorityLock: fakeAuthorityLock().port,
      privateEndpoint: fakePrivateEndpoint().port,
      resolver: { probe: fullParityProbe() }, preference: { kind: "system", executable: executablePath, allowLimited: false },
      runtimeSession: { ...first.port, ensure: async () => a, sessionFor: id => sessions.get(id), openContextSession: async (_workspace, intent) => intent.kind === "resume" ? sessions.get(intent.sessionId) : undefined,
        openEvaluation: async () => { evaluationWorkers++; return a; }, releaseEvaluation: async () => { releasedEvaluations++; } },
      facade: { resolveImportWorkspace: async id => id === "workspace-a" || id === "workspace-b" ? profileDirectory : undefined },
    });
    try {
      const one = await composition.transport.openContext!({ workspaceId: "workspace-a" as WorkspaceId, sessionId: "context-a" as SessionId });
      const two = await composition.transport.openContext!({ workspaceId: "workspace-b" as WorkspaceId, sessionId: "context-b" as SessionId });
      const aState = await one.bootstrap(), bState = await two.bootstrap();
      assert.equal(aState.snapshot?.sessionId, "context-a"); assert.equal(bState.snapshot?.sessionId, "context-b");
      assert.equal(aState.selected?.workspaceId, "workspace-a"); assert.equal(bState.selected?.workspaceId, "workspace-b");
      const evaluationContext = { queryName: "evaluations.context" as const, input: { workspaceId: "workspace-a" } };
      const reads = await Promise.all([composition.transport.query(evaluationContext), one.query(evaluationContext)]);
      for (const read of reads) { assert.equal(read.ok, true); if (read.ok) assert.equal(read.result.available, true, read.result.reason); }
      assert.equal(evaluationWorkers, 1, "concurrent conversation facades share one evaluation service");
      await one.close();
      assert.equal(releasedEvaluations, 0, "closing a conversation must not release Host-owned evaluations");
      assert.equal((await two.bootstrap()).snapshot?.sessionId, "context-b");
      assert.equal(first.calls.includes("session.stop"), false);
      await two.close();
    } finally { await composition.shutdown(); }
    assert.equal(releasedEvaluations, 1, "Host shutdown releases the shared prepared evaluation Worker");
  }));
});

for (const connected of [false, true]) test(`draft model reads ${connected ? "borrow a resident" : "stay unverified without residents"} without opening a session`, async () => {
  await withTempProfile(async profileDirectory => withTempExecutable(async executablePath => {
    const root = fakeSessionPort();
    const residentPort = fakeSessionPort({ ready: true });
    const resident = (await residentPort.port.start({ profileDirectory } as DesktopRuntimeSessionContext))!;
    const reads: string[] = [];
    Object.assign(resident.controller, { readRuntimeView: async (operation: ModelAvailableOperation) => {
      reads.push(operation.kind);
      if (operation.kind === "models.available.release") return { released: true };
      return {
        sessionId: SNAPSHOT.sessionId, snapshotId: "resident-models", version: "resident-generation",
        expiresAt: Date.now() + 60_000, cursor: "resident-models:0", total: 1, truncated: false,
        models: [{ id: "resident", selector: "gateway/resident", name: "Resident model", provider: "gateway", api: "openai-responses", kind: "chat", source: "registry", reasoning: false, image: false, tools: true, contextWindow: 32000 }],
      } satisfies ModelAvailablePage;
    } });
    const configuration: ModelConfigReadModel = {
      providers: [], presets: [], roles: [], cycleOrder: [], availableModels: [], loginProviders: [],
      generatedModelsYml: "providers: {}\n", generatedConfigYml: "modelRoles: {}\n", runtimeEffectHint: "",
      loginAvailable: false, ompAvailable: true, modelRoleStorage: "global", projectScopeAvailable: false,
      modelProviderOrder: [], fallbackChains: {}, fallbackRevertPolicy: "cooldown-expiry",
      webSearch: { enabled: true, order: [], exclude: [], timeoutSeconds: 60, geminiModel: "", providers: [], advanced: { searxng: { endpoint: "", tokenSet: false, basicUsername: "", passwordSet: false }, exa: { enabled: true, searchDelayMs: 1000 } } },
    };
    let launches = 0;
    const composition = await createDesktopHostComposition({
      platform: fakePlatform(profileDirectory).port, authorityLock: fakeAuthorityLock().port,
      privateEndpoint: fakePrivateEndpoint().port,
      resolver: { probe: fullParityProbe() }, preference: { kind: "system", executable: executablePath, allowLimited: false },
      runtimeSession: { ...root.port, sessionFor: () => undefined,
        connectedSessionForWorkspace: workspaceId => { assert.equal(workspaceId, "workspace-draft"); return connected ? resident : undefined; },
        openContextSession: async () => { launches++; return undefined; } },
      facade: { resolveImportWorkspace: async () => profileDirectory, models: { get: () => configuration } as HostModelsService },
    });
    try {
      const starts = root.calls.filter(call => call === "session.start").length;
      const context = await composition.transport.openContext!({ workspaceId: "workspace-draft" as WorkspaceId });
      const before = await context.bootstrap();
      assertWithoutSnapshot(before);
      const pending = context.query({ queryName: "models.get", input: {} });
      const result = await Promise.race([pending, new Promise<undefined>(resolve => setImmediate(() => resolve(undefined)))]);
      assert.ok(result?.ok, "draft models must not wait for a new Runtime");
      assert.equal(result.result.availability?.status, connected ? "verified" : "unverified");
      assert.deepEqual(result.result.availableModels.map(model => model.id), connected ? ["resident"] : []);
      assert.equal(launches, 0);
      assert.equal(root.calls.filter(call => call === "session.start").length, starts);
      assert.deepEqual(reads, connected ? ["models.available.read", "models.available.read", "models.available.release"] : []);
      const after = await context.bootstrap();
      assertWithoutSnapshot(after);
      assert.equal(after.selected.workspaceId, "workspace-draft");
      assert.equal(after.selected.sessionId, undefined);
      await context.close();
    } finally { await composition.shutdown(); }
  }));
});

for (const selected of [false, true]) test(`context bootstrap ${selected ? "returns its known workspace without listing projects" : "waits for projects only when its workspace is unknown"}`, async () => {
  await withTempProfile(async profileDirectory => {
    const root = fakeSessionPort(), projects = deferred<WorkspaceListReadModel>();
    const model: WorkspaceListReadModel = { workspaces: [], activeWorkspaceId: "workspace-from-list" as WorkspaceId };
    let lists = 0;
    const composition = await createDesktopHostComposition({
      platform: fakePlatform(profileDirectory).port, authorityLock: fakeAuthorityLock().port,
      privateEndpoint: fakePrivateEndpoint().port,
      runtimeSession: { ...root.port, sessionFor: () => undefined, openContextSession: async () => undefined },
      facade: { resolveImportWorkspace: async () => profileDirectory, workspaces: {
        list: () => { lists++; return projects.promise; },
        open: async () => model, pick: async () => model,
      } },
    });
    try {
      const context = selected
        ? await composition.transport.openContext!({ workspaceId: "workspace-draft" as WorkspaceId })
        : await composition.openView!();
      const pending = context.bootstrap();
      let settled = false;
      void pending.then(() => { settled = true; });
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(lists, selected ? 0 : 1);
      assert.equal(settled, selected);
      projects.resolve(model);
      const bootstrap = await pending;
      assertWithoutSnapshot(bootstrap);
      assert.equal(bootstrap.selected.workspaceId, selected ? "workspace-draft" : "workspace-from-list");
      await context.close();
    } finally { projects.resolve(model); await composition.shutdown(); }
  });
});

for (const scoped of [false, true]) test(`${scoped ? "scoped" : "root"} view forwards all session streams and detaches the old Worker on recovery`, async () => {
  await withTempProfile(async profileDirectory => withTempExecutable(async executablePath => {
    const streamingSession = async (sessionId: SessionId) => {
      let snapshot = { ...SNAPSHOT, sessionId, runtimeId: `runtime-${sessionId}` as RuntimeId };
      const port = fakeSessionPort({ ready: true, snapshot });
      const session = (await port.port.start({ profileDirectory } as DesktopRuntimeSessionContext))!;
      const bus = new EventEmitter();
      const listen = <T>(name: string, listener: (event: T) => void) => {
        bus.on(name, listener);
        return () => { bus.off(name, listener); };
      };
      const controller = session.controller;
      session.hello = () => ({ ...HELLO_VIEW, runtimeId: snapshot.runtimeId, runtimeEpoch: snapshot.runtimeEpoch });
      controller.publication = () => ({ commitSeq: Number(snapshot.stateVersion), publishedAt: T0, snapshot, terminalOutcomes: [] });
      session.onPublication = listener => listen("publication", listener);
      controller.onConversationEvent = listener => listen("conversation", listener);
      controller.onConversationResync = listener => listen("resync", listener);
      controller.onTelemetryEvent = listener => listen("telemetry", listener);
      controller.onBtwEvent = listener => listen("btw", listener);
      controller.onTanEvent = listener => listen("tan", listener);
      controller.onComputerEvent = listener => listen("computer", listener);
      return { session, bus, emit() {
        snapshot = { ...snapshot, stateVersion: (Number(snapshot.stateVersion) + 1) as StateVersion };
        const envelope = <T>(event: T): StudioEventEnvelope<T> => ({
          type: "studio.event", runtimeEpoch: snapshot.runtimeEpoch, stateVersion: snapshot.stateVersion,
          eventSeq: Number(snapshot.stateVersion) as StudioEventEnvelope["eventSeq"], occurredAt: T0, event,
        });
        bus.emit("publication", controller.publication());
        bus.emit("conversation", { streamSeq: Number(snapshot.stateVersion), envelope: envelope({
          kind: "conversation.message.started", sessionId, turnId: "turn-1", messageId: "message-1", role: "assistant", createdAt: T0,
        }) } satisfies StudioConversationForward);
        bus.emit("telemetry", { envelope: envelope({ kind: "session.telemetry.changed", sessionId, telemetry: {
          sessionId, capturedAt: T0, tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 }, context: null,
        } }) } satisfies StudioTelemetryForward);
        bus.emit("btw", { envelope: envelope({ kind: "btw.changed", snapshot: { ephemeralId: "btw-1", status: "running", text: "answer" } }) } satisfies StudioBtwForward);
        bus.emit("tan", { sessionId, envelope: envelope({ kind: "tan.changed", sessionId, tan: {
          tanId: "tan-1", name: "Review", agentId: "task-1" as AgentId, status: "running", work: "Review changes",
          startedAt: T0, followUps: [], canFollowUp: true,
        } }) } satisfies StudioTanForward);
        bus.emit("computer", { envelope: {
          type: "computer.event", runtimeEpoch: snapshot.runtimeEpoch, stateVersion: snapshot.stateVersion, occurredAt: T0,
          event: { kind: "reset", sessionId, revision: Number(snapshot.stateVersion) },
        } } satisfies StudioComputerForward);
        bus.emit("resync", "re-read transcripts");
      } };
    };
    const first = await streamingSession("streams-first" as SessionId), second = await streamingSession("streams-second" as SessionId);
    let current = first.session;
    const composition = await createDesktopHostComposition({
      platform: fakePlatform(profileDirectory).port, authorityLock: fakeAuthorityLock().port,
      privateEndpoint: fakePrivateEndpoint().port,
      resolver: { probe: fullParityProbe() }, preference: { kind: "system", executable: executablePath, allowLimited: false },
      runtimeSession: {
        start: async () => first.session, stop: async () => {}, ensure: async () => current,
        sessionFor: () => current, openContextSession: async () => current,
      },
      facade: { resolveImportWorkspace: async () => profileDirectory },
    });
    try {
      const transport = scoped ? await composition.transport.openContext!({ workspaceId: "workspace-streams" as WorkspaceId, sessionId: "streams-first" as SessionId }) : composition.transport;
      const kinds = ["snapshot", "conversation.changed", "telemetry.changed", "btw.changed", "tan.changed", "computer.changed", "resync.required"];
      const seen: string[] = [];
      transport.subscribe({ scope: "all" }, event => { if (kinds.includes(event.kind)) seen.push(event.kind); });
      first.emit();
      assert.deepEqual(seen, kinds);
      current = second.session;
      const completed = deferred<void>();
      const off = transport.subscribe({ scope: "command", requestId: "streams-recover" as CommandRequestId }, event => {
        if (event.kind === "command.receipt") { assert.equal(event.receipt.status, "completed"); completed.resolve(); }
      });
      await transport.command({ commandName: "runtime.ensure", input: { force: true }, requestId: "streams-recover" as CommandRequestId, idempotencyKey: "streams-recover" as IdempotencyKey });
      await completed.promise;
      off();
      assert.equal((await transport.bootstrap()).snapshot?.sessionId, "streams-second");
      seen.length = 0;
      first.emit();
      assert.deepEqual(seen, [], "the old Worker must not feed the recovered view");
      second.emit();
      assert.deepEqual(seen, kinds);
      if (scoped) await transport.close();
    } finally { await composition.shutdown(); }
    assert.deepEqual(first.bus.eventNames(), []);
    assert.deepEqual(second.bus.eventNames(), []);
  }));
});

test("a stale canvas context cannot restart its Worker after the workspace was removed", async () => {
  await withTempProfile(async profileDirectory => withTempExecutable(async executablePath => {
    const root = fakeSessionPort({ ready: true });
    let exists = true, launches = 0;
    const composition = await createDesktopHostComposition({
      platform: fakePlatform(profileDirectory).port, authorityLock: fakeAuthorityLock().port,
      privateEndpoint: fakePrivateEndpoint().port,
      resolver: { probe: fullParityProbe() }, preference: { kind: "system", executable: executablePath, allowLimited: false },
      runtimeSession: { ...root.port, sessionFor: () => undefined, openContextSession: async () => { launches++; return undefined; } },
      facade: { resolveImportWorkspace: async id => exists && id === "canvas-workspace" ? profileDirectory : undefined },
    });
    try {
      const context = await composition.transport.openContext!({ workspaceId: "canvas-workspace" as WorkspaceId, sessionId: "canvas-session" as SessionId });
      exists = false;
      const terminal = new Promise<string>(resolve => {
        const off = context.subscribe({ scope: "command", requestId: "removed-canvas" as CommandRequestId }, event => {
          if (event.kind === "command.receipt") { off(); resolve(event.receipt.status); }
        });
      });
      await context.command({ commandName: "runtime.ensure", input: {}, requestId: "removed-canvas" as CommandRequestId, idempotencyKey: "removed-canvas" as IdempotencyKey });
      assert.equal(await terminal, "failed");
      assert.equal(launches, 0);
      await assert.rejects(composition.transport.openContext!({ workspaceId: "canvas-workspace" as WorkspaceId, sessionId: "canvas-session" as SessionId }));
      await context.close();
    } finally { await composition.shutdown(); }
  }));
});

test("a conversation context recovers the new fork identity rather than reopening its original session", async () => {
  await withTempProfile(async profileDirectory => withTempExecutable(async executablePath => {
    const root = fakeSessionPort({ ready: true });
    const source = (await root.port.start({ profileDirectory } as DesktopRuntimeSessionContext))!;
    let current = { ...SNAPSHOT, sessionId: "source" as SessionId };
    source.controller.publication = () => ({ commitSeq: 2, publishedAt: T0, snapshot: current, terminalOutcomes: [] });
    const publications = new Set<Parameters<DesktopRuntimeSession["onPublication"]>[0]>();
    source.onPublication = listener => { publications.add(listener); return () => { publications.delete(listener); }; };
    const resumed: string[] = [];
    const composition = await createDesktopHostComposition({
      platform: fakePlatform(profileDirectory).port, authorityLock: fakeAuthorityLock().port,
      privateEndpoint: fakePrivateEndpoint().port,
      resolver: { probe: fullParityProbe() }, preference: { kind: "system", executable: executablePath, allowLimited: false },
      runtimeSession: { ...root.port, sessionFor: id => id === current.sessionId ? source : undefined,
        openContextSession: async (_workspace, intent) => {
          if (intent.kind === "resume") resumed.push(intent.sessionId);
          return source;
        } },
      facade: { resolveImportWorkspace: async () => profileDirectory },
    });
    try {
      const context = await composition.transport.openContext!({ workspaceId: "workspace-a" as WorkspaceId, sessionId: "source" as SessionId });
      current = { ...current, sessionId: "forked" as SessionId };
      for (const listener of publications) listener(source.controller.publication()!);
      const completed = deferred<void>();
      const off = context.subscribe({ scope: "command", requestId: "fork-reconnect" as CommandRequestId }, event => {
        if (event.kind === "command.receipt") completed.resolve();
      });
      await context.command({ commandName: "runtime.ensure", input: { force: true }, requestId: "fork-reconnect" as CommandRequestId, idempotencyKey: "fork-reconnect" as IdempotencyKey });
      await completed.promise;
      off();
      assert.equal(resumed.at(-1), "forked");
      assert.equal((await context.bootstrap()).snapshot?.sessionId, "forked");
      await context.close();
    } finally { await composition.shutdown(); }
  }));
});

for (const failure of ["throw", "empty"] as const) test(`a conversation context records a ${failure} startup failure and clears it after model selection`, async () => {
  await withTempProfile(async profileDirectory => withTempExecutable(async executablePath => {
    const root = fakeSessionPort({ ready: true });
    const ready = (await root.port.start({ profileDirectory } as DesktopRuntimeSessionContext))!;
    let failed = true;
    const models: Array<string | undefined> = [];
    const composition = await createDesktopHostComposition({
      platform: fakePlatform(profileDirectory).port, authorityLock: fakeAuthorityLock().port,
      privateEndpoint: fakePrivateEndpoint().port,
      resolver: { probe: fullParityProbe() }, preference: { kind: "system", executable: executablePath, allowLimited: false },
      runtimeSession: { ...root.port, sessionFor: () => undefined, openContextSession: async (_workspace, intent) => {
        models.push(intent.model);
        if (failed) {
          if (failure === "throw") throw new Error("conversation handshake failed");
          return undefined;
        }
        return ready;
      } },
      facade: { resolveImportWorkspace: async () => profileDirectory },
    });
    try {
      const context = await composition.transport.openContext!({ workspaceId: "workspace-a" as WorkspaceId });
      const completed = (requestId: string) => new Promise<void>(resolve => {
        const off = context.subscribe({ scope: "command", requestId: requestId as CommandRequestId }, event => {
          if (event.kind === "command.receipt") { off(); resolve(); }
        });
      });
      assert.equal((await context.bootstrap()).runtime.unavailableCode, undefined);
      const statuses: string[] = [];
      context.subscribe({ scope: "all" }, event => { if (event.kind === "runtime.changed") statuses.push(event.connection.status); });
      const failedReceipt = completed("context-fail");
      await context.command({ commandName: "runtime.ensure", input: {}, requestId: "context-fail" as CommandRequestId, idempotencyKey: "context-fail" as IdempotencyKey });
      await failedReceipt;
      const unavailable = (await context.bootstrap()).runtime;
      assert.equal(unavailable.status, "unavailable");
      assert.equal(unavailable.unavailableCode, "launch-failed");
      if (failure === "throw") assert.match(unavailable.unavailableReason ?? "", /conversation handshake failed/);
      assert.ok(statuses.includes("unavailable"));
      failed = false;
      const readyReceipt = completed("context-retry");
      await context.command({ commandName: "session.create", input: { model: "test/chosen" }, requestId: "context-retry" as CommandRequestId, idempotencyKey: "context-retry" as IdempotencyKey });
      await readyReceipt;
      const connected = (await context.bootstrap()).runtime;
      assert.equal(connected.status, "connected");
      assert.equal(connected.unavailableCode, undefined);
      assert.equal(models.at(-1), "test/chosen");
      await context.close();
    } finally { await composition.shutdown(); }
  }));
});

test("conversation recovery restarts the requested resident and reports workspace conflicts without poisoning Runtime health", async () => {
  await withTempProfile(async profileDirectory => withTempExecutable(async executablePath => {
    const workspaceA = { workspaceId: "workspace-a", cwd: profileDirectory };
    const workspaceB = { workspaceId: "workspace-b", cwd: join(profileDirectory, "other-project") };
    const starts: string[] = [], stops: string[] = [];
    let fresh = 0;
    const pool = createDesktopRuntimeSessionPort({
      sessionLeaseStore: new InMemorySessionLeaseStore(),
      workerPortFactory: ({ resumeSessionId, nextRuntimeEpoch }) => {
        const sessionId = resumeSessionId ?? `context-${++fresh}`;
        const epoch = nextRuntimeEpoch();
        const worker = fakeSessionPort({ ready: true, snapshot: { ...SNAPSHOT, sessionId: sessionId as SessionId, runtimeId: `runtime-${sessionId}` as RuntimeId, runtimeEpoch: epoch as RuntimeEpoch } }).port;
        let alive = true;
        return {
          async start(context) {
            starts.push(sessionId);
            const session = (await worker.start(context))!;
            session.hello = () => alive ? { ...HELLO_VIEW, runtimeId: `runtime-${sessionId}`, runtimeEpoch: epoch } : undefined;
            return session;
          },
          async stop() { if (alive) stops.push(sessionId); alive = false; },
        };
      },
    });
    const composition = await createDesktopHostComposition({
      platform: fakePlatform(profileDirectory).port, authorityLock: fakeAuthorityLock().port,
      privateEndpoint: fakePrivateEndpoint().port,
      resolver: { probe: fullParityProbe() }, preference: { kind: "system", executable: executablePath, allowLimited: false },
      runtimeSession: pool,
      facade: { getActiveWorkspace: () => workspaceA, resolveImportWorkspace: async id => id === workspaceA.workspaceId ? workspaceA.cwd : workspaceB.cwd },
    });
    const command = async (transport: import("@omp-studio/client-contract").ClientTransport, id: string, force = true) => {
      const receipt = new Promise<import("@omp-studio/client-contract").CommandReceipt>(resolve => {
        const off = transport.subscribe({ scope: "command", requestId: id as CommandRequestId }, event => {
          if (event.kind === "command.receipt") { off(); resolve(event.receipt); }
        });
      });
      await transport.command({ commandName: "runtime.ensure", input: { force }, requestId: id as CommandRequestId, idempotencyKey: id as IdempotencyKey });
      return receipt;
    };
    try {
      const active = pool.sessionFor!("context-1")!;
      const background = (await pool.openContextSession!(workspaceB, { kind: "resume", sessionId: "background" }))!;
      const view = await composition.transport.openContext!({ workspaceId: workspaceB.workspaceId as WorkspaceId, sessionId: "background" as SessionId });
      assert.equal((await command(view, "restart-background")).status, "completed");
      assert.deepEqual(stops, ["background"]);
      assert.deepEqual(starts, ["context-1", "background", "background"]);
      const after = await view.bootstrap();
      assert.ok(after.runtime.runtimeEpoch! > background.controller.publication()!.snapshot.runtimeEpoch);
      assert.equal(after.snapshot?.sessionId, "background");
      assert.equal(pool.sessionFor!("context-1"), active);
      assert.equal((await composition.transport.bootstrap()).snapshot?.sessionId, "context-1");

      const wrong = await composition.transport.openContext!({ workspaceId: workspaceB.workspaceId as WorkspaceId, sessionId: "context-1" as SessionId });
      for (const force of [false, true]) {
        const receipt = await command(wrong, `wrong-workspace-${force}`, force);
        assert.equal(receipt.status, "failed");
        if (receipt.status === "failed") {
          assert.equal(receipt.error.code, "INVALID_ARGUMENT");
          assert.match(receipt.error.message, /sidebar/);
        }
        assert.equal((await wrong.bootstrap()).runtime.unavailableCode, undefined, "a session conflict is not a launch failure");
        assert.equal((await composition.transport.bootstrap()).runtime.status, "connected");
        assert.deepEqual(stops, ["background"]);
      }
      const repaired = await composition.transport.openContext!({ workspaceId: workspaceA.workspaceId as WorkspaceId, sessionId: "context-1" as SessionId });
      assert.equal((await repaired.bootstrap()).runtime.status, "connected");
      const mirror = await composition.transport.openContext!({ workspaceId: workspaceB.workspaceId as WorkspaceId, sessionId: "background" as SessionId });
      const moving = pool.sessionFor!("background", workspaceB.workspaceId)!;
      await pool.synchronizeSessionIdentity!(moving, workspaceA);
      for (const bound of [view, mirror]) {
        const afterMove = await bound.bootstrap();
        assert.equal(afterMove.selected.workspaceId, workspaceA.workspaceId);
        assert.equal(afterMove.snapshot?.sessionId, "background");
      }
      assert.equal((await command(view, "reuse-moved", false)).status, "completed");
      assert.equal(pool.sessionFor!("background", workspaceA.workspaceId), moving);
      assert.equal((await command(mirror, "restart-moved")).status, "completed");
      assert.equal((await view.bootstrap()).snapshot?.sessionId, "background");
      assert.equal((await repaired.bootstrap()).snapshot?.sessionId, "context-1");
      assert.equal((await wrong.bootstrap()).selected.workspaceId, workspaceB.workspaceId);
      await mirror.close();
      await repaired.close(); await wrong.close(); await view.close();
    } finally { await composition.shutdown(); }
  }));
});

test("composition follows the P1 initialization order and bootstraps read-only without a runtime", async () => {
  await withTempProfile(async (profileDirectory) => {
    const platform = fakePlatform(profileDirectory);
    const lock = fakeAuthorityLock();
    const endpoint = fakePrivateEndpoint();
    const session = fakeSessionPort();
    const composition = await createDesktopHostComposition({
      platform: platform.port,
      authorityLock: lock.port,
      privateEndpoint: endpoint.port,
      runtimeSession: session.port,
      resolver: { probe: fullParityProbe() },
    });

    try {
      // Managed preference with nothing installed resolves to rejected: the
      // session port must never be invoked and the composition is read-only.
      assert.deepEqual(session.calls, []);
      assert.equal(composition.status, "read-only");
      assert.deepEqual(platform.calls, ["appDataDirectory"]);
      assert.deepEqual(lock.calls, ["acquire"]);
      assert.deepEqual(endpoint.calls, ["endpoint.create"]);
      assert.deepEqual(session.contexts, []);

      const bootstrap = await composition.facade.bootstrap();
      assertWithoutSnapshot(bootstrap);
      assert.equal(bootstrap.runtime.unavailableCode, "resolution-rejected");
      assert.equal(bootstrap.authority.authorityId, "auth-0001");
      assert.equal(typeof bootstrap.authority.authorityEpoch, "number");
      assert.ok(bootstrap.authority.authorityEpoch >= 1);
      assert.equal(lock.released, false);
      assert.deepEqual(endpoint.calls, ["endpoint.create"]);
    } finally { await composition.shutdown(); }
  });
});

// ---------------------------------------------------------------------------
// Trusted resolution -> ready composition
// ---------------------------------------------------------------------------

test("a trusted resolution creates the runtime session and bootstraps ready", async () => {
  await withTempProfile(async (profileDirectory) => {
    await withTempExecutable(async (executablePath) => {
      const platform = fakePlatform(profileDirectory);
      const lock = fakeAuthorityLock();
      const endpoint = fakePrivateEndpoint();
      const session = fakeSessionPort({ ready: true });
      const composition = await createDesktopHostComposition({
        platform: platform.port,
        authorityLock: lock.port,
        privateEndpoint: endpoint.port,
        runtimeSession: session.port,
        resolver: { probe: fullParityProbe() },
        preference: { kind: "system", executable: executablePath, allowLimited: false },
      });

      try {
        assert.equal(composition.status, "ready");
        // Order: profile directory -> lock -> endpoint -> session.
        assert.deepEqual(platform.calls, ["appDataDirectory"]);
        assert.deepEqual(lock.calls, ["acquire"]);
        assert.deepEqual(endpoint.calls, ["endpoint.create"]);
        assert.deepEqual(session.calls, ["session.start"]);
        assert.equal(session.contexts.length, 1);
        const context = session.contexts[0];
        assert.ok(context);
        assert.equal(context.resolution.classification, "compatible-system");
        assert.equal(context.endpoint.kind, "in-memory");
        assert.equal(context.profileDirectory, profileDirectory);
        assert.equal(context.runtimeInstallDirectory, join(profileDirectory, "runtimes"));

        const bootstrap = await composition.facade.bootstrap();
        assert.equal(bootstrap.runtime.status, "connected");
        assert.equal(bootstrap.runtime.classification, "compatible-system");
        assert.equal(bootstrap.runtime.runtimeId, "rt-0001");
        assertWithSnapshot(bootstrap);
        assert.equal(bootstrap.stateVersion, 1);
        assert.equal(lock.released, false);
        assert.deepEqual(endpoint.calls, ["endpoint.create"]);
      } finally { await composition.shutdown(); }
    });
  });
});

test("isBusy reports streaming residents first and falls back to the current snapshot", async () => {
  await withTempProfile(async (profileDirectory) => {
    await withTempExecutable(async (executablePath) => {
      const baseOptions = () => ({
        platform: fakePlatform(profileDirectory).port,
        authorityLock: fakeAuthorityLock().port,
        privateEndpoint: fakePrivateEndpoint().port,
        resolver: { probe: fullParityProbe() },
        preference: { kind: "system" as const, executable: executablePath, allowLimited: false },
      });

      const residentsWith = (phase: "running" | "compacting" | "waiting" | "idle"): ResidentsReadModel => ({
        residents: [
          {
            sessionId: "sess-0002" as SessionId,
            workspaceId: "ws-0001" as WorkspaceId,
            phase,
            pendingMessages: 0,
            lastActivityAt: T0,
          },
        ],
        activeSessionId: "sess-0002" as SessionId,
        generatedAt: T0,
      });

      const withResidents = async (phase: "running" | "compacting" | "waiting" | "idle"): Promise<DesktopHostComposition> =>
        createDesktopHostComposition({
          ...baseOptions(),
          runtimeSession: fakeSessionPort({ ready: true, listResidents: () => residentsWith(phase) }).port,
        });

      const assertBusy = async (opening: Promise<DesktopHostComposition>, expected: boolean) => {
        const composition = await opening;
        try { assert.equal(composition.isBusy(), expected); }
        finally { await composition.shutdown(); }
      };
      // Residents read model is authoritative when the port exposes one.
      await assertBusy(withResidents("running"), true);
      await assertBusy(withResidents("compacting"), true);
      await assertBusy(withResidents("waiting"), false);
      await assertBusy(withResidents("idle"), false);

      // Without a broker view the current session snapshot decides.
      const withSnapshot = async (snapshot: OperatorStateSnapshot): Promise<DesktopHostComposition> =>
        createDesktopHostComposition({
          ...baseOptions(),
          runtimeSession: fakeSessionPort({ ready: true, snapshot }).port,
        });
      await assertBusy(withSnapshot({ ...SNAPSHOT, isStreaming: true }), true);
      await assertBusy(withSnapshot({ ...SNAPSHOT, isCompacting: true }), true);
      await assertBusy(withSnapshot(SNAPSHOT), false);
    });
  });
});

test("managed install directory and trust are handed to the initial runtime session", async () => {
  await withTempProfile(async (profileDirectory) => {
    await withTempExecutable(async (executablePath) => {
      const installDirectory = await mkdtemp(join(tmpdir(), "omp-live-runtime-"));
      try {
        const session = fakeSessionPort({ ready: true });
        const trustedKeys = { "test-key": "test-public-key" };
        const composition = await createDesktopHostComposition({
          platform: fakePlatform(profileDirectory).port,
          authorityLock: fakeAuthorityLock().port,
          privateEndpoint: fakePrivateEndpoint().port,
          runtimeSession: session.port,
          resolver: { probe: fullParityProbe() },
          preference: { kind: "system", executable: executablePath, allowLimited: false },
          managedInstall: { installDirectory },
          installer: { trustedKeys },
        });
        assert.equal(session.contexts[0]?.runtimeInstallDirectory, installDirectory);
        assert.deepEqual(session.contexts[0]?.installer?.trustedKeys, trustedKeys);
        assert.ok(session.contexts[0]?.installerInstance);
        await composition.shutdown();
      } finally {
        await rm(installDirectory, { recursive: true, force: true });
      }
    });
  });
});

test("a not-ready session port yields a read-only composition without a fake snapshot", async () => {
  await withTempProfile(async (profileDirectory) => {
    await withTempExecutable(async (executablePath) => {
      const session = fakeSessionPort({ ready: false });
      const stages: string[] = [];
      const composition = await createDesktopHostComposition({
        platform: fakePlatform(profileDirectory).port,
        authorityLock: fakeAuthorityLock().port,
        privateEndpoint: fakePrivateEndpoint().port,
        runtimeSession: session.port,
        resolver: { probe: fullParityProbe() },
        preference: { kind: "system", executable: executablePath, allowLimited: false },
        deferredRuntime: true,
        facade: { reportStartup: stage => stages.push(stage) },
      });
      try {
        await composition.whenRuntimeReady?.();
        assert.deepEqual(stages, ["resolve", "settled"]);
        assert.equal(composition.status, "read-only");
        assert.deepEqual(session.calls, ["session.start"]);
        const bootstrap = await composition.facade.bootstrap();
        assertWithoutSnapshot(bootstrap);
        assert.equal(bootstrap.runtime.unavailableCode, "no-workspace");
      } finally { await composition.shutdown(); }
    });
  });
});

test("without a runtime session port the composition stays read-only even with a trusted resolution", async () => {
  await withTempProfile(async (profileDirectory) => {
    await withTempExecutable(async (executablePath) => {
      const stages: string[] = [];
      const composition = await createDesktopHostComposition({
        facade: { reportStartup: stage => stages.push(stage) },
        platform: fakePlatform(profileDirectory).port,
        authorityLock: fakeAuthorityLock().port,
        privateEndpoint: fakePrivateEndpoint().port,
        resolver: { probe: fullParityProbe() },
        preference: { kind: "system", executable: executablePath, allowLimited: false },
      });
      try {
        assert.equal(composition.status, "read-only");
        const bootstrap = await composition.facade.bootstrap();
        assertWithoutSnapshot(bootstrap);
        assert.equal(bootstrap.runtime.unavailableCode, "not-wired");
        assert.deepEqual(stages, ["resolve", "failed"]);
      } finally { await composition.shutdown(); }
    });
  });
});

test("managedInstall without trusted keys fails closed instead of reporting installed", async () => {
  await withTempProfile(async (profileDirectory) => {
    const composition = await createDesktopHostComposition({
      platform: fakePlatform(profileDirectory).port,
      authorityLock: fakeAuthorityLock().port,
      privateEndpoint: fakePrivateEndpoint().port,
      managedInstall: {},
      installer: {},
    });
    const events: Array<{ kind: string; receipt?: { status: string; error?: { message: string } } }> = [];
    composition.facade.subscribe({ scope: "all" }, (event) => events.push(event));
    const accepted = await composition.facade.command({
      commandName: "runtime.install",
      input: {},
      idempotencyKey: "idem-install-keys" as IdempotencyKey,
      requestId: "req-install-keys" as CommandRequestId,
    });
    assert.equal(accepted.status, "accepted");
    const started = Date.now();
    while (!events.some((event) => event.kind === "command.receipt") && Date.now() - started < 2000) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    const receipt = events.find((event) => event.kind === "command.receipt");
    assert.equal(receipt?.receipt?.status, "failed");
    assert.match(receipt?.receipt?.error?.message ?? "", /OMP_RUNTIME_TRUSTED_PUBLIC_KEY/u);
    await composition.shutdown();
  });
});

/** A Runtime artifact signed by a fresh "test-key", for the managed lookup on this host platform. */
async function writeSignedRuntimeArtifact(profileDirectory: string) {
  const artifact = join(profileDirectory, "artifact");
  await mkdir(artifact);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  // The managed lookup matches the host platform, so the fixture follows it.
  const hostPlatform = `${process.platform}-${process.arch}`, entrypoint = runtimeEntrypointFor(hostPlatform);
  const payload = "test executable; never executed";
  const manifest = JSON.stringify({
    runtimeVersion: HELLO.runtimeVersion, upstreamVersion: HELLO.upstreamVersion,
    upstreamCommit: UPSTREAM_COMMIT, patchsetVersion: "0.1.0", studioProtocol: { min: 1, max: 1 },
    profile: "full-parity-v1", capabilityHash: HELLO.capabilityManifest.hash,
    commandManifestHash: HELLO.commandManifestHash, platform: hostPlatform, entrypoint, channel: "stable",
  });
  const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
  const checksums = JSON.stringify({ algorithm: "sha256", files: { [entrypoint]: digest(payload), "runtime-manifest.json": digest(manifest) } });
  const signed = Buffer.concat([Buffer.from(manifest), Buffer.from("\0"), Buffer.from(checksums)]);
  await Promise.all([
    writeFile(join(artifact, entrypoint), payload),
    writeFile(join(artifact, "runtime-manifest.json"), manifest),
    writeFile(join(artifact, "checksums.json"), checksums),
    writeFile(join(artifact, "runtime-signature.json"), JSON.stringify({ algorithm: "ed25519", keyId: "test-key", payloadSha256: digest(signed), signature: sign(null, signed, privateKey).toString("base64url") })),
  ]);
  return { artifact, publicKey };
}

test("startup exposes activation failure and quarantine path through bootstrap diagnostics", async () => {
  await withTempProfile(async (profileDirectory) => {
    const { artifact, publicKey } = await writeSignedRuntimeArtifact(profileDirectory);
    const stages: string[] = [];
    const progress = createStartupProgress(({ stage }) => stages.push(stage));
    const composition = await createDesktopHostComposition({
      facade: { reportStartup: progress.report },
      platform: fakePlatform(profileDirectory).port,
      authorityLock: fakeAuthorityLock().port,
      privateEndpoint: fakePrivateEndpoint().port,
      installer: { trustedKeys: { "test-key": publicKey.export({ type: "spki", format: "pem" }) } },
      managedInstall: {
        seedOnStart: true, installDirectory: join(profileDirectory, "runtime"), locateArtifact: async () => artifact,
        activateOptions: { selfCheck: { run: async () => { throw Error("spawn EACCES: Runtime is not executable"); } } },
      },
    });
    try {
      const bootstrap = await composition.facade.bootstrap();
      assert.match(bootstrap.runtime.unavailableReason ?? "", /EACCES/);
      assert.match(bootstrap.runtime.unavailableReason ?? "", /\.quarantine-/);
      assert.deepEqual(stages, ["check", "source", "copy", "staged", "activationCheck", "selfCheck", "failed", "resolve", "failed"]);
    } finally { await composition.shutdown(); }
  });
});

test("failed bundled activation is recorded before a successful fallback connection", async () => {
  await withTempProfile(async profileDirectory => withTempExecutable(async executablePath => {
    const { artifact, publicKey } = await writeSignedRuntimeArtifact(profileDirectory);
    const progress = createStartupProgress(() => {});
    const composition = await createDesktopHostComposition({
      platform: fakePlatform(profileDirectory).port,
      authorityLock: fakeAuthorityLock().port,
      privateEndpoint: fakePrivateEndpoint().port,
      runtimeSession: fakeSessionPort({ ready: true }).port,
      resolver: { probe: fullParityProbe() },
      preference: { kind: "system", executable: executablePath, allowLimited: false },
      installer: { trustedKeys: { "test-key": publicKey.export({ type: "spki", format: "pem" }) } },
      managedInstall: {
        seedOnStart: true, locateArtifact: async () => artifact,
        activateOptions: { selfCheck: { run: async () => { throw new Error("bundled runtime failed"); } } },
      },
      facade: { getActiveWorkspace: () => ({ workspaceId: "ws-a", cwd: profileDirectory }), reportStartup: progress.report },
    });
    try {
      assert.equal(composition.status, "ready");
      assert.deepEqual(progress.current().history.slice(-4), ["selfCheck", "failed", "resolve", "launch"]);
      assert.equal(progress.current().stage, "settled");
    } finally { await composition.shutdown(); }
  }));
});

for (const rejectedContext of [false, true]) {
  test(`managed install initializes and refreshes the coordinator launch context (stale rejected context=${rejectedContext})`, async () => {
    await withTempProfile(async (profileDirectory) => {
      const { artifact, publicKey } = await writeSignedRuntimeArtifact(profileDirectory);
      const launches: DesktopRuntimeSessionContext[] = [];
      const port = createDesktopRuntimeSessionPort({
        sessionLeaseStore: new InMemorySessionLeaseStore(),
        workerPortFactory: () => {
          const worker = fakeSessionPort({ ready: true }).port;
          return { ...worker, start: async (context) => {
            assert.equal(context.resolution.classification, "managed");
            launches.push(context);
            return worker.start(context);
          } };
        },
      });
      if (rejectedContext) {
        await port.start({ resolution: { classification: "rejected" } as never, profileDirectory,
          runtimeInstallDirectory: join(profileDirectory, "runtime"), endpoint: privateEndpoint("in-memory", "authority-0001") });
      }
      const composition = await createDesktopHostComposition({
        platform: fakePlatform(profileDirectory).port,
        authorityLock: fakeAuthorityLock().port,
        privateEndpoint: fakePrivateEndpoint().port,
        runtimeSession: port,
        installer: { trustedKeys: { "test-key": publicKey.export({ type: "spki", format: "pem" }) } },
        resolver: { probe: fullParityProbe() },
        managedInstall: { installDirectory: join(profileDirectory, "runtime"), locateArtifact: async () => artifact, activateOptions: { selfCheck: { run: async () => undefined } } },
        facade: { getActiveWorkspace: () => ({ workspaceId: "ws-0001", cwd: profileDirectory }), openUrl: async () => {} },
      });
      const events: Array<{ kind: string; receipt?: { status: string; error?: { message: string } } }> = [];
      composition.facade.subscribe({ scope: "all" }, (event) => events.push(event));
      try {
        await composition.facade.command({ commandName: "runtime.install", input: {}, requestId: "install" as CommandRequestId, idempotencyKey: "install" as IdempotencyKey });
        assert.equal(composition.isBusy(), true);
        const installingFacade = composition.facade;
        await composition.reload();
        assert.equal(composition.facade, installingFacade);
        assert.equal(composition.isBusy(), true);
        const deadline = Date.now() + 5000;
        while (!events.some((event) => event.kind === "command.receipt") && Date.now() < deadline) {
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
        const receipt = events.find((event) => event.kind === "command.receipt")?.receipt;
        assert.equal(receipt?.status, "completed", receipt?.error?.message);
        assert.equal(launches.length, 1);
        assert.equal((await launches[0]?.installerInstance?.currentManifest())?.manifest.runtimeVersion, HELLO.runtimeVersion);
        assert.equal((await composition.facade.bootstrap()).runtime.status, "connected");
        assert.equal(composition.isBusy(), false);
        // Login must use the just-installed Runtime, even with no system omp.
        const loginEvents: typeof events = [];
        const off = composition.facade.subscribe({ scope: "all" }, event => loginEvents.push(event));
        const spawn = mock.method(childProcess, "spawn", ((exe: string, args: string[]) => {
          assert.ok(exe.startsWith(profileDirectory));
          assert.equal(basename(exe), runtimeEntrypointFor(`${process.platform}-${process.arch}`));
          assert.deepEqual(args, ["--mode", "rpc"]);
          const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true });
          child.stdin.on("data", data => {
            assert.equal(JSON.parse(String(data)).providerId, "openai-codex");
            child.stdout.write(JSON.stringify({ type: "response", command: "login", success: true }) + "\n");
          });
          queueMicrotask(() => child.stdout.write(JSON.stringify({ type: "ready" }) + "\n"));
          return child;
        }) as unknown as typeof childProcess.spawn);
        syncBuiltinESMExports();
        try {
          await composition.facade.command({ commandName: "models.login.start", input: { providerId: "openai-codex" }, requestId: "login" as CommandRequestId, idempotencyKey: "login" as IdempotencyKey });
          const deadline = Date.now() + 2000;
          while (!loginEvents.some(event => event.kind === "command.receipt") && Date.now() < deadline) await new Promise<void>(resolve => setImmediate(resolve));
          assert.equal(loginEvents.find(event => event.kind === "command.receipt")?.receipt?.status, "completed");
          assert.equal(spawn.mock.callCount(), 1);
        } finally { spawn.mock.restore(); syncBuiltinESMExports(); off(); }
      } finally { await composition.shutdown(); }
    });
  });
}

test("managedInstall.prepareStaging reaches the installer when the keys come from the packaged directory", async () => {
  await withTempProfile(async (profileDirectory) => {
    const { artifact, publicKey } = await writeSignedRuntimeArtifact(profileDirectory);
    const keys = join(profileDirectory, "runtime-keys");
    await mkdir(keys);
    await writeFile(join(keys, "trusted-public.pem"), publicKey.export({ type: "spki", format: "pem" }));
    await writeFile(join(keys, "trusted-keys.json"), JSON.stringify({ schema: 1, activeKeyId: "test-key", keys: { "test-key": "trusted-public.pem" } }));
    const staged: string[] = [];
    const startupStages: string[] = [];
    const composition = await createDesktopHostComposition({
      platform: fakePlatform(profileDirectory).port,
      authorityLock: fakeAuthorityLock().port,
      privateEndpoint: fakePrivateEndpoint().port,
      runtimeSession: createDesktopRuntimeSessionPort({
        sessionLeaseStore: new InMemorySessionLeaseStore(),
        workerPortFactory: () => fakeSessionPort({ ready: true }).port,
      }),
      resolver: { probe: fullParityProbe() },
      managedInstall: {
        installDirectory: join(profileDirectory, "runtime"),
        trustedKeysDirectory: keys,
        environmentTrustedKeys: false,
        locateArtifact: async () => artifact,
        activateOptions: { selfCheck: { run: async () => undefined } },
        prepareStaging: async (directory) => { staged.push(directory); },
      },
      facade: {
        getActiveWorkspace: () => ({ workspaceId: "ws-0001", cwd: profileDirectory }),
        reportStartup: stage => startupStages.push(stage),
      },
    });
    const events: Array<{ kind: string; receipt?: { status: string; error?: { message: string } } }> = [];
    composition.facade.subscribe({ scope: "all" }, (event) => events.push(event));
    try {
      await composition.facade.command({ commandName: "runtime.install", input: {}, requestId: "install-staging" as CommandRequestId, idempotencyKey: "install-staging" as IdempotencyKey });
      const deadline = Date.now() + 5000;
      while (!events.some((event) => event.kind === "command.receipt") && Date.now() < deadline) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      const receipt = events.find((event) => event.kind === "command.receipt")?.receipt;
      assert.equal(receipt?.status, "completed", receipt?.error?.message);
      assert.equal(staged.length, 1);
      assert.match(basename(staged[0]!), /^\.staging-/u);
      assert.deepEqual(startupStages, ["resolve", "failed", "settled"], "successful repair retires the failed startup");
    } finally { await composition.shutdown(); }
  });
});

// ---------------------------------------------------------------------------
// Second owner fails closed
// ---------------------------------------------------------------------------

test("a second owner rejects without creating an endpoint or releasing anything", async () => {
  await withTempProfile(async (profileDirectory) => {
    const lock = fakeAuthorityLock(new AuthorityAlreadyOwnedError("desktop", T0));
    const endpoint = fakePrivateEndpoint();
    const session = fakeSessionPort();
    await assert.rejects(
      createDesktopHostComposition({
        platform: fakePlatform(profileDirectory).port,
        authorityLock: lock.port,
        privateEndpoint: endpoint.port,
        runtimeSession: session.port,
      }),
      (error: unknown) => error instanceof AuthorityAlreadyOwnedError,
    );
    assert.deepEqual(lock.calls, ["acquire"]);
    assert.deepEqual(endpoint.calls, []);
    assert.deepEqual(session.calls, []);
    assert.equal(lock.released, false);
  });
});

// ---------------------------------------------------------------------------
// Reload preservation
// ---------------------------------------------------------------------------

test("reload returns the same composition, swaps the facade and leaves Host/Runtime alive", async () => {
  await withTempProfile(async (profileDirectory) => {
    await withTempExecutable(async (executablePath) => {
      const lock = fakeAuthorityLock();
      const endpoint = fakePrivateEndpoint();
      const session = fakeSessionPort({ ready: true });
      const composition = await createDesktopHostComposition({
        platform: fakePlatform(profileDirectory).port,
        authorityLock: lock.port,
        privateEndpoint: endpoint.port,
        runtimeSession: session.port,
        resolver: { probe: fullParityProbe() },
        preference: { kind: "system", executable: executablePath, allowLimited: false },
      });
      try {
        const oldFacade = composition.facade;

        const reloaded: DesktopHostComposition = await composition.reload();

        assert.equal(reloaded, composition);
        assert.notEqual(composition.facade, oldFacade);
        assert.deepEqual(session.calls, ["session.start"]);
        assert.deepEqual(endpoint.calls, ["endpoint.create"]);
        assert.deepEqual(lock.calls, ["acquire"]);
        assert.equal(lock.released, false);

        // The old client session is closed; the new one serves a fresh bootstrap.
        await assert.rejects(
          () => oldFacade.bootstrap(),
          (error: unknown) => {
            assertClosedFacadeError(error);
            return true;
          },
        );
        const bootstrap = await composition.facade.bootstrap();
        assert.equal(bootstrap.runtime.status, "connected");
        assert.equal("snapshot" in bootstrap, true);
      } finally { await composition.shutdown(); }
    });
  });
});

// ---------------------------------------------------------------------------
// Shutdown ordering and fail-closed behavior
// ---------------------------------------------------------------------------

test("shutdown orders facade close, runtime stop, endpoint release, lease release", async () => {
  await withTempProfile(async (profileDirectory) => {
    await withTempExecutable(async (executablePath) => {
      const lock = fakeAuthorityLock();
      const endpoint = fakePrivateEndpoint();
      const session = fakeSessionPort({ ready: true });
      const composition = await createDesktopHostComposition({
        platform: fakePlatform(profileDirectory).port,
        authorityLock: lock.port,
        privateEndpoint: endpoint.port,
        runtimeSession: session.port,
        resolver: { probe: fullParityProbe() },
        preference: { kind: "system", executable: executablePath, allowLimited: false },
      });
      // The facade client session must be closed before the runtime stops.
      session.beforeStop(async () => {
        await assert.rejects(
          () => composition.facade.bootstrap(),
          (error: unknown) => {
            assertClosedFacadeError(error);
            return true;
          },
        );
      });

      await composition.shutdown();

      assert.deepEqual(session.calls, ["session.start", "session.stop"]);
      assert.deepEqual(endpoint.calls, ["endpoint.create", "endpoint.release"]);
      assert.deepEqual(lock.calls, ["acquire", "lease.release"]);
      assert.equal(lock.released, true);
      await assert.rejects(
        () => composition.facade.bootstrap(),
        (error: unknown) => {
          assertClosedFacadeError(error);
          return true;
        },
      );
      // A second shutdown is a no-op.
      await composition.shutdown();
      assert.deepEqual(lock.calls, ["acquire", "lease.release"]);
    });
  });
});

test("shutdown failure fails closed and never releases a lease it owns", async () => {
  await withTempProfile(async (profileDirectory) => {
    await withTempExecutable(async (executablePath) => {
      const lock = fakeAuthorityLock();
      const endpoint = fakePrivateEndpoint({ releaseError: new Error("endpoint release failed") });
      const session = fakeSessionPort({ ready: true });
      const composition = await createDesktopHostComposition({
        platform: fakePlatform(profileDirectory).port,
        authorityLock: lock.port,
        privateEndpoint: endpoint.port,
        runtimeSession: session.port,
        resolver: { probe: fullParityProbe() },
        preference: { kind: "system", executable: executablePath, allowLimited: false },
      });

      await assert.rejects(() => composition.shutdown(), /endpoint release failed/u);

      // Runtime was stopped but the authority lease stays held (fail closed).
      assert.deepEqual(session.calls, ["session.start", "session.stop"]);
      assert.deepEqual(endpoint.calls, ["endpoint.create", "endpoint.release"]);
      assert.deepEqual(lock.calls, ["acquire"]);
      assert.equal(lock.released, false);
    });
  });
});

test("update restart rechecks commands accepted while the restore intent is being saved", async () => {
  await withTempProfile(async (profileDirectory) => {
    await withTempExecutable(async (executablePath) => {
      const session = fakeSessionPort({ ready: true });
      let finishOpen!: (value: { workspaces: [] }) => void;
      let acceptDuringPrepare = true;
      let began = false;
      const composition = await createDesktopHostComposition({
        platform: fakePlatform(profileDirectory).port,
        authorityLock: fakeAuthorityLock().port,
        privateEndpoint: fakePrivateEndpoint().port,
        runtimeSession: session.port,
        resolver: { probe: fullParityProbe() },
        preference: { kind: "system", executable: executablePath, allowLimited: false },
        facade: { workspaces: {
          list: () => ({ workspaces: [] }),
          open: () => new Promise(resolve => { finishOpen = resolve; }),
          pick: async () => ({ workspaces: [] }),
        } },
      });
      session.port.prepareRestart = async beforeStop => {
        // The real port yields while persisting the restore intent.
        await new Promise<void>(resolve => setImmediate(resolve));
        if (acceptDuringPrepare) await composition.facade.command({
          commandName: "workspace.open", input: { workspaceId: "ws-0001" as WorkspaceId },
          requestId: "restart-workspace" as CommandRequestId, idempotencyKey: "restart-workspace" as IdempotencyKey,
        });
        await beforeStop?.();
        await session.port.stop();
      };
      try {
        await assert.rejects(() => composition.prepareUpdateRestart!(() => { began = true; }),
          error => error instanceof UpdateRestartBlockedError && /Commands/.test(error.message));
        assert.equal(began, false);
        assert.equal(composition.isBusy(), false);
        assert.match(composition.updateRestartBlocker!()!, /Commands/);
        assert.deepEqual(session.calls, ["session.start"]);
        assert.equal((await composition.facade.bootstrap()).runtime.status, "connected");

        finishOpen({ workspaces: [] });
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.equal(composition.updateRestartBlocker!(), undefined);
        acceptDuringPrepare = false;
        session.beforeStop(async () => {
          assert.equal(began, true);
          await assert.rejects(() => composition.facade.bootstrap(), error => {
            assertClosedFacadeError(error);
            return true;
          });
        });
        await composition.prepareUpdateRestart!(() => { began = true; });
        assert.equal(began, true);
        assert.deepEqual(session.calls, ["session.start", "session.stop"]);
        await assert.rejects(() => composition.facade.command({
          commandName: "workspace.open", input: { workspaceId: "ws-0001" as WorkspaceId },
          requestId: "after-restart" as CommandRequestId, idempotencyKey: "after-restart" as IdempotencyKey,
        }), error => { assertClosedFacadeError(error); return true; });
      } finally { finishOpen?.({ workspaces: [] }); await composition.shutdown(); }
    });
  });
});

test("update restart reports shutdown started before a later Host cleanup failure", async () => {
  await withTempProfile(async (profileDirectory) => {
    await withTempExecutable(async (executablePath) => {
      const session = fakeSessionPort({ ready: true });
      const composition = await createDesktopHostComposition({
        platform: fakePlatform(profileDirectory).port,
        authorityLock: fakeAuthorityLock().port,
        privateEndpoint: fakePrivateEndpoint({ releaseError: new Error("endpoint release failed") }).port,
        runtimeSession: session.port,
        resolver: { probe: fullParityProbe() },
        preference: { kind: "system", executable: executablePath, allowLimited: false },
      });
      let began = false;
      session.port.prepareRestart = async beforeStop => {
        await beforeStop?.();
        assert.equal(began, true);
        await session.port.stop();
      };
      await composition.prepareUpdateRestart!(() => { began = true; });
      await assert.rejects(() => composition.shutdown(), /endpoint release failed/);
      assert.equal(began, true);
      assert.ok(session.calls.includes("session.stop"));
    });
  });
});

// ---------------------------------------------------------------------------
// Creation failure cleanup
// ---------------------------------------------------------------------------

test("creation failure releases every acquired resource without masking the original error", async () => {
  await withTempProfile(async (profileDirectory) => {
    const lock = fakeAuthorityLock();
    const endpoint = fakePrivateEndpoint({ fail: true });
    await assert.rejects(
      createDesktopHostComposition({
        platform: fakePlatform(profileDirectory).port,
        authorityLock: lock.port,
        privateEndpoint: endpoint.port,
      }),
      /endpoint creation failed/u,
    );
    assert.deepEqual(lock.calls, ["acquire", "lease.release"]);
    assert.equal(lock.released, true);
    assert.deepEqual(endpoint.calls, ["endpoint.create"]);
  });
});

test("a session start failure keeps a read-only Host facade", async () => {
  await withTempProfile(async (profileDirectory) => {
    await withTempExecutable(async (executablePath) => {
      const lock = fakeAuthorityLock();
      const endpoint = fakePrivateEndpoint();
      const session = fakeSessionPort({ startError: new Error("runtime failed to start") });
      const composition = await createDesktopHostComposition({
        platform: fakePlatform(profileDirectory).port,
        authorityLock: lock.port,
        privateEndpoint: endpoint.port,
        runtimeSession: session.port,
        resolver: { probe: fullParityProbe() },
        preference: { kind: "system", executable: executablePath, allowLimited: false },
      });
      assert.equal(composition.status, "read-only");
      const bootstrap = await composition.facade.bootstrap();
      assertWithoutSnapshot(bootstrap);
      assert.equal(bootstrap.runtime.unavailableCode, "launch-failed");
      assert.match(bootstrap.runtime.unavailableReason ?? "", /runtime failed to start/u);
      assert.deepEqual(session.calls, ["session.start", "session.stop"]);
      assert.deepEqual(endpoint.calls, ["endpoint.create"]);
      assert.deepEqual(lock.calls, ["acquire"]);
      assert.equal(lock.released, false);
      await composition.shutdown();
    });
  });
});

// ---------------------------------------------------------------------------
// Authority identity stability
// ---------------------------------------------------------------------------

test("the authority identity is stable across reloads for one lease", async () => {
  await withTempProfile(async (profileDirectory) => {
    const lock = fakeAuthorityLock();
    const composition = await createDesktopHostComposition({
      platform: fakePlatform(profileDirectory).port,
      authorityLock: lock.port,
      privateEndpoint: fakePrivateEndpoint().port,
    });
    try {
      const first = await composition.facade.bootstrap();
      await composition.reload();
      const second = await composition.facade.bootstrap();
      assert.deepEqual(first.authority, second.authority);
      assert.ok(first.authority.authorityEpoch >= 1);
    } finally { await composition.shutdown(); }
  });
});

test("Runtime maintenance rejects missing rollback targets and active residents", async () => {
  await withTempProfile(async (profileDirectory) => {
    let busy = false;
    const composition = await createDesktopHostComposition({
      platform: fakePlatform(profileDirectory).port,
      authorityLock: fakeAuthorityLock().port,
      privateEndpoint: fakePrivateEndpoint().port,
      runtimeSession: fakeSessionPort({
        listResidents: () => ({
          residents: busy ? [{ phase: "running", sessionId: "session-test" as ResidentsReadModel["residents"][number]["sessionId"], workspaceId: "workspace-test" as WorkspaceId, pendingMessages: 0, lastActivityAt: T0 }] : [],
          generatedAt: T0,
        } as ResidentsReadModel),
      }).port,
    });
    try {
      assert.ok(composition.rollbackRuntime);
      assert.ok(composition.pruneRuntimes);
      await assert.rejects(() => composition.rollbackRuntime!(), /No previous Runtime/);
      await composition.pruneRuntimes();
      busy = true;
      await assert.rejects(() => composition.rollbackRuntime!(), /Finish active sessions/);
      await assert.rejects(() => composition.pruneRuntimes!(), /Finish active sessions/);
    } finally {
      await composition.shutdown();
    }
  });
});

test("openView and openContext reject once shutdown has begun", async () => {
  await withTempProfile(async (profileDirectory) => {
    const composition = await createDesktopHostComposition({
      platform: fakePlatform(profileDirectory).port,
      authorityLock: fakeAuthorityLock().port,
      privateEndpoint: fakePrivateEndpoint().port,
      runtimeSession: fakeSessionPort({ ready: true }).port,
    });
    await composition.shutdown();
    await assert.rejects(() => composition.openView!(), /closed/);
    const openContext = (composition.facade as unknown as { openContext?: (scope: { workspaceId: WorkspaceId }) => Promise<unknown> }).openContext;
    assert.ok(openContext);
    await assert.rejects(() => openContext({ workspaceId: "ws-0001" as WorkspaceId }), /closed/);
  });
});

test("shutdown finishes releasing runtime, endpoint, and lease even when a sub-resource cleanup fails", async () => {
  await withTempProfile(async (profileDirectory) => {
    await withTempExecutable(async (executablePath) => {
      const lock = fakeAuthorityLock();
      const endpoint = fakePrivateEndpoint();
      const session = fakeSessionPort({ ready: true });
      const composition = await createDesktopHostComposition({
        platform: fakePlatform(profileDirectory).port,
        authorityLock: lock.port,
        privateEndpoint: endpoint.port,
        runtimeSession: session.port,
        resolver: { probe: fullParityProbe() },
        preference: { kind: "system", executable: executablePath, allowLimited: false },
        facade: {
          disposeHostOperations: () => {
            throw new Error("sub-resource cleanup failed");
          },
        },
      });

      await assert.rejects(() => composition.shutdown(), /sub-resource cleanup failed/);
      assert.deepEqual(session.calls, ["session.start", "session.stop"]);
      assert.deepEqual(endpoint.calls, ["endpoint.create", "endpoint.release"]);
      assert.deepEqual(lock.calls, ["acquire", "lease.release"]);
      assert.equal(lock.released, true);
    });
  });
});

for (const withProject of [false, true]) test(`Chat resumes cold from a Chat context ${withProject ? "with" : "without"} a selected project`, async () => {
  await withTempProfile(async profile => withTempExecutable(async executablePath => {
    const state = join(profile, "state");
    const alias = join(profile, "state-alias");
    await mkdir(state);
    await symlink(state, alias, process.platform === "win32" ? "junction" : "dir");
    const initialChatCwd = join(alias, "chat", "work");
    const registry = new WorkspaceRegistry(join(profile, "workspaces.json"));
    const chatWorkspace = { get cwd() { return registry.get(CHAT_WORKSPACE_ID)?.canonicalPath ?? initialChatCwd; }, ensure: async () => {
      await mkdir(initialChatCwd, { recursive: true });
      return (await registry.upsertByPath(await realpath(initialChatCwd), undefined, "Chat", false, "chat")).canonicalPath;
    } };
    const projectCwd = join(profile, "project");
    await mkdir(projectCwd);
    const project = withProject ? await registry.upsertByPath(projectCwd) : undefined;
    const activeProject = project && { workspaceId: project.workspaceId, cwd: project.canonicalPath };
    const previousAgentDir = process.env.OMP_AGENT_DIR;
    process.env.OMP_AGENT_DIR = join(profile, "agent");
    const launches: string[] = [];
    const pool = createDesktopRuntimeSessionPort({
      chatWorkspace, workspaces: registry, sessionLeaseStore: new InMemorySessionLeaseStore(),
      workerPortFactory: startup => {
        const worker = fakeSessionPort({ ready: true, snapshot: {
          ...SNAPSHOT,
          sessionId: (startup.resumeSessionId ?? (startup.sessionKind === "chat" ? "new-chat" : "agent-home")) as SessionId,
          ...(startup.sessionKind === undefined ? {} : { sessionKind: startup.sessionKind }),
          chatSystemPrompt: startup.chatSystemPrompt ?? { mode: "none" },
        } }).port;
        return {
          start: async context => {
            launches.push(context.workspace!.workspaceId);
            return worker.start(context);
          },
          stop: () => worker.stop(),
        };
      },
    });
    const workspaces = createOmpWorkspaceService({
      registry, pickDirectory: async () => undefined, chatWorkspaceId: CHAT_WORKSPACE_ID,
      isRuntimeBound: workspaceId => {
        const { activeSessionId, residents } = pool.listResidents!();
        return composition.status === "ready" && residents.some(row => row.sessionId === activeSessionId && row.workspaceId === workspaceId);
      },
      onActivated: async stored => await composition.rebindWorkspace({ workspaceId: stored.workspaceId, cwd: stored.canonicalPath }, { launchIfMissing: false }),
    });
    const composition = await createDesktopHostComposition({
      platform: fakePlatform(profile).port, authorityLock: fakeAuthorityLock().port,
      privateEndpoint: fakePrivateEndpoint().port, runtimeSession: pool,
      resolver: { probe: fullParityProbe() }, preference: { kind: "system", executable: executablePath, allowLimited: false },
      facade: { chatWorkspace, workspaces, getActiveWorkspace: () => activeProject,
        catalog: createWorkspaceSessionCatalog(() => activeProject?.cwd, id => id === CHAT_WORKSPACE_ID ? chatWorkspace.cwd : registry.get(id)?.canonicalPath, () => registry.list()),
      },
    });
    try {
      const root = composition.transport;
      const scope = await root.openContext!({ workspaceId: CHAT_WORKSPACE_ID });
      assert.equal((await scope.bootstrap()).selected.workspaceId, CHAT_WORKSPACE_ID);
      const projects = await scope.query({ queryName: "projects.list", input: {} });
      assert.ok(projects.ok);
      assert.equal(projects.result.chatWorkspaceId, CHAT_WORKSPACE_ID);
      assert.deepEqual(projects.result.workspaces.map(row => row.workspaceId), project ? [project.workspaceId] : []);
      const history = await scope.query({ queryName: "history.list", input: { workspaceId: CHAT_WORKSPACE_ID } });
      assert.ok(history.ok);
      assert.deepEqual(history.result.entries, []);
      await assert.rejects(() => lstat(initialChatCwd), { code: "ENOENT" });
      const initialLaunches = project ? [project.workspaceId] : [];
      assert.deepEqual(launches, initialLaunches);

      const receiptFor = (transport: typeof root, requestId: string) => new Promise<CommandReceipt>(resolve => {
        const off = transport.subscribe({ scope: "command", requestId: requestId as CommandRequestId }, event => {
          if (event.kind === "command.receipt") { off(); resolve(event.receipt); }
        });
      });
      const creation = receiptFor(scope, "create-chat");
      await scope.command({ commandName: "session.create", requestId: "create-chat" as CommandRequestId,
        idempotencyKey: "create-chat" as IdempotencyKey,
        input: { sessionKind: "chat", chatSystemPrompt: { mode: "custom", text: "A private prompt." }, approvalMode: "yolo" },
      });
      assert.equal((await creation).status, "completed");
      assert.deepEqual((await scope.bootstrap()).snapshot?.chatSystemPrompt, { mode: "custom", text: "A private prompt." });
      assert.equal((await root.bootstrap()).snapshot?.sessionId, withProject ? "agent-home" : undefined);
      assert.equal(registry.activeWorkspaceId, project?.workspaceId);
      assert.notEqual(chatWorkspace.cwd, initialChatCwd);

      const sessions = join(process.env.OMP_AGENT_DIR!, "sessions");
      await mkdir(sessions, { recursive: true });
      const message = { type: "message", id: "message-1", parentId: null, message: { role: "user", content: "hello", timestamp: 1 } };
      const saveChat = async (id: string, withMessage: boolean) => {
        await writeFile(join(sessions, `${id}.jsonl`), [
          { type: "session", id, cwd: chatWorkspace.cwd, studioOrigin: "studio-host", studioSessionKind: "chat", studioChatSystemPrompt: { mode: "none" } },
          ...(withMessage ? [message] : []),
        ].map(record => JSON.stringify(record)).join("\n") + "\n");
      };
      await saveChat("saved-chat", true);
      await saveChat("another-chat", withProject);
      if (project) {
        await writeFile(join(sessions, "agent-cold.jsonl"), [
          { type: "session", id: "agent-cold", cwd: project.canonicalPath, studioOrigin: "studio-host" },
          message,
        ].map(record => JSON.stringify(record)).join("\n") + "\n");
      }
      const found = await root.query({ queryName: "history.locate", input: { sessionId: "saved-chat" } });
      assert.ok(found.ok);
      assert.deepEqual(found.result.map(row => [row.workspaceId, row.entry.sessionKind]), [[CHAT_WORKSPACE_ID, "chat"]]);
      const resume = async (id: string, requestId = id) => {
        const resumption = receiptFor(root, requestId);
        await root.command({ commandName: "session.resume", requestId: requestId as CommandRequestId,
          idempotencyKey: requestId as IdempotencyKey, input: { threadId: threadIdFor(id) },
        });
        assert.equal((await resumption).status, "completed");
        const snapshot = (await root.bootstrap()).snapshot;
        assert.equal(snapshot?.sessionId, id);
        assert.equal(snapshot.sessionKind, "chat");
        assert.deepEqual(snapshot.chatSystemPrompt, { mode: "none" });
      };
      await resume("saved-chat");
      const activeHistory = await root.query({ queryName: "history.list", input: {} });
      assert.ok(activeHistory.ok);
      assert.ok(activeHistory.result.entries.some(entry => entry.sessionId === "saved-chat"));
      await resume("another-chat");
      assert.deepEqual(launches, [...initialLaunches, CHAT_WORKSPACE_ID, CHAT_WORKSPACE_ID, CHAT_WORKSPACE_ID]);
      assert.equal(registry.activeWorkspaceId, project?.workspaceId);
      const readTranscript = (id: string) => root.query({ queryName: "session.transcript.readPage", input: { sessionId: id as SessionId } });
      assert.ok((await readTranscript("saved-chat")).ok);
      await pool.evacuateResident!("another-chat", { replaceActive: false });
      assert.equal((await root.bootstrap()).snapshot, undefined);
      assert.equal((await readTranscript("saved-chat")).ok, false);
      if (project) {
        assert.ok((await readTranscript("agent-cold")).ok);
        await resume("another-chat", "reopen-chat");
        const reopened = receiptFor(root, "reopen-project");
        await root.command({ commandName: "workspace.open", requestId: "reopen-project" as CommandRequestId,
          idempotencyKey: "reopen-project" as IdempotencyKey, input: { workspaceId: project.workspaceId as WorkspaceId },
        });
        assert.equal((await reopened).status, "completed");
        assert.equal((await root.bootstrap()).snapshot?.sessionId, "agent-home");
        assert.equal(launches.at(-1), CHAT_WORKSPACE_ID);
      }
      await scope.close();
    } finally {
      if (previousAgentDir === undefined) delete process.env.OMP_AGENT_DIR;
      else process.env.OMP_AGENT_DIR = previousAgentDir;
      await composition.shutdown();
    }
  }));
});
