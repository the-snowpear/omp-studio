import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  ClientEvent,
  CommandRequestId,
  IdempotencyKey,
  PublicAuthorityIdentity,
  ResidentsReadModel,
  RuntimeInstallState,
  StudioRuntimeSettingsGetResult,
  WorkspaceId,
} from "@omp-studio/client-contract";
import type { OperatorStateSnapshot, StudioOperation, RuntimeEpoch, RuntimeId, SessionId, StateVersion } from "@omp-studio/studio-protocol";
import { StudioHostClientFacade, createDefaultHostDiagnosticsFactory } from "../src/index.js";
import type { HostInvokeOutcome, HostRuntimeDisconnect, HostRuntimeHelloView, HostRuntimeUnavailable } from "../src/services.js";
import type { HostBackend, RuntimePublication } from "@omp-studio/studio-host";

const snapshot: OperatorStateSnapshot = {
  runtimeId: "runtime-1" as RuntimeId,
  runtimeEpoch: 1 as RuntimeEpoch,
  stateVersion: 4 as StateVersion,
  sessionId: "session-1" as SessionId,
  isStreaming: false,
  isCompacting: false,
  activeMode: "plan",
  approvalMode: "always-ask",
  pendingMessages: 0,
  activeCommandIds: [],
  agentsRevision: 0,
  jobsRevision: 0,
  agents: [],
  jobs: [],
};

function makeFacade(invocations: StudioOperation[], install: () => Promise<RuntimeInstallState> = async () => ({ status: "installed", signature: "unknown" }),
  invokeOverride?: (operation: StudioOperation) => Promise<HostInvokeOutcome>,
  onPublication?: (listener: (publication: RuntimePublication) => void) => () => void): StudioHostClientFacade {
  return new StudioHostClientFacade({
    authority: { authorityId: "authority-1" as PublicAuthorityIdentity["authorityId"], authorityEpoch: 1 as PublicAuthorityIdentity["authorityEpoch"] },
    platform: "win32",
    arch: "x64",
    backend: {} as HostBackend,
    capabilityManifest: () => undefined,
    commandManifest: () => undefined,
    runtime: {
      hello: () => ({ runtimeId: "runtime-1", runtimeEpoch: 1, classification: "managed" }),
      snapshot: () => snapshot,
      ...(onPublication === undefined ? {} : { onPublication }),
    },
    catalog: { list: () => [] },
    diagnostics: createDefaultHostDiagnosticsFactory(),
    install,
    commands: {
      resume: () => snapshot,
      drop: () => snapshot,
      respond: () => snapshot,
      invoke: (operation): HostInvokeOutcome | Promise<HostInvokeOutcome> => {
        if (invokeOverride !== undefined) return invokeOverride(operation);
        invocations.push(operation);
        switch (operation.kind) {
          case "runtime.settings.get":
            return {
              values: { extendedContext: true },
            } satisfies StudioRuntimeSettingsGetResult;
          case "runtime.settings.set":
            return { key: operation.key, value: operation.value, persisted: operation.persist };
          case "mode.plan.review.saveAndQuit":
            return {
              saved: true,
              path: operation.path,
              exitedPlan: true,
              newSession: "started",
              sessionId: "session-2" as SessionId,
            };
          default:
            return snapshot;
        }
      },
    },
  });
}

async function waitForReceipt(events: ClientEvent[], requestId: CommandRequestId): Promise<Extract<ClientEvent, { kind: "command.receipt" }>> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const receipt = events.find(
      (event): event is Extract<ClientEvent, { kind: "command.receipt" }> =>
        event.kind === "command.receipt" && event.receipt.requestId === requestId,
    );
    if (receipt !== undefined) return receipt;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  throw new Error(`receipt ${requestId} was not emitted`);
}

test("Runtime install business failure emits a failed terminal receipt", async () => {
  const facade = makeFacade([], async () => ({ status: "failed", signature: "verified", message: "Runtime did not start" }));
  const events: ClientEvent[] = [];
  facade.subscribe({ scope: "all" }, (event) => events.push(event));
  const requestId = "install-failed" as CommandRequestId;
  try {
    await facade.command({ commandName: "runtime.install", input: {}, requestId, idempotencyKey: "install-failed" as IdempotencyKey });
    const { receipt } = await waitForReceipt(events, requestId);
    assert.equal(receipt.status, "failed");
    if (receipt.status === "failed") assert.match(receipt.error.message, /did not start/);
  } finally { await facade.close(); }
});

test("Runtime install fences concurrent installs and commands until the terminal receipt", async () => {
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  let installs = 0;
  const invokes: StudioOperation[] = [];
  const facade = makeFacade(invokes, async () => { installs += 1; await gate; return { status: "installed", signature: "verified" }; });
  const events: ClientEvent[] = [];
  facade.subscribe({ scope: "all" }, (event) => events.push(event));
  const request = { commandName: "runtime.install" as const, input: {}, requestId: "install-one" as CommandRequestId, idempotencyKey: "install-one" as IdempotencyKey };
  try {
    await facade.command(request);
    await facade.command(request);
    await assert.rejects(facade.command({ ...request, requestId: "install-two" as CommandRequestId, idempotencyKey: "install-two" as IdempotencyKey }), { code: "UNAVAILABLE" });
    await assert.rejects(facade.command({ commandName: "runtime.settings.set", input: { key: "extendedContext", value: false, persist: true }, requestId: "settings-during-update" as CommandRequestId, idempotencyKey: "settings-during-update" as IdempotencyKey }), { code: "UNAVAILABLE" });
    assert.equal(installs, 1);
    assert.deepEqual(invokes, []);
    finish();
    assert.equal((await waitForReceipt(events, request.requestId)).receipt.status, "completed");
    await facade.command({ commandName: "runtime.settings.set", input: { key: "extendedContext", value: false, persist: true }, requestId: "settings-after-update" as CommandRequestId, idempotencyKey: "settings-after-update" as IdempotencyKey });
    assert.equal(invokes.length, 1);
  } finally { finish(); await facade.close(); }
});

test("Runtime install refuses an earlier command whose result has not reached the snapshot", async () => {
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  const facade = makeFacade([], undefined, async () => { await gate; return snapshot; });
  const events: ClientEvent[] = [];
  facade.subscribe({ scope: "all" }, (event) => events.push(event));
  try {
    await facade.command({ commandName: "runtime.settings.get", input: {}, requestId: "pending" as CommandRequestId, idempotencyKey: "pending" as IdempotencyKey });
    const install = { commandName: "runtime.install" as const, input: {}, requestId: "install-after-pending" as CommandRequestId, idempotencyKey: "install-after-pending" as IdempotencyKey };
    await assert.rejects(facade.command(install), { code: "UNAVAILABLE" });
    finish();
    await waitForReceipt(events, "pending" as CommandRequestId);
    await facade.command(install);
    assert.equal((await waitForReceipt(events, install.requestId)).receipt.status, "completed");
  } finally { finish(); await facade.close(); }
});

test("Host maps Runtime mirror commands to StudioOperation and forwards typed receipts", async () => {
  const invocations: StudioOperation[] = [];
  const facade = makeFacade(invocations);
  const events: ClientEvent[] = [];
  const unsubscribe = facade.subscribe({ scope: "all" }, (event) => events.push(event));
  try {
    const requests = [
      {
        commandName: "runtime.settings.get" as const,
        input: { keys: ["extendedContext"] as const },
        requestId: "request-settings-get" as CommandRequestId,
        idempotencyKey: "idem-settings-get" as IdempotencyKey,
      },
      {
        commandName: "runtime.settings.set" as const,
        input: { key: "extendedContext" as const, value: false, persist: true },
        requestId: "request-settings-set" as CommandRequestId,
        idempotencyKey: "idem-settings-set" as IdempotencyKey,
      },
      {
        commandName: "mode.plan.review.saveAndQuit" as const,
        input: { path: "plans/plan.md" },
        requestId: "request-plan-save" as CommandRequestId,
        idempotencyKey: "idem-plan-save" as IdempotencyKey,
      },
      {
        commandName: "agent.command.invoke" as const,
        input: { agentId: "child", expectedGeneration: 2, command: "session", args: "info" },
        requestId: "request-agent-invoke" as CommandRequestId,
        idempotencyKey: "idem-agent-invoke" as IdempotencyKey,
      },
      {
        commandName: "agent.view.focus" as const,
        input: { agentId: "child" },
        requestId: "request-agent-focus" as CommandRequestId,
        idempotencyKey: "idem-agent-focus" as IdempotencyKey,
      },
    ];
    for (const request of requests) {
      const accepted = await facade.command(request);
      assert.equal(accepted.status, "accepted");
      const receipt = await waitForReceipt(events, request.requestId);
      assert.equal(receipt.receipt.status, "completed");
    }
    assert.deepEqual(invocations, [
      { kind: "runtime.settings.get", keys: ["extendedContext"] },
      { kind: "runtime.settings.set", key: "extendedContext", value: false, persist: true },
      { kind: "mode.plan.review.saveAndQuit", path: "plans/plan.md" },
      { kind: "agent.command.invoke", agentId: "child", expectedGeneration: 2, command: "session", args: "info" },
      { kind: "agent.view.focus", agentId: "child" },
    ]);
  } finally {
    unsubscribe();
    await facade.close();
  }
});

test("Runtime mirror dispatch resolves the operation kind from commandName, not from a forged input kind", async () => {
  const invocations: StudioOperation[] = [];
  const facade = makeFacade(invocations);
  const events: ClientEvent[] = [];
  const unsubscribe = facade.subscribe({ scope: "all" }, (event) => events.push(event));
  try {
    // A forged input `kind` never reaches dispatch: the command dispatches as
    // its commandName; Runtime validates the resulting operation.
    const acceptId = "request-forged-kind-ok" as CommandRequestId;
    await facade.command({
      commandName: "runtime.settings.set",
      input: { kind: "runtime.settings.get", key: "extendedContext", value: false, persist: true } as never,
      requestId: acceptId,
      idempotencyKey: "idem-forged-kind-ok" as IdempotencyKey,
    });
    const accepted = await waitForReceipt(events, acceptId);
    assert.equal(accepted.receipt.status, "completed");
    assert.deepEqual(invocations, [
      { kind: "runtime.settings.set", key: "extendedContext", value: false, persist: true },
    ]);
  } finally {
    unsubscribe();
    await facade.close();
  }
});

test("same-version Runtime recovery replays after a connection fence without lowering the watermark", async () => {
  let live = true;
  let available: OperatorStateSnapshot | undefined = snapshot;
  let publish!: (publication: RuntimePublication) => void;
  let wake!: (residents: ResidentsReadModel) => void;
  const facade = new StudioHostClientFacade({
    authority: { authorityId: "authority-1" as PublicAuthorityIdentity["authorityId"], authorityEpoch: 1 as PublicAuthorityIdentity["authorityEpoch"] },
    platform: "win32", arch: "x64", backend: {} as HostBackend,
    capabilityManifest: () => undefined, commandManifest: () => undefined,
    runtime: {
      hello: () => live ? { runtimeId: "runtime-1", runtimeEpoch: 1, classification: "managed" } : undefined,
      snapshot: () => available,
      unavailable: () => live ? undefined : { code: "launch-failed", reason: "recovery pending" },
      onPublication(listener) { publish = listener; return () => undefined; },
    },
    residents: {
      list: () => ({ residents: [], generatedAt: "2026-10-29T00:00:00.000Z" }),
      onChanged(listener) { wake = listener; return () => undefined; },
    },
    catalog: { list: () => [] }, diagnostics: createDefaultHostDiagnosticsFactory(),
    install: async () => ({ status: "installed", signature: "unknown" }),
  });
  const events: ClientEvent[] = [];
  facade.subscribe({ scope: "all" }, event => events.push(event));
  const publishVersion = (version: number) => publish({
    commitSeq: version, publishedAt: "2026-10-29T00:00:00.000Z",
    snapshot: { ...snapshot, stateVersion: version as StateVersion }, terminalOutcomes: [],
  });
  const wakeConnection = () => wake({ residents: [], generatedAt: "2026-10-29T00:00:00.000Z" });
  const countSnapshots = () => events.filter(event => event.kind === "snapshot").length;
  try {
    publishVersion(4);
    publishVersion(4);
    assert.equal(countSnapshots(), 1);
    for (const unavailable of [false, true]) {
      available = undefined;
      live = !unavailable;
      wakeConnection(); // May run before the publication via connectionChanged.
      assert.equal(events.filter(event => event.kind === "runtime.changed").at(-1)?.connection.status, unavailable ? "unavailable" : "connecting");
      live = true;
      available = snapshot;
      wakeConnection(); // The recovery sync must not consume the replay flag.
      const before = countSnapshots();
      publishVersion(3);
      assert.equal(countSnapshots(), before, "stale lower version must not restore a fenced snapshot");
      publishVersion(4);
      publishVersion(4);
      assert.equal(countSnapshots(), before + 1, "exactly one same-version recovery snapshot");
    }
    publishVersion(5);
    publishVersion(4);
    assert.equal(countSnapshots(), 4, "normal publications remain monotonic and deduped");
    const row = { sessionId: snapshot.sessionId, workspaceId: "ws" as WorkspaceId,
      phase: "waiting" as const, waitKind: "approval" as const, pendingMessages: 0, lastActivityAt: "same" };
    const before = events.filter(event => event.kind === "residents.changed").length;
    for (const id of ["approval1", "approval1", "approval2"]) {
      wake({ generatedAt: "same", residents: [{ ...row, attention: { wait: { id, kind: "approval" } } }] });
    }
    assert.equal(events.filter(event => event.kind === "residents.changed").length - before, 2,
      "a second approval is delivered even in the same millisecond");
  } finally { await facade.close(); }
});

test("snapshot dedupe still delivers terminal Runtime receipts", async () => {
  let publish!: (publication: RuntimePublication) => void;
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const facade = makeFacade([], undefined, async () => { await gate; return snapshot; }, listener => {
    publish = listener;
    return () => undefined;
  });
  const events: ClientEvent[] = [];
  facade.subscribe({ scope: "all" }, event => events.push(event));
  const requestId = "deduped-terminal" as CommandRequestId;
  try {
    const publication: RuntimePublication = { commitSeq: 1, publishedAt: "2026-10-29T00:00:00.000Z", snapshot, terminalOutcomes: [] };
    publish(publication);
    await facade.command({ commandName: "runtime.settings.get", input: {}, requestId, idempotencyKey: requestId as unknown as IdempotencyKey });
    publish({ ...publication, terminalOutcomes: [{
      commandId: "deduped-command" as never, requestId, runtimeId: snapshot.runtimeId, runtimeEpoch: snapshot.runtimeEpoch,
      operationKind: "runtime.settings.get", requestedAt: publication.publishedAt, terminalAt: publication.publishedAt,
      status: "failed", errorCode: "UNAVAILABLE", errorMessage: "Runtime disconnected",
    }] });
    assert.equal(events.filter(event => event.kind === "snapshot").length, 1);
    assert.equal((await waitForReceipt(events, requestId)).receipt.status, "failed");
  } finally { finish(); await facade.close(); }
});

test("resident lifecycle loss publishes runtime.changed before the broker summary", async () => {
  let live = true;
  let publishResidents: ((residents: ResidentsReadModel) => void) | undefined;
  const facade = new StudioHostClientFacade({
    authority: { authorityId: "authority-1" as PublicAuthorityIdentity["authorityId"], authorityEpoch: 1 as PublicAuthorityIdentity["authorityEpoch"] },
    platform: "win32",
    arch: "x64",
    backend: {} as HostBackend,
    capabilityManifest: () => undefined,
    commandManifest: () => undefined,
    runtime: {
      hello: () => live ? ({ runtimeId: "runtime-1", runtimeEpoch: 1, classification: "managed" }) : undefined,
      // Preserve the stale controller publication to match the lease-loss
      // incident: hello is gone before the old snapshot holder is replaced.
      snapshot: () => snapshot,
      disconnect: () => live ? undefined : ({ code: "pipe-closed", reason: "Bridge pipe closed" }),
    },
    residents: {
      list: () => ({ residents: [], generatedAt: "2026-08-30T12:00:00.000Z" }),
      onChanged(listener) {
        publishResidents = listener;
        return () => { publishResidents = undefined; };
      },
    },
    catalog: { list: () => [] },
    diagnostics: createDefaultHostDiagnosticsFactory(),
    install: async (): Promise<RuntimeInstallState> => ({ status: "installed", signature: "unknown" }),
  });
  const events: ClientEvent[] = [];
  const unsubscribe = facade.subscribe({ scope: "all" }, (event) => events.push(event));
  try {
    live = false;
    publishResidents?.({ residents: [], generatedAt: "2026-08-30T12:00:01.000Z" });

    const runtimeChangedIndex = events.findIndex((event) => event.kind === "runtime.changed");
    const residentsChangedIndex = events.findIndex((event) => event.kind === "residents.changed");
    assert.equal(runtimeChangedIndex, 0);
    assert.ok(residentsChangedIndex > runtimeChangedIndex);
    const runtimeChanged = events[runtimeChangedIndex];
    if (runtimeChanged?.kind === "runtime.changed") {
      assert.equal(runtimeChanged.connection.status, "disconnected");
      assert.equal(runtimeChanged.connection.disconnectCode, "pipe-closed");
    }
  } finally {
    unsubscribe();
    await facade.close();
  }
});

test("resolver rejection changes reach bootstrap, environment, events and retained diagnostics without parsing reasons", async () => {
  let hello: HostRuntimeHelloView | undefined;
  let unavailable: HostRuntimeUnavailable | undefined = {
    code: "resolution-rejected", rejectionCode: "command-manifest-drift", reason: "candidate was not accepted",
  };
  const facade = new StudioHostClientFacade({
    authority: { authorityId: "authority-1" as PublicAuthorityIdentity["authorityId"], authorityEpoch: 1 as PublicAuthorityIdentity["authorityEpoch"] },
    platform: "win32", arch: "x64", backend: {} as HostBackend,
    capabilityManifest: () => undefined, commandManifest: () => undefined,
    runtime: { hello: () => hello, snapshot: () => hello ? snapshot : undefined, unavailable: () => unavailable },
    catalog: { list: () => [] }, diagnostics: createDefaultHostDiagnosticsFactory(),
    install: async () => ({ status: "installed", signature: "unknown" }),
  });
  const events: ClientEvent[] = [];
  facade.subscribe({ scope: "all" }, event => events.push(event));
  try {
    const bootstrap = await facade.bootstrap();
    assert.equal(bootstrap.runtime.rejectionCode, "command-manifest-drift");
    const initial = await facade.query({ queryName: "diagnostics.get", input: {} });
    if (!initial.ok) throw new Error(initial.error.message);
    assert.ok(initial.result.entries.some(entry => entry.detail?.rejectionCode === "command-manifest-drift"));

    unavailable = { ...unavailable!, rejectionCode: "capability-drift" };
    const environment = await facade.query({ queryName: "environment.get", input: {} });
    assert.ok(environment.ok && environment.result.runtime.rejectionCode === "capability-drift");
    const changed = events.filter(event => event.kind === "runtime.changed");
    assert.equal(changed.length, 1, "a classification-code-only change must reach the client");
    assert.equal(changed[0]!.connection.rejectionCode, "capability-drift");

    unavailable = undefined;
    hello = { runtimeId: "runtime-1", runtimeEpoch: 1, classification: "managed" };
    const diagnostics = await facade.query({ queryName: "diagnostics.get", input: {} });
    if (!diagnostics.ok) throw new Error(diagnostics.error.message);
    assert.ok(diagnostics.result.entries.some(entry => entry.detail?.rejectionCode === "capability-drift"));
    assert.equal((await facade.bootstrap()).runtime.rejectionCode, undefined);
  } finally { await facade.close(); }
});

test("late process-exit metadata reaches runtime.changed and remains in diagnostics after reconnect", async () => {
  let live = true;
  let loss: HostRuntimeDisconnect | undefined;
  const facade = new StudioHostClientFacade({
    authority: { authorityId: "authority-1" as PublicAuthorityIdentity["authorityId"], authorityEpoch: 1 as PublicAuthorityIdentity["authorityEpoch"] },
    platform: "win32", arch: "x64", backend: {} as HostBackend,
    capabilityManifest: () => undefined, commandManifest: () => undefined,
    runtime: {
      hello: () => live ? { runtimeId: "runtime-1", runtimeEpoch: 1, classification: "managed" } : undefined,
      snapshot: () => live ? snapshot : undefined, disconnect: () => loss,
    },
    catalog: { list: () => [] }, diagnostics: createDefaultHostDiagnosticsFactory(),
    install: async () => ({ status: "installed", signature: "unknown" }),
  });
  const events: ClientEvent[] = [];
  facade.subscribe({ scope: "all" }, event => events.push(event));
  try {
    assert.equal((await facade.bootstrap()).runtime.status, "connected");
    live = false;
    loss = { code: "process-exit", reason: "worker stopped", occurredAt: "2026-10-29T00:00:00.000Z" };
    const legacy = await facade.query({ queryName: "environment.get", input: {} });
    assert.equal(legacy.ok, true);
    assert.equal("exitCode" in legacy.result.runtime, false);
    assert.equal("exitSignal" in legacy.result.runtime, false);

    // Both updates keep the code, English sentence and timestamp unchanged.
    for (const exit of [{ exitCode: 0, exitSignal: null }, { exitCode: null, exitSignal: "SIGTERM" }] as const) {
      loss = { ...loss, ...exit };
      const environment = await facade.query({ queryName: "environment.get", input: {} });
      assert.ok(environment.ok && environment.result.runtime.exitCode === exit.exitCode && environment.result.runtime.exitSignal === exit.exitSignal);
      const changed = events.filter(event => event.kind === "runtime.changed").at(-1);
      assert.equal(changed?.connection.exitCode, exit.exitCode);
      assert.equal(changed?.connection.exitSignal, exit.exitSignal);
    }
    assert.equal(events.filter(event => event.kind === "runtime.changed").length, 3);
    const current = await facade.query({ queryName: "diagnostics.get", input: {} });
    if (!current.ok) throw new Error(current.error.message);
    assert.ok(current.result.entries.some(entry => entry.detail?.exitCode === null && entry.detail?.exitSignal === "SIGTERM"));

    live = true;
    loss = undefined;
    const diagnostics = await facade.query({ queryName: "diagnostics.get", input: {} });
    if (!diagnostics.ok) throw new Error(diagnostics.error.message);
    assert.ok(diagnostics.result.entries.some(entry => entry.detail?.exitCode === null && entry.detail?.exitSignal === "SIGTERM"));
    const recovered = (await facade.bootstrap()).runtime;
    assert.equal("exitCode" in recovered, false);
    assert.equal("exitSignal" in recovered, false);
  } finally { await facade.close(); }
});

test("dormant workspace unbinding keeps connected state without emitting false disconnect", async () => {
  let bound = true;
  let publishResidents: ((residents: ResidentsReadModel) => void) | undefined;
  const facade = new StudioHostClientFacade({
    authority: { authorityId: "authority-1" as PublicAuthorityIdentity["authorityId"], authorityEpoch: 1 as PublicAuthorityIdentity["authorityEpoch"] },
    platform: "win32",
    arch: "x64",
    backend: {} as HostBackend,
    capabilityManifest: () => undefined,
    commandManifest: () => undefined,
    runtime: {
      hello: () => bound ? ({ runtimeId: "runtime-1", runtimeEpoch: 1, classification: "managed" }) : undefined,
      snapshot: () => bound ? snapshot : undefined,
      disconnect: () => undefined,
      unavailable: () => undefined,
    },
    residents: {
      list: () => ({
        residents: [{
          sessionId: "session-1" as SessionId,
          workspaceId: "workspace-a" as WorkspaceId,
          phase: "running",
          pendingMessages: 0,
          lastActivityAt: "2026-08-30T12:00:00.000Z",
        }],
        generatedAt: "2026-08-30T12:00:00.000Z",
      }),
      onChanged(listener) {
        publishResidents = listener;
        return () => { publishResidents = undefined; };
      },
    },
    catalog: { list: () => [] },
    diagnostics: createDefaultHostDiagnosticsFactory(),
    install: async (): Promise<RuntimeInstallState> => ({ status: "installed", signature: "unknown" }),
  });
  const events: ClientEvent[] = [];
  const unsubscribe = facade.subscribe({ scope: "all" }, (event) => events.push(event));
  try {
    assert.equal((await facade.bootstrap()).runtime.sessionBound, true);
    // Unbind the active session (e.g. workspace switch to a dormant project without resident).
    bound = false;
    publishResidents?.({
      residents: [{
        sessionId: "session-1" as SessionId,
        workspaceId: "workspace-a" as WorkspaceId,
        phase: "running",
        pendingMessages: 0,
        lastActivityAt: "2026-08-30T12:00:00.000Z",
      }],
      generatedAt: "2026-08-30T12:00:01.000Z",
    });

    const runtimeChangedEvents = events.filter((event) => event.kind === "runtime.changed");
    assert.deepEqual(runtimeChangedEvents.map(event => [event.connection.status, event.connection.sessionBound]), [["connected", false]]);
    const bootstrap = await facade.bootstrap();
    assert.equal(bootstrap.runtime.status, "connected");
    assert.equal(bootstrap.runtime.sessionBound, false);
  } finally {
    unsubscribe();
    await facade.close();
  }
});

test("resume preparation cannot forge the Desktop-resolved execution directory", async () => {
  const calls: StudioOperation[] = []; const facade = makeFacade(calls);
  try {
    await assert.rejects(facade.command({ commandName: "worktrees.session.resume.prepare", requestId: "resume-private-cwd" as CommandRequestId, idempotencyKey: "resume-private-cwd" as IdempotencyKey, input: { sessionId: "session-1", executionWorkspaceId: "workspace", executionCwd: "C:/untrusted" } as never }), { code: "INVALID_ARGUMENT" });
    assert.deepEqual(calls, []);
  } finally { await facade.close(); }
});

test("in-process and Web facade reject private media grants before dispatch", async () => {
  const calls: StudioOperation[] = []; const facade = makeFacade(calls);
  try {
    await assert.rejects(facade.command({ commandName: "media.start", requestId: "media-private" as CommandRequestId, idempotencyKey: "media-private" as IdempotencyKey, input: { sessionId: "session-1", request: { type: "image", prompt: "mock" }, inputTransfers: [] } as never }), { code: "INVALID_ARGUMENT" });
    assert.deepEqual(calls, []);
  } finally { await facade.close(); }
});

test("residents.changed suppresses lastActivityAt-only churn and detects semantic outcome/error/kind changes", async () => {
  let publishResidents: ((residents: ResidentsReadModel) => void) | undefined;
  const baseRow = {
    sessionId: "session-1" as SessionId,
    workspaceId: "workspace-a" as WorkspaceId,
    phase: "idle" as const,
    pendingMessages: 0,
    lastActivityAt: "2026-12-16T00:00:00.000Z",
  };
  const facade = new StudioHostClientFacade({
    authority: { authorityId: "authority-1" as PublicAuthorityIdentity["authorityId"], authorityEpoch: 1 as PublicAuthorityIdentity["authorityEpoch"] },
    platform: "win32",
    arch: "x64",
    backend: {} as HostBackend,
    capabilityManifest: () => undefined,
    commandManifest: () => undefined,
    runtime: {
      hello: () => ({ runtimeId: "runtime-1", runtimeEpoch: 1, classification: "managed" }),
      snapshot: () => snapshot,
    },
    residents: {
      list: () => ({ residents: [baseRow], generatedAt: "2026-12-16T00:00:00.000Z" }),
      onChanged(listener) {
        publishResidents = listener;
        return () => { publishResidents = undefined; };
      },
    },
    catalog: { list: () => [] },
    diagnostics: createDefaultHostDiagnosticsFactory(),
    install: async (): Promise<RuntimeInstallState> => ({ status: "installed", signature: "unknown" }),
  });
  const residentEvents: ResidentsReadModel[] = [];
  const unsubscribe = facade.subscribe({ scope: "all" }, (event) => {
    if (event.kind === "residents.changed") residentEvents.push(event.residents);
  });
  try {
    await facade.bootstrap();
    publishResidents?.({
      residents: [{ ...baseRow, lastActivityAt: "2026-12-16T00:00:05.000Z" }],
      generatedAt: "2026-12-16T00:00:05.000Z",
    });
    assert.equal(residentEvents.length, 0, "timestamp-only update must not emit residents.changed");

    publishResidents?.({
      residents: [{ ...baseRow, lastTurnOutcome: "completed", lastActivityAt: "2026-12-16T00:00:06.000Z" }],
      generatedAt: "2026-12-16T00:00:06.000Z",
    });
    assert.equal(residentEvents.length, 1);
    assert.equal(residentEvents[0]?.residents[0]?.lastTurnOutcome, "completed");

    publishResidents?.({
      residents: [{ ...baseRow, lastTurnOutcome: "completed", lastTurnError: true, lastActivityAt: "2026-12-16T00:00:07.000Z" }],
      generatedAt: "2026-12-16T00:00:07.000Z",
    });
    assert.equal(residentEvents.length, 2);
    assert.equal(residentEvents[1]?.residents[0]?.lastTurnError, true);

    publishResidents?.({
      residents: [{ ...baseRow, lastTurnOutcome: "completed", lastTurnError: true, sessionKind: "chat", lastActivityAt: "2026-12-16T00:00:08.000Z" }],
      generatedAt: "2026-12-16T00:00:08.000Z",
    });
    assert.equal(residentEvents.length, 3);
    assert.equal(residentEvents[2]?.residents[0]?.sessionKind, "chat");
  } finally {
    unsubscribe();
    await facade.close();
  }
});
