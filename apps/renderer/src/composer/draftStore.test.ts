import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RichTextPart } from "@omp-studio/studio-protocol";
import { __resetComposerDraftBooksForTests, createComposerDraftBook, sessionComposerDraftBook } from "./draftStore";
import { draftSessionInput } from "../workbench/draftSession";
import type { DraftSessionPreset } from "../conversationWorkspace/model";
import {
  DRAFT_RESCUE_BUDGET_BYTES, DRAFT_RESCUE_KEY, createMemoryDraftPersistence,
  getDefaultDraftPersistence, mergeRescueIntoPersistence, type DraftPersistence,
} from "./draftPersistence";
import {
  createDraftId, hasPersistableDraft, prepareImageBlobId, restorePersistedSnapshot, sanitizeForPersistence,
  type ComposerDraftRecord, type DraftRescueEntry, type PersistedDraftBlob, type PersistedDraftRecord,
} from "./draftSanitize";
import { snapshotFromRichText } from "./richTextAdapter";
import { snapshotFromDoc, snapshotFromText } from "./serialize";
import { emptySnapshot, type ComposerChip, type ComposerSnapshot, type PromptImage } from "./types";

beforeEach(() => { __resetComposerDraftBooksForTests(); localStorage.clear(); vi.useFakeTimers(); });
afterEach(() => { __resetComposerDraftBooksForTests(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const image = (data: string): PromptImage => ({ type: "image", mimeType: "image/png", data });
const pictureDraft = (data: string, text = "", id = "picture"): ComposerSnapshot => snapshotFromDoc({ nodes: [
  ...(text ? [{ type: "text" as const, value: text }] : []), { type: "chip", chip: { id, kind: "image", label: "图1", image: image(data) } },
] });
const memoryBook = (options: Parameters<typeof createComposerDraftBook>[0] = {}) => {
  const persistence = createMemoryDraftPersistence();
  return { persistence, book: createComposerDraftBook({ ...options, persistence }) };
};
function storedRecord(key: string, snapshot: ComposerSnapshot, fields: Partial<ComposerDraftRecord> = {}, blobId = "image-blob"): PersistedDraftRecord {
  return sanitizeForPersistence({ key, kind: "new-chat", targetId: null, snapshot, updatedAt: 10, ...fields }, () => blobId)!;
}
const rescueEntries = (): readonly DraftRescueEntry[] => JSON.parse(localStorage.getItem(DRAFT_RESCUE_KEY) ?? "[]") as readonly DraftRescueEntry[];

it("recovers an unconfirmed prompt with its image independently of the newer session draft", async () => {
  const { book, persistence } = memoryBook();
  book.set("prompt-1", pictureDraft("YWJj", "first"), { kind: "pending-prompt", promptSessionId: "saved", workspaceId: "workspace" });
  book.set("saved", snapshotFromText("second"));
  await book.flush();
  book.dispose();
  const restored = createComposerDraftBook({ persistence });
  await restored.hydrateMetadata();
  expect(restored.get("saved")?.text).toBe("second");
  expect(restored.getRecord("prompt-1")?.promptSessionId).toBe("saved");
  expect((await restored.ensureBlobsLoaded("prompt-1"))?.images[0]?.data).toBe("YWJj");
  restored.deleteSession("saved");
  expect(restored.get("prompt-1")).toBeUndefined();
});

it("restores a literal slash message without arming its command after restarting", async () => {
  const { book, persistence } = memoryBook();
  const snapshot = snapshotFromDoc({ literal: true, nodes: [{ type: "text", value: "/clear" }] });
  book.set("quote", snapshot, { kind: "pending-prompt", promptSessionId: "saved" });
  await book.flush();
  book.dispose();
  const restored = createComposerDraftBook({ persistence });
  await restored.hydrateMetadata();
  expect((await restored.ensureBlobsLoaded("quote"))?.doc).toEqual(snapshot.doc);
  restored.dispose();
});

describe("composer draft subscriptions", () => {
  it("keeps the legacy snapshot API and only publishes empty/nonempty boundaries", () => {
    const { book } = memoryBook(), listener = vi.fn(); book.subscribePresence(listener);
    const first = snapshotFromText("a"); book.set("session", first);
    expect(book.get("session")).toBe(first); expect(book.getRecord("session")?.kind).toBe("session");
    expect(listener).toHaveBeenCalledTimes(1);
    const presence = book.getPresenceSnapshot();
    for (const text of ["ab", "abc", "abcd"]) book.set("session", snapshotFromText(text));
    expect(listener).toHaveBeenCalledTimes(1); expect(book.getPresenceSnapshot()).toBe(presence);
    book.set("session", emptySnapshot()); expect(listener).toHaveBeenCalledTimes(2); expect(book.get("session")).toBeUndefined();
  });

  it("coalesces the first 20 title code points at 140ms and ignores later typing", async () => {
    const { book } = memoryBook(), listener = vi.fn(); book.subscribeNewChats(listener);
    book.set("draft", snapshotFromText("a"), { kind: "new-chat" });
    expect(listener).toHaveBeenCalledTimes(1); listener.mockClear();
    const rows = book.getNewChatsSnapshot();
    for (const text of ["ab", "abc", "abcd"]) book.set("draft", snapshotFromText(text), { kind: "new-chat" });
    expect(listener).not.toHaveBeenCalled(); expect(book.getNewChatsSnapshot()).toBe(rows);
    await vi.advanceTimersByTimeAsync(139); expect(listener).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1); expect(listener).toHaveBeenCalledTimes(1); expect(book.getNewChatsSnapshot()[0]?.titlePreview).toBe("abcd");
    book.set("draft", snapshotFromText("😀".repeat(20)), { kind: "new-chat" });
    await vi.advanceTimersByTimeAsync(140); listener.mockClear();
    for (let count = 21; count < 30; count++) book.set("draft", snapshotFromText("😀".repeat(count)), { kind: "new-chat" });
    await vi.advanceTimersByTimeAsync(500); expect(listener).not.toHaveBeenCalled();
    expect(Array.from(book.getNewChatsSnapshot()[0]!.titlePreview!)).toHaveLength(20);
  });

  it("uses the attachment name in titles across a restart and preserves literal marker text", async () => {
    const { book, persistence } = memoryBook();
    const clip: ComposerChip = { id: "clip", kind: "audio", name: "minutes.wav", label: "Audio1",
      atom: { type: "audio", n: 1, link: "local://attachment-clip.wav" } };
    const snapshot = snapshotFromDoc({ nodes: [{ type: "chip", chip: clip }, { type: "text", value: " $$AUD1$$" }] });
    book.set("draft", snapshot, { kind: "new-chat" });
    expect(book.getNewChatsSnapshot()[0]?.titlePreview).toBe("minutes.wav $$AUD1$$");
    await book.flush();
    book.dispose();
    const restored = createComposerDraftBook({ persistence });
    await restored.hydrateMetadata();
    expect(restored.getRecord("draft")?.titlePreview).toBe("minutes.wav $$AUD1$$");
    expect(restored.get("draft")?.text).toBe("$$AUD1$$ $$AUD1$$");
    restored.dispose();
  });

  it("publishes additions, removals and real reorders immediately", () => {
    const { book } = memoryBook(), listener = vi.fn(); book.subscribeNewChats(listener);
    book.set("a", snapshotFromText("first"), { kind: "new-chat" });
    book.set("b", snapshotFromText("second"), { kind: "new-chat" });
    expect(book.getNewChatsSnapshot().map(row => row.key)).toEqual(["b", "a"]);
    listener.mockClear(); book.set("a", snapshotFromText("first again"), { kind: "new-chat" });
    expect(listener).toHaveBeenCalledTimes(1); expect(book.getNewChatsSnapshot().map(row => row.key)).toEqual(["a", "b"]);
    book.deleteDraft("a"); expect(listener).toHaveBeenCalledTimes(2);
  });

  it("flushes ordinary text after 300ms", async () => {
    const { book, persistence } = memoryBook();
    book.set("session", snapshotFromText("typing"));
    await vi.advanceTimersByTimeAsync(299); expect(await persistence.listRecords()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1); expect((await persistence.listRecords())[0]?.text).toBe("typing");
  });
});

describe("safe persistence projection", () => {
  it("recursively strips both ephemeral representations, nested paste secrets, mode and transient refs", async () => {
    const { book, persistence } = memoryBook();
    const rich: RichTextPart[] = ["body ", { type: "paste", n: 9, ref: 90, content: [
      [{ type: "secret", id: "nested-private", ephemeral: true }], { type: "paste", n: 7, ref: 7, content: [
        ["kept ", { type: "secret", id: "deep-private", ephemeral: true }], { type: "secret", id: "deploy", ref: "old-ref" },
        { type: "image", n: 1, ref: 5, blob: "nested-image-bytes", link: "/image.png" },
      ] },
    ] }, { type: "paste", n: 10, content: [[{ type: "secret", id: "empty-private", ephemeral: true }]] },
    { type: "video", n: 6, ref: 88, blob: "video-bytes", link: "/clip.mp4" }];
    const snapshot = snapshotFromRichText(rich, { sessionId: "source", zh: true });
    const doc = { nodes: [...snapshot.doc.nodes,
      { type: "chip" as const, chip: { id: "atom-private", kind: "secret" as const, label: "private", atom: { type: "secret" as const, id: "atom-private", ephemeral: true } } },
      { type: "chip" as const, chip: { id: "mode", kind: "mode" as const, label: "Plan" } },
    ] };
    const original = snapshotFromDoc(doc); book.set("draft", original, { kind: "new-chat" }); await book.flush();
    expect(book.get("draft")).toBe(original); // Runtime memory remains complete.
    const stored = (await persistence.listRecords())[0]!, json = JSON.stringify(stored);
    for (const forbidden of ["nested-private", "deep-private", "empty-private", "atom-private", "ephemeral", "sessionRef", "old-ref", "nested-image-bytes", "video-bytes", '"kind":"mode"']) expect(json).not.toContain(forbidden);
    expect(json).toContain("deploy"); expect(json).toContain("/clip.mp4");
    const pastes = stored.doc.nodes.filter(node => node.type === "chip" && node.chip.kind === "paste");
    expect(pastes).toHaveLength(1); expect(pastes[0]).toMatchObject({ chip: { atom: { n: 1, content: [{ type: "paste", n: 1 }] } } });
  });

  it("keeps ephemeral/mode-only drafts in memory and never touches the rescue slot", async () => {
    const { book, persistence } = memoryBook();
    const get = vi.spyOn(Storage.prototype, "getItem"), put = vi.spyOn(Storage.prototype, "setItem");
    const snapshot = snapshotFromRichText({ type: "secret", id: "private", ephemeral: true });
    book.set("secret-only", snapshot, { kind: "new-chat" });
    book.set("mode-only", snapshotFromDoc({ nodes: [{ type: "chip", chip: { id: "mode", kind: "mode", label: "Plan" } }] }), { kind: "new-chat" });
    expect(book.get("secret-only")).toBe(snapshot); expect(book.hasPersistableDraft("secret-only")).toBe(false);
    expect(book.getPresenceSnapshot().size).toBe(0); expect(book.getNewChatsSnapshot()).toEqual([]);
    expect(hasPersistableDraft(book.get("mode-only"))).toBe(false);
    await book.flush(); window.dispatchEvent(new Event("pagehide")); window.dispatchEvent(new Event("beforeunload"));
    expect(await persistence.listRecords()).toEqual([]); expect(get).not.toHaveBeenCalled(); expect(put).not.toHaveBeenCalled();
  });

  it("round-trips all persistent capsule kinds and localizes display labels without changing identity", () => {
    const chips: ComposerChip[] = [
      { id: "secret", kind: "secret", label: "@s:deploy", secretAtom: { kind: "secret", id: "deploy" } },
      { id: "video", kind: "video", label: "视频8", path: "/clip.mp4", atom: { type: "video", n: 8, ref: 9, link: "/clip.mp4" } },
      { id: "paste", kind: "paste", label: "粘贴8", atom: { type: "paste", n: 8, content: "pasted" } },
      ...(["file", "dir", "skill", "agent", "model", "github", "git-commit", "browser"] as const).map(kind => ({ id: kind, kind, label: kind, path: kind, name: kind })),
      { id: "session", kind: "session", label: "会话", sessionReference: { sessionId: "session-source", messages: [{ role: "user", text: "excerpt" }] } },
      { id: "disk-image", kind: "image", label: "photo.png", path: "/photo.png" },
      { id: "clipboard", kind: "image", label: "图1", image: image("original-image") },
    ];
    const record = storedRecord("draft", snapshotFromDoc({ nodes: chips.map(chip => ({ type: "chip", chip })) }));
    const blob: PersistedDraftBlob = { blobId: "image-blob", mimeType: "image/png", data: "original-image", bytes: 14 };
    const en = restorePersistedSnapshot(record, new Map([[blob.blobId, blob]]), false);
    const zh = restorePersistedSnapshot(record, new Map([[blob.blobId, blob]]), true);
    expect(en.doc.nodes.map(node => node.type === "chip" && node.chip.id)).toEqual(chips.map(chip => chip.id));
    expect(en.images).toEqual(zh.images); expect(en.text).toBe(zh.text);
    expect(en.doc.nodes).toContainEqual(expect.objectContaining({ chip: expect.objectContaining({ id: "paste", label: "Paste1" }) }));
    expect(zh.doc.nodes).toContainEqual(expect.objectContaining({ chip: expect.objectContaining({ id: "clipboard", label: "图1" }) }));
  });

  it("uses deterministic content hashes and valid UUIDv4 in a non-HTTPS context", async () => {
    vi.stubGlobal("crypto", {});
    const first = prepareImageBlobId(image("same")), second = prepareImageBlobId(image("same")), other = prepareImageBlobId(image("different"));
    expect(await first.settled).toBe(await second.settled); expect(first.blobId).not.toBe(other.blobId);
    const ids = Array.from({ length: 8 }, createDraftId);
    for (const id of ids) expect(id).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/u);
    expect(new Set(ids).size).toBe(8);
  });
});

describe("protected outbox drafts", () => {
  const input = { id: "submit-1", workspaceId: "project" as never, draftId: "draft", preferences: { model: "test/model", manual: true },
    prompt: { text: "send" } };
  it("retains an inactive target's pending bodies and photos across both budgets until explicit release", async () => {
    const { persistence, book } = memoryBook({ maxImageBytes: 2, targetId: "remote" });
    const prompt = pictureDraft("AAABBB", "send");
    book.protectSubmission(input, prompt);
    book.setActiveOwner("next");
    await book.confirmSubmission(input.id);
    const ref = (await persistence.listRecords())[0]!.blobIds[0]!;
    book.dispose();
    const local = createComposerDraftBook({ persistence, maxImageBytes: 2 });
    for (let index = 0; index < 208; ++index) local.set("other-" + index, snapshotFromText("value-" + index));
    await local.flush();
    expect((await persistence.listRecords()).length).toBe(200);
    expect((await persistence.readBlob(ref))?.data).toBe("AAABBB");
    expect(local.pendingSubmissions()).toEqual([]);
    const restored = createComposerDraftBook({ targetId: "remote", persistence, maxImageBytes: 2 });
    await restored.hydrateMetadata();
    const row = restored.pendingSubmissions()[0]!;
    expect(row.submission).toMatchObject({ draftId: "draft", workspaceId: "project", preferences: input.preferences });
    expect((await restored.ensureBlobsLoaded(row.key))?.images).toEqual(prompt.images);
    restored.deleteDraft(row.key);
    await restored.flush();
    expect(await persistence.readBlob(ref)).toBeUndefined();
  });

  it("verifies every photo before transfer, keeps its original on failure and never silently restores partial content", async () => {
    const { persistence, book } = memoryBook();
    const original = persistence.putBlob;
    vi.spyOn(persistence, "putBlob").mockImplementation(async row => {
      if (row.data === "missing") throw new Error("quota");
      await original(row);
    });
    const prompt = snapshotFromDoc({ nodes: [
      ...pictureDraft("first", "send", "first").doc.nodes, ...pictureDraft("missing", "", "second").doc.nodes,
    ] });
    book.protectSubmission(input, prompt);
    book.setActiveOwner("newer");
    await expect(book.confirmSubmission(input.id)).rejects.toThrow();
    await book.flush();
    await expect(book.confirmSubmission(input.id)).rejects.toThrow();
    expect(book.get(input.id)?.images.map(image => image.data)).toEqual(["first", "missing"]);
    const restored = createComposerDraftBook({ persistence });
    await restored.hydrateMetadata();
    await expect(restored.ensureBlobsLoaded(input.id)).rejects.toThrow();
    expect(restored.get(input.id)?.images).toHaveLength(2);
    vi.restoreAllMocks();
    book.protectSubmission(input, prompt);
    await book.confirmSubmission(input.id);
    expect((await restored.ensureBlobsLoaded(input.id))?.images).toEqual(prompt.images);
  });

  it("retains a warning when the only content was temporary, never the process-local secret", async () => {
    const { persistence, book } = memoryBook();
    const atom = { type: "secret" as const, ephemeral: true, id: "temporary-user-secret", ref: "transient-ref" };
    const value = snapshotFromRichText([atom]);
    book.protectSubmission({ ...input, prompt: { text: "temporary-user-secret", richText: [atom] } }, value);
    await book.confirmSubmission(input.id);
    expect(book.get(input.id)).toEqual(value);
    const records = await persistence.listRecords();
    expect(JSON.stringify(records)).not.toMatch(/temporary-user-secret|transient-ref/u);
    expect(records[0]?.submission?.needsSecret).toBe(true);
    expect(records[0]?.doc.nodes).toHaveLength(0);
  });
});

describe("attachment storage and recovery", () => {
  it("persists every draft's prose after a pending image write fails and drops only the missing image on recovery", async () => {
    const { book, persistence } = memoryBook(), pending = Promise.withResolvers<void>();
    vi.spyOn(persistence, "putBlob").mockReturnValue(pending.promise);
    const body = "image draft body survives ";
    book.set("text", snapshotFromText("plain draft survives"));
    book.set("image", pictureDraft("unwritten-image-bytes", body), { kind: "new-chat" });
    const flushing = book.flush();
    expect(await persistence.listRecords()).toEqual([]);
    pending.reject(new Error("Image storage unavailable"));
    await expect(flushing).resolves.toBeUndefined();
    expect((await persistence.listRecords()).map(record => [record.key, record.text])).toEqual([
      ["text", "plain draft survives"], ["image", `${body}[图1]`],
    ]);
    expect(await persistence.listBlobMetadata()).toEqual([]);
    book.dispose();

    const restored = createComposerDraftBook({ persistence });
    await restored.hydrateMetadata(false);
    await restored.ensureBlobsLoaded("image", false);
    expect(restored.get("text")?.text).toBe("plain draft survives");
    expect(restored.get("image")?.text).toBe(body);
    expect(restored.get("image")?.images).toEqual([]);
    await restored.flush();
    expect((await persistence.listRecords()).find(record => record.key === "image")).toMatchObject({ text: body, blobIds: [] });
    restored.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("writes images immediately, caches SHA by image identity and deduplicates their final blob", async () => {
    const digest = vi.fn(async () => new Uint8Array(32).fill(3).buffer); vi.stubGlobal("crypto", { subtle: { digest } });
    const { book, persistence } = memoryBook(); const snapshot = pictureDraft("payload");
    book.set("draft", snapshot, { kind: "new-chat" });
    expect(await persistence.listBlobMetadata()).toHaveLength(1); expect(await persistence.listRecords()).toEqual([]);
    for (const text of ["a", "ab", "abc"]) book.set("draft", snapshotFromDoc({ nodes: [...snapshot.doc.nodes, { type: "text", value: text }] }), { kind: "new-chat" });
    await book.flush(); expect(digest).toHaveBeenCalledTimes(1);
    const rows = await persistence.listRecords(); expect(JSON.stringify(rows)).not.toContain("payload");
    expect(rows[0]?.blobIds[0]).toMatch(/^sha256-/u); expect(await persistence.listBlobMetadata()).toHaveLength(1);
  });

  it("uses an already-written stable blob reference while SHA is still pending at pagehide", async () => {
    const digest = Promise.withResolvers<ArrayBuffer>(); vi.stubGlobal("crypto", { subtle: { digest: vi.fn(() => digest.promise) } });
    const { book, persistence } = memoryBook(); book.set("draft", pictureDraft("large-image-bytes"), { kind: "new-chat" });
    window.dispatchEvent(new Event("pagehide"));
    const entry = rescueEntries()[0]; expect(entry?.op).toBe("put");
    if (entry?.op !== "put") throw new Error("Expected rescue draft");
    expect(JSON.stringify(entry)).not.toContain("large-image-bytes"); expect(await persistence.readBlob(entry.record.blobIds[0]!)).toBeDefined();
    digest.resolve(new Uint8Array(32).fill(4).buffer); await book.flush();
    expect(localStorage.getItem(DRAFT_RESCUE_KEY)).toBeNull(); expect(await persistence.listBlobMetadata()).toHaveLength(1);
  });

  it("hydrates only metadata, then loads original images on demand", async () => {
    const { book, persistence } = memoryBook(); book.set("draft", pictureDraft("original"), { kind: "new-chat", workspaceId: "workspace" }); await book.flush(); book.dispose();
    const readBlob = vi.spyOn(persistence, "readBlob"), listBlobs = vi.spyOn(persistence, "listBlobMetadata");
    const restored = createComposerDraftBook({ persistence }); const listener = vi.fn(); restored.subscribePresence(listener);
    expect(restored.hydrated).toBe(false); await restored.hydrateMetadata(false);
    expect(restored.hydrated).toBe(true); expect(listener).toHaveBeenCalledTimes(1);
    expect(readBlob).not.toHaveBeenCalled(); expect(listBlobs).not.toHaveBeenCalled();
    expect(restored.hasPersistableDraft("draft")).toBe(true); expect(restored.get("draft")?.images[0]?.data).toBe("");
    expect(restored.get("draft")?.doc.nodes[0]).toMatchObject({ chip: { id: "picture", label: "Img1" } });
    await restored.ensureBlobsLoaded("draft", false); expect(restored.get("draft")?.images[0]?.data).toBe("original");
    expect(restored.getRecord("draft")?.pendingBlobIds).toBeUndefined(); expect(readBlob).toHaveBeenCalledTimes(1);
  });

  it("preserves edited prose, private chips and the old blobId while a placeholder is loading", async () => {
    const { book, persistence } = memoryBook(); book.set("draft", pictureDraft("original", "before "), { kind: "new-chat" }); await book.flush(); book.dispose();
    const originalRead = persistence.readBlob.bind(persistence), pending = Promise.withResolvers<PersistedDraftBlob | undefined>();
    const stored = (await persistence.listRecords())[0]!; const blob = await originalRead(stored.blobIds[0]!);
    vi.spyOn(persistence, "readBlob").mockReturnValue(pending.promise); const putBlob = vi.spyOn(persistence, "putBlob");
    const restored = createComposerDraftBook({ persistence }); await restored.hydrateMetadata(false);
    const loading = restored.ensureBlobsLoaded("draft", false), placeholder = restored.get("draft")!;
    const secret = snapshotFromRichText({ type: "secret", id: "new-private", ephemeral: true }).doc.nodes[0]!;
    restored.set("draft", snapshotFromDoc({ nodes: [...placeholder.doc.nodes, { type: "text", value: "new prose" }, secret] }), { kind: "new-chat" });
    await restored.flush(); expect(putBlob).not.toHaveBeenCalled(); expect((await persistence.listRecords())[0]?.blobIds).toEqual(stored.blobIds);
    pending.resolve(blob); await loading;
    expect(restored.get("draft")?.text).toContain("new prose"); expect(restored.get("draft")?.images[0]?.data).toBe("original");
    expect(restored.get("draft")?.doc.nodes).toContainEqual(expect.objectContaining({ type: "chip", chip: expect.objectContaining({ id: secret.type === "chip" ? secret.chip.id : "", label: "Session secret", secretAtom: { kind: "secret", id: "new-private", ephemeral: true } }) }));
  });

  it("does not restore an image the user removed or replaced before its bytes arrived", async () => {
    const { book, persistence } = memoryBook(); book.set("draft", pictureDraft("original"), { kind: "new-chat" }); await book.flush(); book.dispose();
    const pending = Promise.withResolvers<PersistedDraftBlob | undefined>(); vi.spyOn(persistence, "readBlob").mockReturnValue(pending.promise);
    const restored = createComposerDraftBook({ persistence }); await restored.hydrateMetadata(); const loading = restored.ensureBlobsLoaded("draft");
    restored.set("draft", pictureDraft("replacement", "edited "), { kind: "new-chat" });
    pending.resolve({ blobId: "old", mimeType: "image/png", data: "original", bytes: 8 }); await loading;
    expect(restored.get("draft")?.images[0]?.data).toBe("replacement"); expect(restored.get("draft")?.text).toContain("edited");
  });

  it("removes only missing clipboard images, preserves disk paths and renumbers surviving image labels", async () => {
    const persistence = createMemoryDraftPersistence();
    const doc = snapshotFromDoc({ nodes: [
      { type: "chip", chip: { id: "missing", kind: "image", label: "图1", image: image("missing") } },
      { type: "chip", chip: { id: "kept", kind: "image", label: "图2", image: image("kept") } },
      { type: "chip", chip: { id: "disk", kind: "image", label: "disk.png", path: "/disk.png", image: image("missing") } },
    ] });
    const record = sanitizeForPersistence({ key: "draft", kind: "new-chat", targetId: null, snapshot: doc, updatedAt: 1 }, value => value.data)!;
    await persistence.putRecord(record); await persistence.putBlob({ blobId: "kept", mimeType: "image/png", data: "kept", bytes: 4 });
    const book = createComposerDraftBook({ persistence }); await book.hydrateMetadata(false); await book.ensureBlobsLoaded("draft", false);
    expect(book.get("draft")?.doc.nodes).toHaveLength(2); expect(book.get("draft")?.doc.nodes[0]).toMatchObject({ chip: { id: "kept", label: "Img1" } });
    expect(book.get("draft")?.text).toBe("[图1]@/disk.png"); expect(book.get("draft")?.text).not.toContain("@Img");
  });

  it("unloads nonactive persisted originals and reloads them through the small image LRU", async () => {
    const { book, persistence } = memoryBook({ imageCacheBytes: 4 });
    book.set("one", pictureDraft("1111"), { kind: "new-chat" }); await book.flush();
    book.set("two", pictureDraft("2222"), { kind: "new-chat" }); await book.flush();
    book.setActiveOwner("two"); expect(book.get("one")?.images[0]?.data).toBe("");
    const read = vi.spyOn(persistence, "readBlob"); book.setActiveOwner("one"); await book.ensureBlobsLoaded("one");
    book.setActiveOwner("two"); await book.ensureBlobsLoaded("two"); book.setActiveOwner("one"); await book.ensureBlobsLoaded("one");
    expect(read).toHaveBeenCalledTimes(3); expect(book.get("one")?.images[0]?.data).toBe("1111");
  });

  it("evicts old image bytes while retaining text and the active owner's image", async () => {
    const { book, persistence } = memoryBook({ maxImageBytes: 4 });
    book.set("old", pictureDraft("1111", "old prose "), { kind: "new-chat" }); await book.flush();
    book.set("active", pictureDraft("2222", "new prose "), { kind: "new-chat" }); await book.flush();
    expect(book.get("old")?.text).toBe("old prose "); expect(book.get("old")?.images).toEqual([]);
    expect(book.get("active")?.images[0]?.data).toBe("2222"); expect(await persistence.listBlobMetadata()).toHaveLength(1);
  });

  it("protects a different target's immediate blob before its metadata flush", async () => {
    const persistence = createMemoryDraftPersistence(), local = createComposerDraftBook({ persistence }), remote = createComposerDraftBook({ persistence, targetId: "ssh" });
    local.set("local", snapshotFromText("first")); await local.flush();
    remote.set("remote", pictureDraft("remote-image"), { kind: "new-chat" });
    local.set("local", snapshotFromText("second")); await local.flush();
    expect(await persistence.listBlobMetadata()).toHaveLength(1); await remote.flush();
    const record = (await persistence.listRecords("ssh"))[0]!;
    expect(await persistence.readBlob(record.blobIds[0]!)).toMatchObject({ data: "remote-image" });
  });

  it("caps records at 200, protects the active owner and reclaims orphan blobs", async () => {
    const { book, persistence } = memoryBook();
    book.set("old", pictureDraft("old-bytes"), { kind: "new-chat" });
    for (let index = 0; index < 200; index++) book.set(`draft-${index}`, snapshotFromText(`body ${index}`), { kind: "new-chat" });
    await book.flush(); expect(await persistence.listRecords()).toHaveLength(200);
    expect(book.get("old")).toBeUndefined(); expect(book.get("draft-199")).toBeDefined(); expect(await persistence.listBlobMetadata()).toEqual([]);
  });
});

describe("draft lifecycle and rescue", () => {
  it("keeps an early-created session as a new-chat alias until history promotion", async () => {
    const { book, persistence } = memoryBook();
    book.bindSession("draft", "empty-session"); book.set("draft", snapshotFromText("unsent"), { kind: "new-chat", preset: { thinking: "high" }, noContextFiles: true });
    book.attachWorkspace("draft", "workspace"); expect(book.get("empty-session")).toBe(book.get("draft"));
    expect(book.getPresenceSnapshot()).toEqual(new Set(["draft", "empty-session"])); await book.flush(); book.dispose();
    const restored = createComposerDraftBook({ persistence }); await restored.hydrateMetadata();
    expect(restored.getNewChatsSnapshot()[0]).toMatchObject({ key: "draft", boundSessionId: "empty-session", workspaceId: "workspace", preset: { thinking: "high" }, noContextFiles: true });
    restored.promoteToHistory("empty-session"); expect(restored.getNewChatsSnapshot()).toEqual([]); expect(restored.getRecord("empty-session")?.kind).toBe("session");
    await restored.flush(); expect((await persistence.listRecords()).map(row => row.key)).toEqual(["empty-session"]);
    const privateNext = snapshotFromRichText([{ type: "secret", id: "e-next", n: 1, ephemeral: true }], { zh: true });
    restored.bindSession("private-next", "private-session"); restored.set("private-next", privateNext, { kind: "new-chat", workspaceId: "workspace" });
    restored.promoteToHistory("private-session");
    expect(restored.get("private-session")).toBe(privateNext);
    expect(restored.hasPersistableDraft("private-session")).toBe(false);
    expect(restored.getNewChatsSnapshot()).toEqual([]);
    await restored.flush(); expect((await persistence.listRecords()).map(row => row.key)).toEqual(["empty-session"]);
  });

  it("merges all target rescue entries and retains deletion tombstones", async () => {
    const persistence = createMemoryDraftPersistence();
    const local = createComposerDraftBook({ persistence }), remote = createComposerDraftBook({ persistence, targetId: "ssh" });
    local.set("same", snapshotFromText("local"), { kind: "new-chat" }); remote.set("same", snapshotFromText("remote"), { kind: "new-chat" });
    local.set("deleted", snapshotFromText("gone"), { kind: "new-chat" }); await local.flush();
    local.set("same", snapshotFromText("local newer"), { kind: "new-chat" }); local.deleteDraft("deleted");
    window.dispatchEvent(new Event("pagehide")); window.dispatchEvent(new Event("beforeunload"));
    expect(rescueEntries()).toHaveLength(3); expect(rescueEntries().filter(entry => entry.op === "delete")).toHaveLength(1);
    __resetComposerDraftBooksForTests(); await mergeRescueIntoPersistence(persistence);
    const rows = await persistence.listRecords(); expect(rows.map(row => [row.targetId, row.text])).toEqual(expect.arrayContaining([[null, "local newer"], ["ssh", "remote"]]));
    expect(rows.some(row => row.key === "deleted")).toBe(false); expect(localStorage.getItem(DRAFT_RESCUE_KEY)).toBeNull();
  });

  it("rescues every target when the document becomes hidden", () => {
    const persistence = createMemoryDraftPersistence(), local = createComposerDraftBook({ persistence }), remote = createComposerDraftBook({ persistence, targetId: "ssh" });
    local.set("local", snapshotFromText("local")); remote.set("remote", snapshotFromText("remote"));
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden"); document.dispatchEvent(new Event("visibilitychange"));
    expect(rescueEntries().filter(entry => entry.op === "put").map(entry => entry.record.targetId)).toEqual(expect.arrayContaining([null, "ssh"]));
  });

  it("retires a saved rescue put when a subsequent clear has already flushed", async () => {
    const { book, persistence } = memoryBook(); book.set("draft", snapshotFromText("old"), { kind: "new-chat" });
    window.dispatchEvent(new Event("pagehide")); expect(rescueEntries()).toHaveLength(1); await book.flush();
    book.set("draft", emptySnapshot()); await book.flush(); window.dispatchEvent(new Event("pagehide"));
    __resetComposerDraftBooksForTests(); await mergeRescueIntoPersistence(persistence);
    expect(await persistence.listRecords()).toEqual([]); expect(localStorage.getItem(DRAFT_RESCUE_KEY)).toBeNull();
  });

  it("does not resurrect a clear when the app exits before its 300ms deletion flush", async () => {
    const { book, persistence } = memoryBook(); book.set("draft", snapshotFromText("old"), { kind: "new-chat" }); await book.flush();
    book.set("draft", emptySnapshot()); window.dispatchEvent(new Event("beforeunload")); expect(rescueEntries()[0]?.op).toBe("delete");
    __resetComposerDraftBooksForTests(); await mergeRescueIntoPersistence(persistence); expect(await persistence.listRecords()).toEqual([]);
  });

  it("bounds rescue metadata to 256 KiB and gives tombstones priority", () => {
    const { book } = memoryBook();
    for (let index = 0; index < 120; index++) book.set(`put-${index}`, snapshotFromText("正文".repeat(800)), { kind: "new-chat" });
    for (let index = 0; index < 10; index++) { book.set(`delete-${index}`, snapshotFromText("gone"), { kind: "new-chat" }); book.deleteDraft(`delete-${index}`); }
    window.dispatchEvent(new Event("pagehide"));
    expect(new TextEncoder().encode(localStorage.getItem(DRAFT_RESCUE_KEY)!).byteLength).toBeLessThanOrEqual(DRAFT_RESCUE_BUDGET_BYTES);
    expect(rescueEntries().filter(entry => entry.op === "delete")).toHaveLength(10);
    expect(rescueEntries().length).toBeLessThan(130);
  });

  it("lets user edits and clears beat late metadata even when the disk clock is ahead", async () => {
    const persistence = createMemoryDraftPersistence(), pending = Promise.withResolvers<readonly PersistedDraftRecord[]>();
    const future = storedRecord("draft", snapshotFromText("old disk"), { updatedAt: Date.now() + 100_000 });
    await persistence.putRecord(future);
    const list = vi.spyOn(persistence, "listRecords").mockReturnValueOnce(pending.promise);
    const book = createComposerDraftBook({ persistence }); const loading = book.hydrateMetadata();
    await Promise.resolve(); await Promise.resolve(); book.set("draft", snapshotFromText("new user"), { kind: "new-chat" }); pending.resolve([future]); await loading;
    expect(book.get("draft")?.text).toBe("new user"); await book.flush(); expect((await persistence.listRecords())[0]?.text).toBe("new user");
    list.mockRestore();
    const cleared = createComposerDraftBook({ persistence }); cleared.set("draft", emptySnapshot()); await cleared.hydrateMetadata();
    expect(cleared.get("draft")).toBeUndefined(); await cleared.flush(); expect(await persistence.listRecords()).toEqual([]);
  });

  it("honors deletion of sessions and workspaces before metadata hydration, including bound drafts", async () => {
    const persistence = createMemoryDraftPersistence();
    for (const record of [storedRecord("session", snapshotFromText("old"), { kind: "session", workspaceId: "w" }),
      storedRecord("bound", snapshotFromText("bound"), { workspaceId: "w", boundSessionId: "empty" }),
      storedRecord("unbound", snapshotFromText("new"), { workspaceId: "removed" }),
      storedRecord("kept-session", snapshotFromText("history draft"), { kind: "session", workspaceId: "removed" })]) await persistence.putRecord(record);
    const book = createComposerDraftBook({ persistence }); book.deleteSession("session"); book.deleteSession("empty"); book.deleteWorkspace("removed", { includeSessions: false });
    await book.hydrateMetadata(); await book.flush();
    expect((await persistence.listRecords()).map(row => row.key)).toEqual(["kept-session"]);
    book.deleteWorkspace("removed", { includeSessions: true }); await book.flush(); expect(await persistence.listRecords()).toEqual([]);
  });

  it("forces preview to memory and never opens IDB or reads/writes localStorage", async () => {
    const open = vi.fn(); vi.stubGlobal("indexedDB", { open });
    const get = vi.spyOn(Storage.prototype, "getItem"), set = vi.spyOn(Storage.prototype, "setItem"), remove = vi.spyOn(Storage.prototype, "removeItem");
    const forbidden = { listRecords: vi.fn(() => { throw new Error("Preview leaked"); }) } as unknown as DraftPersistence;
    const book = createComposerDraftBook({ preview: true, persistence: forbidden });
    book.set("draft", pictureDraft("preview", "demo "), { kind: "new-chat" }); await book.hydrateMetadata(); await book.flush();
    window.dispatchEvent(new Event("pagehide")); window.dispatchEvent(new Event("beforeunload")); document.dispatchEvent(new Event("visibilitychange"));
    expect(open).not.toHaveBeenCalled(); expect(forbidden.listRecords).not.toHaveBeenCalled(); expect(get).not.toHaveBeenCalled(); expect(set).not.toHaveBeenCalled(); expect(remove).not.toHaveBeenCalled();
    expect(book.hydrated).toBe(true);
  });

  it("resets subscriptions and timers, with an explicit preserved-memory restart path", async () => {
    const persistence = getDefaultDraftPersistence(), book = sessionComposerDraftBook(null, false), listener = vi.fn();
    book.subscribePresence(listener); book.subscribeNewChats(listener); book.set("draft", snapshotFromText("persisted"), { kind: "new-chat" }); await book.flush();
    book.set("draft", snapshotFromText("not flushed"), { kind: "new-chat" }); listener.mockClear();
    __resetComposerDraftBooksForTests({ preservePersistence: true }); expect(vi.getTimerCount()).toBe(0);
    window.dispatchEvent(new Event("pagehide")); expect(localStorage.getItem(DRAFT_RESCUE_KEY)).toBeNull();
    const restarted = sessionComposerDraftBook(null, false); await restarted.hydrateMetadata();
    expect(restarted.get("draft")?.text).toBe("persisted"); expect(getDefaultDraftPersistence()).toBe(persistence); expect(listener).not.toHaveBeenCalled();
    __resetComposerDraftBooksForTests(); expect(getDefaultDraftPersistence()).not.toBe(persistence);
  });
});

describe("one-shot worktree choices", () => {
  const remote = {
    mode: "create", base: { kind: "remote", name: "origin/develop", expectedOid: "b".repeat(40) },
    branch: "review", keepChanges: false,
  } as const;
  const preset: DraftSessionPreset = {
    model: { selector: "test/model", roleId: null }, thinking: "high", approvalMode: "always-ask",
    worktree: { mode: "create", base: { kind: "head", expectedOid: "a".repeat(64) }, keepChanges: true, branch: "experiment" },
  };

  it("restores empty choices by target and draft without synthesizing content or changing a saved base", async () => {
    const { book, persistence } = memoryBook();
    const other = createComposerDraftBook({ targetId: "ssh", persistence });
    book.set("draft", emptySnapshot(), { kind: "new-chat", workspaceId: "p", preset: { worktree: remote } });
    book.set("second", emptySnapshot(), { kind: "new-chat", workspaceId: "p", preset });
    other.set("draft", emptySnapshot(), { kind: "new-chat", workspaceId: "p", preset: { worktree: { mode: "current" } } });
    expect(book.getRescueEntries()).toContainEqual(expect.objectContaining({ op: "put", record: expect.objectContaining({ key: "draft", preset: { worktree: remote } }) }));
    await book.flush(); await other.flush(); book.dispose(); other.dispose();

    const local = createComposerDraftBook({ persistence }), ssh = createComposerDraftBook({ targetId: "ssh", persistence });
    await local.hydrateMetadata(false); await ssh.hydrateMetadata(true);
    expect(local.hasPersistableDraft("draft")).toBe(true);
    expect(local.getPresenceSnapshot().has("draft")).toBe(false);
    expect(local.getNewChatsSnapshot()).toEqual([]);
    expect(local.getRecord("second")?.preset).toEqual(preset);
    expect(ssh.getRecord("draft")?.preset?.worktree).toEqual({ mode: "current" });
    local.setActiveOwner("second"); local.setActiveOwner("draft");
    local.set("draft", snapshotFromText("continue"));
    expect(local.getNewChatsSnapshot()[0]).toMatchObject({ key: "draft", workspaceId: "p", preset: { worktree: remote } });
    local.set("draft", emptySnapshot());
    expect(local.getRecord("draft")?.preset?.worktree).toEqual(remote);
    local.set("draft", emptySnapshot(), { preset: { thinking: "high" } });
    await local.flush();
    expect((await persistence.listRecords(null)).map(record => record.key)).toEqual(["second"]);
  });

  it("drops only the choice on project change, Chat conversion or binding, including a delayed restore", async () => {
    const { book, persistence } = memoryBook();
    for (const key of ["project", "chat", "bound", "late"]) {
      book.set(key, snapshotFromText("unsent"), { kind: "new-chat", workspaceId: "p", preset });
    }
    book.attachWorkspace("project", "p");
    expect(book.getRecord("project")?.preset).toEqual(preset);
    book.attachWorkspace("project", "other");
    book.set("chat", snapshotFromText("unsent"), { sessionKind: "chat", preset });
    book.bindSession("bound", "session");
    expect(book.getRecord("session")?.preset?.worktree).toBeUndefined();
    book.set("bound", snapshotFromText("unsent"), { preset });
    await book.flush(); book.dispose();
    const restored = createComposerDraftBook({ persistence });
    restored.clearWorktreeIntent("late");
    await restored.hydrateMetadata();
    await restored.flush();
    for (const key of ["project", "chat", "session", "late"]) {
      expect(restored.get(key)?.text).toBe("unsent");
      expect(restored.getRecord(key)?.preset).toEqual({ model: preset.model, thinking: "high", approvalMode: "always-ask" });
    }
  });

  it("removes an intent-only record at adoption while still routing new input through the session alias", async () => {
    const { book, persistence } = memoryBook();
    book.set("draft", emptySnapshot(), { kind: "new-chat", workspaceId: "p", preset });
    await book.flush();
    book.bindSession("draft", "session");
    await book.flush();
    expect(await persistence.listRecords()).toEqual([]);
    expect(book.hasPersistableDraft("draft")).toBe(false);
    book.set("draft", snapshotFromText("typed after binding"));
    expect(book.get("session")?.text).toBe("typed after binding");
    expect(book.getRecord("session")?.preset?.worktree).toBeUndefined();
  });

  it("never sends launch options in Agent or Chat session.create input", () => {
    expect(draftSessionInput(preset, { targetId: null, noContextFiles: true })).toStrictEqual({
      model: "test/model", thinking: "high", approvalMode: "always-ask", noContextFiles: true,
    });
    expect(draftSessionInput(preset, { targetId: null, sessionKind: "chat", chatSystemPrompt: { mode: "none" } })).toStrictEqual({
      model: "test/model", thinking: "high", sessionKind: "chat", chatSystemPrompt: { mode: "none" },
    });
    expect(draftSessionInput({ worktree: { mode: "current" } })).toStrictEqual({});
  });
});

it("restores prompt-only Chat settings without adding a sidebar draft until there is content", async () => {
  const { book, persistence } = memoryBook();
  book.set("chat", emptySnapshot(), { kind: "new-chat", sessionKind: "chat", chatSystemPrompt: { mode: "none" } });
  expect(book.getNewChatsSnapshot()).toEqual([]);
  expect(book.getPresenceSnapshot().has("chat")).toBe(false);
  expect(book.hasPersistableDraft("chat")).toBe(true);
  await book.flush();

  const restored = createComposerDraftBook({ persistence });
  await restored.hydrateMetadata(false);
  expect(restored.getRecord("chat")).toMatchObject({ sessionKind: "chat", chatSystemPrompt: { mode: "none" } });
  expect(restored.getNewChatsSnapshot()).toEqual([]);
  restored.set("chat", snapshotFromText("A first draft"));
  expect(restored.getNewChatsSnapshot()[0]).toMatchObject({
    sessionKind: "chat", chatSystemPrompt: { mode: "none" }, titlePreview: "A first draft",
  });
});
