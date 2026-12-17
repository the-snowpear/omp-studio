import assert from "node:assert/strict";
import { test } from "node:test";

import type { HostRuntimeHelloView } from "@omp-studio/host-client-api";
import { CHAT_WORKSPACE_ID } from "@omp-studio/studio-protocol";
import type { DesktopChatWorkspace } from "../src/runtime-session-types.js";
import { ConversationEventFanout, InMemorySessionLeaseStore } from "@omp-studio/studio-host";
import type {
  CommandLedgerEntry,
  OperatorStateSnapshot,
  RuntimeEpoch,
  SessionId,
  StateVersion,
  StudioEventEnvelope,
  StudioOperation,
  StudioReceipt,
} from "@omp-studio/studio-protocol";

import type {
  DesktopResidentsChange,
  DesktopRuntimeSession,
  DesktopRuntimeSessionPort,
} from "../src/host-composition.js";
import { createDesktopRuntimeSessionPort, type DesktopRuntimeSessionPortOptions } from "../src/runtime-session.js";
import { getDesktopLanguage, setDesktopLanguage } from "../src/desktop-language-shared.js";
import { SessionWorkspaceConflictError } from "../src/runtime-session-shared.js";

const WORKSPACE_A = { workspaceId: "workspace-a", cwd: "C:/workspace" };
const WORKSPACE_B = { workspaceId: "workspace-b", cwd: "C:/other" };

function baseSnapshot(sessionId: string, epoch: number): OperatorStateSnapshot {
  return {
    runtimeId: `runtime-${sessionId}` as never,
    runtimeEpoch: epoch as RuntimeEpoch,
    stateVersion: 1 as StateVersion,
    sessionId: sessionId as SessionId,
    isStreaming: false,
    isCompacting: false,
    activeMode: "normal",
    approvalMode: "yolo",
    plan: { status: "off" },
    pendingMessages: 0,
    activeCommandIds: [],
    agentsRevision: 0,
    jobsRevision: 0,
    agents: [],
    jobs: [],
  };
}

type FakePublication = {
  commitSeq: number;
  publishedAt: string;
  snapshot: OperatorStateSnapshot;
  terminalOutcomes: readonly CommandLedgerEntry[];
};

function createHarness(options: {
  onCatalogMutated?: DesktopRuntimeSessionPortOptions["onCatalogMutated"];
  maxResidentSessions?: number;
  idleWorkerTtlMs?: number;
  requiresModelFor?: string;
  unavailableWorkspace?: string;
  continuation?: { requested: string; actual: string; confirmed: boolean };
  chatWorkspace?: DesktopChatWorkspace;
} = {}) {
  let nextFresh = 0;
  let commitSeq = 0;
  const stopped: string[] = [];
  const starts: Array<{ sessionId: string; model?: string }> = [];
  const permissions: Array<{ sessionId: string; persist?: boolean }> = [];
  const launches: Array<{ sessionId: string; cwd?: string; allowRelocation?: boolean }> = [];
  const leases = new InMemorySessionLeaseStore();
  const snapshots = new Map<string, OperatorStateSnapshot>();
  const events = new Map<string, ConversationEventFanout>();
  const listeners = new Map<string, Set<(publication: FakePublication) => void>>();
  const makePublication = (sessionId: string, terminalOutcomes: readonly CommandLedgerEntry[] = [], publishedAt = new Date().toISOString()) => ({
    commitSeq: ++commitSeq,
    publishedAt,
    snapshot: snapshots.get(sessionId)!,
    terminalOutcomes,
  });
  const workerPortFactory = ({ resumeSessionId, model, allowRelocation, sessionKind, chatSystemPrompt, nextRuntimeEpoch }: Parameters<NonNullable<DesktopRuntimeSessionPortOptions["workerPortFactory"]>>[0]): DesktopRuntimeSessionPort => {
    const continuation = options.continuation?.requested === resumeSessionId ? options.continuation : undefined;
    const sessionId = continuation?.actual ?? resumeSessionId ?? `fresh-${++nextFresh}`;
    const epoch = nextRuntimeEpoch();
    const storedPrompt = snapshots.get(sessionId)?.chatSystemPrompt;
    const prompt = chatSystemPrompt ?? storedPrompt;
    snapshots.set(sessionId, { ...baseSnapshot(sessionId, epoch),
      ...(sessionKind === "chat" ? { sessionKind, ...(prompt === undefined ? {} : { chatSystemPrompt: prompt }) } : {}),
      ...(continuation?.confirmed ? { resumedFromSessionId: resumeSessionId! } : {}),
    });
    const conversation = new ConversationEventFanout();
    events.set(sessionId, conversation);
    const sessionListeners = new Set<(value: FakePublication) => void>();
    listeners.set(sessionId, sessionListeners);
    let alive = true;
    const currentPublication = () => ({
      commitSeq,
      publishedAt: "2026-08-23T00:00:00.000Z",
      snapshot: snapshots.get(sessionId)!,
      terminalOutcomes: [],
    });
    const session = {
      controller: {
        publication: currentPublication,
        onConversationEvent: conversation.onEvent.bind(conversation),
        invoke: async (request: { requestId: string; operation: StudioOperation }): Promise<StudioReceipt> => {
          if (request.operation.kind === "permissions.mode.set") {
            const { persist } = request.operation;
            permissions.push({ sessionId, ...(persist === undefined ? {} : { persist }) });
          }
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
      hello: () => alive ? ({ runtimeId: `runtime-${sessionId}`, runtimeEpoch: epoch, classification: "managed" } satisfies HostRuntimeHelloView) : undefined,
      capabilityManifest: () => undefined,
      commandManifest: () => undefined,
      onPublication: (listener: (value: FakePublication) => void) => {
        sessionListeners.add(listener);
        return () => sessionListeners.delete(listener);
      },
    } as unknown as DesktopRuntimeSession;
    return {
      start: async launchContext => {
        starts.push({ sessionId, ...(model === undefined ? {} : { model }) });
        launches.push({ sessionId, ...(launchContext.workspace ? { cwd: launchContext.workspace.cwd } : {}), ...(allowRelocation === undefined ? {} : { allowRelocation }) });
        if (options.unavailableWorkspace && launchContext.workspace?.cwd === options.unavailableWorkspace) return undefined;
        if (sessionId === options.requiresModelFor && !model) throw new Error("Could not restore saved model");
        return session;
      },
      stop: async () => {
        if (!alive) return;
        alive = false;
        stopped.push(sessionId);
        conversation.dispose();
        listeners.delete(sessionId);
      },
    } satisfies DesktopRuntimeSessionPort;
  };
  const port = createDesktopRuntimeSessionPort({
    ownerId: "resident-test",
    ...(options.chatWorkspace ? { chatWorkspace: options.chatWorkspace } : {}),
    ...(options.onCatalogMutated && { onCatalogMutated: options.onCatalogMutated }),
    sessionLeaseStore: leases,
    ...(options.maxResidentSessions === undefined ? {} : { maxResidentSessions: options.maxResidentSessions }),
    ...(options.idleWorkerTtlMs === undefined ? {} : { idleWorkerTtlMs: options.idleWorkerTtlMs }),
    workerPortFactory,
  });
  const publish = (
    sessionId: string,
    next: { [K in keyof OperatorStateSnapshot]?: OperatorStateSnapshot[K] | undefined },
    terminalOutcomes: readonly CommandLedgerEntry[] = [],
    publishedAt?: string,
  ) => {
    snapshots.set(sessionId, { ...snapshots.get(sessionId)!, ...next } as OperatorStateSnapshot);
    const current = makePublication(sessionId, terminalOutcomes, publishedAt);
    for (const listener of listeners.get(sessionId) ?? []) listener(current);
  };
  const finish = (sessionId: string, version: number, aborted = false) => events.get(sessionId)!.forward({
    type: "studio.event", occurredAt: new Date().toISOString(),
    runtimeEpoch: snapshots.get(sessionId)!.runtimeEpoch, stateVersion: version, eventSeq: version,
    event: { kind: aborted ? "conversation.turn.aborted" : "conversation.turn.completed", sessionId, turnId: "turn-" + version },
  } as StudioEventEnvelope);
  return { port, snapshots, publish, finish, events, stopped, starts, launches, leases, permissions };
}

const context = {
  resolution: { classification: "managed" } as never,
  endpoint: { kind: "private", authority: "resident-test" } as never,
  profileDirectory: "C:/profile",
  runtimeInstallDirectory: "C:/runtime",
  workspace: WORKSPACE_A,
};

test("prepared resume only adopts its selected workspace after successful restore", async () => {
  const harness = createHarness({ unavailableWorkspace: "C:/removed", requiresModelFor: "saved" });
  const { port } = harness;
  const adopted: string[] = [];
  const off = port.attachWorkspaceSink!(workspace => { adopted.push(workspace.cwd); });
  try {
    const previous = await port.start(context);
    adopted.length = 0;
    const unavailable = await port.switchSession!({ kind: "resume", sessionId: "saved", resumeWorkspace: { workspaceId: "gone", cwd: "C:/removed" }, allowRelocation: true });
    assert.equal(unavailable, undefined);
    assert.equal(port.sessionFor!("fresh-1"), previous);
    assert.equal(port.listResidents!().activeSessionId, "fresh-1");
    assert.deepEqual(adopted, []);
    await assert.rejects(() => port.switchSession!({ kind: "resume", sessionId: "saved", resumeWorkspace: WORKSPACE_B, allowRelocation: true }), /Could not restore/);
    assert.equal(harness.stopped.includes("fresh-1"), false);
    assert.deepEqual(adopted, []);
    await port.switchSession!({ kind: "resume", sessionId: "saved", resumeWorkspace: WORKSPACE_B, allowRelocation: true, model: "provider/replacement" });
    assert.deepEqual(adopted, [WORKSPACE_B.cwd]);
    assert.equal(port.listResidents!().activeSessionId, "saved");
    assert.deepEqual(harness.launches.at(-1), { sessionId: "saved", cwd: WORKSPACE_B.cwd, allowRelocation: true });
  } finally { off(); await port.stop(); }
});

test("a failed prepared replacement of a dead resident keeps the foreground Worker and uses the chosen workspace", async () => {
  const harness = createHarness({ requiresModelFor: "saved" });
  const { port } = harness;
  const chosen = { workspaceId: "workspace-c", cwd: "C:/chosen" };
  const adopted: string[] = [];
  const off = port.attachWorkspaceSink!(workspace => { adopted.push(workspace.cwd); });
  try {
    const foreground = await port.start(context);
    const dead = await port.openContextSession!(WORKSPACE_B, { kind: "resume", sessionId: "saved", model: "provider/old" });
    dead!.hello = () => undefined;
    adopted.length = 0;
    await assert.rejects(() => port.switchSession!({ kind: "resume", sessionId: "saved", resumeWorkspace: chosen, allowRelocation: true }), /Could not restore/);
    assert.deepEqual(harness.launches.at(-1), { sessionId: "saved", cwd: chosen.cwd, allowRelocation: true });
    assert.deepEqual(adopted, []);
    assert.equal(port.sessionFor!("fresh-1"), foreground);
    assert.equal(port.listResidents!().activeSessionId, "fresh-1");
    assert.equal(harness.stopped.includes("fresh-1"), false);
  } finally { off(); await port.stop(); }
});

test("moving the current session updates workspace-scoped history and keeps the same resident and lease", async () => {
  const { port, starts, leases } = createHarness();
  const adopted: string[] = [];
  const off = port.attachWorkspaceSink!(workspace => adopted.push(workspace.cwd));
  try {
    const active = (await port.start(context))!;
    await port.synchronizeSessionIdentity!(active, WORKSPACE_B);
    assert.equal(adopted.at(-1), WORKSPACE_B.cwd);
    assert.equal(port.sessionFor!("fresh-1", WORKSPACE_A.workspaceId), undefined);
    assert.equal(port.sessionFor!("fresh-1", WORKSPACE_B.workspaceId), active);
    assert.equal(port.listResidents!().residents[0]?.workspaceId, WORKSPACE_B.workspaceId);
    assert.equal(starts.length, 1);
    assert.throws(() => leases.acquire({ sessionId: "fresh-1", ownerId: "another-owner" }));
  } finally { off(); await port.stop(); }
});

test("native fork rebinds one resident Worker and transfers its writer lease to the new session", async () => {
  const harness = createHarness();
  const { port } = harness;
  try {
    const previous = await port.start(context);
    harness.publish("fresh-1", { sessionId: "forked" as SessionId });
    await port.synchronizeSessionIdentity!(previous!);
    assert.equal(port.sessionFor!("forked"), previous);
    assert.equal(port.isResident!("fresh-1"), false);
    assert.equal(port.isResident!("forked"), true);
    assert.equal(port.listResidents!().activeSessionId, "forked");
    assert.equal(harness.starts.length, 1);
    assert.deepEqual(harness.stopped, []);
    const old = await harness.leases.acquire({ sessionId: "fresh-1", ownerId: "another-owner" });
    await old.release();
    assert.throws(() => harness.leases.acquire({ sessionId: "forked", ownerId: "another-owner" }));
  } finally { await port.stop(); }
});

test("resident projection prioritizes GUI interaction and plan review as waiting", async () => {
  const harness = createHarness();
  const port = harness.port;
  await port.start(context);
  harness.publish("fresh-1", {
    pendingMessages: 3,
    plan: { status: "review" },
    pendingInteraction: { owner: "gui", request: { kind: "approval" } } as never,
  });
  let model = port.listResidents!();
  assert.equal(model.residents[0]?.phase, "waiting");
  assert.equal(model.residents[0]?.waitKind, "approval");
  assert.equal(model.residents[0]?.pendingMessages, 3);
  harness.publish("fresh-1", { pendingInteraction: undefined });
  model = port.listResidents!();
  assert.equal(model.residents[0]?.phase, "waiting");
  assert.equal(model.residents[0]?.waitKind, "plan");
  await port.stop();
});

test("one resident stream confirms a submission, updates its directory and announces only its own terminal event", async () => {
  const mutations: Array<string | undefined> = [];
  const { port, publish, events, snapshots, finish } = createHarness({ onCatalogMutated: hint => mutations.push(hint.reason) });
  await port.start(context);
  const delivered: unknown[] = [];
  const off = port.attachSubmissionSink!(row => delivered.push(row));
  const sessionId = "fresh-1";
  const runtimeEpoch = snapshots.get(sessionId)!.runtimeEpoch;
  const row = () => port.listResidents!().residents[0]!;
  try {
    publish(sessionId, { isStreaming: true, sessionTitle: "First draft" });
    events.get(sessionId)!.forward({
      type: "studio.event", occurredAt: new Date().toISOString(), runtimeEpoch, stateVersion: 1, eventSeq: 1,
      event: { kind: "conversation.message.completed", sessionId, messageId: "m", turnId: "turn-1",
        item: { kind: "message", role: "user", itemId: "m", parentId: null, createdAt: new Date().toISOString(),
          clientSubmissionId: "sent", content: [{ type: "text", text: "First draft" }] } },
    } as StudioEventEnvelope);
    assert.deepEqual(delivered, [{ workspaceId: WORKSPACE_A.workspaceId, sessionId, clientSubmissionId: "sent", itemId: "m" }]);
    assert.equal(row().attention?.terminal, undefined);
    events.get(sessionId)!.forward({
      type: "studio.event", occurredAt: new Date().toISOString(), runtimeEpoch, stateVersion: 2, eventSeq: 2,
      event: { kind: "conversation.turn.completed", sessionId: "child", turnId: "child-turn" },
    } as StudioEventEnvelope);
    publish(sessionId, { stateVersion: 2 as StateVersion, isStreaming: false, lastTurnOutcome: "completed" });
    assert.equal(row().attention?.terminal, undefined);
    assert.deepEqual(mutations, ["title", "updated"]);
    publish(sessionId, { isStreaming: true });
    finish(sessionId, 3);
    publish(sessionId, { stateVersion: 3 as StateVersion, isStreaming: false });
    assert.equal(row().attention?.terminal?.kind, "completed");
    assert.equal(row().lastTurnOutcome, "completed");
    assert.deepEqual(mutations, ["title", "updated", "updated"]);
    assert.equal(delivered.length, 1);
  } finally { off(); await port.stop(); }
});

test("argument previews, tool output and timestamp-only publications never broadcast a resident change", async () => {
  const { port, publish, events } = createHarness();
  await port.start(context);
  const conversation = events.get("fresh-1")!;
  const changes: DesktopResidentsChange[] = [];
  const detach = port.attachResidentsSink!(change => changes.push(change));
  try {
    publish("fresh-1", { isStreaming: true });
    const before = changes.length;
    for (let i = 1; i <= 258; i++) {
      const occurredAt = new Date(Date.UTC(2026, 11, 16) + i * 150).toISOString();
      const update = i === 258 ? { workTapeCleared: ["eval"] }
        : i === 257 ? { output: "progress", waitingPhase: "tools" }
        : { argsPreview: i === 256 ? null : { key: "command", text: "echo " + i } };
      conversation.forward({
        type: "studio.event", runtimeEpoch: 1, stateVersion: 1, eventSeq: i, occurredAt,
        event: { kind: "conversation.tool.updated", sessionId: "fresh-1", messageId: "m", turnId: "t", toolCallId: "call",
          updateMode: "append", ...update },
      } as StudioEventEnvelope);
      publish("fresh-1", { isStreaming: true }, [], occurredAt);
    }
    assert.equal(conversation.snapshot("fresh-1" as SessionId).watermark, 258);
    assert.equal(changes.length, before);
    publish("fresh-1", { isStreaming: false, lastTurnOutcome: "completed" });
    assert.equal(changes.length, before + 1);
    assert.equal(changes.at(-1)?.residents[0]?.lastTurnOutcome, "completed");
  } finally {
    detach();
    await port.stop();
  }
});

test("resident changes expose terminal outcomes without copying background publications", async () => {
  const harness = createHarness();
  const port = harness.port;
  await port.start(context);
  const changes: DesktopResidentsChange[] = [];
  const detach = port.attachResidentsSink!((change) => changes.push(change));
  const outcome = {
    commandId: "command-background",
    requestId: "request-background",
    runtimeId: "runtime-fresh-1",
    runtimeEpoch: 1,
    operationKind: "core.prompt",
    status: "completed",
    terminalAt: "2026-08-23T00:00:00.000Z",
  } as CommandLedgerEntry;
  harness.publish("fresh-1", {}, [outcome]);
  assert.deepEqual(changes.at(-1)?.terminalOutcomes, [outcome]);
  assert.equal("publications" in (changes.at(-1) ?? {}), false);
  detach();
  await port.stop();
});

test("pending interaction resident is neither idle nor eligible for capacity/TTL eviction", async () => {
  const harness = createHarness({ maxResidentSessions: 2, idleWorkerTtlMs: 20 });
  const port = harness.port;
  await port.start(context);
  harness.publish("fresh-1", { pendingInteraction: { owner: "gui", request: { kind: "ask" } } as never });
  await port.rebind!(WORKSPACE_B);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(harness.stopped, []);
  await assert.rejects(() => port.switchSession!({ kind: "fresh" }), /capacity is exhausted/);
  await port.stop();
});


test("continuation resume adopts the native actual identity but refuses unrelated worker identities", async () => {
  for (const confirmed of [true, false]) {
    const { port } = createHarness({ continuation: { requested: "saved", actual: "continuing", confirmed } });
    try {
      await port.start(context);
      if (confirmed) {
        const resumed = await port.switchSession!({ kind: "resume", sessionId: "saved" });
        assert.equal(resumed?.controller.publication()?.snapshot.sessionId, "continuing");
        assert.equal(port.listResidents!().activeSessionId, "continuing");
        assert.equal(port.listResidents!().residents.some(row => row.sessionId === "saved"), false);
      } else {
        await assert.rejects(() => port.switchSession!({ kind: "resume", sessionId: "saved" }), /different Session identity/);
        assert.equal(port.listResidents!().activeSessionId, "fresh-1");
      }
    } finally { await port.stop(); }
  }
});

test("missing-model recovery preserves the current worker and forwards only the explicitly selected model", async () => {
 const harness = createHarness({ requiresModelFor: "saved" }); const { port } = harness;
 try {
  await port.start(context); harness.publish("fresh-1", { isStreaming: true });
  await assert.rejects(() => port.switchSession!({ kind: "resume", sessionId: "saved" }), /Could not restore saved model/);
  assert.equal(port.listResidents!().activeSessionId, "fresh-1"); assert.equal(harness.stopped.includes("fresh-1"), false);
  const restored = await port.switchSession!({ kind: "resume", sessionId: "saved", model: "provider/replacement" });
  assert.equal(restored?.controller.publication()?.snapshot.sessionId, "saved");
  assert.deepEqual(harness.starts.at(-1), { sessionId: "saved", model: "provider/replacement" });
  assert.equal(harness.stopped.includes("fresh-1"), false);
  await assert.rejects(() => port.switchSession!({ kind: "resume", sessionId: "saved", model: "provider/another" }), /already active/);
 } finally { await port.stop(); }
});


test("background update blockers name their project and session across live language changes", async () => {
  const { port, publish, stopped } = createHarness();
  const previousLanguage = getDesktopLanguage();
  try {
    await port.start(context);
    await port.openContextSession!(WORKSPACE_B, { kind: "resume", sessionId: "waiting-background" });
    publish("waiting-background", { sessionTitle: "Review changes", pendingInteraction: { owner: "gui", request: { kind: "approval" } } as never });
    for (const language of ["zh", "en", "zh"] as const) {
      setDesktopLanguage(language);
      const blocker = port.updateRestartBlocker!()!;
      assert.match(blocker, /other/);
      assert.match(blocker, /Review changes/);
      assert.match(blocker, language === "zh" ? /项目.*待完成的交互/ : /project.*pending interactions/);
      await assert.rejects(port.openContextSession!(WORKSPACE_B, { kind: "resume", sessionId: "fresh-1" }), error => {
        assert.ok(error instanceof SessionWorkspaceConflictError);
        assert.match(error.message, language === "zh" ? /侧栏.*无需重装/ : /sidebar.*reinstalling Runtime is not needed/);
        return true;
      });
    }
    assert.deepEqual(stopped, []);
    publish("waiting-background", { pendingInteraction: undefined });
    assert.equal(port.updateRestartBlocker!(), undefined);
  } finally { setDesktopLanguage(previousLanguage); await port.stop(); }
});

test("resident endings require a matching terminal event, never tool, retry, pause or abort", async () => {
  const { port, publish, finish } = createHarness();
  const terminal = () => port.listResidents!().residents[0]?.attention?.terminal;
  try {
    await port.start(context);
    const id = "fresh-1";
    const done = { lastTurnOutcome: "completed" as const, lastTurnError: false };
    publish(id, { isStreaming: true });
    publish(id, { ...done, isStreaming: false });
    assert.equal(terminal(), undefined);
    const retry = { attempt: 1, maxAttempts: 3, nextRetryAt: 123, reason: "retry" as const };
    for (const [i, extra] of [{ retry }, { awaitingAsyncWork: true }, { isCompacting: true }, {}].entries()) {
      finish(id, i + 2, i === 3);
      publish(id, { ...done, retry: undefined, awaitingAsyncWork: false, isCompacting: false, ...extra, stateVersion: (i + 2) as StateVersion });
      assert.equal(terminal(), undefined);
    }
    finish(id, 7);
    publish(id, { ...done, stateVersion: 6 as StateVersion });
    assert.equal(terminal(), undefined);
    publish(id, { ...done, stateVersion: 7 as StateVersion });
    assert.equal(terminal()?.kind, "completed");
    finish(id, 8);
    publish(id, { stateVersion: 8 as StateVersion, lastTurnOutcome: "interrupted", lastTurnError: true });
    assert.equal(terminal()?.kind, "error");
  } finally { await port.stop(); }
});

test("a new review of the same plan or lease gets a distinct reminder", async () => {
  const { port, publish } = createHarness();
  const wait = () => port.listResidents!().residents[0]?.attention?.wait;
  try {
    await port.start(context);
    const plan = { status: "review" as const, planReference: "design" };
    publish("fresh-1", { plan });
    const first = wait();
    assert.equal(first?.kind, "plan");
    publish("fresh-1", { plan, stateVersion: 2 as StateVersion });
    assert.deepEqual(wait(), first);
    publish("fresh-1", { plan: { status: "active" }, stateVersion: 3 as StateVersion });
    publish("fresh-1", { plan, stateVersion: 4 as StateVersion });
    assert.notEqual(wait()?.id, first?.id);
    const interaction = (leaseGeneration: number) => ({
      owner: "gui", request: { kind: "form", interactionId: "form" }, leaseGeneration,
    } as OperatorStateSnapshot["pendingInteraction"]);
    publish("fresh-1", { pendingInteraction: interaction(1) });
    const form = wait();
    assert.equal(form?.kind, "ask");
    publish("fresh-1", { pendingInteraction: interaction(2) });
    assert.notEqual(wait()?.id, form?.id);
  } finally { await port.stop(); }
});

test("native PTY demand identifies a new cycle only for a fresh notifiable wait", async () => {
  const harness = createHarness();
  const current = () => harness.port.listResidents!().residents[0]?.attention?.wait;
  const wait = { sessionId: "fresh-1", toolCallId: "console-input", command: "python -i", waiting: true, notify: true };
  try {
    await harness.port.start(context);
    harness.publish("fresh-1", { ptyInputWaits: [wait] });
    const first = current();
    assert.equal(first?.itemKey, "console-input");
    harness.publish("fresh-1", { ptyInputWaits: [wait], isStreaming: true, stateVersion: 2 as StateVersion });
    assert.deepEqual(current(), first);
    harness.publish("fresh-1", { ptyInputWaits: [] });
    harness.publish("fresh-1", { ptyInputWaits: [{ ...wait, notify: false }] });
    assert.equal(current(), undefined);
    harness.publish("fresh-1", { ptyInputWaits: [] });
    harness.publish("fresh-1", { ptyInputWaits: [wait] });
    assert.notEqual(current()?.id, first?.id);
  } finally { await harness.port.stop(); }
});

test("Chat launch and recovery keep the active project and stay outside approval sync", async () => {
  const cwd = "C:/profile/chat/work";
  const { port, launches, stopped, permissions } = createHarness({ chatWorkspace: { cwd, ensure: async () => cwd } });
  const adopted: string[] = [];
  const off = port.attachWorkspaceSink!(workspace => adopted.push(workspace.workspaceId));
  try {
    const agent = await port.start(context);
    const chatSystemPrompt = { mode: "custom", text: "Answer in haiku." } as const;
    const chat = await port.switchSession!({ kind: "fresh", sessionKind: "chat", chatSystemPrompt });
    const id = chat!.controller.publication()!.snapshot.sessionId;
    assert.equal(port.listResidents!().residents.find(row => row.sessionId === id)?.workspaceId, CHAT_WORKSPACE_ID);
    assert.equal(port.listResidents!().residents.find(row => row.sessionId === id)?.sessionKind, "chat");
    assert.deepEqual(adopted, []);

    const applied = await port.applyApprovalMode!("write", agent);
    assert.deepEqual(applied, { mode: "write", syncStatus: "complete", appliedSessions: 1, failedSessions: 0 });
    await assert.rejects(() => port.applyApprovalMode!("yolo", chat), { code: "CAPABILITY_UNAVAILABLE" });
    assert.deepEqual(permissions, [{ sessionId: "fresh-1", persist: true }]);

    const restored = await port.ensure!({ force: true });
    assert.deepEqual(launches.at(-1), { sessionId: id, cwd });
    assert.deepEqual(restored?.controller.publication()?.snapshot.chatSystemPrompt, chatSystemPrompt);
    assert.equal(restored?.controller.publication()?.snapshot.sessionKind, "chat");
    assert.deepEqual(stopped, [id]);
    assert.deepEqual(adopted, []);

    await port.switchSession!({ kind: "fresh" });
    assert.equal(launches.at(-1)?.cwd, WORKSPACE_A.cwd);
    assert.ok(port.sessionFor!(id, CHAT_WORKSPACE_ID));
  } finally { off(); await port.stop(); }
});

test("resident publications suppress timestamp-only noise and forward lastTurnOutcome", async () => {
  const harness = createHarness();
  const { port } = harness;
  const changes: DesktopResidentsChange[] = [];
  const detach = port.attachResidentsSink!(change => changes.push(change));
  try {
    await port.start(context);
    changes.length = 0;

    harness.publish("fresh-1", { isStreaming: true }, [], "2026-12-16T00:00:01.000Z");
    assert.equal(changes.length, 1);
    assert.equal(changes[0]?.residents[0]?.phase, "running");

    // Repeated streaming ticks that only advance publishedAt/lastActivityAt must not emit.
    harness.publish("fresh-1", { isStreaming: true }, [], "2026-12-16T00:00:02.000Z");
    harness.publish("fresh-1", { isStreaming: true }, [], "2026-12-16T00:00:03.000Z");
    assert.equal(changes.length, 1);

    // Semantic changes (phase + lastTurnOutcome / lastTurnError) must emit and preserve outcome.
    harness.publish("fresh-1", { isStreaming: false, lastTurnOutcome: "completed", lastTurnError: false }, [], "2026-12-16T00:00:04.000Z");
    assert.equal(changes.length, 2);
    assert.equal(changes[1]?.residents[0]?.phase, "idle");
    assert.equal(changes[1]?.residents[0]?.lastTurnOutcome, "completed");
    assert.equal(changes[1]?.residents[0]?.lastTurnError, false);

    harness.publish("fresh-1", { lastTurnOutcome: "interrupted", lastTurnError: true }, [], "2026-12-16T00:00:05.000Z");
    assert.equal(changes.length, 3);
    assert.equal(changes[2]?.residents[0]?.lastTurnOutcome, "interrupted");
    assert.equal(changes[2]?.residents[0]?.lastTurnError, true);
  } finally {
    detach();
    await port.stop();
  }
});
