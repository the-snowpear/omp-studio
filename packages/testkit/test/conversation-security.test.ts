import assert from "node:assert/strict";
import { test } from "node:test";

import { redactDetail, redactText } from "@omp-studio/host-client-api";
import { encodeFrame, parseConversationTranscriptPage } from "@omp-studio/studio-protocol";

import { conversationPages, conversationUnsafe } from "../src/conversation-fixtures.js";
import { assertConversationPublicSafe, findConversationSafetyViolations } from "../src/conversation-safety.js";

test("canonical conversation fixtures contain no secrets, home paths, or HTML handlers", () => {
  for (const page of Object.values(conversationPages)) {
    assertConversationPublicSafe(page);
  }
});

test("unsafe secret arguments are flagged by the public-safety checker", () => {
  const violations = findConversationSafetyViolations({ arguments: conversationUnsafe.secretArguments });
  assert.ok(violations.some((item) => item.includes("apiKey") || item.includes("sk-live-secret")));
});

test("redactText and redactDetail strip home paths and token-like values", () => {
  assert.match(redactText("C:\\Users\\alice\\project"), /redacted/i);
  assert.match(redactText("/Users/alice/secret"), /redacted/i);
  for (const macPath of ["/private/var/folders/ab/T/omp-1", "/Volumes/Data/project", "/Library/Application Support/omp-studio"]) {
    assert.match(redactText(`failed at ${macPath}`), /redacted/i, macPath);
  }
  const redacted = redactDetail({
    apiKey: "sk-live-secret-value-that-looks-like-a-token-32chars",
    path: "C:\\Users\\alice\\project",
    note: "ok",
  });
  assert.notEqual(String(redacted.apiKey), "sk-live-secret-value-that-looks-like-a-token-32chars");
  assert.notEqual(String(redacted.path), "C:\\Users\\alice\\project");
});

test("Bridge frames reject bodies above the control-frame budget", () => {
  assert.throws(() => encodeFrame("frame-oversize", 1 as never, "x".repeat(1024 * 1024)));
});
