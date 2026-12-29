import { toolOwnerKey } from "@omp-studio/studio-protocol";
import { describe, expect, it } from "vitest";
import { tailUtf8, type ConversationMessageItem, type ConversationRuntimeEvent, type SessionId } from "@omp-studio/client-contract";
import { ConversationStore } from "./conversationStore";
import { turnChangeBinds } from "./ConvoTranscript";
import { subagentTurnRunning } from "./subagentComposerGate";
import { timelineStructureToken, tailInterrupted } from "./conversationViewModel";
import { sessionChangeScope } from "./turnChanges";
import { sessionTaskProgress } from "./todoState";
import { extractChanges } from "./tools/extractChanges";
import { normalizeToolEnvelope } from "./tools/envelope";

function item(id: string, role: "user" | "assistant", text: string): ConversationMessageItem {
  return { kind: "message", itemId: id, parentId: null, createdAt: id, role, content: [{ type: "text", text }] };
}
function started(sessionId: SessionId, messageId: string, turnId = "turn"): Extract<ConversationRuntimeEvent, { kind: "conversation.message.started" }> {
  return { kind: "conversation.message.started", sessionId, turnId, messageId, role: "assistant", createdAt: messageId };
}
function delta(sessionId: SessionId, messageId: string, value: string, turnId = "turn"): ConversationRuntimeEvent {
  return { kind: "conversation.message.delta", sessionId, turnId, messageId, blockId: "text", blockType: "text", delta: value };
}
function scheduler() {
  let next = 1; let time = 0; const callbacks = new Map<number, () => void>();
  return {
    frame: { request(callback: () => void) { const id = next++; callbacks.set(id, callback); return id; }, cancel(id: number | ReturnType<typeof setTimeout>) { callbacks.delete(id as number); }, now: () => time },
    flush(step = 1000 / 60) { time += step; const queued = [...callbacks.values()]; callbacks.clear(); for (const callback of queued) callback(); },
    get size() { return callbacks.size; },
  };
}
function create(session = "session") {
  const frames = scheduler(); const sessionId = session as SessionId;
  return { sessionId, frames, store: new ConversationStore({ target: { sessionId }, identity: { sessionId }, generation: 1, scheduler: frames.frame }) };
}

it("continues thousands of paired tools in place without consuming history or duplicating live results", () => {
  const { store, sessionId, frames } = create();
  const calls = Array.from({ length: 2800 }, (_, i) => ({
    type: "toolCall" as const, toolName: "bash", toolCallId: "call-" + i,
  }));
  const results = calls.map(({ toolCallId }) => ({ type: "toolResult" as const, isError: false, toolCallId, output: "done" }));
  const first = { itemId: "owner", blockIndex: 1500, version: "part1" };
  const next = { ...first, blockIndex: calls.length, version: "part2" };
  const header = item("owner", "assistant", "");
  const base = { headCursor: "head" as never, hasMoreBefore: false };
  const before = item("ask", "user", "start");
  store.hydrate({ ...base, olderCursor: "old" as never, hasMoreBefore: true,
    items: [before, { ...header, content: calls.slice(0, first.blockIndex), contentCursor: first }] });
  store.applyEvent({ kind: "conversation.tool.started", sessionId, turnId: "t", messageId: "owner", toolName: "bash",
    toolCallId: calls[0]!.toolCallId, startedAt: "now" });
  store.applyEvent({ kind: "conversation.tool.completed", sessionId, turnId: "t", toolCallId: calls[0]!.toolCallId,
    completedAt: "now", result: results[0]! });
  frames.flush();
  const part = { ...base, items: [{ ...header, content: calls.slice(first.blockIndex), contentCursor: next }] };
  store.mergeContent({ ...first, version: "another-branch" }, part);
  expect(store.getSnapshot().rows[1]?.contentCursor).toEqual(first);
  store.mergeContent(first, part);
  store.mergeContent(first, part);
  expect(store.getSnapshot().rows[1]?.contentCursor).toEqual(next);
  const tail = { ...base, items: [{ ...header, content: results }] };
  store.mergeContent(next, tail);
  store.mergeContent(next, tail);
  const { rows, state } = store.getSnapshot();
  expect(rows).toHaveLength(2);
  expect(rows[1]?.contentCursor).toBeUndefined();
  expect(state.olderCursor).toBe("old");
  expect(state.hasMoreBefore).toBe(true);
  const row = rows[1];
  const segment = row?.type === "assistant" ? row.segments[0] : undefined;
  expect(segment?.type === "batch" && segment.tools.length).toBe(calls.length);
  expect(segment?.type === "batch" && segment.tools.every(tool => tool.result?.toolCallId === tool.toolCallId)).toBe(true);
  const merged = state.items[1];
  expect(merged?.kind === "message" && merged.content.length).toBe(calls.length * 2);
  store.dispose();
});

it("keeps recovery addresses on reply bodies, thinking and both fields of a tool result", () => {
  const { store } = create();
  const body = { ...item("owner", "assistant", ""), content: [
    { type: "text", text: "first" }, { type: "thinking", text: "partial", truncated: true },
    { type: "toolCall", toolName: "write", toolCallId: "reply", presentation: "reply", arguments: { content: "answer" }, truncated: true },
    { type: "toolCall", toolName: "bash", toolCallId: "shell" },
    { type: "toolResult", toolCallId: "shell", output: "hidden", isError: false, data: { replies: ["partial"] },
      omissions: { output: { state: "redacted" }, data: { state: "deferred", ref: {
        source: "archive", ref: "archive.opaque", totalBytes: 5500, part: "data", version: "v1",
      } } } },
  ] } satisfies ConversationMessageItem;
  store.hydrate({ headCursor: "h" as never, hasMoreBefore: false, items: [body] });
  const row = store.getSnapshot().rows[0];
  expect(row).toMatchObject({ type: "assistant", segments: [
    { type: "text" },
    { type: "thinking", omittedFields: [{ location: { itemId: "owner", blockIndex: 1, part: "thinking" } }] },
    { type: "text", text: "answer", omittedFields: [{ location: { toolCallId: "reply", part: "arguments" }, presentation: "reply" }] },
    { type: "batch", tools: [{ omittedFields: [
      { location: { toolCallId: "shell", part: "output" }, omission: { state: "redacted" } },
      { location: { toolCallId: "shell", part: "data" }, omission: { state: "deferred" } },
    ] }] },
    { type: "text", text: "partial", omittedFields: [{ presentation: "replies" }] },
  ] });
  store.dispose();
});

it.each(["result", "nested call", "oversized latest", "aborted owner"] as const)("enforces the history budget when folding a %s", scenario => {
  const frames = scheduler(), sessionId = "session" as SessionId, turnId = "turn";
  const store = new ConversationStore({ target: { sessionId }, identity: { sessionId }, generation: 1, scheduler: frames.frame, maxBytes: 8192 });
  const owner = { ...item("owner", "assistant", ""), content: [{ type: "toolCall" as const, toolCallId: "parent", toolName: "bash" }] };
  const other = item("other", "user", "a".repeat(2500));
  const aborted = scenario === "aborted owner";
  store.hydrate({ items: aborted ? [owner, other] : [other, owner], headCursor: "h" as never, hasMoreBefore: false });
  if (aborted) store.applyEvent(started(sessionId, "owner"));
  const nested = scenario === "nested call";
  const toolCallId = nested ? "nested" : "parent";
  store.applyEvent({ kind: "conversation.tool.started", sessionId, messageId: "owner", turnId, toolCallId, toolName: "bash", startedAt: "now",
    ...(nested ? { parentToolCallId: "parent", arguments: { command: "x".repeat(2400) } } : {}) });
  if (!nested) store.applyEvent({ kind: "conversation.tool.completed", sessionId, turnId, toolCallId, completedAt: "now",
    result: { type: "toolResult", toolCallId, isError: false, output: "x".repeat(scenario === "oversized latest" ? 8000 : 2400) } });
  store.applyEvent({ kind: aborted ? "conversation.turn.aborted" : "conversation.turn.completed", sessionId, turnId });
  frames.flush();
  const state = store.getSnapshot().state;
  expect(state.items.map(row => row.itemId)).toEqual([aborted ? "other" : "owner"]);
  expect(state.hasMoreBefore).toBe(true);
  if (aborted) expect(state.liveTools[toolOwnerKey("owner", "parent")]?.result?.output).toHaveLength(2400);
  else expect(state.items[0]).toMatchObject({ content: expect.arrayContaining([expect.objectContaining({ type: nested ? "toolCall" : "toolResult", toolCallId })]) });
  store.dispose();
});

it("keeps extension notifications distinct from assistant replies when the live message is reloaded", () => {
  const { store, sessionId, frames } = create();
  const extension: ConversationMessageItem = { ...item("extension", "assistant", "扩展已准备"), role: "extension" };
  store.hydrate({ items: [], headCursor: "h" as never, hasMoreBefore: false });
  store.applyEvent({ ...started(sessionId, "extension"), role: "extension" }, 1);
  store.applyEvent({ kind: "conversation.message.completed", sessionId, turnId: "turn", messageId: "extension", item: extension }, 2);
  frames.flush();
  expect(store.getSnapshot().rows).toMatchObject([{ type: "extension", text: "扩展已准备" }]);
  expect(store.getSnapshot().state.openTurnItems).toEqual({});
  store.hydrate({ items: [extension], headCursor: "h2" as never, hasMoreBefore: false });
  expect(store.getSnapshot().rows).toMatchObject([{ type: "extension", text: "扩展已准备" }]);
  store.dispose();
});

it("keeps a preserved advisor note in place without restarting an interrupted turn", () => {
  const { store, sessionId, frames } = create();
  const reply = item("reply", "assistant", "First attempt");
  const advice: ConversationMessageItem = {
    kind: "message", role: "advisor", itemId: "note", parentId: "reply", createdAt: "later",
    content: [{ type: "text", text: "Review the order.", severity: "concern" }],
  };
  store.hydrate({ items: [], headCursor: "h" as never, hasMoreBefore: false });
  store.applyEvent({ kind: "conversation.message.completed", sessionId, turnId: "turn", messageId: "reply", item: reply });
  store.applyEvent({ kind: "conversation.turn.aborted", sessionId, turnId: "turn" });
  store.applyEvent({ ...started(sessionId, "note"), role: "advisor" });
  store.applyEvent({ kind: "conversation.message.completed", sessionId, turnId: "turn", messageId: "note", item: advice });
  frames.flush();
  const snapshot = store.getSnapshot();
  expect(snapshot.rows.map(row => row.type)).toEqual(["assistant", "advisor"]);
  expect(snapshot.state.lastTurnInterrupted).toBe(true);
  expect(subagentTurnRunning(snapshot.state)).toBe(false);
  store.hydrate({ items: [reply, advice], headCursor: "h2" as never, hasMoreBefore: false });
  expect(store.getSnapshot().rows).toMatchObject([{ itemId: "reply" }, { itemId: "note", notes: advice.content }]);
});

it("keeps intermediate replies as prose through streaming, completion and history reload without duplicating them", () => {
  const { store, sessionId, frames } = create();
  store.hydrate({ items: [], headCursor: "h" as never, hasMoreBefore: false });
  store.applyEvent(started(sessionId, "reply-owner"), 1);
  const start: ConversationRuntimeEvent = { kind: "conversation.tool.started", sessionId, turnId: "turn", messageId: "reply-owner", toolCallId: "out", toolName: "write", arguments: { path: "out://", content: "中途回复" }, presentation: "reply", startedAt: "now" };
  store.applyEvent(start, 2);
  store.applyEvent({ kind: "conversation.tool.updated", sessionId, turnId: "turn", toolCallId: "out", updateMode: "replace", output: "中途回复", presentation: "reply" }, 3);
  store.applyEvent(start, 4); frames.flush();
  const prose = () => store.getSnapshot().rows.flatMap(row => row.type === "assistant" ? row.segments.filter(segment => segment.type === "text").map(segment => segment.text) : []);
  expect(prose()).toEqual(["中途回复"]);
  const finished: ConversationMessageItem = { kind: "message", itemId: "reply-owner", parentId: null, createdAt: "now", role: "assistant", content: [
    { type: "toolCall", toolCallId: "out", toolName: "write", presentation: "reply", arguments: { path: "out://", content: "中途回复" } },
    { type: "text", text: "继续处理" },
    { type: "toolCall", toolCallId: "shell", toolName: "bash" },
    { type: "toolResult", toolCallId: "shell", isError: false, data: { replies: ["Shell 中途回复"] } },
  ] };
  store.applyEvent({ kind: "conversation.message.completed", sessionId, turnId: "turn", messageId: "reply-owner", item: finished }, 5); frames.flush();
  expect(prose()).toEqual(["中途回复", "继续处理", "Shell 中途回复"]);
  store.hydrate({ items: [finished], headCursor: "history" as never, hasMoreBefore: false });
  expect(prose()).toEqual(["中途回复", "继续处理", "Shell 中途回复"]);
});

it.each([
  ["running", "completed", "succeeded"],
  ["unknown", "failed", "failed"],
  ["running", "cancelled", "aborted"],
  ["unknown", "cancelled", "aborted"],
])("settles a hydrated %s background tool as %s after its turn closes", (initial, final, status) => {
  const { store, sessionId, frames } = create();
  const call = { type: "toolCall" as const, toolCallId: "background", toolName: "bash" };
  const placeholder = { type: "toolResult" as const, toolCallId: call.toolCallId, isError: false, output: "started", data: { async: { state: initial, jobId: "job" } } };
  const owner: ConversationMessageItem = { ...item("owner", "assistant", ""), content: [call, placeholder] };
  store.hydrate({ items: [owner], headCursor: "head" as never, hasMoreBefore: false });
  const target = { sessionId, turnId: "old-turn", toolCallId: call.toolCallId };
  store.applyEvent({ kind: "conversation.tool.updated", ...target, output: "build progress", updateMode: "replace" }, 1);
  frames.flush();
  expect(store.getSnapshot().state.liveTools[toolOwnerKey("owner", "background")]?.output).toBe("build progress");
  store.applyEvent({ kind: "conversation.turn.completed", sessionId, turnId: "old-turn" }, 2);
  const result = { type: "toolResult" as const, toolCallId: call.toolCallId, isError: final === "failed",
    ...(final === "cancelled" ? {} : { output: "final output" }), data: { async: { state: final, jobId: "job" } } };
  const completion = { kind: "conversation.tool.completed" as const, ...target, result, completedAt: "later" };
  store.applyEvent(completion, 3);
  frames.flush();
  expect(store.getSnapshot().state.liveTools).toEqual({});
  store.applyEvent(completion, 4);
  store.settleOpenTurns();
  frames.flush();
  const expected = { ...result, output: result.output ?? "build progress" };
  expect(store.getSnapshot().state.items).toEqual([{ ...owner, content: [call, expected] }]);
  expect(store.getSnapshot().rows).toMatchObject([{ segments: [{ tools: [{ status, result: expected }] }] }]);
  store.dispose();
});

it("keeps the last persisted output when a background job finishes without another update", () => {
  const { store, sessionId, frames } = create();
  const call = { type: "toolCall" as const, toolCallId: "build", toolName: "bash" };
  const placeholder = { type: "toolResult" as const, toolCallId: call.toolCallId, isError: false,
    output: "build log", truncated: true, data: { async: { state: "running", jobId: "job" } } };
  const owner = { ...item("owner", "assistant", ""), content: [call, placeholder] };
  store.hydrate({ items: [owner], headCursor: "head" as never, hasMoreBefore: false });
  store.applyEvent({ kind: "conversation.tool.completed", sessionId, turnId: "turn", toolCallId: call.toolCallId, completedAt: "later",
    result: { type: "toolResult", toolCallId: call.toolCallId, isError: false, data: { async: { state: "cancelled", jobId: "job" } } } });
  frames.flush();
  expect(store.getSnapshot().rows).toMatchObject([{ segments: [{ tools: [
    { status: "aborted", result: { output: "build log", truncated: true } },
  ] }] }]);
  store.dispose();
});

it("settles only the matching background job when history reuses a call ID", () => {
  const { store, sessionId, frames } = create();
  const call = { type: "toolCall" as const, toolCallId: "reused", toolName: "bash" };
  const owner = (jobId: string) => ({ ...item(jobId, "assistant", ""), content: [call,
    { type: "toolResult" as const, toolCallId: call.toolCallId, isError: false, data: { async: { state: "unknown", jobId } } },
  ] });
  const older = owner("older"), newer = owner("newer");
  store.hydrate({ items: [older, newer], headCursor: "head" as never, hasMoreBefore: false });
  store.applyEvent({ kind: "conversation.tool.updated", sessionId, turnId: "turn", toolCallId: call.toolCallId,
    updateMode: "replace", output: "unattributed progress" });
  frames.flush();
  expect(store.getSnapshot().state.liveTools).toEqual({});
  const result = { type: "toolResult" as const, toolCallId: call.toolCallId, isError: false, output: "new output",
    data: { async: { state: "completed", jobId: "newer" } } };
  const completion = { kind: "conversation.tool.completed" as const, sessionId, turnId: "turn", toolCallId: call.toolCallId, completedAt: "later", result };
  store.applyEvent(completion);
  store.applyEvent(completion);
  frames.flush();
  expect(store.getSnapshot().state.items).toEqual([older, { ...newer, content: [call, result] }]);
  expect(store.getSnapshot().state.liveTools).toEqual({});
  store.dispose();
});

it.each(["before", "after"])("charges the final background output to history when it arrives %s turn completion", timing => {
  const frames = scheduler(), sessionId = "session" as SessionId;
  const store = new ConversationStore({ target: { sessionId }, identity: { sessionId }, generation: 1, scheduler: frames.frame, maxBytes: 8192 });
  const call = { type: "toolCall" as const, toolCallId: "job", toolName: "bash" };
  const running = { type: "toolResult" as const, toolCallId: call.toolCallId, isError: false, output: "started", data: { async: { state: "running" } } };
  const owner: ConversationMessageItem = { ...item("owner", "assistant", ""), content: [call, running] };
  store.hydrate({ items: [item("older", "user", "x".repeat(2500)), owner], headCursor: "head" as never, hasMoreBefore: false });
  const target = { sessionId, turnId: "turn", toolCallId: call.toolCallId };
  store.applyEvent({ kind: "conversation.tool.started", ...target, messageId: owner.itemId, toolName: call.toolName, startedAt: "now" });
  store.applyEvent({ kind: "conversation.tool.completed", ...target, completedAt: "now", result: running });
  const endTurn = () => store.applyEvent({ kind: "conversation.turn.completed", sessionId, turnId: target.turnId });
  if (timing === "after") endTurn();
  const result = { ...running, output: "y".repeat(2400), data: { async: { state: "completed" } } };
  store.applyEvent({ kind: "conversation.tool.completed", ...target, completedAt: "later", result });
  if (timing === "before") endTurn();
  frames.flush();
  const { state } = store.getSnapshot();
  expect(state.items).toEqual([{ ...owner, content: [call, result] }]);
  expect(state.hasMoreBefore).toBe(true);
  expect(state.liveTools).toEqual({});
  store.dispose();
});

it("releases a late result for a paged-out owner while a newer turn is active", () => {
  const frames = scheduler(), sessionId = "session" as SessionId;
  const store = new ConversationStore({ target: { sessionId }, identity: { sessionId }, generation: 1, scheduler: frames.frame, maxRows: 1 });
  const call = { type: "toolCall" as const, toolCallId: "job", toolName: "bash" };
  const owner = { ...item("owner", "assistant", ""), content: [call] };
  const target = { sessionId, turnId: "first", toolCallId: call.toolCallId };
  store.hydrate({ items: [owner], headCursor: "head" as never, hasMoreBefore: false });
  store.applyEvent({ kind: "conversation.tool.started", ...target, messageId: owner.itemId, toolName: call.toolName, startedAt: "now" });
  const result = { type: "toolResult" as const, toolCallId: call.toolCallId, isError: false, data: { async: { state: "running" } } };
  store.applyEvent({ kind: "conversation.tool.completed", ...target, result, completedAt: "now" });
  store.applyEvent({ kind: "conversation.turn.completed", sessionId, turnId: target.turnId });
  const latest = item("latest", "assistant", "working");
  store.applyEvent({ kind: "conversation.message.completed", sessionId, turnId: "next", messageId: latest.itemId, item: latest });
  frames.flush();
  expect(store.getSnapshot().state.liveTools[toolOwnerKey("owner", "job")]?.status).toBe("running");
  store.applyEvent({ kind: "conversation.tool.completed", ...target, completedAt: "later", result: { ...result, data: { async: { state: "completed" } } } });
  frames.flush();
  const { state } = store.getSnapshot();
  expect(state.items).toEqual([latest]);
  expect(state.openTurnItems).toEqual({ latest: "next" });
  expect(state.liveTools).toEqual({});
  store.dispose();
});

describe("ConversationStore", () => {
  it.each(["text", "thinking"] as const)("replaces the %s hold-back prefix, including buffered chunks and empty snapshots", blockType => {
    const { store, sessionId, frames } = create();
    store.applyEvent(started(sessionId, "stream"));
    const send = (text: string, updateMode: "append" | "replace" = "append") => store.applyEvent({
      kind: "conversation.message.delta", sessionId, turnId: "turn", messageId: "stream", blockId: blockType, blockType, delta: text, updateMode,
    } as ConversationRuntimeEvent);
    send("settled prefix"); frames.flush();
    send(" pending suffix");
    send("masked $$SEC1$$", "replace"); send(" done"); frames.flush();
    expect(store.getSnapshot().state.liveMessages.stream?.blocks).toEqual([{ blockId: blockType, blockType, text: "masked $$SEC1$$ done" }]);
    send("", "replace"); frames.flush();
    expect(store.getSnapshot().state.liveMessages.stream?.blocks[0]?.text).toBe("");
    store.dispose();
  });

  it("allows a terminal replacement to recover a capped UTF-8 block before completing with authoritative text", () => {
    const { store, sessionId, frames } = create();
    store.applyEvent(started(sessionId, "stream"));
    store.applyEvent(delta(sessionId, "stream", "文".repeat(100_000))); frames.flush();
    expect(store.getSnapshot().state.liveMessages.stream?.blocks[0]?.truncated).toBe(true);
    store.applyEvent({ ...delta(sessionId, "stream", "short snapshot"), updateMode: "replace" } as ConversationRuntimeEvent);
    store.applyEvent(delta(sessionId, "stream", " tail")); frames.flush();
    expect(store.getSnapshot().state.liveMessages.stream?.blocks[0]).toEqual({ blockId: "text", blockType: "text", text: "short snapshot tail" });
    store.applyEvent({ kind: "conversation.message.completed", sessionId, turnId: "turn", messageId: "stream", item: item("stream", "assistant", "final masked text") }); frames.flush();
    expect(store.getSnapshot().rows).toMatchObject([{ type: "assistant", segments: [{ type: "text", text: "final masked text" }] }]);
    expect(store.getSnapshot().state.liveMessages).toEqual({});
    store.dispose();
  });

  it("keeps concurrent numeric call ids in invocation order and ignores stale completion or duplicate starts", () => {
    const { store, sessionId, frames } = create();
    store.applyEvent(started(sessionId, "parallel"));
    const startTool = (toolCallId: string, parentToolCallId?: string) => store.applyEvent({ kind: "conversation.tool.started", sessionId, turnId: "turn", messageId: "parallel", toolCallId, toolName: "bash", startedAt: "now", ...(parentToolCallId ? { parentToolCallId } : {}) });
    const tools = () => store.getSnapshot().rows.flatMap(row => row.type === "assistant" ? row.segments.flatMap(segment => segment.type === "batch" ? segment.tools : []) : []);
    startTool("12"); startTool("2"); startTool("9", "12"); frames.flush();
    expect(tools().map(tool => [tool.toolCallId, tool.status])).toEqual([["12", "running"], ["2", "running"], ["9", "running"]]);
    const complete = (toolCallId: string, turnId = "turn") => store.applyEvent({ kind: "conversation.tool.completed", sessionId, turnId, toolCallId, completedAt: "now", result: { type: "toolResult", toolCallId, isError: false, output: toolCallId } });
    complete("9"); startTool("9", "12"); complete("12", "stale-turn"); frames.flush();
    expect(tools().map(tool => [tool.toolCallId, tool.status])).toEqual([["12", "running"], ["2", "running"], ["9", "succeeded"]]);
    store.applyEvent({ kind: "conversation.message.completed", sessionId, turnId: "turn", messageId: "parallel", item: { ...item("parallel", "assistant", ""), content: [{ type: "toolCall", toolCallId: "12", toolName: "bash" }, { type: "toolCall", toolCallId: "2", toolName: "bash" }] } });
    complete("2"); complete("12"); store.applyEvent({ kind: "conversation.turn.completed", sessionId, turnId: "turn" }); frames.flush();
    expect(tools().map(tool => tool.toolCallId)).toEqual(["12", "2", "9"]);
    expect(tools()[2]).toMatchObject({ parentToolCallId: "12", status: "succeeded" });
    store.dispose();
  });

  it("hydrates, prepends without duplicates, and preserves oldest-to-newest order", () => {
    const { store } = create();
    store.hydrate({ items: [item("b", "assistant", "B")], olderCursor: "older" as never, headCursor: "head" as never, hasMoreBefore: true });
    store.prepend({ items: [item("a", "user", "A"), item("b", "assistant", "duplicate")], headCursor: "head" as never, hasMoreBefore: false });
    expect(store.getSnapshot().state.items.map((entry) => entry.itemId)).toEqual(["a", "b"]);
    expect(store.getSnapshot().rows.map((row) => row.type)).toEqual(["user", "assistant"]);
  });

  it("converges a live message by exact message id and leaves unrelated row identities stable", () => {
    const { store, sessionId, frames } = create(); const settled = item("settled", "user", "hello");
    store.hydrate({ items: [settled], headCursor: "head" as never, hasMoreBefore: false }); const first = store.getSnapshot().rows[0];
    store.applyEvent(started(sessionId, "live"), 1); store.applyEvent(delta(sessionId, "live", "answer"), 2); frames.flush();
    expect(store.getSnapshot().rows[0]).toBe(first); expect(store.getSnapshot().state.liveMessages.live?.blocks[0]?.text).toBe("answer");
    store.applyEvent({ kind: "conversation.message.completed", sessionId, turnId: "turn", messageId: "live", item: item("live", "assistant", "answer") }, 3); frames.flush();
    expect(store.getSnapshot().state.liveMessages.live).toBeUndefined(); expect(store.getSnapshot().state.items.at(-1)?.itemId).toBe("live");
  });

  it("marks an aborted live row, settles its tools, and drops them when the next turn opens", () => {
    const { store, sessionId, frames } = create(); store.hydrate({ items: [], headCursor: "h" as never, hasMoreBefore: false });
    store.applyEvent(started(sessionId, "live"), 1);
    store.applyEvent({ kind: "conversation.tool.started", sessionId, turnId: "turn", messageId: "live", toolCallId: "tool", toolName: "bash", startedAt: "now" }, 2);
    store.applyEvent({ kind: "conversation.turn.aborted", sessionId, turnId: "turn" }, 3); frames.flush();
    expect(store.getSnapshot().rows[0]).toMatchObject({ type: "assistant", status: "aborted" });
    // The aborted row stays on screen until the next turn opens, so its tools
    // stay addressable there with a terminal status instead of vanishing.
    expect(store.getSnapshot().state.liveTools[toolOwnerKey("live", "tool")]).toMatchObject({ toolCallId: "tool", status: "aborted" });
    store.applyEvent(started(sessionId, "next", "turn-2"), 4); frames.flush();
    expect(store.getSnapshot().state.liveTools).toEqual({});
  });

  it("folds results settled before an abort into their persisted owner", () => {
    const { store, sessionId, frames } = create(); store.hydrate({ items: [], headCursor: "h" as never, hasMoreBefore: false });
    store.applyEvent(started(sessionId, "live"), 1);
    store.applyEvent({ kind: "conversation.tool.started", sessionId, turnId: "turn", messageId: "live", toolCallId: "tool", toolName: "bash", startedAt: "now" }, 2);
    store.applyEvent({ kind: "conversation.tool.completed", sessionId, turnId: "turn", toolCallId: "tool", result: { type: "toolResult", toolCallId: "tool", isError: false, output: "ok" }, completedAt: "now" }, 3);
    store.applyEvent({ kind: "conversation.message.completed", sessionId, turnId: "turn", messageId: "live", item: { kind: "message", itemId: "live", parentId: null, createdAt: "live", role: "assistant", content: [{ type: "toolCall", toolCallId: "tool", toolName: "bash" }] } }, 4);
    store.applyEvent({ kind: "conversation.turn.aborted", sessionId, turnId: "turn" }, 5); frames.flush();
    const persisted = store.getSnapshot().state.items.at(-1);
    expect(persisted?.kind === "message" && persisted.content.some((block) => block.type === "toolResult" && block.toolCallId === "tool")).toBe(true);
    expect(store.getSnapshot().state.liveTools).toEqual({});
  });

  it("keeps each Bash result visible when a later model response reuses its call ID", () => {
    const { store, sessionId, frames } = create();
    store.hydrate({ items: [], headCursor: "head" as never, hasMoreBefore: false });
    const turn = { sessionId, turnId: "turn" };
    const toolName = "bash";
    const args = { command: "cd" };
    const completeMessage = (messageId: string, toolCallId: string) => store.applyEvent({
      ...turn, kind: "conversation.message.completed", messageId,
      item: { ...item(messageId, "assistant", ""), content: [{ type: "toolCall", toolCallId, toolName, arguments: args }] },
    });
    const startTool = (messageId: string, toolCallId: string) => store.applyEvent({
      ...turn, kind: "conversation.tool.started", messageId, toolCallId, toolName, arguments: args, startedAt: "now",
    });
    const completeTool = (toolCallId: string, output: string) => store.applyEvent({
      ...turn, kind: "conversation.tool.completed", toolCallId, completedAt: "now",
      result: { type: "toolResult", toolCallId, toolName, output, isError: false },
    });
    store.applyEvent(started(sessionId, "first"));
    completeMessage("first", "call");
    startTool("first", "call");
    completeTool("call", "first result");
    frames.flush();

    store.applyEvent(started(sessionId, "second"));
    startTool("second", "call"); // Provisional ID reported while the model streams.
    startTool("second", "discarded"); // A streamed call omitted from the final message.
    completeMessage("second", "call_dup1");
    startTool("second", "call_dup1");
    frames.flush();

    const tools = () => store.getSnapshot().rows.flatMap(row => row.type === "assistant"
      ? row.segments.flatMap(segment => segment.type === "batch" ? segment.tools : []) : []);
    expect(tools()).toMatchObject([
      { toolCallId: "call", status: "succeeded", result: { output: "first result" } },
      { toolCallId: "call_dup1", status: "running" },
    ]);
    completeTool("call_dup1", "second result");
    frames.flush();
    expect(tools()).toMatchObject([
      { toolCallId: "call", status: "succeeded", result: { output: "first result" } },
      { toolCallId: "call_dup1", status: "succeeded", result: { output: "second result" } },
    ]);
    expect(store.getSnapshot().rows.at(-1)).toMatchObject({ turnOpen: true });
    store.dispose();
  });

  it("latches an aborted turn even when message.completed already settled its row", () => {
    // The order the Runtime delivers: `message.completed` folds the live row
    // into a persisted item whose status degrades to `completed` (only an error
    // payload keeps `error`), then `turn.aborted` arrives with no live row left
    // to mark. Without a turn-level latch a manual stop leaves the tail reading
    // as finished, so nothing offers to continue it.
    const { store, sessionId, frames } = create(); store.hydrate({ items: [], headCursor: "h" as never, hasMoreBefore: false });
    store.applyEvent(started(sessionId, "live"), 1);
    store.applyEvent(delta(sessionId, "live", "half an answer"), 2);
    store.applyEvent({ kind: "conversation.message.completed", sessionId, turnId: "turn", messageId: "live", item: item("live", "assistant", "half an answer") }, 3);
    store.applyEvent({ kind: "conversation.turn.aborted", sessionId, turnId: "turn" }, 4); frames.flush();
    expect(store.getSnapshot().rows.at(-1)).toMatchObject({ type: "assistant", status: "completed" });
    expect(store.getSnapshot().state.lastTurnInterrupted).toBe(true);
    store.applyEvent(started(sessionId, "next", "turn-2"), 5); frames.flush();
    expect(store.getSnapshot().state.lastTurnInterrupted).toBe(false);
  });

  it("reads the tail as interrupted only when it stopped without a final report", () => {
    const completed = create("completed"); completed.store.hydrate({ items: [], headCursor: "h" as never, hasMoreBefore: false });
    completed.store.applyEvent(started(completed.sessionId, "live"), 1);
    completed.store.applyEvent({ kind: "conversation.message.completed", sessionId: completed.sessionId, turnId: "turn", messageId: "live", item: item("live", "assistant", "done") }, 2);
    completed.store.applyEvent({ kind: "conversation.turn.completed", sessionId: completed.sessionId, turnId: "turn" }, 3); completed.frames.flush();
    expect(tailInterrupted(completed.store.getSnapshot().rows)).toBe(false);

    const failed = create("failed"); failed.store.hydrate({ items: [], headCursor: "h" as never, hasMoreBefore: false });
    failed.store.applyEvent(started(failed.sessionId, "live"), 1);
    failed.store.applyEvent({ kind: "conversation.message.completed", sessionId: failed.sessionId, turnId: "turn", messageId: "live", item: item("live", "assistant", "half"), error: { message: "400 provider exploded" } }, 2);
    failed.frames.flush();
    expect(tailInterrupted(failed.store.getSnapshot().rows)).toBe(true);
    completed.store.dispose(); failed.store.dispose();
  });

  it("settles turns the Runtime never closed, so an errored run stops reading as live", () => {
    // A retryable provider error parks the logical turn (`agent_end{isTerminal:
    // false}`) and a user abort supersedes the continuation that would have closed
    // it: no `turn.completed` / `turn.aborted` ever arrives, and the leftover
    // `openTurnItems` / folded tools keep every run surface believing the session
    // is still streaming until the store is rebuilt by a session switch.
    const { store, sessionId, frames } = create(); store.hydrate({ items: [], headCursor: "h" as never, hasMoreBefore: false });
    store.applyEvent(started(sessionId, "live"), 1);
    store.applyEvent({ kind: "conversation.tool.started", sessionId, turnId: "turn", messageId: "live", toolCallId: "tool", toolName: "bash", startedAt: "now" }, 2);
    store.applyEvent({ kind: "conversation.tool.completed", sessionId, turnId: "turn", toolCallId: "tool", result: { type: "toolResult", toolCallId: "tool", isError: false, output: "ok" }, completedAt: "now" }, 3);
    store.applyEvent({ kind: "conversation.message.completed", sessionId, turnId: "turn", messageId: "live", item: { kind: "message", itemId: "live", parentId: null, createdAt: "live", role: "assistant", content: [{ type: "toolCall", toolCallId: "tool", toolName: "bash" }] }, error: { message: "400 provider exploded" } }, 4);
    frames.flush();
    const stuck = store.getSnapshot().state;
    expect(stuck.liveMessages).toEqual({});
    expect(Object.keys(stuck.openTurnItems)).toEqual(["live"]);
    expect(subagentTurnRunning(stuck)).toBe(true);
    expect(store.settleOpenTurns()).toBe(true);
    const settled = store.getSnapshot().state;
    expect(settled.openTurnItems).toEqual({});
    expect(settled.liveTools).toEqual({});
    expect(subagentTurnRunning(settled)).toBe(false);
    // The tool result still has to survive as history on its persisted owner.
    const persisted = settled.items.at(-1);
    expect(persisted?.kind === "message" && persisted.content.some((block) => block.type === "toolResult" && block.toolCallId === "tool")).toBe(true);
    expect(store.settleOpenTurns()).toBe(false);
  });

  it.each([
    { source: "manual", action: "soft" },
    { source: "manual", action: "shake" },
    { action: "compact" },
  ] as const)("closes the old turn on foreground manual compaction ($action) without a terminal event", start => {
    const { store, sessionId, frames } = create();
    const owner = { ...item("owner", "assistant", ""), content: [{ type: "toolCall" as const, toolCallId: "read", toolName: "read" }] };
    const turn = { sessionId, turnId: "old", messageId: owner.itemId };
    store.hydrate({ items: [], headCursor: "head" as never, hasMoreBefore: false });
    store.applyEvent({ kind: "conversation.message.completed", ...turn, item: owner });
    store.applyEvent({ kind: "conversation.tool.started", ...turn, toolCallId: "read", toolName: "read", startedAt: "now" });
    store.applyEvent({ kind: "conversation.tool.completed", ...turn, toolCallId: "read", completedAt: "later",
      result: { type: "toolResult", toolCallId: "read", isError: false, output: "kept" } });
    store.applyEvent({ kind: "conversation.compaction.started", sessionId, ...start });
    frames.flush();
    expect(subagentTurnRunning(store.getSnapshot().state)).toBe(false);
    expect(store.getSnapshot().rows).toMatchObject([
      { type: "assistant", segments: [{ tools: [{ status: "succeeded", result: { output: "kept" } }] }] },
      { type: "compacting", action: start.action },
    ]);
    store.applyEvent({ kind: "conversation.compaction.completed", sessionId, aborted: false });
    store.applyEvent(started(sessionId, "next", "next-turn"));
    expect(store.settleOpenTurns()).toBe(true);
    store.dispose();
  });

  it.each([
    { action: "context-full" },
    { action: "soft" },
    { source: "auto", action: "soft" },
    { source: "manual", action: "handoff", background: true },
  ] as const)("keeps a non-interrupting compaction in its active turn ($action)", start => {
    const { store, sessionId, frames } = create();
    store.hydrate({ items: [], headCursor: "head" as never, hasMoreBefore: false });
    store.applyEvent(started(sessionId, "live"), 1);
    store.applyEvent(delta(sessionId, "live", "Working on the task"), 2);
    store.applyEvent({ kind: "conversation.compaction.started", sessionId, ...start }, 3);
    store.applyEvent({ kind: "conversation.compaction.completed", sessionId, aborted: false }, 4);
    frames.flush();
    expect(store.settleOpenTurns()).toBe(false);
    expect(subagentTurnRunning(store.getSnapshot().state)).toBe(true);
    expect(store.getSnapshot().state.liveMessages.live?.aborted).toBe(false);
    store.dispose();
  });

  it.each(["completed", "aborted", "stop receipt"] as const)("keeps file changes across compaction until the turn settles (%s)", (ending) => {
    const { store, sessionId, frames } = create();
    const user = item("prompt", "user", "Edit two files");
    const turnId = "turn";
    store.hydrate({ items: [user], headCursor: "head" as never, hasMoreBefore: false });
    const edit = (id: string, paths: readonly string[], owner = turnId) => {
      const edited: ConversationMessageItem = {
        ...item(id, "assistant", ""),
        content: paths.flatMap((path, index) => {
          const toolCallId = `${id}-${index}`;
          return [
            { type: "toolCall", toolCallId, toolName: "edit", arguments: { path } },
            { type: "toolResult", toolCallId, isError: false, data: { path, diff: "-1|before\n+1|after" } },
          ] as const;
        }),
      };
      store.applyEvent({ kind: "conversation.message.completed", sessionId, turnId: owner, messageId: id, item: edited });
      frames.flush();
    };
    const rows = () => store.getSnapshot().rows;
    const hud = () => sessionTaskProgress(rows()).files.map(({ path, add, del }) => [path, add, del]);
    const cards = () => turnChangeBinds(rows()).filter((bind) => bind !== undefined);

    edit("before", ["a.ts"]);
    store.applyEvent({ kind: "conversation.compaction.started", sessionId, action: "context-full" });
    frames.flush();
    expect(hud()).toEqual([["a.ts", 1, 1]]);
    expect(cards()).toEqual([]);
    store.applyEvent({
      kind: "conversation.compaction.completed", sessionId, aborted: false,
      item: { kind: "compaction", itemId: "compact", parentId: "before", createdAt: "later", summary: "Compacted" },
    });
    frames.flush();
    expect(store.settleOpenTurns()).toBe(false);
    expect(cards()).toEqual([]);

    edit("after", ["a.ts", "b.ts"]);
    expect(hud()).toEqual([["a.ts", 2, 2], ["b.ts", 1, 1]]);
    expect(cards()).toEqual([]);

    if (ending === "stop receipt") {
      expect(store.settleOpenTurns(turnId)).toBe(true);
    } else {
      store.applyEvent({ kind: ending === "completed" ? "conversation.turn.completed" : "conversation.turn.aborted", sessionId, turnId });
      frames.flush();
    }
    expect(cards()).toHaveLength(1);
    const card = cards()[0]!;
    expect(card.files).toEqual(sessionChangeScope(rows(), card.turnId).files);
    expect(card.files.map(({ path, add, del }) => [path, add, del])).toEqual(hud());

    edit("new-turn", ["c.ts"], "turn-2");
    expect(store.settleOpenTurns(turnId)).toBe(false);
    expect(hud()).toEqual([["c.ts", 1, 1]]);
    const earlier = cards()[0]!;
    expect(earlier.files).toEqual(card.files);
    expect(sessionChangeScope(rows(), earlier.turnId).files).toEqual(card.files);
    store.dispose();
  });

  it("reconstructs changes across compaction in history without live turn IDs", () => {
    const { store } = create();
    const edit = (id: string, path: string): ConversationMessageItem => ({
      ...item(id, "assistant", ""),
      content: [
        { type: "toolCall", toolCallId: id, toolName: "write", arguments: { path, content: "first line" } },
        { type: "toolResult", toolCallId: id, isError: false },
      ],
    });
    store.hydrate({
      headCursor: "head" as never,
      hasMoreBefore: false,
      items: [
        item("initial", "user", "Edit two files"),
        edit("before", "a.ts"),
        { kind: "compaction", itemId: "compact", parentId: "before", createdAt: "later", summary: "Compacted" },
        edit("after", "b.ts"),
        item("next", "user", "Edit another file"),
        edit("new-turn", "c.ts"),
      ],
    });
    const { rows } = store.getSnapshot();
    const cards = turnChangeBinds(rows).filter((bind) => bind !== undefined);
    expect(cards.map((card) => card.files.map((file) => file.path))).toEqual([["a.ts", "b.ts"], ["c.ts"]]);
    expect(sessionTaskProgress(rows).files.map((file) => file.path)).toEqual(["c.ts"]);
    store.dispose();
  });

  it("replays a finished turn before a later compaction without reviving working", () => {
    const { store, sessionId } = create();
    const message = item("finished", "assistant", "Done");
    const compaction = { kind: "compaction" as const, itemId: "compacted", parentId: message.itemId, createdAt: "later", summary: "Task complete" };
    store.hydrate({ items: [message, compaction], headCursor: "head" as never, hasMoreBefore: false }, [
      { streamSeq: 1, update: { kind: "conversation.message.completed", sessionId, turnId: "turn", messageId: message.itemId, item: message } },
      { streamSeq: 2, update: { kind: "conversation.turn.completed", sessionId, turnId: "turn" } },
      { streamSeq: 3, update: { kind: "conversation.compaction.started", sessionId, action: "context-full" } },
      { streamSeq: 4, update: { kind: "conversation.compaction.completed", sessionId, aborted: false, item: compaction } },
    ], 4);
    expect(subagentTurnRunning(store.getSnapshot().state)).toBe(false);
    expect(store.getSnapshot().rows[0]).toMatchObject({ type: "assistant", status: "completed" });
    expect(store.getSnapshot().state.lastTurnInterrupted).toBe(false);
    store.dispose();
  });

  it("exposes resync state immediately", () => {
    const { store } = create(); store.requireResync("gap");
    expect(store.getSnapshot().state).toMatchObject({ hydrateStatus: "resyncing", resyncRequired: true });
  });

  it("coalesces 1000 deltas into one full publish and zero metadata publishes", () => {
    const { store, sessionId, frames } = create(); store.hydrate({ items: [], headCursor: "h" as never, hasMoreBefore: false });
    store.applyEvent(started(sessionId, "live"), 1); frames.flush();
    let full = 0; let metadata = 0; store.subscribe(() => { full += 1; }); store.subscribeMetadata(() => { metadata += 1; });
    for (let index = 0; index < 1_000; index += 1) store.applyEvent(delta(sessionId, "live", "x"), index + 2);
    expect(frames.size).toBe(1); frames.flush(); expect(full).toBe(1); expect(metadata).toBe(0);
  });

  it("caps high-frequency streaming publishes at the configured cadence without rebuilding the store", () => {
    const { store, sessionId, frames } = create();
    store.hydrate({ items: [], headCursor: "h" as never, hasMoreBefore: false });
    store.applyEvent(started(sessionId, "live"), 1); frames.flush();
    let publishes = 0; store.subscribe(() => { publishes += 1; });
    for (let index = 0; index < 8; index += 1) {
      store.applyEvent(delta(sessionId, "live", "x"), index + 2);
      frames.flush(1000 / 120);
    }
    expect(publishes).toBeLessThanOrEqual(4);
    store.applyEvent({ kind: "conversation.message.completed", sessionId, turnId: "turn", messageId: "live", item: item("live", "assistant", "done") }, 10);
    frames.flush(1000 / 120);
    expect(store.getSnapshot().state.items.at(-1)?.itemId).toBe("live");
  });

  it("enforces every supported streaming cadence", () => {
    for (const cadence of [30, 60, 90, 120] as const) {
      const frames = scheduler();
      const sessionId = `cadence-${cadence}` as SessionId;
      const store = new ConversationStore({
        target: { sessionId },
        identity: { sessionId },
        generation: cadence,
        scheduler: frames.frame,
        streamingCadenceHz: () => cadence,
      });
      store.hydrate({ items: [], headCursor: "h" as never, hasMoreBefore: false });
      store.applyEvent(started(sessionId, "live"), 1);
      frames.flush();
      const publishedAt: number[] = [];
      store.subscribe(() => { publishedAt.push(frames.frame.now!()); });
      for (let index = 0; index < 120; index += 1) {
        store.applyEvent(delta(sessionId, "live", "x"), index + 2);
        frames.flush(1);
      }
      expect(publishedAt.length).toBeGreaterThan(0);
      for (let index = 1; index < publishedAt.length; index += 1) {
        expect(publishedAt[index]! - publishedAt[index - 1]! + 0.5).toBeGreaterThanOrEqual(1000 / cadence);
      }
      store.dispose();
    }
  });

  it("uses a changed cadence on the next queued stream publish", () => {
    const { store, frames } = create();
    let cadence: 30 | 60 | 90 | 120 = 30;
    const dynamic = new ConversationStore({ target: { sessionId: "dynamic" as SessionId }, identity: { sessionId: "dynamic" as SessionId }, generation: 2, scheduler: frames.frame, streamingCadenceHz: () => cadence });
    dynamic.hydrate({ items: [], headCursor: "h" as never, hasMoreBefore: false });
    dynamic.applyEvent(started("dynamic" as SessionId, "live"), 1); frames.flush();
    let publishes = 0; dynamic.subscribe(() => { publishes += 1; });
    dynamic.applyEvent(delta("dynamic" as SessionId, "live", "x"), 2); frames.flush(1000 / 120);
    expect(publishes).toBe(0);
    cadence = 120;
    frames.flush(1000 / 120);
    expect(publishes).toBe(1);
    dynamic.dispose(); store.dispose();
  });

  it("keeps the persisted prefix and transcript structure token stable across token frames", () => {
    const { store, sessionId, frames } = create();
    store.hydrate({ items: [item("settled", "user", "hello")], headCursor: "h" as never, hasMoreBefore: false });
    store.applyEvent(started(sessionId, "live"), 1); frames.flush();
    const startedSnapshot = store.getSnapshot();
    const token = timelineStructureToken(startedSnapshot.rows);
    const settledRow = startedSnapshot.rows[0];
    store.applyEvent(delta(sessionId, "live", "one"), 2); frames.flush();
    const firstDelta = store.getSnapshot();
    store.applyEvent(delta(sessionId, "live", " two"), 3); frames.flush();
    const secondDelta = store.getSnapshot();
    expect(firstDelta.rows).not.toBe(startedSnapshot.rows);
    expect(secondDelta.rows[0]).toBe(settledRow);
    expect(timelineStructureToken(firstDelta.rows)).toBe(token);
    expect(timelineStructureToken(secondDelta.rows)).toBe(token);
  });

  it("prunes cached rows after hydration and restore remove them from the active window", () => {
    const { store } = create();
    const cacheSize = () => (store as unknown as { rowCache: Map<string, unknown> }).rowCache.size;
    store.hydrate({ items: [item("a", "user", "a"), item("b", "assistant", "b")], headCursor: "h" as never, hasMoreBefore: false });
    expect(cacheSize()).toBe(2);
    store.hydrate({ items: [item("c", "user", "c")], headCursor: "h2" as never, hasMoreBefore: false });
    expect(cacheSize()).toBe(1);
    store.hydrate({ items: [item("a", "assistant", "a"), item("c", "user", "c")], headCursor: "h3" as never, hasMoreBefore: false });
    expect(store.restoreFromUser("c")).toBe(true);
    expect(cacheSize()).toBe(1);
    expect([...((store as unknown as { rowCache: Map<string, unknown> }).rowCache.keys())]).toEqual(["a"]);
  });

  it("cancels a queued frame and all notifications on dispose", () => {
    const { store, sessionId, frames } = create(); let notified = 0; store.subscribe(() => { notified += 1; });
    store.applyEvent(started(sessionId, "live"), 1); expect(frames.size).toBe(1); store.dispose(); expect(frames.size).toBe(0); frames.flush(); expect(notified).toBe(0);
  });

  it("isolates 64 child targets sharing one parent session", () => {
    const sessionId = "shared" as SessionId; const stores = Array.from({ length: 64 }, (_, index) => new ConversationStore({ target: { sessionId, agentId: `agent-${index}` }, identity: { sessionId }, generation: index }));
    const update = { ...started(sessionId, "only-17"), agentId: "agent-17" } as ConversationRuntimeEvent & { agentId: string };
    const accepted = stores.filter((store) => store.applyEvent(update, 1));
    expect(accepted).toHaveLength(1);
    for (const store of stores) store.dispose();
  });

  it("stops pagination when the bounded hot window cannot admit older rows", () => {
    const frames = scheduler(); const sessionId = "bounded" as SessionId;
    const store = new ConversationStore({ target: { sessionId }, identity: { sessionId }, generation: 1, maxRows: 2, scheduler: frames.frame });
    store.hydrate({ items: [item("b", "user", "b"), item("c", "assistant", "c")], olderCursor: "older" as never, headCursor: "h" as never, hasMoreBefore: true });
    store.prepend({ items: [item("a", "user", "a")], olderCursor: "older-2" as never, headCursor: "h" as never, hasMoreBefore: true });
    expect(store.getSnapshot().state.items.map((entry) => entry.itemId)).toEqual(["b", "c"]); expect(store.getSnapshot().state.hasMoreBefore).toBe(false);
    store.applyEvent({ kind: "conversation.message.completed", sessionId, turnId: "turn", messageId: "d", item: item("d", "assistant", "d") }, 1); frames.flush();
    expect(store.getSnapshot().state.items.map((entry) => entry.itemId)).toEqual(["c", "d"]);
    expect([...((store as unknown as { rowCache: Map<string, unknown> }).rowCache.keys())]).toEqual(["c", "d"]);
  });

  it("clips a large multibyte tool output without blocking the caller", () => {
    const { store, sessionId, frames } = create();
    store.hydrate({ items: [], headCursor: "head" as never, hasMoreBefore: false });
    store.applyEvent(started(sessionId, "live"), 1);
    store.applyEvent({ kind: "conversation.tool.started", sessionId, turnId: "turn", messageId: "live", toolCallId: "tool", toolName: "bash", startedAt: "now" }, 2);
    // A tool whose partial result is rewritten (progress bar, re-rendered table)
    // arrives as a full `replace` of up to TEXT_BLOCK_MAX_BYTES. On CJK text the
    // old loop-and-re-encode clip took ~14s per event and froze the renderer.
    const output = "国".repeat(90_000);
    const begun = performance.now();
    store.applyEvent({ kind: "conversation.tool.updated", sessionId, turnId: "turn", toolCallId: "tool", updateMode: "replace", output }, 3);
    const elapsed = performance.now() - begun;
    frames.flush();
    const tool = store.getSnapshot().state.liveTools[toolOwnerKey("live", "tool")]!;
    expect(tool.truncated).toBe(true);
    expect(tool.output!.length).toBeLessThan(output.length);
    expect(tool.output!.endsWith("国")).toBe(true);
    expect(elapsed).toBeLessThan(250);
  });

  it("keeps published tool output stable while Unicode appends cross the tail limit", () => {
    const { store, sessionId, frames } = create();
    const target = { sessionId, turnId: "turn", toolCallId: "tool" };
    store.applyEvent({ ...target, kind: "conversation.tool.started", messageId: "live", toolName: "bash", startedAt: "now" });
    const limit = 64 * 1024;
    const prefix = "a".repeat(limit - 3);
    store.applyEvent({ ...target, kind: "conversation.tool.updated", output: prefix, updateMode: "replace" });
    frames.flush();
    const first = store.getSnapshot().state.liveTools[toolOwnerKey("live", "tool")]!;
    let expected = prefix;
    for (const piece of ["中🚀", "日志".repeat(8000), "\ud83d", "\ude80", "\uFEFF", "b".repeat(limit - 4), "!", "🪐"]) {
      store.applyEvent({ ...target, kind: "conversation.tool.updated", output: piece, updateMode: "append" });
      expected = tailUtf8(expected + piece, limit).text;
      frames.flush();
      expect(store.getSnapshot().state.liveTools[toolOwnerKey("live", "tool")]?.output).toBe(expected);
    }
    expect(first.output).toBe(prefix);
    store.dispose();
  });

  it("prunes liveOrder when a turn completes, not only when a message completes", () => {
    const { store, sessionId, frames } = create();
    store.hydrate({ items: [], headCursor: "head" as never, hasMoreBefore: false });
    store.applyEvent(started(sessionId, "live"), 1);
    store.applyEvent(delta(sessionId, "live", "hi"), 2);
    frames.flush();
    expect(store.getSnapshot().state.liveOrder).toEqual(["live"]);
    store.applyEvent({ kind: "conversation.turn.completed", sessionId, turnId: "turn" }, 3);
    frames.flush();
    const state = store.getSnapshot().state;
    expect(state.liveMessages).toEqual({});
    expect(state.liveOrder).toEqual([]);
  });

  it("releases the published snapshots on dispose, not just the working buffers", () => {
    // Clearing `items`/`persistedRows` alone leaves a whole transcript window
    // reachable through the last published snapshot.
    const { store, sessionId, frames } = create();
    store.hydrate({ items: [item("a", "user", "A"), item("b", "assistant", "B")], headCursor: "head" as never, hasMoreBefore: false });
    store.applyEvent(started(sessionId, "live"), 1);
    store.applyEvent({ kind: "conversation.tool.started", sessionId, turnId: "turn", messageId: "live", toolCallId: "tool", toolName: "bash", startedAt: "now" }, 2);
    store.applyEvent(delta(sessionId, "live", "streaming"), 3);
    frames.flush();
    expect(store.getSnapshot().rows.length).toBeGreaterThan(0);
    store.dispose();
    const after = store.getSnapshot();
    expect(after.rows).toEqual([]);
    expect(after.state.items).toEqual([]);
    expect(after.state.liveMessages).toEqual({});
    expect(after.state.liveTools).toEqual({});
    expect(after.state.liveOrder).toEqual([]);
    expect(after.state.openTurnItems).toEqual({});
    // A read racing an unmount must still see a valid, identified conversation.
    expect(after.state.identity).toEqual({ sessionId });
    expect(store.getMetadataSnapshot()).toBe(after);
  });

  it("changes the structure token whenever the row count changes", () => {
    // ConvoTranscript memoises row-count-derived work on this token, so a row
    // count that moves without it would desynchronise itemKeys from rows.
    const { store, sessionId, frames } = create();
    store.hydrate({ items: [item("a", "user", "A")], headCursor: "head" as never, hasMoreBefore: false });
    frames.flush();
    let previous = store.getSnapshot();
    const mutations: Array<() => void> = [
      () => { store.applyEvent(started(sessionId, "live"), 1); },
      () => { store.applyEvent(delta(sessionId, "live", "text"), 2); },
      () => { store.applyEvent({ kind: "conversation.message.completed", sessionId, turnId: "turn", messageId: "live", item: item("live", "assistant", "text") }, 3); },
      () => { store.trackPending({ requestId: "req", text: "next", draft: "next", status: "pending" }); },
      () => { store.applyEvent({ kind: "conversation.compaction.started", sessionId, action: "compact" }, 4); },
    ];
    for (const mutate of mutations) {
      mutate(); frames.flush();
      const snapshot = store.getSnapshot();
      if (snapshot.rows.length !== previous.rows.length) {
        expect(timelineStructureToken(snapshot.rows)).not.toBe(timelineStructureToken(previous.rows));
      }
      previous = snapshot;
    }
  });

  it("reconciles an optimistic user row across hydrate and command-acceptance races", () => {
    const beforeHydrate = create();
    beforeHydrate.store.trackPending({ requestId: "early", text: "next", draft: "next", status: "pending" });
    expect(beforeHydrate.store.getSnapshot().state.pendingUsers).toHaveLength(1);
    beforeHydrate.store.hydrate({ items: [{ ...item("user-next", "user", "next"), clientSubmissionId: "early" }], headCursor: "head" as never, hasMoreBefore: false });
    expect(beforeHydrate.store.getSnapshot().state.pendingUsers).toEqual([]);
    expect(beforeHydrate.store.getSnapshot().rows).toHaveLength(1);

    const afterHydrate = create();
    afterHydrate.store.hydrate({ items: [item("known", "user", "old"), { ...item("user-next", "user", "next"), clientSubmissionId: "late" }], headCursor: "head" as never, hasMoreBefore: false });
    afterHydrate.store.trackPending({ requestId: "late", text: "next", draft: "next", status: "pending" });
    expect(afterHydrate.store.getSnapshot().state.pendingUsers).toEqual([]);
    expect(afterHydrate.store.getSnapshot().rows).toHaveLength(2);
  });

  it("ignores foreign and untagged user rows, then matches reverse-order completions by session and submission id", () => {
    const { store, sessionId, frames } = create();
    const doc = { nodes: [{ type: "text", value: "first" }] } as const;
    const pending = { requestId: "a", sessionId, text: "same", draft: "same", status: "pending" } as const;
    store.trackPending({ ...pending, doc });
    store.trackPending({ ...pending, requestId: "b" });
    store.trackPending({ ...pending, requestId: "elsewhere", sessionId: "different-session" });
    store.hydrate({ items: [item("legacy", "user", "same"), { ...item("foreign", "user", "same"), clientSubmissionId: "other-window" },
      { ...item("other-session", "user", "same"), clientSubmissionId: "elsewhere" },
      { ...item("second", "user", "same"), clientSubmissionId: "b" }], headCursor: "head" as never, hasMoreBefore: false });
    expect(store.getSnapshot().state.pendingUsers.map(row => row.requestId)).toEqual(["a", "elsewhere"]);
    store.applyEvent({ kind: "conversation.message.completed", sessionId, turnId: "turn", messageId: "first",
      item: { ...item("first", "user", "same"), clientSubmissionId: "a" } });
    frames.flush();
    expect(store.getSnapshot().state.pendingUsers.map(row => row.requestId)).toEqual(["elsewhere"]);
    expect(store.getSnapshot().state.userDisplays).toEqual({ first: doc });
    store.dispose();
  });

  it("keeps paged-out turn items out of the tail on hydrate replay and preserves chronological loadOlder", () => {
    const { store, sessionId } = create();
    const withTool = (id: string, createdAt: string, callId: string, output: string): ConversationMessageItem => ({
      kind: "message",
      itemId: id,
      parentId: null,
      createdAt,
      role: "assistant",
      content: [
        { type: "toolCall", toolCallId: callId, toolName: "Read" },
        { type: "toolResult", toolCallId: callId, toolName: "Read", output, isError: false },
      ],
    });
    const m0: ConversationMessageItem = { ...item("m-0", "user", "00:33 prompt"), createdAt: "2026-11-18T00:33:00.000Z" };
    const m1 = withTool("m-1", "2026-11-18T00:33:10.000Z", "call-1", "early output");
    const m2 = withTool("m-2", "2026-11-18T00:37:00.000Z", "call-2", "mid output");
    const m3: ConversationMessageItem = { ...item("m-3", "user", "00:49 steer"), parentId: "m-2", createdAt: "2026-11-18T00:49:00.000Z" };
    const m4 = withTool("m-4", "2026-11-18T00:50:00.000Z", "call-4", "late output");
    const m5: ConversationMessageItem = { ...item("m-5", "assistant", "00:51 post-page"), parentId: "m-4", createdAt: "2026-11-18T00:51:00.000Z" };
    const shell = (entry: ConversationMessageItem): ConversationMessageItem => ({
      ...entry,
      content: entry.content.filter((block) => block.type !== "toolResult"),
    });
    store.hydrate(
      { items: [m2, m3, m4], olderCursor: "cursor-m2" as never, headCursor: "cursor-m4" as never, hasMoreBefore: true },
      [
        { streamSeq: 1, update: { kind: "conversation.message.completed", sessionId, turnId: "turn-1", messageId: "m-0", item: m0 } },
        { streamSeq: 2, update: { kind: "conversation.message.completed", sessionId, turnId: "turn-1", messageId: "m-1", item: shell(m1) } },
        { streamSeq: 3, update: { kind: "conversation.tool.started", sessionId, turnId: "turn-1", messageId: "m-1", toolCallId: "call-1", toolName: "Read", startedAt: m1.createdAt } },
        { streamSeq: 4, update: { kind: "conversation.tool.completed", sessionId, turnId: "turn-1", toolCallId: "call-1", completedAt: m1.createdAt, result: { type: "toolResult", toolCallId: "call-1", toolName: "Read", output: "early output", isError: false } } },
        { streamSeq: 5, update: { kind: "conversation.message.completed", sessionId, turnId: "turn-1", messageId: "m-2", item: shell(m2) } },
        { streamSeq: 6, update: { kind: "conversation.message.completed", sessionId, turnId: "turn-1", messageId: "m-3", item: m3 } },
        { streamSeq: 7, update: { kind: "conversation.message.completed", sessionId, turnId: "turn-1", messageId: "m-4", item: shell(m4) } },
        { streamSeq: 8, update: { kind: "conversation.message.completed", sessionId, turnId: "turn-1", messageId: "m-5", item: m5 } },
      ],
      8,
    );
    const afterHydrate = store.getSnapshot().state;
    expect(afterHydrate.items.map((entry) => entry.itemId)).toEqual(["m-2", "m-3", "m-4", "m-5"]);
    expect(afterHydrate.items[0]).toBe(m2);
    expect(afterHydrate.items[2]).toBe(m4);
    expect(Object.keys(afterHydrate.openTurnItems)).toEqual(["m-2", "m-3", "m-4", "m-5"]);
    expect(afterHydrate.liveTools[toolOwnerKey("m-1", "call-1")]).toBeUndefined();

    store.prepend({ items: [m0, m1], headCursor: "cursor-m4" as never, hasMoreBefore: false });
    expect(store.getSnapshot().state.items.map((entry) => entry.itemId)).toEqual(["m-0", "m-1", "m-2", "m-3", "m-4", "m-5"]);
    expect(store.getSnapshot().state.hasMoreBefore).toBe(false);
    store.dispose();
  });
});

it("never appends the first legacy delta to a background receipt or a metadata-only event", () => {
  const { store, sessionId, frames } = create();
  const id = { sessionId, turnId: "turn", toolCallId: "build" };
  const call = { type: "toolCall" as const, toolName: "bash", toolCallId: "build" };
  const result = { type: "toolResult" as const, toolCallId: "build", isError: false,
    output: "started", data: { async: { jobId: "job", state: "running" } } };
  store.applyEvent(started(sessionId, "owner"));
  store.applyEvent({ ...id, kind: "conversation.tool.started", messageId: "owner", toolName: "bash", startedAt: "start" });
  store.applyEvent({ ...id, kind: "conversation.tool.completed", completedAt: "now", result });
  store.applyEvent({ ...id, kind: "conversation.tool.updated", updateMode: "replace", changesOmitted: 1, waitingPhase: "fetch" });
  frames.flush();
  expect(store.getSnapshot().state.liveTools[toolOwnerKey("owner", "build")]?.output).toBeUndefined();
  expect(store.getSnapshot().rows[0]).toMatchObject({ segments: [{ tools: [{
    itemId: "owner", status: "running", result, startedAt: "start", workTape: { changesOmitted: 1, waitingPhase: "fetch" },
  }] }] });
  store.applyEvent({ kind: "conversation.message.completed", sessionId, turnId: "turn", messageId: "owner",
    item: { ...item("owner", "assistant", ""), content: [call] } });
  store.applyEvent({ kind: "conversation.turn.completed", sessionId, turnId: "turn" });
  store.applyEvent({ ...id, kind: "conversation.tool.updated", updateMode: "append", output: "progress" });
  frames.flush();
  expect(store.getSnapshot().rows[0]).toMatchObject({ segments: [{ tools: [{
    status: "running", output: "progress", startedAt: "start", workTape: { waitingPhase: "fetch" },
  }] }] });
  store.applyEvent({ ...id, kind: "conversation.tool.completed", completedAt: "later",
    result: { ...result, output: "", data: { async: { jobId: "job", state: "completed" } } } });
  frames.flush();
  expect(store.getSnapshot().state.liveTools).toEqual({});
  expect(store.getSnapshot().rows[0]).toMatchObject({ segments: [{ tools: [{ status: "succeeded", result: { output: "" } }] }] });
  store.dispose();
});

it("settles a foreground card before its owner arrives and keeps the result through folding", () => {
  const { store, sessionId, frames } = create();
  const id = { sessionId, turnId: "turn", toolCallId: "read" };
  const result = { type: "toolResult" as const, toolCallId: "read", output: "finished", isError: false };
  store.applyEvent(started(sessionId, "owner"));
  store.applyEvent({ ...id, kind: "conversation.tool.started", messageId: "owner", toolName: "read", startedAt: "start" });
  store.applyEvent({ ...id, kind: "conversation.tool.updated", updateMode: "append", waitingPhase: "reading" });
  store.applyEvent({ ...id, kind: "conversation.tool.completed", completedAt: "end", result });
  const check = () => {
    frames.flush();
    const row = store.getSnapshot().rows[0];
    const batch = row?.type === "assistant" && row.segments[0];
    const tool = batch && batch.type === "batch" ? batch.tools[0] : undefined;
    expect(tool).toMatchObject({ itemId: "owner", status: "succeeded", result });
    expect(tool?.workTape).toBeUndefined();
  };
  check();
  store.applyEvent({ kind: "conversation.message.completed", sessionId, turnId: "turn", messageId: "owner",
    item: { ...item("owner", "assistant", ""), content: [{ type: "toolCall", toolCallId: "read", toolName: "read" }] } });
  check();
  store.applyEvent({ kind: "conversation.turn.completed", sessionId, turnId: "turn" });
  check();
  expect(store.getSnapshot().state.liveTools).toEqual({});
  store.dispose();
});

it("keeps both the pending owner and its sibling with reused call and job ids while the next turn streams", () => {
  const { store, sessionId, frames } = create();
  const call = { type: "toolCall" as const, toolCallId: "same", toolName: "bash" };
  const running = { type: "toolResult" as const, toolCallId: "same", output: "started", isError: false, data: { async: { jobId: "job", state: "running" } } };
  const owner = (id: string) => ({ ...item(id, "assistant", ""), content: [call, running] });
  const target = (messageId: string) => ({ sessionId, turnId: "old", messageId, jobId: "job", toolCallId: "same" });
  store.hydrate({ items: [owner("A"), owner("B")], headCursor: "head" as never, hasMoreBefore: false });
  store.applyEvent(started(sessionId, "new", "new-turn"), 1);
  store.applyEvent(delta(sessionId, "new", "alpha", "new-turn"), 2);
  store.applyEvent({ ...target("B"), kind: "conversation.tool.updated", updateMode: "append", changesOmitted: 1 }, 3);
  store.applyEvent({ ...target("B"), kind: "conversation.tool.updated", updateMode: "replace", output: "B progress" }, 4);
  store.applyEvent({ ...target("A"), kind: "conversation.tool.updated", updateMode: "replace", output: "A progress" }, 5);
  frames.flush();
  const tools = store.getSnapshot().state.liveTools;
  expect(tools[toolOwnerKey("A", "same")]?.output).toBe("A progress");
  expect(tools[toolOwnerKey("B", "same")]?.output).toBe("B progress");
  store.applyEvent({ ...target("B"), kind: "conversation.tool.completed", completedAt: "now",
    result: { type: "toolResult", isError: false, toolCallId: "same", data: { async: { state: "completed", jobId: "job" } } } }, 6);
  store.applyEvent({ ...target("B"), kind: "conversation.tool.completed", completedAt: "late", result: running }, 7);
  store.applyEvent(delta(sessionId, "new", " beta", "new-turn"), 8);
  frames.flush();
  const { state, rows } = store.getSnapshot();
  expect(Object.keys(state.liveTools)).toEqual([toolOwnerKey("A", "same")]);
  expect(rows[0]).toMatchObject({ segments: [{ tools: [{ itemId: "A", status: "running", output: "A progress" }] }] });
  expect(rows[1]).toMatchObject({ segments: [{ tools: [{ itemId: "B", status: "succeeded", result: { output: "B progress" } }] }] });
  expect(rows[2]).toMatchObject({ segments: [{ text: "alpha beta" }] });
  store.dispose();
});

it.each([true, false])("streams only the generating tool without changing timeline structure (persisted=%s)", persisted => {
  const { sessionId, store, frames } = create();
  const ids = ["write", "bash"];
  const content = ids.map(toolName => ({ type: "toolCall" as const, toolName, toolCallId: toolName, arguments: {} }));
  const owner = { sessionId, turnId: "turn", messageId: "owner" };
  const start = { ...owner, kind: "conversation.tool.started" as const, startedAt: "now", arguments: {} };
  const update = { ...owner, kind: "conversation.tool.updated" as const, toolCallId: "write", updateMode: "append" as const };
  const items = [item("prior", "user", "hello"), ...(persisted ? [{ ...item("owner", "assistant", ""), content }] : [])];
  store.hydrate({ items, hasMoreBefore: false, headCursor: "h" as never });
  if (!persisted) store.applyEvent(started(sessionId, "owner"));
  for (const toolName of ids) store.applyEvent({ ...start, toolName, toolCallId: toolName });
  const read = () => {
    frames.flush();
    const { rows } = store.getSnapshot();
    const [write, bash] = rows.flatMap(row => row.type === "assistant"
      ? row.segments.flatMap(segment => segment.type === "batch" ? segment.tools : []) : []);
    return { token: timelineStructureToken(rows), prior: rows[0], write: write!, bash: bash! };
  };
  const first = read();
  for (let i = 0; i < 32; i++) {
    const argsPreview = { key: "content", text: "value " + i, targetPath: "src/config.ts" };
    store.applyEvent({ ...update, argsPreview });
    const next = read();
    expect(next.write.argsPreview).toEqual(argsPreview);
    expect(next.write.arguments).toEqual({});
    expect(next.write.output).toBeUndefined();
    expect(extractChanges(next.write)).toEqual([]);
    expect(normalizeToolEnvelope(next.write).argsComplete).toBe(false);
    expect(next.token).toBe(first.token);
    expect(next.prior).toBe(first.prior);
    expect(next.bash).toBe(first.bash);
  }
  store.applyEvent({ ...update, waitingPhase: "idle" });
  expect(read().write.argsPreview?.text).toBe("value 31");
  store.applyEvent({ ...update, argsPreview: null });
  expect(read().write.argsPreview).toBeUndefined();
  expect(read().token).toBe(first.token);
  store.applyEvent({ ...update, argsPreview: { key: "content", text: "unfinished" } });
  store.applyEvent({ ...update, output: "only execution text" });
  expect(read().write.output).toBe("only execution text");
  expect(read().write.argsPreview).toBeUndefined();
  store.applyEvent({ ...update, toolCallId: "bash", argsPreview: { key: "command", text: "echo partial" } });
  expect(read().bash.argsPreview?.text).toBe("echo partial");
  store.applyEvent({ ...start, toolCallId: "bash", toolName: "bash", arguments: { command: "echo final" }, argumentsVerbatim: true });
  const final = read().bash;
  expect(final.argsPreview).toBeUndefined();
  expect(final.arguments).toEqual({ command: "echo final" });
  expect(normalizeToolEnvelope(final).argsComplete).toBe(true);
  store.dispose();
});

it("settles a generating card without leaving preview text in aborted rows or completed results", () => {
  for (const abort of [false, true]) {
    const { sessionId, store, frames } = create();
    const owner = { sessionId, turnId: "turn", messageId: "m", toolCallId: "id" };
    store.applyEvent(started(sessionId, "m"));
    store.applyEvent({ ...owner, kind: "conversation.tool.started", toolName: "edit", arguments: {}, startedAt: "now" });
    store.applyEvent({ ...owner, kind: "conversation.tool.updated", updateMode: "append",
      argsPreview: { key: "input", text: "uncommitted patch" } });
    if (abort) store.applyEvent({ sessionId, turnId: "turn", kind: "conversation.turn.aborted" });
    else store.applyEvent({ ...owner, kind: "conversation.tool.completed", completedAt: "end",
      result: { type: "toolResult", isError: false, toolCallId: "id", output: "done" } });
    frames.flush();
    expect(JSON.stringify(store.getSnapshot())).not.toContain("uncommitted patch");
    expect(store.getSnapshot().state.liveTools[toolOwnerKey("m", "id")]?.status).toBe(abort ? "aborted" : "succeeded");
    store.dispose();
  }
});

it("clears Work Tape domains, retains new values and charges replay and local loss exactly once", () => {
  const { sessionId, store, frames } = create();
  const key = toolOwnerKey("m", "cmd");
  const of = () => { frames.flush(); return store.getSnapshot().state.liveTools[key]!; };
  const id = { sessionId, turnId: "turn", messageId: "m", toolCallId: "cmd" };
  const update = { ...id, kind: "conversation.tool.updated" as const, updateMode: "append" as const };
  store.applyEvent(started(sessionId, "m"), 1);
  store.applyEvent({ ...id, kind: "conversation.tool.started", startedAt: "now", toolName: "bash" }, 2);
  store.applyEvent({ ...update, waitingPhase: "wait", changesOmitted: 2 }, 3);
  expect(of().workTape).toEqual({ waitingPhase: "wait", changesOmitted: 2 });
  store.applyEvent({ ...update, workTapeCleared: ["eval"] }, 4);
  expect(of().workTape).toEqual({ changesOmitted: 2 });
  store.applyEvent({ ...update, workTapeCleared: ["changes"] }, 5);
  expect(of().workTape).toBeUndefined();
  const replace = { ...update, updateMode: "replace" as const, output: "x".repeat(256 * 1024),
    outputGap: { mode: "tail" as const, elidedHeadBytes: 1024 } };
  store.applyEvent(replace, 6);
  expect(of().outputGap?.elidedHeadBytes).toBe(193 * 1024);
  const next = { ...update, output: "中", waitingPhase: "new" };
  store.applyEvent(next, 7);
  expect(store.applyEvent(next, 7)).toBe(false);
  expect(of().outputGap?.elidedHeadBytes).toBe(193 * 1024 + 3);
  store.applyEvent({ ...update, updateMode: "replace", output: "reset" }, 8);
  const tool = of();
  expect(tool.outputGap).toBeUndefined();
  expect(tool.truncated).toBe(false);
  expect(tool.workTape).toEqual({ waitingPhase: "new" });
  store.dispose();
});

it.each([false, true])("keeps 96 KiB formal replies intact, replay=%s", replay => {
  const { sessionId, store, frames } = create();
  const id = { sessionId, turnId: "turn", messageId: "m", toolCallId: "answer" };
  const text = "HEAD" + "x".repeat(96 * 1024 - 4);
  const events: ConversationRuntimeEvent[] = [started(sessionId, "m"),
    { ...id, kind: "conversation.tool.started", toolName: "write", presentation: "reply", startedAt: "now" },
    { ...id, kind: "conversation.tool.updated", updateMode: "replace", output: text.slice(0, 32 * 1024) },
    { ...id, kind: "conversation.tool.updated", updateMode: "append", output: text.slice(32 * 1024) },
  ];
  if (replay) store.hydrate({ items: [], headCursor: "head" as never, hasMoreBefore: false },
    events.map((update, i) => ({ update, streamSeq: i + 1 })));
  else events.forEach((event, i) => store.applyEvent(event, i + 1));
  frames.flush();
  expect(store.getSnapshot().state.liveTools[toolOwnerKey("m", "answer")]?.output).toBe(text);
  store.dispose();
});
