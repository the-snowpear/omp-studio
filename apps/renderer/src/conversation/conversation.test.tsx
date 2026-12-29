import { describe, expect, it, vi } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { ConversationItemView } from "./ConversationItemView";
import { ConversationReplayNotice } from "./ConversationReplayNotice";
import { createMemoryThumbStore } from "./userMessageThumbs";
import { collectRendererResources } from "../rendererResources";
import type { ConversationOpenResult, RuntimeEpoch, SessionId } from "@omp-studio/studio-protocol";
import type { ConversationClient } from "./conversationHost";
import { activeConversationEngineCount, createConversationEngine } from "./conversationEngine";

const sessionId = "session" as SessionId;
const epoch = 1 as RuntimeEpoch;
const page = { runtimeEpoch: epoch, sessionId, branchLeafId: null, items: [{ kind: "message", itemId: "user", parentId: null, createdAt: "now", role: "user", content: [{ type: "text", text: "hello" }] }] as const, headCursor: "head" as never, hasMoreBefore: false };
const opened: ConversationOpenResult = { target: { kind: "session", sessionId, conversationSessionId: sessionId }, page, live: { status: "complete", watermark: 0, events: [] } };

function client(query: ConversationClient["query"]): ConversationClient {
  return { query, subscribe: () => () => {} };
}

describe("createConversationEngine", () => {
  it("hydrates from conversation.open and reloads the same target", async () => {
    const query = vi.fn(async () => opened) as unknown as ConversationClient["query"];
    const engine = createConversationEngine({ preview: false, client: client(query), identity: { sessionId, runtimeEpoch: epoch }, canRead: true, runtimeConnected: true, previewItems: [] });
    engine.start(); await vi.waitFor(() => expect(engine.getSnapshot().state.hydrateStatus).toBe("ready"));
    expect(engine.getSnapshot().rows[0]).toMatchObject({ type: "user", text: "hello" });
    await engine.reload(); expect(query).toHaveBeenCalledTimes(2); engine.dispose();
  });

  it.each([true, false])("reloads a rewritten row instead of retrying an expired structural cursor (live=%s)", async live => {
    const contentCursor = { itemId: "user", blockIndex: 1, version: "before" };
    const partial = { ...page, items: [{ ...page.items[0], contentCursor }] };
    const query = vi.fn().mockResolvedValueOnce(live ? { ...opened, page: partial } : partial)
      .mockRejectedValueOnce({ code: "CURSOR_STALE", message: "updated" })
      .mockResolvedValueOnce(live ? opened : page);
    const engine = createConversationEngine({ preview: false, client: client(query), identity: { sessionId, runtimeEpoch: epoch },
      canRead: true, runtimeConnected: live, previewItems: [] });
    try {
      engine.start();
      await vi.waitFor(() => expect(engine.getSnapshot().rows[0]?.contentCursor).toEqual(contentCursor));
      const signal = new AbortController().signal;
      await engine.loadContent(contentCursor, signal);
      expect(query.mock.calls[1]).toEqual([live ? "session.transcript.read" : "session.transcript.readPage",
        live ? { contentCursor } : { sessionId, contentCursor }, signal]);
      expect(engine.getSnapshot().rows[0]?.contentCursor).toBeUndefined();
      expect(engine.getSnapshot().rows).toHaveLength(1);
      expect(query).toHaveBeenCalledTimes(3);
    } finally { engine.dispose(); }
  });

  it.each(["page", "error"])("ignores a pre-rewind open %s after the branch reload completes", async kind => {
    let resolveOld!: (page: ConversationOpenResult) => void;
    let rejectOld!: (error: unknown) => void;
    const root = { ...opened, page: { ...page, items: [], rootBranchNav: { total: 1, latestLeafId: "user" } } };
    const query = vi.fn().mockImplementationOnce(() => new Promise<ConversationOpenResult>((resolve, reject) => { resolveOld = resolve; rejectOld = reject; })).mockResolvedValue(root);
    const engine = createConversationEngine({ preview: false, client: client(query as ConversationClient["query"]), identity: { sessionId, runtimeEpoch: epoch }, canRead: true, runtimeConnected: true, previewItems: [] });
    engine.start(); await engine.reload();
    if (kind === "page") resolveOld(opened); else rejectOld({ code: "CURSOR_STALE", message: "old branch" });
    await Promise.resolve(); await Promise.resolve();
    expect(engine.getSnapshot().state.hydrateStatus).toBe("ready"); expect(engine.getSnapshot().rows).toEqual([]);
    expect(engine.getSnapshot().state.rootBranchNav).toEqual({ total: 1, latestLeafId: "user" });
    expect(query).toHaveBeenCalledTimes(2); engine.dispose();
  });

  it("applies live events received while a large page yields, and cancels work on reload or disposal", async () => {
    const large = { ...opened, page: { ...page, items: Array.from({ length: 100 }, (_, i) => ({ ...page.items[0], itemId: String(i) })) } };
    let resume!: () => void;
    const yieldTask = vi.fn(() => new Promise<void>(resolve => { resume = resolve; }));
    vi.stubGlobal("scheduler", { yield: yieldTask });
    let listener: ((event: never) => void) | undefined;
    let next = large;
    const source: ConversationClient = {
      query: vi.fn(async () => next) as unknown as ConversationClient["query"],
      subscribe: (_scope, fn) => { listener = fn as (event: never) => void; return () => {}; },
    };
    const engine = createConversationEngine({ preview: false, client: source, identity: { sessionId, runtimeEpoch: epoch }, canRead: true, runtimeConnected: true, previewItems: [] });
    try {
      engine.start();
      await vi.waitFor(() => expect(yieldTask).toHaveBeenCalledTimes(1));
      expect(engine.getSnapshot().rows).toHaveLength(0);
      listener?.({ kind: "conversation.changed", sessionId, streamSeq: 1, update: {
        kind: "conversation.message.completed", sessionId, turnId: "turn", messageId: "tail", item: { ...page.items[0], itemId: "tail" },
      } } as never);
      yieldTask.mockImplementation(() => Promise.resolve());
      resume();
      await vi.waitFor(() => expect(engine.getSnapshot().state.items.at(-1)?.itemId).toBe("tail"));
      expect(engine.getSnapshot().rows).toHaveLength(101);

      yieldTask.mockImplementation(() => new Promise<void>(resolve => { resume = resolve; }));
      const beforeReload = yieldTask.mock.calls.length;
      const stale = engine.reload();
      await vi.waitFor(() => expect(yieldTask.mock.calls.length).toBeGreaterThan(beforeReload));
      next = { ...large, page: { ...page, items: [{ ...page.items[0], itemId: "replacement" }] } };
      await engine.reload();
      resume();
      await stale;
      expect(engine.getSnapshot().state.items.map(item => item.itemId)).toEqual(["replacement"]);

      next = large;
      const beforeDispose = yieldTask.mock.calls.length;
      const pending = engine.reload();
      await vi.waitFor(() => expect(yieldTask.mock.calls.length).toBeGreaterThan(beforeDispose));
      engine.dispose();
      resume();
      await pending;
      expect(engine.getSnapshot().rows).toEqual([]);
    } finally {
      engine.dispose();
      vi.unstubAllGlobals();
    }
  });

  it("falls back to the archive when live open is unavailable", async () => {
    const queryMock = vi.fn(async (name: string) => { if (name === "conversation.open") throw { code: "UNAVAILABLE", message: "offline" }; return { sessionId, transcriptRevision: "r", branchLeafId: null, items: page.items, headCursor: "archive-head", hasMoreBefore: false }; });
    const engine = createConversationEngine({ preview: false, client: client(queryMock as unknown as ConversationClient["query"]), identity: { sessionId, runtimeEpoch: epoch }, canRead: true, runtimeConnected: true, previewItems: [] });
    engine.start(); await vi.waitFor(() => expect(engine.getSnapshot().state.hydrateStatus).toBe("ready"));
    expect(queryMock.mock.calls.map((call: readonly unknown[]) => call[0])).toEqual(["conversation.open", "session.transcript.readPage"]); engine.dispose();
  });

  it("ignores an async hydrate result after dispose", async () => {
    let resolve!: (value: ConversationOpenResult) => void;
    const query = vi.fn(() => new Promise<ConversationOpenResult>((done) => { resolve = done; })) as unknown as ConversationClient["query"];
    const engine = createConversationEngine({ preview: false, client: client(query), identity: { sessionId, runtimeEpoch: epoch }, canRead: true, runtimeConnected: true, previewItems: [] });
    let notifications = 0; engine.subscribe(() => { notifications += 1; }); engine.start(); const before = notifications; engine.dispose(); resolve(opened); await Promise.resolve();
    expect(notifications).toBe(before);
  });

  it("defers archive/live I/O while a resident session is being activated", async () => {
    const query = vi.fn(async () => opened) as unknown as ConversationClient["query"];
    const engine = createConversationEngine({
      preview: false,
      client: client(query),
      identity: { sessionId },
      canRead: true,
      runtimeConnected: true,
      deferHydrate: true,
      previewItems: [],
    });
    engine.start();
    await Promise.resolve();
    expect(query).not.toHaveBeenCalled();
    engine.dispose();
  });

  it("reopens the target when the target-local stream sequence has a gap", async () => {
    let listener: ((event: never) => void) | undefined;
    const query = vi.fn(async () => ({ ...opened, live: { status: "complete" as const, watermark: 1, events: [] } })) as unknown as ConversationClient["query"];
    const source: ConversationClient = {
      query,
      subscribe: (_scope, next) => { listener = next as (event: never) => void; return () => {}; },
    };
    const engine = createConversationEngine({ preview: false, client: source, identity: { sessionId, runtimeEpoch: epoch }, canRead: true, runtimeConnected: true, previewItems: [] });
    engine.start();
    await vi.waitFor(() => expect(engine.getSnapshot().state.hydrateStatus).toBe("ready"));
    listener?.({
      kind: "conversation.changed",
      cursor: "2",
      authorityId: "authority",
      runtimeEpoch: epoch,
      stateVersion: 1,
      occurredAt: "now",
      sessionId,
      streamSeq: 3,
      eventSeq: 3,
      update: { kind: "conversation.turn.completed", sessionId, turnId: "turn" },
    } as never);
    await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(2));
    engine.dispose();
  });

  it("can paginate again after a stale cursor reloads the conversation", async () => {
    let olderReads = 0;
    const paged = { ...opened, page: { ...page, olderCursor: "older" as never, hasMoreBefore: true } };
    const query = vi.fn(async (name: string) => {
      if (name === "conversation.open") return paged;
      if (++olderReads === 1) throw { code: "RESYNC_REQUIRED", message: "cursor expired" };
      return { ...page, items: [{ kind: "message", itemId: "earlier", parentId: null, createdAt: "then", role: "user", content: [{ type: "text", text: "earlier" }] }] };
    });
    const engine = createConversationEngine({ preview: false, client: client(query as unknown as ConversationClient["query"]), identity: { sessionId, runtimeEpoch: epoch }, canRead: true, runtimeConnected: true, previewItems: [] });
    try {
      engine.start();
      await vi.waitFor(() => expect(engine.getSnapshot().state.hydrateStatus).toBe("ready"));
      await engine.loadOlder();
      expect(engine.getSnapshot().loadingOlder).toBe(false);
      expect(engine.getMetadataSnapshot().loadingOlder).toBe(false);
      expect(query.mock.calls.filter(([name]) => name === "conversation.open")).toHaveLength(2);
      await engine.loadOlder();
      expect(olderReads).toBe(2);
      expect(engine.getSnapshot().rows.map(row => row.type === "user" ? row.text : "")).toContain("earlier");
    } finally { engine.dispose(); }
  });

  it("does not let an older failed page interrupt pagination after a reload", async () => {
    let rejectOld!: (cause: unknown) => void;
    let resolveNew!: (value: unknown) => void;
    let reads = 0;
    const query = vi.fn(async (name: string) => {
      if (name === "conversation.open") return { ...opened, page: { ...page, olderCursor: "older" as never, hasMoreBefore: true } };
      if (++reads === 1) return new Promise((_resolve, reject) => { rejectOld = reject; });
      return new Promise(resolve => { resolveNew = resolve; });
    });
    const engine = createConversationEngine({ preview: false, client: client(query as unknown as ConversationClient["query"]), identity: { sessionId, runtimeEpoch: epoch }, canRead: true, runtimeConnected: true, previewItems: [] });
    try {
      engine.start();
      await vi.waitFor(() => expect(engine.getSnapshot().state.hydrateStatus).toBe("ready"));
      const oldPage = engine.loadOlder();
      await engine.reload();
      const newPage = engine.loadOlder();
      rejectOld({ code: "RESYNC_REQUIRED", message: "old cursor" });
      await oldPage;
      expect(engine.getSnapshot().loadingOlder).toBe(true);
      expect(query.mock.calls.filter(([name]) => name === "conversation.open")).toHaveLength(2);
      resolveNew(page);
      await newPage;
      expect(engine.getSnapshot().loadingOlder).toBe(false);
    } finally { engine.dispose(); }
  });

  it.each(["live", "open"])("keeps image previews when %s replaces the pending bubble and the engine reopens", async mode => {
    const image = { type: "image", mimeType: "image/png", data: "aW1hZ2U=" } as const;
    const doc = { nodes: [{ type: "chip", chip: { id: "paste", kind: "image", label: "图1", image } }] } as const;
    const item = { ...page.items[0], clientSubmissionId: "send", richText: [{ type: "image", n: 1, ref: 7 }, " Runtime text"] } as const;
    const thumbStore = createMemoryThumbStore();
    let receive!: (event: never) => void;
    let visible = mode === "open";
    const source: ConversationClient = {
      query: vi.fn(async () => ({ ...opened, page: { ...page, items: visible ? [item] : [] } })) as unknown as ConversationClient["query"],
      subscribe: (_scope, listener) => { receive = listener as (event: never) => void; return () => {}; },
    };
    const input = { preview: false, client: source, identity: { sessionId, runtimeEpoch: epoch }, canRead: true, runtimeConnected: true, previewItems: [], thumbStore };
    let engine = createConversationEngine(input);
    engine.trackPending({ requestId: "send", text: "[图1]", draft: "[图1]", status: "pending", sessionId, doc });
    const bubble = () => <ConversationItemView row={engine.getSnapshot().rows[0]!} sessionId={sessionId} />;
    const view = render(bubble());
    const preview = () => view.container.querySelector(".ev-thumbs img")?.getAttribute("src");
    try {
      expect(preview()).toBe(`data:image/png;base64,${image.data}`);
      engine.start();
      await vi.waitFor(() => expect(engine.getSnapshot().state.hydrateStatus).toBe("ready"));
      if (!visible) {
        visible = true;
        receive({ kind: "conversation.changed", sessionId, streamSeq: 1, update: {
          kind: "conversation.message.completed", sessionId, turnId: "turn", messageId: item.itemId, item,
        } } as never);
      }
      await vi.waitFor(() => expect(engine.getSnapshot().state.pendingUsers).toEqual([]));
      view.rerender(bubble());
      expect(view.container.textContent).toContain("Runtime text");
      expect(preview()).toBe(`data:image/png;base64,${image.data}`);
      engine.dispose();
      // A remount can paint the saved row before its IndexedDB read finishes.
      // Hold that read forever to verify the first render, not a later repair.
      thumbStore.load = () => new Promise(() => {});
      engine = createConversationEngine(input);
      engine.start();
      await vi.waitFor(() => expect(engine.getSnapshot().state.hydrateStatus).toBe("ready"));
      expect(engine.getSnapshot().rows[0]).toMatchObject({ thumbs: [{ image }] });
      expect(engine.getSnapshot().state.restoringThumbs?.has(item.itemId)).toBe(false);
      view.rerender(bubble());
      expect(preview()).toBe(`data:image/png;base64,${image.data}`);
    } finally { view.unmount(); engine.dispose(); }
  });

  it.each(["hit", "miss", "error"])("reserves non-interactive history thumbnails until the cache returns (%s)", async result => {
    const items = [
      { ...page.items[0], richText: [{ type: "image", n: 1 }, { type: "image", n: 2 }] },
      { ...page.items[0], itemId: "legacy", content: [{ type: "text", text: "[Img1]" }] },
      { ...page.items[0], itemId: "text" },
    ] as const;
    const thumbStore = createMemoryThumbStore();
    const image = { type: "image", mimeType: "image/png", data: "cGlj" } as const;
    const first = { label: "图1", image };
    let finish!: () => void;
    const waiting = new Promise<void>(resolve => { finish = resolve; });
    thumbStore.load = async () => {
      await waiting;
      if (result === "error") throw new Error("cache unavailable");
      if (result === "miss") return {};
      return { user: [first, { label: "图2", image }], legacy: [first] };
    };
    const query = vi.fn(async () => ({ ...opened, page: { ...page, items } })) as unknown as ConversationClient["query"];
    const engine = createConversationEngine({ preview: false, client: client(query), identity: { sessionId, runtimeEpoch: epoch }, canRead: true, runtimeConnected: true, previewItems: [], thumbStore });
    const bubbles = () => <>{engine.getSnapshot().rows.map((row, index) => <ConversationItemView key={index} row={row} sessionId={sessionId} />)}</>;
    const view = render(bubbles());
    try {
      engine.start();
      await vi.waitFor(() => expect(engine.getSnapshot().state.hydrateStatus).toBe("ready"));
      view.rerender(bubbles());
      const slots = [...view.container.querySelectorAll(".ev-thumbs .cm-thumb")];
      expect(slots).toHaveLength(3);
      expect(view.container.querySelector(".ev-thumbs button")).toBeNull();
      expect(view.container.querySelector('[data-item-id="text"] .ev-thumbs')).toBeNull();
      finish();
      await vi.waitFor(() => {
        view.rerender(bubbles());
        expect(view.container.querySelector(".ev-thumbs[aria-busy]")).toBeNull();
      });
      if (result === "hit") {
        for (const slot of slots) expect(slot.isConnected && slot.querySelector("button img")).toBeTruthy();
      } else {
        expect(view.container.querySelector(".ev-thumbs")).toBeNull();
      }
    } finally { view.unmount(); engine.dispose(); }
  });

  it("does not miss an in-flight preview on reopen or resurrect it after deletion", async () => {
    const store = createMemoryThumbStore();
    const thumb = { label: "图1", image: { type: "image", mimeType: "image/png", data: "cGlj" } } as const;
    const first = store.save(sessionId, "first", [thumb], "submission-1");
    expect(store.recent?.(sessionId, "first", "submission-1")).toEqual([thumb]);
    expect(store.recent?.(sessionId, "first", "other-window")).toBeUndefined();
    expect(store.recent?.("another-session", "first", "submission-1")).toBeUndefined();
    expect(await store.load(sessionId, ["first"])).toEqual({ first: [thumb] });
    await first;
    const next = store.save(sessionId, "next", [thumb], "submission-2");
    await store.dropSession(sessionId);
    await next;
    expect(store.recent?.(sessionId, "first", "submission-1")).toBeUndefined();
    expect(store.recent?.(sessionId, "next", "submission-2")).toBeUndefined();
    expect(await store.load(sessionId, ["first", "next"])).toEqual({});
  });

  it("reads thumbnails only for loaded user messages and restores earlier thumbnails on pagination", async () => {
    const load = vi.fn(async (_sessionId: string, _itemIds: readonly string[]) => ({}));
    const thumbStore = { load, save: vi.fn(async () => []), dropSession: vi.fn(async () => undefined), copySession: vi.fn(async () => undefined) };
    const query = vi.fn(async (name: string) => name === "conversation.open"
      ? { ...opened, page: { ...page, olderCursor: "older" as never, hasMoreBefore: true } }
      : { ...page, items: [{ kind: "message", itemId: "earlier", parentId: null, createdAt: "then", role: "user", content: [{ type: "text", text: "earlier" }] }] });
    const engine = createConversationEngine({ preview: false, client: client(query as unknown as ConversationClient["query"]), identity: { sessionId, runtimeEpoch: epoch }, canRead: true, runtimeConnected: true, previewItems: [], thumbStore });
    try {
      engine.start();
      await vi.waitFor(() => expect(load).toHaveBeenCalledWith(sessionId, ["user"]));
      await engine.loadOlder();
      expect(load).toHaveBeenLastCalledWith(sessionId, ["earlier", "user"]);
    } finally { engine.dispose(); }
  });
});

describe("createConversationEngine dispose (W03)", () => {
  it("replaces its published snapshots so a retained engine cannot keep the transcript alive", async () => {
    const query = vi.fn(async () => opened) as unknown as ConversationClient["query"];
    const engine = createConversationEngine({ preview: false, client: client(query), identity: { sessionId, runtimeEpoch: epoch }, canRead: true, runtimeConnected: true, previewItems: [] });
    engine.start(); await vi.waitFor(() => expect(engine.getSnapshot().state.hydrateStatus).toBe("ready"));
    const before = engine.getSnapshot();
    expect(before.rows).toHaveLength(1);
    expect(engine.getMetadataSnapshot().state.items).toHaveLength(1);
    const generation = before.state.generation;
    engine.dispose();
    // The pre-dispose snapshot object the caller kept is theirs; the engine itself no longer references it.
    const after = engine.getSnapshot();
    expect(after).not.toBe(before);
    expect(after.rows).toEqual([]);
    expect(after.state.items).toEqual([]);
    expect(after.state.pendingUsers).toEqual([]);
    expect(engine.getMetadataSnapshot().rows).toEqual([]);
    expect(engine.getMetadataSnapshot().state.items).toEqual([]);
    expect(after.state.identity).toEqual({ sessionId, runtimeEpoch: epoch });
    expect(after.state.generation).toBe(generation);
    expect(after.identityKey).toBe(before.identityKey);
    expect(engine.getDiagnostics()).toMatchObject({ disposed: 1, rows: 0, listeners: 0, metadataListeners: 0, openBufferEvents: 0, openBufferBytes: 0 });
  });

  it("is idempotent and decrements the active-engine count exactly once", () => {
    const base = activeConversationEngineCount();
    const before = collectRendererResources();
    const engine = createConversationEngine({ preview: false, client: null, identity: { sessionId }, canRead: true, runtimeConnected: false, previewItems: [] });
    expect(collectRendererResources()).toEqual(before);
    expect(activeConversationEngineCount()).toBe(base);
    engine.start();
    expect(activeConversationEngineCount()).toBe(base + 1);
    engine.dispose(); engine.dispose(); engine.dispose();
    expect(collectRendererResources()).toEqual(before);
    expect(activeConversationEngineCount()).toBe(base);
    expect(engine.getSnapshot().rows).toEqual([]);
  });

  it("does not broadcast the blanking to subscribers and refuses new subscriptions afterwards", async () => {
    const query = vi.fn(async () => opened) as unknown as ConversationClient["query"];
    const engine = createConversationEngine({ preview: false, client: client(query), identity: { sessionId, runtimeEpoch: epoch }, canRead: true, runtimeConnected: true, previewItems: [] });
    let hot = 0; let meta = 0;
    engine.subscribe(() => { hot += 1; }); engine.subscribeMetadata(() => { meta += 1; });
    engine.start(); await vi.waitFor(() => expect(engine.getSnapshot().state.hydrateStatus).toBe("ready"));
    const hotBefore = hot; const metaBefore = meta;
    engine.dispose();
    expect(hot).toBe(hotBefore); expect(meta).toBe(metaBefore);
    let late = 0;
    const off = engine.subscribe(() => { late += 1; }); off();
    engine.subscribeMetadata(() => { late += 1; });
    expect(engine.getDiagnostics().listeners).toBe(0);
    expect(late).toBe(0);
  });

  it("drops a loadOlder page and a thumbnail read that resolve after dispose", async () => {
    let resolveOlder!: (value: unknown) => void;
    let resolveThumbs!: (value: Record<string, never>) => void;
    const query = vi.fn(async (name: string) => {
      if (name === "conversation.open") return { ...opened, page: { ...page, olderCursor: "older" } };
      return new Promise((done) => { resolveOlder = done; });
    }) as unknown as ConversationClient["query"];
    const thumbStore = { load: vi.fn(() => new Promise<Record<string, never>>((done) => { resolveThumbs = done; })), save: vi.fn(async () => []), dropSession: vi.fn(async () => undefined), copySession: vi.fn(async () => undefined) };
    const engine = createConversationEngine({ preview: false, client: client(query), identity: { sessionId, runtimeEpoch: epoch }, canRead: true, runtimeConnected: true, previewItems: [], thumbStore });
    engine.start(); await vi.waitFor(() => expect(engine.getSnapshot().state.hydrateStatus).toBe("ready"));
    const older = engine.loadOlder();
    await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(2));
    expect(engine.getSnapshot().loadingOlder).toBe(true);
    engine.dispose();
    expect(engine.getSnapshot().loadingOlder).toBe(false);
    resolveOlder({ ...page, items: [{ kind: "message", itemId: "earlier", parentId: null, createdAt: "then", role: "user", content: [{ type: "text", text: "old" }] }], headCursor: "head2" });
    resolveThumbs({});
    await older; await Promise.resolve(); await Promise.resolve();
    expect(engine.getSnapshot().rows).toEqual([]);
    expect(engine.getSnapshot().state.items).toEqual([]);
    expect(engine.getSnapshot().loadingOlder).toBe(false);
  });

  it("does not let a reload issued after dispose repopulate the snapshot", async () => {
    const query = vi.fn(async () => opened) as unknown as ConversationClient["query"];
    const engine = createConversationEngine({ preview: false, client: client(query), identity: { sessionId, runtimeEpoch: epoch }, canRead: true, runtimeConnected: true, previewItems: [] });
    engine.start(); await vi.waitFor(() => expect(engine.getSnapshot().state.hydrateStatus).toBe("ready"));
    engine.dispose();
    await engine.reload();
    expect(engine.getSnapshot().rows).toEqual([]);
    expect(engine.getSnapshot().state.hydrateStatus).not.toBe("ready");
  });
});

describe("createConversationEngine replay overflow recovery (#142)", () => {
  it("keeps persisted history ready, allows loadOlder, receives live increments, and auto-resyncs once on turn end", async () => {
    let listener: ((event: never) => void) | undefined;
    let openCalls = 0;
    const paged = { ...page, olderCursor: "older" as never, hasMoreBefore: true };
    const query = vi.fn(async (name: string) => {
      if (name === "conversation.open") {
        openCalls += 1;
        return openCalls === 1
          ? {
              target: { kind: "session", sessionId, conversationSessionId: sessionId },
              page: paged,
              live: { status: "resyncRequired", watermark: 10, events: [], reason: "live conversation replay exceeded the Host byte or event limit; reopen the conversation" },
            }
          : {
              target: { kind: "session", sessionId, conversationSessionId: sessionId },
              page: { ...paged, items: [...paged.items, { kind: "message", itemId: "reply", parentId: "user", createdAt: "later", role: "assistant", content: [{ type: "text", text: "final persisted reply" }] }] },
              live: { status: "complete", watermark: 12, events: [] },
            };
      }
      if (name === "session.transcript.read") {
        return { ...page, items: [{ kind: "message", itemId: "earlier", parentId: null, createdAt: "earlier", role: "user", content: [{ type: "text", text: "earlier message" }] }], hasMoreBefore: false };
      }
      throw new Error(name);
    }) as unknown as ConversationClient["query"];
    const source: ConversationClient = { query, subscribe: (_scope, fn) => { listener = fn as (event: never) => void; return () => {}; } };
    const engine = createConversationEngine({ preview: false, client: source, identity: { sessionId, runtimeEpoch: epoch }, canRead: true, runtimeConnected: true, previewItems: [] });
    try {
      engine.start();
      await vi.waitFor(() => expect(engine.getSnapshot().state.hydrateStatus).toBe("ready"));
      expect(engine.getSnapshot().state.resyncRequired).toBe(false);
      expect(engine.getSnapshot().state.replayState).toMatchObject({ mode: "limited", reason: "replay-limit" });
      expect(engine.getSnapshot().rows).toHaveLength(1);

      // Pagination must work immediately while replay is limited.
      await engine.loadOlder();
      expect(engine.getSnapshot().rows.map(r => r.type === "user" ? r.text : "")).toEqual(["earlier message", "hello"]);

      // Incremental live events after watermark still apply.
      listener?.({
        kind: "conversation.changed", sessionId, streamSeq: 11, eventSeq: 11,
        update: { kind: "conversation.message.started", sessionId, turnId: "t1", messageId: "reply", role: "assistant", createdAt: "later" },
      } as never);
      listener?.({
        kind: "conversation.changed", sessionId, streamSeq: 12, eventSeq: 12,
        update: { kind: "conversation.turn.completed", sessionId, turnId: "t1" },
      } as never);

      // Turn completion triggers one automatic persisted resync and clears replayState.
      await vi.waitFor(() => expect(openCalls).toBe(2));
      await vi.waitFor(() => expect(engine.getSnapshot().state.replayState).toBeUndefined());
      expect(engine.getSnapshot().state.hydrateStatus).toBe("ready");
      expect(engine.getSnapshot().rows.at(-1)).toMatchObject({ type: "assistant" });
    } finally {
      engine.dispose();
    }
  });

  it("stops in resync-failed without looping when Host keeps returning resyncRequired, and supports viewSavedHistory", async () => {
    const query = vi.fn(async (name: string, input: { cursor?: string }) => {
      if (name === "conversation.open") {
        return {
          target: { kind: "session", sessionId, conversationSessionId: sessionId },
          page: { ...page, olderCursor: "older" as never, hasMoreBefore: true },
          live: { status: "resyncRequired", watermark: 5, events: [], reason: "live conversation replay exceeded the Host byte or event limit; reopen the conversation" },
        };
      }
      if (name === "session.transcript.readPage") {
        return input.cursor
          ? { sessionId, transcriptRevision: "r", branchLeafId: null, items: [{ kind: "message", itemId: "arch-old", parentId: null, createdAt: "t0", role: "user", content: [{ type: "text", text: "archive earlier" }] }], headCursor: "ah", hasMoreBefore: false }
          : { sessionId, transcriptRevision: "r", branchLeafId: null, items: page.items, olderCursor: "arch-cursor", headCursor: "ah", hasMoreBefore: true };
      }
      throw new Error(name);
    }) as unknown as ConversationClient["query"];
    const engine = createConversationEngine({ preview: false, client: client(query), identity: { sessionId, runtimeEpoch: epoch }, canRead: true, runtimeConnected: true, previewItems: [] });
    try {
      engine.start();
      await vi.waitFor(() => expect(engine.getSnapshot().state.hydrateStatus).toBe("ready"));
      await engine.reload();
      expect(engine.getSnapshot().state.hydrateStatus).toBe("ready");
      expect(engine.getSnapshot().state.replayState).toMatchObject({ mode: "resync-failed", reason: "replay-limit" });

      await engine.viewSavedHistory();
      expect(engine.getSnapshot().state.hydrateStatus).toBe("ready");
      expect(engine.getSnapshot().state.replayState).toMatchObject({ mode: "saved-history" });
      await engine.loadOlder();
      expect(engine.getSnapshot().rows.map(r => r.type === "user" ? r.text : "")).toEqual(["archive earlier", "hello"]);
    } finally {
      engine.dispose();
    }
  });

  it("renders localized replay recovery controls across zh -> en -> zh and protects in-flight reconnect", () => {
    const onResync = vi.fn();
    const onViewSavedHistory = vi.fn();
    const onReconnectSession = vi.fn();
    const notice = (lang: "zh" | "en", blocked?: string) => (
      <I18nProvider forcedLanguage={lang}>
        <ConversationReplayNotice
          replayState={{ mode: "resync-failed", reason: "replay-limit" }}
          hydrateStatus="ready"
          onResync={onResync}
          onViewSavedHistory={onViewSavedHistory}
          onReconnectSession={onReconnectSession}
          reconnectSessionDisabledReason={blocked}
        />
      </I18nProvider>
    );
    const view = render(notice("zh", "当前会话有在途任务或待确认操作，暂不允许强制重连，以免中止任务。"));
    try {
      expect(view.container.textContent).toContain("自动重新同步实时会话失败");
      expect(view.getByRole("button", { name: "查看已保存历史" })).toBeTruthy();
      const reconnectZh = view.getByRole("button", { name: "仅重连此会话" }) as HTMLButtonElement;
      expect(reconnectZh.disabled).toBe(true);

      view.rerender(notice("en"));
      expect(view.container.textContent).toContain("Automatic live resync failed");
      const reconnectEn = view.getByRole("button", { name: "Reconnect this session only" }) as HTMLButtonElement;
      expect(reconnectEn.disabled).toBe(false);
      fireEvent.click(reconnectEn);
      expect(onReconnectSession).toHaveBeenCalledTimes(1);

      view.rerender(notice("zh"));
      fireEvent.click(view.getByRole("button", { name: "查看已保存历史" }));
      expect(onViewSavedHistory).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });
});
