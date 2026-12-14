import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { StudioSessionArchiveReader } from "@omp-studio/studio-host";
import type { WorkspaceId } from "@omp-studio/client-contract";
import { ConversationCoordinator } from "../src/conversation-coordinator.js";
import { DeliveryJournal } from "../src/delivery-journal.js";

const workspaceId = "work" as WorkspaceId;
const input = { workspaceId, id: "submission", draftId: "d", prompt: { text: "private content" }, preferences: {} };

for (const fault of ["created", "dispatching", "written"]) {
  test("a killed Host recovers the original target without replay after " + fault, async t => {
    const root = await mkdtemp(join(tmpdir(), "studio-delivery-"));
    const child = spawn(process.execPath, [fileURLToPath(new URL("./fixtures/delivery-crash.js", import.meta.url)), root, fault],
      { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    let errors = "";
    child.stderr.on("data", chunk => { errors += chunk; });
    const [code] = await once(child, "close");
    assert.notEqual(code, 42, errors);
    const journal = await DeliveryJournal.open(root);
    const reader = new StudioSessionArchiveReader({ sessionsRoot: join(root, "sessions"), archiveRoot: join(root, "archive"), allowedCwd: root });
    const opened: unknown[] = [];
    const coordinator = new ConversationCoordinator(async scope => { opened.push(scope); throw new Error("No automatic replay"); },
      journal, ({ sessionId }, id) => reader.findSubmission(sessionId, id));
    t.after(async () => {
      await coordinator.close();
      await rm(root, { recursive: true, force: true });
    });
    const record = journal.records.get(input.id);
    assert.ok(record?.reservation, errors);
    const result = await coordinator.reconcile(input.id);
    assert.equal(result.phase, fault === "created" ? "failed" : fault === "written" ? "submitted" : "unknown");
    assert.equal(result.sessionId, record.reservation.sessionId);
    if (fault === "written") {
      assert.equal(result.itemId, "authoritative-row");
      const page = await reader.readPage({ sessionId: result.sessionId! });
      assert.equal(page.items.length, 1);
      assert.ok(page.items[0]?.kind === "message" && page.items[0].clientSubmissionId === input.id);
    }
    assert.equal((await coordinator.admit({}, input)).phase, result.phase);
    await assert.rejects(coordinator.admit({}, { ...input, prompt: { text: "a different request" } }));
    if (fault === "dispatching") {
      assert.equal((await coordinator.admit({}, { ...input, retry: true })).phase, "unknown");
      await assert.rejects(coordinator.admit({}, { ...input, id: "same-lane" }));
    }
    assert.equal(opened.length, 0);
    const files = await readdir(join(root, "sessions", "synthetic"));
    assert.equal(files.length, 1);
    for (const file of (await readdir(root)).filter(name => name.startsWith("outbox.sqlite"))) {
      assert.ok(!(await readFile(join(root, file))).includes("private content"));
    }
  });
}

test("a cancel acknowledged before the submit arrives remains final after restart", async t => {
  const root = await mkdtemp(join(tmpdir(), "studio-cancel-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const open = async () => { throw new Error("A cancelled submission cannot dispatch"); };
  const first = new ConversationCoordinator(open, await DeliveryJournal.open(root));
  const target = { draftId: input.draftId, workspaceId };
  const decision = await first.decide({}, { id: input.id, action: "cancel", target });
  await first.close();
  const next = new ConversationCoordinator(open, await DeliveryJournal.open(root));
  try { assert.deepEqual(await next.admit({}, input), decision); }
  finally { await next.close(); }
});

test("an interrupted checkout never silently dispatches in the source or creates a second checkout", async () => {
  const journal = new DeliveryJournal();
  const sessionId = "source" as import("@omp-studio/client-contract").SessionId;
  const destination = "isolated" as WorkspaceId;
  const entry = { workspaceId, draftId: "draft", phase: "preparing" as const };
  for (const stage of ["creating", "checkout", "switching"] as const) {
    journal.save({ entry: { ...entry, id: stage }, source: { workspaceId, draftId: "draft" },
      reservation: { workspaceId, sessionId }, worktree: stage === "creating" ? {} : { operationId: "operation", workspaceId: destination }, stage });
  }
  journal.save({ entry: { ...entry, id: "after" }, source: { workspaceId, draftId: "draft" },
    reservation: { workspaceId: destination, sessionId }, worktree: { operationId: "operation", workspaceId: destination }, stage: "created" });
  const coordinator = new ConversationCoordinator(async () => { throw new Error("No automatic replay"); }, journal, async () => ({}));
  try {
    for (const id of ["creating", "checkout", "switching"]) assert.equal((await coordinator.reconcile(id)).phase, "unknown");
    const bound = await coordinator.reconcile("after");
    assert.equal(bound.phase, "failed");
    assert.equal(bound.workspaceId, destination);
    assert.equal(bound.sessionId, sessionId);
  } finally { await coordinator.close(); }
});

test("a receipt that cannot reach disk is never acknowledged or dispatched", async () => {
  const directory = await mkdtemp(join(tmpdir(), "studio-no-journal-"));
  let opens = 0;
  const coordinator = new ConversationCoordinator(async () => { opens++; throw new Error("Cannot dispatch"); },
    new DeliveryJournal(directory)); // SQLite cannot write a database over an existing directory.
  try {
    await assert.rejects(coordinator.admit({}, input));
    assert.equal(opens, 0);
    assert.deepEqual(coordinator.list(), []);
  } finally {
    await coordinator.close();
    await rm(directory, { recursive: true, force: true });
  }
});
