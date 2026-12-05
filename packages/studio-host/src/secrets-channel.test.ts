import test from "node:test";
import assert from "node:assert/strict";
import type { StudioRequest, StudioReceipt, OperatorStateSnapshot } from "@omp-studio/studio-protocol";
import { CommandLedger } from "./command-ledger.js";
import type { StudioBridgeClient } from "./bridge-client.js";
import { StudioRuntimeSessionController } from "./runtime-session-controller.js";

test("sensitive requests never enter the in-memory or disk ledger, including failures", async () => {
  const writes: unknown[] = [];
  const ledger = new CommandLedger(() => "2026-12-05T00:00:00Z", { load: () => [], append: row => { writes.push(row); } });
  const snapshot = { runtimeId: "runtime-a", runtimeEpoch: 1, stateVersion: 1, sessionId: "session-a" } as unknown as OperatorStateSnapshot;
  let fail = false;
  const bridge = {
    onProjectionChanged: () => () => {}, onEvent: () => () => {}, onResyncRequired: () => () => {},
    projectionSnapshot: () => snapshot,
    invoke: async (request: StudioRequest): Promise<StudioReceipt> => {
      if (fail) throw new Error("channel closed");
      return { type: "studio.receipt", requestId: request.requestId, runtimeEpoch: snapshot.runtimeEpoch, stateVersion: snapshot.stateVersion, status: "completed", result: { atoms: [{ kind: "secret", id: "e-test", ephemeral: true }] } };
    },
  } as unknown as StudioBridgeClient;
  const controller = new StudioRuntimeSessionController(bridge, ledger);
  let publications = 0;
  controller.onPublication(() => { publications++; });
  try {
    for (const kind of ["secrets.detectPaste", "secrets.register"] as const) {
      const request = { type: "studio.request", requestId: kind, runtimeEpoch: 1, operation: { kind, sessionId: "session-a", ...(kind === "secrets.detectPaste" ? { text: "synthetic-sensitive-body" } : { value: "synthetic-sensitive-body" }) } } as StudioRequest;
      await controller.invoke(request);
      fail = true;
      await assert.rejects(controller.invoke(request));
      fail = false;
    }
    assert.deepEqual(ledger.snapshot(), []);
    assert.deepEqual(writes, []);
    assert.equal(publications, 0);
  } finally { controller.dispose(); }
});
