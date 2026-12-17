import { describe, expect, it, vi } from "vitest";
import type {
  AuthorityEpoch, AuthorityId, EnvironmentId, SessionDirectoryDetailsResult, SessionDirectoryIndexResult,
} from "@omp-studio/client-contract";
import { StudioClientImpl } from "@omp-studio/client";
import { contractFixtures } from "@omp-studio/testkit";
import { BrowserWebClientTransport, type WebSocketLike } from "@omp-studio/transport-web/browser";
import { forkKey } from "../../forkTree";
import { A, B, branch, delivery, entry, host, id, page, resident, target, threads, time, titles } from "./fixture";

describe("snapshot and authority fences", () => {
  it("does not resurrect an archived row from a newer snapshot opened before the archive receipt", async () => {
    const server = host();
    const directory = target();
    const store = directory.project({ workspaceId: A, name: "A" });
    server.index.mockReturnValue(page(A, 1, [entry("archive")]));
    await directory.connect(server.client);
    const delayed = Promise.withResolvers<SessionDirectoryIndexResult>();
    server.index.mockReturnValueOnce(delayed.promise);
    const oldRead = directory.reconcile(A);
    await vi.waitFor(() => expect(server.index).toHaveBeenCalledTimes(2));
    directory.tombstone(A, id("archive"));
    const seen: string[][] = [];
    store.subscribe(() => seen.push(titles(store)));
    delayed.resolve(page(A, 2, [entry("archive"), entry("new")]));
    await oldRead;
    expect(titles(store)).toEqual(["new"]);
    server.index.mockReturnValue(page(A, 3, [entry("new")]));
    await directory.reconcile(A);
    expect(seen.flat()).not.toContain("archive");
    server.index.mockReturnValue(page(A, 4, [entry("archive"), entry("new")]));
    await directory.restore(A, id("archive"));
    expect(titles(store)).toEqual(["archive", "new"]);
  });

  it("finishes the immutable snapshot as one commit before coalescing pushes, without restarting the other project", async () => {
    const server = host();
    const second = Promise.withResolvers<SessionDirectoryIndexResult>();
    const other = Promise.withResolvers<SessionDirectoryIndexResult>();
    const fresh = Promise.withResolvers<SessionDirectoryIndexResult>();
    const requests: string[] = [];
    server.index.mockImplementation(input => {
      requests.push(input.workspaceId);
      if (input.workspaceId === B) return other.promise;
      if (input.cursor) return second.promise;
      return requests.filter(value => value === A).length === 1
        ? page(A, 1, [entry("first")], { extraEntries: [entry("last")], snapshotId: "immutable", nextCursor: "next", totalSessions: 2 })
        : fresh.promise;
    });
    const directory = target();
    const a = directory.project({ workspaceId: A, name: "A" });
    const b = directory.project({ workspaceId: B, name: "B" });
    const seen: string[][] = [];
    a.subscribe(() => { if (a.hasCatalog) seen.push(titles(a)); });
    const opening = directory.connect(server.client);
    await vi.waitFor(() => expect(server.index).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: A, snapshotId: "immutable", cursor: "next" })));
    expect(seen).toEqual([]);
    server.change(A, 2, { sessionIds: [id("first")] });
    server.change(A, 3, { sessionIds: [id("last")] });
    server.change(A, 2);
    expect(titles(a)).toEqual([]);
    expect(requests).toHaveLength(3);
    second.resolve(page(A, 1, [entry("last")], { totalSessions: 2 }));
    await vi.waitFor(() => expect(requests).toHaveLength(4));
    expect(seen).toEqual([["first", "last"]]);
    expect(b.hasCatalog).toBe(false);
    fresh.resolve(page(A, 3, [entry("updated")]));
    other.resolve(page(B, 1, [entry("untouched")]));
    await opening;
    expect(seen).toEqual([["first", "last"], ["updated"]]);
    expect(titles(b)).toEqual(["untouched"]);
    expect(requests.filter(value => value === B)).toHaveLength(1);
    server.change(A, 3);
    await Promise.resolve();
    expect(requests).toHaveLength(4);
  });

  it("preserves every unaffected project and sibling reference on a one-title change", async () => {
    const server = host();
    server.index.mockImplementation(({ workspaceId }) => page(workspaceId, 1, [entry("first"), entry("other")]));
    const directory = target();
    const a = directory.project({ workspaceId: A, name: "A" });
    const b = directory.project({ workspaceId: B, name: "B" });
    await directory.connect(server.client);
    const [first, sibling] = threads(a);
    const otherBefore = b.getSnapshot();
    const count = b.recomputations;
    const changed = vi.fn(), unchanged = vi.fn(), otherProject = vi.fn();
    a.subscribeRow(first!.rowKey, changed);
    a.subscribeRow(sibling!.rowKey, unchanged);
    b.subscribe(otherProject);
    server.index.mockReturnValue(page(A, 2, [entry("first", 1000, { title: "Renamed" }), entry("other")]));
    server.change(A, 2, { reason: "title" });
    await vi.waitFor(() => expect(titles(a)).toEqual(["Renamed", "other"]));
    expect(threads(a)[1]).toBe(sibling);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(unchanged).not.toHaveBeenCalled();
    expect(b.getSnapshot()).toBe(otherBefore);
    expect(b.recomputations - count).toBe(0);
    expect(otherProject).not.toHaveBeenCalled();
    directory.setResidents([resident("first", "running"), resident("first", "running", { workspaceId: B })]);
    const residentCount = b.recomputations;
    directory.setResidents([resident("first", "running", { title: "Live" }), resident("first", "running", { workspaceId: B, lastActivityAt: time(10_000) })]);
    expect(titles(a)[0]).toBe("Live");
    expect(b.recomputations - residentCount).toBe(0);
    directory.memory.detach(forkKey(null, A, "other"));
    expect(b.recomputations).toBe(residentCount);
  });

  it("retries CURSOR_STALE at most twice with backoff and never clears the cached page", async () => {
    vi.useFakeTimers();
    const server = host();
    const directory = target();
    const a = directory.project({ workspaceId: A, name: "A" });
    server.index.mockReturnValue(page(A, 1, [entry("old")]));
    await directory.connect(server.client);
    server.index.mockRejectedValue({ code: "CURSOR_STALE", message: "expired" });
    const refresh = directory.reconcile(A);
    await vi.advanceTimersByTimeAsync(1);
    expect(server.index).toHaveBeenCalledTimes(2);
    expect(titles(a)).toEqual(["old"]);
    await vi.advanceTimersByTimeAsync(5000);
    await refresh;
    expect(server.index).toHaveBeenCalledTimes(4);
    expect(titles(a)).toEqual(["old"]);
    server.index.mockReturnValue(page(A, 2, [entry("new")]));
    await directory.reconcile(A);
    expect(titles(a)).toEqual(["new"]);
  });

  it("treats a lower authority hash as a new identity and rejects mismatches and late high revisions", async () => {
    const server = host();
    const directory = target("ssh");
    const store = directory.project({ workspaceId: A, name: "A" });
    server.index.mockReturnValue(page(A, 100, [entry("baseline")]));
    await directory.connect(server.client);
    const generation = directory.connectionGeneration;
    const delayed = Promise.withResolvers<SessionDirectoryIndexResult>();
    server.index.mockReturnValueOnce(delayed.promise);
    const stale = directory.reconcile(A);
    await vi.waitFor(() => expect(server.index).toHaveBeenCalledTimes(2));
    const authority = { ...server.boot.authority, authorityEpoch: 2 as AuthorityEpoch };
    server.bootstrap({ ...server.boot, authority });
    server.index.mockReturnValue(page(A, 1, [entry("restored")], authority));
    await server.client.resync();
    await vi.waitFor(() => expect(titles(store)).toEqual(["restored"]));
    expect(directory.connectionGeneration).toBeGreaterThan(generation);
    delayed.resolve(page(A, 500, [entry("stale")]));
    await stale;
    server.index.mockReturnValue(page(A, 101, [entry("wrong-id")], { ...authority, authorityId: "wrong" as AuthorityId }));
    await directory.reconcile(A);
    server.index.mockReturnValue(page(A, 101, [entry("wrong-epoch")]));
    await directory.reconcile(A);
    expect(titles(store)).toEqual(["restored"]);
    server.index.mockReturnValue(page(A, 2, [entry("current")], authority));
    await directory.reconcile(A);
    expect(titles(store)).toEqual(["current"]);
  });

  it("restores one live Web directory on the same authority and ignores the old socket's revisions", async () => {
    const sockets: WebSocketLike[] = [];
    const reads: number[] = [];
    let revision = 1, boots = 0;
    const ready = Promise.withResolvers<void>();
    const wire = new BrowserWebClientTransport({
      baseUrl: "http://localhost",
      onRecovered: () => ready.resolve(),
      webSocketFactory() {
        const socket: WebSocketLike = { send() {}, close() { socket.onclose?.(); } };
        sockets.push(socket);
        return socket;
      },
      async fetcher(url, init) {
        if (String(url).endsWith("/session")) return Response.json({ csrf: "token" });
        if (String(url).endsWith("/bootstrap")) {
          boots++;
          return Response.json({ ...contractFixtures.bootstrap, historyDirectory: true, cursor: "0" });
        }
        const { queryName } = JSON.parse(String(init?.body));
        if (queryName !== "history.directoryIndex") return Response.json({ ok: true, queryName, result: [] });
        reads.push(revision);
        const result = page(A, revision, [entry("thread", 1000, { title: "Title " + revision })]);
        return Response.json({ ok: true, queryName, result });
      },
    });
    const client = new StudioClientImpl(wire);
    const directory = target();
    const store = directory.project({ workspaceId: A, name: "A" });
    const send = (index: number, rev?: number) => sockets[index]!.onmessage!({ data: JSON.stringify(rev === undefined
      ? { kind: "events.ready" }
      : { kind: "history.changed", change: { globalRevision: rev, workspaceId: A, workspaceRevision: rev, detailsRevision: rev, reason: "title" },
        authorityEpoch: contractFixtures.bootstrap.authority.authorityEpoch, cursor: "1", occurredAt: time(0), stateVersion: 0 }) });
    try {
      const opening = directory.connect(client);
      send(0);
      await opening;
      expect(titles(store)).toEqual(["Title 1"]);
      const previous = directory.connectionGeneration;
      sockets[0]!.close();
      revision = 2;
      wire.reconnect();
      await vi.waitFor(() => expect(sockets).toHaveLength(2));
      send(0, 100);
      expect(titles(store)).toEqual(["Title 1"]);
      expect(reads).toEqual([1]);
      send(1);
      await ready.promise;
      await vi.waitFor(() => expect(titles(store)).toEqual(["Title 2"]));
      expect(directory.connectionGeneration).toBeGreaterThan(previous);
      const shell = vi.fn();
      client.onState(shell);
      revision = 3;
      send(0, 100);
      send(1, revision);
      await vi.waitFor(() => expect(titles(store)).toEqual(["Title 3"]));
      expect(boots).toBe(2);
      expect(reads).toEqual([1, 2, 3]);
      expect(shell).not.toHaveBeenCalled();
    } finally {
      directory.dispose();
      await client.close();
    }
  });

  it("reconciles the first HTTP read once the event subscription is actually ready", async () => {
    const server = host();
    const directory = target();
    const store = directory.project({ workspaceId: A, name: "A" });
    server.index.mockReturnValueOnce(page(A, 1, [entry("first")])).mockReturnValue(page(A, 2, [entry("in the gap")]));
    await directory.connect(server.client);
    server.ready();
    await vi.waitFor(() => expect(titles(store)).toEqual(["in the gap"]));
    directory.dispose();
    server.ready();
    server.change(A, 3);
    await Promise.resolve();
    expect(server.index).toHaveBeenCalledTimes(2);
  });

  it("isolates the old host list fallback, paging by the actual result length and using its inlined paths", async () => {
    const server = host(false);
    const directory = target("legacy");
    const store = directory.project({ workspaceId: A, name: "A" });
    const list = server.reads["history.list"];
    list.mockImplementation(({ offset }) => ({
      total: 2, entries: [{ ...entry(offset ? "b" : "a"), environmentId: "env" as EnvironmentId, messageCount: 1,
        branches: [branch("one"), branch("two")] }],
    }));
    await directory.connect(server.client);
    expect(list.mock.calls.map(([input]) => input.offset)).toEqual([0, 1]);
    expect(titles(store)).toEqual(["a", "b"]);
    store.setActive(id("a"));
    expect(store.getSnapshot().bodyRows.map(row => row.kind)).toEqual(["thread", "path", "path", "thread"]);
    expect(server.index).not.toHaveBeenCalled();
    expect(server.details).not.toHaveBeenCalled();
  });

  it("keeps legacy history-only threads visible without inventing a session identity", async () => {
    const server = host(false);
    const { sessionId: _, ...archival } = entry("older");
    server.reads["history.list"].mockReturnValue({
      entries: [{ ...archival, environmentId: "env" as EnvironmentId, messageCount: 4 }], total: 1,
    });
    const directory = target();
    const store = directory.project({ workspaceId: A, name: "A" });
    await directory.connect(server.client);
    expect(threads(store)).toMatchObject([{ title: "older", historyId: "h:older", threadId: "t:older" }]);
    expect(threads(store)[0]?.sessionId).toBeUndefined();
  });

  it("retains a read-only SSH cache, distinguishes unseen projects and suppresses false completions across reconnect", async () => {
    const server = host();
    const directory = target("remote");
    const store = directory.project({ workspaceId: A, name: "A" });
    expect(store.getSnapshot().offlineBannerRow?.connection).toBe("offline-empty");
    server.index.mockReturnValue(page(A, 8, [entry("s")]));
    await directory.connect(server.client, 1);
    server.emit({ kind: "residents.changed", residents: { residents: [resident("s", "running")], generatedAt: time(1) } });
    expect(threads(store)[0]?.running).toBe(true);
    server.client.transportLost("connection lost");
    expect(store.getSnapshot().offlineBannerRow?.connection).toBe("offline-cached");
    expect(titles(store)).toEqual(["s"]);
    expect(threads(store)[0]?.capabilities.connection).toBe("offline-cached");
    server.bootstrap({ ...server.boot, residents: { residents: [resident("s", "idle", { lastTurnOutcome: "completed" })], generatedAt: time(2) } });
    server.index.mockReturnValue(page(A, 1, [entry("s", 1000, { title: "back" })]));
    await server.client.bootstrap();
    await vi.waitFor(() => expect(titles(store)).toEqual(["back"]));
    expect(threads(store)[0]?.completed).toBe(false);
    expect(store.getSnapshot().offlineBannerRow).toBeUndefined();
    directory.disconnect();
    const b = directory.project({ workspaceId: B, name: "B" });
    expect(b.getSnapshot().offlineBannerRow?.connection).toBe("offline-empty");
    server.index.mockImplementation(({ workspaceId }) => page(workspaceId, 1, [entry("new generation")]));
    await directory.connect(server.client, 2);
    expect(titles(b)).toEqual(["new generation"]);
  });

  it("ignores past terminal journal entries while hydrating current delivery state", async () => {
    const server = host();
    server.bootstrap({ ...server.boot, conversationSubmit: true });
    server.reads["conversation.outbox.get"].mockReturnValue([
      delivery("submitted", { id: "old", sessionId: id("archived"), draftId: "old" }),
      delivery("launch", { submittedAt: time(444) }),
    ]);
    const directory = target();
    const store = directory.project({ workspaceId: A, name: "A" });
    await directory.connect(server.client);
    expect(threads(store)).toMatchObject([{ lifecycle: "Submitting", running: true, activeAt: 444 }]);
  });
});

describe("on-demand path projection", () => {
  it("reloads only the hinted expanded path for a contiguous revision and all expanded paths after a gap", async () => {
    const server = host();
    const directory = target();
    const store = directory.project({ workspaceId: A, name: "A" });
    server.index.mockReturnValue(page(A, 1, ["x", "y"].map(name => entry(name, 1, { localBranchCount: 2 }))));
    let revision = 1;
    server.details.mockImplementation(({ sessionIds }) => ({
      workspaceId: A, detailsRevision: revision, rows: [{ sessionId: sessionIds[0]!, branches: [
        branch("first", `${sessionIds[0]}-${revision}`), branch("other"),
      ] }],
    }));
    await directory.connect(server.client);
    for (const name of ["x", "y"]) directory.memory.toggleFolded(forkKey(null, A, name), true);
    const paths = () => store.getSnapshot().bodyRows.flatMap(row =>
      row.kind === "path" && row.leafId === "first" ? [row.branch.firstPrompt] : []);
    await vi.waitFor(() => expect(paths()).toEqual(["x-1", "y-1"]));
    revision = 2;
    server.change(A, 1, { reason: "branches", detailsRevision: revision, sessionIds: [id("y")] });
    await vi.waitFor(() => expect(paths()).toEqual(["x-1", "y-2"]));
    expect(server.details).toHaveBeenCalledTimes(3);
    revision = 4;
    server.change(A, 1, { reason: "branches", detailsRevision: revision, sessionIds: [id("y")] });
    await vi.waitFor(() => expect(paths()).toEqual(["x-4", "y-4"]));
    expect(server.details).toHaveBeenCalledTimes(5);
  });

  it("loads only expanded paths, merges branch continuations, deduplicates leaves and nests origin children", async () => {
    const server = host();
    const directory = target();
    const store = directory.project({ workspaceId: A, name: "A" });
    server.index.mockReturnValue(page(A, 1, [
      entry("parent", 1, { localBranchCount: 2 }), entry("child", 4, { parentSessionId: id("parent"), originLeafId: "one" }),
      entry("other", 2, { localBranchCount: 5 }),
    ]));
    server.details.mockImplementation(({ branchCursor }) => ({
      workspaceId: A, detailsRevision: 1, rows: [branchCursor
        ? { sessionId: id("parent"), branches: [branch("two"), branch("one"), { ...branch("foreign"), sessionId: id("other") }] }
        : { sessionId: id("parent"), branches: [branch("one")], nextBranchCursor: "1" }],
    }));
    await directory.connect(server.client);
    expect(server.details).not.toHaveBeenCalled();
    expect(titles(store)).toEqual(["parent", "child", "other"]);
    directory.memory.toggleFolded(forkKey(null, A, "parent"), true);
    await vi.waitFor(() => expect(store.getSnapshot().bodyRows).toHaveLength(5));
    expect(server.details.mock.calls.map(([params]) => [params.sessionIds, params.branchCursor])).toEqual([
      [["parent"], undefined], [["parent"], "1"],
    ]);
    const rows = store.getSnapshot().bodyRows;
    expect(rows.map(row => row.depth)).toEqual([0, 1, 2, 1, 0]);
    expect(rows[1]).toMatchObject({ kind: "path", leafId: "one", sessionId: "parent" });
    expect(rows[2]?.wireColumns).toHaveLength(2);
    directory.memory.toggleFolded(rows[1]!.foldKey!);
    expect(titles(store)).toEqual(["parent", "other"]);
    expect(store.getSnapshot().remainingFamilies).toBe(0);
  });

  it("refreshes an unchanged branch count on a details-only push and drops late results from the previous revision", async () => {
    const server = host();
    const directory = target();
    const store = directory.project({ workspaceId: A, name: "A" });
    const pending = Promise.withResolvers<SessionDirectoryDetailsResult>();
    server.index.mockReturnValue(page(A, 1, [entry("s", 1, { localBranchCount: 2 })]));
    server.details.mockReturnValueOnce(pending.promise).mockReturnValue({
      workspaceId: A, detailsRevision: 2, rows: [{ sessionId: id("s"), branches: [branch("one", "fresh"), branch("two")] }],
    });
    await directory.connect(server.client);
    store.setActive(id("s"));
    expect(server.details).toHaveBeenCalledTimes(1);
    server.change(A, 1, { reason: "branches", detailsRevision: 2, sessionIds: [id("s")] });
    const paths = () => store.getSnapshot().bodyRows.filter(row => row.kind === "path").map(row => row.branch.firstPrompt);
    await vi.waitFor(() => expect(paths()).toEqual(["fresh", "two"]));
    pending.resolve({ workspaceId: A, detailsRevision: 1, rows: [{ sessionId: id("s"), branches: [branch("one", "stale"), branch("two")] }] });
    await vi.waitFor(() => expect(server.details).toHaveBeenCalledTimes(2));
    expect(paths()).toEqual(["fresh", "two"]);
    expect(server.index).toHaveBeenCalledTimes(1);
    store.setActive();
    expect(paths()).toEqual([]);
  });
});
