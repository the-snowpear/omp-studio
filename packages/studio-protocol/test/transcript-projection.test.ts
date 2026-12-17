import assert from "node:assert/strict";
import test from "node:test";
import {
  conversationRedactKey, extractBoundedChangesSummary, indexToolHistory, isMcpSource, isPublicFieldReadable,
  normalizePendingAsyncJob, probeRasterDimensions, sanitizeMcpPublicProjection, projectArchiveBodyAtoms, projectConversationJson,
  projectToolMediaCore, projectToolResultCore, projectUserMessageBlocks, publicField, publicRichText, shortenHomePath,
  toolOwnerKey, type JsonValue,
} from "../src/index.js";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZ8AAAAASUVORK5CYII=";
const image = { type: "image", mimeType: "image/png", data: png };
const text = (value: string) => ({ type: "text", text: value });

test("usage counts are type guarded, even under nested tokenUsage", () => {
  for (const key of ["tokensUsed", "tokenBudget", "remainingTokens", "max_tokens", "reasoningTokens", "cacheWriteTokens"]) {
    assert.equal(conversationRedactKey(key, 0), false);
    for (const value of ["Bearer key", -1, Number.NaN, Infinity, { secret: "value" }, []]) assert.ok(conversationRedactKey(key, value));
  }
  assert.equal(conversationRedactKey("tokenUsage", { input: 3, cache: { hit: 7 } }), false);
  assert.equal(conversationRedactKey("accessToken", 12), true);
  assert.deepEqual(projectConversationJson({ tokenBudget: 70, tokensUsed: 5, max_tokens: "private", apiKey: "private" }).value,
    { tokenBudget: 70, tokensUsed: 5, max_tokens: "[redacted]", apiKey: "[redacted]" });
});

test("user image placeholders and typed references stay in order and shed binary and secret extras", () => {
  assert.equal(shortenHomePath("C:\\Users\\x\\file", "C:\\Users\\x"), "~/file");
  assert.equal(shortenHomePath("/home/xy/abc", "/home/x"), "/home/xy/abc");
  assert.deepEqual(projectUserMessageBlocks([text("one"), image, text("two")]), [
    text("one"), { ...text(""), truncated: true, omissions: { text: { state: "unavailable", reason: "binary_image" } } }, text("two"),
  ]);
  const clean = publicRichText([{ type: "image", n: 1, blob: png }, { type: "secret", id: "ref", value: "private" } as never]);
  assert.deepEqual(clean, [{ type: "image", n: 1 }, { type: "secret", id: "ref" }]);
  const parts = projectArchiveBodyAtoms("$$IMG1$$ $$SEC1$$", "session", undefined, {
    resolveAtom: () => ({ type: "image", n: 1, blob: png }),
  });
  assert.deepEqual(Object.keys(parts.atomReferences!), ["$$IMG1$$"]);
  assert.equal(parts.richText?.at(-1), " $$SEC1$$");
  assert.equal(JSON.stringify(parts).includes(png), false);
});

test("raster sizes are read from bounded PNG, GIF, JPEG and WebP headers", () => {
  for (const [data, width, height] of [
    [Buffer.from(png, "base64"), 1, 1],
    [Buffer.from("47494638396134027800", "hex"), 564, 120],
    [Buffer.from("ffd8ffc0000708000c0009ffd9", "hex"), 9, 12],
    [Buffer.from("524946460000000057454250565038580a000000000000000800000b0000", "hex"), 9, 12],
  ] as const) assert.deepEqual(probeRasterDimensions(data), { width, height });
  const frame = { type: "image", computerFrame: { frameId: "f", sessionId: "s" } };
  const result = projectToolMediaCore([image, frame, { ...image, data: "*=" }], { status: "ok" });
  assert.deepEqual(result.data, { status: "ok", media: [{ ...image, width: 1, height: 1 }, { ...frame, mimeType: "image/png" }], mediaOmitted: 1 });
  assert.equal(result.sanitization?.mediaStripped, true);
  assert.equal(result.truncated, false);
  assert.equal(result.omission, undefined);
});

const segments = [{ tokenBudget: 4, accessToken: "secret-first" }, { nested: { apiKey: "secret-second" } }];
const rawContent = [
  ...segments.map(item => text(JSON.stringify(item))), image,
  { type: "audio", data: "QUJDRA==", mimeType: "audio/wav" },
  { type: "resource", resource: { uri: "artifact://7", blob: "RUZHSA==", mimeType: "application/octet-stream" } },
];
const mcp = { serverName: "my_server", mcpToolName: "get_value", rawContent, structuredContent: { result: segments } };

for (const path of ["direct", "toolCommands", "xdev", "deep"]) {
  test("one sanitized MCP projection covers text, structure and binary channels: " + path, () => {
    const command = { tool: "mcp__my_server_get_value", mode: "execute", exitCode: 0, inner: mcp };
    const details = path === "direct" ? mcp : path === "toolCommands" ? { toolCommands: [command] }
      : path === "xdev" ? { xdev: command } : { toolCommands: [{ tool: "bash", inner: { xdev: command } }] };
    const combined = segments.map(value => JSON.stringify(value)).join("\n\n");
    const block = projectToolResultCore({ toolName: path === "direct" ? command.tool : "bash", toolCallId: "x",
      content: [text("Error: " + combined + "\n\n[match limit reached]"), image],
      details: { ...details, meta: { limits: { matchLimit: { reached: 2 } } } },
    }, "x");
    assert.equal(block.toolProjection, "mcp-v1");
    assert.equal(block.truncated, undefined);
    assert.match(block.output!, /^Error: .*\[redacted\]/u);
    assert.match(block.output!, /match limit reached/u);
    assert.equal(block.sanitizations?.data?.hasRedactions, true);
    assert.equal(JSON.stringify(block).split(png).length, 2);
    const encoded = JSON.stringify(block);
    assert.doesNotMatch(encoded, /secret-first|secret-second|QUJDRA==|RUZHSA==/u);
    assert.match(encoded, /"mediaIndex":0/u);
    assert.match(encoded, /"byteLength":4/u);
    assert.ok(!publicField(block, "data")?.includes(png));
  });
}

test("full, fenced and single-key copies are regenerated without rewriting unrelated prose", () => {
  const structuredContent = { result: segments[0] };
  for (const value of [JSON.stringify(structuredContent), JSON.stringify(segments[0]), "```json\n" + JSON.stringify(structuredContent, null, 2) + "\n```"]) {
    const projection = projectToolMediaCore([text(value), text("unrelated prose")], { structuredContent, rawContent: [text(value)] });
    assert.doesNotMatch(JSON.stringify(projection), /secret-first/u);
    assert.match(projection.output!, /\[redacted\]/u);
    assert.match(projection.output!, /unrelated prose/u);
  }
  assert.equal(isMcpSource("lsp", { serverName: "typescript" }), false);
  assert.equal(projectToolMediaCore([text("symbols")], { serverName: "typescript" }).toolProjection, "native-v1");
});

test("a clipped MCP preview of unknown origin cannot open an unverified original attachment", () => {
  for (const meta of [{ truncation: { direction: "middle", artifactId: "raw-log" } }, { artifactError: "failed" }]) {
    const block = projectToolResultCore({ toolCallId: "c", toolName: "bash", content: [text("secret-first ... cut")],
      details: { toolCommands: [{ inner: { ...mcp, rawContent: undefined, meta } }] } }, "c");
    assert.equal(block.toolProjection, "mcp-summary");
    assert.doesNotMatch(JSON.stringify(block), /secret-first|raw-log/u);
    assert.equal(isPublicFieldReadable(block, "data"), false);
    assert.equal(block.output, undefined);
  }
});

test("the persisted pending state only survives a matching live job and preserves explicit empty output", () => {
  const row = projectToolResultCore({ details: { async: { state: "running", jobId: "j" } } }, "c");
  assert.equal(row.output, undefined);
  assert.equal(projectToolResultCore({ content: [text("")] }, "c").output, "");
  assert.equal(normalizePendingAsyncJob(row, false, true), row);
  assert.match(JSON.stringify(normalizePendingAsyncJob(row, false, false)), /"state":"unknown"/u);
});

test("a duplicate legacy job cannot claim two owners, while a named settlement can cross branches", () => {
  const entries = ["A", "B"].flatMap(id => [
    { id, type: "message", parentId: null, message: { role: "assistant", content: [{ type: "toolCall", id: "same", name: "bash" }] } },
    { id: "r" + id, type: "message", parentId: id, message: { role: "toolResult", toolCallId: "same", details: { async: { state: "running", jobId: "j" } } } },
  ]);
  const frame = { id: "f", type: "custom", parentId: "rB", customType: "job_result", data: {
    toolCallId: "same", result: { content: [text("done")], details: { async: { state: "completed", jobId: "j" } } },
  } };
  const legacy = indexToolHistory([...entries, frame]);
  for (const row of legacy.owners.values()) assert.equal(row.final, undefined);
  const named = indexToolHistory([...entries, { ...frame, data: { ...frame.data, messageId: "A" } }]);
  assert.deepEqual(named.owners.get(toolOwnerKey("A", "same"))?.final?.content, [text("done")]);
  assert.equal(named.owners.get(toolOwnerKey("B", "same"))?.final, undefined);
});

test("net changes beat nested attempts, previews and errors never invent line counts", () => {
  const edit = { mode: "execute", tool: "edit", exitCode: 0, inner: { path: "x.ts", diff: "-old\n+new" } };
  const summary = extractBoundedChangesSummary("bash", { changes: [edit], toolCommands: [edit, edit] });
  assert.deepEqual(summary, { state: "confirmed", files: [{ path: "x.ts", op: "update", add: 1, del: 1 }] });
  assert.deepEqual(extractBoundedChangesSummary("edit", { perFileResults: [] }, false, { path: "x.ts" }), { state: "empty", files: [] });
  const ast = { fileReplacements: [{ path: "src.ts", count: 2 }] };
  assert.equal(extractBoundedChangesSummary("ast_edit", { ...ast, applied: false })?.state, "preview");
  assert.deepEqual(extractBoundedChangesSummary("resolve", {
    action: "apply", sourceToolName: "ast_edit", sourceResultDetails: { ...ast, applied: true },
  }, true)?.files, [{ path: "src.ts", op: "update", replacements: 2, partial: true }]);
  const many: JsonValue = { perFileResults: Array.from({ length: 80 }, (_, i) => ({ path: "src/" + i + ".ts", diff: "+1" })) };
  const limited = extractBoundedChangesSummary("edit", many)!;
  assert.equal(limited.state, "incomplete");
  assert.equal(limited.files.length + limited.omittedFiles!, 80);
  assert.ok(Buffer.byteLength(JSON.stringify(limited)) <= 4096);
});

test("the standalone MCP projection neither exposes raw key-bearing details nor reintroduces stripped binary", () => {
  const projected = sanitizeMcpPublicProjection("mcp__a_echo", [text("Error: " + JSON.stringify(segments[0]) + "\n\nLSP Diagnostics (1):\ncheck")], {
    ...mcp, providerPayload: { password: "private payload" }, meta: { diagnostics: { messages: ["check"] } },
    toolCommands: [{ inner: { accessToken: "private nested" } }],
  });
  assert.doesNotMatch(JSON.stringify(projected), /secret-first|secret-second|QUJDRA==|RUZHSA==|private payload|private nested/u);
  assert.match(JSON.stringify(projected), /LSP Diagnostics/u);
});

test("clipped known copies can be rebuilt but never regain a raw attachment action", () => {
  const result = projectToolResultCore({
    toolName: "mcp__a_read", details: { ...mcp, meta: { truncation: { artifactId: "private-id", direction: "middle" } } },
    content: [text(JSON.stringify(segments[0]) + "\n\n[Use artifact://private-id]")],
  }, "read");
  assert.equal(result.toolProjection, "mcp-v1");
  assert.match(result.output!, /redacted/u);
  assert.doesNotMatch(JSON.stringify(result), /private-id|secret-first|secret-second/u);
});

test("shell dispatches use the first and final file contents only when there is no observed net change", () => {
  const edit = (oldText: string, newText: string, extra = {}) => ({
    tool: "edit", mode: "execute", exitCode: 0, inner: { path: "a.ts", oldText, newText, ...extra },
  });
  const one = edit("one", "two"), last = edit("two", "three");
  const summary = (toolCommands: unknown[], changes?: unknown[]) =>
    extractBoundedChangesSummary("bash", { toolCommands, changes })?.files;
  assert.deepEqual(summary([one, last]), [{ path: "a.ts", op: "update", add: 1, del: 1 }]);
  assert.deepEqual(summary([one, edit("two", "one")]), []);
  assert.deepEqual(summary([one, edit("two", "one", { op: "delete" })]),
    [{ path: "a.ts", op: "delete", partial: true }]);
  assert.deepEqual(summary([one, last], [edit("one", "three\nfour", { diff: "-one\n+three\n+four" })]),
    [{ path: "a.ts", op: "update", add: 2, del: 1 }]);
  assert.deepEqual(summary([edit("a\nb\nc\nd", "intermediate"), edit("intermediate", "a\nC\nc\nd\ne")], []),
    [{ path: "a.ts", op: "update", add: 2, del: 1 }]);
});

test("logical resource writes never masquerade as project files via resolved paths", () => {
  const resolvedPath = "C:\\workspace\\alpha-plan.md";
  for (const scheme of ["local", "xd", "omp", "cfg", "proc", "agent"]) {
    const path = scheme + "://alpha-plan.md";
    for (const args of [{ path }, { file_path: path }, { transportPath: path }]) {
      assert.deepEqual(extractBoundedChangesSummary("write", { resolvedPath }, false, args)?.files, []);
      assert.deepEqual(extractBoundedChangesSummary("edit", { resolvedPath, diff: "+internal" }, false, args)?.files, []);
    }
    assert.deepEqual(extractBoundedChangesSummary("edit", { perFileResults: [{ path, resolvedPath, diff: "+internal" }] })?.files, []);
    assert.deepEqual(extractBoundedChangesSummary("ast_edit", { applied: true, fileReplacements: [{ path: resolvedPath, count: 1 }] }, false, { path })?.files, []);
  }
  assert.deepEqual(extractBoundedChangesSummary("write", { resolvedPath }, false, { path: "alpha-plan.md", content: "x" })?.files,
    [{ path: "C:/workspace/alpha-plan.md", op: "create", add: 1, del: 0 }]);
});

test("the producer resolves a parent's net write, restoration and partial nested apply before fitting", () => {
  const write = (content: string) => ({ mode: "execute", tool: "write", exitCode: 0,
    args: { path: "same.ts", content }, inner: { resolvedPath: "same.ts" } });
  const one = write("one"), two = write("one\ntwo");
  const toolCommands = [one, two];
  assert.deepEqual(extractBoundedChangesSummary("bash", { changes: [two], toolCommands })?.files,
    [{ path: "same.ts", op: "create", add: 2, del: 0 }]);
  assert.deepEqual(extractBoundedChangesSummary("bash", { toolCommands }),
    { state: "confirmed", files: [{ path: "same.ts", op: "create", partial: true }] });
  const apply = { mode: "execute", tool: "resolve", exitCode: 1, inner: {
    action: "apply", sourceToolName: "ast_edit", sourceResultDetails: { applied: true, fileReplacements: [{ path: "other", count: 4 }] },
  } };
  const partial = { mode: "execute", tool: "edit", exitCode: 1, inner: { perFileResults: [
    { path: "landed", diff: "+yes" }, { path: "failed", errorText: "no" },
  ] } };
  assert.deepEqual(extractBoundedChangesSummary("bash", { exitCode: 1, toolCommands: [apply, partial] })?.files, [
    { path: "other", op: "update", replacements: 4, partial: true },
    { path: "landed", op: "update", add: 1, del: 0, partial: true },
  ]);
});
