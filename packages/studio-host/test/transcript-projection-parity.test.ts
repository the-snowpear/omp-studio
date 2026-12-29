import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { StudioSessionArchiveReader } from "../src/index.js";
import type { ConversationItem } from "@omp-studio/studio-protocol";

const sessionId = "tool-parity";
const message = (id: string, parentId: string | null, body: unknown) => ({ type: "message", id, parentId, message: body });
const lines = (entries: readonly unknown[]) => entries.map(entry => JSON.stringify(entry) + "\n").join("");

async function fixture(t: TestContext, entries: readonly unknown[]) {
  const root = await mkdtemp(join(tmpdir(), "studio-tool-parity-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const dir = join(root, "sessions", "--project--");
  await mkdir(dir, { recursive: true });
  const file = join(dir, "2026-08-16T10-00-00-000Z_" + sessionId + ".jsonl");
  await writeFile(file, lines([{ type: "session", version: 3, id: sessionId, cwd: root, timestamp: "2026-08-16T10:00:00Z" }, ...entries]));
  const open = () => new StudioSessionArchiveReader({ allowedCwd: root, sessionsRoot: join(root, "sessions"), archiveRoot: join(root, "archive") });
  return { reader: open(), open, append: (...rows: unknown[]) => appendFile(file, lines(rows)) };
}

function blocks(items: readonly ConversationItem[], itemId: string) {
  const item = items.find(row => row.itemId === itemId);
  assert.ok(item?.kind === "message", itemId);
  return item.content;
}

test("archived thinking keeps provider titles separate from ordinary summaries and redacted data", async t => {
  const { reader } = await fixture(t, [
    message("reply", null, { role: "assistant", content: [
      { type: "thinking", thinking: "Comparing files\nChecking types", titles: true, thinkingSignature: "private-signature" },
      { type: "redactedThinking", data: "private-payload" },
      { type: "thinking", thinking: "Ordinary summary", summary: true },
    ] }),
  ]);
  const page = await reader.readPage({ sessionId });
  assert.deepEqual(blocks(page.items, "reply"), [
    { type: "thinking", text: "Comparing files\nChecking types", titles: true },
    { type: "thinking", text: "Ordinary summary" },
  ]);
});

function job(label: string, call: string, jobId: string, parentId: string | null, executionId?: string) {
  const owner = executionId ? { executionId } : { messageId: label };
  const identity = { toolCallId: call, toolName: "bash", ...(executionId && { executionId }) };
  const body = (state: string, text: string) => ({
    content: [{ type: "text", text }], details: { async: { state, jobId, type: "bash" } },
  });
  return [
    message(label, parentId, { role: "assistant", content: [
      { type: "toolCall", id: call, name: "bash", arguments: { command: "build " + label }, ...(executionId && { executionId }) },
    ] }),
    message("r-" + label, label, { role: "toolResult", ...identity, ...body("running", "started " + label) }),
    { type: "custom", id: "j-" + label, parentId: "r-" + label, customType: "job_result",
      data: { ...identity, ...owner, result: body("completed", "done " + label) } },
  ] as const;
}

for (const [name, calls] of [
  ["same job", [job("A", "one", "job", null), job("B", "two", "job", "j-A")]],
  ["same call", [job("A", "same", "one", null), job("B", "same", "two", "j-A")]],
  ["both reused", [job("A", "same", "job", null, "dispatch-A"), job("B", "same", "job", "j-A", "dispatch-B")]],
  ["256 character id", [job("A", "x".repeat(256), "job", null)]],
  ["257 character id", [job("A", "x".repeat(257), "job", null)]],
] as const) {
  test("archive resolves original owners after incremental and cold reopen: " + name, async t => {
    const { reader, open, append } = await fixture(t, calls[0].slice(0, 2));
    const pending = blocks((await reader.readPage({ sessionId })).items, "A")[1];
    assert.ok(pending?.type === "toolResult");
    assert.equal(pending.output, "started A");
    assert.equal((pending.data as { async: { state: string } }).async.state, "unknown");
    await append(calls[0][2], ...calls.slice(1).flat());
    for (const source of [reader, open()]) {
      const page = await source.readPage({ sessionId });
      assert.equal(page.items.length, calls.length);
      for (const [head] of calls) {
        const [call, result] = blocks(page.items, head.id);
        assert.ok(call?.type === "toolCall" && result?.type === "toolResult");
        assert.ok(call.toolCallId.length <= 256);
        assert.equal(result.toolCallId, call.toolCallId);
        assert.equal(result.output, "done " + head.id);
        assert.equal((result.data as { async: { state: string } }).async.state, "completed");
        const read = await source.readBlock({ sessionId: page.sessionId,
          relocate: { itemId: head.id, toolCallId: call.toolCallId, part: "output" } });
        assert.equal(read.text, "done " + head.id);
      }
    }
  });
}

test("only a uniquely owned late settlement can cross sibling branches", async t => {
  const a = job("A", "same", "build", null);
  const b = job("B", "same", "build", null);
  const legacy = { ...a[2], id: "legacy", parentId: "r-B", data: { ...a[2].data, messageId: undefined } };
  const active = { type: "custom", id: "nav", parentId: "legacy", customType: "studio-active-leaf", activeLeafId: "r-A" };
  const { reader, append } = await fixture(t, [a[0], a[1], b[0], b[1], legacy, active]);
  const read = async () => {
    const page = await reader.readPage({ sessionId });
    assert.deepEqual(page.items.map(item => item.itemId), ["A"]);
    const result = blocks(page.items, "A")[1];
    assert.ok(result?.type === "toolResult");
    return result;
  };
  const unresolved = await read();
  assert.equal(unresolved.output, "started A");
  assert.equal((unresolved.data as { async: { state: string } }).async.state, "unknown");
  await append({ ...a[2], parentId: "legacy", activeLeafId: "r-A" });
  assert.equal((await read()).output, "done A");
});

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZ8AAAAASUVORK5CYII=";
const image = { type: "image", mimeType: "image/png", data: png };
const frame = { type: "image", mimeType: "image/png", data: "", computerFrame: { sessionId, frameId: "frame-a", toolCallId: "t-computer" } };
const plain = (text: string) => ({ type: "text", text });
const mcpRaw = { apiKey: "never-public", tokensUsed: 23 };
const mcp = { serverName: "internal", mcpToolName: "query", structuredContent: { result: mcpRaw },
  rawContent: [plain(JSON.stringify(mcpRaw)), image, { type: "audio", data: "YWJjZA==", mimeType: "audio/wav" }] };

const samples = [
  ["read", { path: "one.ts" }, { lines: 2 }, "line one\nline two"],
  ["write", { path: "out://answer", content: "reply" }, { madeExecutable: true }, "written"],
  ["edit", { path: "one.ts" }, { perFileResults: [{ path: "one.ts", diff: "-old\n+new" }] }, "edited"],
  ["ast_edit", {}, { applied: true, fileReplacements: [{ path: "two.ts", count: 3 }] }, "three replacements"],
  ["grep", { pattern: "load" }, { matchCount: 1, fileCount: 1 }, "one.ts:3:load()"],
  ["find", { pattern: "*.ts" }, { resultCount: 2 }, "one.ts\ntwo.ts"],
  ["bash", { command: "build" }, { exitCode: 1, outputIncomplete: true }, "build stopped"],
  ["lsp", { action: "symbols" }, { serverName: "typescript" }, "symbol"],
  ["computer", { action: "screenshot" }, { action: "screenshot" }, "screen"],
  ["mcp__internal_query", { id: 2 }, mcp, JSON.stringify(mcpRaw)],
  ["eval", { code: "return tool.query()" }, { toolCommands: [{ tool: "mcp__internal_query", inner: mcp }] }, JSON.stringify(mcpRaw)],
] as const;

function sampleEntries() {
  const rows = [
    message("ask", null, { role: "user", content: [plain("A\n"), image, plain("B")],
      richText: ["A\n", { type: "image", n: 1, ref: 1, dims: { w: 1, h: 1 } }, "B"] }),
    message("reply", "ask", { role: "assistant", content: [plain("view $$IMG1$$")] }),
    message("shell", "reply", { role: "bashExecution", command: "echo X", output: "X", exitCode: 0, excludeFromContext: true }),
    message("python", "shell", { role: "pythonExecution", code: "print(2)", output: "2", exitCode: 0 }),
  ];
  for (const [name, args, details, text] of samples) {
    const id = "t-" + name;
    const extra = name === "computer" ? [image, frame] : name.startsWith("mcp") ? [image] : [];
    rows.push(message(name, rows.at(-1)!.id, { role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] }));
    rows.push(message("r-" + name, name, { role: "toolResult", toolCallId: id, toolName: name,
      content: [plain(text), ...extra], details, isError: name === "bash" }));
  }
  return rows;
}

test("cold JSONL preserves authored positions, references, executions and eleven native result shapes", async t => {
  const { reader } = await fixture(t, sampleEntries());
  const page = await reader.readPage({ sessionId, limit: 50 });
  const { items } = page;
  assert.equal(items.length, samples.length + 4);
  assert.deepEqual(blocks(items, "ask").map(b => b.type === "text" ? b.text : null), ["A\n", "", "B"]);
  assert.equal(blocks(items, "ask")[1]?.omissions?.text?.state, "unavailable");
  assert.equal((await reader.readBlock({ sessionId: page.sessionId, relocate: { itemId: "ask", part: "text", blockIndex: 2 } })).text, "B");
  const [ask, reply, shell, python] = items;
  assert.ok(ask?.kind === "message" && reply?.kind === "message" && shell?.kind === "message" && python?.kind === "message");
  assert.deepEqual(ask.richText, ["A\n", { type: "image", n: 1, ref: 1, dims: { w: 1, h: 1 } }, "B"]);
  assert.equal(reply.atomReferences?.["$$IMG1$$"]?.atom.type, "image");
  assert.equal(shell.role, "extension");
  assert.equal(shell.excludeFromContext, true);
  assert.match(JSON.stringify(shell.content), /!! echo X/u);
  assert.equal(python.role, "extension");
  assert.match(JSON.stringify(python.content), /\$ print\(2\)/u);
  for (const [name, args, details, text] of samples) {
    const [call, result] = blocks(items, name);
    assert.ok(call?.type === "toolCall" && result?.type === "toolResult", name);
    assert.equal(result.messageId, name);
    assert.equal(result.toolCallId, call.toolCallId);
    assert.equal(call.argumentsVerbatim, undefined);
    assert.deepEqual(call.arguments, args);
    if (name === "write") assert.equal(call.presentation, "reply");
    if (name === "mcp__internal_query" || name === "eval") {
      assert.equal(result.toolProjection, "mcp-v1");
      assert.equal(result.output, '{"apiKey":"[redacted]","tokensUsed":23}');
      assert.doesNotMatch(JSON.stringify(result), /never-public|YWJjZA==/u);
      assert.equal(JSON.stringify(result).split(png).length, 2);
    } else {
      assert.equal(result.toolProjection, "native-v1");
      assert.equal(result.output, text);
      if (name !== "computer") assert.deepEqual(result.data, details);
      else assert.deepEqual(result.data, { action: "screenshot", media: [
        { ...image, width: 1, height: 1 }, { type: "image", mimeType: "image/png", computerFrame: frame.computerFrame },
      ] });
    }
  }
});

test("cold history preserves write totals and reopens the correct nested plan across reused IDs", async t => {
  const planContent = "# Formal\n" + "x".repeat(250 * 1024);
  const write = { path: "src/a.ts", content: "a\n".repeat(125000) };
  const draft = { path: "local://alpha-plan.md", content: "# Draft" };
  const proposal = { tool: "propose", mode: "execute", exitCode: 0, inner: { title: "Alpha", planContent } };
  const entries = [message("question", null, { role: "user", content: "x".repeat(800 * 1024) })];
  for (const [id, name, args, details] of [
    ["file", "write", write, { resolvedPath: write.path }],
    ["draft", "write", draft, { resolvedPath: "C:/workspace/alpha-plan.md" }],
    ["proposal", "bash", { command: "propose" }, { toolCommands: [proposal] }],
  ] as const) {
    entries.push(message(id, entries.at(-1)!.id, { role: "assistant", content: [{ type: "toolCall", id: "same", name, arguments: args }] }));
    entries.push(message("r-" + id, id, { role: "toolResult", toolCallId: "same", toolName: name, details, content: [plain("ok")] }));
  }
  const { reader } = await fixture(t, entries);
  const page = await reader.readPage({ sessionId, limit: 50 });
  const [call, file] = blocks(page.items, "file");
  assert.ok(call?.type === "toolCall" && call.omissions?.arguments?.state === "deferred");
  assert.ok(file?.type === "toolResult" && !file.omissions?.data);
  assert.deepEqual(file.changesSummary?.files, [{ path: write.path, op: "create", add: 125001, del: 0 }]);
  const internal = blocks(page.items, "draft")[1];
  assert.ok(internal?.type === "toolResult");
  assert.deepEqual(internal.changesSummary?.files, []);
  const plan = blocks(page.items, "proposal")[1];
  assert.ok(plan?.type === "toolResult" && plan.omissions?.data?.state === "deferred");
  assert.equal((plan.data as { planSummary: { title: string } }).planSummary.title, "Alpha");
  const { ref, version } = plan.omissions.data.ref;
  const restored = await reader.readBlock({ sessionId: page.sessionId, ref, version });
  assert.deepEqual(JSON.parse(restored.text), { toolCommands: [proposal] });
});

test("a page's byte pressure never changes whether sanitized non-pixel metadata is readable", async t => {
  for (const target of [88, 512, 513]) for (const pixels of [false, true]) {
    const base = { apiKey: "[redacted]", field: "", ...(pixels && { media: [{ type: "image", mimeType: "image/png" }] }) };
    const field = "a".repeat(target - Buffer.byteLength(JSON.stringify(base)));
    const publicText = JSON.stringify({ ...base, field });
    const data = { apiKey: "private-value", field };
    const picture = { ...image, data: "A".repeat(184 * 1024) };
    const { reader } = await fixture(t, [
      message("lead", null, { role: "user", content: "x".repeat(800 * 1024) }),
      message("assistant", "lead", { role: "assistant", content: [{ type: "toolCall", id: "id", name: "inspect_image", arguments: {} }] }),
      message("result", "assistant", { role: "toolResult", toolCallId: "id", toolName: "inspect_image", details: data,
        content: pixels ? [picture] : [], isError: false }),
    ]);
    for (const limit of [1, 50]) {
      const page = await reader.readPage({ sessionId, limit });
      const tool = blocks(page.items, "assistant")[1];
      assert.ok(tool?.type === "toolResult");
      assert.equal(tool.sanitizations?.data?.hasRedactions, true);
      assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 768 * 1024);
      const input = { sessionId: page.sessionId, relocate: { itemId: "assistant", toolCallId: "id", part: "data" as const } };
      if (target <= 512) await assert.rejects(reader.readBlock(input), /unavailable/i);
      else {
        const read = await reader.readBlock(input);
        assert.equal(read.text, publicText);
        assert.equal(Buffer.byteLength(read.text), 513);
      }
    }
  }
});

test("standalone legacy job receipts remain addressable, with no guessing across duplicate candidates", async t => {
  const [_, receipt, complete] = job("X", "legacy", "job", null);
  const { reader, append } = await fixture(t, [
    { ...receipt, parentId: null },
    { ...complete, data: { ...complete.data, messageId: undefined } },
  ]);
  const read = async () => blocks((await reader.readPage({ sessionId })).items, receipt.id)[1];
  assert.equal((await read() as { output?: string }).output, "done X");
  await append({ ...receipt, id: "Y", parentId: complete.id });
  const first = await read();
  assert.ok(first?.type === "toolResult");
  assert.equal(first.output, "started X");
  assert.equal((first.data as { async: { state: string } }).async.state, "unknown");
});
