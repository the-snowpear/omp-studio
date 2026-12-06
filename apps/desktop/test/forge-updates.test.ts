import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionId } from "@omp-studio/studio-protocol";
import { observeForgeUpdates } from "../src/forge-updates.js";

test("a successful or partly applied GitHub update invalidates collaboration after completion", () => {
  let refreshes = 0;
  const observe = observeForgeUpdates(() => refreshes++);
  const sessionId = "session" as SessionId;
  for (const [index, isError] of [false, true].entries()) {
    const toolCallId = `call-${index}`;
    observe({ kind: "conversation.tool.started", sessionId, turnId: "turn", messageId: "message", toolName: "github",
      toolCallId, arguments: { op: "pr_update", pr: "42", title: "Edit", draft: true }, startedAt: "2026-12-05" });
    assert.equal(refreshes, index);
    observe({ kind: "conversation.tool.completed", sessionId, turnId: "turn", toolCallId,
      result: { type: "toolResult", toolCallId, isError, ...(isError ? { output: "ready failed (already applied: edit)" } : {}) }, completedAt: "2026-12-05" });
    assert.equal(refreshes, index + 1);
  }
});

test("GitHub and GitLab remote writes refresh once at completion, even after a partial failure", () => {
  let refreshes = 0;
  const observe = observeForgeUpdates(() => refreshes++);
  const sessionId = "session" as SessionId;
  const operations = [
    ["github", "pr_create"], ["github", "pr_update"], ["github", "pr_push"],
    ["gitlab", "mr_create"], ["gitlab", "mr_update"], ["gitlab", "mr_push"],
    ["gitlab", "mr_note"], ["gitlab", "mr_discussion_resolve"], ["gitlab", "job_retry"],
  ] as const;
  for (const [index, [toolName, op]] of operations.entries()) {
    const toolCallId = `write-${index}`;
    observe({ kind: "conversation.tool.started", sessionId, turnId: "turn", messageId: "message", toolName,
      toolCallId, arguments: { op }, startedAt: "2026-12-05" });
    assert.equal(refreshes, index);
    const completed = { kind: "conversation.tool.completed" as const, sessionId, turnId: "turn", toolCallId,
      result: { type: "toolResult" as const, toolCallId, isError: index % 2 === 0 }, completedAt: "2026-12-05" };
    observe(completed);
    observe(completed);
    assert.equal(refreshes, index + 1);
  }
});

test("reads, local checkouts, CI linting and other tools do not refresh Forge collaboration", () => {
  let refreshes = 0;
  const observe = observeForgeUpdates(() => refreshes++);
  const sessionId = "session" as SessionId;
  const operations = [
    ["github", "repo_view"], ["github", "pr_checkout"], ["gitlab", "mr_discussions"],
    ["gitlab", "mr_checkout"], ["gitlab", "ci_lint"], ["bash", "pr_update"],
    ["constructor", "pr_update"], ["github", "constructor"],
  ] as const;
  for (const [index, [toolName, op]] of operations.entries()) {
    const toolCallId = `read-${index}`;
    observe({ kind: "conversation.tool.started", sessionId, turnId: "turn", messageId: "message", toolName,
      toolCallId, arguments: { op }, startedAt: "2026-12-05" });
    observe({ kind: "conversation.tool.completed", sessionId, turnId: "turn", toolCallId,
      result: { type: "toolResult", toolCallId, isError: false }, completedAt: "2026-12-05" });
  }
  assert.equal(refreshes, 0);
});
