import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  ClientCommandRequest,
  ClientError,
  ClientEvent,
  CommandInputMap,
  CommandName,
  CommandResultMap,
  PublicAuthorityIdentity,
  QueryName,
  RuntimeInstallState,
} from "@omp-studio/client-contract";
import { StudioHostError, type HostBackend, type StudioRuntimeSessionController } from "@omp-studio/studio-host";
import type { OperatorStateSnapshot, RuntimeEpoch, RuntimeId, SessionId, StateVersion, StudioRequest } from "@omp-studio/studio-protocol";
import { createDefaultHostDiagnosticsFactory, StudioHostClientFacade } from "../src/index.js";

const snapshot: OperatorStateSnapshot = {
  runtimeId: "runtime-1" as RuntimeId,
  runtimeEpoch: 1 as RuntimeEpoch,
  stateVersion: 1 as StateVersion,
  sessionId: "session-1" as SessionId,
  isStreaming: false,
  isCompacting: false,
  activeMode: "normal",
  approvalMode: "always-ask",
  pendingMessages: 0,
  activeCommandIds: [],
  agentsRevision: 0,
  jobsRevision: 0,
  agents: [],
  jobs: [],
};

// These requests must remain queries, with no key in either public command map.
const privateQueries = [
  { queryName: "secrets.detectPaste", input: { sessionId: "session-1", text: "private-input" } },
  { queryName: "secrets.register", input: { sessionId: "session-1", value: "private-input", name: "token" } },
  { queryName: "secrets.listMeta", input: { sessionId: "session-1" } },
  { queryName: "secrets.remove", input: { sessionId: "session-1", id: "token" } },
  { queryName: "secrets.activate", input: { sessionId: "session-1", id: "token" } },
] as const satisfies readonly {
  queryName: Exclude<QueryName, CommandName | keyof CommandInputMap | keyof CommandResultMap>;
  input: unknown;
}[];

function createSecretFacade(invoke: StudioRuntimeSessionController["invoke"]) {
  const state = { connected: true };
  const session = {
    invoke,
    publication: () => ({ snapshot }),
    onConversationEvent: () => () => undefined,
    onConversationResync: () => () => undefined,
  } as unknown as StudioRuntimeSessionController;
  const facade = new StudioHostClientFacade({
    authority: {
      authorityId: "authority-1" as PublicAuthorityIdentity["authorityId"],
      authorityEpoch: 1 as PublicAuthorityIdentity["authorityEpoch"],
    },
    platform: "win32",
    arch: "x64",
    backend: {} as HostBackend,
    capabilityManifest: () => undefined,
    commandManifest: () => undefined,
    runtime: {
      hello: () => state.connected ? { runtimeId: "runtime-1", runtimeEpoch: 1, classification: "managed" } : undefined,
      snapshot: () => snapshot,
      currentSession: () => session,
    },
    catalog: { list: () => [] },
    diagnostics: createDefaultHostDiagnosticsFactory(),
    install: async (): Promise<RuntimeInstallState> => ({ status: "installed", signature: "unknown" }),
  });
  return { facade, state };
}

test("vanished authenticated hello fences every private secrets query despite a stale session publication", async () => {
  const invoked: StudioRequest[] = [];
  const { facade, state } = createSecretFacade(async request => {
    invoked.push(request);
    return {
      type: "studio.receipt", requestId: request.requestId, runtimeEpoch: snapshot.runtimeEpoch,
      stateVersion: snapshot.stateVersion, status: "completed", result: { removed: true },
    };
  });
  const events: ClientEvent[] = [];
  const unsubscribe = facade.subscribe({ scope: "all" }, event => events.push(event));
  try {
    assert.deepEqual(await facade.query(privateQueries[3]), { ok: true, queryName: "secrets.remove", result: { removed: true } });
    assert.equal(invoked.length, 1);
    assert.equal(invoked[0]?.runtimeEpoch, snapshot.runtimeEpoch);
    assert.equal(events.some(event => event.kind === "command.accepted" || event.kind === "command.receipt"), false);
    state.connected = false;
    for (const query of privateQueries) {
      const response = await facade.query(query);
      assert.equal(response.ok, false);
      if (!response.ok) assert.equal(response.error.code, "UNAVAILABLE");
    }
    assert.equal(invoked.length, 1, "a stale controller must never receive a secret operation after hello loss");
    assert.equal(JSON.stringify(events).includes("private-input"), false);
  } finally {
    unsubscribe();
    await facade.close();
  }
});

test("private secret failures preserve safe typed information and sanitize unknown errors in the current language", async () => {
  const previous = process.env.OMP_STUDIO_LOCALE;
  let invoke: StudioRuntimeSessionController["invoke"] = async () => { throw new Error("not configured"); };
  const { facade } = createSecretFacade(request => invoke(request));
  const request = privateQueries[1];
  try {
    invoke = async input => ({
      type: "studio.receipt", requestId: input.requestId, runtimeEpoch: snapshot.runtimeEpoch,
      stateVersion: snapshot.stateVersion, status: "rejected",
      error: { code: "INVALID_ARGUMENT", message: "A secret with this name already exists", retryable: false },
    });
    assert.deepEqual(await facade.query(request), {
      ok: false, queryName: request.queryName,
      error: { code: "INVALID_ARGUMENT", message: "A secret with this name already exists" },
    });
    invoke = async () => { throw new StudioHostError("CAPABILITY_UNAVAILABLE", "Secret vault is unavailable"); };
    assert.deepEqual(await facade.query(request), {
      ok: false, queryName: request.queryName,
      error: { code: "CAPABILITY_UNAVAILABLE", message: "Secret vault is unavailable" },
    });
    invoke = async () => { throw { code: "UNAVAILABLE", message: "Reconnect before registering secrets" } satisfies ClientError; };
    assert.deepEqual(await facade.query(request), {
      ok: false, queryName: request.queryName,
      error: { code: "UNAVAILABLE", message: "Reconnect before registering secrets" },
    });
    for (const [locale, message] of [["zh", "秘密操作不可用"], ["en", "Secret operation unavailable"], ["zh", "秘密操作不可用"]]) {
      process.env.OMP_STUDIO_LOCALE = locale;
      invoke = async () => { throw new Error("vault failed while storing private-input"); };
      assert.deepEqual(await facade.query(request), { ok: false, queryName: request.queryName, error: { code: "UNAVAILABLE", message } });
      invoke = async input => ({
        type: "studio.receipt", requestId: input.requestId, runtimeEpoch: snapshot.runtimeEpoch,
        stateVersion: snapshot.stateVersion, status: "failed",
        error: { code: "INTERNAL_ERROR", message: "vault failed while storing private-input", retryable: false },
      });
      assert.deepEqual(await facade.query(request), { ok: false, queryName: request.queryName, error: { code: "UNAVAILABLE", message } });
    }
  } finally {
    if (previous === undefined) delete process.env.OMP_STUDIO_LOCALE;
    else process.env.OMP_STUDIO_LOCALE = previous;
    await facade.close();
  }
});

test("untyped IPC cannot submit private secrets as commands", async () => {
  let invoked = false;
  const { facade } = createSecretFacade(async () => {
    invoked = true;
    throw new Error("private command must not reach Runtime");
  });
  try {
    await assert.rejects(facade.command({
      commandName: "secrets.register",
      input: privateQueries[1].input,
      requestId: "private-command",
      idempotencyKey: "private-command",
    } as unknown as ClientCommandRequest), { code: "INVALID_ARGUMENT" });
    assert.equal(invoked, false);
  } finally {
    await facade.close();
  }
});
