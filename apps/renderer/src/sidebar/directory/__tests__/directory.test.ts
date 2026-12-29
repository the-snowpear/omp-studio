import { describe, expect, it, vi } from "vitest";
import type { ClientEvent, OutboxEntry, ResidentSessionRow } from "@omp-studio/client-contract";
import { createComposerDraftBook } from "../../../composer/draftStore";
import { createMemoryDraftPersistence } from "../../../composer/draftPersistence";
import { Outbox } from "../../../composer/outbox";
import { snapshotFromDoc, snapshotFromText } from "../../../composer/serialize";
import { shouldRecordShellEvent } from "../../../shellMemory";
import { forkKey } from "../../forkTree";
import { draftKey, draftRowKey, pathKey, RowIdentityRegistry, sessionKey, submissionKey } from "../identity";
import { deliveryActivity, directoryTier } from "../sorting";
import { A, B, delivery, draft, entry, host, id, page, resident, target, threads, time, titles, track } from "./fixture";

describe("one row across composer, delivery and catalog", () => {
  it("ignores an empty editor, includes the first image and removes the row when cleared", async () => {
    const book = track(createComposerDraftBook({ persistence: createMemoryDraftPersistence() }));
    await book.hydrateMetadata();
    const directory = target(null, { book });
    const store = directory.project({ workspaceId: A, name: "A" });
    await directory.connect(host().client);
    book.set("draft", snapshotFromText("   "), { kind: "new-chat", workspaceId: A });
    await Promise.resolve();
    expect(threads(store)).toEqual([]);
    const photo = snapshotFromDoc({ nodes: [{ type: "chip", chip: { kind: "image", id: "photo", label: "图1",
      image: { type: "image", mimeType: "image/png", data: "AQID" } } }] });
    book.set("draft", photo, { kind: "new-chat", workspaceId: A });
    await Promise.resolve();
    expect(threads(store)).toMatchObject([{ draftId: "draft", lifecycle: "Draft" }]);
    const key = threads(store)[0]?.rowKey;
    directory.setLanguage("zh");
    directory.setLanguage("en");
    expect(threads(store)[0]?.rowKey).toBe(key);
    expect(book.get("draft")?.images).toEqual(photo.images);
    book.set("draft", snapshotFromText(""));
    await Promise.resolve();
    expect(threads(store)).toEqual([]);
  });

  it("joins a recovered submission with a journal that arrives before draft hydration", async () => {
    const persistence = createMemoryDraftPersistence();
    const before = createComposerDraftBook({ persistence });
    const text = "Before restart";
    before.protectSubmission({ id: "submit", draftId: "draft", workspaceId: A, prompt: { text }, preferences: {} }, snapshotFromText(text));
    await before.flush();
    before.dispose();
    const records = await persistence.listRecords();
    const hydration = Promise.withResolvers<typeof records>();
    vi.spyOn(persistence, "listRecords").mockReturnValueOnce(hydration.promise);
    const book = track(createComposerDraftBook({ persistence }));
    const server = host();
    server.bootstrap({ ...server.boot, conversationSubmit: true, conversationReconcile: true });
    server.reads["conversation.outbox.get"].mockReturnValue([delivery("submitted", { sessionId: id("s"), itemId: "item", submittedAt: time(800) })]);
    const directory = target(null, { book });
    const store = directory.project({ workspaceId: A, name: "A" });
    await directory.connect(server.client);
    expect(threads(store)).toEqual([]);
    hydration.resolve(records);
    await vi.waitFor(() => expect(threads(store)).toMatchObject([{
      lifecycle: "AwaitingCatalog", sessionId: "s", title: text, activeAt: 800, errored: false,
    }]));
  });

  it("keeps a protected copy uncertain when a legacy Host acknowledges by position", async () => {
    const book = track(createComposerDraftBook({ persistence: createMemoryDraftPersistence() }));
    await book.hydrateMetadata();
    const text = "Needs reconciliation";
    book.protectSubmission({ id: "submit", draftId: "draft", workspaceId: A, prompt: { text }, preferences: {} }, snapshotFromText(text));
    const server = host(false);
    const directory = target(null, { book });
    const store = directory.project({ workspaceId: A, name: "A" });
    await directory.connect(server.client);
    server.emit({ kind: "conversation.outbox.changed", entry: delivery("submitted", { sessionId: id("s") }) });
    expect(threads(store)).toMatchObject([{ title: text, deliveryPhase: "unknown", errored: true }]);
    expect(book.pendingSubmissions()).toHaveLength(1);
  });

  it("bounds inactive handoff aliases without evicting a visible conversation", () => {
    const visible = draftRowKey(draftKey(null, "d0"));
    const registry = new RowIdentityRegistry(null, () => 0, (_, key) => key === visible);
    const names = Array.from({ length: 16_385 }, (_, i) => String(i));
    registry.reconcile(A, new Map(names.map(name => [id(name), { title: name }])), 1, 0);
    for (const name of names) registry.observe(delivery("submitted", { id: name, draftId: `d${name}`, sessionId: id(name) }));
    const rows = registry.transitions(A);
    expect(rows).toHaveLength(16_384);
    expect(rows.some(row => row.rowKey === visible)).toBe(true);
    expect(rows.some(row => row.sessionId === "1")).toBe(false);
    registry.reconcile(A, new Map(), 2, 200);
    expect(registry.transitions(A)).toHaveLength(0);
  });

  it("keeps the draft key through admission, worktree binding, confirmation, naming, undo and permanent archive", async () => {
    const server = host();
    const directory = target();
    const source = directory.project({ workspaceId: A, name: "Source" });
    const destination = directory.project({ workspaceId: B, name: "Worktree" });
    await directory.connect(server.client);
    directory.setDrafts([draft("draft")]);
    const rowKey = threads(source)[0]!.rowKey;
    expect(threads(source)[0]).toMatchObject({ rowKey, lifecycle: "Draft" });
    directory.observeOutbox(delivery("preparing", { revision: 1 }));
    expect(threads(source)).toMatchObject([{ rowKey, lifecycle: "Submitting", running: true }]);
    const bound = { workspaceId: B, sourceWorkspaceId: A, sessionId: id("created"), submittedAt: time(600) };
    directory.observeOutbox(delivery("dispatching", { ...bound, revision: 2 }));
    expect(threads(source)).toHaveLength(0);
    expect(threads(destination)).toMatchObject([{ rowKey, lifecycle: "Bound", activeAt: 600 }]);
    directory.setDrafts([draft("draft", 1000)]);
    expect(threads(source)).toHaveLength(0);
    directory.setDrafts([]);
    directory.observeOutbox(delivery("submitted", { ...bound, revision: 3 }));
    directory.observeOutbox(delivery("queued", { revision: 1 }));
    expect(threads(destination)).toMatchObject([{ rowKey, lifecycle: "AwaitingCatalog", title: "draft" }]);
    const saved = entry("created", 700, { title: "Generated title" });
    server.index.mockResolvedValue(page(B, 2, [saved]));
    await directory.reconcile(B);
    expect(threads(destination)).toMatchObject([{ rowKey, title: "Generated title", lifecycle: "Persisted" }]);
    destination.setArchiving(bound.sessionId, true);
    expect(threads(destination)[0]).toMatchObject({ rowKey, lifecycle: "Archiving" });
    destination.setArchiving(bound.sessionId, false);
    expect(threads(destination)[0]).toMatchObject({ rowKey, lifecycle: "Persisted" });
    directory.tombstone(B, bound.sessionId);
    expect(threads(destination)).toEqual([]);
    await directory.restore(B, bound.sessionId);
    expect(threads(destination)[0]?.rowKey).toBe(rowKey);
    directory.tombstone(B, bound.sessionId);
    await directory.reconcile(B);
    directory.observeOutbox(delivery("submitted", { ...bound, revision: 4 }));
    expect(threads(destination)).toEqual([]);
    server.index.mockResolvedValue(page(B, 3, []));
    await directory.reconcile(B);
    server.index.mockResolvedValue(page(B, 2, [saved]));
    await directory.reconcile(B);
    expect(threads(destination)).toEqual([]);
  });

  it("bridges the actual Outbox deleting the only protected copy before the directory listener runs", async () => {
    const server = host();
    server.bootstrap({ ...server.boot, conversationSubmit: true, conversationReconcile: true });
    const book = track(createComposerDraftBook({ persistence: createMemoryDraftPersistence() }));
    await book.hydrateMetadata();
    const pending = { id: "submit", draftId: "draft", workspaceId: A, prompt: { text: "First prompt" }, preferences: {} };
    book.protectSubmission(pending, snapshotFromText(pending.prompt.text));
    const outbox = new Outbox(book);
    server.reads["conversation.outbox.get"].mockReturnValue([delivery("dispatching", { sessionId: id("s"), revision: 1 })]);
    await outbox.connect(server.client);
    await vi.waitFor(() => expect(outbox.read()[0]?.entry.phase).toBe("dispatching"));
    const directory = target(null, { book, outbox });
    const store = directory.project({ workspaceId: A, name: "A" });
    await directory.connect(server.client);
    const key = threads(store)[0]!.rowKey;
    const seen: string[][] = [];
    store.subscribe(() => seen.push(threads(store).map(row => row.rowKey)));
    server.emit({ kind: "conversation.outbox.changed", entry: delivery("submitted", { itemId: "item", sessionId: id("s"), revision: 2 }) });
    await Promise.resolve();
    expect(outbox.read()).toEqual([]);
    expect(book.pendingSubmissions()).toEqual([]);
    expect(threads(store)).toMatchObject([{ rowKey: key, lifecycle: "AwaitingCatalog", title: "First prompt" }]);
    server.index.mockReturnValue(page(A, 2, [entry("s")]));
    await directory.reconcile(A);
    expect(threads(store)).toMatchObject([{ rowKey: key, lifecycle: "Persisted" }]);
    expect(seen.every(keys => keys.length === 1 && keys[0] === key)).toBe(true);
  });

  it("retains a fast confirmation until a successful read started after 30s finds no session", async () => {
    let now = 100;
    const server = host();
    const directory = target(null, { now: () => now });
    const store = directory.project({ workspaceId: A, name: "A" });
    await directory.connect(server.client);
    directory.setDrafts([draft("draft")]);
    directory.observeOutbox(delivery("submitted", { sessionId: id("session") }));
    directory.setDrafts([]);
    now += 29_999;
    directory.tick();
    expect(server.index).toHaveBeenCalledTimes(1);
    server.index.mockRejectedValueOnce(new Error("offline"));
    now++;
    await directory.reconcile(A);
    expect(threads(store)[0]?.lifecycle).toBe("AwaitingCatalog");
    directory.tick();
    await vi.waitFor(() => expect(threads(store)).toHaveLength(0));
  });

  it.each(["cancelled", "removed"] as const)("withdrawal %s restores only a nonempty draft", async phase => {
    const server = host();
    const directory = target();
    const store = directory.project({ workspaceId: A, name: "A" });
    await directory.connect(server.client);
    directory.setDrafts([draft("draft")]);
    const rowKey = threads(store)[0]!.rowKey;
    directory.observeOutbox(delivery("preparing"));
    directory.observeOutbox(delivery(phase));
    expect(threads(store)).toMatchObject([{ rowKey, lifecycle: "Draft", running: false }]);
    directory.observeOutbox(delivery("queued", { id: "second" }));
    directory.setDrafts([]);
    directory.observeOutbox(delivery(phase, { id: "second" }));
    expect(threads(store)).toEqual([]);
  });

  it("keeps failed and uncertain deliveries actionable, and uses a single row when persistence beats confirmation", async () => {
    const server = host();
    const directory = target();
    const store = directory.project({ workspaceId: A, name: "A" });
    await directory.connect(server.client);
    directory.setDrafts([draft("draft")]);
    const key = threads(store)[0]!.rowKey;
    for (const phase of ["failed", "unknown"] as const) {
      directory.observeOutbox(delivery(phase, { sessionId: id("c") }));
      expect(threads(store)).toMatchObject([{ rowKey: key, errored: true, running: false, deliveryPhase: phase }]);
    }
    server.index.mockReturnValue(page(A, 2, [entry("c")]));
    await directory.reconcile(A);
    directory.observeOutbox(delivery("submitted", { sessionId: id("c") }));
    directory.setDrafts([]);
    expect(threads(store)).toMatchObject([{ rowKey: key, lifecycle: "Persisted", errored: false }]);
  });

  it("scopes copied session IDs, leaves, drafts and submission IDs to their actual owners", async () => {
    const session = id("copy");
    const keys = new Set([sessionKey(null, A, session), sessionKey(null, B, session), sessionKey("local", A, session)]);
    expect(keys.size).toBe(3);
    expect(new Set([...keys].map(key => pathKey(key, "same-leaf"))).size).toBe(3);
    expect(draftKey(null, "d")).not.toBe(draftKey("local", "d"));
    expect(submissionKey(null, "d")).not.toBe(submissionKey("local", "d"));
    const server = host();
    server.index.mockImplementation(({ workspaceId }) => page(workspaceId, 1, [entry(session)]));
    const directory = target();
    const a = directory.project({ workspaceId: A, name: "A" });
    const b = directory.project({ workspaceId: B, name: "B" });
    await directory.connect(server.client);
    expect(threads(a)[0]?.rowKey).not.toBe(threads(b)[0]?.rowKey);
    directory.setResidents([resident(session, "waiting", { title: "Approval in A" })]);
    expect(titles(b)).toEqual(["copy"]);
    directory.tombstone(A, session);
    expect(titles(a)).toEqual([]);
    expect(titles(b)).toEqual(["copy"]);
  });
});

describe("ordering and family projection", () => {
  it("covers all 12 queue phases and launch overrides", () => {
    const expected = {
      approval: "waiting", worktree: "waiting", paused: "waiting", queued: "running", preparing: "running", launch: "running",
      dispatching: "running", failed: "error", unknown: "error", cancelled: "withdrawn", removed: "withdrawn", submitted: "confirmed",
    } satisfies Record<OutboxEntry["phase"], string>;
    for (const [phase, result] of Object.entries(expected)) expect(deliveryActivity(delivery(phase as OutboxEntry["phase"]))).toBe(result);
    for (const phase of ["warning", "failed"] as const) {
      const launch = { actions: [], state: { phase, startedAt: 0, phases: [] } };
      expect(deliveryActivity(delivery("launch", { launch }))).toBe(phase === "warning" ? "waiting" : "error");
    }
  });

  it("orders pinned, waiting, running and natural rows identically across input and arrival order", async () => {
    const entries = [
      entry("pin-idle", 900, { pinned: true }), entry("pin-run", 800, { pinned: true }),
      entry("pin-wait", 100, { pinned: true }), entry("wait", 50, { waitingForApproval: true }),
      entry("run", 600), entry("a", 1000), entry("b", 1000), entry("older", 900),
    ];
    const live = [resident("pin-run", "compacting"), resident("pin-wait", "waiting", { waitKind: "plan" }), resident("run", "running")];
    for (const reverse of [false, true]) {
      const server = host();
      server.index.mockReturnValue(page(A, 1, reverse ? [...entries].reverse() : entries));
      const directory = target();
      const store = directory.project({ workspaceId: A, name: "A" });
      if (reverse) server.bootstrap({ ...server.boot, residents: { residents: [...live].reverse(), generatedAt: time(0) } });
      await directory.connect(server.client);
      if (!reverse) directory.setResidents(live);
      store.loadMore();
      expect(titles(store)).toEqual(["pin-wait", "pin-run", "pin-idle", "wait", "run", "a", "b", "older"]);
      expect(threads(store).map(directoryTier)).toEqual([0, 0, 0, 1, 2, 3, 3, 3]);
      expect(store.getSnapshot()).toMatchObject({ waitingCount: 2, runningCount: 2 });
    }
  });

  it("locks editing anchors, refreshes on submission and uses the old Host fallback only once", async () => {
    let now = 3000;
    const directory = target(null, { now: () => now });
    const store = directory.project({ workspaceId: A, name: "A" });
    await directory.connect(host().client);
    directory.setDrafts([draft("draft", 100), draft("sibling", 200)]);
    directory.setDrafts([{ ...draft("draft", 500), titlePreview: "edited" }, draft("sibling", 200)]);
    expect(titles(store)).toEqual(["sibling", "edited"]);
    directory.observeOutbox(delivery("preparing"));
    expect(threads(store)[0]?.activeAt).toBe(500);
    directory.observeOutbox(delivery("queued", { submittedAt: time(800) }));
    expect(threads(store)[0]?.activeAt).toBe(800);
    directory.observeOutbox(delivery("queued", { draftId: "other", id: "other" }));
    now += 900;
    directory.observeOutbox(delivery("dispatching", { draftId: "other", id: "other" }));
    expect(threads(store)[0]?.activeAt).toBe(3000);
    directory.setDrafts([]);
    directory.setDrafts([draft("sibling", 9000)]);
    expect(threads(store).find(row => row.title === "sibling")?.activeAt).toBe(9000);
  });

  it("produces the same fallback title, timestamp and order when a legacy delivery beats draft hydration", async () => {
    for (const deliveryFirst of [true, false]) {
      const directory = target(null, { now: () => 9000 });
      const store = directory.project({ workspaceId: A, name: "A" });
      await directory.connect(host().client);
      const drafts = [draft("draft", 100), draft("sibling", 200)];
      if (!deliveryFirst) directory.setDrafts(drafts);
      directory.observeOutbox(delivery("preparing"));
      directory.observeOutbox(delivery("launch", { draftId: "sibling", id: "sibling", submittedAt: time(250) }));
      if (deliveryFirst) directory.setDrafts(drafts);
      expect(threads(store).map(row => [row.title, row.activeAt])).toEqual([["sibling", 250], ["draft", 100]]);
    }
  });

  it("keeps the first prompt visible while a protected local submission waits for its first Host event", async () => {
    const book = track(createComposerDraftBook({ persistence: createMemoryDraftPersistence() }));
    await book.hydrateMetadata();
    const directory = target(null, { book });
    const store = directory.project({ workspaceId: A, name: "A" });
    const server = host();
    server.bootstrap({ ...server.boot, conversationSubmit: true, conversationReconcile: true });
    await directory.connect(server.client);
    const text = "A protected draft";
    book.set("draft", snapshotFromText(text), { kind: "new-chat", workspaceId: A });
    await Promise.resolve();
    const rowKey = threads(store)[0]!.rowKey;
    book.protectSubmission({ id: "submit", draftId: "draft", workspaceId: A, preferences: {}, prompt: { text } }, snapshotFromText(text));
    book.deleteDraft("draft");
    await Promise.resolve();
    expect(threads(store)).toMatchObject([{ rowKey, lifecycle: "Submitting", title: text }]);
    server.emit({ kind: "conversation.outbox.changed", entry: delivery("dispatching", { sessionId: id("s") }) });
    expect(threads(store)).toMatchObject([{ rowKey, lifecycle: "Bound" }]);
    book.deleteDraft("submit");
    server.emit({ kind: "conversation.outbox.changed", entry: delivery("submitted", { sessionId: id("s"), itemId: "message" }) });
    await Promise.resolve();
    expect(threads(store)).toMatchObject([{ rowKey, lifecycle: "AwaitingCatalog", title: text }]);
  });

  it("counts roots beyond 200, applies detach/reattach, and ranks a family by its highest tier and newest activity", async () => {
    const server = host();
    const rows = Array.from({ length: 215 }, (_, i) => entry(String(i), i));
    server.index.mockReturnValue(page(A, 1, [
      ...rows, entry("root", 5), entry("child", 700, { parentSessionId: id("root") }),
      entry("neighbour", 500, { waitingForApproval: true }),
    ]));
    const directory = target();
    const store = directory.project({ workspaceId: A, name: "A" });
    await directory.connect(server.client);
    directory.setResidents([resident("root", "waiting")]);
    expect(titles(store).slice(0, 3)).toEqual(["root", "child", "neighbour"]);
    expect(threads(store).filter(row => !row.depth)).toHaveLength(6);
    expect(store.getSnapshot().remainingFamilies).toBe(211);
    const root = forkKey(null, A, "root");
    const child = forkKey(null, A, "child");
    directory.memory.toggleFolded(root);
    expect(threads(store)).toHaveLength(6);
    expect(store.getSnapshot().loadMoreRow?.remainingFamilies).toBe(211);
    directory.memory.detach(child);
    expect(titles(store).slice(0, 3)).toEqual(["neighbour", "root", "child"]);
    expect(store.getSnapshot().remainingFamilies).toBe(212);
    directory.setDrafts([draft("new")]);
    expect(store.getSnapshot().remainingFamilies).toBe(213);
    directory.memory.reattach(child, [root]);
    expect(store.getSnapshot().remainingFamilies).toBe(212);
    store.loadMore();
    expect(store.getSnapshot().remainingFamilies).toBe(202);
    for (let n = 0; n < 21; n++) store.loadMore();
    expect(threads(store)).toHaveLength(219);
    expect(store.getSnapshot().loadMoreRow).toBeUndefined();
  });
});

describe("unread completion", () => {
  it("ignores replayed terminal IDs and cloned attention while another project changes", async () => {
    const server = host();
    server.index.mockReturnValue(page(A, 1, [entry("s")]));
    const directory = target();
    const store = directory.project({ workspaceId: A, name: "A" });
    await directory.connect(server.client);
    const session = (phase: "running" | "idle", terminalId: string) => resident("s", phase, {
      lastTurnOutcome: "completed", attention: { terminal: { id: terminalId, kind: "completed" } },
    });
    directory.setResidents([session("running", "previous")]);
    const runs = store.recomputations;
    directory.setResidents([session("running", "previous"), resident("b", "waiting", { workspaceId: B })]);
    expect(store.recomputations).toBe(runs);
    directory.setResidents([session("idle", "previous")]);
    expect(threads(store)[0]?.completed).toBe(false);
    directory.setResidents([session("running", "previous")]);
    directory.setResidents([session("idle", "now")]);
    expect(threads(store)[0]?.completed).toBe(true);
    directory.markViewed(A, id("s"));
    directory.setResidents([session("idle", "now")]);
    expect(threads(store)[0]?.completed).toBe(false);
  });

  it("distinguishes a fresh success from compaction, cancellation and a replayed result", async () => {
    const server = host();
    server.index.mockReturnValue(page(A, 1, [entry("s")]));
    const directory = target();
    const store = directory.project({ workspaceId: A, name: "A" });
    await directory.connect(server.client);
    const observe = (phase: ResidentSessionRow["phase"], terminalId: string, patch: Partial<ResidentSessionRow> = {}) => {
      directory.setResidents([resident("s", phase, {
        lastTurnOutcome: "completed", attention: { terminal: { id: terminalId, kind: "completed" } }, ...patch,
      })]);
      return threads(store)[0]?.completed;
    };
    expect(observe("idle", "previous")).toBe(false);
    observe("compacting", "previous");
    expect(observe("idle", "previous")).toBe(false);
    observe("running", "previous");
    observe("compacting", "previous");
    expect(observe("idle", "new")).toBe(true);
    observe("compacting", "new");
    expect(observe("idle", "new")).toBe(true);
    directory.markViewed(A, id("s"));
    expect(observe("idle", "new")).toBe(false);
    // A coalesced turn can change just the terminal ID, not the directory fields.
    expect(observe("idle", "short")).toBe(true);
    expect(observe("running", "short")).toBe(false);
    expect(observe("idle", "short")).toBe(false);
    observe("compacting", "short");
    expect(observe("idle", "aborted", { lastTurnOutcome: "interrupted" })).toBe(false);
    expect(observe("idle", "aborted")).toBe(false);
  });

  it("clears background completions on viewing and sending without reordering", async () => {
    let now = 0;
    const server = host();
    server.index.mockReturnValue(page(A, 1, [entry("s", 10), entry("other", 20)]));
    const directory = target(null, { now: () => now });
    const store = directory.project({ workspaceId: A, name: "A" });
    await directory.connect(server.client);
    const completed = () => threads(store).find(row => row.sessionId === "s")?.completed;
    const finish = () => {
      directory.setResidents([resident("s", "running")]);
      directory.setResidents([resident("s", "idle", { lastTurnOutcome: "completed", lastActivityAt: time(9000) })]);
    };
    finish();
    expect(completed()).toBe(true);
    expect(titles(store)).toEqual(["other", "s"]);
    const beforeRead = store.recomputations;
    directory.markViewed(A, id("s"));
    expect(completed()).toBe(false);
    expect(store.recomputations).toBe(beforeRead);
    expect(titles(store)).toEqual(["other", "s"]);
    finish();
    now = 60 * 60_000;
    directory.tick();
    expect(completed()).toBe(true);
    expect(titles(store)).toEqual(["other", "s"]);
    directory.observeOutbox({ id: "next", workspaceId: A, sessionId: id("s"), phase: "queued" });
    directory.observeOutbox({ id: "next", workspaceId: A, sessionId: id("s"), phase: "cancelled" });
    expect(completed()).toBe(false);
    directory.setFocused(A, id("s"));
    finish();
    expect(completed()).toBe(false);
  });

  it.each<[ResidentSessionRow["phase"], ResidentSessionRow["lastTurnOutcome"], boolean]>([
    ["compacting", "completed", false], ["waiting", "completed", false], ["running", "interrupted", false],
    ["running", undefined, false], ["running", "completed", true], ["idle", "completed", false],
  ])("rejects %s → idle, outcome %s, error %s", async (phase, lastTurnOutcome, lastTurnError) => {
    const server = host();
    server.index.mockReturnValue(page(A, 1, [entry("s")]));
    const directory = target();
    const store = directory.project({ workspaceId: A, name: "A" });
    await directory.connect(server.client);
    directory.setResidents([resident("s", phase)]);
    directory.setResidents([resident("s", "idle", { ...(lastTurnOutcome && { lastTurnOutcome }), lastTurnError })]);
    expect(threads(store)[0]?.completed).toBe(false);
  });

  it("uses the legacy outcome fallback only when the peer lacks support", async () => {
    const directory = target();
    const store = directory.project({ workspaceId: A, name: "A" });
    const server = host(false);
    server.reads["history.list"].mockReturnValue({ entries: [{ ...entry("s"), environmentId: "env" as never, messageCount: 1 }], total: 1 });
    await directory.connect(server.client);
    directory.setResidents([resident("s", "running")]);
    directory.setResidents([resident("s", "idle")]);
    expect(threads(store)[0]?.completed).toBe(true);
    directory.setResidents([resident("s", "running")]);
    directory.setResidents([resident("s", "idle", { lastTurnOutcome: "interrupted" })]);
    expect(threads(store)[0]?.completed).toBe(false);
  });
});

it("keeps directory change pushes out of the shell event log", () => {
  expect(shouldRecordShellEvent({ kind: "history.changed" } as ClientEvent)).toBe(false);
});
