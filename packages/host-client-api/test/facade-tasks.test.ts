import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { test } from "node:test";
import type {
  ClientCommandRequest,
  ClientEvent,
  CommandRequestId,
  GitExecuteInput,
  GitHubExecuteInput,
  IdempotencyKey,
  PublicAuthorityIdentity,
  WorkspaceId,
} from "@omp-studio/client-contract";
import { StudioHostError, type HostBackend, type EvaluationCoordinator, type StudioRuntimeSessionController, type RuntimePublication } from "@omp-studio/studio-host";
import type { CommandId, EvaluationRecord, InteractionId, OperatorStateSnapshot, RuntimeViewOperation } from "@omp-studio/studio-protocol";
import {
  StudioHostClientFacade,
  createDefaultHostDiagnosticsFactory,
  type StudioHostClientFacadeOptions,
} from "../src/index.js";

const snapshot: OperatorStateSnapshot = {
  runtimeId: "runtime" as OperatorStateSnapshot["runtimeId"],
  runtimeEpoch: 3 as OperatorStateSnapshot["runtimeEpoch"],
  stateVersion: 8 as OperatorStateSnapshot["stateVersion"],
  sessionId: "active-chat" as OperatorStateSnapshot["sessionId"],
  isStreaming: false, isCompacting: false, activeMode: "normal", approvalMode: "always-ask",
  pendingMessages: 0, activeCommandIds: [], agentsRevision: 0, jobsRevision: 0, agents: [], jobs: [],
};

function makeFacade(options: Partial<StudioHostClientFacadeOptions>): StudioHostClientFacade {
  return new StudioHostClientFacade({
    authority: { authorityId: "authority" as PublicAuthorityIdentity["authorityId"], authorityEpoch: 1 as PublicAuthorityIdentity["authorityEpoch"] },
    platform: "win32", arch: "x64", backend: {} as HostBackend,
    capabilityManifest: () => undefined, commandManifest: () => undefined,
    catalog: { list: () => [] }, diagnostics: createDefaultHostDiagnosticsFactory(),
    install: async () => ({ status: "installed", signature: "verified" }),
    ...options,
  });
}

async function waitForReceipt(events: ClientEvent[], requestId: CommandRequestId) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const event = events.find(event => event.kind === "command.receipt" && event.receipt.requestId === requestId);
    if (event?.kind === "command.receipt") return event.receipt;
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  throw new Error(`Receipt ${requestId} was not emitted`);
}

test("Runtime installation locks writes before acceptance observers can submit another command", async () => {
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  let invokes = 0;
  let observedWrite: Promise<void> | undefined;
  const facade = makeFacade({
    runtime: { hello: () => ({ runtimeId: "runtime", runtimeEpoch: 3, classification: "managed" }), snapshot: () => snapshot },
    install: async () => { await gate; return { status: "installed", signature: "verified" }; },
    commands: {
      resume: () => snapshot, drop: () => snapshot, respond: () => snapshot,
      invoke: () => { invokes++; return snapshot; },
    },
  });
  const events: ClientEvent[] = [];
  facade.subscribe({ scope: "all" }, event => {
    events.push(event);
    if (event.kind === "command.accepted" && event.accepted.commandName === "runtime.install") {
      observedWrite = assert.rejects(facade.command({
        commandName: "runtime.settings.get", input: {},
        requestId: "observer-write" as CommandRequestId, idempotencyKey: "observer-write" as IdempotencyKey,
      }), { code: "UNAVAILABLE" });
    }
  });
  try {
    const requestId = "install" as CommandRequestId;
    await facade.command({ commandName: "runtime.install", input: {}, requestId, idempotencyKey: "install" as IdempotencyKey });
    assert.ok(observedWrite);
    await observedWrite;
    assert.equal(invokes, 0);
    finish();
    assert.equal((await waitForReceipt(events, requestId)).status, "completed");
    assert.equal(facade.runtimeInstallInProgress, false);
  } finally { finish(); await facade.close(); }
});

for (const fail of [false, true]) {
  test(`Runtime installation ${fail ? "failure" : "success"} unlocks writes before receipt observers run`, async () => {
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    let invokes = 0;
    let observedWrite: ReturnType<StudioHostClientFacade["command"]> | undefined;
    let lockedAtReceipt: boolean | undefined;
    const facade = makeFacade({
      runtime: { hello: () => ({ runtimeId: "runtime", runtimeEpoch: 3, classification: "managed" }), snapshot: () => snapshot },
      install: async () => {
        await gate;
        if (fail) throw new Error("Installation failed");
        return { status: "installed", signature: "verified" };
      },
      commands: {
        resume: () => snapshot, drop: () => snapshot, respond: () => snapshot,
        invoke: () => { invokes++; return snapshot; },
      },
    });
    const events: ClientEvent[] = [];
    facade.subscribe({ scope: "all" }, event => {
      events.push(event);
      if (event.kind === "command.receipt" && event.receipt.commandName === "runtime.install") {
        lockedAtReceipt = facade.runtimeInstallInProgress;
        observedWrite = facade.command({
          commandName: "runtime.settings.get", input: {},
          requestId: "receipt-write" as CommandRequestId, idempotencyKey: "receipt-write" as IdempotencyKey,
        });
        void observedWrite.catch(() => {});
      }
    });
    try {
      const requestId = "install" as CommandRequestId;
      await facade.command({ commandName: "runtime.install", input: {}, requestId, idempotencyKey: "install" as IdempotencyKey });
      finish();
      assert.equal((await waitForReceipt(events, requestId)).status, fail ? "failed" : "completed");
      assert.equal(lockedAtReceipt, false);
      assert.ok(observedWrite);
      assert.equal((await observedWrite).status, "accepted");
      assert.equal(invokes, 1);
      assert.equal((await waitForReceipt(events, "receipt-write" as CommandRequestId)).status, "completed");
    } finally { finish(); await facade.close(); }
  });
}

test("workbench reads preserve the requested session across a switch and default unscoped reads to the active session", async () => {
  const operations: RuntimeViewOperation[] = [];
  const session = {
    readRuntimeView: async (operation: RuntimeViewOperation) => {
      operations.push(operation);
      if (operation.sessionId !== snapshot.sessionId) throw new StudioHostError("COMMAND_BLOCKED", "Session changed");
      return { values: {} };
    },
    onConversationEvent: () => () => {}, onConversationResync: () => () => {},
  } as unknown as StudioRuntimeSessionController;
  const facade = makeFacade({
    runtime: { hello: () => ({ runtimeId: "runtime", runtimeEpoch: 3, classification: "managed" }),
      snapshot: () => snapshot, currentSession: () => session },
  });
  try {
    const stale = await facade.query({ queryName: "models.presets.list", input: { sessionId: "previous" } });
    assert.equal(stale.ok, false);
    assert.deepEqual(stale.error, { code: "INVALID_ARGUMENT", message: "Session changed" });
    assert.ok((await facade.query({ queryName: "runtime.settings.get", input: {} })).ok);
    assert.deepEqual(operations, [
      { kind: "runtime.views.workbenchRead", sessionId: "previous", read: { kind: "models.presets.list", sessionId: "previous" } },
      { kind: "runtime.views.workbenchRead", sessionId: snapshot.sessionId, read: { kind: "runtime.settings.get" } },
    ]);
  } finally { await facade.close(); }
});

for (const code of ["BUSY_STREAMING", "BUSY_COMPACTING", "REWIND_CONFLICT", "CAPABILITY_UNAVAILABLE"] as const) for (const ledgerFirst of [false, true]) {
  test(`rewind query and ${ledgerFirst ? "ledger-first" : "task"} receipts preserve ${code} from the Runtime`, async () => {
    const error = new StudioHostError(code, "Runtime explanation");
    const session = { readRuntimeView: async () => { throw error; }, onConversationEvent: () => () => {}, onConversationResync: () => () => {} } as unknown as StudioRuntimeSessionController;
    let publish!: (publication: RuntimePublication) => void;
    const facade = makeFacade({
      runtime: { hello: () => ({ runtimeId: "runtime", runtimeEpoch: 3, classification: "managed" }), snapshot: () => snapshot, currentSession: () => session,
        onPublication: listener => { publish = listener; return () => {}; } },
      commands: { resume: () => snapshot, drop: () => snapshot, respond: () => snapshot, invoke: async (operation, requestId) => {
        if (ledgerFirst) publish({ commitSeq: 1, publishedAt: "2026-12-01T00:00:00.000Z", snapshot, terminalOutcomes: [{
          commandId: "rewind-command" as never, requestId: requestId!, runtimeId: snapshot.runtimeId, runtimeEpoch: snapshot.runtimeEpoch,
          operationKind: operation.kind, requestedAt: "2026-12-01T00:00:00.000Z", status: "failed", errorCode: code, errorMessage: error.message,
        }] });
        throw error;
      } },
    });
    const events: ClientEvent[] = [];
    facade.subscribe({ scope: "all" }, event => events.push(event));
    try {
      const response = await facade.query({ queryName: "session.rewind.preview", input: { sessionId: snapshot.sessionId, targetId: "user" } });
      assert.deepEqual(response, { ok: false, queryName: "session.rewind.preview", error: { code, message: "Runtime explanation" } });
      assert.deepEqual(events, []); // preview never enters the command registry
      const requestId = code as CommandRequestId;
      await facade.command({ commandName: "session.rewind.execute", input: { targetId: "user", restoreFiles: true }, requestId, idempotencyKey: code as IdempotencyKey });
      const receipt = await waitForReceipt(events, requestId);
      assert.equal(receipt.status, "failed");
      assert.deepEqual(receipt.error, { code, message: "Runtime explanation" });
    } finally { await facade.close(); }
  });
}

test("unknown queries return an explicit error response", async () => {
  const facade = makeFacade({});
  try {
    const response = await facade.query({ queryName: "unknown.query" as never, input: {} as never });
    assert.equal(response.ok, false);
    assert.equal(response.queryName, "unknown.query");
    if (!response.ok) assert.equal(response.error.code, "COMMAND_UNKNOWN");
  } finally { await facade.close(); }
});

for (const fail of [false, true]) {
  test(`Runtime preparation ${fail ? "failure" : "success"} publishes connection changes before its receipt and replays without restart`, async () => {
    const events: ClientEvent[] = [];
    const calls: unknown[] = [];
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    let settled = false;
    let ready = false;
    const failure = { code: "CAPABILITY_UNAVAILABLE", message: "Runtime not installed" };
    const facade = makeFacade({ runtime: {
      hello: () => ready ? { runtimeId: "runtime", runtimeEpoch: 3, classification: "managed" } : undefined,
      snapshot: () => ready ? snapshot : undefined,
      startupState: () => settled ? undefined : "connecting",
      ensure: async input => {
        calls.push(input);
        await gate;
        settled = true;
        if (fail) throw failure;
        ready = true;
      },
    } });
    facade.subscribe({ scope: "all" }, event => events.push(event));
    const request: ClientCommandRequest<"runtime.ensure"> = {
      commandName: "runtime.ensure", input: { force: true },
      requestId: "prepare" as CommandRequestId, idempotencyKey: "prepare" as IdempotencyKey,
    };
    try {
      const accepted = await facade.command(request);
      assert.deepEqual(await facade.command(request), accepted);
      assert.deepEqual(calls, [{ force: true }]);
      assert.deepEqual(events.map(event => event.kind), ["command.accepted"]);
      finish();
      const receipt = await waitForReceipt(events, request.requestId);
      assert.equal(receipt.status, fail ? "failed" : "completed");
      if (receipt.status === "failed") assert.deepEqual(receipt.error, failure);
      assert.deepEqual(events.filter(event => event.kind !== "diagnostics.changed").map(event => event.kind), [
        "command.accepted", "runtime.changed", "command.receipt",
      ]);
      const eventCount = events.length;
      const replayId = "prepare-replay" as CommandRequestId;
      await facade.command({ ...request, requestId: replayId });
      assert.deepEqual(await waitForReceipt(events, replayId), { ...receipt, requestId: replayId });
      assert.equal(events.length, eventCount + 1);
      assert.equal(calls.length, 1);
    } finally {
      finish();
      await facade.close();
    }
  });
}

test("Git writes publish one repository refresh after completion, while command replay and remote-only writes do not refresh", async () => {
  const events: ClientEvent[] = [];
  const calls: Array<{ input: unknown; requestId: CommandRequestId | undefined }> = [];
  const execute = async (input: GitExecuteInput | GitHubExecuteInput, requestId?: CommandRequestId) => {
    calls.push({ input, requestId });
    return { operation: input.operation.kind, message: "Updated" };
  };
  const facade = makeFacade({
    git: { execute } as NonNullable<StudioHostClientFacadeOptions["git"]>,
    github: { execute } as NonNullable<StudioHostClientFacadeOptions["github"]>,
  });
  facade.subscribe({ scope: "all" }, event => events.push(event));
  const workspaceId = "workspace" as WorkspaceId;
  const scenarios: Array<{ commandName: "git.execute" | "github.execute"; input: GitExecuteInput | GitHubExecuteInput; refresh: boolean }> = [
    { commandName: "git.execute", input: { workspaceId, operation: { kind: "stage", paths: ["note.txt"] } }, refresh: true },
    { commandName: "github.execute", input: { workspaceId, operation: { kind: "pr.checkout", number: 12 } }, refresh: true },
    { commandName: "github.execute", input: { workspaceId, operation: { kind: "pr.comment", number: 12, body: "Reviewed" } }, refresh: false },
  ];
  try {
    for (const [index, scenario] of scenarios.entries()) {
      events.length = 0;
      const request = { commandName: scenario.commandName, input: scenario.input,
        requestId: `write-${index}` as CommandRequestId, idempotencyKey: `write-${index}` as IdempotencyKey };
      await facade.command(request);
      assert.equal((await waitForReceipt(events, request.requestId)).status, "completed");
      assert.deepEqual(events.map(event => event.kind), [
        "command.accepted", "command.receipt", ...(scenario.refresh ? ["git.repository.changed"] : []),
      ]);
      const eventCount = events.length;
      await facade.command({ ...request, requestId: `replay-${index}` as CommandRequestId });
      assert.deepEqual(events.slice(eventCount).map(event => event.kind), ["command.receipt"]);
      assert.equal(calls.length, index + 1);
      assert.deepEqual(calls.at(-1), { input: scenario.input, requestId: request.requestId });
    }
  } finally { await facade.close(); }
});

test("Evaluation reads and notifications stay scoped to their job, while actions use normal receipts and replay", async () => {
  const events: ClientEvent[] = [];
  const calls: unknown[] = [];
  const listeners = new Set<() => void>();
  const record: EvaluationRecord = {
    id: "eval", workspaceId: "workspace", title: "Benchmark", sessionId: "evaluation-worker",
    spec: { kind: "benchmark", models: ["provider/model"], profile: "chat" },
    state: "running", completed: 0, total: 1, failed: 0, cost: null, metrics: [], detail: {}, revision: 1,
    createdAt: "2026-12-06T00:00:00Z", updatedAt: "2026-12-06T00:00:00Z",
    interaction: {
      owner: "gui", leaseGeneration: 2,
      request: {
        kind: "confirm", interactionId: "confirm-eval" as InteractionId,
        commandId: "eval-command" as CommandId, title: "Continue?", message: "Proceed with this run",
      },
    },
  };
  const evaluations = {
    read: async (id: string) => { calls.push({ read: id }); return record; },
    rows: async (input: unknown) => { calls.push(input); return { rows: [], offset: 10, nextOffset: 10, total: 10 }; },
    respond: async (input: unknown) => { calls.push(input); },
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  } as unknown as EvaluationCoordinator;
  const facade = makeFacade({
    evaluations,
    runtime: { hello: () => ({ runtimeId: "runtime", runtimeEpoch: 3, classification: "managed" }), snapshot: () => snapshot },
  });
  facade.subscribe({ scope: "all" }, event => events.push(event));
  try {
    const read = await facade.query({ queryName: "evaluations.read", input: { id: "eval" } });
    assert.equal(read.ok, true);
    if (read.ok) {
      assert.equal(read.result.clientInteraction?.sessionId, "evaluation-worker");
      assert.equal(read.result.clientInteraction?.leaseGeneration, 2);
    }
    const page = { id: "eval", offset: 10, limit: 5 };
    await facade.query({ queryName: "evaluations.rows", input: page });
    assert.deepEqual(calls, [{ read: "eval" }, page]);
    assert.equal(events.length, 0);
    for (const listener of listeners) listener();
    assert.equal(events[0]?.kind, "evaluations.changed");
    assert.equal(events[0]?.runtimeEpoch, undefined);
    assert.equal(events[0]?.stateVersion, 0);
    const input = { id: "eval", interactionId: "confirm-eval", leaseGeneration: 2, decision: "submit" as const, value: true };
    const request: ClientCommandRequest<"evaluations.respond"> = { commandName: "evaluations.respond", input,
      requestId: "eval-response" as CommandRequestId, idempotencyKey: "eval-response" as IdempotencyKey };
    await facade.command(request);
    const receipt = await waitForReceipt(events, request.requestId);
    assert.equal(receipt.status, "completed");
    if (receipt.status === "completed") assert.deepEqual(receipt.result, { responded: true });
    await facade.command(request);
    assert.deepEqual(calls, [{ read: "eval" }, page, input]);
  } finally { await facade.close(); }
  assert.equal(listeners.size, 0);
});

test("request and perf reads return only to their caller and reject unadvertised diagnostic capabilities", async () => {
  const sessionId = snapshot.sessionId;
  const calls: unknown[] = [];
  const events: ClientEvent[] = [];
  let enabled = false;
  const perf = { enabled: true, days: 2, sampleCount: 0, summary:{totalStalls:0, maxLagMs:0,avgLagMs:0},cpuHotspots:[],eventLoopStalls:[] };
  const session = {
    readRuntimeView: async (operation: object) => { calls.push(operation);return {sessionId,agentId:"Main/advisor",phase:"idle",keepaliveCount:0,eventCount:0,retries:[],timeline:[],rawSseLines:["data: [DONE]"]}; },
    invoke: async ({ operation }: {operation: object}) => { calls.push(operation); return { status:"completed",result:perf }; },
    onConversationEvent:()=>()=>{},onConversationResync:()=>()=>{},
  } as unknown as StudioRuntimeSessionController;
  const facade=makeFacade({ capabilityManifest:()=>({profile:"limited",generatedAt:"2026-12-12T00:00:00Z",hash:"diagnostics",capabilities:enabled ? ["diagnostics.request.read","diagnostics.perf.read"].map(id=>({id,grade:"stable" as const,version:1,evidence:"test"})):[]}),
    runtime:{hello:()=>({runtimeId:"runtime",runtimeEpoch:3,classification:"managed"}),snapshot:()=>snapshot,currentSession:()=>session} });
  try {
    facade.subscribe({scope:"all"},event=>events.push(event));
    const stream = {queryName:"diagnostics.request.read",input:{sessionId,agentId:"Main/advisor",mode:"raw-sse",cursor:5}} as const;
    const performance = {queryName:"diagnostics.perf.read",input:{sessionId,days:2}} as const;
    for (const request of [stream,performance]) {
      const response=await facade.query(request);
      assert.ok(!response.ok && response.error.code === "CAPABILITY_UNAVAILABLE");
    }
    assert.equal(calls.length,0);
    enabled=true;
    assert.ok((await facade.query(stream)).ok);
    assert.deepEqual(await facade.query(performance), {ok:true,queryName:"diagnostics.perf.read",result:perf});
    assert.deepEqual(calls,[{kind:stream.queryName,...stream.input},{kind:performance.queryName,...performance.input}]);
    assert.equal(events.length,0);
  } finally { await facade.close(); }
});

test("tracked worktree creation requires Runtime support while legacy creation remains available", async () => {
  const sessionId = snapshot.sessionId;
  const operationId = "16108f65-a1be-4db0-86bd-51bb84fc1332";
  const base = { kind: "local", name: "develop", expectedOid: "a".repeat(40) } as const;
  const calls: unknown[] = [];
  const events: ClientEvent[] = [];
  const status = { operationId, phase: "checking-out" };
  const checkout = new EventEmitter();
  const session = {
    readRuntimeView: async (operation: RuntimeViewOperation) => { calls.push(operation); return status; },
    onConversationEvent: () => () => {}, onConversationResync: () => () => {},
  } as unknown as StudioRuntimeSessionController;
  const capabilities = ["worktrees.session.create", "runtime.views.workbenchRead"];
  const facade = makeFacade({
    capabilityManifest: () => ({ profile: "limited", generatedAt: "2026-12-12T00:00:00Z", hash: "worktrees",
      capabilities: capabilities.map(id => ({ id, grade: "stable" as const, version: 1, evidence: "test" })) }),
    runtime: { hello: () => ({ runtimeId: "runtime", runtimeEpoch: 3, classification: "managed" }), snapshot: () => snapshot, currentSession: () => session },
    commands: { resume: () => snapshot, drop: () => snapshot, respond: () => snapshot, invoke: async operation => {
      calls.push(operation);
      if (operation.kind === "worktrees.session.create.cancel") {
        return { snapshot, result: { cancelled: checkout.emit(operation.operationId) } };
      }
      if (operation.kind === "worktrees.session.create" && operation.operationId) {
        await once(checkout, operation.operationId);
        throw new StudioHostError("COMMAND_BLOCKED", "Creation cancelled");
      }
      return snapshot;
    } },
  });
  const create = (key: string, options: { operationId?: string; base?: typeof base }) => facade.command({
    commandName: "worktrees.session.create", input: { sessionId, ...options }, requestId: key as CommandRequestId, idempotencyKey: key as IdempotencyKey,
  });
  const query = { queryName: "worktrees.session.create.status", input: { sessionId, operationId } } as const;
  const cancel = (key: string) => facade.command({
    commandName: "worktrees.session.create.cancel", input: query.input, requestId: key as CommandRequestId, idempotencyKey: key as IdempotencyKey,
  });
  try {
    facade.subscribe({ scope: "all" }, event => events.push(event));
    await assert.rejects(create("base-only", { base }), { code: "CAPABILITY_UNAVAILABLE" });
    await assert.rejects(create("tracked", { operationId }), { code: "CAPABILITY_UNAVAILABLE" });
    await assert.rejects(cancel("unsupported"), { code: "CAPABILITY_UNAVAILABLE" });
    const unavailable = await facade.query(query);
    assert.ok(!unavailable.ok && unavailable.error.code === "CAPABILITY_UNAVAILABLE");
    assert.deepEqual(calls, []);
    await create("legacy", {});
    await waitForReceipt(events, "legacy" as CommandRequestId);
    capabilities.push("worktrees.session.create.status", "worktrees.session.create.cancel");
    await create("selected", { base, operationId });
    assert.deepEqual(await facade.query(query), { ok: true, queryName: query.queryName, result: status });
    await cancel("cancel");
    const cancellation = await waitForReceipt(events, "cancel" as CommandRequestId);
    assert.equal(cancellation.status, "completed");
    assert.deepEqual(cancellation.result, { snapshot, result: { cancelled: true } });
    assert.equal((await waitForReceipt(events, "selected" as CommandRequestId)).status, "failed");
    assert.deepEqual(calls, [
      { kind: "worktrees.session.create", sessionId },
      { kind: "worktrees.session.create", sessionId, base, operationId },
      { kind: "runtime.views.workbenchRead", sessionId, read: { kind: query.queryName, sessionId, operationId } },
      { kind: "worktrees.session.create.cancel", sessionId, operationId },
    ]);
  } finally { await facade.close(); }
});

test("an older Runtime ignores draft holds and reports unavailable optional branch views", async () => {
  const facade = makeFacade({});
  const sessionId = snapshot.sessionId;
  assert.deepEqual(await facade.query({ queryName: "loop.draftHold", input: { sessionId, holding: true } }), {
    ok: true, queryName: "loop.draftHold", result: { holding: false },
  });
  const graph = await facade.query({ queryName: "session.tree.graph", input: { sessionId } });
  assert.equal(graph.ok, false);
  if (!graph.ok) assert.equal(graph.error.code, "CAPABILITY_UNAVAILABLE");
  const rewind = await facade.query({ queryName: "session.rewind.preview", input: { sessionId, targetId: "entry", summarizeBranch: true } });
  assert.equal(rewind.ok, false);
  if (!rewind.ok) assert.equal(rewind.error.code, "CAPABILITY_UNAVAILABLE");
  await facade.close();
});

test("the branch graph counts catalog-only forks once at their recorded fork point", async () => {
  const node = { id: "prompt", messageId: "prompt", parentId: null, kind: "user", label: "User", preview: "Pick a path",
    createdAt: "2026-10-30T00:00:00Z", lane: 0, onActivePath: true, branchCount: 2, forkedSessionIds: ["live-fork"] };
  const session = { readRuntimeView: async () => ({ sessionId: snapshot.sessionId, activeLeafId: node.id, nodes: [node],
    emptyBranchesFiltered: 0, supportsFineGrainedRewind: true }), onConversationEvent: () => () => {}, onConversationResync: () => () => {} } as unknown as StudioRuntimeSessionController;
  const catalogRow = { parentSessionId: snapshot.sessionId, forkPointId: node.id, modifiedAt: node.createdAt, status: "active" as const, messageCount: 1 };
  const facade = makeFacade({
    capabilityManifest: () => ({ profile: "limited", generatedAt: node.createdAt, hash: "graph", capabilities: [
      { id: "session.tree.graph", grade: "stable", version: 1, evidence: "test" },
    ] }),
    runtime: { hello: () => ({ runtimeId: "runtime", runtimeEpoch: 3, classification: "managed" }), snapshot: () => snapshot, currentSession: () => session },
    catalog: { list: () => [{ ...catalogRow, sessionId: "live-fork" }, { ...catalogRow, sessionId: "archived-fork", status: "archived" },
      { ...catalogRow, sessionId: "unrelated", parentSessionId: "other-session" }] },
  });
  try {
    const graph = await facade.query({ queryName: "session.tree.graph", input: { sessionId: snapshot.sessionId } });
    assert.ok(graph.ok);
    assert.deepEqual(graph.result.nodes, [{ ...node, branchCount: 3, forkedSessionIds: ["live-fork", "archived-fork"] }]);
  } finally { await facade.close(); }
});
