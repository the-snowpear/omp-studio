import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryClientTransport } from "@omp-studio/client";
import { contractFixtures } from "@omp-studio/testkit";
import type { ClientEvent, ConversationSubmission, OutboxEntry, SessionId, WorkspaceId } from "@omp-studio/client-contract";
import { ConversationCoordinator } from "../src/conversation-coordinator.js";

const sessionId = "created" as SessionId;
const workspaceId = "project" as WorkspaceId;
function message(id: string): ConversationSubmission {
  return { workspaceId, draftId: "draft", id, prompt: { text: id }, preferences: { mode: "plan", model: "test/picked", manual: true } };
}

function fixture(options: { ready?: Promise<void>; fail?: boolean; ask?: boolean; reply?: Promise<void> } = {}) {
  const calls: Array<{ name: string; input: unknown }> = [];
  const base = contractFixtures.bootstrap;
  const snapshot = { ...base.snapshot!, sessionId, isStreaming: false, isCompacting: false };
  const coordinator = new ConversationCoordinator(async scope => {
    let cursor = 0;
    const emit = (event: object) => transport.emit({ ...event, cursor: String(++cursor), authorityEpoch: base.authority.authorityEpoch,
      occurredAt: new Date().toISOString(), runtimeEpoch: snapshot.runtimeEpoch, stateVersion: snapshot.stateVersion } as ClientEvent);
    const transport: MemoryClientTransport = new MemoryClientTransport({
      bootstrap: () => {
        const { snapshot: _, pendingInteraction, ...rest } = base;
        return { ...rest, cursor: "0" as never, ...(scope.sessionId && { snapshot }) };
      },
      query: request => ({ ok: true, queryName: request.queryName, result: {
        capabilities: ["turn.submit", "composer.image.stage", ...(options.ask ? ["worktrees.session.startPolicy"] : [])].map(id => ({ id, grade: "stable" })),
      } } as never),
      command: async request => {
        const { requestId, commandName, input } = request;
        calls.push({ name: commandName, input });
        if (commandName === "session.create") {
          await options.ready;
          emit({ kind: "snapshot", snapshot });
        }
        if (commandName === "turn.submit" && options.reply) {
          const createdAt = new Date().toISOString();
          emit({ kind: "command.accepted", accepted: { requestId, commandName, status: "accepted", acceptedAt: createdAt } });
          emit({ kind: "conversation.changed", sessionId, eventSeq: 1, streamSeq: 1, update: {
            kind: "conversation.message.completed", sessionId, turnId: "turn", messageId: "sent",
            item: { kind: "message", role: "user", itemId: "sent", parentId: null, createdAt,
              content: [{ type: "text", text: (input as { text: string }).text }] },
          } });
          await options.reply;
        }
        const result = commandName === "worktrees.session.startPolicy" ? { result: { eligible: true, policy: "ask" } } : snapshot;
        const fail = options.fail && commandName === "turn.submit";
        if (fail) options.fail = false;
        emit({ kind: "command.receipt", receipt: { requestId, commandName, observedAt: new Date().toISOString(),
          ...(fail ? { status: "failed", error: { code: "UNAVAILABLE", message: "model unavailable" } } : { status: "completed", result }) } });
        return { commandName, requestId, status: "accepted", acceptedAt: new Date().toISOString() };
      },
    });
    return transport;
  });
  function reached(id: string, phase: OutboxEntry["phase"]) {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { off(); reject(new Error(JSON.stringify({ calls, entries: coordinator.list() }))); }, 2000);
      const check = () => {
        if (!coordinator.list().some(entry => entry.id === id && entry.phase === phase)) return;
        clearTimeout(timer); off(); resolve();
      };
      const off = coordinator.subscribe(check);
      check();
    });
  }
  return { coordinator, reached, calls, owner: {} };
}

test("first send and a second Enter share one session and cannot replay the first turn", async t => {
  const { coordinator, reached, calls, owner } = fixture();
  t.after(() => coordinator.close());
  coordinator.submit(owner, message("one"));
  coordinator.submit(owner, message("two"));
  coordinator.submit(owner, message("one"));
  await reached("two", "submitted");
  assert.deepEqual(calls.map(call => call.name), ["session.create", "turn.submit", "turn.submit"]);
  assert.deepEqual(calls[1]!.input, { sessionId, text: "one", ...message("one").preferences });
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
