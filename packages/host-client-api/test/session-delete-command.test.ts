import assert from "node:assert/strict";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type {
  ClientEvent,
  ClientCommandRequest,
  ConfigWriteResult,
  CommandRequestId,
  IdempotencyKey,
  PublicAuthorityIdentity,
  RuntimeInstallState,
  ThreadId,
  WorkspaceId,
  WorkspaceListReadModel,
} from "@omp-studio/client-contract";
import type { OperatorStateSnapshot, RuntimeEpoch, RuntimeId, SessionId, StateVersion } from "@omp-studio/studio-protocol";
import { StudioHostClientFacade, createDefaultHostDiagnosticsFactory, type StudioHostClientFacadeOptions } from "../src/index.js";
import { SharedProjectReads } from "../src/shared-reads.js";
import type { HostSemanticCommandService } from "../src/services.js";
import { createWorkspaceMoveService, WorkspaceRegistry, type HostBackend } from "@omp-studio/studio-host";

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

/** Full HostSemanticCommandService with a customizable `delete`. */
function service(overrides?: Pick<HostSemanticCommandService, "delete" | "deleteArchived">): HostSemanticCommandService {
  return {
    resume: async () => snapshot,
    drop: async () => snapshot,
    respond: async () => snapshot,
    ...overrides,
  };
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

function makeFacade(commands: HostSemanticCommandService, options: object = {}): StudioHostClientFacade {
  return new StudioHostClientFacade({
    authority: {
      authorityId: "authority-1" as PublicAuthorityIdentity["authorityId"],
      authorityEpoch: 1 as PublicAuthorityIdentity["authorityEpoch"],
    },
    platform: "win32",
    arch: "x64",
    backend: {} as HostBackend,
    capabilityManifest: () => undefined,
    commandManifest: () => undefined,
    catalog: { list: () => [] },
    diagnostics: createDefaultHostDiagnosticsFactory(),
    install: async (): Promise<RuntimeInstallState> => ({ status: "installed", signature: "unknown" }),
    commands,
    ...options,
  });
}

for (const name of ["session.delete", "session.deleteArchived"] as const) {
test(`${name} is accepted and completes with the ConfigWriteResult`, async () => {
  const deletedThreads: ThreadId[] = [];
  const remove = async ({ threadId }: { threadId: ThreadId }) => {
    deletedThreads.push(threadId);
    return { applied: true, runtimeEffect: "immediate" as const, message: "Session deleted" };
  };
  const facade = makeFacade(service({
    ...(name === "session.delete" ? { delete: remove } : { deleteArchived: remove }),
  }));
  const events: ClientEvent[] = [];
  const unsubscribe = facade.subscribe({ scope: "all" }, (event) => events.push(event));
  try {
    const accepted = await facade.command({
      commandName: name,
      input: { threadId: "thread-a" as ThreadId },
      requestId: "req-delete" as CommandRequestId,
      idempotencyKey: "idem-delete" as IdempotencyKey,
    });
    assert.equal(accepted.status, "accepted");
    const receipt = await waitForReceipt(events, "req-delete" as CommandRequestId);
    assert.equal(receipt.receipt.status, "completed");
    assert.deepEqual(receipt.receipt.result, { applied: true, runtimeEffect: "immediate", message: "Session deleted" });
    assert.deepEqual(deletedThreads, ["thread-a"]);
  } finally {
    unsubscribe();
    await facade.close();
  }
});
}

test("Host local commands replay pending acceptance and terminal receipts without rerunning services or invalidations", async () => {
  const write: ConfigWriteResult = { applied: true, runtimeEffect: "immediate" };
  const workspaceId = "workspace-a" as WorkspaceId;
  const projects: WorkspaceListReadModel = { workspaces: [], activeWorkspaceId: workspaceId };
  const file = { applied: true, kind: "file" as const, path: "notes.txt" };
  const renamed = { path: "D:/workspace/renamed.txt" };
  const approval = { mode: "write" as const, syncStatus: "partial" as const, appliedSessions: 1, failedSessions: 1 };
  const events: ClientEvent[] = [];
  const calls: Array<{ name: string; input: unknown }> = [];
  let finish!: () => void;
  let gate: Promise<void>;
  const run = async <T>(name: string, input: unknown, result: T): Promise<T> => {
    assert.equal(events.at(-1)?.kind, "command.accepted", "acceptance precedes the service side effect");
    calls.push({ name, input });
    await gate;
    return result;
  };
  const reads = new SharedProjectReads();
  const facade = makeFacade({
    ...service(),
    create: input => run("session.create", input, snapshot),
    resume: input => run("session.resume", input, snapshot),
    drop: input => run("session.drop", input, snapshot),
    respond: input => run("interaction.respond", input, snapshot),
    archive: input => run("session.archive", input, write),
    unarchive: input => run("session.unarchive", input, write),
    delete: input => run("session.delete", input, write),
    setApprovalMode: input => run("permissions.mode.set", input, approval),
    invoke: (operation, requestId) => run(operation.kind, { operation, requestId }, snapshot),
  }, {
    projectReads: reads,
    runtime: { hello: () => ({ runtimeId: "runtime-1", runtimeEpoch: 1, classification: "managed" }), snapshot: () => snapshot },
    usage: { openDashboard: () => run("usage.openDashboard", {}, write) } as NonNullable<StudioHostClientFacadeOptions["usage"]>,
    extensibility: {
      setEnabled: input => run("plugins.setEnabled", input, write),
      setSkillEnabled: input => run("skills.setEnabled", input, write),
      revealSkill: input => run("skills.reveal", input, write),
      revealSkillRoot: input => run("skills.revealRoot", input, write),
    } as NonNullable<StudioHostClientFacadeOptions["extensibility"]>,
    mcp: { refresh: input => run("mcp.refresh", input, write) } as NonNullable<StudioHostClientFacadeOptions["mcp"]>,
    agentDefinitions: { delete: input => run("agents.definition.delete", input, write) } as NonNullable<StudioHostClientFacadeOptions["agentDefinitions"]>,
    models: { setRole: input => run("models.roles.set", input, write) } as NonNullable<StudioHostClientFacadeOptions["models"]>,
    workspaces: { open: (input: { readonly workspaceId: WorkspaceId }) => run("workspace.open", input, projects),
      move: input => run("workspace.move", input, projects), pick: async () => projects, list: () => ({ workspaces: [] }) } as NonNullable<StudioHostClientFacadeOptions["workspaces"]>,
    workspaceFiles: { createFile: input => run("workspace.file.create", input, file) } as NonNullable<StudioHostClientFacadeOptions["workspaceFiles"]>,
    systemFiles: { rename: input => run("fs.rename", input, renamed) } as NonNullable<StudioHostClientFacadeOptions["systemFiles"]>,
  });
  facade.subscribe({ scope: "all" }, event => events.push(event));
  const scenarios: Array<{ commandName: ClientCommandRequest["commandName"]; input: ClientCommandRequest["input"]; result: unknown }> = [
    { commandName: "session.create", input: { model: "provider/model" }, result: snapshot },
    { commandName: "session.resume", input: { threadId: "thread-a" as ThreadId, model: "provider/model" }, result: snapshot },
    { commandName: "session.drop", input: { threadId: "thread-a" as ThreadId }, result: snapshot },
    { commandName: "interaction.respond", input: { interactionId: "interaction-a" as import("@omp-studio/client-contract").InteractionId, leaseGeneration: 1, decision: "submit", value: "operator answer" }, result: snapshot },
    { commandName: "usage.openDashboard", input: {}, result: write },
    { commandName: "plugins.setEnabled", input: { name: "plugin", enabled: false }, result: write },
    { commandName: "skills.setEnabled", input: { name: "skill", enabled: false }, result: write },
    { commandName: "mcp.refresh", input: { name: "server" }, result: write },
    { commandName: "agents.definition.delete", input: { name: "agent", scope: "user" }, result: write },
    { commandName: "models.roles.set", input: { roleId: "default", selector: "provider/model" }, result: write },
    { commandName: "workspace.open", input: { workspaceId }, result: projects },
    { commandName: "workspace.move", input: { workspaceId, destination: "D:/projects/moved" }, result: projects },
    { commandName: "workspace.file.create", input: { workspaceId, path: "notes.txt" }, result: file },
    { commandName: "fs.rename", input: { path: "D:/workspace/notes.txt", name: "renamed.txt" }, result: renamed },
    { commandName: "session.archive", input: { threadId: "thread-a" as ThreadId }, result: write },
    { commandName: "session.unarchive", input: { threadId: "thread-a" as ThreadId }, result: write },
    { commandName: "session.delete", input: { threadId: "thread-a" as ThreadId, deleteManagedArtifacts: false }, result: write },
    { commandName: "permissions.mode.set", input: { mode: "write" }, result: approval },
    { commandName: "runtime.settings.set", input: { key: "extendedContext", value: false, persist: true }, result: snapshot },
  ];
  try {
    for (const [index, scenario] of scenarios.entries()) {
      gate = new Promise(resolve => { finish = resolve; });
      events.length = 0;
      const request: ClientCommandRequest = { commandName: scenario.commandName, input: scenario.input, requestId: `local-${index}` as CommandRequestId, idempotencyKey: `local-${index}` as IdempotencyKey };
      const accepted = await facade.command(request);
      const pendingId = `local-${index}-pending` as CommandRequestId;
      assert.deepEqual(await facade.command({ ...request, requestId: pendingId }), { ...accepted, requestId: pendingId });
      assert.deepEqual(events.map(event => event.kind), ["command.accepted"]);
      assert.equal(calls.length, index + 1);
      const inputFields = scenario.input as Record<string, unknown>;
      let expectedInput: unknown = scenario.input;
      if (scenario.commandName === "runtime.settings.set") {
        expectedInput = { operation: { ...inputFields, kind: scenario.commandName }, requestId: request.requestId };
      } else if (scenario.commandName === "session.drop") {
        expectedInput = { ...inputFields, requestId: request.requestId };
      }
      assert.deepEqual(calls.at(-1), {
        name: scenario.commandName,
        input: expectedInput,
      });
      finish();
      const { receipt } = await waitForReceipt(events, request.requestId);
      assert.equal(receipt.status, "completed");
      assert.deepEqual(receipt.result, scenario.result);
      assert.deepEqual(events.map(event => event.kind).filter(kind => kind !== "state.changed"), ["command.accepted", "command.receipt"]);
      assert.equal(await reads.read("replay-probe", async () => "cached"), "cached");
      const replayId = `local-${index}-terminal` as CommandRequestId;
      assert.deepEqual(await facade.command({ ...request, requestId: replayId }), { ...accepted, requestId: replayId });
      const replay = events.at(-1);
      assert.deepEqual(replay?.kind === "command.receipt" ? replay.receipt : undefined, { ...receipt, requestId: replayId });
      assert.equal(calls.length, index + 1);
      assert.equal(await reads.read("replay-probe", async () => "unexpected invalidation"), "cached");
      if (scenario.commandName === "workspace.open") assert.equal((await facade.bootstrap()).selected.workspaceId, workspaceId);
      if (scenario.commandName === "session.delete") {
        await assert.rejects(facade.command({ ...request, input: { threadId: "thread-b" as ThreadId }, requestId: "conflicting-delete" as CommandRequestId }), { code: "INVALID_ARGUMENT" });
        assert.equal(calls.length, index + 1);
      }
    }
  } finally { finish?.(); await facade.close(); }
});

for (const asynchronous of [false, true]) {
  test(`Host local service ${asynchronous ? "rejection" : "synchronous failure"} is an accepted failed receipt and replays without retry`, async () => {
    let calls = 0;
    const error = { code: "INVALID_ARGUMENT", message: "Operation cancelled" };
    const facade = makeFacade(service(), {
      usage: { openDashboard: () => { calls++; if (asynchronous) return Promise.reject(error); throw error; } } as NonNullable<StudioHostClientFacadeOptions["usage"]>,
    });
    const events: ClientEvent[] = [];
    facade.subscribe({ scope: "all" }, event => events.push(event));
    const request: ClientCommandRequest<"usage.openDashboard"> = { commandName: "usage.openDashboard", input: {}, requestId: "failure" as CommandRequestId, idempotencyKey: "failure" as IdempotencyKey };
    try {
      const accepted = await facade.command(request);
      const { receipt } = await waitForReceipt(events, request.requestId);
      assert.equal(receipt.status, "failed");
      if (receipt.status === "failed") assert.deepEqual(receipt.error, error);
      assert.deepEqual(events.map(event => event.kind), ["command.accepted", "command.receipt"]);
      assert.deepEqual(await facade.command(request), accepted);
      assert.equal(calls, 1);
      const replay = events.at(-1);
      assert.deepEqual(replay?.kind === "command.receipt" ? replay.receipt : undefined, receipt);
    } finally { await facade.close(); }
  });
}

test("missing local service rejects before acceptance while an older service's missing optional operation fails after acceptance", async () => {
  const facade = makeFacade(service(), { mcp: {} as NonNullable<StudioHostClientFacadeOptions["mcp"]> });
  const events: ClientEvent[] = [];
  facade.subscribe({ scope: "all" }, event => events.push(event));
  try {
    await assert.rejects(facade.command({ commandName: "usage.openDashboard", input: {}, requestId: "missing-service" as CommandRequestId, idempotencyKey: "missing-service" as IdempotencyKey }), { code: "CAPABILITY_UNAVAILABLE" });
    assert.equal(events.length, 0);
    const request: ClientCommandRequest<"mcp.setInstructions"> = { commandName: "mcp.setInstructions", input: { name: "server", enabled: true, scope: "user" }, requestId: "missing-operation" as CommandRequestId, idempotencyKey: "missing-operation" as IdempotencyKey };
    assert.equal((await facade.command(request)).status, "accepted");
    const { receipt } = await waitForReceipt(events, request.requestId);
    assert.equal(receipt.status, "failed");
    if (receipt.status === "failed") assert.equal(receipt.error.code, "CAPABILITY_UNAVAILABLE");
    assert.deepEqual(events.map(event => event.kind), ["command.accepted", "command.receipt"]);
  } finally { await facade.close(); }
});

test("session.delete without a delete capability fails closed", async () => {
  const facade = makeFacade(service());
  try {
    await assert.rejects(
      facade.command({
        commandName: "session.delete",
        input: { threadId: "thread-a" as ThreadId },
        requestId: "req-delete-2" as CommandRequestId,
        idempotencyKey: "idem-delete-2" as IdempotencyKey,
      }),
      (error: unknown) =>
        typeof error === "object" && error !== null && (error as { code?: string }).code === "CAPABILITY_UNAVAILABLE",
    );
  } finally {
    await facade.close();
  }
});

test("session.delete rejects an empty threadId", async () => {
  const facade = makeFacade(service({
    delete: async () => ({ applied: true, runtimeEffect: "immediate" as const }),
  }));
  try {
    await assert.rejects(
      facade.command({
        commandName: "session.delete",
        input: { threadId: "" as ThreadId },
        requestId: "req-delete-3" as CommandRequestId,
        idempotencyKey: "idem-delete-3" as IdempotencyKey,
      }),
      (error: unknown) =>
        typeof error === "object" && error !== null && (error as { code?: string }).code === "INVALID_ARGUMENT",
    );
  } finally {
    await facade.close();
  }
});

test("workspace move receipts retain actionable error codes and follow the current language", async t => {
  const previous = process.env.OMP_STUDIO_LOCALE;
  const root = await mkdtemp(join(tmpdir(), "studio-workspace-move-receipts-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "before");
  const destination = join(root, "occupied");
  const parked = join(root, "parked");
  await mkdir(source);
  await mkdir(destination);
  const registry = new WorkspaceRegistry(join(root, "profile", "workspaces.json"));
  const project = await registry.upsertByPath(source);
  const move = createWorkspaceMoveService({ registry, coordinate: async () => assert.fail("rejected move must not stop residents") });
  const facade = makeFacade(service(), {
    workspaces: {
      list: () => ({ workspaces: [] }),
      open: async () => assert.fail("move receipt must not open a workspace"),
      pick: async () => assert.fail("move receipt must not pick a workspace"),
      move: async (input: { workspaceId: WorkspaceId; destination: string }) => {
        await move(input.workspaceId, input.destination);
        return { workspaces: [] };
      },
    },
  });
  const events: ClientEvent[] = [];
  facade.subscribe({ scope: "all" }, event => events.push(event));
  try {
    for (const [index, locale] of ["zh", "en", "zh"].entries()) {
      process.env.OMP_STUDIO_LOCALE = locale;
      for (const missing of [false, true]) {
        if (missing) await rename(source, parked);
        const requestId = `move-error-${index}-${missing}` as CommandRequestId;
        await facade.command({
          commandName: "workspace.move",
          input: { workspaceId: project.workspaceId as WorkspaceId, destination },
          requestId,
          idempotencyKey: requestId as unknown as IdempotencyKey,
        });
        const { receipt } = await waitForReceipt(events, requestId);
        assert.equal(receipt.status, "failed");
        if (receipt.status === "failed") {
          assert.deepEqual(receipt.error, {
            code: missing ? "CAPABILITY_UNAVAILABLE" : "INVALID_ARGUMENT",
            message: missing
              ? locale === "zh" ? "项目文件夹不可用" : "The project folder is unavailable"
              : locale === "zh" ? "目标位置已存在" : "The destination already exists",
          });
        }
        if (missing) await rename(parked, source);
      }
    }
  } finally {
    if (previous === undefined) delete process.env.OMP_STUDIO_LOCALE;
    else process.env.OMP_STUDIO_LOCALE = previous;
    await facade.close();
  }
});
