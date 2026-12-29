import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import test from "node:test";
import {
  CONVERSATION_LIMITS, READ_BLOCK_MAX_ENCODED_BYTES, READ_BLOCK_MIN_ENCODED_BYTES,
  toolUpdateFrames, fitTranscriptFrame, matchesContentCursor, projectionAuthority, readBlockSlice, transcriptEncodedBytes,
  publicField, isPublicFieldReadable, projectToolResultCore, withoutToolPixels, locatePublicField,
  type ConversationItem, type ConversationContentBlock, type ConversationMessageItem, type SessionId,
} from "../src/index.js";

const authority = projectionAuthority("runtime", ["parent", "child", 1],
  text => createHash("sha256").update(text).digest("base64url"),
  text => createHmac("sha256", "test").update(text).digest("base64url"), (a, b) => a === b);
const frame = (items: readonly ConversationItem[], trimmed: boolean) => ({ items, ...(trimmed && { olderCursor: "before" }) });
const message = (content: ConversationContentBlock[], itemId = "answer"): ConversationMessageItem =>
  ({ kind: "message", itemId, parentId: null, role: "assistant", createdAt: "now", content });
const text = (value: string): ConversationContentBlock => ({ type: "text", text: value });
const sessionId = "parent" as SessionId;

test("completed frames fit multiple full-size text blocks, preserving scalar boundaries and every recovery target", () => {
  for (const count of [4, 6]) {
    const blocks = Array.from({ length: count }, (_, i) => text(String(i) + "😺".repeat(50 * 1024)));
    const event = fitTranscriptFrame([message(blocks)], items => ({
      kind: "conversation.message.completed", messageId: "answer", item: items[0] as ConversationMessageItem,
    }), authority)!;
    assert.ok(transcriptEncodedBytes(event) <= CONVERSATION_LIMITS.PAGE_MAX_BYTES);
    assert.equal(event.item.content.length, count);
    for (const [index, block] of event.item.content.entries()) {
      assert.ok(block.type === "text" && block.text.length > 1 && Buffer.from(block.text).toString() === block.text);
      const omission = block.omissions?.text;
      assert.ok(omission?.state === "deferred");
      assert.deepEqual(authority.resolve(omission.ref.ref, omission.ref.version), { itemId: "answer", blockIndex: index, part: "text" });
    }
  }
});

test("protects reply writes and returned replies before tool details, output, thinking or older turns", () => {
  const answer = "重要答复".repeat(18_000), auxiliary = "log".repeat(130_000);
  const item = message([
    { type: "toolCall", toolCallId: "reply", toolName: "write", presentation: "reply", arguments: { path: "out://reply", content: answer } },
    { type: "toolResult", toolCallId: "reply", isError: false, output: auxiliary, data: { replies: [answer], log: auxiliary } },
    { type: "thinking", text: auxiliary },
  ]);
  const result = fitTranscriptFrame([message([text("old")], "old"), { ...message([text("question")], "q"), role: "user" }, item], frame, authority)!;
  assert.equal(result.olderCursor, "before");
  assert.deepEqual(result.items.map(item => item.itemId), ["q", "answer"]);
  const [call, done, thinking] = (result.items[1] as ConversationMessageItem).content;
  assert.ok(call?.type === "toolCall" && done?.type === "toolResult");
  assert.equal((call.arguments as { content: string }).content, answer);
  assert.deepEqual((done.data as { replies: string[] }).replies, [answer]);
  assert.equal(done.omissions?.output?.state, "deferred");
  assert.equal(done.omissions?.data?.state, "deferred");
  assert.equal(thinking?.omissions?.thinking?.state, "deferred");
  assert.ok(transcriptEncodedBytes(result) <= CONVERSATION_LIMITS.PAGE_MAX_BYTES);
});

test("2,800 tool pairs continue the same item in order without advancing history", () => {
  const blocks: ConversationContentBlock[] = [];
  for (let i = 0; i < 2800; i++) {
    const toolCallId = "tool-" + i + "-" + "a".repeat(80);
    blocks.push({ type: "toolCall", toolName: "read", toolCallId, arguments: { path: "src/file" + i } },
      { type: "toolResult", toolCallId, isError: false, output: "ok" });
  }
  const original = message(blocks), joined: ConversationContentBlock[] = [];
  let pages = 0;
  do {
    const page = fitTranscriptFrame([original], frame, authority, joined.length)!;
    assert.ok(transcriptEncodedBytes(page) <= CONVERSATION_LIMITS.PAGE_MAX_BYTES);
    assert.equal(page.olderCursor, undefined);
    assert.equal(page.items.length, 1);
    const item = page.items[0] as ConversationMessageItem;
    assert.equal(item.itemId, original.itemId);
    assert.ok(item.content.length);
    joined.push(...item.content);
    pages++;
    if (!item.contentCursor) break;
    assert.equal(item.contentCursor.blockIndex, joined.length);
    assert.ok(matchesContentCursor(original, item.contentCursor, authority));
  } while (pages < 10);
  assert.ok(pages > 1);
  assert.deepEqual(joined, blocks);
});

test("encoded slices make scalar-safe progress through quotes, control characters, BOM and astral text", () => {
  const value = "\ufeff中文\n\\\"\u0000🧶".repeat(60_000);
  const bytes = Buffer.from(value);
  const ref = authority.reference({ itemId: "answer", blockIndex: 0, part: "text" }, value);
  for (const maxEncodedBytes of [READ_BLOCK_MIN_ENCODED_BYTES, READ_BLOCK_MAX_ENCODED_BYTES]) {
    let offset = 0;
    const chunks: string[] = [];
    for (;;) {
      const result = readBlockSlice(ref, bytes, { sessionId, ref: ref.ref, version: ref.version, maxEncodedBytes, offset })!;
      assert.ok(transcriptEncodedBytes(result) <= maxEncodedBytes);
      assert.equal(result.offset, offset);
      chunks.push(result.text);
      if (!result.nextOffset) break;
      assert.ok(result.nextOffset > offset);
      offset = result.nextOffset;
    }
    assert.ok(chunks.length > 1);
    assert.equal(chunks.join(""), value);
  }
  assert.equal(readBlockSlice(ref, bytes, { sessionId, ref: ref.ref, version: ref.version, offset: 1 }), undefined);
  const reset = readBlockSlice(ref, bytes, { sessionId, relocate: { itemId: "answer", blockIndex: 0, part: "text", previousVersion: "old" }, offset: 999 })!;
  assert.ok(reset.restartedFromZero);
  assert.equal(reset.offset, 0);
});

test("deferred plans keep only a bounded title and evidence of the structured body", () => {
  const title = "Review the branch", planContent = "# " + "p".repeat(250 * 1024);
  const inner = { title, planContent, planFilePath: "local://branch-plan.md" };
  const propose = { tool: "propose", mode: "execute", exitCode: 0, inner };
  for (const toolName of ["propose", "bash", "eval", "write"]) {
    const details = toolName === "propose" ? inner : toolName === "write" ? { xdev: propose } :
      { toolCommands: [propose, { ...propose, mode: "help" }, { ...propose, exitCode: 1 }] };
    const tool = projectToolResultCore({ toolCallId: "plan", toolName, details }, "plan");
    const result = fitTranscriptFrame([message([text("x".repeat(800 * 1024)), tool])], frame, authority)!;
    const block = (result.items[0] as ConversationMessageItem).content[1];
    assert.ok(block?.type === "toolResult" && block.omissions?.data?.state === "deferred");
    const shell = block.data as { title?: string; planSummary?: { title?: string; planFilePath?: string; hasPlanContent?: boolean } };
    if (toolName === "propose") assert.equal(shell.title, title);
    assert.equal(shell.planSummary?.title, title);
    assert.equal(shell.planSummary?.planFilePath, inner.planFilePath);
    assert.equal(shell.planSummary?.hasPlanContent, true);
    assert.ok(transcriptEncodedBytes(shell) < 1024);
    assert.ok(transcriptEncodedBytes(result) <= CONVERSATION_LIMITS.PAGE_MAX_BYTES);
    const { ref, version } = block.omissions.data.ref;
    assert.deepEqual(authority.resolve(ref, version), { itemId: "answer", toolCallId: "plan", part: "data" });
    assert.ok(publicField(tool, "data")!.includes(planContent));
  }
});

test("large same-turn prose retains PNG pixels, async identity, projection and confirmed changes", () => {
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZ8AAAAASUVORK5CYII=";
  const tool = projectToolResultCore({ toolCallId: "build", toolName: "edit", details: {
    async: { state: "completed", jobId: "job", title: "x".repeat(1024) },
    perFileResults: [{ path: "a.ts", diff: "+ " + "x".repeat(250 * 1024) }],
  }, content: [{ type: "image", data: png, mimeType: "image/png" }] }, "build");
  const result = fitTranscriptFrame([{ ...message([text("a".repeat(800 * 1024))], "q"), role: "user" }, message([tool])], frame, authority)!;
  const block = (result.items[1] as ConversationMessageItem).content[0];
  assert.ok(block?.type === "toolResult");
  assert.equal(block.omissions?.data?.state, "deferred");
  assert.equal(block.omissions?.data?.ref?.toolProjection, "native-v1");
  assert.equal(block.mediaSummary?.inlineCount, 1);
  assert.ok(JSON.stringify(block.data).includes(png));
  assert.deepEqual((block.data as { async: unknown }).async, { state: "completed", jobId: "job" });
  assert.deepEqual(block.changesSummary?.files, [{ path: "a.ts", op: "update", add: 1, del: 0 }]);
  assert.ok(transcriptEncodedBytes(result) <= CONVERSATION_LIMITS.PAGE_MAX_BYTES);
  assert.ok(!publicField(tool, "data")!.includes(png));
});

test("the same pixel-free bytes decide both inline deferral and small redaction read eligibility", () => {
  for (const withImage of [false, true]) for (const size of [88, 512, 513]) {
    const base = { token: "[redacted]", summary: "", ...(withImage && { media: [{ type: "image", mimeType: "image/png" }] }) };
    const data = { ...base, summary: "a".repeat(size - transcriptEncodedBytes(base)),
      ...(withImage && { media: [{ ...base.media![0]!, data: "A".repeat(184 * 1024) }] }) };
    assert.equal(transcriptEncodedBytes(withoutToolPixels(data)), size);
    const tool: ConversationContentBlock = { type: "toolResult", toolCallId: "t", isError: false, data,
      sanitizations: { data: { hasRedactions: true } } };
    assert.equal(isPublicFieldReadable(tool, "data"), size > 512);
    assert.equal(publicField(tool, "data")?.length, size > 512 ? size : undefined);
    const projected = fitTranscriptFrame([message([text("x".repeat(800 * 1024)), tool])], frame, authority)!;
    const block = (projected.items[0] as ConversationMessageItem).content[1]!;
    assert.equal(block.omissions?.data?.state, size > 512 ? "deferred" : undefined);
    if (size <= 512) assert.deepEqual(block, withImage ? { ...tool, mediaSummary: { inlineCount: 1, omittedCount: 0, totalCount: 1, frameRefTotal: 0 } } : tool);
  }
});

test("bounds the frame-reference preview by encoded bytes while keeping exact totals and recovery", () => {
  const computerFrames = Array.from({ length: 50 }, (_, i) => ({ frameId: "frame-" + i, sessionId: "long-" + "界".repeat(50) }));
  const full: ConversationContentBlock = { type: "toolResult", toolCallId: "c", isError: false, data: { computerFrames } };
  const fitted = fitTranscriptFrame([message([text("q".repeat(900_000)), full])], frame, authority)!;
  const block = (fitted.items[0] as ConversationMessageItem).content[1];
  assert.ok(block?.type === "toolResult");
  const shown = (block.data as { computerFrames: unknown[] }).computerFrames;
  assert.ok(transcriptEncodedBytes(shown) <= 2048);
  assert.equal(block.mediaSummary?.frameRefTotal, 50);
  assert.equal(block.mediaSummary?.frameRefsOmitted, 50 - shown.length);
  assert.equal(JSON.parse(publicField(full, "data")!).computerFrames.length, 50);
});

test("only a complete argument field, never its inline preview, inherits the execution proof", () => {
  const args = { command: "  echo " + "x".repeat(830_000) + "\n" };
  const call: ConversationContentBlock = { type: "toolCall", toolCallId: "shell", toolName: "bash", arguments: args, argumentsVerbatim: true };
  const full = message([call]);
  const fitted = fitTranscriptFrame([full], frame, authority)!;
  const preview = (fitted.items[0] as ConversationMessageItem).content[0];
  assert.ok(preview?.type === "toolCall" && preview.omissions?.arguments?.state === "deferred");
  assert.equal(preview.argumentsVerbatim, undefined);
  const located = locatePublicField(full, { itemId: full.itemId, toolCallId: "shell", part: "arguments" })!;
  assert.equal(located.evidence.argumentsVerbatim, true);
  assert.deepEqual(JSON.parse(located.text), args);
});

test("tool splitting charges metadata first and carries pure clears and every escaped scalar", () => {
  const content = "尾🚀\u0001\n".repeat(55_000);
  for (const bytes of [640 * 1024, 820 * 1024]) {
    const update = {
      kind: "conversation.tool.updated" as const, sessionId, turnId: "current", toolCallId: "build",
      messageId: "assistant", jobId: "job", workTapeCleared: ["eval", "program"] as const,
      updateMode: "replace" as const, output: content, replies: ["x".repeat(bytes)], changesOmitted: 3,
      askPreview: { title: "verify", partial: true, questions: [] }, progress: { progress: 2, total: 4 },
    };
    const frames = toolUpdateFrames(update);
    assert.ok(frames.length > 1);
    const first = frames[0]!;
    assert.equal(first.updateMode, "replace");
    assert.deepEqual(first.workTapeCleared, ["eval", "program"]);
    assert.equal(first.progress.progress, 2);
    assert.equal(first.changesOmitted, 3);
    assert.equal("metadataTruncated" in first, bytes > 768 * 1024);
    assert.ok(frames.slice(1).every(frame => String(frame.updateMode) === "append" &&
      Buffer.byteLength(frame.output) <= 32 * 1024 && !frame.workTapeCleared));
    assert.equal(frames.map(frame => frame.output).join(""), content);
    for (const frame of frames) {
      assert.ok(transcriptEncodedBytes({ type: "studio.event", event: frame, runtimeEpoch: 1, eventSeq: 8000 }) <= 768 * 1024);
      assert.ok(!/[\uD800-\uDFFF]/u.test(frame.output));
      assert.equal(frame.messageId, "assistant");
    }
  }
});

test("media summaries do not change the continuation signature of a very large assistant item", () => {
  const item = message([{ type: "toolResult", toolCallId: "first", isError: false,
    data: { media: [{ type: "image", mimeType: "image/png", data: "QQ==" }] } },
    ...Array.from({ length: 120 }, (_, i): ConversationContentBlock => ({
      type: "toolCall", toolCallId: "tool-" + i, toolName: "read", arguments: { path: "x".repeat(120) },
    })),
  ]);
  const head = fitTranscriptFrame([item], frame, authority, 0, 4096)!;
  const cursor = (head.items[0] as ConversationMessageItem).contentCursor!;
  assert.ok(cursor && matchesContentCursor(item, cursor, authority));
  const next = fitTranscriptFrame([item], frame, authority, cursor.blockIndex, 4096)!;
  assert.deepEqual((next.items[0] as ConversationMessageItem).content[0], item.content[cursor.blockIndex]);
});

test("trailing compaction divider includes the compacted latest message turn instead of returning a bare divider", () => {
  const older: ConversationMessageItem = { ...message([text("earlier turn")], "old-user"), role: "user" };
  const prompt: ConversationMessageItem = { ...message([text("latest question")], "last-user"), role: "user" };
  const largeReply = message([
    { type: "toolCall", toolCallId: "heavy", toolName: "bash", arguments: { command: "test" } },
    { type: "toolResult", toolCallId: "heavy", toolName: "bash", isError: false, output: "L".repeat(820 * 1024) },
    text("final answer that must stay visible"),
  ], "last-assistant");
  const compaction: ConversationItem = {
    kind: "compaction",
    itemId: "tail-compaction",
    parentId: "last-assistant",
    createdAt: "now",
    summary: "Compacted history summary",
  };
  const fitted = fitTranscriptFrame([older, prompt, largeReply, compaction], frame, authority)!;
  assert.equal(fitted.olderCursor, "before");
  assert.deepEqual(fitted.items.map(item => item.itemId), ["last-user", "last-assistant", "tail-compaction"]);
  const assistant = fitted.items[1] as ConversationMessageItem;
  const answer = assistant.content.find(block => block.type === "text");
  assert.ok(answer?.type === "text" && answer.text === "final answer that must stay visible");
  const result = assistant.content.find(block => block.type === "toolResult");
  assert.ok(result?.type === "toolResult" && result.omissions?.output?.state === "deferred");
  assert.ok(transcriptEncodedBytes(fitted) <= CONVERSATION_LIMITS.PAGE_MAX_BYTES);
});
