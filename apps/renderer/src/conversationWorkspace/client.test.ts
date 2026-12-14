import { describe, expect, it, vi } from "vitest";
import { StudioClientImpl, MemoryClientTransport } from "@omp-studio/client";
import { contractFixtures } from "@omp-studio/testkit";
import type { StudioClient, TokenUsageReadModel } from "@omp-studio/client-contract";
import { createConversationClient, initializeConversationClient, resyncConversationClient } from "./client";
import { onAuthorityReset, acquireProjectReads, bindConnectionReads, bindProjectReads, conversationBodyReady, getCachedUsage, isProjectRead, readCachedUsage } from "./projectReads";
import { createConversationEngine } from "../conversation/conversationEngine";

function target() {
  return { bootstrap: vi.fn(async () => structuredClone(contractFixtures.bootstrap)), subscribe: vi.fn(() => () => {}), query: vi.fn(), command: vi.fn(), close: vi.fn(), transportLost: vi.fn() } as unknown as StudioClient & { bootstrap: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> };
}
describe("conversation resource lifetime", () => {
  it("retains the logical conversation across a pipe loss and releases opaque references before reading the replacement", async () => {
    let connected!: (ready: boolean) => void;
    let boot = structuredClone(contractFixtures.bootstrap);
    const bootstrap = vi.fn(() => boot);
    const transport = Object.assign(new MemoryClientTransport({ bootstrap }), {
      onConnectionChange(listener: typeof connected) { connected = listener; return () => {}; },
    });
    const target = new StudioClientImpl(transport);
    const client = createConversationClient(async () => ({ client: target, owned: true }));
    bindConnectionReads(client, target);
    const reset = vi.fn();
    const off = onAuthorityReset(client, reset);
    try {
      await initializeConversationClient(client);
      for (const reason of ["reconnected", "epoch"]) {
        connected(false);
        if (reason === "epoch") boot = { ...boot, conversationReconcile: true,
          authority: { ...boot.authority, authorityEpoch: (boot.authority.authorityEpoch + 1) as never },
          capabilityManifest: { ...boot.capabilityManifest, hash: "new-generation" as never } };
        connected(true);
        await vi.waitFor(() => expect(reset.mock.calls.at(-1)?.[0]?.reason).toBe(reason));
        expect((await initializeConversationClient(client)).authority).toEqual(boot.authority);
        expect(await client.query("capabilities.get", {})).toEqual(boot.capabilityManifest);
      }
      expect(bootstrap).toHaveBeenCalledTimes(3);
      expect(reset).toHaveBeenCalledTimes(2);
    } finally { off(); await client.close(); }
  });
  it("shares readonly manifests by project and hash while keeping live Runtime manifests private", async () => {
    vi.useFakeTimers();
    const root = target(), shared = acquireProjectReads(root, "workspace" as never);
    const clients: StudioClient[] = [];
    const make = (hash: string, live = false) => {
      const owned = target();
      const initial = structuredClone(contractFixtures.bootstrap);
      const { snapshot: _snapshot, ...readonly } = initial;
      owned.bootstrap.mockResolvedValue(live ? initial : { ...readonly, commandManifestHash: hash, capabilityManifest: { ...initial.capabilityManifest, hash } });
      vi.mocked(owned.query).mockImplementation(async name => name === "capabilities.get" ? { ...initial.capabilityManifest, hash } as never : { hash, commands: [] } as never);
      const client = createConversationClient(async () => ({ client: owned, owned: true, project: shared.reads }));
      clients.push(client);
      return { client, owned };
    };
    try {
      const a = make("same"), b = make("same"), changed = make("new"), live = make("same", true);
      for (const name of ["capabilities.get", "commands.getManifest"] as const) {
        const first = await a.client.query(name, {});
        expect(await b.client.query(name, {})).toBe(first);
        expect(await changed.client.query(name, {})).not.toBe(first);
        expect(await live.client.query(name, {})).not.toBe(first);
      }
      expect(b.owned.query).not.toHaveBeenCalled();
      expect(changed.owned.query).toHaveBeenCalledTimes(2);
      expect(live.owned.query).toHaveBeenCalledTimes(2);
    } finally { await Promise.all(clients.map(client => client.close())); shared.release(); await vi.runAllTimersAsync(); vi.useRealTimers(); }
  });
  it("reads the known archive concurrently with opening the view and keeps other sessions on their own context", async () => {
    vi.useFakeTimers();
    const root = target(), reader = target(), view = target();
    const page = contractFixtures.queryResponses["session.transcript.readPage"];
    if (!page.ok) throw new Error("fixture");
    Object.assign(root, { openContext: vi.fn(async () => reader) });
    vi.mocked(reader.query).mockResolvedValue(page.result as never);
    vi.mocked(view.query).mockResolvedValue(page.result as never);
    const opened = Promise.withResolvers<{ client: StudioClient; owned: boolean }>();
    const open = vi.fn(() => opened.promise);
    const client = createConversationClient(open, true, undefined, false, { target: root, workspaceId: "workspace" as never, sessionId: page.result.sessionId });
    try {
      const first = client.query("session.transcript.readPage", { sessionId: page.result.sessionId });
      await expect(first).resolves.toEqual(page.result);
      expect(open).toHaveBeenCalledOnce(); expect(reader.query).toHaveBeenCalledOnce();
      const other = client.query("session.transcript.readPage", { sessionId: "elsewhere" as never });
      await Promise.resolve();
      expect(reader.query).toHaveBeenCalledOnce(); expect(view.query).not.toHaveBeenCalled();
      opened.resolve({ client: view, owned: true });
      await other;
      expect(view.query).toHaveBeenCalledWith("session.transcript.readPage", { sessionId: "elsewhere" });
    } finally { opened.resolve({ client: view, owned: true }); await client.close(); await vi.runAllTimersAsync(); vi.useRealTimers(); }
  });

  it("does not replace the cached first page when continuing one message", async () => {
    vi.useFakeTimers();
    const root = target(), reader = target(), owned = target();
    const response = contractFixtures.queryResponses["session.transcript.readPage"];
    if (!response.ok) throw new Error("fixture");
    const page = response.result, { sessionId } = page;
    const workspaceId = "workspace" as never;
    Object.assign(root, { openContext: vi.fn(async () => reader) });
    const shared = acquireProjectReads(root, workspaceId);
    const client = createConversationClient(async () => ({ client: owned, owned: true }), true, undefined, false, { target: root, workspaceId, sessionId });
    try {
      const tail = { ...page, items: page.items.slice(-1) };
      vi.mocked(reader.query).mockResolvedValueOnce(page as never).mockResolvedValueOnce(tail as never);
      await client.query("session.transcript.readPage", { sessionId });
      const contentCursor = { itemId: page.items.at(-1)!.itemId, blockIndex: 12, version: "v1" };
      const signal = new AbortController().signal;
      const continuation = await client.query("session.transcript.readPage", { sessionId, contentCursor }, signal);
      expect(continuation.items).toEqual(tail.items);
      expect(reader.query).toHaveBeenLastCalledWith("session.transcript.readPage", { sessionId, contentCursor }, signal);
      expect(shared.reads.page(sessionId)?.items).toEqual(page.items);
    } finally { await client.close(); shared.release(); await vi.runAllTimersAsync(); vi.useRealTimers(); }
  });

  it("closing before either context opens cancels the late archive read and releases both clients", async () => {
    vi.useFakeTimers();
    const root = target(), reader = target(), view = target();
    const projectOpening = Promise.withResolvers<StudioClient>(), viewOpening = Promise.withResolvers<{ client: StudioClient; owned: boolean }>();
    Object.assign(root, { openContext: vi.fn(() => projectOpening.promise) });
    const client = createConversationClient(() => viewOpening.promise, true, undefined, false, { target: root, workspaceId: "workspace" as never, sessionId: "session" as never });
    const page = client.query("session.transcript.readPage", { sessionId: "session" as never });
    const rejected = expect(page).rejects.toThrow("closed");
    await client.close();
    projectOpening.resolve(reader); viewOpening.resolve({ client: view, owned: true });
    await rejected; await vi.runAllTimersAsync();
    expect(reader.query).not.toHaveBeenCalled();
    expect(reader.close).toHaveBeenCalledOnce(); expect(view.close).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it("holds native title inspections until the body is presented and cancels them on close", async () => {
    vi.useFakeTimers();
    const view = target();
    vi.mocked(view.command).mockResolvedValue({ requestId: "title" } as never);
    const client = createConversationClient(async () => ({ client: view, owned: true }), true);
    const title = client.command("session.titles.inspect", { sessionId: "session", targetSessionIds: ["session"] });
    await Promise.resolve(); expect(view.command).not.toHaveBeenCalled();
    conversationBodyReady(client); await vi.runAllTimersAsync(); await title;
    expect(view.command).toHaveBeenCalledOnce(); await client.close();
    const closed = createConversationClient(async () => ({ client: view, owned: false }), true);
    const abandoned = closed.command("session.titles.inspect", { sessionId: "session", targetSessionIds: ["session"] });
    const rejected = expect(abandoned).rejects.toThrow("closed");
    await closed.close(); await rejected;
    expect(view.command).toHaveBeenCalledOnce(); vi.useRealTimers();
  });
  it.each([false, true])("invalidates only the command target when a receipt precedes acknowledgement: %s", async early => {
    vi.useFakeTimers();
    const root = target(), owned = target();
    const shared = acquireProjectReads(root, "workspace" as never);
    const fixture = contractFixtures.queryResponses["session.transcript.readPage"];
    if (!fixture.ok) throw new Error("fixture");
    const sessionId = fixture.result.sessionId;
    const requestId = "archive-request";
    let emit!: Parameters<StudioClient["subscribe"]>[1];
    let commands = {};
    Object.assign(owned, { getState: () => ({ commands }) });
    vi.mocked(owned.subscribe).mockImplementation((_scope, listener) => { emit = listener; return () => {}; });
    owned.bootstrap.mockResolvedValue({ ...contractFixtures.bootstrap, selected: { sessionId, threadId: "thread" } });
    const receipt = { requestId, status: "completed", commandName: "session.archive", result: {} };
    const finish = () => {
      commands = { [requestId]: receipt };
      emit({ kind: "command.receipt", authorityEpoch: 1, receipt } as never);
    };
    vi.mocked(owned.command).mockImplementation(async () => {
      if (early) finish();
      return { requestId } as never;
    });
    const client = createConversationClient(async () => ({ client: owned, owned: true, project: shared.reads }), true);
    try {
      await client.bootstrap();
      shared.reads.savePage(fixture.result);
      const unrelated = shared.reads.savePage({ ...fixture.result, sessionId: "other" as never });
      await client.command("session.archive", { threadId: "thread" as never });
      if (!early) finish();
      expect(shared.reads.page(sessionId)).toBeUndefined();
      expect(shared.reads.page("other" as never)).toBe(unrelated);
    } finally {
      await client.close(); shared.release(); await vi.runAllTimersAsync(); vi.useRealTimers();
    }
  });

  it("shares connection usage before a project is selected or a draft context opens", async () => {
    vi.useFakeTimers();
    const root = target();
    const open = vi.fn(async () => ({ client: target(), owned: true }));
    const first = createConversationClient(open), second = createConversationClient(open);
    bindConnectionReads(first, root); bindConnectionReads(second, root);
    const usage: TokenUsageReadModel = { generatedAt: "cached", days: [], models: [], byModel: [], hours: [] };
    vi.mocked(root.query).mockResolvedValue(usage as never);
    try {
      await readCachedUsage(first, "en");
      expect(getCachedUsage(second, "en")).toBe(usage);
      expect(await readCachedUsage(second, "en")).toBe(usage);
      expect(root.query).toHaveBeenCalledTimes(1);
      expect(open).not.toHaveBeenCalled();
    } finally {
      await first.close(); await second.close(); await vi.runAllTimersAsync(); vi.useRealTimers();
    }
  });

  it("shares usage across projects on one connection, keeps stale data during refresh, and separates locales and targets", async () => {
    vi.useFakeTimers();
    const root = target(), first = target(), second = target(), other = target();
    const a = acquireProjectReads(root, "first" as never), b = acquireProjectReads(root, "second" as never);
    bindProjectReads(first, a.reads); bindProjectReads(second, b.reads);
    const usage: TokenUsageReadModel = { generatedAt: "initial", days: [], models: [], byModel: [], hours: [] };
    let finish!: (model: TokenUsageReadModel) => void;
    vi.mocked(root.query).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }) as never);
    try {
      expect(isProjectRead("usage.get")).toBe(false);
      const initial = readCachedUsage(first, "en");
      expect(readCachedUsage(second, "en")).toBe(initial);
      expect(root.query).toHaveBeenCalledTimes(1);
      finish(usage);
      expect(await initial).toBe(usage);
      expect(getCachedUsage(second, "en")).toBe(usage);
      expect(await readCachedUsage(second, "en")).toBe(usage);
      expect(root.query).toHaveBeenCalledTimes(1);
      expect(getCachedUsage(other, "en")).toBeUndefined();
      expect(getCachedUsage(first, "zh")).toBeUndefined();
      vi.mocked(root.query).mockResolvedValueOnce({ ...usage, unavailableReason: "中文用量提示" } as never);
      await readCachedUsage(first, "zh");
      expect(getCachedUsage(second, "en")).toBe(usage);
      expect(getCachedUsage(second, "zh")?.unavailableReason).toBe("中文用量提示");

      await vi.advanceTimersByTimeAsync(30_001);
      vi.mocked(root.query).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }) as never);
      const refresh = readCachedUsage(first, "en");
      expect(getCachedUsage(second, "en")).toBe(usage);
      expect(readCachedUsage(second, "en")).toBe(refresh);
      const next = { ...usage, generatedAt: "refreshed" };
      finish(next);
      await refresh;
      expect(getCachedUsage(first, "en")).toBe(next);
      expect(root.query).toHaveBeenCalledTimes(3);
    } finally {
      a.release(); b.release(); await vi.runAllTimersAsync(); vi.useRealTimers();
    }
  });

  it.each(["authority", "resync"] as const)("invalidates connection usage on %s and discards a late refresh", async reason => {
    vi.useFakeTimers();
    const root = target();
    let emit!: Parameters<StudioClient["subscribe"]>[1];
    vi.mocked(root.subscribe).mockImplementation((_scope, listener) => { emit = listener; return () => {}; });
    const shared = acquireProjectReads(root, "workspace" as never);
    const usage: TokenUsageReadModel = { generatedAt: "old", days: [], models: [], byModel: [], hours: [] };
    let finishOld!: (model: TokenUsageReadModel) => void;
    let finishCurrent!: (model: TokenUsageReadModel) => void;
    vi.mocked(root.query)
      .mockReturnValueOnce(new Promise(resolve => { finishOld = resolve; }) as never)
      .mockReturnValueOnce(new Promise(resolve => { finishCurrent = resolve; }) as never);
    try {
      emit({ kind: "runtime.changed", authorityEpoch: "first" } as never);
      const old = readCachedUsage(root, "en");
      emit({ kind: reason === "authority" ? "runtime.changed" : "resync.required", authorityEpoch: reason === "authority" ? "second" : "first" } as never);
      const current = readCachedUsage(root, "en");
      expect(root.query).toHaveBeenCalledTimes(2);
      finishOld(usage); await old;
      expect(getCachedUsage(root, "en")).toBeUndefined();
      const next = { ...usage, generatedAt: "current" };
      finishCurrent(next); await current;
      expect(getCachedUsage(root, "en")).toBe(next);
    } finally {
      shared.release(); await vi.runAllTimersAsync(); vi.useRealTimers();
    }
  });

  it("reads authorized models from each conversation while keeping skills shared by project", async () => {
    vi.useFakeTimers();
    const root = target(), project = target(), first = target(), second = target();
    const workspaceId = "shared-project" as import("@omp-studio/client-contract").WorkspaceId;
    Object.assign(root, { openContext: vi.fn(async () => project) });
    const fixture = contractFixtures.queryResponses["models.get"];
    if (!fixture.ok) throw new Error("fixture");
    const configured = { ...fixture.result, availableModels: [], availability: { status: "unverified", source: "none" } };
    const firstModels = { ...configured, availableModels: [{ id: "first-model", provider: "first-provider" }], availability: { status: "verified", source: "runtime", sessionId: "first-session" } };
    const secondModels = { ...configured, availableModels: [{ id: "second-model", provider: "second-provider" }], availability: { status: "verified", source: "runtime", sessionId: "second-session" } };
    const skills = { entries: [] };
    vi.mocked(project.query).mockImplementation(async name => (name === "models.get" ? configured : skills) as never);
    vi.mocked(first.query).mockResolvedValue(firstModels as never);
    vi.mocked(second.query).mockResolvedValue(secondModels as never);
    const sharedFirst = acquireProjectReads(root, workspaceId), sharedSecond = acquireProjectReads(root, workspaceId);
    const firstClient = createConversationClient(async () => ({ client: first, owned: true, project: sharedFirst.reads, releaseProject: sharedFirst.release }));
    const secondClient = createConversationClient(async () => ({ client: second, owned: true, project: sharedSecond.reads, releaseProject: sharedSecond.release }));
    try {
      expect(await firstClient.query("models.get", {})).toEqual(firstModels);
      expect(await secondClient.query("models.get", {})).toEqual(secondModels);
      expect(await firstClient.query("skills.get", {})).toEqual(skills);
      expect(await secondClient.query("skills.get", {})).toEqual(skills);
      expect(project.query).not.toHaveBeenCalledWith("models.get", {});
      expect(project.query).toHaveBeenCalledTimes(1);
      expect(first.query).toHaveBeenCalledWith("models.get", {});
      expect(second.query).toHaveBeenCalledWith("models.get", {});
    } finally {
      await firstClient.close(); await secondClient.close();
      await vi.runAllTimersAsync(); vi.useRealTimers();
    }
  });
  it("reads the current project selection and unscoped history from a retargeted conversation", async () => {
    const root = target(), original = target(), conversation = target();
    const first = "first-project" as never, second = "second-project" as never;
    Object.assign(root, { openContext: vi.fn(async () => original) });
    const shared = acquireProjectReads(root, first);
    vi.mocked(original.query).mockImplementation(async name =>
      (name === "projects.list" ? { workspaces: [], activeWorkspaceId: first } : { entries: [], total: 0 }) as never);
    const currentHistory = { entries: [contractFixtures.queryResponses["history.list"]], total: 1 };
    vi.mocked(conversation.query).mockImplementation(async name =>
      (name === "projects.list" ? { workspaces: [], activeWorkspaceId: second } : currentHistory) as never);
    const client = createConversationClient(async () => ({ client: conversation, owned: true, project: shared.reads, releaseProject: shared.release }));
    try {
      expect((await client.query("projects.list", {})).activeWorkspaceId).toBe(second);
      expect(await client.query("history.list", { limit: 10 })).toEqual(currentHistory);
      expect(await client.query("history.list", { limit: 10, workspaceId: first })).toEqual({ entries: [], total: 0 });
    } finally {
      await client.close();
    }
  });

  it("warms the startup project without creating a conversation or closing the root client", async () => {
    vi.useFakeTimers();
    const root = target(), project = target();
    const workspaceId = "startup-project" as import("@omp-studio/client-contract").WorkspaceId;
    root.bootstrap.mockResolvedValue({ ...structuredClone(contractFixtures.bootstrap), selected: { workspaceId } });
    const openContext = vi.fn(async () => project);
    Object.assign(root, { openContext });
    vi.mocked(project.query).mockResolvedValue({ entries: [], total: 0 } as never);
    const client = createConversationClient(async () => ({ client: root, owned: false }), false, undefined, true);
    await client.bootstrap(); await vi.advanceTimersByTimeAsync(2100);
    expect(openContext).toHaveBeenCalledWith({ workspaceId });
    expect(openContext).toHaveBeenCalledTimes(1);
    expect(project.query).toHaveBeenCalledWith("skills.get", {});
    expect(project.query).not.toHaveBeenCalledWith("models.get", {});
    await client.close(); await vi.runAllTimersAsync();
    expect(project.close).toHaveBeenCalledTimes(1); expect(root.close).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
  it("a warm conversation can show its own cached page before opening its next context", async () => {
    vi.useFakeTimers();
    const shared = acquireProjectReads(target(), "workspace" as never);
    const page = contractFixtures.queryResponses["session.transcript.readPage"];
    if (!page.ok) throw new Error("fixture");
    shared.reads.savePage(page.result);
    const owned = target();
    vi.mocked(owned.query).mockResolvedValue(structuredClone(page.result) as never);
    const open = vi.fn(async () => ({ client: owned, owned: true, project: shared.reads }));
    const client = createConversationClient(open, true, shared.reads);
    const engine = createConversationEngine({ preview: false, client, identity: { sessionId: page.result.sessionId }, canRead: true, runtimeConnected: false, previewItems: [] });
    expect(engine.getSnapshot().rows.length).toBeGreaterThan(0);
    expect(engine.getSnapshot().state.hydrateStatus).toBe("resyncing");
    expect(open).not.toHaveBeenCalled();
    const rows = engine.getSnapshot().rows;
    engine.start();
    await vi.waitFor(() => expect(engine.getSnapshot().state.hydrateStatus).toBe("ready"));
    expect(engine.getSnapshot().rows).toBe(rows);
    engine.dispose(); await client.close(); shared.release(); await vi.runAllTimersAsync(); vi.useRealTimers();
  });
  it("holds auxiliary reads until body presentation and drops queued reads when the view closes", async () => {
    vi.useFakeTimers();
    const owned = target();
    vi.mocked(owned.query).mockResolvedValue({} as never);
    const client = createConversationClient(async () => ({ client: owned, owned: true }), true);
    const auxiliary = client.query("models.get", {});
    await client.query("session.transcript.readPage", { sessionId: "a" as never });
    expect(owned.query).not.toHaveBeenCalledWith("models.get", {});
    conversationBodyReady(client); await vi.runAllTimersAsync(); await auxiliary;
    expect(owned.query).toHaveBeenCalledWith("models.get", {});
    await client.close();
    const next = createConversationClient(async () => ({ client: target(), owned: true }), true);
    const queued = next.query("models.get", {});
    const rejected = expect(queued).rejects.toThrow("closed");
    await next.close(); await rejected;
    vi.useRealTimers();
  });
  it("deduplicates initialization across mounted surfaces without closing their shared target", async () => {
    const shared = target();
    const first = createConversationClient(async () => ({ client: shared, owned: false }));
    const second = createConversationClient(async () => ({ client: shared, owned: false }));
    await Promise.all([initializeConversationClient(first), initializeConversationClient(first), initializeConversationClient(second)]);
    expect(shared.bootstrap).toHaveBeenCalledTimes(1);
    await first.close();
    expect(shared.close).not.toHaveBeenCalled();
    await initializeConversationClient(second);
    expect(shared.bootstrap).toHaveBeenCalledTimes(1);
    await resyncConversationClient(second);
    expect(shared.bootstrap).toHaveBeenCalledTimes(2);
  });
  it("re-reads capabilities after a draft context gains its Runtime instead of keeping the empty bootstrap manifest", async () => {
    // Regression: a new conversation's context opens with no session, so its
    // bootstrap carries the empty neutral manifest. After session.create the
    // Host publishes runtime.changed; reads kept returning the empty copy and
    // the composer stayed disabled ("core.prompt" missing).
    const empty = { ...structuredClone(contractFixtures.bootstrap.capabilityManifest), capabilities: [] };
    const live = structuredClone(contractFixtures.bootstrap.capabilityManifest);
    let emit: (event: import("@omp-studio/client-contract").ClientEvent) => void = () => {};
    const owned = target();
    owned.bootstrap.mockResolvedValue({ ...structuredClone(contractFixtures.bootstrap), capabilityManifest: empty });
    vi.mocked(owned.subscribe).mockImplementation(((_scope: unknown, listener: typeof emit) => { emit = listener; return () => {}; }) as never);
    Object.assign(owned, { getState: () => ({ connection: { capabilityManifest: empty } }) });
    vi.mocked(owned.query).mockResolvedValue(live as never);
    const client = createConversationClient(async () => ({ client: owned, owned: true }));
    await client.bootstrap();
    expect((await client.query("capabilities.get", {})).capabilities).toHaveLength(0);
    expect(owned.query).not.toHaveBeenCalled();

    emit({ kind: "runtime.changed", connection: { status: "connected", classification: "managed" } } as never);
    expect((await client.query("capabilities.get", {})).capabilities).toEqual(live.capabilities);
    // A later mount reuses the cached initialization; it must not bring the empty copy back.
    await client.bootstrap();
    expect((await client.query("capabilities.get", {})).capabilities).toEqual(live.capabilities);
    expect(owned.query).toHaveBeenCalledTimes(1);
    await client.close();
  });
  it("releases only the owned context and reuses its initialization until explicit resync", async () => {
    const owned = target(), open = vi.fn(async () => ({ client: owned, owned: true }));
    const client = createConversationClient(open);
    await Promise.all([initializeConversationClient(client), initializeConversationClient(client)]);
    expect(open).toHaveBeenCalledOnce();
    expect(owned.bootstrap).toHaveBeenCalledOnce();
    client.transportLost?.("disconnected");
    await resyncConversationClient(client);
    expect(open).toHaveBeenCalledOnce();
    expect(owned.bootstrap).toHaveBeenCalledTimes(2);
    await client.close();
    expect(owned.close).toHaveBeenCalledOnce();
  });
  it("keeps the current Runtime capability read shared when an older read finishes", async () => {
    const owned = target();
    const empty = { ...contractFixtures.bootstrap.capabilityManifest, capabilities: [] };
    const live = structuredClone(contractFixtures.bootstrap.capabilityManifest);
    owned.bootstrap.mockResolvedValue({ ...structuredClone(contractFixtures.bootstrap), capabilityManifest: empty });
    let emit: (event: import("@omp-studio/client-contract").ClientEvent) => void = () => {};
    vi.mocked(owned.subscribe).mockImplementation(((_scope: unknown, listener: typeof emit) => { emit = listener; return () => {}; }) as never);
    let finishOld!: (manifest: typeof live) => void, finishCurrent!: (manifest: typeof live) => void;
    vi.mocked(owned.query)
      .mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }) as never)
      .mockImplementationOnce(() => new Promise(resolve => { finishCurrent = resolve; }) as never);
    const client = createConversationClient(async () => ({ client: owned, owned: true }));
    await client.bootstrap();
    emit({ kind: "runtime.changed" } as never);
    const oldRead = client.query("capabilities.get", {});
    await vi.waitFor(() => expect(owned.query).toHaveBeenCalledTimes(1));
    client.transportLost!("reconnecting");
    const currentRead = client.query("capabilities.get", {});
    await vi.waitFor(() => expect(owned.query).toHaveBeenCalledTimes(2));
    finishOld(empty);
    await oldRead;
    const sharedRead = client.query("capabilities.get", {});
    finishCurrent(live);
    expect(await currentRead).toEqual(live);
    expect(await sharedRead).toEqual(live);
    expect(owned.query).toHaveBeenCalledTimes(2);
    expect(await client.query("capabilities.get", {})).toEqual(live);
    await client.close();
  });
  it("refreshes model capabilities when Runtime changes during a resync", async () => {
    const owned = target();
    const empty = { ...structuredClone(contractFixtures.bootstrap), capabilityManifest: { ...contractFixtures.bootstrap.capabilityManifest, capabilities: [] } };
    owned.bootstrap.mockResolvedValue(empty);
    let emit: (event: import("@omp-studio/client-contract").ClientEvent) => void = () => {};
    vi.mocked(owned.subscribe).mockImplementation(((_scope: unknown, listener: typeof emit) => { emit = listener; return () => {}; }) as never);
    const client = createConversationClient(async () => ({ client: owned, owned: true }));
    await client.bootstrap();
    owned.bootstrap.mockImplementationOnce(async () => {
      emit({ kind: "runtime.changed", connection: { status: "connected", classification: "managed" } } as never);
      return empty;
    });
    vi.mocked(owned.query).mockResolvedValue(contractFixtures.bootstrap.capabilityManifest as never);
    await resyncConversationClient(client);
    expect(await client.query("capabilities.get", {})).toEqual(contractFixtures.bootstrap.capabilityManifest);
    expect(owned.query).toHaveBeenCalledTimes(1);
    await client.close();
  });
});
