import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  AgentId,
  ConversationRuntimeEvent,
  ConversationTranscriptPage,
  RuntimeEpoch,
  SessionId,
  StateVersion,
  StudioEventEnvelope,
} from "@omp-studio/studio-protocol";

import { StudioBridgeClient } from "../src/bridge-client.js";
import { CommandLedger } from "../src/command-ledger.js";
import { StudioRuntimeSessionController } from "../src/runtime-session-controller.js";

const PARENT = "parent-session" as SessionId;
const CHILD = "child-session" as SessionId;
const AGENT = "agent-7" as AgentId;
const AT = "2026-08-28T10:00:00.000Z";

function page(sessionId: SessionId): ConversationTranscriptPage {
  return {
    runtimeEpoch: 1 as RuntimeEpoch,
    sessionId,
    branchLeafId: null,
    items: [],
    headCursor: "head" as never,
    hasMoreBefore: false,
  };
}

function envelope(eventSeq: number, event: ConversationRuntimeEvent): StudioEventEnvelope {
  return {
    type: "studio.event",
    runtimeEpoch: 1 as RuntimeEpoch,
    eventSeq: eventSeq as never,
    stateVersion: 1 as StateVersion,
    occurredAt: AT,
    event,
  };
}

function fakeBridge(options: {
  readTranscript?: () => Promise<ConversationTranscriptPage>;
  readAgentConversation?: (input: { readonly agentId: string }) => Promise<ConversationTranscriptPage>;
}) {
  let onEvent: ((event: StudioEventEnvelope) => void) | undefined;
  return {
    bridge: {
      onProjectionChanged: () => () => undefined,
      onEvent: (listener: (event: StudioEventEnvelope) => void) => {
        onEvent = listener;
        return () => undefined;
      },
      onResyncRequired: () => () => undefined,
      projectionSnapshot: () => ({ sessionId: PARENT, runtimeEpoch: 1 }),
      readTranscript: () => options.readTranscript?.() ?? Promise.resolve(page(PARENT)),
      readAgentConversation: (input: { readonly agentId: string }) =>
        options.readAgentConversation?.(input) ?? Promise.resolve(page(CHILD)),
    } as unknown as StudioBridgeClient,
    emit: (event: StudioEventEnvelope) => onEvent?.(event),
  };
}

test("conversation.open closes subscribe-before-open race with a target watermark", async () => {
  let harness: ReturnType<typeof fakeBridge>;
  harness = fakeBridge({
    readTranscript: async () => {
      harness.emit(envelope(80, {
        kind: "conversation.message.started",
        sessionId: PARENT,
        turnId: "turn-1",
        messageId: "message-1",
        role: "assistant",
        createdAt: AT,
      }));
      harness.emit(envelope(82, {
        kind: "conversation.message.delta",
        sessionId: PARENT,
        turnId: "turn-1",
        messageId: "message-1",
        blockId: "text-0",
        blockType: "text",
        delta: "streamed while the page was loading",
      }));
      return page(PARENT);
    },
  });
  const controller = new StudioRuntimeSessionController(harness.bridge, new CommandLedger());
  const subscribed: number[] = [];
  controller.onConversationEvent((event) => subscribed.push(event.streamSeq));
  try {
    const opened = await controller.openConversation({ target: { kind: "session", sessionId: PARENT } });
    assert.equal(opened.target.kind, "session");
    assert.equal(opened.live.status, "complete");
    assert.equal(opened.live.watermark, 2);
    assert.deepEqual(opened.live.events.map((event) => event.streamSeq), [1, 2]);
    assert.deepEqual(subscribed, [1, 2]);
  } finally {
    controller.dispose();
  }
});

test("reopening a navigated, rewound or undone branch never resurrects the previous completed message", async () => {
  let transcript = page(PARENT);
  const harness = fakeBridge({ readTranscript: async () => transcript });
  const controller = new StudioRuntimeSessionController(harness.bridge, new CommandLedger());
  try {
    harness.emit(envelope(1, { kind: "conversation.notice", sessionId: CHILD, level: "info", message: "child remains live" }));
    let sequence = 2;
    for (const action of ["navigate", "execute", "undo"]) {
      const item = { kind: "message" as const, itemId: `old-${action}`, parentId: null, createdAt: AT, role: "assistant" as const, content: [{ type: "text" as const, text: "old branch" }] };
      harness.emit(envelope(sequence++, { kind: "conversation.message.completed", sessionId: PARENT, turnId: action, messageId: item.itemId, item }));
      const before = await controller.openConversation({ target: { kind: "session", sessionId: PARENT } });
      assert.equal(before.live.events.length, 1);
      transcript = action === "execute" ? { ...page(PARENT), rootBranchNav: { total: 1, latestLeafId: item.itemId } }
        : { ...page(PARENT), branchLeafId: action, items: [{ ...item, itemId: action }] };
      controller.resetConversationReplay(PARENT);
      const reopened = await controller.openConversation({ target: { kind: "session", sessionId: PARENT } });
      assert.deepEqual(reopened.page, transcript);
      assert.equal(reopened.live.watermark, before.live.watermark);
      assert.deepEqual(reopened.live.events, []);
      assert.equal((await controller.openConversation({ target: { kind: "agent", parentSessionId: PARENT, agentId: AGENT } })).live.events.length, 1);
    }
  } finally {
    controller.dispose();
  }
});

test("an open begun on the previous branch is fenced after reset without cancelling a child open", async () => {
  let finish!: (value: ConversationTranscriptPage) => void;
  const pending = new Promise<ConversationTranscriptPage>(resolve => { finish = resolve; });
  let delayed = true;
  const harness = fakeBridge({ readTranscript: () => delayed ? pending : Promise.resolve(page(PARENT)), readAgentConversation: () => pending.then(() => page(CHILD)) });
  const controller = new StudioRuntimeSessionController(harness.bridge, new CommandLedger());
  try {
    const staleOpen = controller.openConversation({ target: { kind: "session", sessionId: PARENT } });
    const rejected = assert.rejects(staleOpen, { code: "CURSOR_STALE" });
    const child = controller.openConversation({ target: { kind: "agent", parentSessionId: PARENT, agentId: AGENT } });
    controller.resetConversationReplay(PARENT);
    finish({ ...page(PARENT), branchLeafId: "old" });
    await rejected;
    assert.equal((await child).page.sessionId, CHILD);
    delayed = false;
    assert.equal((await controller.openConversation({ target: { kind: "session", sessionId: PARENT } })).page.branchLeafId, null);
  } finally { controller.dispose(); }
});

test("rewind preview stays transient and rejects a stale session binding", async () => {
  const harness = fakeBridge({});
  const ledger = new CommandLedger();
  let sessionId: SessionId = PARENT;
  const operations: unknown[] = [];
  const result = { sessionId: PARENT, targetId: "user", previousLeafId: "reply", newLeafId: null, droppedTurns: 1, droppedMessages: 2, files: [], hasUntrackedShellCommands: false };
  harness.bridge.projectionSnapshot = () => ({ sessionId, runtimeEpoch: 1 }) as never;
  harness.bridge.readRuntimeView = (async (operation: unknown) => { operations.push(operation); return result; }) as typeof harness.bridge.readRuntimeView;
  const controller = new StudioRuntimeSessionController(harness.bridge, ledger);
  try {
    const before = ledger.terminalRevision;
    assert.deepEqual(await controller.readRuntimeView({ kind: "session.rewind.preview", sessionId: PARENT, targetId: "user" }), result);
    assert.deepEqual(operations, [{ kind: "session.rewind.preview", sessionId: PARENT, targetId: "user" }]);
    assert.equal(ledger.terminalRevision, before);
    assert.deepEqual(ledger.snapshot(), []);
    await assert.rejects(controller.readRuntimeView({ kind: "session.rewind.preview", sessionId: CHILD, targetId: "user" }), { code: "OUTCOME_UNKNOWN" });
    harness.bridge.readRuntimeView = (async () => { sessionId = CHILD; return result; }) as typeof harness.bridge.readRuntimeView;
    await assert.rejects(controller.readRuntimeView({ kind: "session.rewind.preview", sessionId: PARENT, targetId: "user" }), { code: "CURSOR_STALE" });
  } finally {
    controller.dispose();
  }
});

test("conversation.open returns explicit agent and child-session identity", async () => {
  const harness = fakeBridge({
    readAgentConversation: async (input) => {
      assert.equal(input.agentId, AGENT);
      return page(CHILD);
    },
  });
  const controller = new StudioRuntimeSessionController(harness.bridge, new CommandLedger());
  try {
    const opened = await controller.openConversation({
      target: { kind: "agent", parentSessionId: PARENT, agentId: AGENT },
    });
    assert.deepEqual(opened.target, {
      kind: "agent",
      parentSessionId: PARENT,
      agentId: AGENT,
      conversationSessionId: CHILD,
    });
    assert.equal(opened.page.sessionId, CHILD);
  } finally {
    controller.dispose();
  }
});

test("background conversation.open flushes pending content before returning the watermark", async () => {
  const harness = fakeBridge({});
  const controller = new StudioRuntimeSessionController(harness.bridge, new CommandLedger(), undefined, { backgroundCoalescing: true });
  controller.setConversationVisibleSessions(new Set());
  const order: string[] = [];
  controller.onConversationEvent(({ envelope }) => order.push(envelope.event.kind));
  harness.emit(envelope(1, { kind: "conversation.message.delta", sessionId: CHILD, turnId: "t", messageId: "m", blockId: "b", blockType: "text", delta: "one" }));
  assert.equal(order.length, 0);
  const opened = await controller.openConversation({ target: { kind: "agent", parentSessionId: PARENT, agentId: AGENT } });
  assert.deepEqual(order, ["conversation.message.delta"]);
  assert.equal(opened.live.watermark, 1);
  assert.equal(controller.getConversationDiagnostics().pendingItems, 0);
  controller.dispose();
});

test("approval, error, receipt publication and runtime loss are immediate barriers after pending text", () => {
  let eventListener: (event: StudioEventEnvelope) => void = () => {};
  let projectionListener: (snapshot: never) => void = () => {};
  const bridge = {
    onProjectionChanged: (listener: typeof projectionListener) => { projectionListener = listener; return () => {}; },
    onEvent: (listener: typeof eventListener) => { eventListener = listener; return () => {}; },
    onResyncRequired: () => () => {}, projectionSnapshot: () => ({ runtimeEpoch: 1, sessionId: PARENT }),
  } as unknown as StudioBridgeClient;
  const controller = new StudioRuntimeSessionController(bridge, new CommandLedger(), undefined, { backgroundCoalescing: true });
  controller.setConversationVisibleSessions(new Set());
  const order: string[] = [];
  controller.onConversationEvent(() => order.push("text"));
  controller.onInteractionEvent(() => order.push("approval"));
  controller.onPublication(() => order.push("publication"));
  controller.onConversationResync(() => order.push("lost"));
  const pending = () => eventListener(envelope(1, { kind: "conversation.message.delta", sessionId: PARENT, turnId: "t", messageId: "m", blockId: "b", blockType: "text", delta: "pending" }));
  pending();
  eventListener({ ...envelope(2, { kind: "conversation.turn.completed", sessionId: PARENT, turnId: "t" }), event: { kind: "interaction.required", request: { commandId: "approval-command" } } });
  assert.deepEqual(order, ["text", "approval"]);
  pending(); projectionListener({ runtimeEpoch: 1, sessionId: PARENT } as never);
  assert.deepEqual(order.slice(-2), ["text", "publication"]);
  pending(); controller.runtimeLost("runtime" as never, 1 as RuntimeEpoch);
  assert.deepEqual(order.slice(-3), ["text", "publication", "lost"]);
  controller.dispose(); assert.equal(controller.getConversationDiagnostics().pendingItems, 0);
});

test("openConversation reconciles stale replay overflow when the target session is idle, but fails closed while streaming", async () => {
  let isStreaming = true;
  let emitDuringRead = false;
  let seq = 1;
  let harness: ReturnType<typeof fakeBridge>;
  harness = fakeBridge({
    readTranscript: async () => {
      if (emitDuringRead) {
        harness.emit(envelope(seq++, {
          kind: "conversation.notice",
          sessionId: PARENT,
          level: "info",
          message: "arrived during read",
        }));
      }
      return page(PARENT);
    },
  });
  harness.bridge.projectionSnapshot = () => ({
    sessionId: PARENT,
    runtimeEpoch: 1,
    isStreaming,
    isCompacting: false,
    awaitingAsyncWork: false,
    jobs: [],
    agents: [],
  }) as never;

  const controller = new StudioRuntimeSessionController(harness.bridge, new CommandLedger());
  try {
    // Overflow replay during an open turn (>512 events).
    for (let index = 0; index <= 520; index += 1) {
      harness.emit(envelope(seq++, {
        kind: "conversation.message.started",
        sessionId: PARENT,
        turnId: "turn-overflow",
        messageId: `msg-${index}`,
        role: "assistant",
        createdAt: AT,
      }));
    }
    // While streaming, openConversation must still honestly report resyncRequired.
    const whileStreaming = await controller.openConversation({ target: { kind: "session", sessionId: PARENT } });
    assert.equal(whileStreaming.live.status, "resyncRequired");

    // Even when idle, an event arriving during readTranscript fences reconciliation.
    isStreaming = false;
    emitDuringRead = true;
    const racing = await controller.openConversation({ target: { kind: "session", sessionId: PARENT } });
    assert.equal(racing.live.status, "resyncRequired");

    // Once idle with no concurrent events, openConversation reconciles to complete.
    emitDuringRead = false;
    const reconciled = await controller.openConversation({ target: { kind: "session", sessionId: PARENT } });
    assert.equal(reconciled.live.status, "complete");
    assert.deepEqual(reconciled.live.events, []);
    assert.ok(reconciled.live.watermark > 0);
  } finally {
    controller.dispose();
  }
});
