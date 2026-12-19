import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, writeFile, truncate, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import test from "node:test";

import { CONVERSATION_LIMITS } from "@omp-studio/studio-protocol";

import { SessionArchiveCacheBudget, SessionArchiveError, StudioSessionArchiveReader } from "../src/index.js";

const HEADER = { type: "session", version: 3, id: "session-a", cwd: "", timestamp: "2026-08-16T10:00:00.000Z" };

test("archived usage retains the original prompt clock even when the agent posted an assignment", async () => {
  const line = (entry: unknown) => JSON.stringify(entry) + "\n";
  const { reader } = await fixture([
    line({ type: "custom_message", id: "skill", parentId: null, timestamp: HEADER.timestamp, customType: "skill-prompt", attribution: "user", display: true, content: "review" }),
    line({ type: "message", id: "agent", parentId: "skill", timestamp: HEADER.timestamp, message: { role: "user", attribution: "agent", content: "assignment", timestamp: 2000 } }),
    line({ type: "message", id: "ask", parentId: "agent", timestamp: HEADER.timestamp, message: { role: "user", content: "next", timestamp: 3000 } }),
  ]);
  const page = await reader.readPage({ sessionId: "session-a" });
  assert.deepEqual(page.items.map(item => item.kind === "message" && item.turnStartedAt), [Date.parse(HEADER.timestamp), null, 3000]);
});

test("voice transcript and call usage survive archive paging without becoming another prompt", async () => {
  const voice = (id: string, parentId: string, customType: string, data: unknown) =>
    JSON.stringify({ id, parentId, type: "custom", customType, data, timestamp: HEADER.timestamp }) + "\n";
  const { reader } = await fixture([
    userLine("u1", "before", null),
    voice("a1", "u1", "live-transcript", { role: "user", text: "spoken" }),
    voice("a2", "a1", "live-transcript", { role: "assistant", text: "reply" }),
    voice("cost", "a2", "live-call", { event: "usage", usage: { seconds: 64 }, final: true }),
    userLine("u2", "after", "cost"),
  ]);
  let page = await reader.readPage({ sessionId: "session-a", limit: 2 });
  const items = [...page.items];
  while (page.olderCursor) {
    page = await reader.readPage({ sessionId: "session-a", cursor: page.olderCursor, limit: 2 });
    items.unshift(...page.items);
  }
  assert.deepEqual(items.map(item => item.itemId), ["u1", "a1", "a2", "cost", "u2"]);
  const notices = items.flatMap(item =>
    item.kind === "message" && item.role === "extension" && item.excludeFromContext ? [item.liveNotice] : []);
  assert.deepEqual(notices, [
    { kind: "speech", speaker: "user" },
    { kind: "speech", speaker: "assistant" },
    { kind: "usage", usage: { seconds: 64, final: true } },
  ]);
});

test("workspace readers share one retention budget and eviction does not invalidate paging cursors", async () => {
  const budget = new SessionArchiveCacheBudget(), cursorSecret = Buffer.alloc(32, 7);
  const readers: StudioSessionArchiveReader[] = [];
  for (let index = 0; index < 3; index++) {
    const data = await fixture([userLine("m-1", "x".repeat(4 * 1024 * 1024), null), userLine("m-2", "tail", "m-1")]);
    readers.push(new StudioSessionArchiveReader({ allowedCwd: data.workspace, sessionsRoot: dirname(dirname(data.sessionFile)), cursorSecret, cacheBudget: budget }));
  }
  const first = await readers[0]!.readPage({ sessionId: "session-a", limit: 1 });
  for (const reader of readers.slice(1)) await reader.readPage({ sessionId: "session-a", limit: 1 });
  assert.ok(budget.diagnostics().entries <= 2);
  assert.ok(budget.diagnostics().estimatedBytes <= 64 * 1024 * 1024);
  const older = await readers[0]!.readPage({ sessionId: "session-a", cursor: first.olderCursor!, limit: 1 });
  assert.equal(older.items[0]?.itemId, "m-1");
  assert.equal(await readers[0]!.prefetch("session-a"), undefined);
  for (const reader of readers) reader.clearCache();
  assert.equal(budget.diagnostics().rawBytes, 0);
});

function userLine(id: string, text: string, parentId: string | null): string {
  return `${JSON.stringify({
    type: "message",
    id,
    parentId,
    timestamp: "2026-08-16T10:00:01.000Z",
    message: { role: "user", content: text },
  })}\n`;
}

function assistantToolLine(id: string, toolCallId: string, parentId: string, argument: string): string {
  return `${JSON.stringify({
    type: "message",
    id,
    parentId,
    timestamp: "2026-08-16T10:00:02.000Z",
    message: {
      role: "assistant",
      content: [{ type: "toolCall", id: toolCallId, name: "Read", arguments: { argument } }],
    },
  })}\n`;
}

function toolResultLine(id: string, toolCallId: string, parentId: string, output: string): string {
  return `${JSON.stringify({
    type: "message",
    id,
    parentId,
    timestamp: "2026-08-16T10:00:03.000Z",
    message: {
      role: "toolResult",
      toolCallId,
      toolName: "Read",
      content: [{ type: "text", text: output }],
      isError: false,
    },
  })}\n`;
}

async function fixture(lines: readonly string[] = [userLine("m-1", "hello", null)]): Promise<{
  workspace: string;
  sessionFile: string;
  reader: StudioSessionArchiveReader;
}> {
  const root = await mkdtemp(join(tmpdir(), "omp-studio-archive-reader-"));
  const workspace = join(root, "workspace");
  const sessionsRoot = join(root, "agent", "sessions");
  const archiveRoot = join(root, "agent", "archive", "sessions");
  const projectDir = join(sessionsRoot, "--project--");
  await mkdir(workspace);
  await mkdir(projectDir, { recursive: true });
  await mkdir(archiveRoot, { recursive: true });
  const sessionFile = join(projectDir, "2026-08-16T10-00-00-000Z_session-a.jsonl");
  await writeFile(sessionFile, `${JSON.stringify({ ...HEADER, cwd: workspace })}\n${lines.join("")}`, "utf8");
  return {
    workspace,
    sessionFile,
    reader: new StudioSessionArchiveReader({ allowedCwd: workspace, sessionsRoot, archiveRoot }),
  };
}

function textOf(item: { readonly kind: string } & Record<string, unknown>): string {
  const content = item.content as ReadonlyArray<{ readonly type: string; readonly text?: string }>;
  return content.filter((block) => block.type === "text").map((block) => block.text ?? "").join("");
}

test("restores assistant latency from an archived session with and without native timing fields", async () => {
  const legacy = assistantToolLine("old", "tool", "user", "x");
  const message = { role: "assistant", content: [{ type: "text", text: "Completed" }], requestId: "req-archive", ttft: 60_001,
    duration: 72_345, longestSilenceMs: 62_340, providerRetries: [{ at: 1, delayMs: 50, attempt: 1 }] };
  const { reader } = await fixture([userLine("user", "Review", null), legacy,
    JSON.stringify({ type: "message", id: "slow", parentId: "old", message }) + "\n"]);
  const { items } = await reader.readPage({ sessionId: HEADER.id });
  const slow = items.find(item => item.itemId === "slow"), old = items.find(item => item.itemId === "old");
  assert.ok(slow?.kind === "message" && old?.kind === "message");
  assert.deepEqual(slow.turnLatency, { requestId: "req-archive", ttftMs: 60_001, totalMs: 72_345, maxSilenceMs: 62_340, retryCount: 1, hadSlowResponse: true });
  assert.equal(old.turnLatency, undefined);
});

test("reads a copied session ID from the explicitly selected workspace", async () => {
  const data = await fixture([userLine("first", "First workspace", null)]);
  const sessionsRoot = dirname(dirname(data.sessionFile));
  const second = join(dirname(data.workspace), "second");
  await mkdir(second);
  const file = join(dirname(data.sessionFile), "copy_session-a.jsonl");
  await writeFile(file, JSON.stringify({ ...HEADER, cwd: second }) + "\n" + userLine("second", "Second workspace", null));
  const reader = new StudioSessionArchiveReader({ allowedCwd: second, sessionsRoot });
  const page = await reader.readPage({ sessionId: HEADER.id });
  assert.equal(textOf(page.items[0]!), "Second workspace");
  const first = await data.reader.readPage({ sessionId: HEADER.id });
  assert.equal(textOf(first.items[0]!), "First workspace");
});

test("a warm indexed session whose header changes workspace is never served from the old cache", async () => {
  const { reader, sessionFile, workspace } = await fixture();
  await reader.readPage({ sessionId: HEADER.id });
  await writeFile(sessionFile, `${JSON.stringify({ ...HEADER, cwd: `${workspace}-different` })}\n${userLine("changed", "other project", null)}`);
  await assert.rejects(reader.readPage({ sessionId: HEADER.id }), (error: unknown) =>
    error instanceof SessionArchiveError && error.code === "WORKSPACE_MISMATCH");
});

test("page byte fitting accounts for escaped and multibyte text at the transport boundary", async () => {
  const payload = "中文🙂\\\"\t".repeat(12_000);
  const lines = Array.from({ length: 50 }, (_, index) => userLine(`m-${index}`, payload, index ? `m-${index - 1}` : null));
  const { reader } = await fixture(lines);
  const page = await reader.readPage({ sessionId: HEADER.id, limit: 50 });
  assert.ok(page.items.length > 0);
  assert.ok(Buffer.byteLength(JSON.stringify(page), "utf8") <= CONVERSATION_LIMITS.PAGE_MAX_BYTES);
});

test("reopened history places public advisor notes before the assistant's correction", async () => {
  const { reader } = await fixture([
    userLine("question", "Check the run order.", null),
    ...[
      { type: "custom_message", id: "hidden", parentId: "question", customType: "advisor", display: false, content: "private" },
      { type: "custom_message", id: "note", parentId: "hidden", customType: "advisor", display: true,
        content: "<advisory>model-facing wrapper</advisory>",
        details: { notes: [{ note: "Run the migration first.", severity: "concern", advisor: "release" }], internal: "private" } },
      { type: "message", id: "legacy", parentId: "note", message: { role: "hookMessage", customType: "advisor", display: true,
        content: [{ type: "text", text: "Check the exit code." }] } },
      { type: "message", id: "reply", parentId: "legacy", message: { role: "assistant", content: "I corrected the order." } },
    ].map(entry => JSON.stringify({ ...entry, timestamp: HEADER.timestamp }) + "\n"),
  ]);
  const { items } = await reader.readPage({ sessionId: "session-a" });
  assert.deepEqual(items.map(item => item.itemId), ["question", "note", "legacy", "reply"]);
  assert.deepEqual(items.slice(1, 3).map(item => item.kind === "message" && [item.role, item.content]), [
    ["advisor", [{ type: "text", text: "Run the migration first.", severity: "concern", advisor: "release" }]],
    ["advisor", [{ type: "text", text: "Check the exit code." }]],
  ]);
  const timeline = await reader.readTimeTravel({ sessionId: "session-a" });
  assert.equal(timeline.events.find(event => event.id === "note")?.title, "Advisor");
});

test("Time Travel reads the selected branch, preserves later branches, and pages older events", async () => {
  const lines = Array.from({ length: 130 }, (_, index) => userLine(`m-${index}`, `message ${index}`, index ? `m-${index - 1}` : null));
  lines.push(`${JSON.stringify({ type: "custom", customType: "studio-time-travel", id: "restore", parentId: "m-2", timestamp: "2026-08-16T11:00:00.000Z", data: { targetId: "m-2" } })}\n`);
  const { reader } = await fixture(lines);
  const active = await reader.readTimeTravel({ sessionId: "session-a" });
  assert.equal(active.activeLeafId, "restore");
  assert.deepEqual(active.events.map(event => event.id), ["m-0", "m-1", "m-2"]);
  assert.deepEqual(new Set(active.branches.map(branch => branch.leafId)), new Set(["m-129", "restore"]));
  const later = await reader.readTimeTravel({ sessionId: "session-a", branchLeafId: "m-129" });
  assert.equal(later.events.length, 120);
  assert.ok(later.olderCursor);
  const earlier = await reader.readTimeTravel({ sessionId: "session-a", branchLeafId: "m-129", cursor: later.olderCursor });
  assert.equal(earlier.events.length, 10);
  assert.equal(earlier.olderCursor, undefined);
  assert.equal(later.activeLeafId, "restore");
});

test("cold branch controls skip metadata and choose chronological siblings and actual latest content leaves", async () => {
  const entry = (id: string, parentId: string | null, second: number, fields: Record<string, unknown> = {}) =>
    JSON.stringify({ type: "message", id, parentId, timestamp: new Date(Date.UTC(2026, 7, 16, 10, 0, second)).toISOString(), message: { role: "user", content: id }, ...fields }) + "\n";
  const { reader } = await fixture([
    entry("model", null, 0, { type: "model_change" }),
    entry("root", "model", 1),
    entry("common", "root", 2),
    // Append order deliberately differs from sibling timestamp order.
    entry("new", "common", 6), entry("new-leaf", "new", 7),
    entry("label", "common", 3, { type: "label" }),
    entry("old", "label", 4),
    entry("internal-newest", "old", 100),
    entry("old-leaf", "internal-newest", 8),
    entry("tie-later", "old", 8),
    entry("usage", "old-leaf", 110, { type: "custom", customType: "model_usage", activeLeafId: "new-leaf" }),
    entry("pointer", "old-leaf", 120, { type: "custom", customType: "studio-active-leaf", activeLeafId: "new-leaf" }),
  ]);
  const page = await reader.readPage({ sessionId: "session-a" });
  assert.deepEqual(page.items.map(item => item.itemId), ["root", "common", "new", "new-leaf"]);
  const selected = page.items.find(item => item.itemId === "new");
  assert.deepEqual(selected?.kind === "message" && selected.branchNav, { index: 2, total: 2, siblingLeaves: ["tie-later", "new-leaf"] });
  assert.equal(page.rootBranchNav, undefined);
});

test("cold root rewind and branch switches survive reopen without marker-created branches or stale navigation", async () => {
  const marker = (id: string, activeLeafId: string | null) => JSON.stringify({ type: "custom", customType: "studio-active-leaf", id, parentId: "first", activeLeafId, timestamp: "2026-08-16T12:00:00.000Z" }) + "\n";
  const { reader, sessionFile, workspace } = await fixture([userLine("first", "original", null)]);
  assert.equal((await reader.readPage({ sessionId: "session-a" })).items[0]?.kind, "message");
  await appendFile(sessionFile, marker("rewind-root", null));
  const root = await reader.readPage({ sessionId: "session-a" });
  assert.equal(root.branchLeafId, null);
  assert.deepEqual(root.items, []);
  assert.deepEqual(root.rootBranchNav, { total: 1, latestLeafId: "first" });
  const reopened = new StudioSessionArchiveReader({ sessionsRoot: dirname(dirname(sessionFile)), allowedCwd: workspace });
  assert.deepEqual((await reopened.readPage({ sessionId: "session-a" })).rootBranchNav, root.rootBranchNav);
  // Returning to the original branch doesn't create a content sibling for the pointer.
  await appendFile(sessionFile, marker("undo-root", "first"));
  const restored = await reopened.readPage({ sessionId: "session-a" });
  assert.equal(restored.items[0]?.kind === "message" && restored.items[0].branchNav, undefined);
  // Append an off-branch sibling but keep the SAME active leaf; cached transcript
  // projection must not freeze branch navigation at its earlier one-branch state.
  await appendFile(sessionFile, userLine("second", "alternative", null) + marker("keep-first", "first"));
  const revised = await reopened.readPage({ sessionId: "session-a" });
  assert.deepEqual(revised.items[0]?.kind === "message" && revised.items[0].branchNav, { index: 1, total: 2, siblingLeaves: ["first", "second"] });
  await appendFile(sessionFile, marker("back-to-root", null));
  const empty = await reopened.readPage({ sessionId: "session-a", limit: 1 });
  assert.deepEqual(empty.rootBranchNav, { total: 2, latestLeafId: "second" });
  assert.deepEqual((await reopened.readPage({ sessionId: "session-a", cursor: empty.headCursor })).rootBranchNav, empty.rootBranchNav);
  await appendFile(sessionFile, marker("switch-second", empty.rootBranchNav!.latestLeafId));
  assert.deepEqual((await reader.readPage({ sessionId: "session-a" })).items.map(item => item.itemId), ["second"]);
});

test("branch controls use visible extension content and ignore hidden harness offshoots", async () => {
  const raw = (id: string, parentId: string | null, fields: Record<string, unknown>) => JSON.stringify({ id, parentId, timestamp: HEADER.timestamp, ...fields }) + "\n";
  const { reader } = await fixture([
    userLine("root", "root", null),
    raw("summary", "root", { type: "branch_summary", summary: "private context" }),
    raw("hidden", "root", { type: "message", message: { role: "user", synthetic: true, content: "do not display" } }),
    raw("extension-hidden", "root", { type: "custom_message", customType: "advisor", display: false, content: "private" }),
    raw("empty", "root", { type: "message", message: { role: "assistant", content: [] } }),
    raw("advisor", "summary", { type: "custom_message", customType: "advisor", display: true, content: "", details: { notes: [{ note: "review" }] } }),
    raw("reply", "hidden", { type: "message", message: { role: "assistant", content: "visible answer" } }),
    raw("tools", "advisor", { type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "call", name: "Read", arguments: {} }] } }),
    raw("tool-result", "tools", { type: "message", message: { role: "toolResult", toolCallId: "call", toolName: "Read", content: "result" } }),
    raw("pointer", "root", { type: "custom", customType: "studio-active-leaf", activeLeafId: "tool-result" }),
  ]);
  const page = await reader.readPage({ sessionId: "session-a" });
  assert.deepEqual(page.items.map(item => item.itemId), ["root", "advisor", "tools"]);
  const advisor = page.items.find(item => item.itemId === "advisor");
  assert.deepEqual(advisor?.kind === "message" && advisor.branchNav, { index: 1, total: 2, siblingLeaves: ["tool-result", "reply"] });
});

test("rejects a non-positive parsed snapshot cache budget", () => {
  assert.throws(
    () => new StudioSessionArchiveReader({ allowedCwd: "C:/workspace", snapshotCacheMaxBytes: 0 }),
    /snapshotCacheMaxBytes must be positive/u,
  );
});

test("reads the persisted tail page without a Runtime", async () => {
  const { reader } = await fixture();
  const page = await reader.readPage({ sessionId: "session-a", limit: 50 });
  assert.equal(page.sessionId, "session-a");
  assert.match(page.transcriptRevision, /^sha256:/u);
  assert.equal(page.items.length, 1);
  assert.equal(page.hasMoreBefore, false);
  assert.equal(textOf(page.items[0] as never), "hello");
});

test("closing one archive reader consumer preserves the other and a cancelled append does not corrupt the next read", async () => {
  const { reader, sessionFile } = await fixture();
  const controller = new AbortController();
  const cancelled = reader.readPage({ sessionId: "session-a" }, controller.signal);
  const remaining = reader.readPage({ sessionId: "session-a" });
  const rejected = assert.rejects(cancelled, { name: "AbortError" });
  controller.abort(); await rejected;
  assert.equal((await remaining).items.length, 1);
  await appendFile(sessionFile, userLine("m-2", "second", "m-1"));
  const another = new AbortController();
  const append = reader.readPage({ sessionId: "session-a" }, another.signal);
  const appendRejected = assert.rejects(append, { name: "AbortError" }); another.abort(); await appendRejected;
  assert.equal((await reader.readPage({ sessionId: "session-a" })).items.length, 2);
});

test("an appended session is re-read incrementally and keeps earlier items intact", async () => {
  const { reader, sessionFile } = await fixture();
  const first = await reader.readPage({ sessionId: "session-a", limit: 50 });
  await appendFile(sessionFile, userLine("m-2", "second", "m-1"), "utf8");
  const second = await reader.readPage({ sessionId: "session-a", limit: 50 });
  assert.equal(second.items.length, 2);
  assert.equal(textOf(second.items[0] as never), "hello");
  assert.equal(textOf(second.items[1] as never), "second");
  assert.notEqual(second.transcriptRevision, first.transcriptRevision);
  // 续读必须和整档重读得到同一份投影：itemId / parentId 一并对齐。
  assert.deepEqual(second.items[0], first.items[0]);
});

test("a persisted child append refreshes its conversation and roster without clearing the cache", async t => {
  const { reader, sessionFile, workspace } = await fixture();
  const temporary = await realpath(dirname(workspace));
  t.after(async () => {
    const tail = relative(resolve(tmpdir()), temporary);
    assert.ok(tail && !isAbsolute(tail) && tail !== ".." && !tail.startsWith(`..${sep}`));
    await rm(temporary, { recursive: true, force: true });
  });
  const children = sessionFile.slice(0, -".jsonl".length);
  await mkdir(children);
  const childFile = join(children, "child-agent.jsonl");
  await writeFile(childFile, `${JSON.stringify({ ...HEADER, id: "child-session", cwd: workspace })}\n${userLine("c-1", "first", null)}`);
  const input = { sessionId: "session-a", agentId: "child-agent" };
  const first = await reader.readPage(input);
  assert.equal((await reader.listPersistedAgents("session-a"))[0]?.updatedAt, "2026-08-16T10:00:01.000Z");

  await appendFile(childFile, userLine("c-2", "second", "c-1").replace("2026-08-16T10:00:01.000Z", "2026-08-16T10:01:00.000Z"));
  const next = await reader.readPage(input);
  assert.deepEqual(next.items.map(item => item.itemId), ["c-1", "c-2"]);
  assert.notEqual(next.transcriptRevision, first.transcriptRevision);

  await appendFile(childFile, userLine("c-3", "third", "c-2").replace("2026-08-16T10:00:01.000Z", "2026-08-16T10:02:00.000Z"));
  assert.equal((await reader.listPersistedAgents("session-a"))[0]?.updatedAt, "2026-08-16T10:02:00.000Z");
  assert.deepEqual((await reader.readPage(input)).items.map(item => item.itemId), ["c-1", "c-2", "c-3"]);
});

test("a session rewritten in place falls back to a full read", async () => {
  const { reader, sessionFile, workspace } = await fixture();
  await reader.readPage({ sessionId: "session-a", limit: 50 });
  await writeFile(
    sessionFile,
    `${JSON.stringify({ ...HEADER, cwd: workspace })}\n${userLine("m-9", "rewritten from scratch", null)}`,
    "utf8",
  );
  const page = await reader.readPage({ sessionId: "session-a", limit: 50 });
  assert.equal(page.items.length, 1);
  assert.equal(textOf(page.items[0] as never), "rewritten from scratch");
});

test("a truncated session is re-read from scratch", async () => {
  const { reader, sessionFile, workspace } = await fixture([userLine("m-1", "hello", null), userLine("m-2", "second", "m-1")]);
  const first = await reader.readPage({ sessionId: "session-a", limit: 50 });
  assert.equal(first.items.length, 2);
  const header = `${JSON.stringify({ ...HEADER, cwd: workspace })}\n`;
  await truncate(sessionFile, Buffer.byteLength(header + userLine("m-1", "hello", null), "utf8"));
  const second = await reader.readPage({ sessionId: "session-a", limit: 50 });
  assert.equal(second.items.length, 1);
  assert.equal(textOf(second.items[0] as never), "hello");
});

test("a cursor issued before an append is rejected as stale", async () => {
  const { reader, sessionFile } = await fixture([userLine("m-1", "hello", null), userLine("m-2", "second", "m-1")]);
  const page = await reader.readPage({ sessionId: "session-a", limit: 1 });
  assert.equal(page.hasMoreBefore, true);
  assert.notEqual(page.olderCursor, undefined);
  await appendFile(sessionFile, userLine("m-3", "third", "m-2"), "utf8");
  await assert.rejects(
    () => reader.readPage({ sessionId: "session-a", limit: 1, cursor: page.olderCursor! }),
    (error: unknown) => error instanceof SessionArchiveError && error.code === "CURSOR_STALE",
  );
});

test("a malformed appended record is reported as corruption", async () => {
  const { reader, sessionFile } = await fixture();
  await reader.readPage({ sessionId: "session-a", limit: 50 });
  await appendFile(sessionFile, "{not json}\n", "utf8");
  await assert.rejects(
    () => reader.readPage({ sessionId: "session-a", limit: 50 }),
    (error: unknown) => error instanceof SessionArchiveError && error.code === "SESSION_CORRUPT",
  );
});

test("paging twice at the same revision yields the same items", async () => {
  const lines = Array.from({ length: 6 }, (_, index) => userLine(`m-${index + 1}`, `line ${index + 1}`, index === 0 ? null : `m-${index}`));
  const { reader } = await fixture(lines);
  const tail = await reader.readPage({ sessionId: "session-a", limit: 2 });
  assert.equal(tail.items.length, 2);
  const older = await reader.readPage({ sessionId: "session-a", limit: 2, cursor: tail.olderCursor! });
  assert.deepEqual(
    older.items.map((item) => textOf(item as never)),
    ["line 3", "line 4"],
  );
  const again = await reader.readPage({ sessionId: "session-a", limit: 2 });
  assert.deepEqual(again.items, tail.items);
});

test("page byte fitting preserves assistant and tool shells before truncating payloads", async () => {
  const payload = "x".repeat(20 * 1024);
  const lines: string[] = [userLine("u-1", "run tools", null)];
  const expectedIds = ["u-1"];
  let parentId = "u-1";
  for (let index = 1; index <= 49; index += 1) {
    const assistantId = `a-${index}`;
    const resultId = `r-${index}`;
    const toolCallId = `call-${index}`;
    lines.push(assistantToolLine(assistantId, toolCallId, parentId, payload));
    lines.push(toolResultLine(resultId, toolCallId, assistantId, payload));
    expectedIds.push(assistantId);
    parentId = resultId;
  }
  const { reader } = await fixture(lines);
  const page = await reader.readPage({ sessionId: "session-a", limit: 50 });

  assert.equal(page.hasMoreBefore, false);
  assert.deepEqual(page.items.map((item) => item.itemId), expectedIds);
  for (const item of page.items.slice(1)) {
    assert.equal(item.kind, "message");
    if (item.kind !== "message") continue;
    const call = item.content.find((block) => block.type === "toolCall");
    const result = item.content.find((block) => block.type === "toolResult");
    assert.equal(call?.type, "toolCall");
    assert.equal(result?.type, "toolResult");
    if (call?.type !== "toolCall" || result?.type !== "toolResult") continue;
    assert.equal(call.toolCallId, result.toolCallId);
    assert.equal(call.truncated, true);
    assert.equal(result.truncated, true);
    assert.ok((result.output?.length ?? 0) < payload.length);
  }
  assert.ok(Buffer.byteLength(JSON.stringify(page), "utf8") <= CONVERSATION_LIMITS.PAGE_MAX_BYTES);
});

test("snaps pagination to user turn boundaries and honours entry activeLeafId and custom_message", async () => {
  const lines: string[] = [userLine("u-1", "first turn", null)];
  let parentId = "u-1";
  for (let index = 1; index <= 44; index += 1) {
    const assistantId = `a-${index}`;
    const resultId = `r-${index}`;
    const toolCallId = `call-${index}`;
    lines.push(assistantToolLine(assistantId, toolCallId, parentId, "step"));
    lines.push(toolResultLine(resultId, toolCallId, assistantId, "ok"));
    parentId = resultId;
  }
  lines.push(userLine("u-2", "second turn", parentId));
  parentId = "u-2";
  for (let index = 45; index <= 107; index += 1) {
    const assistantId = `a-${index}`;
    const resultId = `r-${index}`;
    const toolCallId = `call-${index}`;
    lines.push(assistantToolLine(assistantId, toolCallId, parentId, "step"));
    lines.push(toolResultLine(resultId, toolCallId, assistantId, "ok"));
    parentId = resultId;
  }
  lines.push(
    `${JSON.stringify({
      type: "custom_message",
      id: "cm-continue",
      parentId,
      timestamp: "2026-08-16T10:05:00.000Z",
      customType: "studio-computer-continue",
      attribution: "user",
      display: true,
      content: "continue computer task",
    })}\n`,
  );
  lines.push(
    `${JSON.stringify({
      type: "custom_message",
      id: "cm-ext",
      parentId: "cm-continue",
      timestamp: "2026-08-16T10:05:01.000Z",
      customType: "ext-banner",
      display: true,
      content: "extension notice",
    })}\n`,
  );
  // Off-branch usage record pointing at `u-1`, while preserving `cm-ext` as the active leaf.
  lines.push(
    `${JSON.stringify({
      type: "model_usage",
      id: "usage-late",
      parentId: "u-1",
      activeLeafId: "cm-ext",
      timestamp: "2026-08-16T10:05:02.000Z",
    })}\n`,
  );

  const { reader } = await fixture(lines);
  const latest = await reader.readPage({ sessionId: "session-a", limit: 50 });
  assert.equal(latest.branchLeafId, "cm-ext");
  assert.equal(latest.items[0]?.itemId, "u-2");
  assert.equal(latest.hasMoreBefore, true);
  assert.deepEqual(
    latest.items.slice(-2).map((entry) => ({ id: entry.itemId, role: entry.kind === "message" ? entry.role : entry.kind })),
    [
      { id: "cm-continue", role: "user" },
      { id: "cm-ext", role: "extension" },
    ],
  );
  const older = await reader.readPage({ sessionId: "session-a", limit: 50, cursor: latest.olderCursor! });
  assert.equal(older.items[0]?.itemId, "u-1");
  assert.equal(older.hasMoreBefore, false);
  assert.equal(older.items.length + latest.items.length, 111);
});

test("an off-branch step summary updates a cached page, and a cold marker annotates the compaction once", async () => {
  const { reader, sessionFile } = await fixture([
    userLine("u", "Test", null),
    assistantToolLine("a", "read", "u", "file"),
    toolResultLine("r", "read", "a", "done"),
  ]);
  await reader.readPage({ sessionId: "session-a" });
  const records = [
    { type: "model_usage", id: "caption", parentId: "r", activeLeafId: "r", purpose: "step-summary", completion: { reply: "Read the file" } },
    { type: "compaction", id: "c", parentId: "r", summary: "History compacted", method: "spotlight" },
    { type: "custom_message", id: "marker", parentId: "c", customType: "idle-compaction-marker", display: true, details: { method: "spotlight", trigger: "cold-resume", tokensBefore: 220000 }, content: "Spotlight compacted" },
  ];
  await appendFile(sessionFile, JSON.stringify(records[0]) + "\n");
  const updated = (await reader.readPage({ sessionId: "session-a" })).items.find(item => item.itemId === "a");
  assert.equal(updated?.kind === "message" && updated.stepSummary, "Read the file");
  await appendFile(sessionFile, records.slice(1).map(record => JSON.stringify(record)).join("\n") + "\n");
  const page = await reader.readPage({ sessionId: "session-a" });
  const compacted = page.items.filter(item => item.kind === "compaction");
  assert.equal(compacted.length, 1);
  assert.equal(compacted[0]?.method, "spotlight");
  assert.equal(compacted[0]?.cold, true);
  assert.ok(!page.items.some(item => item.itemId === "marker"));
});

test("the archived background card retains its terminal output and bounded file changes", async () => {
  const initial = { type: "message", id: "r", parentId: "a", message: { role: "toolResult", toolCallId: "call", toolName: "bash", content: [{ type: "text", text: "Running" }], details: { async: { jobId: "b1", state: "running" } } } };
  const final = { type: "custom", id: "done", parentId: "r", customType: "job_result", data: { toolCallId: "call", toolName: "bash", result: { content: [{ type: "text", text: "Built the queue" }], details: { async: { jobId: "b1", state: "completed" }, changes: [{ tool: "write", args: { path: "queue.ts" } }], changesOmitted: 2 } } } };
  const { reader, sessionFile } = await fixture([userLine("u", "Build", null), assistantToolLine("a", "call", "u", "queue"), JSON.stringify(initial) + "\n"]);
  await reader.readPage({ sessionId: "session-a" });
  await appendFile(sessionFile, JSON.stringify(final) + "\n");
  const page = await reader.readPage({ sessionId: "session-a" });
  const step = page.items.find(item => item.itemId === "a");
  const block = step?.kind === "message" && step.content.find(item => item.type === "toolResult");
  assert.ok(block && block.type === "toolResult");
  assert.equal(block.output, "Built the queue");
  assert.deepEqual(block.data, { ...final.data.result.details, changedFilesCount: 3 });
});

test("archive pages keep a 400 KiB body inline and recover larger fields across same-branch appends", async () => {
  const inline = "x".repeat(400 * 1024);
  const body = "中文🧶\n\\\"".repeat(90_000);
  const { reader, sessionFile } = await fixture([userLine("small", inline, null), userLine("big", body, "small")]);
  const page = await reader.readPage({ sessionId: HEADER.id });
  assert.ok(page.olderCursor);
  const earlier = await reader.readPage({ sessionId: HEADER.id, cursor: page.olderCursor });
  assert.equal(textOf(earlier.items[0]!), inline);
  const message = page.items[0];
  assert.ok(message?.kind === "message");
  const deferred = message.content[0]?.omissions?.text;
  assert.ok(deferred?.state === "deferred");
  assert.equal(deferred.ref.totalBytes, Buffer.byteLength(body));
  const sessionId = page.sessionId;
  await appendFile(sessionFile, userLine("later", "still related", "big"));
  const input = { sessionId, ref: deferred.ref.ref, version: deferred.ref.version };
  let offset = 0;
  let result = "";
  do {
    const chunk = await reader.readBlock({ ...input, offset });
    assert.equal(chunk.offset, offset);
    assert.ok(Buffer.byteLength(JSON.stringify(chunk)) <= 384 * 1024);
    result += chunk.text;
    if (!chunk.nextOffset) break;
    assert.ok(chunk.nextOffset > offset);
    offset = chunk.nextOffset;
  } while (offset < deferred.ref.totalBytes);
  assert.equal(result, body);

  for (const request of [{ ...input, offset: 1 }, { ...input, offset: Buffer.byteLength(body) + 1 }, { ...input, maxEncodedBytes: 4096 }]) {
    await assert.rejects(reader.readBlock(request), { code: "INVALID_ARGUMENT" });
  }
  await appendFile(sessionFile, JSON.stringify({ type: "custom", customType: "studio-active-leaf", id: "rewind", parentId: "later", activeLeafId: "small" }) + "\n");
  await assert.rejects(reader.readBlock(input), { code: "CURSOR_STALE" });
});

test("archive relocation cannot reveal a redacted object or omitted image, even with a known position", async () => {
  const record = JSON.parse(toolResultLine("r", "c", "m", "a".repeat(900_000)));
  record.message.details = { token: "no-secret", summary: "safe" };
  const { reader } = await fixture([assistantToolLine("m", "c", "", "args"), JSON.stringify(record) + "\n",
    JSON.stringify({ type: "message", id: "photo", parentId: "r", message: { role: "user", content: [{ type: "image", data: "no-bytes" }] } }) + "\n"]);
  const page = await reader.readPage({ sessionId: HEADER.id });
  const sessionId = page.sessionId;
  const denied = { itemId: "m", toolCallId: "c", part: "data" as const };
  await assert.rejects(reader.readBlock({ sessionId, relocate: denied }), { code: "UNAVAILABLE" });
  await assert.rejects(reader.readBlock({ sessionId, relocate: { itemId: "photo", part: "text", blockIndex: 0 } }), { code: "UNAVAILABLE" });
  const output = await reader.readBlock({ sessionId, relocate: { ...denied, part: "output" } });
  assert.equal(output.totalBytes, 900_000);
  const previous = await reader.readPage({ sessionId, cursor: page.olderCursor! });
  assert.doesNotMatch(JSON.stringify(previous), /no-secret|no-bytes/);
  const message = previous.items[0];
  assert.ok(message?.kind === "message");
  const omissions = message.content[1]?.omissions;
  assert.deepEqual(message.content[1]?.sanitizations?.data, { hasRedactions: true });
  assert.equal(omissions?.data, undefined);
  assert.equal(omissions?.output?.state, "deferred");
});

test("archive tokens bind child ownership and restart from zero after a rewrite", async () => {
  const { reader, sessionFile, workspace } = await fixture([userLine("same", "parent", null)]);
  const children = sessionFile.slice(0, -".jsonl".length);
  await mkdir(children);
  const file = join(children, "worker.jsonl");
  const write = (value: string) => writeFile(file, JSON.stringify({ ...HEADER, id: "child", cwd: workspace }) + "\n" + userLine("same", value, null));
  await write("child body");
  const parent = (await reader.readPage({ sessionId: HEADER.id })).sessionId;
  const scope = { sessionId: parent, agentId: "worker" as import("@omp-studio/studio-protocol").AgentId,
    childSessionId: "child" as typeof parent };
  const relocate = { itemId: "same", blockIndex: 0, part: "text" as const };
  const slice = await reader.readBlock({ ...scope, relocate });
  assert.equal(slice.text, "child body");
  await assert.rejects(reader.readBlock({ sessionId: parent, ref: slice.ref, version: slice.version }), { code: "CURSOR_STALE" });
  await assert.rejects(reader.readBlock({ ...scope, childSessionId: parent, relocate }), { code: "INVALID_ARGUMENT" });
  await write("revised");
  await assert.rejects(reader.readBlock({ ...scope, ref: slice.ref, version: slice.version }), { code: "CURSOR_STALE" });
  const replacement = await reader.readBlock({ ...scope, relocate: { ...relocate, previousVersion: slice.version }, offset: 3 });
  assert.equal(replacement.offset, 0);
  assert.equal(replacement.text, "revised");
  assert.equal(replacement.restartedFromZero, true);
});

test("archive content continuation preserves the row id even when tool identity alone exceeds one frame", async () => {
  const content = Array.from({ length: 4000 }, (_, i) => ({ type: "toolCall", id: "c" + i + "t".repeat(155), name: "Read", arguments: { path: "src" } }));
  const entry = { type: "message", id: "multi", parentId: null, message: { role: "assistant", content } };
  const { reader } = await fixture([JSON.stringify(entry) + "\n"]);
  let page = await reader.readPage({ sessionId: HEADER.id });
  const ids: string[] = [];
  do {
    assert.equal(page.olderCursor, undefined);
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= CONVERSATION_LIMITS.PAGE_MAX_BYTES);
    const item = page.items[0];
    assert.ok(item?.kind === "message" && item.itemId === "multi");
    ids.push(...item.content.map(block => block.type === "toolCall" ? block.toolCallId : ""));
    if (!item.contentCursor) break;
    assert.equal(item.contentCursor.blockIndex, ids.length);
    page = await reader.readPage({ sessionId: HEADER.id, contentCursor: item.contentCursor });
  } while (ids.length <= content.length);
  assert.deepEqual(ids, content.map(block => block.id));
});
