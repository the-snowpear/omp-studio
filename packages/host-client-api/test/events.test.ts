import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  AuthorityEpoch,
  ClientEvent,
  CommandRequestId,
  InteractionId,
  RuntimeEpoch,
  SessionId,
  ThreadId,
} from "@omp-studio/client-contract";
import { HostEventBus, type HostEventSeed } from "../src/events.js";

const AT = "2026-12-02T00:00:00.000Z";

test("HostEventBus filters subscribers before delivering events", () => {
  const requestId = "req-1" as CommandRequestId;
  const bus = new HostEventBus(1 as AuthorityEpoch, () => AT, () => ({}));
  const all: ClientEvent[] = [];
  const runtime: ClientEvent[] = [];
  const command: ClientEvent[] = [];
  const thread: ClientEvent[] = [];
  bus.subscribe({ scope: "all" }, event => all.push(event));
  bus.subscribe({ scope: "runtime" }, event => runtime.push(event));
  const unsubscribe = bus.subscribe({ scope: "command", requestId }, event => command.push(event));
  bus.subscribe({ scope: "thread", threadId: "session-1" as ThreadId }, event => thread.push(event));

  const runtimeEvent = bus.emit({ kind: "state.changed", runtimeEpoch: 0 as RuntimeEpoch });
  const authorityEvent = bus.emit({ kind: "diagnostics.changed", runtimeEpoch: null });
  const interaction = {
    kind: "confirm" as const, interactionId: "interaction-1" as InteractionId,
    sessionId: "session-1" as SessionId, leaseGeneration: 1,
    title: "Confirm", message: "Continue?", destructive: true,
  };
  function emitRequest(id: CommandRequestId): ClientEvent[] {
    const seeds: HostEventSeed[] = [
      { kind: "command.accepted", runtimeEpoch: 0 as RuntimeEpoch,
        accepted: { requestId: id, commandName: "git.execute", status: "accepted", acceptedAt: AT } },
      { kind: "interaction.required", interaction: { ...interaction, requestId: id } },
      { kind: "operation.progress", progress: { requestId: id, domain: "git", phase: "running", message: "Working" } },
      { kind: "command.receipt", receipt: { requestId: id, commandName: "git.execute", status: "rejected", reason: "Cancelled", observedAt: AT } },
    ];
    return seeds.map(seed => bus.emit(seed));
  }
  const matching = emitRequest(requestId);
  const unrelated = emitRequest("req-2" as CommandRequestId);
  const standalone = bus.emit({ kind: "interaction.required", interaction });

  assert.deepEqual(all, [runtimeEvent, authorityEvent, ...matching, ...unrelated, standalone]);
  assert.deepEqual(runtime, [runtimeEvent, matching[0], unrelated[0]]);
  assert.deepEqual(command, matching);
  assert.deepEqual(thread, []);
  unsubscribe();
  bus.emit({ kind: "operation.progress", progress: { requestId, domain: "git", phase: "done", message: "Finished" } });
  assert.deepEqual(command, matching);
  bus.close();
});
