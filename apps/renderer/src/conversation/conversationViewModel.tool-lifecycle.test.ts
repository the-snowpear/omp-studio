import { describe, expect, it } from "vitest";
import type { ConversationMessageItem, SessionId } from "@omp-studio/client-contract";
import { buildPersistedTimelineRow, emptyConversationState, type ConversationState } from "./conversationViewModel";

const sessionId = "session" as SessionId;

function assistantWithTool(): ConversationMessageItem {
  return {
    kind: "message",
    itemId: "assistant",
    parentId: null,
    createdAt: "now",
    role: "assistant",
    content: [{ type: "toolCall", toolCallId: "task-1", toolName: "task", arguments: { agent: "explorer", task: "Inspect the renderer" } }],
  };
}

describe("conversation tool lifecycle projection", () => {
  it("uses the matching live completion before the turn closes", () => {
    const item = assistantWithTool();
    const result = { type: "toolResult" as const, toolCallId: "task-1", toolName: "task", output: "done", isError: false };
    const state: ConversationState = {
      ...emptyConversationState(),
      identity: { sessionId },
      items: [item],
      openTurnItems: { assistant: "turn-1" },
      liveTools: {
        "task-1": {
          toolCallId: "task-1",
          messageId: "assistant",
          turnId: "turn-1",
          toolName: "task",
          result,
          status: "succeeded",
        },
      },
    };

    const row = buildPersistedTimelineRow(state, item);

    expect(row).toMatchObject({
      type: "assistant",
      turnOpen: true,
      segments: [{ type: "batch", tools: [{ toolCallId: "task-1", status: "succeeded", result }] }],
    });
  });

  it("keeps live output on a persisted call while it is running", () => {
    const item = assistantWithTool();
    const state: ConversationState = {
      ...emptyConversationState(),
      items: [item],
      openTurnItems: { assistant: "turn-1" },
      liveTools: {
        "task-1": {
          toolCallId: "task-1",
          messageId: "assistant",
          turnId: "turn-1",
          toolName: "task",
          output: "starting agent",
          status: "running",
        },
      },
    };

    const row = buildPersistedTimelineRow(state, item);
    expect(row.type === "assistant" ? row.segments[0] : undefined).toMatchObject({
      type: "batch",
      tools: [{ status: "running", output: "starting agent" }],
    });
  });
});

it("reuses each untouched sibling only in its own session, generation and message", () => {
  const first = assistantWithTool();
  const item: ConversationMessageItem = { ...first, content: [...first.content,
    { type: "toolCall", toolCallId: "b", toolName: "read" },
    { type: "toolResult", toolCallId: "b", output: "stable", isError: false },
  ] };
  const cache = new Map();
  const identity = { sessionId };
  const project = (output: string, scope = identity, generation = 1, owner = item) => {
    const row = buildPersistedTimelineRow({
      ...emptyConversationState(generation), identity: scope, items: [owner], liveTools: {
        "task-1": { toolCallId: "task-1", toolName: "task", messageId: owner.itemId, turnId: "t", output, status: "running" },
      },
    }, owner, cache);
    const batch = row.type === "assistant" && row.segments[0];
    return batch && batch.type === "batch" ? batch.tools : [];
  };
  const [a, b] = project("one");
  const [nextA, nextB] = project("two");
  expect(nextA).not.toBe(a);
  expect(nextB).toBe(b);
  expect(nextB?.itemId).toBe("assistant");
  expect(project("three", identity, 1, { ...item, itemId: "other" })[1]).not.toBe(b);
  expect(project("four", identity, 2)[1]).not.toBe(b);
  const another = project("five", { sessionId: "elsewhere" as SessionId }, 2);
  expect(project("six", identity, 2)[1]).not.toBe(another[1]);
});
