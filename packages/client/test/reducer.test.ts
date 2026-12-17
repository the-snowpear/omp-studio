/**
 * Contract tests for the @omp-studio/client reducer and client surface
 * (FRONTEND_INTEGRATION.md §8.3 invariants).
 *
 * Cursor discipline in these tests: bootstrap always establishes cursor
 * "10", so the first event is "11", the second "12", and so on. A gap
 * skips a number. All cursors are canonical decimal unless a test says
 * otherwise (opaque cursor case).
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  AuthorityEpoch,
  AuthorityId,
  ClientBootstrap,
  ClientCommandRequest,
  ClientError,
  ClientEvent,
  ClientEventBase,
  ClientInteraction,
  ClientTransport,
  CommandName,
  CommandRequestId,
  EventCursor,
  IdempotencyKey,
  InteractionId,
  RuntimeConnection,
  RuntimeEpoch,
  RuntimeId,
  SessionId,
  StateVersion,
  ThreadId,
  WorkspaceId,
  ResidentsReadModel,
} from "@omp-studio/client-contract";
import type { AgentId, CommandId, OperatorStateSnapshot, TanSessionView } from "@omp-studio/studio-protocol";

import { MemoryClientTransport } from "../src/memory-transport.js";
import {
  createInitialClientState,
  isSensitiveCommand,
  reduceClientState,
  COMMAND_STATE_TERMINAL_CAP,
  RESYNC_REQUIRED_ERROR,
  selectBtwSnapshot,
  type ClientState,
} from "../src/reducer.js";
import type { ClientClockAndIds } from "../src/clock.js";
import { StudioClientImpl } from "../src/studio-client.js";

const TS = "2026-08-12T00:00:00.000Z";
const REQ_1 = "req-1" as CommandRequestId;
const REQ_2 = "req-2" as CommandRequestId;

function snapshot(stateVersion: number, runtimeEpoch: number): OperatorStateSnapshot {
  return {
    runtimeId: "rt-1" as RuntimeId,
    runtimeEpoch: runtimeEpoch as RuntimeEpoch,
    stateVersion: stateVersion as StateVersion,
    sessionId: "sess-1" as SessionId,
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
}

function residents(): ResidentsReadModel {
  return {
    generatedAt: TS,
    activeSessionId: "sess-1" as SessionId,
    residents: [
      {
        sessionId: "sess-1" as SessionId,
        workspaceId: "ws-1" as WorkspaceId,
        phase: "running",
        pendingMessages: 1,
        lastActivityAt: TS,
      },
    ],
  };
}

function bootstrap(stateVersion = 1, cursor = "10", runtimeEpoch = 1): ClientBootstrap {
  return {
    contractVersion: 2,
    authority: { authorityId: "auth-1" as AuthorityId, authorityEpoch: 1 as AuthorityEpoch },
    runtime: {
      status: "connected",
      classification: "managed",
      runtimeId: "rt-1" as RuntimeId,
      runtimeEpoch: runtimeEpoch as RuntimeEpoch,
      backend: "studio-host",
      runtimeVersion: "1.0.0",
    },
    surface: { terminalAttach: false, fileReveal: false, previewInput: false, openExternal: false },
    capabilityManifest: { profile: "full-parity-v1", generatedAt: TS, hash: "cap-hash", capabilities: [] },
    commandManifestHash: "cmd-hash",
    selected: {},
    snapshot: snapshot(stateVersion, runtimeEpoch),
    stateVersion: stateVersion as StateVersion,
    cursor: cursor as EventCursor,
    residents: residents(),
  };
}

interface EventOverrides {
  readonly authorityEpoch?: AuthorityEpoch;
  readonly runtimeEpoch?: RuntimeEpoch;
  readonly stateVersion?: StateVersion;
  readonly occurredAt?: string;
}

function base(cursor: string, overrides: EventOverrides = {}): ClientEventBase {
  return {
    authorityEpoch: overrides.authorityEpoch ?? (1 as AuthorityEpoch),
    stateVersion: overrides.stateVersion ?? (1 as StateVersion),
    cursor: cursor as EventCursor,
    occurredAt: overrides.occurredAt ?? TS,
    ...(overrides.runtimeEpoch !== undefined ? { runtimeEpoch: overrides.runtimeEpoch } : {}),
  };
}

function changed(cursor: number, overrides: EventOverrides = {}): ClientEvent {
  return { ...base(String(cursor), overrides), kind: "state.changed" };
}

function snapshotEvent(cursor: number, snap: OperatorStateSnapshot, overrides: EventOverrides = {}): ClientEvent {
  return { ...base(String(cursor), overrides), kind: "snapshot", snapshot: snap };
}

function accepted(requestId: CommandRequestId, cursor: number, overrides: EventOverrides = {}): ClientEvent {
  return {
    ...base(String(cursor), overrides),
    kind: "command.accepted",
    accepted: { commandName: "session.resume", requestId, status: "accepted", acceptedAt: TS },
  };
}

function interactionRequired(
  requestId: CommandRequestId | undefined,
  cursor: number,
  overrides: EventOverrides = {},
  interactionOverrides: Partial<ClientInteraction> = {},
): ClientEvent {
  const interaction = {
    interactionId: "ia-1" as InteractionId,
    sessionId: "session-1" as SessionId,
    leaseGeneration: 1,
    title: "Confirm drop",
    ...(requestId === undefined ? {} : { requestId }),
    kind: "confirm" as const,
    message: "Drop thread?",
    destructive: true,
    ...interactionOverrides,
  };
  return {
    ...base(String(cursor), overrides),
    kind: "interaction.required",
    interaction: interaction as ClientInteraction,
  };
}

function interactionResolved(
  interactionId: InteractionId,
  leaseGeneration: number,
  cursor: number,
  outcome: "submitted" | "cancelled" | "aborted" | "expired" = "submitted",
  overrides: EventOverrides = {},
): ClientEvent {
  return {
    ...base(String(cursor), overrides),
    kind: "interaction.resolved",
    interactionId,
    leaseGeneration,
    outcome,
  };
}

function outcomeUnknownReceipt(requestId: CommandRequestId, cursor: number, overrides: EventOverrides = {}): ClientEvent {
  return {
    ...base(String(cursor), overrides),
    kind: "command.receipt",
    receipt: {
      commandName: "session.resume",
      requestId,
      status: "outcome_unknown",
      reason: "runtime epoch changed",
      observedAt: TS,
    },
  };
}

function completedReceipt(requestId: CommandRequestId, cursor: number, overrides: EventOverrides = {}): ClientEvent {
  return {
    ...base(String(cursor), overrides),
    kind: "command.receipt",
    receipt: {
      commandName: "session.resume",
      requestId,
      status: "completed",
      result: snapshot(5, 1),
      observedAt: TS,
    },
  };
}

function runtimeChanged(cursor: number, connection: RuntimeConnection, overrides: EventOverrides = {}): ClientEvent {
  return { ...base(String(cursor), overrides), kind: "runtime.changed", connection };
}

function unavailableBootstrap(): ClientBootstrap {
  return {
    contractVersion: 2,
    authority: { authorityId: "auth-1" as AuthorityId, authorityEpoch: 1 as AuthorityEpoch },
    runtime: {
      status: "unavailable",
      classification: "unavailable",
    },
    surface: { terminalAttach: false, fileReveal: false, previewInput: false, openExternal: false },
    capabilityManifest: { profile: "limited", generatedAt: TS, hash: "cap-empty", capabilities: [] },
    commandManifestHash: "cmd-hash",
    selected: {},
  };
}

function bootedState(b: ClientBootstrap = bootstrap()): ClientState {
  return reduceClientState(createInitialClientState(), { type: "bootstrap.set", bootstrap: b, occurredAt: TS });
}

function issue(state: ClientState, name: CommandName, requestId: CommandRequestId): ClientState {
  return reduceClientState(state, {
    type: "command.issue",
    requestId,
    commandName: name,
    idempotencyKey: "idem-1" as IdempotencyKey,
    issuedAt: TS,
  });
}

function fixedIds(): ClientClockAndIds {
  let n = 0;
  return {
    now: () => TS,
    newRequestId: () => {
      n += 1;
      return `req-${n}` as CommandRequestId;
    },
    newIdempotencyKey: () => {
      n += 1;
      return `idem-${n}` as IdempotencyKey;
    },
  };
}

test("bootstrap establishes authority/runtime epoch, stateVersion, cursor and snapshot", () => {
  const state = bootedState();
  assert.equal(state.connection.phase, "bootstrapped");
  assert.equal(state.connection.authorityId, "auth-1");
  assert.equal(state.connection.authorityEpoch, 1);
  assert.equal(state.connection.runtimeEpoch, 1);
  assert.equal(state.connection.stateVersion, 1);
  assert.equal(state.connection.cursor, "10");
  assert.equal(state.connection.resyncRequired, false);
  assert.equal(state.entities.snapshot?.stateVersion, 1);
  assert.equal(state.connection.surface?.openExternal, false);
});

test("snapshot reducer carries optional Runtime settings and speculation projections", () => {
  const projected = {
    ...snapshot(2, 1),
    runtimeSettings: {
      "edit.autoRepair.enabled": true,
      "features.unexpectedStopDetection": "mechanical" as const,
      "providers.unexpectedStopModel": "online" as const,
      extendedContext: true,
      "compaction.asyncEnabled": false,
      "compaction.methodOrder": ["remote", "soft"],
      "providers.openai-codex.codeMode": "off" as const,
    } satisfies NonNullable<OperatorStateSnapshot["runtimeSettings"]>,
    compactionSpeculation: "running" as const,
  };
  const state = reduceClientState(bootedState(), {
    type: "event",
    event: snapshotEvent(11, projected),
  });
  assert.equal(state.entities.snapshot?.runtimeSettings?.extendedContext, true);
  assert.deepEqual(state.entities.snapshot?.runtimeSettings?.["compaction.methodOrder"], ["remote", "soft"]);
  assert.equal(state.entities.snapshot?.compactionSpeculation, "running");
});

test("bootstrap restores the authority-level resident broker overview", () => {
  const model = residents();
  const state = bootedState({ ...bootstrap(), residents: model });
  assert.deepEqual(state.entities.residents, model);
});

test("residents.changed accepts a broker update despite a stale runtime epoch and consumes its cursor", () => {
  const model = residents();
  const { residents: _initialResidents, ...bootstrapWithoutResidents } = bootstrap();
  let state = bootedState(bootstrapWithoutResidents);
  state = reduceClientState(state, {
    type: "event",
    event: {
      ...base("11", { runtimeEpoch: 0 as RuntimeEpoch }),
      kind: "residents.changed",
      residents: model,
    },
  });
  assert.deepEqual(state.entities.residents, model);
  assert.equal(state.connection.cursor, "11");
  state = reduceClientState(state, { type: "event", event: changed(12) });
  assert.equal(state.connection.cursor, "12");
  assert.equal(state.connection.resyncRequired, false);
});

test("runtime epoch switches retain the resident broker overview", () => {
  const model = residents();
  let state = bootedState({ ...bootstrap(), residents: model });
  state = reduceClientState(state, { type: "event", event: snapshotEvent(11, snapshot(1, 2)) });
  assert.deepEqual(state.entities.residents, model);
});

test("a terminal receipt from an older resident epoch is applied without clearing the active slice", () => {
  const model = residents();
  let state = bootedState({ ...bootstrap(), residents: model });
  state = issue(state, "session.resume", REQ_1);
  const activeSnapshot = state.entities.snapshot;
  state = reduceClientState(state, {
    type: "event",
    event: completedReceipt(REQ_1, 11, { runtimeEpoch: 0 as RuntimeEpoch }),
  });
  assert.equal(state.commands[REQ_1]?.status, "completed");
  assert.equal(state.entities.snapshot, activeSnapshot);
  assert.deepEqual(state.entities.residents, model);
  assert.equal(state.connection.cursor, "11");
});

test("an unavailable bootstrap establishes authority, surface and manifests without a snapshot", () => {
  const state = bootedState(unavailableBootstrap());
  assert.equal(state.connection.phase, "bootstrapped");
  assert.equal(state.connection.authorityId, "auth-1");
  assert.equal(state.connection.authorityEpoch, 1);
  assert.equal(state.connection.runtime?.status, "unavailable");
  assert.equal(state.connection.runtime?.classification, "unavailable");
  assert.equal(state.connection.runtime?.runtimeId, undefined);
  assert.equal(state.connection.runtimeEpoch, null);
  assert.equal(state.connection.stateVersion, null);
  assert.equal(state.connection.cursor, null);
  assert.equal(state.connection.resyncRequired, false);
  assert.equal(state.connection.surface?.openExternal, false);
  assert.equal(state.connection.capabilityManifest?.profile, "limited");
  assert.equal(state.connection.commandManifestHash, "cmd-hash");
  assert.equal(state.entities.snapshot, null);
});

test("a later snapshot event establishes runtime state after an unavailable bootstrap", () => {
  let state = bootedState(unavailableBootstrap());
  // Runtime comes up before the first snapshot: stream events are accepted
  // but no snapshot state exists yet.
  state = reduceClientState(state, {
    type: "event",
    event: runtimeChanged(11, { status: "connected", classification: "managed", runtimeId: "rt-1" as RuntimeId, runtimeEpoch: 1 as RuntimeEpoch }),
  });
  assert.equal(state.connection.runtimeEpoch, 1);
  assert.equal(state.connection.cursor, "11");
  assert.equal(state.entities.snapshot, null);
  // The snapshot event is the mechanism that establishes Runtime state.
  state = reduceClientState(state, { type: "event", event: snapshotEvent(12, snapshot(1, 1)) });
  assert.equal(state.entities.snapshot?.stateVersion, 1);
  assert.equal(state.connection.stateVersion, 1);
  assert.equal(state.connection.cursor, "12");
  assert.equal(state.connection.runtimeEpoch, 1);
  assert.equal(state.connection.resyncRequired, false);
});

test("duplicate cursor events are idempotent", () => {
  let state = bootedState();
  state = reduceClientState(state, { type: "event", event: changed(11) });
  assert.equal(state.connection.cursor, "11");
  const before = state;
  state = reduceClientState(state, { type: "event", event: changed(11) });
  assert.equal(state, before); // same reference: nothing changed
  // a duplicate ack must not create a second command entry
  state = issue(state, "session.resume", REQ_1);
  state = reduceClientState(state, { type: "event", event: accepted(REQ_1, 12) });
  state = reduceClientState(state, { type: "event", event: accepted(REQ_1, 13) });
  assert.equal(Object.keys(state.commands).length, 1);
  assert.equal(state.commands[REQ_1]?.status, "accepted");
});

test("a cursor gap forces resync_required and drops the gapped payload", () => {
  let state = bootedState();
  state = reduceClientState(state, { type: "event", event: changed(11) });
  // An ordinary event at 13 skips 12: the gap forces resync_required and
  // the payload (stateVersion 2, cursor 13) is dropped.
  state = reduceClientState(state, {
    type: "event",
    event: changed(13, { stateVersion: 2 as StateVersion }),
  });
  assert.equal(state.connection.resyncRequired, true);
  assert.match(state.connection.resyncReason ?? "", /gap/);
  assert.equal(state.connection.cursor, "11"); // cursor never advances past the gap
  assert.equal(state.connection.stateVersion, 1); // gapped payload's stateVersion dropped
  assert.equal(state.entities.snapshot?.stateVersion, 1); // snapshot state remains unchanged
  // a snapshot from a stale authority cannot clear resync
  state = reduceClientState(state, {
    type: "event",
    event: snapshotEvent(13, snapshot(5, 1), { authorityEpoch: 0 as AuthorityEpoch }),
  });
  assert.equal(state.connection.resyncRequired, true);
  // a regressing snapshot cannot clear resync either
  state = reduceClientState(state, { type: "event", event: snapshotEvent(12, snapshot(0, 1)) });
  assert.equal(state.connection.resyncRequired, true);
  // a matching, non-regressing snapshot is the resync mechanism
  state = reduceClientState(state, { type: "event", event: snapshotEvent(13, snapshot(3, 1)) });
  assert.equal(state.connection.resyncRequired, false);
  assert.equal(state.entities.snapshot?.stateVersion, 3);
  assert.equal(state.connection.cursor, "13");
  assert.equal(state.connection.stateVersion, 3);
});

test("stale authority and runtime epochs are ignored", () => {
  let state = bootedState();
  const before = state;
  state = reduceClientState(state, { type: "event", event: changed(11, { authorityEpoch: 0 as AuthorityEpoch }) });
  assert.equal(state, before);
  state = reduceClientState(state, { type: "event", event: changed(11, { runtimeEpoch: 0 as RuntimeEpoch }) });
  assert.equal(state, before);
  assert.equal(state.connection.cursor, "10");
});

test("runtime loss marks accepted commands outcome_unknown", () => {
  let state = bootedState();
  state = issue(state, "session.resume", REQ_1);
  state = reduceClientState(state, { type: "event", event: accepted(REQ_1, 11) });
  assert.equal(state.commands[REQ_1]?.status, "accepted");
  state = reduceClientState(state, {
    type: "event",
    event: runtimeChanged(12, { status: "disconnected", classification: "managed", runtimeId: "rt-1" as RuntimeId }),
  });
  const entry = state.commands[REQ_1];
  assert.equal(entry?.status, "outcome_unknown");
  if (entry?.status === "outcome_unknown") {
    assert.equal(entry.reason, "runtime changed; outcome unknown");
  } else {
    assert.fail("expected outcome_unknown entry");
  }
  assert.equal(state.connection.runtimeEpoch, null);
  assert.equal(state.entities.snapshot, null);
  assert.equal(state.connection.stateVersion, null);
  // a completed receipt after outcome_unknown is ignored: terminal is final
  state = reduceClientState(state, { type: "event", event: completedReceipt(REQ_1, 13) });
  assert.equal(state.commands[REQ_1]?.status, "outcome_unknown");
});

test("telemetry.changed updates session telemetry without changing snapshot stateVersion", () => {
  let state = bootedState();
  const telemetry = {
    sessionId: "sess-1" as SessionId,
    capturedAt: TS,
    tokens: { input: 100, output: 20, reasoning: 4, cacheRead: 10, cacheWrite: 2, total: 120, cost: 0.4 },
    context: {
      contextWindow: 128000,
      usedTokens: 4000,
      percent: 3.125,
      anchored: true,
      systemPromptTokens: 100,
      systemContextTokens: 200,
      systemToolsTokens: 300,
      skillsTokens: 400,
      messagesTokens: 3000,
    },
  };
  state = reduceClientState(state, {
    type: "event",
    event: { ...base("11", { runtimeEpoch: 1 as RuntimeEpoch }), kind: "telemetry.changed", sessionId: "sess-1" as SessionId, telemetry },
  });
  assert.equal(state.entities.snapshot?.stateVersion, 1);
  assert.equal(state.entities.telemetry?.tokens.total, 120);
  assert.equal(state.entities.snapshot?.telemetry?.context?.messagesTokens, 3000);
});

test("stale-session telemetry consumes its cursor without replacing current telemetry", () => {
  let state = bootedState();
  const staleSessionId = "sess-old" as SessionId;
  state = reduceClientState(state, {
    type: "event",
    event: {
      ...base("11", { runtimeEpoch: 1 as RuntimeEpoch }),
      kind: "telemetry.changed",
      sessionId: staleSessionId,
      telemetry: {
        sessionId: staleSessionId,
        capturedAt: TS,
        tokens: { input: 1, output: 2, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 3, cost: 0 },
        context: null,
        unavailableReason: "model_context_unknown",
      },
    },
  });
  assert.equal(state.connection.cursor, "11");
  assert.equal(state.entities.telemetry, null);
  assert.equal(state.connection.resyncRequired, false);

  state = reduceClientState(state, { type: "event", event: changed(12) });
  assert.equal(state.connection.cursor, "12");
  assert.equal(state.connection.resyncRequired, false);
});

test("a tangent follow-up updates its card while stale sessions and resync cannot repopulate it", () => {
  const first: TanSessionView = {
    tanId: "review", name: "Review", agentId: "task-1" as AgentId, status: "running",
    work: "Review changes", startedAt: TS, followUps: [], canFollowUp: true,
  };
  const answered: TanSessionView = {
    ...first, status: "completed", followUps: [{ id: "u1", status: "completed", prompt: "Why?", reply: "Because", startedAt: TS }],
  };
  const update = (cursor: number, sessionId: string, tan: TanSessionView): ClientEvent => ({
    ...base(String(cursor), { runtimeEpoch: 1 as RuntimeEpoch }),
    kind: "tan.changed", sessionId: sessionId as SessionId, eventSeq: cursor, tan,
  });
  let state = reduceClientState(bootedState(), { type: "event", event: update(11, "sess-1", first) });
  state = reduceClientState(state, { type: "event", event: update(12, "sess-1", answered) });
  state = reduceClientState(state, { type: "event", event: update(13, "archived", first) });
  assert.deepEqual(state.entities.tans, { review: answered });
  assert.equal(state.connection.cursor, "13");

  state = reduceClientState(state, { type: "event", event: update(15, "sess-1", first) });
  assert.equal(state.connection.resyncRequired, true);
  assert.deepEqual(state.entities.tans, {});
  state = reduceClientState(state, { type: "event", event: update(14, "sess-1", first) });
  assert.deepEqual(state.entities.tans, {});
});

test("btw.changed writes the side-channel snapshot for the live session", () => {
  let state = bootedState();
  const snapshot = { ephemeralId: "ephemeral-1", status: "running" as const, text: "partial" };
  state = reduceClientState(state, {
    type: "event",
    event: {
      ...base("11", { runtimeEpoch: 1 as RuntimeEpoch }),
      kind: "btw.changed",
      sessionId: "sess-1" as SessionId,
      eventSeq: 4,
      snapshot,
    },
  });
  assert.equal(state.connection.cursor, "11");
  assert.deepEqual(selectBtwSnapshot(state), snapshot);

  state = reduceClientState(state, {
    type: "event",
    event: {
      ...base("12", { runtimeEpoch: 1 as RuntimeEpoch }),
      kind: "resync.required",
      reason: "cursor gap",
    },
  });
  assert.equal(selectBtwSnapshot(state), null);
});

test("stale-session BTW consumes its cursor without replacing the live answer", () => {
  let state = bootedState();
  const live = { ephemeralId: "ephemeral-live", status: "completed" as const, text: "keep me" };
  state = reduceClientState(state, {
    type: "event",
    event: {
      ...base("11", { runtimeEpoch: 1 as RuntimeEpoch }),
      kind: "btw.changed",
      sessionId: "sess-1" as SessionId,
      eventSeq: 4,
      snapshot: live,
    },
  });
  state = reduceClientState(state, {
    type: "event",
    event: {
      ...base("12", { runtimeEpoch: 1 as RuntimeEpoch }),
      kind: "btw.changed",
      sessionId: "sess-old" as SessionId,
      eventSeq: 5,
      snapshot: { ephemeralId: "ephemeral-old", status: "running", text: "stale" },
    },
  });
  assert.equal(state.connection.cursor, "12");
  assert.deepEqual(selectBtwSnapshot(state), live);
  assert.equal(state.connection.resyncRequired, false);
});

test("session.resume survives its expected connected epoch change until the completed receipt", () => {
  let state = bootedState();
  state = issue(state, "session.resume", REQ_1);
  state = reduceClientState(state, { type: "event", event: accepted(REQ_1, 11) });
  state = reduceClientState(state, {
    type: "event",
    event: runtimeChanged(12, {
      status: "connected",
      classification: "managed",
      runtimeId: "rt-2" as RuntimeId,
      runtimeEpoch: 2 as RuntimeEpoch,
    }),
  });
  assert.equal(state.commands[REQ_1]?.status, "accepted");
  state = reduceClientState(state, {
    type: "event",
    event: completedReceipt(REQ_1, 13, { runtimeEpoch: 2 as RuntimeEpoch }),
  });
  assert.equal(state.commands[REQ_1]?.status, "completed");
});

test("session.create survives the connecting interval when opening a fresh worktree", () => {
  let state = bootedState();
  state = issue(state, "session.create", REQ_1);
  const createAccepted = accepted(REQ_1, 11);
  assert.equal(createAccepted.kind, "command.accepted");
  if (createAccepted.kind !== "command.accepted") return;
  state = reduceClientState(state, {
    type: "event",
    event: { ...createAccepted, accepted: { ...createAccepted.accepted, commandName: "session.create" } },
  });
  state = reduceClientState(state, {
    type: "event",
    event: runtimeChanged(12, { status: "connecting", classification: "unavailable" }),
  });
  assert.equal(state.commands[REQ_1]?.status, "accepted");
  state = reduceClientState(state, {
    type: "event",
    event: runtimeChanged(13, {
      status: "connected",
      classification: "managed",
      runtimeId: "rt-fresh" as RuntimeId,
      runtimeEpoch: 2 as RuntimeEpoch,
    }),
  });
  assert.equal(state.commands[REQ_1]?.status, "accepted");
  const createCompleted = completedReceipt(REQ_1, 14, { runtimeEpoch: 2 as RuntimeEpoch });
  assert.equal(createCompleted.kind, "command.receipt");
  if (createCompleted.kind !== "command.receipt" || createCompleted.receipt.status !== "completed") return;
  state = reduceClientState(state, {
    type: "event",
    event: {
      ...createCompleted,
      receipt: { ...createCompleted.receipt, commandName: "session.create" },
    },
  });
  assert.equal(state.commands[REQ_1]?.status, "completed");
});

test("runtime.ensure remains Host-owned through connecting, reconnect and force-restart snapshots", () => {
  let state = bootedState();
  state = issue(state, "runtime.ensure", REQ_1);
  state = reduceClientState(state, {
    type: "event",
    event: { ...base("11"), kind: "command.accepted", accepted: { commandName: "runtime.ensure", requestId: REQ_1, status: "accepted", acceptedAt: TS } },
  });
  for (const [cursor, connection] of [
    [12, { status: "connecting", classification: "unavailable" }],
    [13, { status: "disconnected", classification: "managed", runtimeId: "rt-1", runtimeEpoch: 1 }],
    [14, { status: "connected", classification: "managed", runtimeId: "rt-2", runtimeEpoch: 2 }],
  ] as Array<[number, RuntimeConnection]>) {
    state = reduceClientState(state, { type: "event", event: runtimeChanged(cursor, connection) });
    assert.equal(state.commands[REQ_1]?.status, "accepted");
  }
  state = reduceClientState(state, { type: "event", event: snapshotEvent(15, snapshot(1, 3)) });
  assert.equal(state.commands[REQ_1]?.status, "accepted");
  state = reduceClientState(state, {
    type: "event",
    event: { ...base("16"), kind: "command.receipt", receipt: {
      commandName: "runtime.ensure", requestId: REQ_1, status: "completed", observedAt: TS,
      result: { status: "connected", classification: "managed", runtimeId: "rt-2" as RuntimeId, runtimeEpoch: 3 as RuntimeEpoch },
    } },
  });
  assert.equal(state.commands[REQ_1]?.status, "completed");
});

test("Time Travel restore keeps its receipt while resuming a session in a different Runtime", () => {
  let state = issue(bootedState(), "timeTravel.restore", REQ_1);
  state = reduceClientState(state, { type: "event", event: { ...base("11"), kind: "command.accepted", accepted: { commandName: "timeTravel.restore", requestId: REQ_1, status: "accepted", acceptedAt: TS } } });
  state = reduceClientState(state, { type: "event", event: runtimeChanged(12, { status: "connected", classification: "managed", runtimeId: "other" as RuntimeId, runtimeEpoch: 2 as RuntimeEpoch }) });
  assert.equal(state.commands[REQ_1]?.status, "accepted");
  state = reduceClientState(state, { type: "event", event: { ...base("13"), kind: "command.receipt", receipt: { commandName: "timeTravel.restore", requestId: REQ_1, status: "completed", observedAt: TS, result: { codeRestored: false, conversationRestored: true } } } });
  assert.equal(state.commands[REQ_1]?.status, "completed");
});

test("same-version snapshot restores the client slice after deferred connecting fenced its identity", () => {
  let state = bootedState(bootstrap(4));
  state = reduceClientState(state, { type: "event", event: runtimeChanged(11, { status: "connecting", classification: "unavailable" }) });
  assert.equal(state.entities.snapshot, null);
  state = reduceClientState(state, { type: "event", event: runtimeChanged(12, bootstrap().runtime) });
  state = reduceClientState(state, { type: "event", event: snapshotEvent(13, snapshot(4, 1)) });
  assert.equal(state.entities.snapshot?.stateVersion, 4);
  assert.equal(state.connection.stateVersion, 4);
});

test("runtime.ensure still becomes unknown on transport or authority loss", () => {
  const pending = issue(bootedState(), "runtime.ensure", REQ_1);
  const lost = reduceClientState(pending, { type: "transport.lost", reason: "Host disconnected", occurredAt: TS });
  assert.equal(lost.commands[REQ_1]?.status, "outcome_unknown");
  const rebooted = reduceClientState(pending, { type: "bootstrap.set", bootstrap: {
    ...bootstrap(), authority: { authorityId: "auth-2" as AuthorityId, authorityEpoch: 2 as AuthorityEpoch },
  }, occurredAt: TS });
  assert.equal(rebooted.commands[REQ_1]?.status, "outcome_unknown");
});

test("session.archive survives the Runtime loss it causes until the Host receipt", () => {
  let state = bootedState();
  state = issue(state, "session.archive", REQ_1);
  const archiveAccepted = accepted(REQ_1, 11);
  assert.equal(archiveAccepted.kind, "command.accepted");
  if (archiveAccepted.kind !== "command.accepted") return;
  state = reduceClientState(state, {
    type: "event",
    event: { ...archiveAccepted, accepted: { ...archiveAccepted.accepted, commandName: "session.archive" } },
  });
  state = reduceClientState(state, {
    type: "event",
    event: runtimeChanged(12, { status: "disconnected", classification: "managed", runtimeId: "rt-1" as RuntimeId }),
  });
  assert.equal(state.commands[REQ_1]?.status, "accepted");

  const archiveCompleted = completedReceipt(REQ_1, 13);
  assert.equal(archiveCompleted.kind, "command.receipt");
  if (archiveCompleted.kind !== "command.receipt" || archiveCompleted.receipt.status !== "completed") return;
  state = reduceClientState(state, {
    type: "event",
    event: {
      ...archiveCompleted,
      receipt: { ...archiveCompleted.receipt, commandName: "session.archive" },
    },
  });
  assert.equal(state.commands[REQ_1]?.status, "completed");
});

test("a new runtime epoch accepts a smaller stateVersion and replaces the snapshot", () => {
  let state = bootedState();
  state = reduceClientState(state, { type: "event", event: snapshotEvent(11, snapshot(9, 1)) });
  assert.equal(state.entities.snapshot?.stateVersion, 9);
  state = reduceClientState(state, { type: "event", event: snapshotEvent(12, snapshot(1, 2)) });
  assert.equal(state.connection.runtimeEpoch, 2);
  assert.equal(state.connection.stateVersion, 1);
  assert.equal(state.entities.snapshot?.stateVersion, 1);
  assert.equal(state.entities.snapshot?.runtimeEpoch, 2);
});

test("a new runtime identity accepts a smaller stateVersion within the same epoch", () => {
  let state = bootedState();
  state = reduceClientState(state, { type: "event", event: snapshotEvent(11, snapshot(9, 1)) });
  state = reduceClientState(state, {
    type: "event",
    event: runtimeChanged(12, {
      status: "connected",
      classification: "managed",
      runtimeId: "rt-2" as RuntimeId,
      runtimeEpoch: 1 as RuntimeEpoch,
    }),
  });
  assert.equal(state.connection.stateVersion, null);
  assert.equal(state.entities.snapshot, null);

  const next = {
    ...snapshot(1, 1),
    runtimeId: "rt-2" as RuntimeId,
    sessionId: "sess-2" as SessionId,
  };
  state = reduceClientState(state, { type: "event", event: snapshotEvent(13, next) });
  assert.equal(state.connection.stateVersion, 1);
  assert.equal(state.entities.snapshot?.runtimeId, "rt-2");
  assert.equal(state.entities.snapshot?.sessionId, "sess-2");
});

test("the same runtime epoch still rejects a regressing snapshot", () => {
  let state = bootedState();
  state = reduceClientState(state, { type: "event", event: snapshotEvent(11, snapshot(4, 1)) });
  const before = state.entities.snapshot;
  state = reduceClientState(state, { type: "event", event: snapshotEvent(12, snapshot(2, 1)) });
  assert.equal(state.entities.snapshot, before);
  assert.equal(state.connection.stateVersion, 4);
});

test("a runtime epoch change via snapshot marks in-flight commands outcome_unknown", () => {
  let state = bootedState();
  state = issue(state, "session.resume", REQ_1);
  state = reduceClientState(state, { type: "event", event: accepted(REQ_1, 11) });
  state = issue(state, "runtime.install", REQ_2);
  state = reduceClientState(state, { type: "event", event: snapshotEvent(12, snapshot(2, 2)) });
  assert.equal(state.connection.runtimeEpoch, 2);
  // The resume command itself survives the epoch change it caused; every
  // other in-flight command is outcome_unknown.
  assert.equal(state.commands[REQ_1]?.status, "accepted");
  assert.equal(state.commands[REQ_2]?.status, "outcome_unknown");
  if (state.commands[REQ_2]?.status === "outcome_unknown") {
    assert.equal(state.commands[REQ_2]?.reason, "runtime epoch changed; outcome unknown");
  }
});

for (const commandName of ["workspace.open", "workspace.move"] as const) test(commandName + " survives the Runtime epoch change it triggers", () => {
  let state = bootedState();
  state = issue(state, commandName, REQ_1);
  state = reduceClientState(state, { type: "event", event: accepted(REQ_1, 11) });
  state = reduceClientState(state, { type: "event", event: snapshotEvent(12, snapshot(2, 2)) });
  assert.equal(state.commands[REQ_1]?.status, "accepted");
});

test("terminal receipts cannot regress or duplicate", () => {
  let state = bootedState();
  state = issue(state, "session.resume", REQ_1);
  state = reduceClientState(state, { type: "event", event: outcomeUnknownReceipt(REQ_1, 11) });
  assert.equal(state.commands[REQ_1]?.status, "outcome_unknown");
  const before = state.commands[REQ_1];
  state = reduceClientState(state, { type: "event", event: completedReceipt(REQ_1, 12) });
  assert.equal(state.commands[REQ_1], before); // completed after outcome_unknown is a regression → ignored
  state = reduceClientState(state, { type: "event", event: outcomeUnknownReceipt(REQ_1, 13) });
  assert.equal(state.commands[REQ_1], before); // duplicate receipt is a no-op
});

test("interaction_required transitions from pending states and never regresses", () => {
  let state = bootedState();
  state = issue(state, "session.resume", REQ_1);
  state = reduceClientState(state, { type: "event", event: accepted(REQ_1, 11) });
  const interactionEvent: ClientEvent = {
    ...base("12"),
    kind: "interaction.required",
    interaction: {
      interactionId: "ia-1" as InteractionId,
      sessionId: "session-1" as SessionId,
      leaseGeneration: 1,
      title: "Confirm drop",
      requestId: REQ_1,
      kind: "confirm",
      message: "Drop thread?",
      destructive: true,
    },
  };
  state = reduceClientState(state, { type: "event", event: interactionEvent });
  assert.equal(state.commands[REQ_1]?.status, "interaction_required");
  assert.equal(state.interaction.pending?.interactionId, "ia-1");
  state = reduceClientState(state, { type: "event", event: completedReceipt(REQ_1, 13) });
  assert.equal(state.commands[REQ_1]?.status, "completed");
  // a late interaction cannot regress a terminal command
  const late: ClientEvent = { ...interactionEvent, cursor: "14" as EventCursor };
  state = reduceClientState(state, { type: "event", event: late });
  assert.equal(state.commands[REQ_1]?.status, "completed");
});

test("interaction without a requestId still enters state.interaction.pending", () => {
  let state = bootedState();
  state = reduceClientState(state, { type: "event", event: interactionRequired(undefined, 11) });
  assert.equal(state.interaction.pending?.kind, "confirm");
  assert.equal(state.interaction.pending?.title, "Confirm drop");
  assert.equal("requestId" in state.interaction.pending!, false);
});

test("interaction.resolved clears pending only for matching id and generation", () => {
  let state = bootedState();
  state = reduceClientState(state, { type: "event", event: interactionRequired(undefined, 11) });
  // wrong generation: no-op
  state = reduceClientState(state, { type: "event", event: interactionResolved("ia-1" as InteractionId, 2, 12) });
  assert.ok(state.interaction.pending);
  // correct generation: cleared
  state = reduceClientState(state, { type: "event", event: interactionResolved("ia-1" as InteractionId, 1, 13) });
  assert.equal(state.interaction.pending, null);
  // duplicate resolved (same cursor) is idempotent
  const before = state;
  state = reduceClientState(state, { type: "event", event: interactionResolved("ia-1" as InteractionId, 1, 13) });
  assert.equal(state, before);
  // different id: no-op
  state = reduceClientState(state, { type: "event", event: interactionRequired(undefined, 14) });
  state = reduceClientState(state, { type: "event", event: interactionResolved("ia-other" as InteractionId, 1, 15) });
  assert.ok(state.interaction.pending);
});

test("a snapshot that still names the same GUI prompt keeps the pending card", () => {
  let state = bootedState();
  state = reduceClientState(state, { type: "event", event: interactionRequired(undefined, 11) });
  const pending = state.interaction.pending;
  assert.ok(pending);
  state = reduceClientState(state, {
    type: "event",
    event: snapshotEvent(12, {
      ...snapshot(2, 1),
      pendingInteraction: {
        request: {
          kind: "confirm",
          interactionId: "ia-1" as InteractionId,
          commandId: "cmd-1" as CommandId,
          title: "Confirm drop",
          message: "Drop thread?",
          destructive: true,
        },
        owner: "gui",
        leaseGeneration: 1,
      },
    }),
  });
  assert.equal(state.interaction.pending, pending);
  assert.equal(state.entities.snapshot?.stateVersion, 2);
});

test("a snapshot without a GUI prompt clears the pending card", () => {
  let state = bootedState();
  state = reduceClientState(state, { type: "event", event: interactionRequired(undefined, 11) });
  assert.ok(state.interaction.pending);
  state = reduceClientState(state, { type: "event", event: snapshotEvent(12, snapshot(2, 1)) });
  assert.equal(state.interaction.pending, null);
});

test("a TUI-owned snapshot prompt does not keep a GUI pending card", () => {
  let state = bootedState();
  state = reduceClientState(state, { type: "event", event: interactionRequired(undefined, 11) });
  state = reduceClientState(state, {
    type: "event",
    event: snapshotEvent(12, {
      ...snapshot(2, 1),
      pendingInteraction: {
        request: {
          kind: "confirm",
          interactionId: "ia-1" as InteractionId,
          commandId: "cmd-1" as CommandId,
          title: "Confirm drop",
          message: "Drop thread?",
        },
        owner: "tui",
        leaseGeneration: 1,
      },
    }),
  });
  assert.equal(state.interaction.pending, null);
});

test("bootstrap restores pending interaction and clears it when absent", () => {
  const pending = {
    interactionId: "ia-1" as InteractionId,
    sessionId: "session-1" as SessionId,
    leaseGeneration: 3,
    title: "Pick a branch",
    kind: "select" as const,
    options: [{ id: "option:0", label: "main" }],
    multiple: false,
  };
  const withPending = reduceClientState(createInitialClientState(), {
    type: "bootstrap.set",
    bootstrap: { ...bootstrap(), pendingInteraction: pending },
    occurredAt: TS,
  });
  assert.deepEqual(withPending.interaction.pending, pending);
  const withoutPending = reduceClientState(withPending, {
    type: "bootstrap.set",
    bootstrap: bootstrap(),
    occurredAt: TS,
  });
  assert.equal(withoutPending.interaction.pending, null);
});

test("runtime epoch change clears the pending interaction", () => {
  let state = bootedState();
  state = reduceClientState(state, { type: "event", event: interactionRequired(undefined, 11) });
  assert.ok(state.interaction.pending);
  state = reduceClientState(state, { type: "event", event: snapshotEvent(12, snapshot(2, 2)) });
  assert.equal(state.interaction.pending, null);
});

test("sensitive mutations are blocked with RESYNC_REQUIRED while resync is required", () => {
  let state = bootedState();
  state = reduceClientState(state, { type: "event", event: changed(13) }); // gap
  assert.equal(state.connection.resyncRequired, true);
  const installId = "req-install" as CommandRequestId;
  const blocked = reduceClientState(state, {
    type: "command.issue",
    requestId: installId,
    commandName: "runtime.install",
    idempotencyKey: "idem-1" as IdempotencyKey,
    issuedAt: TS,
  });
  const failedEntry = blocked.commands[installId];
  assert.equal(failedEntry?.status, "failed");
  if (failedEntry?.status === "failed") {
    assert.equal(failedEntry.error, RESYNC_REQUIRED_ERROR);
  } else {
    assert.fail("expected failed entry");
  }
  // session.resume changes runtime state, so it is sensitive too
  const resumeId = "req-resume" as CommandRequestId;
  const blockedResume = reduceClientState(state, {
    type: "command.issue",
    requestId: resumeId,
    commandName: "session.resume",
    idempotencyKey: "idem-2" as IdempotencyKey,
    issuedAt: TS,
  });
  const resumeEntry = blockedResume.commands[resumeId];
  assert.equal(resumeEntry?.status, "failed");
  if (resumeEntry?.status === "failed") {
    assert.equal(resumeEntry.error, RESYNC_REQUIRED_ERROR);
  } else {
    assert.fail("expected failed entry");
  }
  assert.equal(isSensitiveCommand("session.resume"), true);
  assert.equal(isSensitiveCommand("core.continue"), true);
  assert.equal(isSensitiveCommand("richText.submit"), true);
  assert.equal(isSensitiveCommand("interaction.respond"), true);
  assert.equal(isSensitiveCommand("btw.ask"), true);
  assert.equal(isSensitiveCommand("btw.branch"), true);
  assert.equal(isSensitiveCommand("btw.abort"), false);
  assert.equal(isSensitiveCommand("runtime.settings.get"), false);
  assert.equal(isSensitiveCommand("runtime.settings.set"), true);
  assert.equal(isSensitiveCommand("mode.plan.review.saveAndQuit"), true);
  assert.equal(isSensitiveCommand("agent.command.invoke"), true);
  assert.equal(isSensitiveCommand("agent.view.focus"), false);
  assert.equal(isSensitiveCommand("skills.managed.delete"), true);
  // workspace mutations change Host-side selection, so they are sensitive too
  assert.equal(isSensitiveCommand("workspace.open"), true);
  assert.equal(isSensitiveCommand("workspace.pick"), true);
  assert.equal(isSensitiveCommand("usage.openDashboard"), true);
});

test("re-bootstrap marks in-flight commands outcome_unknown", () => {
  let state = bootedState();
  state = issue(state, "session.resume", REQ_1);
  state = reduceClientState(state, { type: "event", event: accepted(REQ_1, 11) });
  state = reduceClientState(state, { type: "bootstrap.set", bootstrap: bootstrap(2, "20"), occurredAt: TS });
  assert.equal(state.connection.cursor, "20");
  assert.equal(state.entities.snapshot?.stateVersion, 2);
  assert.equal(state.commands[REQ_1]?.status, "outcome_unknown");
});

test("opaque cursors only support equality; a different cursor forces resync", () => {
  let state = bootedState({ ...bootstrap(), cursor: "opaque-1" as EventCursor });
  const before = state;
  state = reduceClientState(state, { type: "event", event: { ...changed(11), cursor: "opaque-1" as EventCursor } });
  assert.equal(state, before); // duplicate opaque cursor is idempotent
  state = reduceClientState(state, { type: "event", event: { ...changed(11), cursor: "opaque-2" as EventCursor } });
  assert.equal(state.connection.resyncRequired, true);
});

test("large decimal cursors advance without Number precision loss", () => {
  const last = "9007199254740992" as EventCursor;
  const next = "9007199254740993" as EventCursor;
  let state = bootedState({ ...bootstrap(), cursor: last });
  state = reduceClientState(state, { type: "event", event: { ...changed(0), cursor: next } });
  assert.equal(state.connection.cursor, next);
  assert.equal(state.connection.resyncRequired, false);
});

test("a result or event from an expired pipe cannot overwrite the restored conversation, even at the same epoch", async () => {
  let finish!: () => void;
  const read = new Promise<void>(resolve => { finish = resolve; });
  const listeners: Array<(event: ClientEvent) => void> = [];
  const transport: ClientTransport = {
    async bootstrap() { return bootstrap(); },
    async query() { await read; return { ok: true, queryName: "session.state", result: snapshot(3, 1) } as never; },
    async command() { throw new Error("unused"); },
    subscribe(_, listener) { listeners.push(listener); return () => {}; },
    async close() {},
  };
  const client = new StudioClientImpl(transport);
  await client.bootstrap();
  const late = client.query("session.state", {});
  client.transportLost("lost pipe");
  await client.bootstrap();
  listeners[0]!(changed(11));
  assert.equal(client.getState().connection.cursor, "10");
  listeners[1]!(changed(11));
  assert.equal(client.getState().connection.cursor, "11");
  finish();
  await assert.rejects(late, { code: "TRANSPORT_ERROR" });
  await client.close();
});

test("a recoverable link interruption leaves the reconnecting subscription alive and refreshes the baseline once", async () => {
  let connected!: (up: boolean) => void;
  let emit!: (event: ClientEvent) => void;
  let opens = 0, stops = 0, requests = 0;
  const transport: ClientTransport = {
    onConnectionChange(listener) { connected = listener; return () => {}; },
    async bootstrap() { return bootstrap(++requests); },
    async query() { throw new Error("unused"); },
    async command() { throw new Error("unexpected command"); },
    subscribe(_, listener) {
      opens++;
      emit = listener;
      return () => { stops++; };
    },
    async close() {},
  };
  const client = new StudioClientImpl(transport);
  await client.bootstrap();
  connected(false);
  assert.equal(stops, 0);
  assert.equal(client.currentBootstrap(), undefined);
  assert.equal(client.getState().connection.resyncRequired, true);
  emit(changed(11));
  assert.notEqual(client.getState().connection.cursor, "11");
  connected(true);
  await client.bootstrap();
  assert.equal(requests, 2);
  assert.equal(opens, 1);
  assert.equal(client.getState().connection.resyncRequired, false);
  emit(changed(11));
  assert.equal(client.getState().connection.cursor, "11");
  await client.close();
  assert.equal(stops, 1);
});

test("lost SSH acknowledgement remains unknown and is not retried on reconnect", async () => {
  let calls = 0;
  const client = new StudioClientImpl(new MemoryClientTransport({
    bootstrap: () => bootstrap(),
    command: async () => { calls++; throw { code: "OUTCOME_UNKNOWN", message: "SSH disconnected after dispatch" }; },
  }), fixedIds());
  await client.bootstrap();
  await assert.rejects(client.command("core.prompt", { text: "do not repeat" }));
  assert.equal(client.getState().commands[REQ_1]?.status, "outcome_unknown");
  await client.resync();
  assert.equal(calls, 1);
  assert.equal(client.getState().commands[REQ_1]?.status, "outcome_unknown");
  await client.close();
});

test("transport loss preserves target state while making pending work unknown", () => {
  let state = bootedState();
  state = issue(state, "session.create", REQ_1);
  state = reduceClientState(state, { type: "event", event: accepted(REQ_1, 11) });
  const lost = reduceClientState(state, { type: "transport.lost", reason: "SSH disconnected", occurredAt: TS });
  assert.equal(lost.connection.resyncRequired, true);
  assert.equal(lost.commands[REQ_1]?.status, "outcome_unknown");
  assert.equal(lost.entities.snapshot, state.entities.snapshot);
});

test("StudioClientImpl buffers bootstrap races and does not deliver ignored events", async () => {
  let emitDuringBootstrap: ((event: ClientEvent) => void) | undefined;
  const listeners: Array<(event: ClientEvent) => void> = [];
  const transport: ClientTransport = {
    async bootstrap() {
      emitDuringBootstrap?.(changed(11));
      return bootstrap();
    },
    async query() {
      return { ok: true, queryName: "session.state", result: snapshot(1, 1) } as never;
    },
    async command(request) {
      return { commandName: request.commandName, requestId: request.requestId, status: "accepted", acceptedAt: TS };
    },
    subscribe(_scope, listener) {
      emitDuringBootstrap = (event) => listeners.forEach((entry) => entry(event));
      listeners.push(listener);
      return () => {
        const index = listeners.indexOf(listener);
        if (index >= 0) listeners.splice(index, 1);
      };
    },
    async close() {
      listeners.length = 0;
    },
  };
  const client = new StudioClientImpl(transport, fixedIds());
  const received: ClientEvent[] = [];
  client.subscribe({ scope: "all" }, (event) => received.push(event));
  await client.bootstrap();
  assert.deepEqual(received.map((event) => event.kind), ["state.changed"]);

  const before = received.length;
  emitDuringBootstrap?.({ ...changed(10), authorityEpoch: 0 as AuthorityEpoch });
  assert.equal(received.length, before);
  await client.close();
});

test("Computer metadata reaches runtime subscribers without waking global state or leaking sessions", async () => {
  const transport = new MemoryClientTransport({ bootstrap: () => bootstrap() });
  const client = new StudioClientImpl(transport, fixedIds());
  await client.bootstrap();
  const before = client.getState();
  const delivered: ClientEvent[] = [];
  let stateNotifications = 0;
  client.onState(() => { stateNotifications++; });
  client.subscribe({ scope: "runtime" }, event => delivered.push(event));
  const event: ClientEvent = {
    ...base("11", { runtimeEpoch: 1 as RuntimeEpoch }),
    kind: "computer.changed",
    change: { kind: "reset", sessionId: "sess-1", revision: 1 },
  };
  transport.emit({ ...event, authorityEpoch: 0 as AuthorityEpoch });
  transport.emit({ ...event, runtimeEpoch: 0 as RuntimeEpoch });
  transport.emit({ ...event, runtimeEpoch: 2 as RuntimeEpoch });
  assert.equal(client.getState(), before);
  transport.emit(event);
  transport.emit(event); // duplicate delivery cursor
  transport.emit({ ...event, cursor: "12" as EventCursor, change: { ...event.change, sessionId: "other" } });
  transport.emit({ ...event, cursor: "13" as EventCursor, change: { ...event.change, revision: 2 } });
  assert.equal(delivered.length, 2);
  assert.equal(stateNotifications, 0);
  assert.equal(client.getState().entities, before.entities);
  assert.equal(client.getState().commands, before.commands);
  assert.equal(client.getState().connection.cursor, "13");
  assert.equal(client.getState().connection.resyncRequired, false);
  // The next ordinary event still sees the consumed Computer delivery cursors.
  transport.emit(changed(14));
  assert.equal(stateNotifications, 1);
  await client.close();
});

test("StudioClientImpl rejects an incompatible bootstrap contract before applying state", async () => {
  const client = new StudioClientImpl(new MemoryClientTransport({
    bootstrap: () => ({ ...bootstrap(), contractVersion: 1 } as unknown as ClientBootstrap),
  }), fixedIds());
  await assert.rejects(
    client.bootstrap(),
    (error: unknown) => (error as ClientError).code === "UNAVAILABLE" && /contract mismatch/iu.test((error as ClientError).message),
  );
  assert.equal(client.getState().connection.phase, "initial");
  await client.close();
});

test("StudioClientImpl blocks sensitive commands before the transport sees them", async () => {
  let commandCalls = 0;
  let bootstrapCalls = 0;
  const transport = new MemoryClientTransport({
    bootstrap: () => {
      bootstrapCalls += 1;
      // Keep the gap unresolved while the client attempts automatic recovery.
      if (bootstrapCalls > 1) throw new Error("The reconnect snapshot is still unavailable");
      return bootstrap();
    },
    command: <TName extends CommandName>(request: ClientCommandRequest<TName>) => {
      commandCalls += 1;
      return {
        commandName: request.commandName,
        requestId: request.requestId,
        status: "accepted",
        acceptedAt: TS,
      };
    },
  });
  const client = new StudioClientImpl(transport, fixedIds());
  await client.bootstrap();
  transport.emit(changed(13)); // gap → resync
  await assert.rejects(
    () => client.command("runtime.install", {}),
    (error: unknown) => {
      assert.equal((error as ClientError).code, "RESYNC_REQUIRED");
      return true;
    },
  );
  assert.equal(commandCalls, 0);
  // session.resume is sensitive too: blocked before the transport sees it
  await assert.rejects(
    () => client.command("session.resume", { threadId: "t-1" as ThreadId }),
    (error: unknown) => {
      assert.equal((error as ClientError).code, "RESYNC_REQUIRED");
      return true;
    },
  );
  assert.equal(commandCalls, 0);
  const resync = (error: unknown) => (error as ClientError).code === "RESYNC_REQUIRED";
  await assert.rejects(() => client.command("prediction.configure", { sessionId: "s", method: "smollm", scope: "global" }), resync);
  await assert.rejects(() => client.command("maintenance.gc.apply", { sessionId: "s", token: "00000000-0000-4000-8000-000000000000" }), resync);
  await assert.rejects(() => client.command("maintenance.session.export", { sessionId: "s", format: "archive" }), resync);
  assert.equal(commandCalls, 0);
  await client.command("maintenance.gc.status", { sessionId: "s" });
  await client.command("session.titles.inspect", { sessionId: "s", targetSessionIds: ["s"] });
  assert.equal(commandCalls, 2);
  assert.equal(client.getState().connection.resyncRequired, true);
  assert.equal(bootstrapCalls, 2);
  await client.close();
});

test("a transport rejection becomes a failed command without claiming accepted", async () => {
  const transport = new MemoryClientTransport({
    bootstrap: () => bootstrap(),
    command: () => {
      throw { code: "TRANSPORT_ERROR", message: "pipe broke" } as ClientError;
    },
  });
  const client = new StudioClientImpl(transport, fixedIds());
  await client.bootstrap();
  await assert.rejects(
    () => client.command("session.resume", { threadId: "t-1" as ThreadId }),
    (error: unknown) => {
      assert.equal((error as ClientError).code, "TRANSPORT_ERROR");
      return true;
    },
  );
  const entries = Object.values(client.getState().commands);
  assert.equal(entries.length, 1);
  const entry = entries[0];
  assert.ok(entry);
  assert.equal(entry.status, "failed");
  if (entry.status === "failed") {
    assert.equal(entry.error.code, "TRANSPORT_ERROR");
  }
  assert.equal(client.getState().commands[REQ_1]?.status === "accepted", false);
  await client.close();
});

test("outcome_unknown is never retried automatically", async () => {
  let commandCalls = 0;
  let seenIdempotencyKey: IdempotencyKey | undefined;
  let seenRequestId: CommandRequestId | undefined;
  const transport = new MemoryClientTransport({
    bootstrap: () => bootstrap(),
    command: <TName extends CommandName>(request: ClientCommandRequest<TName>) => {
      commandCalls += 1;
      // Capture only the well-typed scalar fields: a generic envelope
      // cannot be narrowed to a non-generic `ClientCommandRequest`.
      seenIdempotencyKey = request.idempotencyKey;
      seenRequestId = request.requestId;
      return {
        commandName: request.commandName,
        requestId: request.requestId,
        status: "accepted",
        acceptedAt: TS,
      };
    },
  });
  const client = new StudioClientImpl(transport, fixedIds());
  await client.bootstrap();
  const handle = await client.command("session.resume", { threadId: "t-1" as ThreadId }, {
    idempotencyKey: "my-key" as IdempotencyKey,
  });
  assert.equal(handle.status, "local_pending");
  assert.equal(seenIdempotencyKey, "my-key"); // envelope carries the caller's key
  // The client-generated requestId is authoritative end-to-end: the handle
  // and the transmitted envelope share one id.
  assert.equal(seenRequestId, handle.requestId);
  transport.emit(accepted(handle.requestId, 11));
  transport.emit(outcomeUnknownReceipt(handle.requestId, 12));
  assert.equal(commandCalls, 1); // no automatic retry of outcome_unknown
  await client.close();
});

test("command requestId correlates handle, envelope, and accepted entry end-to-end", async () => {
  let transmittedRequestId: CommandRequestId | undefined;
  const transport = new MemoryClientTransport({
    bootstrap: () => bootstrap(),
    command: <TName extends CommandName>(request: ClientCommandRequest<TName>) => {
      transmittedRequestId = request.requestId;
      return {
        commandName: request.commandName,
        requestId: request.requestId, // the Host echoes the client's id
        status: "accepted",
        acceptedAt: TS,
      };
    },
  });
  const client = new StudioClientImpl(transport, fixedIds());
  await client.bootstrap();
  const handle = await client.command("session.resume", { threadId: "t-1" as ThreadId });
  // The handle's requestId is the one transmitted to the transport.
  assert.equal(transmittedRequestId, handle.requestId);
  // An accepted event under that same requestId updates the entry the
  // issue created — exactly one entry, no orphan.
  transport.emit(accepted(handle.requestId, 11));
  const state = client.getState();
  assert.equal(Object.keys(state.commands).length, 1);
  assert.equal(state.commands[handle.requestId]?.status, "accepted");
  await client.close();
});

test("MemoryClientTransport filters events exactly by subscription scope", () => {
  const transport = new MemoryClientTransport();
  const all: ClientEvent[] = [];
  const runtime: ClientEvent[] = [];
  const command: ClientEvent[] = [];
  const thread: ClientEvent[] = [];
  const unAll = transport.subscribe({ scope: "all" }, (e) => all.push(e));
  transport.subscribe({ scope: "runtime" }, (e) => runtime.push(e));
  transport.subscribe({ scope: "command", requestId: REQ_1 }, (e) => command.push(e));
  transport.subscribe({ scope: "thread", threadId: "t-1" as ThreadId }, (e) => thread.push(e));

  // Runtime scope: every event carrying a runtime epoch, and only those —
  // including command events that carry one.
  transport.emit(changed(11, { runtimeEpoch: 1 as RuntimeEpoch }));
  transport.emit(changed(12)); // no runtimeEpoch → not runtime-scoped
  transport.emit(accepted(REQ_1, 13, { runtimeEpoch: 1 as RuntimeEpoch }));
  // Command scope: all three command kinds for the matching request.
  transport.emit(interactionRequired(REQ_1, 14));
  transport.emit(completedReceipt(REQ_1, 15));
  transport.emit(completedReceipt(REQ_2, 16)); // unrelated request → excluded
  // Snapshot events carry a sessionId but no threadId: thread scope must
  // not invent a SessionId==ThreadId relationship, so it matches nothing.
  transport.emit(snapshotEvent(17, snapshot(1, 1)));

  assert.equal(all.length, 7);
  assert.equal(runtime.length, 2);
  assert.equal(runtime[0]?.kind, "state.changed");
  assert.equal(command.length, 3);
  assert.equal(thread.length, 0);
  unAll();
  transport.emit(changed(18));
  assert.equal(all.length, 7);
});

test("MemoryClientTransport clones emitted payloads", () => {
  const transport = new MemoryClientTransport();
  const seen: ClientEvent[] = [];
  transport.subscribe({ scope: "all" }, (e) => seen.push(e));
  const snap = snapshot(1, 1);
  transport.emit(snapshotEvent(11, snap));
  const delivered = seen[0];
  if (delivered?.kind !== "snapshot") {
    assert.fail("expected a snapshot event");
  }
  assert.notEqual(delivered.snapshot, snap); // cloned, not the caller's object
  assert.deepEqual(delivered.snapshot, snap);
});

test("MemoryClientTransport enforces closed behavior", async () => {
  const transport = new MemoryClientTransport({ bootstrap: () => bootstrap() });
  await transport.close();
  await assert.rejects(
    () => transport.bootstrap(),
    (error: unknown) => {
      assert.equal((error as ClientError).code, "TRANSPORT_ERROR");
      return true;
    },
  );
  const delivered: ClientEvent[] = [];
  transport.subscribe({ scope: "all" }, (e) => delivered.push(e));
  transport.emit(changed(11));
  assert.equal(delivered.length, 0);
});

test("conversation.changed advances transport state without retaining transcript payload", () => {
  let state = bootedState();
  const child: ClientEvent = {
    ...base("11", { runtimeEpoch: 1 as RuntimeEpoch, stateVersion: 1 as StateVersion }),
    kind: "conversation.changed",
    sessionId: "child-sess" as SessionId,
    streamSeq: 1,
    eventSeq: 7,
    update: {
      kind: "conversation.message.started",
      sessionId: "child-sess" as SessionId,
      turnId: "turn-1",
      messageId: "child-m1",
      role: "assistant",
      createdAt: TS,
    },
  };
  state = reduceClientState(state, { type: "event", event: child });
  assert.equal(state.connection.cursor, "11");
  assert.equal("conversation" in state, false);

  const main: ClientEvent = {
    ...base("12", { runtimeEpoch: 1 as RuntimeEpoch, stateVersion: 1 as StateVersion }),
    kind: "conversation.changed",
    sessionId: "sess-1" as SessionId,
    streamSeq: 1,
    eventSeq: 9,
    update: {
      kind: "conversation.message.started",
      sessionId: "sess-1" as SessionId,
      turnId: "turn-1",
      messageId: "main-m1",
      role: "assistant",
      createdAt: TS,
    },
  };
  state = reduceClientState(state, { type: "event", event: main });
  assert.equal(state.connection.cursor, "12");
  assert.equal("conversation" in state, false);
});

test("late bootstrap completion cannot overwrite a recovered connection or clear its pending bootstrap", async () => {
  const releases: Array<(value: ClientBootstrap) => void> = [];
  const transport = new MemoryClientTransport({ bootstrap: () => new Promise<ClientBootstrap>(resolve => releases.push(resolve)) });
  const client = new StudioClientImpl(transport);
  const first = client.bootstrap();
  const rejected = assert.rejects(first);
  client.transportLost("SSH connection lost");
  const recovered = client.bootstrap();
  releases[0]!(bootstrap(1));
  await rejected;
  const shared = client.bootstrap();
  assert.equal(releases.length, 2);
  releases[1]!(bootstrap(2));
  await recovered; await shared;
  assert.equal(client.getState().entities.snapshot?.stateVersion, 2);
  assert.equal(client.getState().connection.resyncRequired, false);
  await client.close();
});

test("concurrent first commands initialize once before dispatch and retain immediate receipts", async () => {
  let finish!: (value: ClientBootstrap) => void;
  let bootstraps = 0, dispatches = 0, cursor = 10;
  const transport = new MemoryClientTransport({
    bootstrap: () => { bootstraps++; return new Promise<ClientBootstrap>(resolve => { finish = resolve; }); },
    command: async request => {
      dispatches++;
      transport.emit({
        kind: "command.receipt", authorityEpoch: 7 as AuthorityEpoch, cursor: String(++cursor) as EventCursor, occurredAt: TS,
        receipt: { requestId: request.requestId, commandName: request.commandName, status: "completed", observedAt: TS, result: { applied: true, runtimeEffect: "new-session" } },
      } as ClientEvent);
      return { requestId: request.requestId, commandName: request.commandName, status: "accepted", acceptedAt: TS };
    },
  });
  const client = new StudioClientImpl(transport);
  try {
    const role = client.command("models.roles.set", { roleId: "default", selector: "test/model" });
    const agent = client.command("agents.definition.configure", { name: "test", disabled: true });
    assert.equal(bootstraps, 1);
    assert.equal(dispatches, 0);
    finish(bootstrap());
    for (const handle of await Promise.all([role, agent])) assert.equal(client.getState().commands[handle.requestId]?.status, "completed");
    await client.command("models.catalog.refresh", {});
    assert.equal(bootstraps, 1);
    assert.equal(dispatches, 3);
  } finally { await client.close(); }
});

test("failed first-command initialization sends nothing and allows an explicit retry", async () => {
  let attempts = 0, dispatches = 0;
  const client = new StudioClientImpl(new MemoryClientTransport({
    bootstrap: () => { if (++attempts === 1) throw new Error("Test initialization failed"); return bootstrap(); },
    command: async request => { dispatches++; return { requestId: request.requestId, commandName: request.commandName, status: "accepted", acceptedAt: TS }; },
  }));
  try {
    await assert.rejects(client.command("models.catalog.refresh", {}), { message: "Test initialization failed" });
    assert.equal(dispatches, 0);
    await client.command("models.catalog.refresh", {});
    assert.equal(dispatches, 1);
  } finally { await client.close(); }
});

test("terminal command receipts are capped so a long session cannot retain unbounded command state", () => {
  let state = bootedState();
  let cursor = 10;
  const extra = 5;
  const total = COMMAND_STATE_TERMINAL_CAP + extra;
  for (let index = 0; index < total; index += 1) {
    const requestId = `req-cap-${index}` as CommandRequestId;
    state = reduceClientState(state, {
      type: "command.issue",
      requestId,
      commandName: "runtime.install",
      idempotencyKey: `idem-cap-${index}` as IdempotencyKey,
      issuedAt: TS,
    });
    cursor += 1;
    state = reduceClientState(state, { type: "event", event: completedReceipt(requestId, cursor) });
  }
  assert.equal(Object.keys(state.commands).length, COMMAND_STATE_TERMINAL_CAP);
  assert.equal(state.commands["req-cap-0" as CommandRequestId], undefined);
  assert.equal(state.commands[`req-cap-${extra}` as CommandRequestId]?.status, "completed");
  const pendingId = "req-cap-inflight" as CommandRequestId;
  state = reduceClientState(state, {
    type: "command.issue",
    requestId: pendingId,
    commandName: "runtime.install",
    idempotencyKey: "idem-inflight" as IdempotencyKey,
    issuedAt: TS,
  });
  assert.equal(state.commands[pendingId]?.status, "local_pending");
  assert.equal(Object.keys(state.commands).length, COMMAND_STATE_TERMINAL_CAP + 1);
});

function historyChanged(cursor: number): ClientEvent {
  return {
    ...base(String(cursor), { stateVersion: 0 as StateVersion }),
    kind: "history.changed",
    change: {
      globalRevision: 1,
      workspaceId: "ws-1" as WorkspaceId,
      workspaceRevision: 2,
      detailsRevision: 1,
      sessionIds: ["sess-1" as SessionId],
      reason: "title",
    },
  };
}

test("history opt-in survives a recoverable interruption and only the current stream can advance the directory", async () => {
  let connected!: (up: boolean) => void;
  let ready: (() => void) | undefined;
  const streams: Array<(event: ClientEvent) => void> = [];
  const optIns: boolean[] = [];
  let stops = 0, requests = 0, attaches = 0;
  let restore!: (boot: ClientBootstrap) => void;
  const replacement = new Promise<ClientBootstrap>(resolve => { restore = resolve; });
  const transport: ClientTransport = {
    onConnectionChange(listener) { connected = listener; return () => {}; },
    onEventsReady(listener) { ready = listener; return () => { ready = undefined; }; },
    subscribe(_, listener, options) {
      optIns.push(options?.acceptHistoryChanged === true);
      streams.push(listener);
      return () => { stops++; };
    },
    async bootstrap() {
      requests++;
      return requests === 2 ? replacement : bootstrap(1, requests === 1 ? "10" : "30");
    },
    async query() { throw new Error("unused"); },
    async command() { throw new Error("unexpected command"); },
    async close() {},
  };
  const client = new StudioClientImpl(transport);
  const offReady = client.onEventsReady(() => { attaches++; });
  const cursors: string[] = [], states: Array<string | null> = [];
  client.subscribe({ scope: "all" }, event => cursors.push(event.cursor));
  try {
    const first = client.bootstrap();
    ready?.();
    await first;
    client.onState(state => states.push(state.connection.cursor));
    const emit = streams[0]!;
    emit(historyChanged(11));
    assert.deepEqual(states, []);
    connected(false);
    emit(historyChanged(12));
    assert.deepEqual(cursors, ["11"]);
    assert.equal(client.getState().connection.cursor, "11");
    assert.equal(stops, 0);

    ready?.();
    connected(true);
    const boot = client.bootstrap();
    emit(historyChanged(21)); // The replacement baseline is still in flight.
    assert.deepEqual(cursors, ["11"]);
    restore(bootstrap(1, "20"));
    await boot;
    emit(historyChanged(22));
    assert.deepEqual(cursors, ["11", "21", "22"]);
    assert.deepEqual(states, ["11", "20"], "only loss and the replacement baseline wake the shell");
    assert.deepEqual(optIns, [true]);
    assert.equal(requests, 2);
    assert.equal(attaches, 2);

    client.transportLost("replaced transport");
    await client.bootstrap();
    emit(historyChanged(31)); // The old callback cannot steal the new cursor.
    assert.equal(client.getState().connection.cursor, "30");
    streams[1]!(historyChanged(31));
    assert.deepEqual(optIns, [true, true]);
    assert.deepEqual(cursors, ["11", "21", "22", "31"]);
    assert.equal(stops, 1);
  } finally {
    offReady();
    await client.close();
  }
  assert.equal(ready, undefined);
  assert.equal(stops, 2);
});

test("history.changed advances cursor without waking shell state listeners and delivers to subscribers", async () => {
  const transport = new MemoryClientTransport({ bootstrap: () => bootstrap() });
  const client = new StudioClientImpl(transport);
  try {
    await client.bootstrap();
    let stateNotifications = 0;
    client.onState(() => { stateNotifications += 1; });
    const received: ClientEvent[] = [];
    client.subscribe({ scope: "all" }, (event) => received.push(event));

    transport.emit(historyChanged(11));

    assert.equal(stateNotifications, 0, "history.changed must not wake shell stateListeners");
    assert.equal(client.getState().connection.cursor, "11");
    assert.equal(client.getState().connection.resyncRequired, false);
    assert.equal(received.length, 1);
    assert.equal(received[0]!.kind, "history.changed");
  } finally {
    await client.close();
  }
});

test("unknown future event kind advances cursor in default branch without causing a cursor gap", () => {
  let state = bootedState();
  const futureEvent = {
    kind: "future.unknown.event",
    authorityEpoch: 1 as AuthorityEpoch,
    stateVersion: 1 as StateVersion,
    cursor: "11" as EventCursor,
    occurredAt: TS,
  } as unknown as ClientEvent;
  state = reduceClientState(state, { type: "event", event: futureEvent });
  assert.equal(state.connection.cursor, "11");
  assert.equal(state.connection.resyncRequired, false);

  const nextKnown: ClientEvent = {
    kind: "state.changed",
    authorityEpoch: 1 as AuthorityEpoch,
    stateVersion: 1 as StateVersion,
    cursor: "12" as EventCursor,
    occurredAt: TS,
  };
  state = reduceClientState(state, { type: "event", event: nextKnown });
  assert.equal(state.connection.cursor, "12");
  assert.equal(state.connection.resyncRequired, false);
});
