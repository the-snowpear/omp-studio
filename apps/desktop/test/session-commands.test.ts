import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { test } from "node:test";

import type { HostCatalogEntry, HostSessionCatalogProvider } from "@omp-studio/host-client-api";
import { CHAT_WORKSPACE_ID, type CommandRequestId, type WorkspaceId } from "@omp-studio/client-contract";
import { threadIdFor } from "@omp-studio/host-client-api";
import { ArtifactLibrary, CommandLedger, StudioRuntimeSessionController, SessionDeleteServiceError, type StudioBridgeClient, type StudioSessionArchiveService, type StudioSessionDeleteService } from "@omp-studio/studio-host";
import type { DesktopRuntimeSession, DesktopSessionSwitchIntent } from "../src/host-composition.js";
import type { ThreadId, StudioOperation, StudioRequest, StudioReceipt, StudioEventEnvelope, ConversationRuntimeEvent, SessionForkResult, OperatorStateSnapshot } from "@omp-studio/studio-protocol";

import type { DesktopInteractionHost } from "../src/interaction-host.js";
import { createDesktopSemanticCommands, createWorkspaceSessionCatalog } from "../src/session-commands.js";
import { RuntimeMediaFiles } from "../src/runtime-media-files.js";

const T0 = "2026-08-31T03:00:00.000Z";

interface ArchiveCall {
  readonly sessionId: string;
  readonly skipWriteGrace: boolean | undefined;
}

function archiveStub(calls: ArchiveCall[]): () => StudioSessionArchiveService {
  return () =>
    ({
      archive: async (sessionId: string, options?: { readonly skipWriteGrace?: boolean }) => {
        calls.push({ sessionId, skipWriteGrace: options?.skipWriteGrace });
        return { sessionId, archived: true };
      },
      unarchive: async (sessionId: string) => ({ sessionId, archived: false }),
    }) as unknown as StudioSessionArchiveService;
}

const catalog: HostSessionCatalogProvider = {
  async list(): Promise<HostCatalogEntry[]> {
    return [
      {
        sessionId: "session-a",
        modifiedAt: T0,
        messageCount: 2,
        status: "active",
      },
    ];
  },
};

const baseOptions = {
  sessionRef: { current: undefined },
  catalog,
  bindSession: () => {},
  interaction: {} as DesktopInteractionHost,
};

const editorRestore = {
  editorText: "Review @file and the diagram",
  editorRichText: ["Review ", { type: "mention", url: "file://src/main.ts", category: "file", label: "main.ts" }, { type: "secret", id: "named-secret" }, { type: "image", n: 1 }],
  editorImages: [{ type: "image", mimeType: "image/svg+xml", data: "PHN2Zy8+" }],
} as const;

for (const operation of [
  { kind: "session.fork", mode: "head" },
  { kind: "session.fork", mode: "before-user", targetId: "user" },
  { kind: "session.fork", mode: "after-entry", targetId: "assistant" },
] as const satisfies readonly StudioOperation[]) {
  test(`${operation.kind} ${operation.mode} preserves the source stream and complete clone receipt`, async () => {
    let snapshot = { sessionId: "source", runtimeEpoch: 1, stateVersion: 7, isStreaming: true };
    const result: SessionForkResult = { forked: true, sourceSessionId: "source", newSessionId: "clone", mode: operation.mode, hasMessages: false,
      title: "Clone", keptItemIds: [], ...editorRestore };
    const requests: StudioRequest[] = [];
    let rebound = 0, bound = 0, reset = 0;
    const session = { hello: () => ({}), controller: {
      publication: () => ({ snapshot }),
      resetConversationReplay: () => { reset++; },
      invoke: async (request: StudioRequest) => {
        requests.push(request);
        // A source message completes after the Host snapshot is read. A stale
        // fence must not reject a side clone or force an abort/retry.
        snapshot = { ...snapshot, stateVersion: snapshot.stateVersion + 1 };
        if (request.expectedStateVersion !== undefined && request.expectedStateVersion !== snapshot.stateVersion) {
          return { status: "rejected", error: { code: "STATE_VERSION_CONFLICT", message: "stream advanced" } };
        }
        return { status: "completed", result };
      },
    } } as unknown as DesktopRuntimeSession;
    const sessionRef = { current: session };
    const commands = createDesktopSemanticCommands({ ...baseOptions, sessionRef,
      synchronizeSessionIdentity: async () => { rebound++; }, bindSession: () => { bound++; } });
    const receipt = await commands.invoke!(operation, "clone-request" as CommandRequestId);
    assert.deepEqual(receipt, { ...result, snapshot });
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0]?.operation, operation);
    assert.equal(requests[0]?.expectedStateVersion, undefined);
    assert.equal(requests[0]?.runtimeEpoch, 1);
    assert.equal(rebound, 0); assert.equal(bound, 0); assert.equal(reset, 0);
    assert.equal(sessionRef.current, session);
    assert.equal(snapshot.sessionId, "source"); assert.equal(snapshot.isStreaming, true);
    snapshot = { ...snapshot, stateVersion: 9 }; // source keeps receiving updates
    assert.equal(session.controller.publication()?.snapshot.stateVersion, 9);
  });
}

test("only a completed native queue removal with a submission ID settles the original workspace and session", async () => {
  const snapshot = { sessionId: "source", runtimeEpoch: 1, stateVersion: 3 };
  const operation = { kind: "session.queue.entry.remove", sessionId: "source", id: "queue-id", queue: "steering" } as const;
  const result = { entries: [], total: 0, truncated: false };
  const removed = { ...result, removedClientSubmissionId: "outbox-id" };
  let terminal: { status: string; result: object } = { status: "completed", result };
  let workspaceId = "project";
  const session = { hello: () => ({}), controller: {
    publication: () => ({ snapshot }),
    invoke: async () => { workspaceId = "another-project"; return terminal; },
  } } as unknown as DesktopRuntimeSession;
  const settled: object[] = [];
  const commands = createDesktopSemanticCommands({ ...baseOptions, sessionRef: { current: session },
    workspaceId: () => workspaceId, confirmQueueRemoval: async target => { settled.push(target); } });
  const invoke = async () => commands.invoke!(operation, randomUUID() as CommandRequestId);
  await invoke(); // Untagged item, compaction or older Runtime.
  for (const status of ["failed", "rejected", "outcome_unknown"]) {
    terminal = { status, result: removed };
    await assert.rejects(invoke);
  }
  assert.deepEqual(settled, []);
  workspaceId = "project";
  terminal = { status: "completed", result: removed };
  assert.deepEqual(await invoke(), { snapshot, result: removed });
  assert.deepEqual(settled, [{ workspaceId: "project", sessionId: "source", clientSubmissionId: "outbox-id" }]);
});

test("session.fork still adopts an identity-changing legacy Runtime and preserves its real fields", async () => {
  let snapshot = { sessionId: "source", runtimeEpoch: 1, stateVersion: 1 };
  const result = { forked: true, sessionId: "legacy-clone" };
  let rebound = 0;
  const session = { hello: () => ({}), controller: {
    publication: () => ({ snapshot }),
    invoke: async () => { snapshot = { ...snapshot, sessionId: "legacy-clone", stateVersion: 2 }; return { status: "completed", result }; },
  } } as unknown as DesktopRuntimeSession;
  const commands = createDesktopSemanticCommands({ ...baseOptions, sessionRef: { current: session },
    synchronizeSessionIdentity: async current => { assert.equal(current, session); rebound++; } });
  const operation = { kind: "session.fork" as const };
  assert.deepEqual(await commands.invoke!(operation, "legacy-clone" as CommandRequestId), { ...result, snapshot });
  assert.equal(rebound, 1);
});

for (const operation of [
  { kind: "session.tree.navigate", targetId: "user" },
  { kind: "session.rewind.execute", targetId: "user", restoreFiles: true, selectedPaths: ["src/main.ts"] },
  { kind: "session.rewind.undo", rewindId: "rewind-1" },
] as const satisfies readonly StudioOperation[]) {
  test(`${operation.kind} clears source replay before receipt delivery and preserves rich editor/file outcomes`, async () => {
    const snapshot = { sessionId: "source", runtimeEpoch: 1, stateVersion: 3 };
    const result = { ...editorRestore, rewindId: "rewind-1", previousLeafId: "old", newLeafId: null,
      leafId: null, cancelled: false, aborted: false, fileRevert: { restoredPaths: ["src/main.ts"], skippedPaths: [] } };
    const order: string[] = [];
    const session = { hello: () => ({}), controller: {
      publication: () => ({ snapshot }),
      invoke: async () => { order.push("completed"); return { status: "completed", result }; },
      resetConversationReplay: (id: string) => { assert.equal(id, "source"); order.push("reset"); },
    } } as unknown as DesktopRuntimeSession;
    const commands = createDesktopSemanticCommands({ ...baseOptions, sessionRef: { current: session } });
    const receipt = await commands.invoke!(operation, "rewind" as CommandRequestId);
    order.push("receipt/reopen");
    assert.deepEqual(receipt, { ...result, snapshot });
    assert.deepEqual(order, ["completed", "reset", "receipt/reopen"]);
  });
}

for (const scenario of ["receipt-before-resume", "legacy-resume-before-receipt", "legacy-same-turn-tail", "ordinary-navigation"] as const) {
  test(`branch replay fence preserves only a distinct Ask resumed turn: ${scenario}`, async () => {
  const snapshot = { sessionId: "source", runtimeId: "runtime", runtimeEpoch: 1, stateVersion: 1, isStreaming: false } as unknown as OperatorStateSnapshot;
  let receive!: (event: StudioEventEnvelope) => void;
  let eventSeq = 0;
  const emit = (event: ConversationRuntimeEvent) => receive({ type: "studio.event", runtimeEpoch: snapshot.runtimeEpoch,
    stateVersion: snapshot.stateVersion, eventSeq: ++eventSeq as never, occurredAt: T0, event });
  const result = { cancelled: false, aborted: false, askReanswerCommitted: scenario !== "ordinary-navigation", leafId: "new-answer" };
  const bridge = {
    onProjectionChanged: () => () => {}, onResyncRequired: () => () => {},
    onEvent: (listener: typeof receive) => { receive = listener; return () => {}; },
    projectionSnapshot: () => snapshot,
    requestSnapshot: async () => ({ snapshot, terminalReceipts: [] }),
    readTranscript: async () => ({ runtimeEpoch: snapshot.runtimeEpoch, sessionId: snapshot.sessionId, branchLeafId: "new-answer", items: [], headCursor: "head", hasMoreBefore: false }),
    invoke: async (request: StudioRequest, onReceipt: (receipt: StudioReceipt) => void, _timeout: unknown, beforeWrite: () => void) => {
      beforeWrite();
      const receipt: StudioReceipt = { type: "studio.receipt", requestId: request.requestId, runtimeEpoch: snapshot.runtimeEpoch, stateVersion: snapshot.stateVersion, status: "completed", result };
      // Model synchronous socket frames before invoke resolves to Desktop.
      // Legacy Runtime resumes before its receipt; the new one resumes after.
      const resumed = () => {
        const turnId = scenario === "legacy-same-turn-tail" ? "old" : "resumed";
        emit({ kind: "conversation.message.started", sessionId: snapshot.sessionId, turnId, messageId: "new-message", role: "assistant", createdAt: T0 });
        emit({ kind: "conversation.message.delta", sessionId: snapshot.sessionId, turnId, messageId: "new-message", blockId: "text", blockType: "text", delta: "resumed answer" });
      };
      if (scenario === "legacy-resume-before-receipt" || scenario === "legacy-same-turn-tail") resumed();
      onReceipt(receipt);
      if (scenario === "receipt-before-resume") resumed();
      return receipt;
    },
  } as unknown as StudioBridgeClient;
  const controller = new StudioRuntimeSessionController(bridge, new CommandLedger(), undefined, { backgroundCoalescing: true });
  controller.setConversationVisibleSessions(new Set());
  const session = { hello: () => ({}), controller } as unknown as DesktopRuntimeSession;
  try {
    await controller.refresh();
    emit({ kind: "conversation.message.completed", sessionId: snapshot.sessionId, turnId: "old", messageId: "old-message",
      item: { kind: "message", itemId: "old-message", parentId: null, createdAt: T0, role: "assistant", content: [{ type: "text", text: "old branch" }] } });
    const commands = createDesktopSemanticCommands({ ...baseOptions, sessionRef: { current: session } });
    assert.deepEqual(await commands.invoke!({ kind: "session.tree.navigate", targetId: "old-ask" }, "ask-reanswer" as CommandRequestId), { ...result, snapshot });
    const reopened = await controller.openConversation({ target: { kind: "session", sessionId: snapshot.sessionId } });
    const keepsTurn = scenario === "receipt-before-resume" || scenario === "legacy-resume-before-receipt";
    assert.deepEqual(reopened.live.events.map(event => event.update.kind), keepsTurn ? ["conversation.message.started", "conversation.message.delta"] : []);
    assert.ok(reopened.live.events.every(event => "turnId" in event.update && event.update.turnId === "resumed"));
    const before = reopened.live.watermark;
    // A retried completion fence for the same command remains harmless.
    controller.resetConversationReplay(snapshot.sessionId, "ask-reanswer");
    const second = await controller.openConversation({ target: { kind: "session", sessionId: snapshot.sessionId } });
    assert.deepEqual(second.live, reopened.live);
    assert.equal(second.live.watermark, before);
  } finally { controller.dispose(); }
  });
}

test("cancelled, aborted and failed branch changes preserve replay and binding", async () => {
  const snapshot = { sessionId: "source", runtimeEpoch: 1, stateVersion: 1 };
  let terminal: { status: string; result?: object; error?: { code: string; message: string } } = { status: "completed" };
  let resets = 0, rebound = 0;
  const session = { hello: () => ({}), controller: {
    publication: () => ({ snapshot }), invoke: async () => terminal,
    resetConversationReplay: () => { resets++; },
  } } as unknown as DesktopRuntimeSession;
  const commands = createDesktopSemanticCommands({ ...baseOptions, sessionRef: { current: session }, synchronizeSessionIdentity: async () => { rebound++; } });
  for (const result of [{ cancelled: true }, { cancelled: false, aborted: true }]) {
    terminal = { status: "completed", result };
    assert.deepEqual(await commands.invoke!({ kind: "session.tree.navigate", targetId: "user" }, "cancelled" as CommandRequestId), { ...result, snapshot });
  }
  for (const code of ["BUSY_STREAMING", "BUSY_COMPACTING", "REWIND_CONFLICT", "STATE_VERSION_CONFLICT", "OUTCOME_UNKNOWN"]) {
    terminal = { status: code === "OUTCOME_UNKNOWN" ? "outcome_unknown" : "failed", error: { code, message: "original Runtime reason" } };
    await assert.rejects(async () => commands.invoke!({ kind: "session.rewind.execute", targetId: "user", restoreFiles: true }, code as CommandRequestId), { code, message: "original Runtime reason" });
    await assert.rejects(async () => commands.invoke!({ kind: "session.rewind.undo", rewindId: "rewind-1" }, code as CommandRequestId), { code });
  }
  assert.equal(resets, 0); assert.equal(rebound, 0);
});

test("a zero-message clone hidden from history stays addressable for explicit resume", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-empty-clone-"));
  const agentDir = join(root, "agent"), sessions = join(agentDir, "sessions"), cwd = join(root, "workspace");
  const previous = process.env.OMP_AGENT_DIR;
  try {
    await mkdir(sessions, { recursive: true }); await mkdir(cwd);
    await writeFile(join(sessions, "clone.jsonl"), JSON.stringify({ type: "session", id: "clone", version: 3, cwd, timestamp: T0, studioOrigin: "studio-host" }) + "\n"
      + JSON.stringify({ type: "model_change", id: "model", parentId: null, provider: "provider", modelId: "model", timestamp: T0 }) + "\n");
    process.env.OMP_AGENT_DIR = agentDir;
    const catalog = createWorkspaceSessionCatalog(() => cwd, () => cwd,
      () => [{ workspaceId: "workspace", canonicalPath: cwd, name: "Project", lastOpenedAt: T0 }]);
    assert.deepEqual(await catalog.list(), []);
    assert.deepEqual((await catalog.locate!("clone")).map(row => [row.workspaceId, row.entry.sessionId]), [["workspace", "clone"]]);
    assert.equal((await catalog.resolveThread!(threadIdFor("clone")))?.sessionId, "clone");
    const sourceSnapshot = { sessionId: "source", runtimeId: "worker", runtimeEpoch: 1, stateVersion: 1, isStreaming: true };
    const source = { hello: () => sourceSnapshot, controller: { publication: () => ({ snapshot: sourceSnapshot }) } } as unknown as DesktopRuntimeSession;
    const clone = { hello: () => sourceSnapshot, controller: { publication: () => ({ snapshot: { ...sourceSnapshot, sessionId: "clone", isStreaming: false } }) } } as unknown as DesktopRuntimeSession;
    const sessionRef = { current: source as DesktopRuntimeSession | undefined };
    const commands = createDesktopSemanticCommands({ ...baseOptions, catalog, sessionRef, supportsConcurrentSessions: true,
      bindSession: next => { sessionRef.current = next; }, switchSession: async intent => { assert.deepEqual(intent, { kind: "resume", sessionId: "clone" }); return clone; } });
    assert.equal((await commands.resume({ threadId: threadIdFor("clone") as ThreadId })).sessionId, "clone");
    assert.equal(sessionRef.current, clone);
    assert.equal(source.controller.publication()?.snapshot.isStreaming, true);
  } finally {
    if (previous === undefined) delete process.env.OMP_AGENT_DIR; else process.env.OMP_AGENT_DIR = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test("resume reopens a disconnected streaming snapshot before sending to the selected session", async () => {
  const snapshot = { sessionId: "saved", runtimeId: "old", runtimeEpoch: 1, isStreaming: true };
  const live = { ...snapshot, runtimeId: "new", runtimeEpoch: 2, isStreaming: false };
  const offline = { hello: () => undefined, controller: { publication: () => ({ snapshot }) } } as unknown as DesktopRuntimeSession;
  const calls: string[] = [];
  const online = { hello: () => live, controller: { publication: () => ({ snapshot: live }), invoke: async (request: StudioRequest) => {
    assert.equal(request.runtimeEpoch, 2);
    calls.push(request.operation.kind);
    return { status: "completed" };
  } } } as unknown as DesktopRuntimeSession;
  const sessionRef = { current: offline as DesktopRuntimeSession | undefined };
  const commands = createDesktopSemanticCommands({ ...baseOptions, sessionRef, bindSession: session => { sessionRef.current = session; },
    switchSession: async intent => { assert.deepEqual(intent, { kind: "resume", sessionId: "saved" }); calls.push("resume"); return online; } });
  await commands.resume({ threadId: threadIdFor("saved") });
  await commands.invoke!({ kind: "core.prompt", text: "hello" }, "send" as CommandRequestId, "saved");
  await assert.rejects(async () => commands.invoke!({ kind: "core.prompt", text: "other" }, "other" as CommandRequestId, "other"), { code: "STATE_VERSION_CONFLICT" });
  assert.deepEqual(calls, ["resume", "core.prompt"]);
});

test("startup and recovery reject invalid model selectors before switching Runtime sessions", async () => {
  let switches = 0;
  const commands = createDesktopSemanticCommands({
    ...baseOptions,
    switchSession: async () => { switches++; return undefined; },
  });
  for (const model of ["-provider/model", "provider", "provider/model\u0000", "provider/" + "m".repeat(512)]) {
    await assert.rejects(async () => commands.create!({ model }), { code: "INVALID_ARGUMENT" });
    await assert.rejects(async () => commands.resume({ threadId: threadIdFor("session-a") as ThreadId, model }), { code: "INVALID_ARGUMENT" });
  }
  assert.equal(switches, 0);
});

for (const kind of ["memory", "perf"] as const) test(`diagnostic ${kind} promotes only the connected Runtime's private output into Artifact library`, async () => {
  const profile = await mkdtemp(join(tmpdir(), "omp-debug-artifact-"));
  try {
    const library = new ArtifactLibrary({ profileDirectory: profile });
    const sessionId = "active-session";
    const root = join(profile, "media");
    const output = join(root, "outputs", createHash("sha256").update(sessionId).digest("hex"));
    await mkdir(output, { recursive: true });
    const id = randomUUID();
    const body = JSON.stringify(kind === "perf" ? { days: 2, sampleCount: 3 } : { memory: { rss: 2048 } });
    await writeFile(join(output, id + ".bin"), body);
    const asset = { artifactId: id, name: kind + ".json", kind: "export", mimeType: "application/json",
      bytes: Buffer.byteLength(body), sha256: createHash("sha256").update(body).digest("hex") };
    const snapshot = { sessionId, runtimeEpoch: 1, stateVersion: 1 };
    const session = {
      hello: () => ({}), mediaDirectory: () => root,
      controller: {
        publication: () => ({ snapshot }),
        invoke: async ({ operation }: { operation: { kind: string } }) => ({
          status: "completed",
          result: operation.kind === "diagnostics.debug.capture" || operation.kind === "diagnostics.perf.export" ? { id, asset, kind, capturedAt: 1 }
            : { platform: process.platform, captures: ["memory"] },
        }),
      },
    } as unknown as DesktopRuntimeSession;
    const invoke = createDesktopSemanticCommands({ ...baseOptions,
      sessionRef: { current: session }, mediaFiles: new RuntimeMediaFiles(library),
    }).invoke!;
    const operation = kind === "perf" ? { kind: "diagnostics.perf.export", sessionId, anonymize: true } as const : { kind: "diagnostics.debug.capture", sessionId, capture: {kind} } as const;
    const result = await invoke(operation, "capture" as CommandRequestId);
    const promoted = (result as { result: { asset: { artifactId: string } } }).result.asset;
    assert.notEqual(promoted.artifactId, id);
    const stored = await library.resolve(promoted.artifactId);
    assert.equal(stored.record.sessionId, sessionId);
    assert.equal(stored.record.sha256, asset.sha256);
    const disconnected = createDesktopSemanticCommands({ ...baseOptions, sessionRef: { current: session } }).invoke!;
    const status = await disconnected({ kind: "diagnostics.debug.status", sessionId }, "status" as CommandRequestId);
    assert.deepEqual((status as { result: unknown }).result, { platform: process.platform, captures: [], unavailableReason: "artifact-channel" });
    await assert.rejects(async () => disconnected(operation, "blocked" as CommandRequestId));
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});

for (const outcome of [
  { started: true, mode: "continue" },
  { started: true, mode: "restored" },
  { started: false, mode: "none" },
] as const) {
  test(`core.continue preserves the ${outcome.mode} outcome for the Continue button`, async () => {
    const snapshot = { sessionId: "session-a", runtimeEpoch: 1, stateVersion: 1, isStreaming: false };
    const session = {
      hello: () => ({}),
      controller: {
        publication: () => ({ snapshot }),
        invoke: async (request: { operation: { kind: string }; requestId: string }) => {
          assert.equal(request.operation.kind, "core.continue");
          assert.equal(request.requestId, "continue-turn");
          snapshot.isStreaming = outcome.started;
          return { status: "completed", result: outcome };
        },
      },
    } as unknown as DesktopRuntimeSession;
    const commands = createDesktopSemanticCommands({ ...baseOptions, sessionRef: { current: session } });

    const result = await commands.invoke!({ kind: "core.continue" }, "continue-turn" as never);

    assert.deepEqual(result, outcome);
  });
}

test("canvas deletion retries retaining paid media before removing the session catalog entry", async () => {
  const profile = await mkdtemp(join(tmpdir(), "omp-canvas-retain-"));
  const agentDir = join(profile, "agent"), sessions = join(agentDir, "sessions"), cwd = join(profile, "project");
  const transcript = join(sessions, "paid.jsonl");
  const previous = process.env.OMP_AGENT_DIR;
  let attempts = 0, retained = false;
  try {
    await mkdir(sessions, { recursive: true }); await mkdir(cwd);
    await writeFile(transcript, JSON.stringify({ type: "session", id: "paid", timestamp: T0, studioOrigin: "studio-host", cwd }) + "\n");
    process.env.OMP_AGENT_DIR = agentDir;
    const commands = createDesktopSemanticCommands({ ...baseOptions,
      evacuateResident: async () => ({ found: false }),
      makeDeleteService: () => ({ delete: async () => {
        assert.equal(retained, true);
        await rm(transcript);
        return { sessionId: "paid", deleted: true, nativeCleanup: { status: "complete" } };
      } }) as unknown as StudioSessionDeleteService,
      finishManagedArtifacts: async (_id, cascade, workspace) => {
        assert.equal(cascade, false); assert.equal(workspace, "canvas-workspace");
        if (++attempts === 1) throw Error("Artifact catalog unavailable");
        retained = true;
      },
    });
    assert.equal((await commands.deleteWorkspaceSessions!(cwd, "canvas-workspace")).warnings, 1);
    assert.ok(await readFile(transcript));
    assert.deepEqual(await commands.deleteWorkspaceSessions!(cwd, "canvas-workspace"), { deleted: 1, warnings: 0 });
    assert.equal(attempts, 2);
    await assert.rejects(readFile(transcript), { code: "ENOENT" });
  } finally {
    if (previous === undefined) delete process.env.OMP_AGENT_DIR; else process.env.OMP_AGENT_DIR = previous;
    await rm(profile, { recursive: true, force: true });
  }
});

test("another context cannot resume a session during its archive move", async () => {
  const sessionFileOperations = new Map<ThreadId, Promise<unknown>>();
  const threadId = threadIdFor("session-a");
  let release!: () => void;
  const moving = new Promise<void>(resolve => { release = resolve; });
  const first = createDesktopSemanticCommands({ ...baseOptions, sessionFileOperations,
    archive: () => ({ archive: () => moving }) as unknown as StudioSessionArchiveService,
  });
  const second = createDesktopSemanticCommands({ ...baseOptions, sessionFileOperations,
    switchSession: async () => { throw new Error("Unexpected resume during archive"); },
  });
  const archive = first.archive!({ threadId });
  try {
    await assert.rejects(async () => second.resume!({ threadId }), { code: "COMMAND_BLOCKED" });
  } finally {
    release();
    await archive;
  }
});

test("session.archive keeps the crash-tail grace armed for a dormant session", async () => {
  const calls: ArchiveCall[] = [];
  const commands = createDesktopSemanticCommands({ ...baseOptions, archive: archiveStub(calls) });
  await commands.archive!({ threadId: threadIdFor("session-a") as ThreadId });
  assert.deepEqual(calls, [{ sessionId: "session-a", skipWriteGrace: false }]);
});

test("session.archive skips the crash-tail grace when the Host just evacuated the writer", async () => {
  const calls: ArchiveCall[] = [];
  const commands = createDesktopSemanticCommands({
    ...baseOptions,
    archive: archiveStub(calls),
    evacuateResident: async () => ({ found: true }),
  });
  await commands.archive!({ threadId: threadIdFor("session-a") as ThreadId });
  assert.deepEqual(calls, [{ sessionId: "session-a", skipWriteGrace: true }]);
});

test("session.archive keeps the grace armed when evacuation finds no resident writer", async () => {
  const calls: ArchiveCall[] = [];
  const commands = createDesktopSemanticCommands({
    ...baseOptions,
    archive: archiveStub(calls),
    evacuateResident: async () => ({ found: false }),
  });
  await commands.archive!({ threadId: threadIdFor("session-a") as ThreadId });
  assert.deepEqual(calls, [{ sessionId: "session-a", skipWriteGrace: false }]);
});

test("session.archive keeps the grace for a resumed CLI session that disappears before evacuation", async () => {
  const calls: ArchiveCall[] = [];
  const commands = createDesktopSemanticCommands({
    ...baseOptions,
    archive: archiveStub(calls),
    resolveResidentSession: () => ({ sessionId: "session-a", origin: "cli" }),
    evacuateResident: async () => ({ found: false }),
  });
  await commands.archive!({ threadId: threadIdFor("session-a") as ThreadId });
  assert.deepEqual(calls, [{ sessionId: "session-a", skipWriteGrace: false }]);
});

test("session.archive skips the grace for a dormant Studio-origin session", async () => {
  const calls: ArchiveCall[] = [];
  let scanned = false;
  const studioCatalog: HostSessionCatalogProvider = {
    async list() {
      if (scanned) throw new Error("Catalog unavailable after evacuation");
      scanned = true;
      return [{ ...(await catalog.list())[0]!, origin: "studio" }];
    },
  };
  const commands = createDesktopSemanticCommands({
    ...baseOptions,
    catalog: studioCatalog,
    archive: archiveStub(calls),
    evacuateResident: async () => ({ found: false }),
  });
  await commands.archive!({ threadId: threadIdFor("session-a") as ThreadId });
  assert.deepEqual(calls, [{ sessionId: "session-a", skipWriteGrace: true }]);
});


test("worktree creation registers the target subdirectory and returns the hook warning without private cwd", async () => {
  let snapshot = { sessionId: "active", runtimeEpoch: 1, stateVersion: 1 };
  const worktree = { id: randomUUID(), sessionId: "active", branch: "new-task", directory: "tree", current: false,
    dirty: false, hasCommits: false, detached: false, missing: false };
  const hook = { state: "warning", startedAt: 10, finishedAt: 30, durationMs: 20, warnings: ["setup skipped"] };
  const requests: StudioRequest[] = [];
  const session = { hello: () => ({}), controller: {
    publication: () => ({ snapshot }),
    invoke: async (request: StudioRequest) => {
      requests.push(request);
      snapshot = { ...snapshot, stateVersion: 2 };
      return { status: "completed", result: { cwd: "C:/tree/app", worktree, hook } };
    },
  } } as unknown as DesktopRuntimeSession;
  const commands = createDesktopSemanticCommands({ ...baseOptions, sessionRef: { current: session },
    registerImportedWorkspace: async cwd => { assert.equal(cwd, "C:/tree/app"); return "registered"; } });
  const create = { kind: "worktrees.session.create", sessionId: "active", operationId: randomUUID(), branch: "new-task",
    base: { kind: "remote", name: "origin/develop", expectedOid: "a".repeat(40) }, freshOnly: true } as const;
  const receipt = await commands.invoke!(create, "create-tree" as CommandRequestId);
  assert.deepEqual(requests[0]?.operation, create);
  assert.deepEqual(receipt, { snapshot, result: { worktree, workspaceId: "registered", hook } });
});

test("failed worktree registration can be retried by opening the created tree without another create", async () => {
  const snapshot = { sessionId: "active", runtimeEpoch: 1, stateVersion: 1 };
  const identity = { sessionId: snapshot.sessionId, operationId: randomUUID() };
  const worktreeId = randomUUID();
  const requests: StudioRequest[] = [];
  const session = { hello: () => ({}), controller: {
    publication: () => ({ snapshot }),
    invoke: async (request: StudioRequest) => {
      requests.push(request);
      const { operation } = request;
      if (operation.kind === "worktrees.session.create.status") {
        return { status: "completed", result: { operationId: identity.operationId, phase: "created", worktreeId } };
      }
      if (operation.kind === "worktrees.session.open") {
        assert.equal(operation.id, worktreeId);
        return { status: "completed", result: { cwd: "C:/tree" } };
      }
      return { status: "completed", result: { cwd: "C:/tree", worktree: { id: worktreeId } } };
    },
  } } as unknown as DesktopRuntimeSession;
  const registrations: string[] = [];
  const commands = createDesktopSemanticCommands({ ...baseOptions, sessionRef: { current: session },
    registerImportedWorkspace: async cwd => {
      registrations.push(cwd);
      if (registrations.length === 1) throw new Error("Registry temporarily unavailable");
      return "recovered";
    } });
  await assert.rejects(async () => commands.invoke!({ kind: "worktrees.session.create", ...identity }, "create" as CommandRequestId), /Registry temporarily unavailable/);
  const status = await commands.invoke!({ kind: "worktrees.session.create.status", ...identity }, "status" as CommandRequestId);
  assert.deepEqual(status, { snapshot, result: { operationId: identity.operationId, phase: "created", worktreeId } });
  const { result } = status as { result: { worktreeId: string } };
  const reopened = await commands.invoke!({ kind: "worktrees.session.open", sessionId: snapshot.sessionId, id: result.worktreeId }, "open" as CommandRequestId);
  assert.deepEqual(reopened, { snapshot, result: { workspaceId: "recovered" } });
  assert.deepEqual(registrations, ["C:/tree", "C:/tree"]);
  assert.deepEqual(requests.map(request => request.requestId), ["create", "status", "open"]);
});

test("resume preparation registers execution cwd only, and failed restore retains the original Worker binding", async () => {
  const snapshot = { sessionId: "active", runtimeId: "worker", runtimeEpoch: 1, stateVersion: 1, isStreaming: false };
  const prepared = { targetSessionId: "saved", requestedSessionId: "source", recordedCwd: "C:/removed", cwd: "C:/removed", executionCwd: "C:/chosen", requiresWorkspaceSelection: false };
  const previous = { hello: () => snapshot, controller: { publication: () => ({ snapshot }), invoke: async () => ({ status: "completed", result: prepared }) } } as unknown as DesktopRuntimeSession;
  const restored = { hello: () => snapshot, controller: { publication: () => ({ snapshot: { ...snapshot, sessionId: "saved" } }) } } as unknown as DesktopRuntimeSession;
  const sessionRef = { current: previous as DesktopRuntimeSession | undefined };
  const registrations: string[] = [];
  const switches: DesktopSessionSwitchIntent[] = [];
  let fail = true;
  const commands = createDesktopSemanticCommands({
    ...baseOptions, sessionRef,
    registerImportedWorkspace: async cwd => { registrations.push(cwd); return "chosen"; },
    bindSession: session => { sessionRef.current = session; },
    switchSession: async intent => { switches.push(intent); if (fail) throw new Error("Native restore failed"); return restored; },
  });
  const result = await commands.invoke!({ kind: "worktrees.session.resume.prepare", sessionId: "active", targetSessionId: "source", scope: "repo" }, "prepare" as never);
  assert.deepEqual(registrations, ["C:/chosen"]);
  const preparedResult = (result as { result: { workspaceId: string; threadId: string } }).result;
  assert.equal(preparedResult.workspaceId, "chosen");
  assert.equal(preparedResult.threadId, threadIdFor("saved"));
  await assert.rejects(async () => commands.resume!({ threadId: preparedResult.threadId as ThreadId }), /Native restore failed/);
  assert.equal(sessionRef.current, previous);
  fail = false;
  await commands.resume!({ threadId: threadIdFor("source") as ThreadId });
  assert.equal(sessionRef.current, restored);
  assert.deepEqual(switches[0], { kind: "resume", sessionId: "saved", resumeWorkspace: { workspaceId: "chosen", cwd: "C:/chosen" }, allowRelocation: true });
});

test("missing execution cwd is an explicit selection requirement, never registered or used as a launch path", async () => {
  let registrations = 0;
  let switched = 0;
  const prepared = { targetSessionId: "missing", requestedSessionId: "missing", recordedCwd: "C:/removed", cwd: "C:/removed", requiresWorkspaceSelection: true };
  const session = { hello: () => ({}), controller: { publication: () => ({ snapshot: { sessionId: "active", runtimeEpoch: 1, stateVersion: 1 } }), invoke: async () => ({ status: "completed", result: prepared }) } } as unknown as DesktopRuntimeSession;
  const commands = createDesktopSemanticCommands({ ...baseOptions, sessionRef: { current: session },
    registerImportedWorkspace: async () => { registrations++; return "wrong"; }, switchSession: async () => { switched++; return undefined; } });
  const result = await commands.invoke!({ kind: "worktrees.session.resume.prepare", sessionId: "active", targetSessionId: "missing", scope: "repo" }, "prepare" as never);
  assert.equal((result as { result: { requiresWorkspaceSelection: boolean } }).result.requiresWorkspaceSelection, true);
  await assert.rejects(async () => commands.resume!({ threadId: threadIdFor("missing") as ThreadId }), { code: "INVALID_ARGUMENT" });
  assert.equal(registrations, 0);
  assert.equal(switched, 0);
});

test("worktree preparation refuses a persisted Chat even when its recorded directory is gone", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-chat-worktree-"));
  const previous = process.env.OMP_AGENT_DIR;
  process.env.OMP_AGENT_DIR = root;
  try {
    const sessions = join(root, "sessions");
    await mkdir(sessions);
    const recordedCwd = join(root, "removed-chat-work");
    const targetSessionId = "persisted-chat";
    await writeFile(join(sessions, `${targetSessionId}.jsonl`), JSON.stringify({
      type: "session", id: targetSessionId, cwd: recordedCwd, studioSessionKind: "chat", studioOrigin: "studio-host",
    }) + "\n");
    const result = { requestedSessionId: "source", targetSessionId, recordedCwd, executionCwd: join(root, "project") };
    const session = { hello: () => ({}), controller: {
      publication: () => ({ snapshot: { sessionId: "active", runtimeEpoch: 1, stateVersion: 1 } }),
      invoke: async () => ({ status: "completed", result }),
    } } as unknown as DesktopRuntimeSession;
    const commands = createDesktopSemanticCommands({
      ...baseOptions, sessionRef: { current: session },
      registerImportedWorkspace: async () => assert.fail("must not register a project for Chat"),
      switchSession: async () => assert.fail("must not launch Chat in a code project"),
    });
    await assert.rejects(async () => commands.invoke!({
      kind: "worktrees.session.resume.prepare", sessionId: "active", targetSessionId: "source", scope: "repo",
    }, "prepare" as CommandRequestId), { code: "INVALID_ARGUMENT" });
    await assert.rejects(async () => commands.resume({ threadId: threadIdFor(targetSessionId) }), { code: "INVALID_ARGUMENT" });
  } finally {
    if (previous === undefined) delete process.env.OMP_AGENT_DIR; else process.env.OMP_AGENT_DIR = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test("a new resume preparation that needs a workspace invalidates both aliases of the previous selection", async () => {
  const ready = { targetSessionId: "saved", requestedSessionId: "source", recordedCwd: "C:/removed", cwd: "C:/removed", executionCwd: "C:/chosen", requiresWorkspaceSelection: false };
  let prepared: Omit<typeof ready, "executionCwd"> & { executionCwd?: string } = ready;
  const session = { hello: () => ({}), controller: { publication: () => ({ snapshot: { sessionId: "active", runtimeEpoch: 1, stateVersion: 1 } }), invoke: async () => ({ status: "completed", result: prepared }) } } as unknown as DesktopRuntimeSession;
  let switches = 0;
  const commands = createDesktopSemanticCommands({ ...baseOptions, sessionRef: { current: session },
    catalog: { list: async () => [{ sessionId: "saved", modifiedAt: T0, messageCount: 2, status: "active" }] },
    registerImportedWorkspace: async () => "chosen", switchSession: async () => { switches++; return undefined; } });
  const operation = { kind: "worktrees.session.resume.prepare" as const, sessionId: "active", targetSessionId: "source", scope: "repo" as const };
  await commands.invoke!(operation, "prepare-ready" as never);
  const { executionCwd: _gone, ...missing } = ready;
  prepared = { ...missing, requiresWorkspaceSelection: true };
  await commands.invoke!(operation, "prepare-missing" as never);
  for (const id of ["source", "saved"]) {
    await assert.rejects(async () => commands.resume!({ threadId: threadIdFor(id) as ThreadId }), { code: "INVALID_ARGUMENT" });
  }
  assert.equal(switches, 0);
});

test("delete reports native partial cleanup while still removing telemetry, bindings and leases", async () => {
  const cleaned: string[] = [];
  const commands = createDesktopSemanticCommands({ ...baseOptions,
    deleteService: () => ({ delete: async () => ({ sessionId: "session-a", deleted: true, nativeCleanup: { status: "partial", reason: "native-purge-partial" } }) }) as unknown as StudioSessionDeleteService,
    finishManagedArtifacts: async () => { cleaned.push("artifacts"); throw new Error("Artifact library unavailable"); },
    telemetryStore: () => ({ remove: () => { cleaned.push("telemetry"); } }),
    bindings: { unbind: () => { cleaned.push("binding"); } },
    leaseStore: { removeForSession: () => { cleaned.push("lease"); } },
  });
  const result = await commands.delete!({ threadId: threadIdFor("session-a") as ThreadId });
  assert.equal(result.applied, true);
  assert.match(result.message ?? "", /partial.*native-purge-partial/);
  assert.match(result.message ?? "", /Managed artifact cleanup failed/);
  assert.deepEqual(cleaned, ["artifacts", "telemetry", "binding", "lease"]);
});

test("direct deletion evacuates the target writer before touching its transcript", async () => {
  const calls: string[] = [];
  const commands = createDesktopSemanticCommands({
    ...baseOptions,
    evacuateResident: async id => { calls.push(`stop:${id}`); return { found: true }; },
    deleteService: () => ({
      delete: async (id: string) => {
        calls.push(`delete:${id}`);
        return { nativeCleanup: { status: "complete" } };
      },
    }) as unknown as StudioSessionDeleteService,
  });
  await commands.delete!({ threadId: threadIdFor("session-a") });
  assert.deepEqual(calls, ["stop:session-a", "delete:session-a"]);
});

test("an archive-only delete waits for a restore in another context and skips the restored session", async () => {
  const sessionFileOperations = new Map<ThreadId, Promise<unknown>>();
  const threadId = threadIdFor("session-a") as ThreadId;
  let markRestoreStarted!: () => void;
  const restoreStarted = new Promise<void>(resolve => { markRestoreStarted = resolve; });
  let finishRestore!: () => void;
  const pendingRestore = new Promise<void>(resolve => { finishRestore = resolve; });
  let restored = false;
  let deleted = false;
  const first = createDesktopSemanticCommands({ ...baseOptions, sessionFileOperations,
    archive: () => ({
      unarchive: async () => {
        markRestoreStarted();
        await pendingRestore;
        restored = true;
      },
    }) as unknown as StudioSessionArchiveService,
  });
  const second = createDesktopSemanticCommands({ ...baseOptions, sessionFileOperations,
    deleteService: () => ({
      delete: async (_id: string, { archivedOnly }: { archivedOnly: boolean }) => {
        if (restored && archivedOnly) throw new SessionDeleteServiceError("SESSION_NOT_ARCHIVED", "unarchived");
        deleted = true;
        return { nativeCleanup: { status: "complete" } };
      },
    }) as unknown as StudioSessionDeleteService,
    evacuateResident: async () => { throw new Error("Archive-only deletion cannot stop a resident"); },
  });
  const restore = first.unarchive!({ threadId });
  await restoreStarted;
  const deletion = assert.rejects(async () => second.deleteArchived!({ threadId }), { code: "INVALID_ARGUMENT", message: /unarchived/ });
  finishRestore();
  await restore;
  await deletion;
  assert.equal(deleted, false);
});

test("deleteWorkspaceSessions sweeps active and archived sessions under a cwd, cleans residue, and counts per-session failures", async () => {
  const profile = await mkdtemp(join(tmpdir(), "omp-sweep-"));
  const agentDir = join(profile, "agent");
  const sessionsRoot = join(agentDir, "sessions");
  const archiveRoot = join(agentDir, "archive", "sessions");
  const projectCwd = join(profile, "project");
  const previousAgentDir = process.env.OMP_AGENT_DIR;
  const attempted: string[] = [];
  const evacuated: string[] = [];
  const artifacts: string[] = [];
  const telemetry: string[] = [];
  const unbound: ThreadId[] = [];
  const leased: string[] = [];
  try {
    await Promise.all([sessionsRoot, archiveRoot, projectCwd].map(dir => mkdir(dir, { recursive: true })));
    const sessionLine = (id: string) => JSON.stringify({ type: "session", id, timestamp: T0, studioOrigin: "studio-host", cwd: projectCwd });
    // One active session (plain .jsonl) and one cold-archived session (.jsonl.gz).
    await writeFile(join(sessionsRoot, "session-a.jsonl"), sessionLine("session-a") + "\n" + JSON.stringify({ type: "message" }) + "\n");
    await writeFile(join(archiveRoot, "session-b.jsonl.gz"), gzipSync(Buffer.from(sessionLine("session-b") + "\n" + JSON.stringify({ type: "message" }) + "\n")));
    process.env.OMP_AGENT_DIR = agentDir;

    const commands = createDesktopSemanticCommands({
      ...baseOptions,
      sessionRef: { current: undefined },
      evacuateResident: async (sessionId, evacuation) => {
        assert.equal(evacuation?.replaceActive, false);
        evacuated.push(sessionId);
        return { found: true };
      },
      makeDeleteService: (cwd) => {
        assert.equal(cwd, projectCwd);
        return {
          delete: async (sessionId: string) => {
            attempted.push(sessionId);
            // session-b vanishes between scan and delete: a per-session failure
            // that must not fail the sweep.
            if (sessionId === "session-b") throw new SessionDeleteServiceError("SESSION_NOT_FOUND", "gone");
            return { sessionId, deleted: true, nativeCleanup: { status: "complete" } };
          },
        } as unknown as StudioSessionDeleteService;
      },
      finishManagedArtifacts: async (sessionId) => { artifacts.push(sessionId); },
      telemetryStore: () => ({ remove: async (sessionId) => { telemetry.push(sessionId); } }),
      bindings: { unbind: (threadId) => { unbound.push(threadId); } },
      leaseStore: { removeForSession: (sessionId) => { leased.push(sessionId); } },
      agentDir: () => agentDir,
    });

    const result = await commands.deleteWorkspaceSessions!(projectCwd);
    // Both sessions were enumerated (active + archived) and attempted.
    assert.deepEqual([...attempted].sort(), ["session-a", "session-b"]);
    assert.deepEqual(evacuated, ["session-a"]);
    assert.equal(result.deleted, 1);
    assert.equal(result.warnings, 1);
    // Residue cleanup ran only for the session that actually deleted.
    assert.deepEqual(artifacts, ["session-a"]);
    assert.deepEqual(telemetry, ["session-a"]);
    assert.deepEqual(unbound, [threadIdFor("session-a")]);
    assert.deepEqual(leased, ["session-a"]);
  } finally {
    if (previousAgentDir === undefined) delete process.env.OMP_AGENT_DIR;
    else process.env.OMP_AGENT_DIR = previousAgentDir;
    await rm(profile, { recursive: true, force: true });
  }
});

test("deleteWorkspaceSessions reports CAPABILITY_UNAVAILABLE when no delete factory is wired", async () => {
  const commands = createDesktopSemanticCommands({ ...baseOptions, sessionRef: { current: undefined } });
  await assert.rejects(
    () => commands.deleteWorkspaceSessions!("/tmp/never"),
    { code: "CAPABILITY_UNAVAILABLE" },
  );
});

test("Chat → Agent fork resolves the project privately and keeps the source bound", async () => {
  const workspaceId = "target-project" as WorkspaceId;
  const cwd = "C:/projects/target";
  const snapshot = { sessionId: "source-chat", sessionKind: "chat", runtimeEpoch: 1, stateVersion: 3 };
  const result: SessionForkResult = {
    forked: true, mode: "head", sourceSessionId: "source-chat", newSessionId: "agent-clone",
    hasMessages: true, keptItemIds: ["message-1"],
  };
  const requests: StudioRequest[] = [];
  const session = { hello: () => ({}), controller: {
    publication: () => ({ snapshot }),
    invoke: async (request: StudioRequest) => {
      requests.push(request);
      return { status: "completed", result };
    },
  } } as unknown as DesktopRuntimeSession;
  const sessionRef = { current: session };
  const commands = createDesktopSemanticCommands({
    ...baseOptions,
    sessionRef,
    resolveForkWorkspace: async id => id === workspaceId ? cwd : undefined,
    stageForkSecretTransfer: async () => assert.fail("Chat-to-project forks require project authorization"),
    synchronizeSessionIdentity: async () => assert.fail("Fork must keep the Chat source bound"),
  });
  assert.deepEqual(await commands.invoke!({
    kind: "session.fork", mode: "head", targetWorkspaceId: workspaceId, targetSessionKind: "agent",
  }, "new-agent" as CommandRequestId), { ...result, snapshot, newWorkspaceId: workspaceId });
  assert.deepEqual(requests.map(request => request.operation), [{ kind: "session.fork", mode: "head", studioTargetCwd: cwd }]);
  assert.equal(sessionRef.current, session);
  await assert.rejects(async () => commands.invoke!({
    kind: "session.fork", mode: "head", targetWorkspaceId: CHAT_WORKSPACE_ID, targetSessionKind: "agent",
  }, "managed-target" as CommandRequestId), { code: "INVALID_ARGUMENT" });
  assert.equal(requests.length, 1);
});

test("core.abort with withdraw tolerates a missing receipt result and forwards withdrawn restore data", async () => {
  const snapshot = { sessionId: "source", runtimeEpoch: 1, stateVersion: 4 };
  let receiptResult: unknown = undefined;
  const session = { hello: () => ({}), controller: {
    publication: () => ({ snapshot }),
    resetConversationReplay: () => {},
    invoke: async () => ({ status: "completed", result: receiptResult }),
  } } as unknown as DesktopRuntimeSession;
  const commands = createDesktopSemanticCommands({ ...baseOptions, sessionRef: { current: session } });
  assert.deepEqual(
    await commands.invoke!({ kind: "core.abort", withdraw: true }, "abort-empty" as CommandRequestId),
    snapshot,
  );
  receiptResult = { withdrawn: editorRestore };
  assert.deepEqual(
    await commands.invoke!({ kind: "core.abort", withdraw: true }, "abort-withdrawn" as CommandRequestId),
    { snapshot, withdrawn: editorRestore },
  );
});
