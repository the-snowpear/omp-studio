import assert from "node:assert/strict";
import { test } from "node:test";

import type { PublicAuthorityIdentity, RuntimeInstallState, SessionId, WorkspaceId } from "@omp-studio/client-contract";
import { StudioHostClientFacade, createDefaultHostDiagnosticsFactory } from "../src/index.js";
import type { HostBackend } from "@omp-studio/studio-host";

test("history.list stably puts pinned sessions first before applying the limit", async () => {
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
    catalog: {
      list: async () => [
        { sessionId: "recent-unpinned", modifiedAt: "2026-08-23T03:00:00.000Z", messageCount: 1, status: "active" as const, pinned: false },
        { sessionId: "older-pinned", modifiedAt: "2026-08-23T02:00:00.000Z", messageCount: 1, status: "active" as const, pinned: true },
        { sessionId: "newest-pinned", title: "Persisted title", modifiedAt: "2026-08-23T01:00:00.000Z", messageCount: 1, status: "active" as const, pinned: true },
      ],
    },
    diagnostics: createDefaultHostDiagnosticsFactory(),
    install: async (): Promise<RuntimeInstallState> => ({ status: "installed", signature: "unknown" }),
  });

  try {
    const response = await facade.query({ queryName: "history.list", input: { limit: 2 } });
    assert.equal(response.ok, true);
    if (response.ok) {
      assert.deepEqual(response.result.entries.map((entry) => [entry.sessionId, entry.pinned]), [
        ["older-pinned", true],
        ["newest-pinned", true],
      ]);
      assert.equal(response.result.entries[0]?.title, undefined);
      assert.equal(response.result.entries[1]?.title, "Persisted title");
      assert.equal(response.result.total, 3);
    }
    const next = await facade.query({ queryName: "history.list", input: { limit: 2, offset: 2 } });
    assert.ok(next.ok);
    assert.deepEqual(next.result.entries.map(entry => entry.sessionId), ["recent-unpinned"]);
    assert.equal(next.result.total, 3);

    const sessionId = next.result.entries[0]?.sessionId;
    assert.ok(sessionId);
    const selected = await facade.query({ queryName: "history.list", input: { limit: 1, sessionId } });
    assert.ok(selected.ok);
    assert.deepEqual(selected.result.entries.map(entry => entry.sessionId), [sessionId]);
    assert.equal(selected.result.total, 1);
  } finally {
    await facade.close();
  }
});

test("history.list single-session query reaches a never-sent session through the catalog locate", async () => {
  // The list view only returns sessions with a conversation message; the Host's
  // single-session lookup can additionally reach a fresh session that the
  // renderer resolves for resume, archive and delete of an unsent row.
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
    catalog: {
      list: async () => [
        { sessionId: "with-message", modifiedAt: "2026-08-23T03:00:00.000Z", messageCount: 1, status: "active" as const },
      ],
      locate: async (sessionId: string) =>
        sessionId === "never-sent"
          ? [{
              workspaceId: "ws-1" as WorkspaceId,
              workspaceName: "Project",
              entry: { sessionId: "never-sent", modifiedAt: "2026-08-23T04:00:00.000Z", messageCount: 0, status: "active" as const },
            }]
          : [],
    },
    diagnostics: createDefaultHostDiagnosticsFactory(),
    install: async (): Promise<RuntimeInstallState> => ({ status: "installed", signature: "unknown" }),
  });

  try {
    const listed = await facade.query({ queryName: "history.list", input: { limit: 10 } });
    assert.ok(listed.ok);
    assert.deepEqual(listed.result.entries.map(entry => entry.sessionId), ["with-message"]);

    const hidden = await facade.query({ queryName: "history.list", input: { limit: 1, sessionId: "never-sent" as SessionId } });
    assert.ok(hidden.ok);
    assert.deepEqual(hidden.result.entries.map(entry => entry.sessionId), ["never-sent"]);
    assert.ok(hidden.result.entries[0]?.threadId?.startsWith("thread-"));
    assert.equal(hidden.result.total, 1);

    const scoped = await facade.query({ queryName: "history.list", input: { limit: 1, sessionId: "never-sent" as SessionId, workspaceId: "ws-other" as WorkspaceId } });
    assert.ok(scoped.ok);
    assert.deepEqual(scoped.result.entries, []);
  } finally {
    await facade.close();
  }
});

test("history.locate prefers a case-insensitive exact ID match over longer prefix hits", async () => {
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
    catalog: {
      list: async () => [],
      locate: async () => [
        { workspaceId: "ws-1" as WorkspaceId, workspaceName: "Project", entry: { sessionId: "abc-1", modifiedAt: "2026-08-23T03:00:00.000Z", messageCount: 1, status: "active" as const } },
        { workspaceId: "ws-1" as WorkspaceId, workspaceName: "Project", entry: { sessionId: "abc-10", modifiedAt: "2026-08-23T04:00:00.000Z", messageCount: 1, status: "active" as const } },
      ],
    },
    diagnostics: createDefaultHostDiagnosticsFactory(),
    install: async (): Promise<RuntimeInstallState> => ({ status: "installed", signature: "unknown" }),
  });

  try {
    const located = await facade.query({ queryName: "history.locate", input: { sessionId: "ABC-1" } });
    assert.ok(located.ok);
    assert.deepEqual(located.result.map(match => match.entry.sessionId), ["abc-1"]);
  } finally {
    await facade.close();
  }
});

test("content reads negotiate the current session and never forward a handle to another authority", async () => {
  const sessionId = "active" as SessionId;
  let connected = true, supported = true;
  const sent: string[] = [];
  const result = (source: "runtime" | "archive") => ({
    source, ref: source + ".ref", version: "v1", part: "text" as const, text: "ok", offset: 0, totalBytes: 2, truncated: false,
  });
  const facade = new StudioHostClientFacade({
    authority: { authorityId: "id" as PublicAuthorityIdentity["authorityId"], authorityEpoch: 1 as PublicAuthorityIdentity["authorityEpoch"] },
    platform: "win32", arch: "x64", backend: {} as HostBackend,
    runtime: {
      hello: () => connected ? { runtimeId: "runtime", runtimeEpoch: 3, classification: "managed" } : undefined,
      snapshot: () => connected ? { sessionId, runtimeEpoch: 3 } as import("@omp-studio/studio-protocol").OperatorStateSnapshot : undefined,
      readBlock: async input => { sent.push("live:" + (input.ref ?? "locate")); return result("runtime"); },
    },
    capabilityManifest: () => ({ profile: "limited", hash: "test", generatedAt: "now", capabilities: supported ?
      [{ id: "session.transcript.readBlock", version: 1, grade: "stable", evidence: "test" }] : [] }),
    archive: {
      readPage: async () => { throw new Error("not a page"); },
      readBlock: async (input, signal) => {
        sent.push("archive:" + (input.ref ?? "locate"));
        signal.throwIfAborted();
        return result("archive");
      },
    },
    commandManifest: () => undefined, catalog: { list: () => [] }, diagnostics: createDefaultHostDiagnosticsFactory(),
    install: async () => ({ status: "installed", signature: "verified" }),
  });
  const read = (input: import("@omp-studio/client-contract").QueryInput<"session.transcript.readBlock">, signal?: AbortSignal) =>
    facade.query({ queryName: "session.transcript.readBlock", input }, signal);
  const locate = { sessionId, relocate: { itemId: "m", blockIndex: 0, part: "text" as const } };
  try {
    const online = await read(locate);
    assert.ok(online.ok && online.result.source === "runtime");
    connected = false;
    const stale = await read({ sessionId, ref: "runtime.ref", version: "v1" });
    assert.ok(!stale.ok && stale.error.code === "CURSOR_STALE");
    const archive = await read(locate);
    assert.ok(archive.ok && archive.result.source === "archive");
    connected = true;
    supported = false;
    assert.ok((await read(locate)).ok);
    supported = true;
    const switched = await read({ sessionId, ref: "archive.ref", version: "v1" });
    assert.ok(!switched.ok && switched.error.code === "CURSOR_STALE");
    await read(locate, AbortSignal.abort());
    assert.deepEqual(sent, ["live:locate", "archive:locate", "archive:locate"]);
  } finally { await facade.close(); }
});
