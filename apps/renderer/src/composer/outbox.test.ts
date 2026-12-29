import { afterEach, expect, it, vi } from "vitest";
import { MemoryClientTransport, StudioClientImpl } from "@omp-studio/client";
import { contractFixtures } from "@omp-studio/testkit";
import type { ClientEvent, OutboxEntry, WorkspaceId } from "@omp-studio/client-contract";
import { createMemoryDraftPersistence } from "./draftPersistence";
import { __resetComposerDraftBooksForTests, createComposerDraftBook } from "./draftStore";
import { snapshotFromDoc, snapshotFromText } from "./serialize";
import { promptInputFromSnapshot, snapshotFromRichText } from "./richTextAdapter";
import { Outbox, type OutboxPrompt } from "./outbox";

const clients: StudioClientImpl[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map(client => client.close()));
  __resetComposerDraftBooksForTests();
  vi.restoreAllMocks();
});

const workspaceId = "workspace" as WorkspaceId;
const input: OutboxPrompt = { id: "submission", draftId: "draft", workspaceId, preferences: { model: "model/one" }, prompt: { text: "message" } };
const snapshot = snapshotFromText(input.prompt.text);
const row = (phase: OutboxEntry["phase"], revision: number): OutboxEntry => ({
  id: input.id, draftId: "draft", workspaceId, phase, revision,
  ...(phase === "submitted" && { itemId: "saved" }),
});

async function fixture(options: {
  legacy?: boolean;
  persistence?: ReturnType<typeof createMemoryDraftPersistence>;
  admit?: Promise<OutboxEntry>;
  cancel?: Promise<OutboxEntry>;
  reconcile?: OutboxEntry;
  list?: () => Promise<OutboxEntry[]>;
} = {}) {
  const persistence = options.persistence ?? createMemoryDraftPersistence();
  const book = createComposerDraftBook({ persistence });
  if (!options.persistence) await book.hydrateMetadata();
  const outbox = new Outbox(book);
  const base = contractFixtures.bootstrap;
  const calls: Array<{ name: string; input: unknown }> = [];
  let cursor = 0;
  const emit = (event: object) => transport.emit({ ...event, authorityEpoch: base.authority.authorityEpoch,
    stateVersion: 0, cursor: String(++cursor), occurredAt: new Date().toISOString() } as ClientEvent);
  const transport: MemoryClientTransport = new MemoryClientTransport({
    bootstrap: () => ({ ...base, conversationSubmit: true, cursor: String(cursor) as never,
      ...(!options.legacy && { conversationReconcile: true as const, conversationCancel: true as const }) }),
    query: async ({ queryName }) => ({ ok: true, queryName, result: await options.list?.() ?? [] } as never),
    command: async ({ requestId, commandName, input }) => {
      calls.push({ name: commandName, input });
      const result = commandName === "conversation.submit" ? await (options.admit ?? row("queued", 1))
        : (input as { action: string }).action === "reconcile" && options.reconcile ? options.reconcile
        : await (options.cancel ?? row("cancelled", 5));
      const at = new Date().toISOString();
      emit({ kind: "command.receipt", receipt: { requestId, commandName, observedAt: at, status: "completed", result } });
      return { requestId, commandName, status: "accepted", acceptedAt: at };
    },
  });
  const client = new StudioClientImpl(transport);
  clients.push(client);
  await outbox.connect(client);
  const send = (value = input, draft = snapshot) => outbox.submit(client, value, draft, () => {}, true);
  return { send, client, book, outbox, persistence, calls, push: (entry: OutboxEntry) => emit({ kind: "conversation.outbox.changed", entry }) };
}

it("sends a direct steer even while a next-turn upload is in flight, retaining the rich draft until confirmation", async () => {
  const admit = Promise.withResolvers<OutboxEntry>();
  const { outbox, send, calls, book, push } = await fixture({ admit: admit.promise });
  const sessionId = "live" as NonNullable<OutboxEntry["sessionId"]>;
  const next = { id: "next", workspaceId, sessionId, preferences: {}, prompt: input.prompt };
  const rich = snapshotFromRichText(["look at ", { type: "mention", category: "file", url: "file://readme", label: "readme" }]);
  const direct = { ...next, id: "direct", steer: true as const, prompt: promptInputFromSnapshot(rich) };
  send(next);
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  send(direct, rich);
  await vi.waitFor(() => expect(calls[1]?.input).toEqual(direct));
  push({ id: direct.id, workspaceId, sessionId, steering: "admitted", phase: "unknown", revision: 1 });
  expect(book.getRecord(direct.id)?.submission?.steer).toBe(true);
  expect(book.get(direct.id)?.richText).toEqual(rich.richText);
  push({ id: direct.id, workspaceId, sessionId, phase: "submitted", revision: 2, itemId: "row" });
  expect(book.get(direct.id)).toBeUndefined();
  expect(outbox.read().map(item => item.entry.id)).toEqual([next.id]);
  admit.resolve({ id: next.id, workspaceId, sessionId, phase: "queued", revision: 1 });
});

it("withdraws an unsent local message without contacting the Host and protects it until handback", async () => {
  const { send, book, calls, outbox } = await fixture();
  send();
  expect(book.pendingSubmissions()[0]?.key).toBe(input.id);
  await outbox.control(input.id, "cancel");
  expect(calls).toEqual([]);
  expect(outbox.read()[0]?.entry.phase).toBe("cancelled");
  expect(book.get(input.id)).toEqual(snapshot);
  outbox.returned(input.id);
  expect(book.get(input.id)).toBeUndefined();
});

it("waits for the Host when cancel overtakes an in-flight submit and rejects its late receipt", async () => {
  const admit = Promise.withResolvers<OutboxEntry>(), cancel = Promise.withResolvers<OutboxEntry>();
  const { outbox, send, calls, book } = await fixture({ admit: admit.promise, cancel: cancel.promise });
  send();
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  const decision = outbox.control(input.id, "cancel");
  expect(outbox.read()[0]?.cancelling).toBe(true);
  expect(outbox.read()[0]?.transfer).toBe("flight");
  expect(calls[1]?.input).toEqual({ id: input.id, action: "cancel", target: { workspaceId, draftId: input.draftId } });
  expect(book.get(input.id)).toEqual(snapshot);
  cancel.resolve(row("cancelled", 7));
  expect((await decision)?.phase).toBe("cancelled");
  admit.resolve(row("preparing", 1));
  await new Promise(resolve => setTimeout(resolve, 5));
  expect(outbox.read()[0]?.entry.phase).toBe("cancelled");
  expect(calls).toHaveLength(2);
});

it("keeps a dispatch winner visible until its own authoritative receipt, despite a stale baseline", async () => {
  const list = Promise.withResolvers<OutboxEntry[]>(), cancel = Promise.withResolvers<OutboxEntry>();
  const { outbox, book, send, push } = await fixture({ cancel: cancel.promise, list: () => list.promise });
  send();
  await vi.waitFor(() => expect(outbox.read()[0]?.transfer).toBe("host"));
  const decision = outbox.control(input.id, "cancel");
  push(row("dispatching", 6));
  cancel.resolve(row("dispatching", 6));
  await decision;
  list.resolve([row("preparing", 3)]);
  push(row("queued", 5));
  await Promise.resolve();
  expect(outbox.read()[0]?.entry.phase).toBe("dispatching");
  expect(outbox.read()[0]?.cancelling).toBe(false);
  expect(book.get(input.id)).toEqual(snapshot);
  push(row("submitted", 7));
  push(row("preparing", 2));
  expect(outbox.read()).toEqual([]);
  expect(book.get(input.id)).toBeUndefined();
});

it("never submits partial images and keeps a second independently editable draft", async () => {
  const { persistence, send, book, outbox, calls } = await fixture();
  vi.spyOn(persistence, "putBlob").mockRejectedValue(new Error("quota"));
  const photo = snapshotFromDoc({ nodes: [{ type: "chip", chip: { kind: "image", id: "one", label: "图1",
    image: { type: "image", mimeType: "image/png", data: "AQID" } } }] });
  send({ ...input, prompt: { text: photo.text, images: photo.images } }, photo);
  book.set("draft", snapshotFromText("second draft"), { kind: "new-chat", workspaceId });
  await vi.waitFor(() => expect(outbox.read()[0]?.problem).toBe("storage"));
  expect(book.get(input.id)?.images).toEqual(photo.images);
  expect(book.get("draft")?.text).toBe("second draft");
  expect(calls).toEqual([]);
});

it("does not promote a legacy positional confirmation to a durable receipt", async () => {
  const { send, book, outbox } = await fixture({ legacy: true, admit: Promise.resolve(row("submitted", 1)) });
  send();
  await vi.waitFor(() => expect(outbox.read()[0]?.entry.phase).toBe("unknown"));
  expect(book.get(input.id)).toEqual(snapshot);
  expect(outbox.canReconcile).toBe(false);
  await outbox.control(input.id, "remove");
  expect(book.get(input.id)).toBeUndefined();
});

it("a lost acceptance stays unknown across a new baseline and never auto-replays", async () => {
  const admit = Promise.withResolvers<OutboxEntry>();
  const { client, book, outbox, send, calls } = await fixture({ admit: admit.promise });
  send();
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  client.transportLost("test");
  await client.resync();
  admit.resolve(row("queued", 2));
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(outbox.read()[0]?.entry.phase).toBe("unknown");
  expect(book.get(input.id)).toEqual(snapshot);
  expect(calls.map(call => call.name)).toEqual(["conversation.submit"]);
});

it("keeps the next draft and its unloaded photo when a worktree receipt beats local hydration", async () => {
  const persistence = createMemoryDraftPersistence();
  const before = createComposerDraftBook({ persistence });
  await before.hydrateMetadata();
  before.protectSubmission(input, snapshot);
  const next = snapshotFromDoc({ nodes: [
    { type: "text", value: "next draft " },
    { type: "chip", chip: { kind: "image", id: "two", label: "图1",
      image: { type: "image", mimeType: "image/png", data: "AQID" } } },
  ] });
  before.set("draft", next, { kind: "new-chat", workspaceId });
  await before.flush();
  before.dispose();
  const hydration = Promise.withResolvers<void>(), list = Promise.withResolvers<OutboxEntry[]>();
  const read = persistence.listRecords.bind(persistence);
  vi.spyOn(persistence, "listRecords").mockImplementationOnce(async target => { await hydration.promise; return read(target); });
  const { outbox, push, book, calls } = await fixture({ persistence, list: () => list.promise });
  const destination = { sessionId: "destination" as NonNullable<OutboxEntry["sessionId"]>,
    workspaceId: "worktree" as WorkspaceId, sourceWorkspaceId: workspaceId };
  push({ ...row("preparing", 4), ...destination });
  push({ ...row("submitted", 7), ...destination });
  hydration.resolve();
  await book.hydrateMetadata();
  list.resolve([{ ...row("preparing", 5), ...destination }]);
  await vi.waitFor(() => expect(book.getRecord("destination")?.kind).toBe("session"));
  expect(book.getRecord("destination")?.workspaceId).toBe("worktree");
  expect(book.getRecord(input.id)).toBeUndefined();
  expect(outbox.recoveredBinding(workspaceId, "draft")?.sessionId).toBe(destination.sessionId);
  expect(outbox.recoveredBinding("elsewhere", "draft")).toBeUndefined();
  expect((await book.ensureBlobsLoaded("destination"))?.images).toEqual(next.images);
  expect(outbox.read()).toEqual([]);
  expect(calls).toEqual([]);
  await book.flush();
  expect((await read()).map(row => row.key)).toEqual(["destination"]);
});

it("pauses the next message after cancellation and lets an explicit resume pass the delayed submit", async () => {
  const admit = Promise.withResolvers<OutboxEntry>();
  const { outbox, send, calls } = await fixture({ admit: admit.promise });
  const second = { ...input, id: "two", prompt: { text: "second" } };
  send();
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  send(second, snapshotFromText("second"));
  await outbox.control(input.id, "cancel");
  outbox.returned(input.id);
  expect(outbox.read()[0]?.entry).toMatchObject({ id: "two", phase: "paused" });
  expect(calls).toHaveLength(2);
  send(second, snapshotFromText("second"));
  await vi.waitFor(() => expect(calls).toHaveLength(3));
  expect(calls[2]?.input).toMatchObject({ id: "two" });
  admit.resolve(row("preparing", 1));
});

it("preserves a binding that arrives during a lost cancel and checks the unchanged Host revision", async () => {
  const admit = Promise.withResolvers<OutboxEntry>(), cancel = Promise.withResolvers<OutboxEntry>();
  const bound = { ...row("preparing", 3), sessionId: "bound" as NonNullable<OutboxEntry["sessionId"]> };
  const { outbox, send, calls, push } = await fixture({ admit: admit.promise, cancel: cancel.promise, reconcile: bound });
  send();
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  const decision = outbox.control(input.id, "cancel");
  push(bound);
  cancel.reject(new Error("cancel reply lost"));
  await expect(decision).rejects.toBeTruthy();
  expect(outbox.read()[0]?.entry).toMatchObject({ phase: "unknown", sessionId: "bound" });
  await outbox.control(input.id, "reconcile");
  expect(outbox.read()[0]?.entry).toEqual(bound);
  admit.resolve(row("queued", 1));
  expect(calls.filter(call => call.name === "conversation.submit")).toHaveLength(1);
});

it("never offers secret handles from the old process to the restored composer", async () => {
  const { outbox, client, send, book, calls } = await fixture();
  const draft = snapshotFromRichText(["use ", { type: "secret", id: "private-session-key", ephemeral: true }]);
  send({ ...input, prompt: promptInputFromSnapshot(draft) }, draft);
  await vi.waitFor(() => expect(outbox.read()[0]?.transfer).toBe("host"));
  client.transportLost("test");
  await client.resync();
  const recovered = outbox.read()[0]!;
  expect(recovered.problem).toBe("secret");
  expect(recovered.input).toBeUndefined();
  expect(recovered.snapshot?.text).toContain("use");
  expect(JSON.stringify(recovered.snapshot)).not.toContain("private-session-key");
  expect(book.get(input.id)).toBeDefined();
  expect(calls).toHaveLength(1);
});
