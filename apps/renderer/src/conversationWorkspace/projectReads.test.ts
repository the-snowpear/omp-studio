import { afterEach, expect, it, vi } from "vitest";
import { contractFixtures } from "@omp-studio/testkit";
import type { ClientEvent, ConversationTranscriptReadPage, SessionId, StudioClient, WorkspaceId } from "@omp-studio/client-contract";
import { onAuthorityReset, acquireProjectReads, bindProjectReads, DisplayCache, getConnectionCached, invalidateProjectHistoryReads, prefetchConversationPage, readConnectionCached, secondaryRead, WARM_SESSION_BUDGET } from "./projectReads";

afterEach(() => vi.useRealTimers());

it("shares display DTOs across temporary clients while isolating workspace, session, locale, target and authority", async () => {
  vi.useFakeTimers();
  const root = { subscribe: () => () => {} } as unknown as StudioClient;
  const a = acquireProjectReads(root, "one" as WorkspaceId), b = acquireProjectReads(root, "two" as WorkspaceId);
  const other = acquireProjectReads({ subscribe: () => () => {} } as unknown as StudioClient, "one" as WorkspaceId);
  const first = {} as StudioClient, replacement = {} as StudioClient, secondProject = {} as StudioClient, otherTarget = {} as StudioClient;
  bindProjectReads(first, a.reads); bindProjectReads(replacement, a.reads); bindProjectReads(secondProject, b.reads); bindProjectReads(otherTarget, other.reads);
  const scope = { sessionId: "session", locale: "zh" }, load = vi.fn(async () => ({ title: "display" }));
  try {
    const original = await readConnectionCached(first, "session.titles.inspect", scope, load);
    expect(await readConnectionCached(replacement, "session.titles.inspect", scope, load)).toBe(original);
    expect(load).toHaveBeenCalledOnce();
    expect(getConnectionCached(secondProject, "session.titles.inspect", scope)).toBeUndefined();
    expect(getConnectionCached(otherTarget, "session.titles.inspect", scope)).toBeUndefined();
    expect(getConnectionCached(replacement, "session.titles.inspect", { ...scope, sessionId: "other" })).toBeUndefined();
    expect(getConnectionCached(replacement, "session.titles.inspect", { ...scope, locale: "en" })).toBeUndefined();
    a.reads.observe({ kind: "runtime.changed", authorityEpoch: 1 } as ClientEvent);
    const stale = Promise.withResolvers<object>();
    const pending = readConnectionCached(first, "session.agents.list", scope, () => stale.promise);
    a.reads.observe({ kind: "runtime.changed", authorityEpoch: 2 } as ClientEvent);
    stale.resolve({ title: "old authority" }); await pending;
    expect(getConnectionCached(first, "session.agents.list", scope)).toBeUndefined();
    expect(getConnectionCached(first, "session.titles.inspect", scope)).toBeUndefined();
  } finally { a.release(); b.release(); other.release(); await vi.runAllTimersAsync(); }
});

it("releases content identities once per restored authority, including a same-epoch reconnect", async () => {
  vi.useFakeTimers();
  let publish!: (state: unknown) => void;
  const connection = { phase: "bootstrapped", resyncRequired: false, authorityEpoch: 2 };
  const root = { subscribe: () => () => {}, getState: () => ({ connection }),
    onState: (listener: typeof publish) => { publish = listener; return () => {}; } } as unknown as StudioClient;
  const first = acquireProjectReads(root, "one" as WorkspaceId), child = {} as StudioClient;
  bindProjectReads(child, first.reads);
  const listener = vi.fn();
  const off = onAuthorityReset(child, listener);
  publish({ connection: { ...connection, resyncRequired: true } });
  publish({ connection });
  publish({ connection: { ...connection, authorityEpoch: 3 } });
  first.reads.observe({ kind: "runtime.changed", authorityEpoch: 3 } as ClientEvent);
  expect(listener.mock.calls.map(([row]) => [row.reason, row.authorityEpoch])).toEqual([["reconnected", 2], ["epoch", 3]]);
  off(); first.release();
  await vi.runAllTimersAsync();
});

it("pointer prefetch skips cached or foreground work, cancels queued work and discards late results", async () => {
  vi.useFakeTimers();
  const fixture = contractFixtures.queryResponses["session.transcript.readPage"];
  if (!fixture.ok) throw new Error("fixture");
  const pending = Promise.withResolvers<object>();
  const query = vi.fn(() => pending.promise);
  const root = { subscribe: () => () => {}, openContext: async () => ({ query, close: async () => {}, subscribe: () => () => {} }) } as unknown as StudioClient;
  const workspace = "workspace" as WorkspaceId, session = fixture.result.sessionId;
  const shared = acquireProjectReads(root, workspace);
  const cancelled = new AbortController();
  prefetchConversationPage(root, workspace, session, cancelled.signal); cancelled.abort();
  await vi.advanceTimersByTimeAsync(1); expect(query).not.toHaveBeenCalled();
  shared.reads.owner.foreground++;
  prefetchConversationPage(root, workspace, session, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(1); expect(query).not.toHaveBeenCalled();
  shared.reads.owner.foreground--;
  const late = new AbortController();
  prefetchConversationPage(root, workspace, session, late.signal);
  await vi.advanceTimersByTimeAsync(1); expect(query).toHaveBeenCalledOnce();
  late.abort(); pending.resolve({ status: "ready", page: fixture.result });
  await vi.advanceTimersByTimeAsync(1); expect(shared.reads.page(session)).toBeUndefined();
  const cached = shared.reads.savePage(fixture.result);
  prefetchConversationPage(root, workspace, session, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(1); expect(query).toHaveBeenCalledOnce(); expect(shared.reads.page(session)).toBe(cached);
  shared.release(); await vi.runAllTimersAsync();
});

it("a configuration write prevents an older read from replacing the new settings", async () => {
  vi.useFakeTimers();
  let resolveOld!: (value: object) => void;
  const query = vi.fn().mockReturnValueOnce(new Promise<object>(resolve => { resolveOld = resolve; })).mockResolvedValue({ version: "new" });
  const target = { subscribe: () => () => {}, openContext: async () => ({ query, close: async () => {}, subscribe: () => () => {} }) } as unknown as StudioClient;
  const handle = acquireProjectReads(target, "workspace" as WorkspaceId);
  const old = handle.reads.read("skills.get", {});
  await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(1));
  handle.reads.observe({ kind: "command.receipt", authorityEpoch: 1, receipt: { status: "completed", commandName: "skills.setEnabled" } } as ClientEvent);
  const fresh = handle.reads.read("skills.get", {});
  await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(2));
  resolveOld({ version: "old" });
  await old; expect(await fresh).toEqual({ version: "new" });
  expect(await handle.reads.read("skills.get", {})).toEqual({ version: "new" });
  handle.release(); await vi.runAllTimersAsync();
});

it("a late context opening cannot subscribe or replace a reopened project's connection", async () => {
  vi.useFakeTimers();
  let finishOld!: (client: StudioClient) => void;
  const old = { query: vi.fn(), close: vi.fn(async () => {}), subscribe: vi.fn(() => () => {}) };
  const current = { query: vi.fn(async () => ({})), close: vi.fn(async () => {}), subscribe: vi.fn(() => () => {}) };
  const openContext = vi.fn().mockReturnValueOnce(new Promise<StudioClient>(resolve => { finishOld = resolve; })).mockResolvedValue(current);
  const target = { subscribe: () => () => {}, openContext } as unknown as StudioClient;
  const first = acquireProjectReads(target, "workspace" as WorkspaceId);
  const pending = first.reads.read("skills.get", {});
  const rejected = expect(pending).rejects.toThrow("closed while opening");
  first.release(); await vi.advanceTimersByTimeAsync(30_001);
  const second = acquireProjectReads(target, "workspace" as WorkspaceId);
  await second.reads.read("projects.list", {});
  finishOld(old as unknown as StudioClient); await rejected;
  await second.reads.read("history.list", {});
  expect(openContext).toHaveBeenCalledTimes(2);
  expect(old.close).toHaveBeenCalledTimes(1); expect(old.subscribe).not.toHaveBeenCalled(); expect(old.query).not.toHaveBeenCalled();
  expect(current.subscribe).toHaveBeenCalledTimes(1);
  second.release(); await vi.runAllTimersAsync(); expect(current.close).toHaveBeenCalledTimes(1);
});

it("reopening a conversation reuses project data and releases the project context after grace", async () => {
  vi.useFakeTimers();
  const query = vi.fn(async () => ({ entries: [] })), close = vi.fn(async () => {});
  const target = { subscribe: () => () => {}, openContext: vi.fn(async () => ({ query, close, subscribe: () => () => {} })) } as unknown as StudioClient;
  const a = acquireProjectReads(target, "workspace" as WorkspaceId);
  await Promise.all([a.reads.read("skills.get", {}), a.reads.read("skills.get", {})]);
  a.release();
  await vi.advanceTimersByTimeAsync(500);
  const b = acquireProjectReads(target, "workspace" as WorkspaceId);
  await b.reads.read("skills.get", {});
  expect(query).toHaveBeenCalledTimes(1); expect(target.openContext).toHaveBeenCalledTimes(1);
  b.release(); await vi.advanceTimersByTimeAsync(30_000);
  expect(close).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(300_001);
});

it("page data is scoped to target, workspace, session and revision; equal rows keep identity", () => {
  vi.useFakeTimers();
  const target = { subscribe: () => () => {} } as unknown as StudioClient;
  const a = acquireProjectReads(target, "one" as WorkspaceId), b = acquireProjectReads(target, "two" as WorkspaceId);
  const fixture = contractFixtures.queryResponses["session.transcript.readPage"];
  if (!fixture.ok) throw new Error("fixture");
  const page = { ...fixture.result, sessionId: "session" as SessionId } as ConversationTranscriptReadPage;
  const first = a.reads.savePage(page);
  const next = a.reads.savePage({ ...structuredClone(page), transcriptRevision: "new" });
  expect(next.items[0]).toBe(first.items[0]);
  expect(b.reads.page(page.sessionId)).toBeUndefined();
  expect(a.reads.page(page.sessionId, "old")).toBeUndefined();
  expect(a.reads.page(page.sessionId, "new")).toBe(next);
  a.reads.observe({ kind: "command.receipt", authorityEpoch: 1, receipt: { status: "completed", commandName: "session.titles.inspect" } } as ClientEvent);
  expect(a.reads.page(page.sessionId, "new")).toBe(next);
  a.release(); b.release(); vi.runAllTimers();
});

it("display cache evicts by bytes and age without retaining a mounted owner", () => {
  vi.useFakeTimers();
  const cache = new DisplayCache<string>(4, 40, 30);
  cache.set("a", "1234567890", 1000); cache.set("b", "1234567890", 1000);
  expect(cache.get("a")).toBeUndefined(); expect(cache.bytes).toBeLessThanOrEqual(40);
  cache.set("large", "x".repeat(100), 1000); expect(cache.get("large")).toBeUndefined();
  vi.advanceTimersByTime(1001); expect(cache.bytes).toBe(0);
});

it("a prompt receipt evicts only the written session and preserves other warm pages", () => {
  vi.useFakeTimers();
  const target = { subscribe: () => () => {} } as unknown as StudioClient;
  const current = acquireProjectReads(target, "one" as WorkspaceId);
  const otherProject = acquireProjectReads(target, "two" as WorkspaceId);
  const fixture = contractFixtures.queryResponses["session.transcript.readPage"];
  if (!fixture.ok) throw new Error("fixture");
  const a = "session-a" as SessionId, b = "session-b" as SessionId;
  const written = current.reads.savePage({ ...fixture.result, sessionId: a });
  const warm = current.reads.savePage({ ...fixture.result, sessionId: b });
  const separate = otherProject.reads.savePage({ ...fixture.result, sessionId: b });

  current.reads.observe({ kind: "command.receipt", authorityEpoch: 1, receipt: {
    status: "completed", commandName: "core.prompt", result: { sessionId: a },
  } } as ClientEvent);
  expect(current.reads.page(a)).toBeUndefined();
  expect(current.reads.page(b)).toBe(warm);
  expect(otherProject.reads.page(b)).toBe(separate);

  current.reads.savePage(written);
  current.reads.observe({ kind: "command.receipt", authorityEpoch: 1, receipt: {
    status: "completed", commandName: "session.archive", result: {},
  } } as ClientEvent, a);
  expect(current.reads.page(a)).toBeUndefined();
  expect(current.reads.page(b)).toBe(warm);

  current.reads.observe({ kind: "resync.required", authorityEpoch: 1 } as ClientEvent);
  expect(current.reads.page(b)).toBeUndefined();
  expect(otherProject.reads.page(b)).toBeUndefined();
  current.release(); otherProject.release(); vi.runAllTimers();
});

it("keeps an in-flight archive warm through sidebar refreshes and discards it after a transcript write", async () => {
  vi.useFakeTimers();
  const fixture = contractFixtures.queryResponses["session.transcript.readPage"];
  if (!fixture.ok) throw new Error("fixture");
  const shared = acquireProjectReads({ subscribe: () => () => {} } as unknown as StudioClient, "workspace" as WorkspaceId);
  const { sessionId } = fixture.result;
  for (const write of [false, true]) {
    const response = Promise.withResolvers<typeof fixture.result>();
    const page = shared.reads.readFirstPage(sessionId, () => response.promise);
    shared.reads.invalidate("history.list");
    shared.reads.invalidate("git.");
    if (write) shared.reads.invalidatePage(sessionId);
    response.resolve(fixture.result);
    const received = await page;
    expect(shared.reads.page(sessionId)).toBe(write ? undefined : received);
  }
  shared.release(); vi.runAllTimers();
});

it("idle warming reads up to WARM_SESSION_BUDGET recent pages and is cancelled on project release", async () => {
  vi.useFakeTimers();
  const archive = contractFixtures.queryResponses["session.transcript.readPage"];
  if (!archive.ok) throw new Error("fixture");
  const query = vi.fn(async (name: string, input: { sessionId?: SessionId }) => {
    if (name === "history.list") return { entries: ["current", "one", "two", "three", "four", "five", "six", "seven"].map(sessionId => ({ sessionId })), total: 8 };
    if (name === "session.transcript.prefetch") return { status: "ready", page: { ...archive.result, sessionId: input.sessionId } };
    return {};
  });
  const target = { subscribe: () => () => {}, openContext: async () => ({ query, subscribe: () => () => {}, close: async () => {} }) } as unknown as StudioClient;
  const handle = acquireProjectReads(target, "workspace" as WorkspaceId);
  handle.reads.warm("current" as SessionId);
  await vi.advanceTimersByTimeAsync(1999); expect(query).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2);
  expect(WARM_SESSION_BUDGET).toBe(5);
  expect(query.mock.calls.filter(call => call[0] === "session.transcript.prefetch").map(call => call[1].sessionId)).toEqual(["one", "two", "three", "four", "five"]);
  query.mockClear(); handle.reads.warm("current" as SessionId); handle.release();
  await vi.advanceTimersByTimeAsync(2001); expect(query).not.toHaveBeenCalled();
  await vi.runAllTimersAsync();
});

it("keeps secondary history warm until a matching indexed change and preserves unrelated in-flight reads", async () => {
  vi.useFakeTimers();
  const delayed = Promise.withResolvers<{ entries: []; total: number }>();
  const query = vi.fn(async (_name: string, input: { workspaceId: string }) =>
    input.workspaceId === "other" ? delayed.promise : { entries: [], total: 0 });
  const target = {
    currentBootstrap: () => ({ historyDirectory: true }),
    subscribe: () => () => {},
    openContext: async () => ({ query, subscribe: () => () => {}, close: async () => {} }),
  } as unknown as StudioClient;
  const workspaceId = "project" as WorkspaceId, other = "other" as WorkspaceId;
  const a = acquireProjectReads(target, workspaceId), b = acquireProjectReads(target, other);
  const read = () => a.reads.read("history.list", { workspaceId });
  const { authorityEpoch, stateVersion, cursor, occurredAt } = contractFixtures.events[0]!;
  const base = { authorityEpoch, stateVersion, cursor, occurredAt };
  await read();
  a.reads.observe({ ...base, kind: "snapshot", snapshot: { ...contractFixtures.bootstrap.snapshot!, sessionTitle: "Updated" } });
  await read();
  expect(query).toHaveBeenCalledOnce();
  const pending = b.reads.read("history.list", { workspaceId: other });
  a.reads.observe({ ...base, kind: "history.changed", change: { workspaceId, globalRevision: 2, reason: "title" } });
  delayed.resolve({ entries: [], total: 0 });
  await pending;
  await b.reads.read("history.list", { workspaceId: other });
  expect(query).toHaveBeenCalledTimes(2);
  await read();
  expect(query).toHaveBeenCalledTimes(3);
  a.release(); b.release();
  await vi.runAllTimersAsync();
});

it("invalidates cached history.list immediately on mid-turn snapshot title updates and explicit forced refreshes", async () => {
  vi.useFakeTimers();
  let currentTitle: string | undefined;
  const query = vi.fn(async (name: string) => {
    if (name === "history.list") {
      return {
        entries: [{ sessionId: "session-live", ...(currentTitle ? { title: currentTitle } : {}) }],
        total: 1,
      };
    }
    return {};
  });
  const target = {
    subscribe: () => () => {},
    openContext: async () => ({ query, subscribe: () => () => {}, close: async () => {} }),
  } as unknown as StudioClient;
  const workspaceId = "workspace-live" as WorkspaceId;
  const handle = acquireProjectReads(target, workspaceId);
  const viewClient = { query, subscribe: () => () => {} } as unknown as StudioClient;
  bindProjectReads(viewClient, handle.reads);

  const initial = await handle.reads.read("history.list", { workspaceId, limit: 6, status: "active" });
  expect(initial.entries[0]?.title).toBeUndefined();
  expect(query).toHaveBeenCalledTimes(1);

  // Within the 3s TTL, an unchanged state stays cached.
  await handle.reads.read("history.list", { workspaceId, limit: 6, status: "active" });
  expect(query).toHaveBeenCalledTimes(1);

  // Mid-turn snapshot carrying a generated sessionTitle invalidates history.list before core.prompt completes.
  currentTitle = "审查对话标题链路";
  handle.reads.observe({
    kind: "snapshot",
    authorityEpoch: "auth-1",
    snapshot: { sessionId: "session-live", sessionTitle: currentTitle, sessionTitleSource: "auto", isStreaming: true },
  } as unknown as ClientEvent);

  const afterSnapshot = await handle.reads.read("history.list", { workspaceId, limit: 6, status: "active" });
  expect(afterSnapshot.entries[0]?.title).toBe("审查对话标题链路");
  expect(query).toHaveBeenCalledTimes(2);

  // Explicit forced refresh invalidates ProjectReads even before another event arrives.
  currentTitle = "手动重命名后的标题";
  invalidateProjectHistoryReads(viewClient, workspaceId);
  const afterForce = await handle.reads.read("history.list", { workspaceId, limit: 6, status: "active" });
  expect(afterForce.entries[0]?.title).toBe("手动重命名后的标题");
  expect(query).toHaveBeenCalledTimes(3);

  handle.release();
  await vi.runAllTimersAsync();
});

it("hands a preloaded model list to the first frame, revalidates on return and drops it on write", async () => {
  vi.useFakeTimers();
  const root = { subscribe: () => () => {} } as unknown as StudioClient;
  const shared = acquireProjectReads(root, "project" as WorkspaceId);
  const query = vi.fn().mockResolvedValueOnce({ contentHash: "first" }).mockResolvedValue({ contentHash: "second" });
  const client = { query } as unknown as StudioClient;
  bindProjectReads(client, shared.reads);
  const read = () => secondaryRead(client, "models.get", { sessionId: "s", locale: "zh" }, {});
  try {
    read().preload();
    await vi.advanceTimersByTimeAsync(1);
    expect(read().peek()?.contentHash).toBe("first");
    await read().refresh();
    expect(query).toHaveBeenCalledTimes(1);
    const pending = read().refresh();
    expect(read().peek()?.contentHash).toBe("first");
    await pending;
    expect(read().peek()?.contentHash).toBe("second");
    shared.reads.observe({ kind: "command.receipt", authorityEpoch: 1, receipt: { status: "completed", commandName: "models.yml.write" } } as ClientEvent);
    expect(read().peek()).toBeUndefined();
  } finally { shared.release(); await vi.runAllTimersAsync(); }
});
