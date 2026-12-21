import assert from "node:assert/strict";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import { appendFile, lstat, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { CHAT_SYSTEM_PROMPT_MAX_BYTES, CHAT_WORKSPACE_ID } from "@omp-studio/studio-protocol";
import {
  defaultOmpSessionsRoot,
  scanSessionCatalog,
  StudioSessionArchiveReader,
  StudioSessionArchiveService,
  StudioSessionDeleteService,
  SESSION_PIN_ID_MAX_CHARS,
  SESSION_PINS_MAX_BYTES,
  SESSION_PINS_MAX_ENTRIES,
} from "../src/index.js";

async function sessionFile(
  directory: string,
  name: string,
  header: Record<string, unknown>,
): Promise<string> {
  const path = join(directory, `${name}.jsonl`);
  await writeFile(path, `${JSON.stringify(header)}\n${JSON.stringify({ type: "message", message: { role: "user", content: "secret body" } })}\n`);
  return path;
}

function fixedTitleSlot(title: string): string {
  const slot = { type: "title", v: 1, title, updatedAt: "2026-08-24T00:00:00.000Z", pad: "" };
  slot.pad = " ".repeat(255 - Buffer.byteLength(JSON.stringify(slot)));
  return JSON.stringify(slot) + "\n";
}

test("catalog keeps persisted approval waits beyond the title prefix and clears nested waits on parent repair", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-studio-catalog-approval-"));
  const file = join(root, "approval.jsonl");
  const activityAt = "2026-08-23T03:00:00.000Z";
  const records = [
    { type: "session", id: "waiting", cwd: root, studioOrigin: "studio-host" },
    { type: "title", title: "Awaiting approval" },
    { type: "message", id: "user", parentId: null, message: { role: "user", content: "x".repeat(70000) } },
    { type: "custom", id: "ask", parentId: "user", customType: "tool_approval_requested", data: { toolCallId: "nested", parentToolCallId: "eval" } },
    { type: "message", id: "failed", parentId: "ask", timestamp: activityAt, message: { role: "assistant", stopReason: "error" } },
  ];
  await writeFile(file, records.map(row => JSON.stringify(row)).join("\n") + "\n");
  const options = { sessionsRoot: root, archiveRoot: join(root, "missing"), prefixBytes: 65536 };
  const workspaces = [{ workspaceId: "project", canonicalPath: root }];
  await scanSessionCatalog({ ...options, locate: { sessionId: "wait", workspaces, allowPrefix: true } });
  for (const locate of [{ sessionId: "waiting", workspaces }, { sessionIds: ["waiting"], workspaces }]) {
    const [entry] = (await scanSessionCatalog({ ...options, locate })).sessions;
    assert.deepEqual([entry?.lastActivityAt, entry?.waitingForApproval, entry?.lastTurnError], [activityAt, true, true]);
  }
  assert.equal((await scanSessionCatalog(options)).sessions[0]?.waitingForApproval, true);
  await writeFile(file, [...records, { type: "message", id: "repair", parentId: "ask", message: { role: "toolResult", toolCallId: "eval", content: "Interrupted" } }].map(row => JSON.stringify(row)).join("\n") + "\n");
  assert.equal((await scanSessionCatalog(options)).sessions[0]?.waitingForApproval, undefined);
});

test("approval badges follow the active branch and preserve it across late off-branch results", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-studio-catalog-branches-"));
  const file = join(root, "branches.jsonl");
  await writeFile(file, [
    { type: "session", id: "branches", studioOrigin: "studio-host" },
    { type: "message", id: "root", parentId: null, message: { role: "user", content: "start" } },
    { type: "custom", id: "old-ask", parentId: "root", customType: "tool_approval_requested", data: { toolCallId: "old-tool" } },
  ].map(row => JSON.stringify(row)).join("\n") + "\n");
  const options = { sessionsRoot: root, archiveRoot: join(root, "missing") };
  const waiting = async () => (await scanSessionCatalog(options)).sessions[0]?.waitingForApproval;
  assert.equal(await waiting(), true);
  await appendFile(file, JSON.stringify({ type: "message", id: "new-branch", parentId: "root", message: { role: "user", content: [{ type: "image", data: "A".repeat(3 * 1024 * 1024), mimeType: "image/png" }] } }) + "\n");
  assert.equal(await waiting(), undefined);
  await appendFile(file, JSON.stringify({ type: "message", id: "late", parentId: "old-ask", activeLeafId: "new-branch", message: { role: "toolResult", toolCallId: "unrelated", content: "late output" } }) + "\n");
  assert.equal(await waiting(), undefined);
  const request = JSON.stringify({ type: "custom", id: "new-ask", parentId: "new-branch", customType: "tool_approval_requested", data: { toolCallId: "current-tool" } });
  await appendFile(file, request.slice(0, 40));
  assert.equal(await waiting(), undefined);
  await appendFile(file, request.slice(40) + "\n");
  assert.equal(await waiting(), true);
  await appendFile(file, JSON.stringify({ type: "message", id: "new-result", parentId: "new-ask", message: { role: "toolResult", toolCallId: "current-tool", content: "done" } }) + "\n");
  assert.equal(await waiting(), undefined);
});

test("catalog tracks API-error stop state on the active branch and clears on recovery or abort", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-studio-catalog-error-"));
  const file = join(root, "error.jsonl");
  await writeFile(file, [
    { type: "session", id: "api-err", studioOrigin: "studio-host" },
    { type: "message", id: "u1", parentId: null, message: { role: "user", content: "hi" } },
    { type: "message", id: "a1", parentId: "u1", message: { role: "assistant", stopReason: "error", errorMessage: "429 rate limit", content: [] } },
    { type: "custom", id: "meta", parentId: "a1", customType: "note", data: {} },
  ].map(row => JSON.stringify(row)).join("\n") + "\n");
  const options = { sessionsRoot: root, archiveRoot: join(root, "missing") };
  const errored = async () => (await scanSessionCatalog(options)).sessions[0]?.lastTurnError;
  assert.equal(await errored(), true);
  // Switching to an aborted branch is not an API error.
  await appendFile(file, JSON.stringify({ type: "message", id: "a2", parentId: "u1", message: { role: "assistant", stopReason: "aborted", content: [] } }) + "\n");
  assert.equal(await errored(), undefined);
  // Returning to an error leaf restores the error marker.
  await appendFile(file, JSON.stringify({ type: "message", id: "a3", parentId: "u1", message: { role: "assistant", stopReason: "error", errorMessage: "500 upstream", content: [] } }) + "\n");
  assert.equal(await errored(), true);
  // A subsequent normal completion clears the error marker.
  await appendFile(file, JSON.stringify({ type: "message", id: "a4", parentId: "a3", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "ok" }] } }) + "\n");
  assert.equal(await errored(), undefined);
});

test("session catalog distinguishes Studio and CLI sessions and supports the visibility toggle", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-studio-catalog-"));
  const project = join(root, "--project--");
  await mkdir(project);
  await sessionFile(project, "studio", {
    type: "session",
    id: "studio-id",
    timestamp: "2026-08-11T00:00:00.000Z",
    cwd: "C:\\secret\\studio",
    title: "Studio chat",
    studioOrigin: "studio-host",
  });
  await sessionFile(project, "cli", {
    type: "session",
    id: "cli-id",
    timestamp: "2026-08-10T00:00:00.000Z",
    cwd: "C:\\secret\\cli",
    title: "CLI chat",
  });
  const studioOnly = await scanSessionCatalog({ sessionsRoot: root });
  assert.deepEqual(studioOnly.sessions.map((entry) => [entry.sessionId, entry.origin]), [["studio-id", "studio"]]);
  const all = await scanSessionCatalog({ sessionsRoot: root, includeCliSessions: true });
  assert.deepEqual(new Set(all.sessions.map((entry) => `${entry.sessionId}:${entry.origin}`)), new Set(["studio-id:studio", "cli-id:cli"]));
  assert.ok(!JSON.stringify(all).includes("C:\\secret"));
  assert.ok(!JSON.stringify(all).includes("secret body"));
});

test("session catalog links forks to their source session without exposing its file", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-studio-catalog-forks-"));
  const sourceFile = "C:\\secret\\sessions\\--p--\\2026-08-10T00-00-00-000Z_0196a1b2-source.jsonl";
  const header = (id: string, extra: Record<string, unknown>) => ({ type: "session", id, studioOrigin: "studio-host", ...extra });
  await sessionFile(root, "source", header("0196a1b2-source", {}));
  await sessionFile(root, "studio-fork", header("studio-fork", { parentSession: sourceFile }));
  await sessionFile(root, "cli-fork", header("cli-fork", { parentSession: "0196a1b2-source" }));
  await sessionFile(root, "continued", header("continued", { parentSession: "0196a1b2-source", continuationOf: "0196a1b2-source" }));
  const { sessions } = await scanSessionCatalog({ sessionsRoot: root, archiveRoot: join(root, "missing") });
  const parents = Object.fromEntries(sessions.map(entry => [entry.sessionId, entry.forkedFromSessionId]));
  assert.deepEqual(parents, { "0196a1b2-source": undefined, "studio-fork": "0196a1b2-source", "cli-fork": "0196a1b2-source", continued: undefined });
  assert.ok(!JSON.stringify(sessions).includes("secret"));
});

test("session catalog hides Runtime metadata-only sessions until the first message", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-studio-catalog-empty-"));
  const project = join(root, "--project--");
  await mkdir(project);
  const path = join(project, "empty.jsonl");
  const metadata = [
    JSON.stringify({ type: "title", v: 1, title: "", pad: "" }),
    JSON.stringify({ type: "session", id: "empty-id", timestamp: "2026-08-24T00:00:00.000Z", studioOrigin: "studio-host" }),
    JSON.stringify({ type: "model_change", provider: "test", modelId: "test" }),
    JSON.stringify({ type: "thinking_level_change", thinkingLevel: "medium" }),
  ];
  await writeFile(path, `${metadata.join("\n")}\n`);

  const empty = await scanSessionCatalog({ sessionsRoot: root });
  assert.deepEqual(empty.sessions, []);
  assert.deepEqual(empty.diagnostics, []);

  await writeFile(path, `${metadata.join("\n")}\n${JSON.stringify({ type: "message", message: { role: "user", content: "hello" } })}\n`);
  const started = await scanSessionCatalog({ sessionsRoot: root });
  assert.deepEqual(started.sessions.map((entry) => entry.sessionId), ["empty-id"]);
});

test("lists and prefix lookups find the first public message beyond the header in live and archived sessions", async t => {
  const root = await mkdtemp(join(tmpdir(), "omp-studio-catalog-prefix-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sessionsRoot = join(root, "sessions");
  const archiveRoot = join(root, "archive");
  await Promise.all([mkdir(sessionsRoot), mkdir(archiveRoot)]);
  const options = { sessionsRoot, archiveRoot };
  const workspaces = [{ workspaceId: "ws", canonicalPath: root }];
  const at = "2026-12-20T15:00:00.000Z";
  const user = JSON.stringify({ type: "message", id: "u", timestamp: at, message: { role: "user", content: "hello" } });
  const injected = JSON.stringify({ type: "message", message: { role: "user", content: "x".repeat(80_000), synthetic: true } });
  const custom = JSON.stringify({ type: "custom_message", display: true, customType: "advisor", content: "review" });
  const visible: string[] = [];
  for (const [name, offset, body, show] of [
    ["issue", 118_461, user + "\n", true],
    ["boundary", 64 * 1024, user, true],
    ["split", 64 * 1024 - 5, custom + "\n", true],
    ["chat", 1024 * 1024, injected + "\n" + user + "\n", true],
    ["empty", 320_000, "", false],
    ["hidden", 118_461, injected + "\n", false],
    ["split-hidden", 16 * 1024, injected + "\n", false],
  ] as const) {
    for (const archived of [false, true]) {
      const id = "project-" + name + (archived ? "-archive" : "");
      const header = fixedTitleSlot(id) + JSON.stringify({
        type: "session", id, cwd: root, studioOrigin: "studio-host", ...(name === "chat" && { studioSessionKind: "chat" }),
      }) + "\n";
      const head = { type: "custom", customType: "committed-head", data: { systemPrompt: [""] } };
      head.data.systemPrompt[0] = "x".repeat(offset - Buffer.byteLength(header + JSON.stringify(head) + "\n"));
      const transcript = header + JSON.stringify(head) + "\n" + body;
      if (archived) await writeFile(join(archiveRoot, id + ".jsonl.gz"), gzipSync(transcript));
      else await writeFile(join(sessionsRoot, id + ".jsonl"), transcript);
      if (show) visible.push(id);
    }
  }
  visible.sort();
  const prefix = await scanSessionCatalog({ ...options, locate: { sessionId: "project-", allowPrefix: true, workspaces } });
  assert.deepEqual(prefix.sessions.map(row => row.sessionId).sort(), visible);
  const list = await scanSessionCatalog(options);
  assert.deepEqual(list.sessions.map(row => row.sessionId).sort(), visible);
  assert.equal(list.sessions.find(row => row.sessionId === "project-issue")?.lastActivityAt, at);
  const exact = await scanSessionCatalog({ ...options, locate: { sessionId: "project-empty", workspaces } });
  assert.equal(exact.sessions[0]?.sessionId, "project-empty");
});

test("locates exact session IDs in registered workspaces, including the cold archive", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-studio-catalog-locate-"));
  const projects = ["one", "two", "unregistered"].map(name => join(root, name));
  const sessions = join(root, "sessions");
  const archive = join(root, "archive", "sessions");
  await mkdir(sessions);
  await mkdir(archive, { recursive: true });
  await sessionFile(sessions, "one", { type: "session", id: "same-id", cwd: projects[0], title: "First" });
  await sessionFile(sessions, "unknown", { type: "session", id: "same-id", cwd: projects[2] });
  await sessionFile(sessions, "different", { type: "session", id: "same-id-other", cwd: projects[1] });
  await writeFile(join(archive, "two.jsonl.gz"), gzipSync([
    JSON.stringify({ type: "session", id: "same-id", cwd: projects[1], title: "Second" }),
    JSON.stringify({ type: "message", message: { role: "user", content: "archived" } }),
  ].join("\n") + "\n"));
  const result = await scanSessionCatalog({
    sessionsRoot: sessions, archiveRoot: archive, includeCliSessions: true,
    locate: { sessionId: "same-id", workspaces: [
      { workspaceId: "ws-one", canonicalPath: projects[0]! },
      { workspaceId: "ws-two", canonicalPath: projects[1]! },
    ] },
  });
  assert.deepEqual(result.sessions.map(entry => [entry.workspaceId, entry.title, entry.archived]).sort(), [
    ["ws-one", "First", false], ["ws-two", "Second", true],
  ]);
  assert.ok(!JSON.stringify(result).includes("unregistered"));
  const batch = await scanSessionCatalog({
    sessionsRoot: sessions, archiveRoot: archive, includeCliSessions: true,
    locate: { sessionIds: ["same-id", "same-id-other"], workspaces: [
      { workspaceId: "ws-one", canonicalPath: projects[0]! },
      { workspaceId: "ws-two", canonicalPath: projects[1]! },
    ] },
  });
  assert.deepEqual(batch.sessions.map(entry => [entry.workspaceId, entry.sessionId]).sort(), [
    ["ws-one", "same-id"], ["ws-two", "same-id"], ["ws-two", "same-id-other"],
  ]);
});

test("locate hides metadata-only prefix matches but keeps exact and batch provisional lookups", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-studio-catalog-locate-empty-"));
  const project = join(root, "project");
  await mkdir(project);
  const metadata = [
    JSON.stringify({ type: "title", v: 1, title: "", pad: "" }),
    JSON.stringify({ type: "session", id: "fresh-id", timestamp: "2026-08-24T00:00:00.000Z", cwd: project, studioOrigin: "studio-host" }),
    JSON.stringify({ type: "model_change", provider: "test", modelId: "test" }),
  ];
  await writeFile(join(project, "fresh.jsonl"), `${metadata.join("\n")}\n`);
  await sessionFile(project, "started", { type: "session", id: "fresh-started", cwd: project, studioOrigin: "studio-host" });
  const options = { sessionsRoot: root, includeCliSessions: true };
  const workspaces = [{ workspaceId: "ws-one", canonicalPath: project }];
  const hidden = await scanSessionCatalog(options);
  assert.deepEqual(hidden.sessions.map(entry => entry.sessionId), ["fresh-started"]);

  const prefix = { sessionId: "FRESH-", allowPrefix: true, workspaces };
  const populated = await scanSessionCatalog({ ...options, locate: prefix });
  assert.deepEqual(populated.sessions.map(entry => entry.sessionId), ["fresh-started"]);
  const emptyOnly = await scanSessionCatalog({ ...options, locate: { ...prefix, sessionId: "fresh-i" } });
  assert.deepEqual(emptyOnly.sessions, []);
  const includeEmpty = await scanSessionCatalog({ ...options, includeEmptySessions: true, locate: prefix });
  assert.deepEqual(includeEmpty.sessions.map(entry => entry.sessionId).sort(), ["fresh-id", "fresh-started"]);

  for (const locate of [
    { sessionId: "fresh-id", workspaces },
    { sessionIds: ["fresh-id"], workspaces },
    { sessionId: "FRESH-ID", allowPrefix: true, workspaces },
  ]) {
    const located = await scanSessionCatalog({ ...options, locate });
    assert.deepEqual(located.sessions.map(entry => [entry.sessionId, entry.workspaceId, entry.archived]), [["fresh-id", "ws-one", false]]);
  }
});

test("session catalog handles title slots, unknown origins, duplicates, corruption, oversize, and symlinks", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "omp-studio-catalog-edge-"));
  const project = join(root, "project");
  await mkdir(project);
  await writeFile(join(project, "title-slot.jsonl"), [
    JSON.stringify({ type: "title", v: 1, title: "slot", updatedAt: "2026-08-11T00:00:00.000Z", pad: "" }),
    JSON.stringify({ type: "session", id: "unknown-id", timestamp: "bad", studioOrigin: "future-studio" }),
    JSON.stringify({ type: "message", message: { role: "user", content: "hello" } }),
  ].join("\n"));
  await sessionFile(project, "duplicate-a", { type: "session", id: "duplicate", studioOrigin: "studio-host" });
  await sessionFile(project, "duplicate-b", { type: "session", id: "duplicate", studioOrigin: "studio-host" });
  await writeFile(join(project, "corrupt.jsonl"), "not json\n");
  await writeFile(join(project, "large.jsonl"), "x".repeat(1024));
  const target = await sessionFile(project, "target", { type: "session", id: "target", studioOrigin: "studio-host" });
  if (process.platform === "win32") {
    try {
      await symlink(target, join(project, "linked.jsonl"), "file");
    } catch {
      t.diagnostic("Windows symlink privilege unavailable; symlink branch skipped");
    }
  } else {
    await symlink(target, join(project, "linked.jsonl"));
  }
  const result = await scanSessionCatalog({ sessionsRoot: root, includeCliSessions: true, maxSessionBytes: 512 });
  assert.equal(result.sessions.filter((entry) => entry.sessionId === "duplicate").length, 1);
  assert.equal(result.sessions.find((entry) => entry.sessionId === "unknown-id")?.origin, "unknown");
  assert.equal(result.sessions.find((entry) => entry.sessionId === "unknown-id")?.title, "slot");
  assert.ok(result.diagnostics.some((item) => item.code === "DUPLICATE_SESSION_ID"));
  assert.ok(result.diagnostics.some((item) => item.code === "CORRUPT_SKIPPED"));
  assert.ok(result.diagnostics.some((item) => item.code === "OVERSIZE_SKIPPED"));
});

test("session catalog filters by allowedCwd without exposing the path", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-studio-catalog-cwd-"));
  const project = join(root, "project");
  await mkdir(project);
  const allowed = join(root, "workspace-a");
  const other = join(root, "workspace-b");
  await sessionFile(project, "local", {
    type: "session",
    id: "local-id",
    timestamp: "2026-08-11T00:00:00.000Z",
    cwd: allowed,
    title: "Local chat",
    studioOrigin: "studio-host",
  });
  await sessionFile(project, "foreign", {
    type: "session",
    id: "foreign-id",
    timestamp: "2026-08-11T00:00:00.000Z",
    cwd: other,
    title: "Other workspace",
    studioOrigin: "studio-host",
  });
  const filtered = await scanSessionCatalog({ sessionsRoot: root, allowedCwd: allowed });
  assert.deepEqual(filtered.sessions.map((entry) => entry.sessionId), ["local-id"]);
  assert.ok(!JSON.stringify(filtered).includes(other));
  assert.ok(!JSON.stringify(filtered).includes("workspace-b"));
});

test("session catalog reports an unavailable root without exposing it", async () => {
  const result = await scanSessionCatalog({ sessionsRoot: join(tmpdir(), "missing-omp-session-root") });
  assert.deepEqual(result.sessions, []);
  assert.deepEqual(result.diagnostics, [{ code: "ROOT_UNAVAILABLE", count: 1 }]);
  assert.ok(!JSON.stringify(result).includes("missing-omp-session-root"));
  assert.match(defaultOmpSessionsRoot({ OMP_AGENT_DIR: "C:\\omp-profile\\agent" }), /sessions$/u);
});

test("session catalog keeps last-conversation time stable when opening disposes append Runtime markers", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-studio-catalog-tail-"));
  const project = join(root, "--project--");
  await mkdir(project);
  const { utimes } = await import("node:fs/promises");

  const message = (role: string, timestamp: string) => JSON.stringify({ type: "message", id: `m-${role}`, parentId: "s", timestamp, message: { role, content: `${role} text` } });
  const marker = (customType: string, timestamp: string) => JSON.stringify({ type: "custom", customType, id: `c-${customType}`, parentId: "s", timestamp, data: "{}", runtime: "{}" });

  const alpha = join(project, "alpha.jsonl");
  const beta = join(project, "beta.jsonl");
  const alphaHeader = JSON.stringify({ type: "session", id: "alpha-id", timestamp: "2026-08-01T00:00:00.000Z", cwd: "C:\\alpha", studioOrigin: "studio-host" });
  const betaHeader = JSON.stringify({ type: "session", id: "beta-id", timestamp: "2026-08-02T00:00:00.000Z", cwd: "C:\\beta", studioOrigin: "studio-host" });
  await writeFile(alpha, `${alphaHeader}\n${message("user", "2026-08-03T00:00:00.000Z")}\n${message("assistant", "2026-08-03T01:00:00.000Z")}\n`);
  await writeFile(beta, `${betaHeader}\n${message("user", "2026-08-04T00:00:00.000Z")}\n${message("assistant", "2026-08-04T01:00:00.000Z")}\n`);
  // Fixed mtimes: beta's conversation is newer than alpha's.
  await utimes(alpha, new Date("2026-08-03T02:00:00.000Z"), new Date("2026-08-03T02:00:00.000Z"));
  await utimes(beta, new Date("2026-08-04T02:00:00.000Z"), new Date("2026-08-04T02:00:00.000Z"));

  const byId = new Map((await scanSessionCatalog({ sessionsRoot: root })).sessions.map((entry) => [entry.sessionId, entry]));
  assert.equal(byId.get("alpha-id")?.lastActivityAt, "2026-08-03T01:00:00.000Z");
  assert.equal(byId.get("beta-id")?.lastActivityAt, "2026-08-04T01:00:00.000Z");

  // Opening then disposing alpha appends markers that bump its mtime past
  // beta's, exactly like the Runtime's session_exit records.
  await writeFile(alpha, `${alphaHeader}\n${message("user", "2026-08-03T00:00:00.000Z")}\n${message("assistant", "2026-08-03T01:00:00.000Z")}\n${marker("eval-state-context", "2026-08-09T00:00:00.000Z")}\n${marker("session_exit", "2026-08-09T01:00:00.000Z")}\n`);
  const reshuffled = await scanSessionCatalog({ sessionsRoot: root });
  assert.deepEqual(reshuffled.sessions.map((entry) => entry.sessionId), ["beta-id", "alpha-id"]);
  assert.equal(reshuffled.sessions.find((entry) => entry.sessionId === "alpha-id")?.lastActivityAt, "2026-08-03T01:00:00.000Z");

  // A real new message still moves the session forward.
  await writeFile(alpha, `${alphaHeader}\n${message("user", "2026-08-03T00:00:00.000Z")}\n${message("assistant", "2026-08-03T01:00:00.000Z")}\n${marker("session_exit", "2026-08-09T01:00:00.000Z")}\n${message("assistant", "2026-08-10T00:00:00.000Z")}\n`);
  const advanced = await scanSessionCatalog({ sessionsRoot: root });
  assert.deepEqual(advanced.sessions.map((entry) => entry.sessionId), ["alpha-id", "beta-id"]);
  assert.equal(advanced.sessions.find((entry) => entry.sessionId === "alpha-id")?.lastActivityAt, "2026-08-10T00:00:00.000Z");

  // Displayed custom messages count; hidden ones (display:false) do not.
  const gamma = join(project, "gamma.jsonl");
  const gammaHeader = JSON.stringify({ type: "session", id: "gamma-id", timestamp: "2026-08-05T00:00:00.000Z", cwd: "C:\\gamma", studioOrigin: "studio-host" });
  const hiddenCustom = JSON.stringify({ type: "custom_message", customType: "eval-state-context", content: "hidden", display: false, id: "g1", parentId: "s", timestamp: "2026-08-06T00:00:00.000Z" });
  const shownCustom = JSON.stringify({ type: "custom_message", customType: "todo-nudge", content: "shown", display: true, id: "g2", parentId: "s", timestamp: "2026-08-06T01:00:00.000Z" });
  await writeFile(gamma, `${gammaHeader}\n${hiddenCustom}\n${message("user", "2026-08-05T01:00:00.000Z")}\n${shownCustom}\n`);
  const gammaScan = await scanSessionCatalog({ sessionsRoot: root });
  assert.equal(gammaScan.sessions.find((entry) => entry.sessionId === "gamma-id")?.lastActivityAt, "2026-08-06T01:00:00.000Z");
});

test("session catalog reads global pins and degrades safely for missing, corrupt, and stale ids", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-studio-catalog-pins-"));
  const sessionsRoot = join(root, "sessions");
  const project = join(sessionsRoot, "project");
  await mkdir(project, { recursive: true });
  await sessionFile(project, "pinned", {
    type: "session",
    id: "pinned-id",
    timestamp: "2026-08-11T00:00:00.000Z",
    cwd: "C:\\workspace",
    title: "Pinned chat",
    studioOrigin: "studio-host",
  });
  await sessionFile(project, "ordinary", {
    type: "session",
    id: "ordinary-id",
    timestamp: "2026-08-10T00:00:00.000Z",
    cwd: "C:\\workspace",
    title: "Ordinary chat",
    studioOrigin: "studio-host",
  });

  await writeFile(join(root, "session-pins.json"), JSON.stringify(["pinned-id", "stale-id"]));
  const pinned = await scanSessionCatalog({ sessionsRoot, agentDir: root });
  const byId = new Map(pinned.sessions.map((entry) => [entry.sessionId, entry]));
  assert.equal(byId.get("pinned-id")?.pinned, true);
  assert.equal(byId.get("ordinary-id")?.pinned, false);
  assert.equal(byId.has("stale-id"), false);

  await writeFile(join(root, "session-pins.json"), "not-json");
  const corrupt = await scanSessionCatalog({ sessionsRoot, agentDir: root });
  assert.equal(corrupt.sessions.some((entry) => entry.pinned), false);

  const missing = await scanSessionCatalog({ sessionsRoot, agentDir: join(root, "missing-agent") });
  assert.equal(missing.sessions.some((entry) => entry.pinned), false);
  assert.ok(!JSON.stringify(missing).includes("session-pins.json"));

  await writeFile(join(root, "session-pins.json"), Buffer.alloc(SESSION_PINS_MAX_BYTES + 1, 0x20));
  const oversize = await scanSessionCatalog({ sessionsRoot, agentDir: root });
  assert.equal(oversize.sessions.some((entry) => entry.pinned), false);

  await writeFile(
    join(root, "session-pins.json"),
    JSON.stringify(Array.from({ length: SESSION_PINS_MAX_ENTRIES + 1 }, (_, index) => `session-${index}`)),
  );
  const tooMany = await scanSessionCatalog({ sessionsRoot, agentDir: root });
  assert.equal(tooMany.sessions.some((entry) => entry.pinned), false);

  await writeFile(
    join(root, "session-pins.json"),
    JSON.stringify(["pinned-id", "x".repeat(SESSION_PIN_ID_MAX_CHARS + 1)]),
  );
  const longId = await scanSessionCatalog({ sessionsRoot, agentDir: root });
  assert.equal(longId.sessions.some((entry) => entry.pinned), false);
});

test("session catalog scans the cold-archive tree and marks gz members archived", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-studio-catalog-arch-"));
  const project = join(root, "--project--");
  const archiveProject = join(root, "archive", "sessions", "--project--");
  await mkdir(project, { recursive: true });
  await mkdir(archiveProject, { recursive: true });
  await sessionFile(project, "live", {
    type: "session",
    id: "live-id",
    cwd: "C:\secret\live",
    title: "Live chat",
    studioOrigin: "studio-host",
  });
  await writeFile(
    join(archiveProject, "2026-08-15T00-00-00-000Z_old.jsonl.gz"),
    gzipSync(Buffer.from(
      [
        JSON.stringify({ type: "title", v: 1, title: "Archived chat", updatedAt: "2026-08-15T00:00:00.000Z", pad: "" }),
        JSON.stringify({ type: "session", id: "archived-id", timestamp: "2026-08-15T00:00:00.000Z", cwd: "C:\secret\live", studioOrigin: "studio-host" }),
        JSON.stringify({ type: "message", message: { role: "user", content: "hello" } }),
      ].join("\n") + "\n",
      "utf8",
    )),
  );
  const result = await scanSessionCatalog({ sessionsRoot: root, archiveRoot: join(root, "archive", "sessions"), includeCliSessions: true, allowedCwd: "C:\secret\live" });
  const byId = new Map(result.sessions.map((entry) => [entry.sessionId, entry]));
  assert.equal(byId.get("live-id")?.archived, false);
  assert.equal(byId.get("archived-id")?.archived, true);
  assert.equal(byId.get("archived-id")?.title, "Archived chat");
  assert.ok(!JSON.stringify(result).includes("C:\secret"));
});

test("session catalog prefers live title slots and title_change entries over stale header titles and refreshes untitled live slots", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-studio-catalog-live-title-"));
  const project = join(root, "--project--");
  await mkdir(project, { recursive: true });

  // Case 1: Fixed-width 256-byte title slot updated in place while file size and mtime stay identical.
  const liveFile = join(project, "live-slot.jsonl");
  const restLines = [
    JSON.stringify({ type: "session", id: "slot-session", timestamp: "2026-08-24T00:00:00.000Z", studioOrigin: "studio-host" }),
    JSON.stringify({ type: "message", message: { role: "user", content: "review session title pipeline" } }),
  ].join("\n") + "\n";
  await writeFile(liveFile, fixedTitleSlot("") + restLines);
  const { utimes } = await import("node:fs/promises");
  const fixedTime = new Date("2026-08-24T00:00:05.000Z");
  await utimes(liveFile, fixedTime, fixedTime);

  const initialScan = await scanSessionCatalog({ sessionsRoot: root });
  assert.equal(initialScan.sessions.find((entry) => entry.sessionId === "slot-session")?.title, undefined);

  await writeFile(liveFile, fixedTitleSlot("Updated in-place slot title") + restLines);
  await utimes(liveFile, fixedTime, fixedTime);

  const updatedScan = await scanSessionCatalog({ sessionsRoot: root });
  assert.equal(updatedScan.sessions.find((entry) => entry.sessionId === "slot-session")?.title, "Updated in-place slot title");

  // Case 2: Populated title slot overrides an older header.title, and title_change overrides an empty slot.
  await writeFile(join(project, "slot-overrides-header.jsonl"), [
    JSON.stringify({ type: "title", v: 1, title: "Renamed title", updatedAt: "2026-08-24T00:01:00.000Z", pad: "" }),
    JSON.stringify({ type: "session", id: "override-session", title: "Old header title", studioOrigin: "studio-host" }),
    JSON.stringify({ type: "message", message: { role: "user", content: "hello" } }),
  ].join("\n") + "\n");
  await writeFile(join(project, "title-change-fallback.jsonl"), [
    JSON.stringify({ type: "title", v: 1, title: "", updatedAt: "2026-08-24T00:00:00.000Z", pad: "" }),
    JSON.stringify({ type: "session", id: "change-session", studioOrigin: "studio-host" }),
    JSON.stringify({ type: "message", message: { role: "user", content: "hello" } }),
    JSON.stringify({ type: "title_change", title: "Mid-turn appended title", source: "auto" }),
  ].join("\n") + "\n");

  const finalScan = await scanSessionCatalog({ sessionsRoot: root });
  const byId = new Map(finalScan.sessions.map((entry) => [entry.sessionId, entry.title]));
  assert.equal(byId.get("override-session"), "Renamed title");
  assert.equal(byId.get("change-session"), "Mid-turn appended title");
});

test("catalog caches old untitled sessions and empty shells while refreshing active title slots immediately", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "omp-studio-catalog-cache-"));
  let clock = Date.now();
  const activeTime = new Date(clock);
  const oldTime = new Date(clock - 60_000);
  const header = (id: string) => JSON.stringify({ type: "session", id, cwd: root, studioOrigin: "studio-host" }) + "\n";
  const slot = (title: string) => JSON.stringify({ type: "title", title, pad: " ".repeat(220 - title.length) }) + "\n";
  const message = JSON.stringify({ type: "message", message: { role: "user", content: "hello" } }) + "\n";
  const active = join(root, "active.jsonl");
  const empty = join(root, "fresh-empty.jsonl");
  try {
    for (let index = 0; index < 3; index += 1) {
      for (const withMessage of [false, true]) {
        const id = `old-${index}-${withMessage}`;
        const file = join(root, `${id}.jsonl`);
        await writeFile(file, header(id) + (withMessage ? message : ""));
        await fsPromises.utimes(file, oldTime, oldTime);
      }
    }
    await writeFile(active, slot("") + header("active") + message);
    await writeFile(empty, header("fresh-empty"));
    await fsPromises.utimes(active, activeTime, activeTime);
    await fsPromises.utimes(empty, activeTime, activeTime);

    const opened: string[] = [];
    const open = fsPromises.open;
    t.mock.method(fsPromises, "open", (...args: Parameters<typeof open>) => {
      opened.push(String(args[0]));
      return open(...args);
    });
    const streams = t.mock.method(fs, "createReadStream");
    t.mock.method(Date, "now", () => clock);
    syncBuiltinESMExports();
    const options = { sessionsRoot: root };
    const located = await scanSessionCatalog({ ...options, locate: {
      sessionId: "OLD-", allowPrefix: true, workspaces: [{ workspaceId: "project", canonicalPath: root }],
    } });
    assert.equal(located.sessions.length, 3, "prefix lookup excludes the three metadata-only shells");
    assert.equal(streams.mock.callCount(), 0, "even a cold prefix lookup only reads bounded headers");
    assert.equal((await scanSessionCatalog(options)).sessions.length, 4);
    const initialOpens = opened.length;
    const initialStreams = streams.mock.callCount();
    await scanSessionCatalog(options);
    assert.deepEqual(opened.slice(initialOpens), [active], "only the active untitled conversation rereads its header");
    assert.equal(streams.mock.callCount(), initialStreams, "unchanged history does not replay transcript bodies");

    await writeFile(active, slot("Immediate title") + header("active") + message);
    await fsPromises.utimes(active, activeTime, activeTime);
    assert.equal((await scanSessionCatalog(options)).sessions.find(entry => entry.sessionId === "active")?.title, "Immediate title");

    const beforeRecheck = opened.length;
    clock += 2_000;
    await scanSessionCatalog(options);
    assert.deepEqual(opened.slice(beforeRecheck), [empty], "fresh empty shells recheck after the debounce window");
    clock += 14_000;
    const beforeOldScan = opened.length;
    await scanSessionCatalog(options);
    assert.equal(opened.length, beforeOldScan, "empty shells stop rereading once outside the active window");
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    await fsPromises.rm(root, { recursive: true, force: true });
  }
});

test("a Chat whose header ends at the prefix boundary remains visible after its first message", async t => {
  const sessionsRoot = await mkdtemp(join(tmpdir(), "omp-studio-chat-boundary-"));
  t.after(() => rm(sessionsRoot, { recursive: true, force: true }));
  const title = fixedTitleSlot("At the boundary");
  const header = { type: "session", id: "boundary", studioOrigin: "studio-host", studioSessionKind: "chat",
    studioChatSystemPrompt: { mode: "custom", text: "" } };
  const remaining = 64 * 1024 - Buffer.byteLength(title + JSON.stringify(header) + "\n");
  // JSON encodes a control character as six bytes. Fill the rest with literal ASCII.
  header.studioChatSystemPrompt.text = "\u0001".repeat(Math.floor(remaining / 6)) + "x".repeat(remaining % 6);
  const file = join(sessionsRoot, "boundary.jsonl");
  await writeFile(file, title + JSON.stringify(header) + "\n");
  assert.deepEqual((await scanSessionCatalog({ sessionsRoot })).sessions, []);
  await appendFile(file, JSON.stringify({ type: "message", message: { role: "user", content: "hello" } }) + "\n");
  assert.deepEqual((await scanSessionCatalog({ sessionsRoot })).sessions.map(row => row.sessionId), ["boundary"]);
});

for (const hasTitleSlot of [false, true]) {
  test(`a Chat with a long custom prompt can be located, archived, read and deleted (title slot: ${hasTitleSlot})`, async t => {
    const root = await mkdtemp(join(tmpdir(), "omp-studio-chat-catalog-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const cwd = join(root, "chat", "work");
    const sessionsRoot = join(root, "sessions");
    const archiveRoot = join(root, "archive");
    await mkdir(cwd, { recursive: true });
    await mkdir(sessionsRoot);
    const sessionId = "chat-long-prompt";
    const transcript = join(sessionsRoot, sessionId + ".jsonl");
    const titleSlot = hasTitleSlot ? fixedTitleSlot("Long custom prompt") : "";
    await writeFile(transcript, titleSlot + [
      { type: "session", id: sessionId, version: 3, cwd, studioOrigin: "studio-host", studioSessionKind: "chat",
        studioChatSystemPrompt: { mode: "custom", text: "\u0001".repeat(CHAT_SYSTEM_PROMPT_MAX_BYTES) } },
      { type: "message", id: "m1", parentId: null, message: { role: "user", content: "hello" } },
    ].map(record => JSON.stringify(record)).join("\n") + "\n");
    const settings = { sessionsRoot, archiveRoot, allowedCwd: cwd };
    const workspaces = [{ workspaceId: CHAT_WORKSPACE_ID, canonicalPath: cwd }];
    const located = await scanSessionCatalog({ sessionsRoot, archiveRoot,
      locate: { sessionId: "chat-long", allowPrefix: true, workspaces },
    });
    assert.deepEqual(located.sessions.map(row => [row.sessionId, row.workspaceId, row.sessionKind]), [
      [sessionId, CHAT_WORKSPACE_ID, "chat"],
    ]);
    assert.equal("chatSystemPrompt" in located.sessions[0]!, false);

    const archive = new StudioSessionArchiveService(settings);
    await archive.archive(sessionId, { skipWriteGrace: true });
    await assert.rejects(() => lstat(transcript), { code: "ENOENT" });
    const reader = new StudioSessionArchiveReader(settings);
    const page = await reader.readPage({ sessionId });
    assert.equal(page.items.length, 1);
    assert.equal(page.items[0]?.kind, "message");
    assert.equal((await scanSessionCatalog(settings)).sessions[0]?.sessionKind, "chat");

    await new StudioSessionDeleteService(settings).delete(sessionId, { archivedOnly: true });
    assert.deepEqual((await scanSessionCatalog(settings)).sessions, []);
  });
}

test("catalog follows native fork origins and updates sibling leaves after append", async () => {
  const root = await mkdtemp(join(tmpdir(), "studio-lineage-"));
  try {
    const source = join(root, "source.jsonl"), child = join(root, "fork.jsonl");
    const user = (id: string, parentId: string | null, content: string) => ({ type: "message", id, parentId, timestamp: "2026-11-01T00:00:00Z", message: { role: "user", content } });
    const encode = (rows: unknown[]) => rows.map(row => JSON.stringify(row)).join("\n") + "\n";
    await writeFile(source, encode([{ type: "session", id: "root", cwd: root, studioOrigin: "studio-host" }, user("u", null, "Original prompt"), user("a", "u", "First branch")]));
    await writeFile(child, encode([{ type: "session", id: "fork", cwd: root, studioOrigin: "studio-host", branchOf: "root", forkedAt: "u", parentSession: source }, user("u", null, "Original prompt"), user("b", "u", "Other choice")]));
    const list = async () => (await scanSessionCatalog({ sessionsRoot: root })).sessions;
    const initial = await list();
    assert.equal(initial.find(row => row.sessionId === "root")?.branchCount, 1);
    assert.equal(initial.find(row => row.sessionId === "fork")?.parentSessionId, "root");
    assert.equal(initial.find(row => row.sessionId === "fork")?.forkPointId, "u");
    assert.equal(initial.find(row => row.sessionId === "root")?.branches?.find(row => row.sessionId === "fork")?.firstPrompt, "Other choice");
    await appendFile(source, encode([user("c", "u", "Another branch")]));
    const updated = await list();
    const family = updated.find(row => row.sessionId === "root")!;
    assert.equal(family.branchCount, 2);
    assert.ok(family.branches?.some(row => row.leafId === "a" && row.firstPrompt === "First branch"));
    assert.ok(!JSON.stringify(updated).includes(source));
    // A larger replacement is not an append. Only the independently forked session survives.
    const replacement = join(root, "rewound.tmp");
    await writeFile(replacement, encode([{ type: "session", id: "root", cwd: root, studioOrigin: "studio-host" }, user("u", null, "Original prompt"),
      { type: "custom", id: "cursor", parentId: "u", activeLeafId: "u", customType: "studio-active-leaf", data: " ".repeat(600) },
      user("revised", "u", "Revised prompt")]));
    await fsPromises.rename(replacement, source);
    const rewound = (await list()).find(row => row.sessionId === "root")!;
    assert.equal(rewound.branchCount, 1);
    assert.ok(!rewound.branches?.some(row => row.leafId === "a" || row.leafId === "c"));
  } finally { await fsPromises.rm(root, { recursive: true, force: true }); }
});

test("empty failures before compaction do not inflate the sidebar, but a partial reply remains reachable", async () => {
  const root = await mkdtemp(join(tmpdir(), "studio-branches-"));
  try {
    const file = join(root, "run.jsonl");
    const reply = (id: string, parentId: string, stopReason: string, text = "") => ({
      type: "message", id, parentId, message: { role: "assistant", stopReason, content: text ? [{ type: "text", text }] : [] },
    });
    const line = (entry: unknown) => JSON.stringify(entry) + "\n";
    await writeFile(file, [
      { type: "session", id: "s", cwd: root, studioOrigin: "studio-host" },
      { type: "message", id: "start", parentId: null, message: { role: "user", content: "hello" } },
      reply("failed", "start", "error"), { type: "compaction", id: "compact", parentId: "start" },
      reply("continued", "compact", "stop", "done"), reply("cancelled", "continued", "aborted"),
    ].map(line).join(""));
    const scan = async () => (await scanSessionCatalog({ sessionsRoot: root })).sessions[0]!;
    assert.equal((await scan()).branches, undefined);
    await appendFile(file, line(reply("partial", "start", "aborted", "an alternative")));
    assert.deepEqual((await scan()).branches?.map(branch => branch.leafId), ["continued", "partial"]);
  } finally { await fsPromises.rm(root, { recursive: true, force: true }); }
});

test("a fork follows its source path after more turns, with a shared prefix kept under the session", async t => {
  const root = await mkdtemp(join(tmpdir(), "studio-source-path-"));
  t.after(() => fsPromises.rm(root, { recursive: true, force: true }));
  const message = (id: string, parentId: string | null) => ({ type: "message", id, parentId, message: { role: "user", content: id } });
  const encode = (...rows: object[]) => rows.map(row => JSON.stringify(row)).join("\n") + "\n";
  const save = (id: string, extra: object, ...messages: object[]) => writeFile(join(root, id + ".jsonl"),
    encode({ type: "session", id, studioOrigin: "studio-host", cwd: root, ...extra }, ...messages));
  await save("source", {}, message("common", null), message("left", "common"), message("right", "common"));
  await save("child", { branchOf: "source", forkedAt: "left" }, message("x", null));
  await save("shared", { branchOf: "source", forkedAt: "common" }, message("y", null));
  await save("old", { parentSession: "source" }, message("z", null));
  await save("copy", { parentSession: "source", continuationOf: "source" }, message("q", null));
  await save("foreign", { cwd: join(root, "different"), branchOf: "source" }, message("q", null));
  const scan = async () => new Map((await scanSessionCatalog({ sessionsRoot: root, archiveRoot: join(root, "none") }))
    .sessions.map(row => [row.sessionId, row]));
  const before = await scan();
  assert.equal(before.get("child")?.originLeafId, "left");
  assert.equal(before.get("shared")?.originLeafId, undefined);
  assert.equal(before.get("shared")?.parentSessionId, "source");
  assert.equal(before.get("old")?.parentSessionId, "source");
  assert.equal(before.get("copy")?.parentSessionId, undefined);
  assert.equal(before.get("foreign")?.parentSessionId, undefined);
  await appendFile(join(root, "source.jsonl"), encode(message("next", "left")));
  const after = await scan();
  assert.equal(after.get("child")?.originLeafId, "next");
  const local = after.get("source")?.branches?.filter(row => row.sessionId === "source");
  assert.equal(local?.length, 2);
  assert.equal(local?.find(row => row.isActive)?.leafId, "next");
  await appendFile(join(root, "source.jsonl"), encode(message("alternative", "left")));
  assert.equal((await scan()).get("child")?.originLeafId, undefined);
});
