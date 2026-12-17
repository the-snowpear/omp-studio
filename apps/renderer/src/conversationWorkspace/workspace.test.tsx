import { describe, expect, it, vi } from "vitest";
import { ConversationWorkspaceStore, WORKSPACE_STORAGE_KEY } from "./store";
import { conversationDockScope } from "./model";
import { sessionComposerDraftBook } from "../composer/draftStore";
import { snapshotFromText } from "../composer/serialize";
import { DockStore } from "../dock/store";
import { locatePanel } from "../dock/model";
import { PanelHosts } from "../dock/hosts";
import { createArchiveConfirmationFixture } from "../test/archiveConfirmationFixture";

const a = { targetId: null, workspaceId: "a", sessionId: "chat-a" };
const b = { targetId: "ssh-b", workspaceId: "b", sessionId: "chat-b" };
describe("conversation workspace", () => {
  it.each([{ targetId: "ssh-b" }, { workspaceId: "b" }, { sessionKind: "chat" }, { sessionId: "bound" }] as const)(
    "keeps intent through view changes but clears it when the same draft is reassigned: %o", patch => {
      const store = new ConversationWorkspaceStore(null, true);
      const ref = { targetId: null, workspaceId: "a", draftId: "worktree-choice" };
      const view = store.open(ref), doc = store.documentFor(view)!;
      const book = sessionComposerDraftBook(null, true);
      try {
        book.set(ref.draftId, snapshotFromText("unsent"), { kind: "new-chat", workspaceId: "a", preset: { thinking: "high", worktree: { mode: "current" } } });
        store.open(b); store.open(ref); store.float(view);
        store.updateDocument(doc.id, { title: "新对话" });
        expect(book.getRecord(ref.draftId)?.preset?.worktree).toEqual({ mode: "current" });
        store.updateDocument(doc.id, { ref: { ...doc.ref, ...patch } });
        expect(book.getRecord(ref.draftId)?.preset).toEqual({ thinking: "high" });
        expect(book.get(ref.draftId)?.text).toBe("unsent");
      } finally { book.deleteDraft(ref.draftId); }
    },
  );
  it("rejects directory and branch opens while archiving and closes a late binding on receipt", async () => {
    const fixture = createArchiveConfirmationFixture({ contexts: true });
    const client = fixture.createClient();
    const workspaceId = (await client.bootstrap()).selected.workspaceId!;
    const entry = (await client.query("history.list", { workspaceId })).entries[0]!;
    const ref = { targetId: null, workspaceId, sessionId: entry.sessionId! };
    const store = new ConversationWorkspaceStore(null);
    const view = store.open({ targetId: null, workspaceId, draftId: "pending" });
    const draft = store.documentFor(view)!;
    const archive = store.archive(null);
    fixture.hold();
    archive.start({ kind: "real", entry, workspaceId, streaming: false }, {
      readyClient: async () => client, activeWorkspaceId: workspaceId, marks: true,
    });
    try {
      await vi.waitFor(() => expect(fixture.commands.some(command => command.commandName === "session.archive")).toBe(true));
      expect(store.openFromDirectory(ref)).toBeNull();
      expect(store.requestPath(ref, { sessionId: ref.sessionId, leafId: "leaf", action: "switch", prompt: "" })).toBeNull();
      expect(store.documentFor(view)).toBe(draft);
      // A copied project can have identical session, thread and history IDs.
      const copy = { ...ref, workspaceId: "copied", threadId: entry.threadId, historyId: entry.historyId };
      expect(store.isArchiving(copy)).toBe(false);
      const copyView = store.open(copy, "float");
      store.updateDocument(draft.id, { ref });
      const other = store.openFromDirectory({ ...ref, targetId: "ssh" });
      fixture.release();
      await vi.waitFor(() => expect(store.getSnapshot().documents.some(doc => doc.id === draft.id)).toBe(false));
      expect(store.documentFor(other)?.ref.targetId).toBe("ssh");
      expect(store.documentFor(copyView)?.ref).toEqual(copy);
    } finally {
      fixture.release();
      await client.close();
    }
  });

  it("captures the displayed reading position before a selection reaches the window and sidebar", () => {
    const store = new ConversationWorkspaceStore(null), view = store.open(a), first = store.documentFor(view)!;
    store.hosts.bindView(view, first.id);
    const captures: string[] = [];
    const stop = store.hosts.onBeforeDetach(first.id, () => { captures.push(store.manager.get(view)!.content.documentId); });
    let capturedBeforePublication = false;
    const off = store.subscribe(() => { capturedBeforePublication = captures.length > 0; });
    store.openFromDirectory(b);
    expect(capturedBeforePublication).toBe(true);
    expect(captures).toEqual([first.id]);
    store.hosts.bindView(view, store.documentFor(view)!.id);
    expect(captures).toHaveLength(1);
    stop(); off();
  });

  it("keeps the mounted view key across main selection, float, dock and new draft", () => {
    const store = new ConversationWorkspaceStore(null);
    const view = store.open(a), first = store.mountedViews()[0]!;
    store.openFromDirectory({ ...a, sessionId: "next" });
    const selected = store.mountedViews()[0]!;
    expect(selected.key).toBe(first.key);
    expect(selected.document.id).not.toBe(first.document.id);
    store.float(view);
    expect(store.mountedViews()[0]?.key).toBe(first.key);
    const second = store.open(b, "float"), incoming = store.mountedViews().find(entry => entry.view?.id === second)!;
    store.dock(second);
    expect(store.mountedViews().find(entry => entry.view?.placement === "main")?.key).toBe(incoming.key);
    store.startDraftInView(second);
    expect(store.mountedViews().find(entry => entry.view?.placement === "main")?.key).toBe(incoming.key);
  });

  it("keeps only an independent tool owner after its document loses a conversation view", () => {
    const store = new ConversationWorkspaceStore(null);
    const view = store.open(a), document = store.documentFor(view)!;
    store.manager.register({ id: "tool", content: { kind: "tools", documentId: document.id, groupId: "tool" }, title: "Tool", minimum: { width: 280, height: 200 }, placement: "float", pin: "application", rect: { x: 0, y: 0, width: 400, height: 400 }, minimized: false, maximized: false });
    store.open({ ...a, sessionId: "next" });
    expect(store.mountedViews().find(entry => entry.document.id === document.id)).toMatchObject({ key: `tools:${document.id}` });
    expect(store.mountedViews().find(entry => entry.document.id === document.id)?.view).toBeUndefined();
    store.manager.remove("tool");
    expect(store.mountedViews().find(entry => entry.document.id === document.id)).toBeUndefined();
  });
  it.each(["float", "snap", "native"])("starts a draft in the source window and preserves its geometry (%s)", kind => {
    const store = new ConversationWorkspaceStore(null), dock = new DockStore(null);
    store.setGeometry({ x: 0, y: 0, width: 1600, height: 1000 }, { x: 100, y: 80, width: 1400, height: 900 });
    const first = store.open(a, "float"), owner = store.documentFor(first)!;
    if (kind === "snap") store.snapView(first, "halves", 0);
    if (kind === "native") store.setPin(first, "topmost");
    const local = dock.fork(conversationDockScope(owner.ref, owner.id, false));
    local.dispatch({ type: "move", panels: ["terminal"], target: { region: "right" } });
    store.hosts.registerTools(owner.id, new PanelHosts(), local);
    const other = store.open(b, "float"), before = store.getSnapshot().views.find(view => view.id === first)!;
    const snap = store.getSnapshot().snap, transfer = vi.fn();
    expect(store.startDraftInView(first, transfer)).toBe(first);
    const next = store.documentFor(first)!;
    expect(next.id).not.toBe(owner.id);
    expect(next.ref).toMatchObject({ targetId: a.targetId, workspaceId: a.workspaceId, draftId: expect.any(String) });
    expect(next.ref.sessionId).toBeUndefined();
    expect(store.getSnapshot().views.find(view => view.id === first)).toMatchObject({ rect: before.rect, placement: before.placement, pin: before.pin });
    expect(store.getSnapshot().views.find(view => view.id === other)?.documentId).not.toBe(next.id);
    expect(store.getSnapshot().snap).toBe(snap);
    expect(transfer).toHaveBeenCalledExactlyOnceWith(owner.id, next.id);
    const nextDock = dock.fork(conversationDockScope(next.ref, next.id, false));
    expect(locatePanel(nextDock.getSnapshot().layout, "terminal")?.region).toBe("right");
    expect(store.getSnapshot().documents.find(doc => doc.id === owner.id)?.ref).toEqual(a);
    nextDock.dispose(); local.dispose(); dock.dispose();
  });

  it("gives preview drafts independent dock identities while retaining the window", () => {
    const store = new ConversationWorkspaceStore(null, true), dock = new DockStore(null);
    const view = store.open({ targetId: null, workspaceId: "p0", previewProjectId: "p0", previewThreadId: "t1" }, "float");
    const source = store.documentFor(view)!, local = dock.fork(conversationDockScope(source.ref, source.id, true), true);
    local.dispatch({ type: "move", panels: ["terminal"], target: { region: "right" } });
    store.hosts.registerTools(source.id, new PanelHosts(), local);
    store.startDraftInView(view);
    const next = store.documentFor(view)!, scope = conversationDockScope(next.ref, next.id, true);
    expect(scope.session).toBe(next.ref.draftId);
    expect(scope.draft).toBe(true);
    const nextDock = dock.fork(scope, true);
    expect(locatePanel(nextDock.getSnapshot().layout, "terminal")?.region).toBe("right");
    nextDock.dispose(); local.dispose(); dock.dispose();
  });
  it("mounts only referenced documents while keeping identities for draft restoration", () => {
    const store = new ConversationWorkspaceStore(null);
    const first = store.open(a);
    const remembered = store.documentFor(first)!;
    for (let index = 0; index < 30; index++) store.openFromDirectory({ ...a, sessionId: `history-${index}` });
    expect(store.mountedDocuments()).toHaveLength(1);
    expect(store.getSnapshot().documents).toContain(remembered);
    store.openFromDirectory(a);
    expect(store.mountedDocuments()).toEqual([remembered]);
  });
  it("keeps a document mounted for its minimized conversation or an owned tool window", () => {
    const store = new ConversationWorkspaceStore(null);
    const first = store.open(a), firstDoc = store.documentFor(first)!;
    const second = store.open(b, "float"), secondDoc = store.documentFor(second)!;
    store.setWindow(second, { minimized: true });
    store.manager.register({ id: "owned-tool", content: { kind: "tools", documentId: firstDoc.id, groupId: "tool" }, title: "Tool", minimum: { width: 280, height: 200 }, placement: "float", pin: "application", rect: { x: 0, y: 0, width: 400, height: 400 }, minimized: false, maximized: false });
    const firstKey = store.mountedViews().find(entry => entry.document.id === firstDoc.id)!.key;
    store.close(first);
    expect(store.mountedDocuments()).toContain(firstDoc);
    expect(store.mountedDocuments()).toContain(secondDoc);
    expect(store.mountedViews().find(entry => entry.document.id === firstDoc.id)).toEqual({ key: firstKey, document: firstDoc });
    expect(store.getDiagnostics().retainedToolOwners).toBe(1);
    store.manager.remove("owned-tool");
    expect(store.mountedDocuments()).not.toContain(firstDoc);
    expect(store.getDiagnostics().retainedToolOwners).toBe(0);
  });
  it.each(["minimized", "native", "docked", "other workspace"])("opens sidebar sessions and project drafts in main with a %s conversation", kind => {
    const store = new ConversationWorkspaceStore(null);
    const main = store.open(a), other = store.open(b, "float");
    if (kind === "minimized") store.setWindow(other, { minimized: true });
    if (kind === "native") store.setPin(other, "window");
    if (kind === "docked") store.manager.dock(other);
    if (kind === "other workspace") { store.setPin(other, "workspace"); store.activate(main); }
    const before = store.manager.get(other);
    expect(store.openFromDirectory({ ...a, sessionId: "third" })).toBe(main);
    expect(store.openFromDirectory({ targetId: null, workspaceId: "a", draftId: "new" })).toBe(main);
    expect(store.manager.get(other)).toEqual(before);
    expect(store.getSnapshot().views).toHaveLength(2);
  });
  it("restores a minimized window across restart without routing the next selection into it", () => {
    let saved = "";
    const storage = { getItem: () => saved, setItem: (_key: string, value: string) => { saved = value; } };
    const store = new ConversationWorkspaceStore(storage);
    const first = store.open(a);
    store.float(first);
    store.setWindow(first, { minimized: true });
    store.flush();
    const restored = new ConversationWorkspaceStore(storage);
    const next = restored.openFromDirectory(b)!;
    expect(restored.manager.get(next)?.placement).toBe("main");
    expect(restored.manager.get(first)).toMatchObject({ placement: "float", minimized: true });
    expect(restored.openFromDirectory(a)).toBe(first);
  });
  it("opens sidebar selections in new windows with a visible conversation float, keeping existing documents and partitions", () => {
    const store = new ConversationWorkspaceStore(null);
    const first = store.openFromDirectory(a)!;
    expect(store.getSnapshot().views).toHaveLength(1);
    expect(store.getSnapshot().views[0]?.placement).toBe("main");
    store.float(first);
    const second = store.openFromDirectory(b)!;
    store.snapView(second, "halves", 1);
    const snap = store.getSnapshot().snap;
    const third = store.openFromDirectory({ ...a, sessionId: "third" });
    expect(store.getSnapshot().views).toHaveLength(3);
    expect(store.getSnapshot().snap).toBe(snap);
    expect(store.getSnapshot().views.find(view => view.id === third)?.placement).toBe("float");
    expect(store.documentFor(first)?.ref).toEqual(a);
    expect(store.documentFor(second)?.ref).toEqual(b);
    expect(store.openFromDirectory(a)).toBe(first);
    expect(store.getSnapshot().views).toHaveLength(3);
    expect(store.getSnapshot().activeViewId).toBe(first);
  });
  it("focuses the main, minimized and native conversation in place when selected from the sidebar", () => {
    const store = new ConversationWorkspaceStore(null);
    const first = store.open(a), second = store.open(b, "float");
    expect(store.openFromDirectory(a)).toBe(first);
    expect(store.getSnapshot().views.find(view => view.id === first)?.placement).toBe("main");
    store.setWindow(second, { minimized: true });
    expect(store.openFromDirectory(b)).toBe(second);
    expect(store.getSnapshot().views.find(view => view.id === second)?.minimized).toBe(false);
    store.setPin(second, "window");
    expect(store.openFromDirectory(b)).toBe(second);
    expect(store.getSnapshot().views.find(view => view.id === second)?.placement).toBe("native");
    expect(store.getSnapshot().views).toHaveLength(2);
  });
  it("returns to ordinary sidebar switching after the last conversation is docked", () => {
    const store = new ConversationWorkspaceStore(null);
    const first = store.open(a);
    store.float(first); store.dock(first);
    expect(store.openFromDirectory(b)).toBe(first);
    expect(store.getSnapshot().views).toHaveLength(1);
    expect(store.documentFor(first)?.ref).toEqual(b);
  });
  it("keeps the selected conversation when removing another view, and returns to a draft when it is deleted", () => {
    const store = new ConversationWorkspaceStore(null);
    const current = store.open(a);
    const sibling = { ...a, workspaceId: "other-project", sessionId: "sibling-chat" };
    const siblingView = store.open(sibling, "float");
    const remoteView = store.open({ ...b, sessionId: sibling.sessionId }, "float");
    store.activate(current);

    store.removeSessionViews(null, sibling.workspaceId, new Set([sibling.sessionId]), "New conversation");
    expect(store.getSnapshot().activeViewId).toBe(current);
    expect(store.documentFor(current)?.ref).toEqual(a);
    expect(store.documentFor(siblingView)).toBeUndefined();
    expect(store.documentFor(remoteView)?.ref.targetId).toBe(b.targetId);

    store.removeSessionViews(null, a.workspaceId, new Set([a.sessionId]), "New conversation");
    expect(store.documentFor(current)?.ref).toMatchObject({ targetId: null, workspaceId: a.workspaceId, draftId: expect.any(String) });
    expect(store.documentFor(current)?.ref.sessionId).toBeUndefined();
    expect(store.getSnapshot().documents.some(doc => doc.ref.sessionId === a.sessionId)).toBe(false);
  });
  it("keeps separate preview drafts when creating new conversation windows", () => {
    const store = new ConversationWorkspaceStore(null, true);
    const first = store.open({ targetId: null, workspaceId: "p0", draftId: "draft-a" }, "float");
    const second = store.open({ targetId: null, workspaceId: "p0", draftId: "draft-b" }, "float");
    expect(first).not.toBe(second);
    expect(store.documentFor(first)?.ref.previewThreadId).toBe("t0");
    expect(store.documentFor(second)?.ref.previewThreadId).toBe("t0");
  });
  it("opens in the focused slot and focuses an existing conversation instead of duplicating it", () => {
    const store = new ConversationWorkspaceStore(null);
    const first = store.open(a);
    const second = store.open(b, "float");
    expect(store.getSnapshot().views).toHaveLength(2);
    expect(store.open(a)).toBe(first);
    expect(store.getSnapshot().activeViewId).toBe(first);
    store.open({ ...a, sessionId: "third" });
    expect(store.getSnapshot().views).toHaveLength(2);
    expect(store.documentFor(second)?.ref).toEqual(b);
    expect(store.getSnapshot().documents.some(doc => doc.ref.sessionId === a.sessionId)).toBe(true);
  });
  it("moves the same conversation between the original area, floating and native windows", () => {
    const store = new ConversationWorkspaceStore(null);
    const first = store.open(a), second = store.open(b, "float");
    const document = store.documentFor(first);
    store.float(first, { x: 20, y: 30, width: 600, height: 450 });
    expect(store.getSnapshot().views.filter(view => view.placement === "main")).toHaveLength(0);
    store.float(first, undefined, true);
    expect(store.documentFor(first)).toBe(document);
    store.dock(first);
    expect(store.getSnapshot().views.find(view => view.placement === "main")?.id).toBe(first);
    store.float(first);
    store.setWindow(first, { minimized: true });
    expect(store.getSnapshot().views.filter(view => view.placement === "main")).toHaveLength(0);
    store.open(a);
    expect(store.getSnapshot().views.find(view => view.id === first)?.minimized).toBe(false);
  });
  it("restores open views and geometry while keeping closed conversation memory out of persistence", () => {
    const memory = new Map<string, string>();
    const storage = { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => { memory.set(key, value); } };
    const store = new ConversationWorkspaceStore(storage);
    const first = store.open(a), second = store.open(b, "float");
    store.float(second, { x: 42, y: 50, width: 620, height: 500 }, true);
    store.close(first); store.flush();
    const restored = new ConversationWorkspaceStore(storage);
    expect(restored.getSnapshot().views).toHaveLength(1);
    expect(restored.documentFor(second)?.ref).toEqual(b);
    expect(restored.getSnapshot().views[0]?.placement).toBe("native");
    expect(restored.getSnapshot().documents.some(doc => doc.ref.sessionId === a.sessionId)).toBe(false);
    const before = memory.get(WORKSPACE_STORAGE_KEY);
    const preview = new ConversationWorkspaceStore(storage, true);
    preview.open(a, "float"); preview.flush();
    expect(memory.get(WORKSPACE_STORAGE_KEY)).toBe(before);
  });
  it("reclaims the single main area without discarding its previous conversation cache", () => {
    const store = new ConversationWorkspaceStore(null);
    const first = store.open(a), second = store.open(b, "float");
    store.dock(second);
    expect(store.getSnapshot().views).toHaveLength(1);
    expect(store.getSnapshot().views[0]?.id).toBe(second);
    expect(store.getSnapshot().documents.some(doc => doc.ref.sessionId === a.sessionId)).toBe(true);
    expect(store.open(a)).toBe(second);
    expect(store.getSnapshot().views.some(view => view.id === first)).toBe(false);
  });
  it("does not save real layout when only the preview workspace has been used", () => {
    const setItem = vi.fn();
    const store = new ConversationWorkspaceStore({ getItem: () => null, setItem }, false, false);
    store.flush();
    expect(setItem).not.toHaveBeenCalled();
    store.enablePersistence(); store.flush();
    expect(setItem).toHaveBeenCalledOnce();
  });
  it("keeps shared panel sizes stable across focus changes and restart", () => {
    const memory = new Map<string, string>();
    const storage = { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => { memory.set(key, value); } };
    const store = new ConversationWorkspaceStore(storage);
    const first = store.open(a), second = store.open(b, "float");
    store.shared({ panelWidth: 600, bottomHeight: 320 });
    store.activate(first);
    expect(store.getSnapshot()).toMatchObject({ panelWidth: 600, bottomHeight: 320 });
    store.activate(second);
    store.flush();
    expect(new ConversationWorkspaceStore(storage).getSnapshot()).toMatchObject({ panelWidth: 600, bottomHeight: 320 });
  });
  it("automatically places the main conversation beside the first snapped window without duplicating identities", () => {
    const store = new ConversationWorkspaceStore(null);
    const first = store.open(a), second = store.open(b, "float");
    const firstDocument = store.documentFor(first), secondDocument = store.documentFor(second);
    store.snapView(second, "halves", 1);
    expect(store.getSnapshot().snapAssistCell).toBeNull();
    expect(store.getSnapshot().views.find(view => view.id === first)?.placement).toBe("float");
    expect(store.getSnapshot().snap?.members).toEqual({ 0: first, 1: second });
    expect(store.getSnapshot().snapAssistCell).toBeNull();
    expect(store.getSnapshot().views).toHaveLength(2);
    expect(store.documentFor(first)).toBe(firstDocument);
    expect(store.documentFor(second)).toBe(secondDocument);
  });
  it("retains free geometry when displacing, changing templates and leaving a partition", () => {
    const store = new ConversationWorkspaceStore(null);
    const first = store.open(a), second = store.open(b, "float"), third = store.open({ ...b, sessionId: "third" }, "float");
    const rect = { x: 42, y: 70, width: 620, height: 440 };
    store.float(second, rect);
    store.snapView(first, "columns", 0); store.snapView(second, "columns", 1); store.snapView(third, "columns", 2);
    store.snapView(first, "halves", 0);
    expect(store.getSnapshot().snap?.members).toEqual({ 0: first, 1: second });
    expect(store.snapCell(third)).toBeUndefined();
    store.snapView(third, "halves", 1);
    expect(store.snapCell(second)).toBeUndefined();
    expect(store.getSnapshot().views.find(view => view.id === second)?.rect).toEqual(rect);
    store.float(third, rect);
    expect(store.snapCell(third)).toBeUndefined();
    expect(store.documentFor(third)?.ref.sessionId).toBe("third");
  });
  it("keeps a maximized partition, frees a minimized partition and restores it only while vacant", () => {
    const store = new ConversationWorkspaceStore(null);
    const first = store.open(a), second = store.open(b, "float");
    store.snapView(first, "halves", 0); store.snapView(second, "halves", 1);
    store.setWindow(first, { maximized: true });
    expect(store.snapCell(first)).toBe(0);
    store.setWindow(first, { maximized: false });
    store.setWindow(first, { minimized: true });
    expect(store.snapCell(first)).toBeUndefined();
    store.activate(first);
    expect(store.snapCell(first)).toBe(0);
    store.setWindow(first, { minimized: true });
    store.snapView(second, "halves", 0);
    store.activate(first);
    expect(store.snapCell(first)).toBeUndefined();
    store.setPin(second, "window");
    expect(store.snapCell(second)).toBeUndefined();
  });
  it("restores snap ratios and members and migrates earlier canvas-relative floats once", () => {
    const memory = new Map<string, string>();
    const storage = { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => { memory.set(key, value); } };
    const store = new ConversationWorkspaceStore(storage);
    const first = store.open(a), second = store.open(b, "float");
    store.snapView(first, "quarters", 0); store.snapView(second, "quarters", 3);
    store.resizeSnap({ columns: [0.6], row: 0.4 }); store.flush();
    const restored = new ConversationWorkspaceStore(storage);
    expect(restored.getSnapshot().snap).toEqual(store.getSnapshot().snap);
    expect(restored.getSnapshot().snapAssistCell).toBeNull();
    const legacy = { ...store.getSnapshot(), version: 2, coordinateVersion: undefined, snap: undefined };
    memory.set(WORKSPACE_STORAGE_KEY, JSON.stringify(legacy));
    const migrated = new ConversationWorkspaceStore(storage);
    migrated.setGeometry({ x: 0, y: 40, width: 1400, height: 900 }, { x: 300, y: 80, width: 900, height: 700 });
    expect(migrated.getSnapshot().views[0]!.rect).toMatchObject({ x: 340, y: 80 });
    const rect = migrated.getSnapshot().views[0]!.rect;
    migrated.setGeometry({ x: 0, y: 40, width: 1400, height: 900 }, { x: 350, y: 80, width: 850, height: 700 });
    expect(migrated.getSnapshot().views[0]!.rect).toBe(rect);
  });
  it("keeps a minimized conversation and window mode when its last visible window is minimized", () => {
    const store = new ConversationWorkspaceStore(null);
    const first = store.open(a);
    store.float(first);
    expect(store.allWindowed()).toBe(true);
    const document = store.documentFor(first);
    store.setWindow(first, { minimized: true });
    expect(store.getSnapshot().views).toHaveLength(1);
    expect(store.getSnapshot().views[0]).toMatchObject({ id: first, placement: "float", minimized: true });
    expect(store.documentFor(first)).toBe(document);
    expect(store.getSnapshot().activeDocumentId).toBe(document?.id);
    expect(store.allWindowed()).toBe(true);
  });
  it("hands the shared chrome to the latest minimized conversation and starts a new one only when none is left", () => {
    const store = new ConversationWorkspaceStore(null);
    const first = store.open(a), second = store.open(b, "float");
    store.float(first);
    store.setWindow(first, { minimized: true });
    store.activate(second);
    store.close(second);
    expect(store.getSnapshot().views.map(view => view.id)).toEqual([first]);
    expect(store.getSnapshot().activeDocumentId).toBe(store.documentFor(first)?.id);
    expect(store.allWindowed()).toBe(true);
    store.close(first);
    expect(store.getSnapshot().views).toHaveLength(1);
    expect(store.getSnapshot().views[0]?.placement).toBe("main");
    expect(store.allWindowed()).toBe(false);
  });
  it("opens a new window in the active conversation's project and connection", () => {
    const store = new ConversationWorkspaceStore(null);
    store.float(store.open(b));
    const created = store.openNewWindow();
    expect(store.documentFor(created)?.ref).toMatchObject({ targetId: "ssh-b", workspaceId: "b" });
    expect(store.getSnapshot().views.find(view => view.id === created)?.placement).toBe("float");
  });
  it("commits directory session switches and title updates in a single store notification", () => {
    const store = new ConversationWorkspaceStore(null);
    store.open(a, "current", undefined, "First chat");
    let notifications = 0;
    const off = store.subscribe(() => { notifications++; });
    const viewId = store.openFromDirectory({ ...a, sessionId: "chat-next" }, "Next chat");
    off();
    expect(notifications).toBe(1);
    expect(store.documentFor(viewId)?.title).toBe("Next chat");
    expect(store.getSnapshot().activeViewId).toBe(viewId);
  });
});
