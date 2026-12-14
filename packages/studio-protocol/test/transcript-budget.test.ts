import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import test from "node:test";
import {
  CONVERSATION_LIMITS, READ_BLOCK_MAX_ENCODED_BYTES, READ_BLOCK_MIN_ENCODED_BYTES,
  fitTranscriptFrame, matchesContentCursor, projectionAuthority, readBlockSlice, transcriptEncodedBytes,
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
