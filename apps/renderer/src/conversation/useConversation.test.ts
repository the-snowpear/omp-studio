import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ConversationTranscriptReadPage, SessionId, StudioClient, WorkspaceId } from "@omp-studio/client-contract";
import type { ConversationOpenResult, RuntimeEpoch } from "@omp-studio/studio-protocol";
import { acquireProjectReads, bindProjectReads } from "../conversationWorkspace/projectReads";
import { activeConversationEngineCount, type ConversationSnapshot } from "./conversationEngine";
import type { ConversationClient } from "./conversationHost";
import { resetConversation, type HydrateStatus } from "./conversationViewModel";
import { retainConversationWhileRemounting, useConversation } from "./useConversation";

const sessionA = "session-a" as SessionId;
const sessionB = "session-b" as SessionId;

function snapshot(sessionId: SessionId | undefined, rows: ConversationSnapshot["rows"], hydrateStatus: HydrateStatus = rows.length === 0 ? "idle" : "ready"): ConversationSnapshot {
  return {
    state: resetConversation(1, sessionId === undefined ? null : { sessionId }, hydrateStatus),
    rows,
    demo: false,
    loadingOlder: false,
    identityKey: sessionId ?? "",
  };
}

describe("retainConversationWhileRemounting", () => {
  it("keeps the previous transcript while the remounted engine is still empty for the same session", () => {
    const previous = snapshot(sessionA, [{ type: "compacting" }]);
    const remounting = snapshot(undefined, [], "loading");
    expect(retainConversationWhileRemounting(remounting, previous, sessionA)).toBe(previous);
  });

  it("does not paint another session's transcript over an empty remount", () => {
    const previous = snapshot(sessionA, [{ type: "compacting" }]);
    const remounting = snapshot(undefined, []);
    expect(retainConversationWhileRemounting(remounting, previous, sessionB)).toBe(remounting);
  });

  it("lets a hydrated current snapshot replace the hold", () => {
    const previous = snapshot(sessionA, [{ type: "compacting" }]);
    const current = snapshot(sessionA, [{ type: "compaction", item: {
      kind: "compaction",
      itemId: "cp-1",
      parentId: null,
      createdAt: "t",
      summary: "Summarized.",
      shortSummary: "Done",
    } }]);
    expect(retainConversationWhileRemounting(current, previous, sessionA)).toBe(current);
  });

  it.each(["ready", "error", "unavailable"] as const)("releases the previous transcript when an empty remount reaches %s", (hydrateStatus) => {
    const previous = snapshot(sessionA, [{ type: "compacting" }]);
    const current = snapshot(sessionA, [], hydrateStatus);
    expect(retainConversationWhileRemounting(current, previous, sessionA)).toBe(current);
  });
});

describe("useConversation hold lifecycle (W03)", () => {
  afterEach(() => cleanup());

  const epoch = 1 as RuntimeEpoch;
  function opened(sessionId: SessionId, text: string): ConversationOpenResult {
    return {
      target: { kind: "session", sessionId, conversationSessionId: sessionId },
      page: { runtimeEpoch: epoch, sessionId, branchLeafId: null, items: [{ kind: "message", itemId: `${sessionId}-user`, parentId: null, createdAt: "now", role: "user", content: [{ type: "text", text }] }], headCursor: "head" as never, hasMoreBefore: false },
      live: { status: "complete", watermark: 0, events: [] },
    };
  }
  /** Resolves conversation.open only when told to, so the remount window is observable. */
  function gatedClient(): { client: ConversationClient; release: () => void } {
    let pending: Array<(value: ConversationOpenResult) => void> = [];
    let target: SessionId = sessionA;
    const client: ConversationClient = {
      query: vi.fn((name: string, input: unknown) => {
        target = (input as { target: { sessionId: SessionId } }).target.sessionId;
        if (name !== "conversation.open") throw new Error(name);
        return new Promise<ConversationOpenResult>((done) => { pending.push(done); });
      }) as never,
      subscribe: () => () => {},
    };
    return { client, release: () => { const batch = pending; pending = []; for (const done of batch) done(opened(target, `hello ${target}`)); } };
  }

  it("keeps the current transcript readable when fetching earlier messages fails and allows a retry", async () => {
    const result = opened(sessionA, "current answer");
    const query = vi.fn()
      .mockResolvedValueOnce({ ...result, page: { ...result.page, hasMoreBefore: true, olderCursor: "older" } })
      .mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValueOnce({ ...result.page, items: [] });
    const client: ConversationClient = { query, subscribe: () => () => {} };
    const hook = renderHook(() => useConversation({ preview: false, client, identity: { sessionId: sessionA, runtimeEpoch: epoch }, canRead: true, runtimeConnected: true }));
    await vi.waitFor(() => expect(hook.result.current.state.hydrateStatus).toBe("ready"));
    await act(async () => hook.result.current.loadOlder());
    expect(hook.result.current.state).toMatchObject({ hydrateStatus: "ready", hasMoreBefore: true, error: { message: "Offline" } });
    expect(hook.result.current.rows[0]).toMatchObject({ text: "current answer" });
    await act(async () => hook.result.current.loadOlder());
    expect(hook.result.current.state.error).toBeUndefined();
    expect(hook.result.current.state.hasMoreBefore).toBe(false);
  });

  it("reloads the same conversation after SSH recovery without remounting its engine", async () => {
    const { client, release } = gatedClient();
    const hook = renderHook(({ syncRevision }) => useConversation({ preview: false, client, identity: { sessionId: sessionA, runtimeEpoch: epoch }, canRead: true, runtimeConnected: true, syncRevision }), { initialProps: { syncRevision: 1 } });
    release();
    await vi.waitFor(() => expect(hook.result.current.state.hydrateStatus).toBe("ready"));
    const original = hook.result.current.engine;
    hook.rerender({ syncRevision: 2 });
    expect(hook.result.current.engine).toBe(original);
    expect(client.query).toHaveBeenCalledTimes(2);
    release();
    await vi.waitFor(() => expect(hook.result.current.state.hydrateStatus).toBe("ready"));
    expect(hook.result.current.rows[0]).toMatchObject({ type: "user", text: `hello ${sessionA}` });
  });

  it("keeps the same-session transcript across an engine remount, drops it on session switch and on unmount", async () => {
    const { client, release } = gatedClient();
    const base = activeConversationEngineCount();
    const hook = renderHook((input: { sessionId: SessionId; transcriptRevision: string }) =>
      useConversation({ preview: false, client, identity: { sessionId: input.sessionId, runtimeEpoch: epoch, transcriptRevision: input.transcriptRevision as never }, canRead: true, runtimeConnected: true }),
    { initialProps: { sessionId: sessionA, transcriptRevision: "r1" } });
    release();
    await vi.waitFor(() => expect(hook.result.current.state.hydrateStatus).toBe("ready"));
    expect(hook.result.current.rows).toHaveLength(1);
    const firstEngine = hook.result.current.engine;

    // Same session, new transcript revision: engine rebuilt, first snapshot empty → hold paints the old rows.
    hook.rerender({ sessionId: sessionA, transcriptRevision: "r2" });
    expect(hook.result.current.engine).not.toBe(firstEngine);
    expect(hook.result.current.engine.getSnapshot().state.hydrateStatus).toBe("loading");
    // The hold paints the previous (ready) snapshot while the new engine is still empty.
    expect(hook.result.current.rows).toHaveLength(1);
    expect(hook.result.current.rows[0]).toMatchObject({ type: "user", text: `hello ${sessionA}` });
    // The disposed engine no longer holds those rows itself; only the hook's hold does.
    expect(firstEngine.getSnapshot().rows).toEqual([]);
    release();
    await vi.waitFor(() => expect(hook.result.current.state.hydrateStatus).toBe("ready"));

    // Different session: the hold must not be painted and must be released.
    hook.rerender({ sessionId: sessionB, transcriptRevision: "r1" });
    expect(hook.result.current.rows).toHaveLength(0);
    expect(hook.result.current.state.hydrateStatus).toBe("loading");
    release();
    await vi.waitFor(() => expect(hook.result.current.state.hydrateStatus).toBe("ready"));
    expect(hook.result.current.rows[0]).toMatchObject({ type: "user", text: `hello ${sessionB}` });

    const lastEngine = hook.result.current.engine;
    hook.unmount();
    expect(lastEngine.getSnapshot().rows).toEqual([]);
    expect(activeConversationEngineCount()).toBe(base);
  });

  it("starts archive revalidation before yielding to prepare a large cached page", async () => {
    const page: ConversationTranscriptReadPage = {
      sessionId: sessionA, transcriptRevision: "rev", branchLeafId: null, headCursor: "head" as never, hasMoreBefore: false,
      items: Array.from({ length: 80 }, (_, i) => ({ kind: "message", itemId: String(i), parentId: null, createdAt: "now", role: "user", content: [] })),
    };
    const gate = Promise.withResolvers<void>();
    const yieldTask = vi.fn(() => gate.promise);
    vi.stubGlobal("scheduler", { yield: yieldTask });
    const project = acquireProjectReads({ subscribe: () => () => {} } as unknown as StudioClient, "ws" as WorkspaceId);
    const cached = project.reads.savePage(page);
    const query = vi.fn(async () => cached);
    const client: ConversationClient = { query: query as never, subscribe: () => () => {} };
    bindProjectReads(client, project.reads);
    const hook = renderHook(() => useConversation({ preview: false, client, identity: { sessionId: sessionA }, canRead: true, runtimeConnected: false }));
    try {
      expect(yieldTask).toHaveBeenCalled();
      expect(hook.result.current.rows).toHaveLength(0);
      expect(query).toHaveBeenCalledTimes(1);
      gate.resolve();
      await vi.waitFor(() => expect(hook.result.current.state.hydrateStatus).toBe("ready"));
      expect(hook.result.current.rows).toHaveLength(80);
    } finally {
      gate.resolve();
      hook.unmount();
      project.release();
      vi.unstubAllGlobals();
    }
  });

  it("paints cached archive pages synchronously even while Runtime is connected and does not rebuild archive engines on runtimeConnected flips", async () => {
    const readGate = Promise.withResolvers<ConversationTranscriptReadPage>();
    const cachedPage: ConversationTranscriptReadPage = {
      sessionId: sessionA,
      transcriptRevision: "rev-1",
      branchLeafId: null,
      items: [{ kind: "message", itemId: `${sessionA}-cached`, parentId: null, createdAt: "now", role: "user", content: [{ type: "text", text: "from display cache" }] }],
      headCursor: "head" as never,
      hasMoreBefore: false,
    };
    const client: ConversationClient = {
      query: vi.fn(() => readGate.promise) as never,
      subscribe: () => () => {},
    };
    const target = { subscribe: () => () => {} } as unknown as StudioClient;
    const project = acquireProjectReads(target, "ws" as WorkspaceId);
    project.reads.savePage(cachedPage);
    bindProjectReads(client as unknown as StudioClient, project.reads);

    const hook = renderHook(({ runtimeConnected }) =>
      useConversation({ preview: false, client, identity: { sessionId: sessionA }, canRead: true, runtimeConnected }),
    { initialProps: { runtimeConnected: false } });

    expect(hook.result.current.rows).toHaveLength(1);
    expect(hook.result.current.rows[0]).toMatchObject({ type: "user", text: "from display cache" });
    const firstEngine = hook.result.current.engine;

    hook.rerender({ runtimeConnected: true });
    expect(hook.result.current.engine).toBe(firstEngine);
    expect(hook.result.current.rows[0]).toMatchObject({ type: "user", text: "from display cache" });

    readGate.resolve(cachedPage);
    await vi.waitFor(() => expect(hook.result.current.state.hydrateStatus).toBe("ready"));
    hook.unmount();
    project.release();
  });
});
