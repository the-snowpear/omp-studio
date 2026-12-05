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
