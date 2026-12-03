import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClientEvent, PublicAuthorityIdentity, RuntimeInstallState, SessionId } from "@omp-studio/client-contract";
import type { HostBackend, StudioConversationForward } from "@omp-studio/studio-host";
import type { EventSeq, RuntimeEpoch, StateVersion } from "@omp-studio/studio-protocol";
import { createDefaultHostDiagnosticsFactory, StudioHostClientFacade } from "../src/index.js";

test("facade forwards Runtime conversation metadata without re-parsing and retains routing fences", async () => {
  const sessionId = "session-forward" as SessionId;
  let forward: (event: StudioConversationForward) => void = () => {};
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
      hello: () => ({ runtimeId: "runtime-1", runtimeEpoch: 1, classification: "managed" }),
      snapshot: () => ({ sessionId, runtimeEpoch: 1 }) as never,
      onConversationEvent: (listener) => { forward = listener; return () => {}; },
    },
    catalog: { list: () => [] },
    diagnostics: createDefaultHostDiagnosticsFactory(),
    install: async (): Promise<RuntimeInstallState> => ({ status: "installed", signature: "unknown" }),
  });
  const events: ClientEvent[] = [];
  const unsubscribe = facade.subscribe({ scope: "all" }, (event) => events.push(event));
  try {
    const update = {
      kind: "conversation.message.delta" as const,
      sessionId,
      turnId: "turn",
      messageId: "message",
      blockId: "text",
      blockType: "text" as const,
      delta: "streamed text",
      futureMetadata: { revision: 1 },
    };
    const input: StudioConversationForward = {
      streamSeq: 7,
      envelope: {
        type: "studio.event",
        runtimeEpoch: 1 as RuntimeEpoch,
        stateVersion: 3 as StateVersion,
        eventSeq: 11 as EventSeq,
        occurredAt: "2026-12-02T00:00:00.000Z",
        event: update,
      },
    };
    forward(input);
    const changed = events.find((event) => event.kind === "conversation.changed");
    assert.equal(changed?.kind, "conversation.changed");
    if (changed?.kind !== "conversation.changed") throw new Error("missing conversation event");
    assert.deepEqual(changed.update, update);
    assert.equal(changed.sessionId, sessionId);
    assert.equal(changed.streamSeq, 7);
    assert.equal(changed.eventSeq, 11);
    assert.equal(events.some((event) => event.kind === "resync.required"), false);

    forward({ ...input, envelope: { ...input.envelope, runtimeEpoch: 2 as RuntimeEpoch } });
    assert.equal(events.filter((event) => event.kind === "conversation.changed").length, 1);
    forward({ ...input, envelope: { ...input.envelope, event: { ...update, sessionId: "" as SessionId } } });
    assert.equal(events.filter((event) => event.kind === "conversation.changed").length, 1);
    assert.equal(events.filter((event) => event.kind === "resync.required").length, 1);
  } finally {
    unsubscribe();
    await facade.close();
  }
});
