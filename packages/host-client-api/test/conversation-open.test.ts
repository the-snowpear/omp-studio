import assert from "node:assert/strict";
import { test } from "node:test";

import type { ClientEvent, PublicAuthorityIdentity, RuntimeInstallState, SessionId } from "@omp-studio/client-contract";
import type { HostBackend, StudioRuntimeSessionController } from "@omp-studio/studio-host";
import type { ConversationOpenResult, RuntimeEpoch, RuntimeViewOperation } from "@omp-studio/studio-protocol";

import { createDefaultHostDiagnosticsFactory, StudioHostClientFacade } from "../src/index.js";

test("facade exposes conversation, peer and Composer Runtime queries", async () => {
  const sessionId = "session-open" as SessionId;
  const result: ConversationOpenResult = {
    target: { kind: "session", sessionId, conversationSessionId: sessionId },
    page: {
      runtimeEpoch: 1 as RuntimeEpoch,
      sessionId,
      branchLeafId: null,
      items: [],
      headCursor: "head" as never,
      hasMoreBefore: false,
    },
    live: { status: "complete", watermark: 0, events: [] },
  };
  const mentionResult = { items: [{ id: "git-main", label: "main", category: "vcs", insertText: "git://main" }] };
  const attachmentResult = { uri: "local://attachment-review.md", path: "/session/local/attachment-review.md" };
  const rewindPreview = { sessionId, targetId: "user", previousLeafId: "reply", newLeafId: null, droppedTurns: 1, droppedMessages: 2, files: [], hasUntrackedShellCommands: false, previewToken: "private-preview" };
  const reads: RuntimeViewOperation[] = [];
  const runtimeSession = {
    openConversation: async () => result,
    readRuntimeView: async (operation: RuntimeViewOperation) => {
      reads.push(operation);
      if (operation.kind === "composer.mentions.read") return mentionResult;
      if (operation.kind === "composer.attachment.import") return attachmentResult;
      if (operation.kind === "session.rewind.preview") return rewindPreview;
      return { peers: [], peerMessagingEnabled: false };
    },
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
      hello: () => ({ runtimeId: "runtime-1", runtimeEpoch: 1, classification: "managed" }),
      snapshot: () => ({ sessionId, runtimeEpoch: 1 }) as never,
      currentSession: () => runtimeSession,
      session: { readRuntimeView: () => { throw new Error("must use selected session"); } } as unknown as StudioRuntimeSessionController,
    },
    catalog: { list: () => [] },
    diagnostics: createDefaultHostDiagnosticsFactory(),
    install: async (): Promise<RuntimeInstallState> => ({ status: "installed", signature: "unknown" }),
  });
  const events: ClientEvent[] = [];
  facade.subscribe({ scope: "all" }, event => events.push(event));
  try {
    const response = await facade.query({
      queryName: "conversation.open",
      input: { target: { kind: "session", sessionId } },
    });
    assert.equal(response.ok, true);
    if (response.ok) assert.deepEqual(response.result, result);
    assert.deepEqual(await facade.query({ queryName: "agent.peers.list", input: { sessionId } }), {
      ok: true, queryName: "agent.peers.list", result: { peers: [], peerMessagingEnabled: false },
    });
    const mentions = { sessionId, query: "git:", scope: "vcs" as const };
    assert.deepEqual(await facade.query({ queryName: "composer.mentions.read", input: mentions }), {
      ok: true, queryName: "composer.mentions.read", result: mentionResult,
    });
    const attachment = { sessionId, name: "paste.md", data: "cmV2aWV3", uploadId: "upload-review", final: true };
    assert.deepEqual(await facade.query({ queryName: "composer.attachment.import", input: attachment }), {
      ok: true, queryName: "composer.attachment.import", result: attachmentResult,
    });
    assert.deepEqual(await facade.query({ queryName: "session.rewind.preview", input: { sessionId, targetId: "user" } }), {
      ok: true, queryName: "session.rewind.preview", result: rewindPreview,
    });
    assert.deepEqual(events, []);
    assert.deepEqual(reads, [
      { kind: "agent.peers.list", sessionId },
      { kind: "composer.mentions.read", ...mentions },
      { kind: "composer.attachment.import", ...attachment },
      { kind: "session.rewind.preview", sessionId, targetId: "user" },
    ]);
  } finally {
    await facade.close();
  }
});
