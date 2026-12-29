import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MemoryClientTransport } from "@omp-studio/client";
import { contractFixtures } from "@omp-studio/testkit";
import type { ClientEvent, ConversationSubmission, OutboxEntry, SessionId, WorkspaceId } from "@omp-studio/client-contract";
import { ConversationCoordinator } from "../src/conversation-coordinator.js";
import { DeliveryJournal } from "../src/delivery-journal.js";

const sessionId = "created" as SessionId;
const workspaceId = "project" as WorkspaceId;
function message(id: string): ConversationSubmission {
  return { workspaceId, draftId: "draft", id, prompt: { text: id }, preferences: { mode: "plan", model: "test/picked", manual: true } };
}

function fixture(options: { streaming?: boolean; pending?: boolean; foreign?: boolean; ready?: Promise<void>; fail?: boolean; ask?: boolean; reply?: Promise<void>; turnVersion?: number;
  branch?: () => string; worktree?: boolean; warning?: boolean; checkout?: Promise<void>; failOpen?: boolean; lostRegistration?: boolean; journal?: DeliveryJournal } = {}) {
  const calls: Array<{ name: string; input: unknown }> = [];
  const base = contractFixtures.bootstrap;
  const snapshot = { ...base.snapshot!, sessionId, isStreaming: options.streaming ?? false, isCompacting: false };
  const coordinator = new ConversationCoordinator(async scope => {
    let cursor = 0;
    let selected = scope.workspaceId;
    const current = () => ({ ...snapshot, sessionId: selected === workspaceId ? sessionId : "destination" as SessionId });
    const emit = (event: object) => transport.emit({ ...event, cursor: String(++cursor), authorityEpoch: base.authority.authorityEpoch,
      occurredAt: new Date().toISOString(), runtimeEpoch: snapshot.runtimeEpoch, stateVersion: snapshot.stateVersion } as ClientEvent);
    const transport: MemoryClientTransport = new MemoryClientTransport({
      bootstrap: () => {
        const { snapshot: _, pendingInteraction, ...rest } = base;
        return { ...rest, selected: { workspaceId: selected }, cursor: String(cursor) as never, ...(scope.sessionId && { snapshot: current() }) };
      },
      query: request => ({ ok: true, queryName: request.queryName, result: request.queryName === "git.repository.head" ? { branch: options.branch?.() ?? "main" } : {
        capabilities: ["turn.submit", "core.steer", "composer.image.stage", ...(options.ask || options.worktree ? ["worktrees.session.startPolicy"] : []),
          ...(options.worktree ? ["worktrees.session.create", "worktrees.session.create.status", "worktrees.session.create.cancel"] : [])].map(id => ({ id, grade: "stable", version: options.turnVersion ?? 3 })),
      } } as never),
      command: async request => {
        const { requestId, commandName, input } = request;
        calls.push({ name: commandName, input });
        if (commandName === "session.create") {
          await options.ready;
          emit({ kind: "snapshot", snapshot: current() });
        }
        if (commandName === "turn.submit" && options.reply) {
          const createdAt = new Date().toISOString();
          emit({ kind: "command.accepted", accepted: { requestId, commandName, status: "accepted", acceptedAt: createdAt } });
          emit({ kind: "conversation.changed", sessionId, eventSeq: 1, streamSeq: 1, update: {
            kind: "conversation.message.completed", sessionId, turnId: "turn", messageId: "sent",
            item: { kind: "message", role: "user", itemId: "sent", parentId: null, createdAt,
              clientSubmissionId: options.foreign ? "from-another-window" : (input as { clientSubmissionId: string }).clientSubmissionId,
              content: [{ type: "text", text: (input as { text: string }).text }] },
          } });
          await options.reply;
        }
        if (commandName === "core.steer" && options.reply) await options.reply;
        if (commandName === "worktrees.session.create") await options.checkout;
        const refused = options.fail && !options.reply && commandName === "turn.submit";
        const fail = options.fail && options.reply && (commandName === "turn.submit" || commandName === "core.steer") || options.failOpen && commandName === "workspace.open"
          || options.lostRegistration && commandName === "worktrees.session.create";
        if (fail || refused) { options.fail = false; options.failOpen = false; }
        if (!fail && commandName === "workspace.open") selected = (input as { workspaceId: WorkspaceId }).workspaceId;
        const hook = { state: options.warning ? "warning" : "succeeded", warnings: [], durationMs: 10, startedAt: 1, finishedAt: 11 };
        let result: unknown = current();
        if ((commandName === "turn.submit" || commandName === "core.steer") && (options.turnVersion ?? 3) >= 3) {
          const { clientSubmissionId } = input as { clientSubmissionId: string };
          result = { ...current(), submission: refused
            ? { clientSubmissionId, delivery: "not-written", error: "model unavailable" }
            : options.pending ? { clientSubmissionId, delivery: "pending" }
            : { clientSubmissionId, delivery: "written", itemId: "row-" + clientSubmissionId } };
        }
        if (commandName === "worktrees.session.startPolicy") result = { result: { eligible: true, policy: options.ask ? "ask" : "off" } };
        if (commandName === "worktrees.session.create") result = { result: { worktree: { id: "wt", branch: "new", directory: "wt" }, workspaceId: "isolated", hook } };
        if (commandName === "worktrees.session.create.status") result = { result: { ...input, worktreeId: "wt", phase: "created", hook } };
        if (commandName === "worktrees.session.open") result = { result: { workspaceId: "isolated" } };
        emit({ kind: "command.receipt", receipt: { requestId, commandName, observedAt: new Date().toISOString(),
          ...(fail ? { status: "failed", error: { code: "UNAVAILABLE", message: "model unavailable" } } : { status: "completed", result }) } });
        return { commandName, requestId, status: "accepted", acceptedAt: new Date().toISOString() };
      },
    });
    return transport;
  }, options.journal);
  function reached(id: string, phase: OutboxEntry["phase"], stage?: NonNullable<OutboxEntry["launch"]>["state"]["phase"]) {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { off(); reject(new Error(JSON.stringify({ calls, entries: coordinator.list() }))); }, 2000);
      const check = () => {
        if (!coordinator.list().some(entry => entry.id === id && entry.phase === phase && (!stage || entry.launch?.state.phase === stage))) return;
        clearTimeout(timer); off(); resolve();
      };
      const off = coordinator.subscribe(check);
      check();
    });
  }
  return { coordinator, reached, calls, owner: {} };
}

const worktree = { mode: "create", base: { kind: "remote", name: "origin/feature", expectedOid: "a".repeat(40) }, branch: "new", keepChanges: false } as const;

test("an explicit goal change travels with its first prompt and stays unsent on older runtimes", async t => {
  for (const turnVersion of [3, 4]) {
    const { coordinator, owner, calls, reached } = fixture({ turnVersion });
    t.after(() => coordinator.close());
    coordinator.submit(owner, { ...message("set-goal"), prompt: { text: "finish it" }, preferences: { mode: "goal", setGoal: true } });
    await reached("set-goal", turnVersion < 4 ? "failed" : "submitted");
    const turns = calls.filter(row => row.name === "turn.submit");
    assert.deepEqual(turns.map(call => call.input), turnVersion < 4 ? [] : [
      { sessionId, text: "finish it", mode: "goal", setGoal: true, clientSubmissionId: "set-goal" },
    ]);
  }
});

test("literal slash text reaches only a Runtime that can suppress expansion", async t => {
  for (const turnVersion of [1, 2]) {
    const { coordinator, owner, calls, reached } = fixture({ turnVersion });
    t.after(() => coordinator.close());
    coordinator.submit(owner, { ...message("quote"), literal: true, prompt: { text: "/release draft" } });
    await reached("quote", turnVersion === 1 ? "failed" : "unknown");
    const turn = calls.find(row => row.name === "turn.submit");
    if (turnVersion === 1) assert.equal(turn, undefined);
    else assert.deepEqual(turn?.input, { ...message("quote").preferences, sessionId, text: "/release draft", literal: true });
  }
});

test("worktree selection is pinned and a hook warning holds the entire queue", async t => {
  const { coordinator, owner, calls, reached } = fixture({ worktree: true, warning: true });
  t.after(() => coordinator.close());
  coordinator.submit(owner, { ...message("one"), worktree });
  coordinator.submit(owner, message("two"));
  await reached("one", "launch", "warning");
  const { mode, ...choice } = worktree;
  const creation = calls.find(call => call.name === "worktrees.session.create")!.input as { operationId: string };
  assert.deepEqual(creation, { ...choice, freshOnly: true, sessionId, operationId: creation.operationId });
  assert.ok(creation.operationId);
  assert.ok(!coordinator.list().some(row => row.sessionId));
  assert.ok(!calls.some(call => call.name === "turn.submit"));
  coordinator.control(owner, { id: "one", action: "proceed" });
  await reached("two", "submitted");
  assert.deepEqual(calls.filter(call => call.name === "turn.submit").map(call => (call.input as { sessionId: string }).sessionId),
    ["destination", "destination"]);
});

test("disconnect during checkout pauses both messages and resumes in the existing destination", async t => {
  let finish!: () => void;
  const checkout = new Promise<void>(resolve => { finish = resolve; });
  const { coordinator, owner, calls, reached } = fixture({ checkout, worktree: true });
  t.after(() => coordinator.close());
  coordinator.submit(owner, { ...message("one"), worktree });
  coordinator.submit(owner, { ...message("two"), worktree });
  await reached("one", "launch", "registering");
  coordinator.disconnect(owner);
  finish();
  await reached("one", "paused");
  assert.ok(coordinator.list().every(row => row.phase === "paused" && row.workspaceId === "isolated" && row.sessionId === "destination"));
  assert.ok(!calls.some(call => call.name === "turn.submit"));
  coordinator.control({}, { id: "one", action: "resume" });
  await reached("two", "submitted");
  assert.equal(calls.filter(call => call.name === "worktrees.session.create").length, 1);
  assert.deepEqual(calls.filter(call => call.name === "turn.submit").map(call => (call.input as { sessionId: string }).sessionId),
    ["destination", "destination"]);
});

for (const failure of ["failOpen", "lostRegistration"] as const) {
  test("retries only the open after " + failure, async t => {
    const { coordinator, owner, calls, reached } = fixture({ worktree: true, [failure]: true });
    t.after(() => coordinator.close());
    coordinator.submit(owner, { ...message("one"), worktree });
    await reached("one", "launch", "failed");
    assert.ok(!calls.some(call => call.name === "turn.submit"));
    coordinator.control(owner, { id: "one", action: "retryOpening" });
    await reached("one", "submitted");
    assert.equal(calls.filter(call => call.name === "worktrees.session.create").length, 1);
    assert.equal(coordinator.list()[0]!.workspaceId, "isolated");
  });
}

test("an unsupported explicit base never silently submits in the source project", async t => {
  const { coordinator, owner, calls, reached } = fixture();
  t.after(() => coordinator.close());
  coordinator.submit(owner, { ...message("one"), worktree });
  await reached("one", "failed");
  assert.deepEqual(calls.map(call => call.name), ["session.create"]);
});

test("continuing in the source stops if the checked-out branch changed during the confirmation", async t => {
  let branch = "main";
  const { coordinator, owner, calls, reached } = fixture({ worktree: true, warning: true, branch: () => branch });
  t.after(() => coordinator.close());
  coordinator.submit(owner, { ...message("one"), worktree });
  await reached("one", "launch", "warning");
  branch = "different";
  coordinator.control(owner, { id: "one", action: "continueHere" });
  await reached("one", "failed");
  assert.ok(!calls.some(call => call.name === "turn.submit" || call.name === "worktrees.session.continueHere"));
});

for (const action of ["cancelWorktree", "continueHere"] as const) {
  test("a checkout can be interrupted by " + action + " without sending to the wrong workspace", async t => {
    let finish!: () => void;
    const checkout = new Promise<void>(resolve => { finish = resolve; });
    const { coordinator, owner, calls, reached } = fixture({ checkout, worktree: true });
    t.after(() => coordinator.close());
    coordinator.submit(owner, { ...message("one"), worktree });
    await reached("one", "launch", "registering");
    coordinator.control(owner, { id: "one", action });
    finish();
    await reached("one", action === "cancelWorktree" ? "cancelled" : "submitted");
    assert.ok(calls.some(call => call.name === "worktrees.session.create.cancel"));
    assert.ok(!calls.some(call => call.name === "workspace.open"));
    assert.equal(calls.filter(call => call.name === "turn.submit").length, action === "cancelWorktree" ? 0 : 1);
  });
}

test("first send and a second Enter share one session and cannot replay the first turn", async t => {
  const { coordinator, reached, calls, owner } = fixture();
  t.after(() => coordinator.close());
  coordinator.submit(owner, message("one"));
  coordinator.submit(owner, message("two"));
  coordinator.submit(owner, message("one"));
  await reached("two", "submitted");
  assert.deepEqual(calls.map(call => call.name), ["session.create", "turn.submit", "turn.submit"]);
  assert.deepEqual(calls[1]!.input, { sessionId, clientSubmissionId: "one", text: "one", ...message("one").preferences });
});

test("a committed user message is never replayed when the assistant later fails", async t => {
  let release!: () => void;
  const reply = new Promise<void>(resolve => { release = resolve; });
  const { coordinator, reached, calls, owner } = fixture({ reply, fail: true });
  t.after(() => coordinator.close());
  coordinator.submit(owner, message("one"));
  coordinator.submit(owner, message("two"));
  await reached("one", "submitted");
  release();
  await reached("two", "paused");
  assert.equal(coordinator.submit(owner, message("one")).phase, "submitted");
  assert.equal(calls.filter(call => call.name === "turn.submit").length, 1);
});

test("an unsuccessful first turn blocks the queue until explicit resume", async t => {
  const { coordinator, reached, calls, owner } = fixture({ fail: true });
  t.after(() => coordinator.close());
  coordinator.submit(owner, message("one"));
  coordinator.submit(owner, message("two"));
  await reached("two", "paused");
  assert.equal(calls.filter(call => call.name === "turn.submit").length, 1);
  coordinator.control(owner, { id: "one", action: "resume" });
  await reached("two", "submitted");
  assert.equal(calls.filter(call => call.name === "session.create").length, 1);
});

test("disconnect while opening does not dispatch a message or recreate the session", async t => {
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  const { coordinator, reached, calls, owner } = fixture({ ready });
  t.after(() => coordinator.close());
  coordinator.submit(owner, message("one"));
  await new Promise(resolve => setImmediate(resolve));
  coordinator.disconnect(owner);
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.map(call => call.name), ["session.create"]);
  await reached("one", "paused");
  coordinator.control({}, { id: "one", action: "resume" });
  await reached("one", "submitted");
  assert.deepEqual(calls.map(call => call.name), ["session.create", "turn.submit"]);
});

test("worktree selection holds the first message until confirmed", async t => {
  const { coordinator, reached, calls, owner } = fixture({ ask: true });
  t.after(() => coordinator.close());
  coordinator.submit(owner, message("one"));
  await reached("one", "worktree");
  coordinator.control(owner, { id: "one", action: "continueHere" });
  await reached("one", "submitted");
  assert.deepEqual(calls.map(call => call.name), ["session.create", "worktrees.session.startPolicy", "worktrees.session.continueHere", "turn.submit"]);
});

test("a priority cancellation that overtakes an in-flight submit suppresses its late arrival", async t => {
  const { coordinator, owner, calls } = fixture();
  t.after(() => coordinator.close());
  const pending = message("in-flight");
  const decision = coordinator.control(owner, { action: "cancel", id: pending.id, target: { workspaceId, draftId: "draft" } });
  assert.equal(decision.phase, "cancelled");
  assert.equal(coordinator.submit(owner, pending).phase, "cancelled");
  await new Promise(done => setImmediate(done));
  assert.equal(calls.length, 0);
});

test("pre-dispatch cancellation wins immediately and late setup cannot dispatch or bind a later draft", async t => {
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  const { coordinator, owner, calls, reached } = fixture({ ready });
  t.after(() => coordinator.close());
  coordinator.submit(owner, message("one"));
  coordinator.submit(owner, message("two"));
  await new Promise(done => setImmediate(done));
  assert.equal(calls[0]?.name, "session.create");
  const decision = coordinator.control(owner, { action: "cancel", id: "one" });
  assert.equal(decision.phase, "cancelled");
  assert.equal(coordinator.control({}, { action: "cancel", id: "one" }).phase, "cancelled");
  await reached("two", "paused");
  release();
  await new Promise(done => setImmediate(done));
  assert.deepEqual(calls.map(row => row.name), ["session.create"]);
  assert.equal(coordinator.list().find(item => item.id === "one")?.phase, "cancelled");
  coordinator.control({}, { action: "resume", id: "two" });
  await reached("two", "submitted");
  assert.equal(calls.filter(row => row.name === "turn.submit").length, 1);
});

test("cancellation cannot retract a turn after the dispatch gate", async t => {
  const { coordinator, owner, reached, calls } = fixture();
  t.after(() => coordinator.close());
  let decision: string | undefined;
  const off = coordinator.subscribe(entry => {
    if (entry.phase === "dispatching") decision = coordinator.control(owner, { id: entry.id, action: "cancel" }).phase;
  });
  coordinator.submit(owner, message("one"));
  await reached("one", "submitted");
  off();
  assert.equal(decision, "dispatching");
  assert.equal(calls.filter(row => row.name === "turn.submit").length, 1);
});

test("a different window's user message cannot confirm a dispatch, even with identical text", async t => {
  let finish!: () => void;
  const reply = new Promise<void>(resolve => { finish = resolve; });
  const { coordinator, reached, owner } = fixture({ reply, foreign: true });
  t.after(() => coordinator.close());
  coordinator.submit(owner, message("one"));
  await reached("one", "dispatching");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(coordinator.list()[0]?.phase, "dispatching");
  finish();
  await reached("one", "submitted");
  assert.equal(coordinator.list()[0]?.itemId, "row-one");
});

test("a control transfer during preparation freezes the old queue until an explicit resume", async t => {
  let complete!: () => void;
  const { coordinator, owner, calls, reached } = fixture({ ready: new Promise<void>(resolve => { complete = resolve; }) });
  t.after(() => coordinator.close());
  coordinator.submit(owner, message("one"));
  await new Promise(resolve => setImmediate(resolve));
  coordinator.pauseForControlLoss();
  complete();
  await new Promise(resolve => setImmediate(resolve));
  await reached("one", "paused");
  assert.equal(calls.filter(row => row.name === "turn.submit").length, 0);
  await coordinator.decide({}, { id: "one", action: "resume" });
  await reached("one", "submitted");
  assert.equal(calls.filter(row => row.name === "session.create").length, 1);
});

test("unchanged retry is idempotent, edited content needs a new id and unknown results cannot be retried", async t => {
  const { coordinator, owner, calls, reached } = fixture({ fail: true });
  t.after(() => coordinator.close());
  const first = message("one");
  coordinator.submit(owner, first);
  await reached("one", "failed");
  await assert.rejects(coordinator.admit(owner, { ...first, retry: true, prompt: { text: "edited" } }));
  await coordinator.admit(owner, { ...first, retry: true });
  await reached("one", "submitted");
  assert.deepEqual(calls.filter(call => call.name === "turn.submit").map(call => (call.input as { clientSubmissionId: string }).clientSubmissionId), ["one", "one"]);
  await coordinator.admit(owner, { ...first, retry: true });
  assert.equal(calls.filter(row => row.name === "turn.submit").length, 2);
  const legacy = fixture({ turnVersion: 2 });
  t.after(() => legacy.coordinator.close());
  legacy.coordinator.submit(owner, first);
  await legacy.reached("one", "unknown");
  await legacy.coordinator.admit(owner, { ...first, retry: true });
  assert.equal(legacy.calls.filter(row => row.name === "turn.submit").length, 1);
});

test("a late delivery from a resident after the private submission context closes confirms only its own user row", async t => {
  const { coordinator, reached, calls, owner } = fixture({ pending: true });
  t.after(() => coordinator.close());
  coordinator.submit(owner, message("late"));
  await reached("late", "unknown");
  const confirmation = { workspaceId, sessionId, clientSubmissionId: "late", itemId: "authority" };
  coordinator.confirm({ ...confirmation, workspaceId: "another workspace" });
  coordinator.confirm({ ...confirmation, sessionId: "another session" });
  assert.equal(coordinator.list()[0]?.phase, "unknown");
  coordinator.confirm(confirmation);
  await reached("late", "submitted");
  assert.equal((await coordinator.admit(owner, { ...message("late"), retry: true })).itemId, "authority");
  assert.equal(calls.filter(call => call.name === "turn.submit").length, 1);
});

test("steers bypass a waiting next turn, keep native order and only settle against their own user rows", async t => {
  const { coordinator, owner, reached, calls } = fixture({ streaming: true, pending: true });
  t.after(() => coordinator.close());
  const next = { workspaceId, sessionId, id: "next", prompt: { text: "later" }, preferences: {} };
  await coordinator.admit(owner, next);
  await reached(next.id, "queued");
  const steer = { ...next, id: "direct", steer: true as const, prompt: { text: "now", richText: ["now"] } };
  await coordinator.admit(owner, steer);
  await reached(steer.id, "unknown");
  await coordinator.admit(owner, steer);
  await coordinator.admit(owner, { ...steer, id: "second" });
  await reached("second", "unknown");
  expectQueued();
  assert.deepEqual(calls, ["direct", "second"].map(clientSubmissionId => ({
    name: "core.steer", input: { ...steer.prompt, clientSubmissionId },
  })));
  coordinator.confirm({ workspaceId, sessionId, clientSubmissionId: "second", itemId: "second-row" });
  assert.equal((await coordinator.reconcile(steer.id)).steering, "admitted");
  coordinator.confirm({ workspaceId, sessionId, clientSubmissionId: steer.id, itemId: "steered-row" });
  assert.equal((await coordinator.reconcile(steer.id)).itemId, "steered-row");
  expectQueued();
  function expectQueued() {
    assert.equal(coordinator.list().find(entry => entry.id === next.id)?.phase, "queued");
  }
});

test("a removed native steer stays removed across restart without blocking the next steer or replaying its body", async t => {
  const profile = await mkdtemp(join(tmpdir(), "omp-outbox-removed-"));
  const first = fixture({ streaming: true, pending: true, journal: await DeliveryJournal.open(profile) });
  let reopened: ConversationCoordinator | undefined;
  t.after(async () => {
    await first.coordinator.close();
    await reopened?.close();
    await rm(profile, { recursive: true, force: true });
  });
  const input = { workspaceId, sessionId, id: "removed", steer: true, prompt: { text: "same" }, preferences: {} } as const;
  const target = { workspaceId, sessionId, clientSubmissionId: input.id };
  await first.coordinator.admit(first.owner, input);
  await first.reached(input.id, "unknown");
  await first.coordinator.confirmRemoval({ ...target, workspaceId: "another project" });
  await first.coordinator.confirmRemoval({ ...target, sessionId: "another session" });
  assert.equal(first.coordinator.list()[0]?.phase, "unknown");
  await first.coordinator.confirmRemoval(target);
  assert.equal(first.coordinator.list()[0]?.phase, "removed");
  await first.coordinator.close();

  const next = fixture({ streaming: true, journal: await DeliveryJournal.open(profile) });
  reopened = next.coordinator;
  assert.equal(reopened.list()[0]?.phase, "removed");
  assert.equal((await reopened.admit(next.owner, { ...input, retry: true })).phase, "removed");
  await reopened.admit(next.owner, { ...input, id: "next" });
  await next.reached("next", "submitted");
  assert.deepEqual(next.calls, [{ name: "core.steer", input: { text: "same", clientSubmissionId: "next" } }]);
});

for (const fail of [false, true]) {
  test(`native removal wins over a late ${fail ? "failed" : "pending"} steering receipt without dropping the next job`, async t => {
    let release!: () => void;
    const reply = new Promise<void>(resolve => { release = resolve; });
    const { coordinator, owner, reached, calls } = fixture({ streaming: true, pending: true, reply, fail });
    t.after(async () => { release(); await coordinator.close(); });
    const input = { workspaceId, sessionId, id: "first", steer: true, prompt: { text: "same" }, preferences: {} } as const;
    await coordinator.admit(owner, input);
    await reached(input.id, "dispatching");
    await coordinator.admit(owner, { ...input, id: "second" });
    const target = { workspaceId, sessionId, clientSubmissionId: input.id };
    await coordinator.confirmRemoval(target);
    release();
    await reached("second", "unknown");
    assert.equal(calls.length, 2);
    coordinator.confirm({ ...target, itemId: "late-row" });
    assert.equal((await coordinator.reconcile(input.id)).phase, "removed");
    const second = { ...target, clientSubmissionId: "second" };
    coordinator.confirm({ ...second, itemId: "written" });
    await coordinator.confirmRemoval(second);
    assert.equal((await coordinator.reconcile("second")).phase, "submitted");
  });
}

for (const trigger of ["approval", "queued"] as const) {
  test("a " + trigger + " steer remains tied to its own user row while streaming", async t => {
    const { coordinator, owner, reached, calls } = fixture({ streaming: true, pending: true });
    t.after(() => coordinator.close());
    const input = { workspaceId, sessionId, id: "correction", prompt: { text: "change direction" }, preferences: {},
      ...(trigger === "approval" && { steer: true as const }) };
    await coordinator.admit(owner, input);
    if (trigger === "queued") {
      await reached(input.id, "queued");
      await coordinator.decide(owner, { action: "steer", id: input.id });
    }
    await reached(input.id, "unknown");
    assert.deepEqual(calls, [{ name: "core.steer", input: { ...input.prompt, clientSubmissionId: input.id } }]);
    coordinator.confirm({ workspaceId, sessionId, clientSubmissionId: "different", itemId: "foreign" });
    assert.equal((await coordinator.reconcile(input.id)).phase, "unknown");
    coordinator.confirm({ workspaceId, sessionId, clientSubmissionId: input.id, itemId: "steered-row" });
    assert.equal((await coordinator.admit(owner, { ...input, retry: true })).itemId, "steered-row");
    assert.equal(calls.length, 1);
  });
}

test("OutboxEntry.submittedAt is fixed at first admission, persisted in DeliveryJournal across restart, and preserved on retry", async (t) => {
  const profile = await mkdtemp(join(tmpdir(), "omp-outbox-submitted-at-"));
  let coord1: ConversationCoordinator | undefined;
  let coord2: ConversationCoordinator | undefined;
  t.after(async () => {
    await coord2?.close();
    await coord1?.close();
    await rm(profile, { recursive: true, force: true });
  });
  const owner = {};
  const journal1 = await DeliveryJournal.open(profile);
  coord1 = new ConversationCoordinator(
    async () => { throw new Error("offline"); },
    journal1,
  );
  const first = await coord1.admit(owner, message("sub-ts-1"));
  assert.equal(typeof first.submittedAt, "string");
  assert.ok(Number.isFinite(Date.parse(first.submittedAt!)));
  const originalSubmittedAt = first.submittedAt;
  // Wait for job failure to settle and persist.
  await new Promise((resolve) => setTimeout(resolve, 40));
  await coord1.close();
  coord1 = undefined;

  // Reopen journal in a fresh Host process and verify submittedAt survives restart and retry unchanged.
  const journal2 = await DeliveryJournal.open(profile);
  coord2 = new ConversationCoordinator(
    async () => { throw new Error("still-offline"); },
    journal2,
  );
  const restored = coord2.list().find((entry) => entry.id === "sub-ts-1");
  assert.equal(restored?.submittedAt, originalSubmittedAt);

  await new Promise((resolve) => setTimeout(resolve, 15));
  const retried = await coord2.admit(owner, { ...message("sub-ts-1"), retry: true });
  assert.equal(retried.submittedAt, originalSubmittedAt, "retry must preserve original first-admission submittedAt");
});
