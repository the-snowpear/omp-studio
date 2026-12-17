import assert from "node:assert/strict";
import { test } from "node:test";

import type { ClientEvent, PublicAuthorityIdentity, RuntimeInstallState, SessionId, StateVersion, WorkspaceId } from "@omp-studio/client-contract";
import { StudioHostClientFacade, createDefaultHostDiagnosticsFactory } from "../src/index.js";
import type { CatalogChangeEvent, HostBackend } from "@omp-studio/studio-host";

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

test("new Host exposes historyDirectory capability, directoryIndex/directoryDetails queries, and per-subscriber history.changed opt-in", async () => {
  let emitCatalogChange: ((change: CatalogChangeEvent) => void) | undefined;
  let emitResidents: ((model: import("@omp-studio/client-contract").ResidentsReadModel) => void) | undefined;
  const facade = new StudioHostClientFacade({
    authority: {
      authorityId: "auth-dir" as PublicAuthorityIdentity["authorityId"],
      authorityEpoch: 9 as PublicAuthorityIdentity["authorityEpoch"],
    },
    platform: "win32",
    arch: "x64",
    backend: {} as HostBackend,
    capabilityManifest: () => undefined,
    commandManifest: () => undefined,
    residents: {
      list: () => ({ residents: [], generatedAt: "2026-08-23T00:00:00.000Z" }),
      onChanged: (listener) => { emitResidents = listener; return () => { emitResidents = undefined; }; },
    },
    catalog: {
      list: async () => [],
      onChanged: (listener) => { emitCatalogChange = listener; return () => { emitCatalogChange = undefined; }; },
      directoryIndex: async (input) => ({
        workspaceRevision: 3,
        detailsRevision: 2,
        entries: [
          {
            sessionId: "sess-a",
            title: "Hello directory",
            status: input.status ?? "active",
            pinned: true,
            startedAt: "2026-08-23T00:00:00.000Z",
            lastActiveAt: "2026-08-23T01:00:00.000Z",
            localBranchCount: 2,
          },
        ],
        extraEntries: [],
        totalSessions: 1,
      }),
      directoryDetails: async (input) => ({
        detailsRevision: 2,
        rows: input.sessionIds.map((id) => ({
          sessionId: id,
          branches: [
            { branchId: "leaf-1", leafId: "leaf-1", depth: 1, firstPrompt: "Branch 1", lastActiveAt: "2026-08-23T01:00:00.000Z", isActive: true },
            { branchId: "leaf-2", leafId: "leaf-2", depth: 1, firstPrompt: "Branch 2", lastActiveAt: "2026-08-23T00:30:00.000Z", isActive: false },
          ],
        })),
      }),
    },
    diagnostics: createDefaultHostDiagnosticsFactory(),
    install: async (): Promise<RuntimeInstallState> => ({ status: "installed", signature: "unknown" }),
  });

  try {
    // 1) New Client <-> New Host capability + queries.
    const boot = await facade.bootstrap();
    assert.equal(boot.historyDirectory, true);

    const idx = await facade.query({
      queryName: "history.directoryIndex",
      input: { workspaceId: "ws-1" as WorkspaceId, status: "active" },
    });
    assert.ok(idx.ok);
    assert.equal(idx.result.authorityId, "auth-dir");
    assert.equal(idx.result.authorityEpoch, 9);
    assert.equal(idx.result.workspaceRevision, 3);
    assert.equal(idx.result.detailsRevision, 2);
    assert.equal(idx.result.entries[0]!.localBranchCount, 2);
    assert.ok(idx.result.entries[0]!.historyId.startsWith("hist-"));
    assert.ok(idx.result.entries[0]!.threadId.startsWith("thread-"));

    const details = await facade.query({
      queryName: "history.directoryDetails",
      input: { workspaceId: "ws-1" as WorkspaceId, sessionIds: ["sess-a" as SessionId] },
    });
    assert.ok(details.ok);
    assert.equal(details.result.detailsRevision, 2);
    assert.equal(details.result.rows[0]!.branches.length, 2);
    assert.equal(details.result.rows[0]!.branches[0]!.sessionId, "sess-a");

    // 2) Single-point input validation rejects invalid inputs.
    const tooManyDetails = await facade.query({
      queryName: "history.directoryDetails",
      input: {
        workspaceId: "ws-1" as WorkspaceId,
        sessionIds: Array.from({ length: 17 }, (_, i) => `s-${i}` as SessionId),
      },
    });
    assert.equal(tooManyDetails.ok, false);
    if (!tooManyDetails.ok) assert.equal(tooManyDetails.error.code, "INVALID_ARGUMENT");

    // 3) Logical connection-level opt-in: old subscriber receives same-cursor state.changed,
    //    new subscriber receives full history.changed, zero cursor gap!
    const oldEvents: ClientEvent[] = [];
    const newEvents: ClientEvent[] = [];
    const offOld = facade.subscribe({ scope: "all" }, (event) => oldEvents.push(event));
    const offNew = facade.subscribe({ scope: "all" }, (event) => newEvents.push(event), { acceptHistoryChanged: true });

    emitCatalogChange?.({
      globalRevision: 1,
      workspaceId: "ws-1",
      workspaceRevision: 4,
      detailsRevision: 2,
      sessionIds: ["sess-a"],
      reason: "title",
    });

    assert.equal(newEvents.length, 1);
    assert.equal(oldEvents.length, 1);
    assert.equal(newEvents[0]!.kind, "history.changed");
    assert.equal(oldEvents[0]!.kind, "state.changed");
    assert.equal(oldEvents[0]!.cursor, newEvents[0]!.cursor, "projected state.changed must occupy the exact same cursor");
    assert.equal(oldEvents[0]!.authorityEpoch, newEvents[0]!.authorityEpoch);
    assert.equal(oldEvents[0]!.stateVersion, 0 as StateVersion);

    // Unsubscribe the new client -> historySubscriberCount drops to 0 -> no more history.changed emitted!
    offNew();
    emitCatalogChange?.({
      globalRevision: 2,
      workspaceId: "ws-1",
      workspaceRevision: 5,
      detailsRevision: 2,
      sessionIds: ["sess-a"],
      reason: "updated",
    });
    assert.equal(oldEvents.length, 1, "when no subscriber opts in, catalog changes emit nothing");

    // Next real event advances cursor cleanly right after cursor 1 -> cursor 2!
    emitResidents?.({
      residents: [{
        sessionId: "sess-a" as SessionId,
        workspaceId: "ws-1" as WorkspaceId,
        phase: "running",
        pendingMessages: 0,
        lastActivityAt: "2026-08-23T01:01:00.000Z",
      }],
      generatedAt: "2026-08-23T01:01:00.000Z",
    });
    assert.equal(oldEvents.length, 2);
    assert.equal(oldEvents[1]!.kind, "residents.changed");
    assert.equal(Number(oldEvents[1]!.cursor), Number(oldEvents[0]!.cursor) + 1);
    offOld();
  } finally {
    await facade.close();
  }
});

test("legacy Host without directoryIndex omits historyDirectory and fails closed while keeping history.list intact", async () => {
  const facade = new StudioHostClientFacade({
    authority: {
      authorityId: "auth-legacy" as PublicAuthorityIdentity["authorityId"],
      authorityEpoch: 1 as PublicAuthorityIdentity["authorityEpoch"],
    },
    platform: "win32",
    arch: "x64",
    backend: {} as HostBackend,
    capabilityManifest: () => undefined,
    commandManifest: () => undefined,
    catalog: {
      list: async () => [
        { sessionId: "legacy-1", title: "Legacy row", modifiedAt: "2026-08-23T01:00:00.000Z", messageCount: 1, status: "active" },
      ],
    },
    diagnostics: createDefaultHostDiagnosticsFactory(),
    install: async (): Promise<RuntimeInstallState> => ({ status: "installed", signature: "unknown" }),
  });

  try {
    const boot = await facade.bootstrap();
    assert.equal(boot.historyDirectory, undefined);
    const dir = await facade.query({
      queryName: "history.directoryIndex",
      input: { workspaceId: "ws-1" as WorkspaceId },
    });
    assert.equal(dir.ok, false);
    if (!dir.ok) assert.equal(dir.error.code, "CAPABILITY_UNAVAILABLE");

    const list = await facade.query({ queryName: "history.list", input: {} });
    assert.ok(list.ok);
    assert.equal(list.result.entries[0]?.sessionId, "legacy-1");
  } finally {
    await facade.close();
  }
});
