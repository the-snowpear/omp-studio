/**
 * Plan 06: session lifecycle, client requestId invoke, live conversation hooks.
 */

import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { ClientEvent, CommandRequestId, IdempotencyKey, ThreadId } from "@omp-studio/client-contract";
import { threadIdFor } from "@omp-studio/host-client-api";
import type { HostRuntimeHelloView } from "@omp-studio/host-client-api";
import { privateEndpoint, type PlatformPort } from "@omp-studio/platform";
import type { RuntimeProbePort, StudioConversationForward, StudioRuntimeSessionController } from "@omp-studio/studio-host";
import {
  FULL_PARITY_REQUIRED_CAPABILITIES,
  type OperatorCommandManifest,
  type OperatorStateSnapshot,
  type RequestId,
  type RuntimeEpoch,
  type RuntimeId,
  type RuntimeInstanceId,
  type SessionId,
  type StateVersion,
  type StudioHelloResponse,
  type StudioReceipt,
  type StudioRequest,
} from "@omp-studio/studio-protocol";

import {
  createDesktopHostComposition,
  type DesktopAuthorityLock,
  type DesktopPrivateEndpoint,
  type DesktopRuntimeSession,
  type DesktopRuntimeSessionPort,
} from "../src/host-composition.js";

const UPSTREAM_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const T0 = "2026-08-15T00:00:00.000Z";
const SESSION_A = "sess-aaa" as SessionId;
const SESSION_B = "sess-bbb" as SessionId;

const SNAPSHOT: OperatorStateSnapshot = {
  runtimeId: "rt-0001" as RuntimeId,
  runtimeEpoch: 1 as RuntimeEpoch,
  stateVersion: 1 as StateVersion,
  sessionId: SESSION_A,
  isStreaming: false,
  isCompacting: false,
  activeMode: "normal", approvalMode: "yolo",
  pendingMessages: 0,
  activeCommandIds: [],
  agentsRevision: 0,
  jobsRevision: 0,
  agents: [],
  jobs: [],
};

const HELLO_VIEW: HostRuntimeHelloView = {
  runtimeId: "rt-0001",
  runtimeEpoch: 1,
  classification: "compatible-system",
  backend: "studio-host",
  runtimeVersion: "1.2.3",
  upstreamVersion: "0.9.0",
  upstreamCommit: UPSTREAM_COMMIT,
};

const HELLO: StudioHelloResponse = {
  type: "studio.hello.result",
  requestId: "probe-req-1" as RequestId,
  selectedProtocolVersion: 1,
  runtimeVersion: "1.2.3",
  upstreamVersion: "0.9.0",
  upstreamCommit: UPSTREAM_COMMIT,
  runtimeInstanceId: "rt-inst-0001" as RuntimeInstanceId,
  runtimeEpoch: 1 as RuntimeEpoch,
  capabilityManifest: {
    profile: "full-parity-v1",
    generatedAt: T0,
    hash: "cap-hash-0001",
    capabilities: FULL_PARITY_REQUIRED_CAPABILITIES.map((id) => ({
      id,
      grade: "stable" as const,
      version: 1,
      evidence: "probed",
    })),
  },
  commandManifestHash: "cmd-hash-0001",
  stateVersion: 1 as StateVersion,
  challengeProof: "proof-0001",
};

const COMMAND_MANIFEST: OperatorCommandManifest = {
  generatedAt: T0,
  upstreamCommit: UPSTREAM_COMMIT,
  hash: "cmd-hash-0001",
  commands: [],
  unclassifiedBuiltins: [],
};

function fullParityProbe(): RuntimeProbePort {
  return {
    async probe() {
      return {
        hello: HELLO,
        commandManifest: COMMAND_MANIFEST,
        smoke: "passed" as const,
        shutdown: "passed" as const,
      };
    },
  };
}

function fakePlatform(profileDirectory: string): PlatformPort {
  return {
    platform: "win32",
    appDataDirectory: async () => profileDirectory,
    runtimeExecutableName: () => "omp.exe",
    createPrivateEndpoint: async () => {
      throw new Error("unused");
    },
    revealPath: async () => {},
    openExternal: async () => {},
  };
}

function fakeAuthorityLock(): DesktopAuthorityLock {
  return {
    async acquire() {
      return { authorityId: "auth-0001", epoch: "epoch-0001", release: async () => {} };
    },
  };
}

function fakePrivateEndpoint(): DesktopPrivateEndpoint {
  return {
    async createCurrentUserOnly() {
      return { endpoint: privateEndpoint("in-memory", "authority-0001"), release: async () => {} };
    },
  };
}

interface LiveHandle {
  snapshot: OperatorStateSnapshot;
  invokes: StudioRequest[];
  conversationListeners: Array<(event: StudioConversationForward) => void>;
  conversationReplay: StudioConversationForward[];
  replayResets: string[];
  session: DesktopRuntimeSession;
  setSnapshot(next: OperatorStateSnapshot): void;
}

function liveSession(initial: OperatorStateSnapshot = SNAPSHOT): LiveHandle {
  const handle: LiveHandle = {
    snapshot: { ...initial },
    invokes: [],
    conversationListeners: [],
    conversationReplay: [],
    replayResets: [],
    session: undefined as unknown as DesktopRuntimeSession,
    setSnapshot(next) {
      handle.snapshot = { ...next };
    },
  };
  handle.session = {
    controller: {
      refresh: async () => ({ commitSeq: 1, publishedAt: T0, snapshot: handle.snapshot, terminalOutcomes: [] }),
      invoke: async (request: StudioRequest): Promise<StudioReceipt> => {
        handle.invokes.push(request);
        const operation = "operation" in request ? request.operation : undefined;
        const receipt: StudioReceipt = {
          type: "studio.receipt",
          requestId: request.requestId,
          runtimeEpoch: handle.snapshot.runtimeEpoch,
          stateVersion: handle.snapshot.stateVersion,
          status: "completed",
        };
        if (operation !== undefined && operation.kind === "operator.invoke") {
          receipt.result = { output: ["Session exported to: omp-session-x.html"], result: { consumed: true } };
        }
        if (operation?.kind === "session.fork") {
          receipt.result = { forked: true, sourceSessionId: handle.snapshot.sessionId, newSessionId: "forked-session", mode: "head", hasMessages: true };
        }
        if (operation !== undefined && (operation.kind === "session.tree.navigate" || operation.kind === "session.tree.branch")) {
          receipt.result = {
            cancelled: false,
            editorText: "from-runtime",
            editorImages: [{ type: "image", mimeType: "image/png", data: "YWFh" }],
            ...(operation.kind === "session.tree.branch"
              ? { sessionId: "branched-session" }
              : { leafId: "leaf-1", aborted: false, askReanswerCommitted: false }),
          };
        }
        if (operation !== undefined && operation.kind === "btw.ask") {
          receipt.result = { ephemeralId: "ephemeral-btw-1", branchToken: "branch-token-1", status: "running" };
        }
        if (operation !== undefined && operation.kind === "btw.branch") {
          receipt.result = { branched: true, newSessionId: "session-btw-branch", newLeafId: "leaf-btw" };
        }
        if (operation !== undefined && operation.kind === "runtime.settings.get") {
          receipt.result = { values: { extendedContext: true } };
        }
        if (operation !== undefined && operation.kind === "runtime.settings.set") {
          receipt.result = { key: operation.key, value: operation.value, persisted: operation.persist };
        }
        if (operation?.kind === "session.thinking.set") {
          handle.setSnapshot({ ...handle.snapshot, model: {
            selector: "test/chosen", provider: "test", id: "chosen",
            thinking: operation.level === "auto" ? "high" : operation.level,
            configuredThinking: operation.level,
          } });
        }
        if (operation?.kind === "permissions.mode.set") {
          handle.setSnapshot({ ...handle.snapshot, approvalMode: operation.mode });
        }
        if (operation !== undefined && operation.kind === "mode.plan.review.saveAndQuit") {
          receipt.result = {
            saved: true,
            path: operation.path,
            exitedPlan: true,
            newSession: "started",
            sessionId: "session-new",
          };
        }
        return receipt;
      },
      runtimeLost: () => [],
      publication: () => ({ commitSeq: 1, publishedAt: T0, snapshot: handle.snapshot, terminalOutcomes: [] }),
      dispose: () => {},
      onConversationEvent: (listener: (event: StudioConversationForward) => void) => {
        handle.conversationListeners.push(listener);
        return () => {
          handle.conversationListeners = handle.conversationListeners.filter((item) => item !== listener);
        };
      },
      resetConversationReplay: (sessionId: string) => {
        handle.replayResets.push(sessionId);
        handle.conversationReplay = handle.conversationReplay.filter(event => event.envelope.event.sessionId !== sessionId);
      },
      replayConversationEvents: (_sessionId: SessionId, listener: (event: StudioConversationForward) => void) => {
        for (const event of handle.conversationReplay) listener(event);
      },
      onConversationResync: () => () => {},
      onInteractionEvent: () => () => {},
      messagesCursor: () => "opaque-head-hint",
      readTranscript: async () => ({
        runtimeEpoch: handle.snapshot.runtimeEpoch,
        sessionId: handle.snapshot.sessionId,
        branchLeafId: "leaf-1",
        items: [],
        headCursor: "opaque-head-hint",
        hasMoreBefore: false,
      }),
    } as unknown as StudioRuntimeSessionController,
    hello: () => ({ ...HELLO_VIEW, runtimeId: handle.snapshot.runtimeId, runtimeEpoch: handle.snapshot.runtimeEpoch }),
    capabilityManifest: () => HELLO.capabilityManifest,
    commandManifest: () => COMMAND_MANIFEST,
    onPublication: () => () => {},
  };
  return handle;
}

async function withReady(
  run: (args: {
    composition: Awaited<ReturnType<typeof createDesktopHostComposition>>;
    live: LiveHandle;
    switches: Array<{ kind: string; sessionId?: string }>;
  }) => Promise<void>,
  options: {
    catalog?: Array<{ sessionId: string }>;
    streaming?: boolean;
    startSession?: boolean;
    concurrentSessions?: boolean;
    stageForkSecretTransfer?: DesktopRuntimeSessionPort["stageForkSecretTransfer"];
  } = {},
): Promise<void> {
  const profileDirectory = await mkdtemp(join(tmpdir(), "omp-p06-profile-"));
  const exeDir = await mkdtemp(join(tmpdir(), "omp-p06-exe-"));
  const executablePath = join(exeDir, "omp-test.exe");
  await writeFile(executablePath, "fake");
  try {
    const live = liveSession({ ...SNAPSHOT, isStreaming: options.streaming === true });
    const switches: Array<{ kind: string; sessionId?: string }> = [];
    const port: DesktopRuntimeSessionPort = {
      ...(options.concurrentSessions === true ? { supportsConcurrentSessions: true } : {}),
      ...(options.stageForkSecretTransfer ? { stageForkSecretTransfer: options.stageForkSecretTransfer } : {}),
      async start() {
        if (options.startSession === false) {
          return undefined;
        }
        return live.session;
      },
      async stop() {},
      async switchSession(intent) {
        switches.push(intent.kind === "resume" ? intent : { kind: "fresh" });
        if (intent.kind === "resume") {
          live.setSnapshot({
            ...live.snapshot,
            sessionId: intent.sessionId as SessionId,
            runtimeEpoch: (Number(live.snapshot.runtimeEpoch) + 1) as RuntimeEpoch,
          });
        } else {
          live.setSnapshot({
            ...live.snapshot,
            sessionId: "session-fresh" as SessionId,
            runtimeEpoch: (Number(live.snapshot.runtimeEpoch) + 1) as RuntimeEpoch,
          });
        }
        return live.session;
      },
    };
    const composition = await createDesktopHostComposition({
      platform: fakePlatform(profileDirectory),
      authorityLock: fakeAuthorityLock(),
      privateEndpoint: fakePrivateEndpoint(),
      runtimeSession: port,
      resolver: { probe: fullParityProbe() },
      preference: { kind: "system", executable: executablePath, allowLimited: false },
      facade: {
        getActiveWorkspace: () => ({ workspaceId: "ws-1", cwd: profileDirectory }),
        catalog: {
          list: async () =>
            (options.catalog ?? [{ sessionId: SESSION_A }, { sessionId: SESSION_B }]).map((entry) => ({
              sessionId: entry.sessionId,
              modifiedAt: T0,
              messageCount: 0,
              status: "active" as const,
            })),
        },
      },
    });
    try {
      await run({ composition, live, switches });
    } finally {
      await composition.shutdown();
    }
  } finally {
    await rm(profileDirectory, { recursive: true, force: true });
    await rm(exeDir, { recursive: true, force: true });
  }
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out");
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

test("P4 invoke forwards the client requestId instead of minting gui-* ids", async () => {
  await withReady(async ({ composition, live }) => {
    const requestId = "client-req-prompt-1" as CommandRequestId;
    await composition.facade.command({
      commandName: "core.prompt",
      input: { text: "hi" },
      idempotencyKey: "idem-prompt-1" as IdempotencyKey,
      requestId,
    });
    await waitUntil(() => live.invokes.length === 1);
    assert.equal(live.invokes[0]?.requestId, requestId);
    assert.equal(String(live.invokes[0]?.requestId).startsWith("gui-"), false);
  });
});

test("Runtime mirror commands map through Desktop Host and preserve typed receipts", async () => {
  await withReady(async ({ composition, live }) => {
    const events: ClientEvent[] = [];
    composition.facade.subscribe({ scope: "all" }, (event) => events.push(event));
    await composition.facade.command({
      commandName: "runtime.settings.get",
      input: { keys: ["extendedContext"] },
      idempotencyKey: "idem-runtime-settings-get" as IdempotencyKey,
      requestId: "client-req-runtime-settings-get" as CommandRequestId,
    });
    await composition.facade.command({
      commandName: "runtime.settings.set",
      input: { key: "extendedContext", value: false, persist: true },
      idempotencyKey: "idem-runtime-settings-set" as IdempotencyKey,
      requestId: "client-req-runtime-settings-set" as CommandRequestId,
    });
    await composition.facade.command({
      commandName: "mode.plan.review.saveAndQuit",
      input: { path: "plans/plan.md" },
      idempotencyKey: "idem-runtime-plan-save" as IdempotencyKey,
      requestId: "client-req-runtime-plan-save" as CommandRequestId,
    });
    await waitUntil(() => live.invokes.length === 3);
    assert.deepEqual(live.invokes.map((request) => request.operation), [
      { kind: "runtime.settings.get", keys: ["extendedContext"] },
      { kind: "runtime.settings.set", key: "extendedContext", value: false, persist: true },
      { kind: "mode.plan.review.saveAndQuit", path: "plans/plan.md" },
    ]);
    await waitUntil(
      () =>
        events.filter(
          (event) =>
            event.kind === "command.receipt" &&
            event.receipt.requestId.startsWith("client-req-runtime-"),
        ).length === 3,
    );
    const receipts = events.filter(
      (event): event is Extract<ClientEvent, { kind: "command.receipt" }> =>
        event.kind === "command.receipt" && event.receipt.requestId.startsWith("client-req-runtime-"),
    );
    assert.equal(receipts.every((event) => event.receipt.status === "completed"), true);
    const saveReceipt = receipts.find((event) => event.receipt.commandName === "mode.plan.review.saveAndQuit");
    assert.deepEqual((saveReceipt?.receipt as { readonly result?: unknown } | undefined)?.result, {
      saved: true,
      path: "plans/plan.md",
      exitedPlan: true,
      newSession: "started",
      sessionId: "session-new",
    });
  });
});

test("core.abort and core.prompt omit expectedStateVersion across live state changes", async () => {
  await withReady(async ({ composition, live }) => {
    live.setSnapshot({ ...live.snapshot, isStreaming: true, stateVersion: 4 as StateVersion });
    await composition.facade.command({
      commandName: "core.abort",
      input: {},
      idempotencyKey: "idem-abort-1" as IdempotencyKey,
      requestId: "client-req-abort-1" as CommandRequestId,
    });
    await waitUntil(() => live.invokes.length === 1);
    const abort = live.invokes[0];
    assert.equal(abort?.operation.kind, "core.abort");
    assert.equal("expectedStateVersion" in (abort ?? {}), false);

    await composition.facade.command({
      commandName: "core.prompt",
      input: { text: "after" },
      idempotencyKey: "idem-prompt-unfenced" as IdempotencyKey,
      requestId: "client-req-prompt-unfenced" as CommandRequestId,
    });
    await waitUntil(() => live.invokes.length === 2);
    assert.equal(live.invokes[1]?.operation.kind, "core.prompt");
    assert.equal("expectedStateVersion" in (live.invokes[1] ?? {}), false);
  });
});

test("session.model.set omits expectedStateVersion so a live turn can queue the next model", async () => {
  await withReady(async ({ composition, live }) => {
    live.setSnapshot({ ...live.snapshot, isStreaming: true, stateVersion: 4 as StateVersion });
    await composition.facade.command({
      commandName: "session.model.set",
      input: { selector: "anthropic/claude-opus-4-6" },
      idempotencyKey: "idem-model-1" as IdempotencyKey,
      requestId: "client-req-model-1" as CommandRequestId,
    });
    await waitUntil(() => live.invokes.length === 1);
    const modelSet = live.invokes[0];
    assert.equal(modelSet?.operation.kind, "session.model.set");
    assert.equal("expectedStateVersion" in (modelSet ?? {}), false);
  });
});

test("mode.plan.enter omits expectedStateVersion so a live turn can queue the next mode", async () => {
  await withReady(async ({ composition, live }) => {
    live.setSnapshot({ ...live.snapshot, isStreaming: true, stateVersion: 4 as StateVersion });
    await composition.facade.command({
      commandName: "mode.plan.enter",
      input: {},
      idempotencyKey: "idem-plan-1" as IdempotencyKey,
      requestId: "client-req-plan-1" as CommandRequestId,
    });
    await waitUntil(() => live.invokes.length === 1);
    const planEnter = live.invokes[0];
    assert.equal(planEnter?.operation.kind, "mode.plan.enter");
    assert.equal("expectedStateVersion" in (planEnter ?? {}), false);
  });
});

test("session.clearContext is forwarded to Runtime as the protocol kind", async () => {
  await withReady(async ({ composition, live }) => {
    await composition.facade.command({
      commandName: "session.clearContext",
      input: {},
      idempotencyKey: "idem-clear-1" as IdempotencyKey,
      requestId: "client-req-clear-1" as CommandRequestId,
    });
    await waitUntil(() => live.invokes.length === 1);
    assert.equal(live.invokes[0]?.operation.kind, "session.clearContext");
    assert.equal(live.invokes[0]?.expectedStateVersion, live.snapshot.stateVersion);
  });
});

test("btw.ask is forwarded to Runtime with the question payload", async () => {
  await withReady(async ({ composition, live }) => {
    await composition.facade.command({
      commandName: "btw.ask",
      input: { question: "why this file?" },
      idempotencyKey: "idem-btw-1" as IdempotencyKey,
      requestId: "client-req-btw-1" as CommandRequestId,
    });
    await waitUntil(() => live.invokes.length === 1);
    assert.deepEqual(live.invokes[0]?.operation, { kind: "btw.ask", question: "why this file?" });
  });
});

test("agent.send and job.cancel omit expectedStateVersion so they can run beside a live turn", async () => {
  await withReady(async ({ composition, live }) => {
    live.setSnapshot({ ...live.snapshot, isStreaming: true, stateVersion: 4 as StateVersion });
    await composition.facade.command({
      commandName: "agent.send",
      input: { agentId: "WorkerEcho", expectedGeneration: 1, text: "continue", mode: "prompt" },
      idempotencyKey: "idem-agent-send-live" as IdempotencyKey,
      requestId: "client-req-agent-send-live" as CommandRequestId,
    });
    await waitUntil(() => live.invokes.length === 1);
    assert.equal(live.invokes[0]?.operation.kind, "agent.send");
    assert.equal("expectedStateVersion" in (live.invokes[0] ?? {}), false);

    await composition.facade.command({
      commandName: "job.cancel",
      input: { jobId: "job-1", expectedGeneration: 1 },
      idempotencyKey: "idem-job-cancel-live" as IdempotencyKey,
      requestId: "client-req-job-cancel-live" as CommandRequestId,
    });
    await waitUntil(() => live.invokes.length === 2);
    assert.equal(live.invokes[1]?.operation.kind, "job.cancel");
    assert.equal("expectedStateVersion" in (live.invokes[1] ?? {}), false);
  });
});

test("btw.ask omits expectedStateVersion so it can run beside a live turn", async () => {
  await withReady(async ({ composition, live }) => {
    live.setSnapshot({ ...live.snapshot, isStreaming: true, stateVersion: 4 as StateVersion });
    await composition.facade.command({
      commandName: "btw.ask",
      input: { question: "side channel" },
      idempotencyKey: "idem-btw-live" as IdempotencyKey,
      requestId: "client-req-btw-live" as CommandRequestId,
    });
    await waitUntil(() => live.invokes.length === 1);
    assert.equal(live.invokes[0]?.operation.kind, "btw.ask");
    assert.equal("expectedStateVersion" in (live.invokes[0] ?? {}), false);
  });
});

test("btw.abort and btw.branch forward their ids and keep the Runtime result beside the snapshot", async () => {
  await withReady(async ({ composition, live }) => {
    const events: ClientEvent[] = [];
    composition.facade.subscribe({ scope: "all" }, (event) => events.push(event));
    await composition.facade.command({
      commandName: "btw.abort",
      input: { ephemeralId: "ephemeral-btw-1" },
      idempotencyKey: "idem-btw-abort" as IdempotencyKey,
      requestId: "client-req-btw-abort" as CommandRequestId,
    });
    await waitUntil(() => live.invokes.length === 1);
    assert.deepEqual(live.invokes[0]?.operation, { kind: "btw.abort", ephemeralId: "ephemeral-btw-1" });
    assert.equal("expectedStateVersion" in (live.invokes[0] ?? {}), false);

    await composition.facade.command({
      commandName: "btw.branch",
      input: { branchToken: "branch-token-1" },
      idempotencyKey: "idem-btw-branch" as IdempotencyKey,
      requestId: "client-req-btw-branch" as CommandRequestId,
    });
    await waitUntil(() => live.invokes.length === 2);
    assert.deepEqual(live.invokes[1]?.operation, { kind: "btw.branch", branchToken: "branch-token-1" });
    await waitUntil(() => events.some((event) => event.kind === "command.receipt" && event.receipt.requestId === "client-req-btw-branch"));
    const receiptEvent = events.find((event) => event.kind === "command.receipt" && event.receipt.requestId === "client-req-btw-branch");
    assert.equal(receiptEvent?.kind, "command.receipt");
    if (receiptEvent?.kind !== "command.receipt") return;
    assert.equal(receiptEvent.receipt.status, "completed");
    assert.deepEqual(receiptEvent.receipt.result, {
      snapshot: live.snapshot,
      branched: true,
      newSessionId: "session-btw-branch",
      newLeafId: "leaf-btw",
    });
  });
});

test("operator.invoke completion carries the command output envelope", async () => {
  await withReady(async ({ composition, live }) => {
    const events: ClientEvent[] = [];
    composition.facade.subscribe({ scope: "all" }, (event) => events.push(event));
    await composition.facade.command({
      commandName: "operator.invoke",
      input: { commandId: "builtin.export" },
      idempotencyKey: "idem-invoke-export" as IdempotencyKey,
      requestId: "client-req-export-1" as CommandRequestId,
    });
    await waitUntil(() => live.invokes.length === 1);
    await waitUntil(() => events.some((event) => event.kind === "command.receipt"));
    const receiptEvent = events.find((event) => event.kind === "command.receipt");
    assert.equal(receiptEvent?.kind, "command.receipt");
    if (receiptEvent?.kind !== "command.receipt") return;
    assert.equal(receiptEvent.receipt.status, "completed");
    assert.deepEqual(receiptEvent.receipt.result, {
      snapshot: live.snapshot,
      output: ["Session exported to: omp-session-x.html"],
      result: { consumed: true },
    });
  });
});

test("session.tree.navigate completion keeps editor fill-back and fences replay before receipt publication", async () => {
  await withReady(async ({ composition, live }) => {
    const events: ClientEvent[] = [];
    let resetsAtReceipt: readonly string[] = [];
    composition.facade.subscribe({ scope: "all" }, (event) => {
      events.push(event);
      if (event.kind === "command.receipt") resetsAtReceipt = [...live.replayResets];
    });
    await composition.facade.command({
      commandName: "session.tree.navigate",
      input: { targetId: "entry-1" },
      idempotencyKey: "idem-tree-navigate-1" as IdempotencyKey,
      requestId: "client-req-tree-navigate-1" as CommandRequestId,
    });
    await waitUntil(() => live.invokes.length === 1);
    await waitUntil(() => events.some((event) => event.kind === "command.receipt"));
    const receiptEvent = events.find((event) => event.kind === "command.receipt");
    assert.equal(receiptEvent?.kind, "command.receipt");
    if (receiptEvent?.kind !== "command.receipt") return;
    assert.equal(receiptEvent.receipt.status, "completed");
    assert.deepEqual(receiptEvent.receipt.result, {
      cancelled: false,
      editorText: "from-runtime",
      editorImages: [{ type: "image", mimeType: "image/png", data: "YWFh" }],
      leafId: "leaf-1",
      aborted: false,
      askReanswerCommitted: false,
      snapshot: live.snapshot,
    });
    assert.deepEqual(resetsAtReceipt, [SESSION_A]);
  });
});

test("session.tree.branch completion keeps sessionId and editor fill-back beside the snapshot", async () => {
  await withReady(async ({ composition, live }) => {
    const events: ClientEvent[] = [];
    composition.facade.subscribe({ scope: "all" }, (event) => events.push(event));
    await composition.facade.command({
      commandName: "session.tree.branch",
      input: { targetId: "entry-1" },
      idempotencyKey: "idem-tree-branch-1" as IdempotencyKey,
      requestId: "client-req-tree-branch-1" as CommandRequestId,
    });
    await waitUntil(() => live.invokes.length === 1);
    await waitUntil(() => events.some((event) => event.kind === "command.receipt"));
    const receiptEvent = events.find((event) => event.kind === "command.receipt");
    assert.equal(receiptEvent?.kind, "command.receipt");
    if (receiptEvent?.kind !== "command.receipt") return;
    assert.equal(receiptEvent.receipt.status, "completed");
    assert.deepEqual(receiptEvent.receipt.result, {
      cancelled: false,
      editorText: "from-runtime",
      editorImages: [{ type: "image", mimeType: "image/png", data: "YWFh" }],
      sessionId: "branched-session",
      snapshot: live.snapshot,
    });
  });
});

test("session.fork completion exposes its clone identity beside the unchanged source snapshot", async () => {
  await withReady(async ({ composition, live }) => {
    const events: ClientEvent[] = [];
    composition.facade.subscribe({ scope: "all" }, (event) => events.push(event));
    await composition.facade.command({
      commandName: "session.fork",
      input: {},
      idempotencyKey: "idem-fork-1" as IdempotencyKey,
      requestId: "client-req-fork-1" as CommandRequestId,
    });
    await waitUntil(() => live.invokes.length === 1);
    await waitUntil(() => events.some((event) => event.kind === "command.receipt"));
    const receiptEvent = events.find((event) => event.kind === "command.receipt");
    assert.equal(receiptEvent?.kind, "command.receipt");
    if (receiptEvent?.kind !== "command.receipt") return;
    assert.equal(receiptEvent.receipt.status, "completed");
    assert.deepEqual(receiptEvent.receipt.result, { forked: true, sourceSessionId: SESSION_A, newSessionId: "forked-session", mode: "head", hasMessages: true, snapshot: live.snapshot });
    assert.equal(live.snapshot.sessionId, SESSION_A);
    assert.deepEqual(live.replayResets, []);
  });
});

test("fork public completion waits for the private Main handoff without exposing it", async () => {
  let finishStage!: () => void;
  const staged = new Promise<void>(resolve => { finishStage = resolve; });
  let started = false;
  await withReady(async ({ composition, live }) => {
    const events: ClientEvent[] = [];
    composition.facade.subscribe({ scope: "all" }, event => events.push(event));
    await composition.facade.command({ commandName: "session.fork", input: { mode: "head" },
      idempotencyKey: "fork-private-stage" as IdempotencyKey, requestId: "fork-private-stage" as CommandRequestId });
    await waitUntil(() => started);
    assert.equal(events.some(event => event.kind === "command.receipt"), false);
    finishStage();
    await waitUntil(() => events.some(event => event.kind === "command.receipt"));
    const event = events.find(event => event.kind === "command.receipt");
    assert.equal(event?.kind, "command.receipt");
    if (event?.kind !== "command.receipt") return;
    assert.equal(event.receipt.status, "completed");
    assert.deepEqual(event.receipt.result, { forked: true, sourceSessionId: SESSION_A, newSessionId: "forked-session", mode: "head", hasMessages: true, snapshot: live.snapshot });
    assert.doesNotMatch(JSON.stringify(events), /private-fixture-value|importToken|grants/);
    assert.equal(live.snapshot.sessionId, SESSION_A);
  }, { stageForkSecretTransfer: async (source, clone) => {
    assert.equal(source.controller.publication()?.snapshot.sessionId, SESSION_A);
    assert.equal(clone, "forked-session"); started = true;
    await staged;
  } });
});

test("bootstrap messagesCursor is only the opaque hint", async () => {
  await withReady(async ({ composition }) => {
    const bootstrap = await composition.facade.bootstrap();
    assert.equal(bootstrap.messagesCursor, "opaque-head-hint");
    assert.equal("items" in bootstrap, false);
  });
});

test("transcript query follows the live session after resume", async () => {
  await withReady(async ({ composition, live, switches }) => {
    const accepted = await composition.facade.command({
      commandName: "session.resume",
      input: { threadId: threadIdFor(SESSION_B) },
      idempotencyKey: "idem-resume-b" as IdempotencyKey,
      requestId: "req-resume-b" as CommandRequestId,
    });
    assert.equal(accepted.status, "accepted");
    await waitUntil(() => switches.length === 1);
    assert.deepEqual(switches[0], { kind: "resume", sessionId: SESSION_B });
    assert.equal(live.snapshot.sessionId, SESSION_B);
    const page = await composition.facade.query({ queryName: "session.transcript.read", input: {} });
    assert.equal(page.ok, true);
    if (!page.ok) return;
    assert.equal(page.result.sessionId, SESSION_B);
  });
});

test("session.create starts a fresh sibling Runtime session", async () => {
  await withReady(async ({ composition, live, switches }) => {
    const receipts: string[] = [];
    composition.facade.subscribe({ scope: "all" }, (event) => {
      if (event.kind === "command.receipt") receipts.push(event.receipt.status);
    });
    const accepted = await composition.facade.command({
      commandName: "session.create",
      input: {},
      idempotencyKey: "idem-create-fresh" as IdempotencyKey,
      requestId: "req-create-fresh" as CommandRequestId,
    });
    assert.equal(accepted.status, "accepted");
    await waitUntil(() => receipts.includes("completed"));
    assert.deepEqual(switches, [{ kind: "fresh" }]);
    assert.equal(live.snapshot.sessionId, "session-fresh");
  });
});

test("session.create applies staged model, thinking and approval before returning its snapshot", async () => {
  await withReady(async ({ composition, live, switches }) => {
    const requestId = "req-create-staged" as CommandRequestId;
    const receiptPromise = new Promise<Extract<ClientEvent, { kind: "command.receipt" }>>((resolve) => {
      const unsubscribe = composition.facade.subscribe({ scope: "all" }, event => {
        if (event.kind === "command.receipt" && event.receipt.requestId === requestId) {
          unsubscribe(); resolve(event);
        }
      });
    });
    const accepted = await composition.facade.command({
      commandName: "session.create",
      input: { model: "test/chosen", thinking: "high", approvalMode: "write" },
      idempotencyKey: "idem-create-staged" as IdempotencyKey,
      requestId,
    });
    assert.equal(accepted.status, "accepted");
    const event = await receiptPromise;
    assert.equal(event.receipt.status, "completed");
    if (event.receipt.status !== "completed") return;
    const result = event.receipt.result as OperatorStateSnapshot;
    assert.deepEqual(switches, [{ kind: "fresh" }]);
    assert.equal(result.model?.selector, "test/chosen");
    assert.equal(result.model?.thinking, "high");
    assert.equal(result.approvalMode, "write");
    assert.deepEqual(live.invokes.map(request => "operation" in request ? request.operation.kind : ""), [
      "session.thinking.set", "permissions.mode.set",
    ]);
  });
});

test("session.create accepts max and auto thinking selectors and respects configuredThinking", async () => {
  await withReady(async ({ composition, live }) => {
    for (const level of ["max", "auto"] as const) {
      const requestId = `req-create-${level}` as CommandRequestId;
      const receiptPromise = new Promise<Extract<ClientEvent, { kind: "command.receipt" }>>((resolve) => {
        const unsubscribe = composition.facade.subscribe({ scope: "all" }, event => {
          if (event.kind === "command.receipt" && event.receipt.requestId === requestId) {
            unsubscribe(); resolve(event);
          }
        });
      });
      await composition.facade.command({
        commandName: "session.create",
        input: { model: "test/chosen", thinking: level },
        idempotencyKey: `idem-create-${level}` as IdempotencyKey,
        requestId,
      });
      const event = await receiptPromise;
      assert.equal(event.receipt.status, "completed");
      if (event.receipt.status !== "completed") return;
      const result = event.receipt.result as OperatorStateSnapshot;
      assert.equal(result.model?.configuredThinking, level);
    }
    assert.deepEqual(
      live.invokes.map(request => "operation" in request && request.operation.kind === "session.thinking.set" ? request.operation.level : undefined),
      ["max", "auto"],
    );
  });
});

test("resume of an unknown threadId does not switch the session", async () => {
  await withReady(async ({ composition, live, switches }) => {
    const receipts: string[] = [];
    composition.facade.subscribe({ scope: "all" }, (event) => {
      if (event.kind === "command.receipt") receipts.push(event.receipt.status);
    });
    await composition.facade.command({
      commandName: "session.resume",
      input: { threadId: "thread-unknown" as ThreadId },
      idempotencyKey: "idem-resume-unknown" as IdempotencyKey,
      requestId: "req-resume-unknown" as CommandRequestId,
    });
    await waitUntil(() => receipts.includes("failed"));
    assert.deepEqual(switches, []);
    assert.equal(live.snapshot.sessionId, SESSION_A);
  });
});

test("resume while streaming is rejected and keeps the current session", async () => {
  await withReady(
    async ({ composition, live, switches }) => {
      const receipts: string[] = [];
      composition.facade.subscribe({ scope: "all" }, (event) => {
        if (event.kind === "command.receipt") receipts.push(event.receipt.status);
      });
      await composition.facade.command({
        commandName: "session.resume",
        input: { threadId: threadIdFor(SESSION_B) },
        idempotencyKey: "idem-resume-busy" as IdempotencyKey,
        requestId: "req-resume-busy" as CommandRequestId,
      });
      await waitUntil(() => receipts.includes("failed"));
      assert.deepEqual(switches, []);
      assert.equal(live.snapshot.sessionId, SESSION_A);
    },
    { streaming: true },
  );
});

test("multi-session port may select a sibling while the current Session keeps streaming", async () => {
  await withReady(
    async ({ composition, live, switches }) => {
      const receipts: string[] = [];
      composition.facade.subscribe({ scope: "all" }, (event) => {
        if (event.kind === "command.receipt") receipts.push(event.receipt.status);
      });
      await composition.facade.command({
        commandName: "session.resume",
        input: { threadId: threadIdFor(SESSION_B) },
        idempotencyKey: "idem-resume-concurrent" as IdempotencyKey,
        requestId: "req-resume-concurrent" as CommandRequestId,
      });
      await waitUntil(() => receipts.includes("completed"));
      assert.deepEqual(switches, [{ kind: "resume", sessionId: SESSION_B }]);
      assert.equal(live.snapshot.sessionId, SESSION_B);
    },
    { streaming: true, concurrentSessions: true },
  );
});

test("resume of the current session is a no-op", async () => {
  await withReady(async ({ composition, switches }) => {
    const receipts: string[] = [];
    composition.facade.subscribe({ scope: "all" }, (event) => {
      if (event.kind === "command.receipt") receipts.push(event.receipt.status);
    });
    await composition.facade.command({
      commandName: "session.resume",
      input: { threadId: threadIdFor(SESSION_A) },
      idempotencyKey: "idem-resume-same" as IdempotencyKey,
      requestId: "req-resume-same" as CommandRequestId,
    });
    await waitUntil(() => receipts.includes("completed"));
    assert.deepEqual(switches, []);
  });
});

test("resume without a current Runtime snapshot starts the session via switchSession", async () => {
  await withReady(
    async ({ composition, live, switches }) => {
      const receipts: string[] = [];
      composition.facade.subscribe({ scope: "all" }, (event) => {
        if (event.kind === "command.receipt") receipts.push(event.receipt.status);
      });
      const accepted = await composition.facade.command({
        commandName: "session.resume",
        input: { threadId: threadIdFor(SESSION_B) },
        idempotencyKey: "idem-resume-cold" as IdempotencyKey,
        requestId: "req-resume-cold" as CommandRequestId,
      });
      assert.equal(accepted.status, "accepted");
      await waitUntil(() => receipts.includes("completed"));
      assert.deepEqual(switches, [{ kind: "resume", sessionId: SESSION_B }]);
      assert.equal(live.snapshot.sessionId, SESSION_B);
    },
    { startSession: false },
  );
});

test("reload does not replay conversation deltas buffered on the old facade", async () => {
  await withReady(async ({ composition, live }) => {
    const first: string[] = [];
    composition.facade.subscribe({ scope: "all" }, (event) => {
      if (event.kind === "conversation.changed") first.push(event.update.kind);
    });
    const started: StudioConversationForward = {
      streamSeq: 1,
      envelope: {
        type: "studio.event",
        runtimeEpoch: 1 as RuntimeEpoch,
        eventSeq: 2 as never,
        stateVersion: 1 as StateVersion,
        occurredAt: T0,
        event: {
          kind: "conversation.message.started",
          sessionId: SESSION_A,
          turnId: "turn-1",
          messageId: "msg-1",
          role: "assistant",
          createdAt: T0,
        },
      },
    };
    for (const listener of live.conversationListeners) listener(started);
    assert.deepEqual(first, ["conversation.message.started"]);
    const reloaded = await composition.reload();
    const second: string[] = [];
    reloaded.facade.subscribe({ scope: "all" }, (event) => {
      if (event.kind === "conversation.changed") second.push(event.update.kind);
    });
    assert.deepEqual(second, []);
  });
});

test("resident resume replays an open thinking message after the selected Runtime publication", async () => {
  await withReady(async ({ composition, live }) => {
    live.conversationReplay = [
      {
        streamSeq: 1,
        envelope: {
          type: "studio.event",
          runtimeEpoch: 2 as RuntimeEpoch,
          eventSeq: 2 as never,
          stateVersion: 1 as StateVersion,
          occurredAt: T0,
          event: {
            kind: "conversation.message.started",
            sessionId: SESSION_B,
            turnId: "turn-live",
            messageId: "message-live",
            role: "assistant",
            createdAt: T0,
          },
        },
      },
      {
        streamSeq: 2,
        envelope: {
          type: "studio.event",
          runtimeEpoch: 2 as RuntimeEpoch,
          eventSeq: 3 as never,
          stateVersion: 1 as StateVersion,
          occurredAt: T0,
          event: {
            kind: "conversation.message.delta",
            sessionId: SESSION_B,
            turnId: "turn-live",
            messageId: "message-live",
            blockId: "thinking-0",
            blockType: "thinking",
            delta: "切回后仍可见",
          },
        },
      },
    ];
    const events: ClientEvent[] = [];
    composition.facade.subscribe({ scope: "all" }, (event) => events.push(event));

    await composition.facade.command({
      commandName: "session.resume",
      input: { threadId: threadIdFor(SESSION_B) },
      idempotencyKey: "idem-resume-live-replay" as IdempotencyKey,
      requestId: "req-resume-live-replay" as CommandRequestId,
    });
    await waitUntil(() => events.some((event) => event.kind === "conversation.changed" && event.update.kind === "conversation.message.delta"));

    const runtimeIndex = events.findIndex((event) => event.kind === "snapshot" && event.snapshot.sessionId === SESSION_B);
    const thinkingIndex = events.findIndex((event) => event.kind === "conversation.changed" && event.update.kind === "conversation.message.delta");
    assert.notEqual(runtimeIndex, -1);
    assert.equal(thinkingIndex > runtimeIndex, true);
    const thinking = events[thinkingIndex];
    assert.equal(thinking?.kind, "conversation.changed");
    if (thinking?.kind === "conversation.changed" && thinking.update.kind === "conversation.message.delta") {
      assert.equal(thinking.update.delta, "切回后仍可见");
    }
  }, { concurrentSessions: true });
});

test("session.archive on a streaming resident session resolves in memory, aborts stream and switches off", async () => {
  await withReady(async ({ composition, live, switches }) => {
    // Session is streaming and not present in catalog.list()
    const result = await composition.facade.command({
      commandName: "session.archive",
      input: { threadId: threadIdFor(SESSION_A) },
      idempotencyKey: "idem-archive-streaming" as IdempotencyKey,
      requestId: "req-archive-streaming" as CommandRequestId,
    });
    assert.equal(result.status, "accepted");
    // Verified abort invoke was dispatched
    const abortInvoke = live.invokes.find((req) => req.operation.kind === "core.abort");
    assert.notEqual(abortInvoke, undefined);
    // Verified session was switched off
    assert.equal(switches.some((sw) => sw.kind === "fresh"), true);
  }, { catalog: [], streaming: true });
});
