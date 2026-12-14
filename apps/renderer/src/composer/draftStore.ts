/** Synchronous composer memory with boundary subscriptions and deferred storage. */
import type { ChatSystemPromptConfig, SessionKind } from "@omp-studio/studio-protocol";
import { CHAT_WORKSPACE_ID, type ConversationSubmission } from "@omp-studio/client-contract";
import { withoutDraftWorktree, type DraftSessionPreset } from "../conversationWorkspace/model";
import { snapshotFromDoc, snapshotIsEmpty } from "./serialize";
import type { ComposerNode, ComposerSnapshot, PromptImage } from "./types";
import {
  __resetDraftImageHashesForTests, draftStorageKey, draftTitlePreview, evictOverBudget,
  hasDraftChatSettings, hasPersistableDraft as snapshotHasPersistableDraft, localizeDraftSnapshot, prepareImageBlobId, restorePersistedSnapshot,
  sanitizeDraftSnapshot, sanitizeForPersistence, saveSubmission,
  type ComposerDraftRecord, type DraftKind, type DraftRescueEntry, type PersistedDraftBlob, type PersistedDraftRecord,
} from "./draftSanitize";
import {
  __resetDraftPersistenceForTests, createMemoryDraftPersistence, getDefaultDraftPersistence,
  getDraftRescueCoordinator, mergeRescueIntoPersistence, runDraftPersistenceTask,
  type DraftPersistence,
} from "./draftPersistence";

export type { ComposerDraftRecord, DraftKind, PersistedDraftRecord } from "./draftSanitize";
export { createDraftId } from "./draftSanitize";

export type DraftSetMeta = {
  readonly kind?: DraftKind | undefined;
  readonly workspaceId?: string | undefined;
  readonly boundSessionId?: string | undefined;
  readonly forkedFromSessionId?: string | undefined;
  readonly promptSessionId?: string | undefined;
  readonly submission?: ComposerDraftRecord["submission"];
  readonly promptDraftId?: string | undefined;
  readonly preset?: DraftSessionPreset | undefined;
  readonly noContextFiles?: boolean | undefined;
  readonly sessionKind?: SessionKind | undefined;
  readonly chatSystemPrompt?: ChatSystemPromptConfig | undefined;
  readonly titlePreview?: string | undefined;
};
export type NewChatDraftSummary = Omit<ComposerDraftRecord, "snapshot" | "pendingBlobIds" | "kind"> & { readonly kind: "new-chat" };

export type ComposerDraftBook = {
  get(owner: string | undefined): ComposerSnapshot | undefined;
  getRecord(owner: string | undefined): ComposerDraftRecord | undefined;
  set(owner: string, snapshot: ComposerSnapshot, meta?: DraftSetMeta): void;
  /** Synchronously put the original draft under its stable submission ID. */
  protectSubmission(input: ConversationSubmission, snapshot: ComposerSnapshot): void;
  confirmSubmission(id: string): Promise<void>;
  pendingSubmissions(): readonly ComposerDraftRecord[];
  attachWorkspace(owner: string, workspaceId: string): void;
  clearWorktreeIntent(owner: string): void;
  bindSession(draftId: string, sessionId: string): void;
  promoteToHistory(sessionId: string): void;
  deleteDraft(owner: string): void;
  deleteSession(sessionId: string): void;
  deleteWorkspace(workspaceId: string, options: { includeSessions: boolean }): void;
  hasPersistableDraft(owner: string | undefined): boolean;
  /** Protect the destination while an asynchronous view switch still owns the previous draft. */
  prepareActivation(owner: string): void;
  setActiveOwner(owner: string | undefined): void;
  subscribePresence(listener: () => void): () => void;
  getPresenceSnapshot(): ReadonlySet<string>;
  subscribeNewChats(listener: () => void): () => void;
  getNewChatsSnapshot(): readonly NewChatDraftSummary[];
  hydrateMetadata(zh?: boolean): Promise<void>;
  ensureBlobsLoaded(owner: string, zh?: boolean): Promise<ComposerSnapshot | undefined>;
  flush(): Promise<void>;
  getRescueEntries(): readonly DraftRescueEntry[];
  dispose(): void;
  readonly hydrated: boolean;
  readonly size: number;
};

export type ComposerDraftBookOptions = {
  readonly targetId?: string | null;
  readonly preview?: boolean;
  readonly persistence?: DraftPersistence;
  readonly now?: () => number;
  readonly maxRecords?: number;
  readonly maxImageBytes?: number;
  readonly imageCacheBytes?: number;
};

type DirtyChange = { readonly storageKey: string; readonly updatedAt: number; readonly record?: ComposerDraftRecord };
type BookProtection = { readonly storageKeys: ReadonlySet<string>; readonly blobIds: ReadonlySet<string> };
type InternalBook = ComposerDraftBook & { readonly persistence: DraftPersistence; protection(): BookProtection; applyEviction(records: readonly PersistedDraftRecord[], deleted: readonly string[]): void };
const sessionBooks = new Map<string, ComposerDraftBook>();
const allBooks = new Set<InternalBook>();

export function sessionComposerDraftBook(targetId: string | null, preview: boolean): ComposerDraftBook {
  const key = JSON.stringify([targetId, preview]);
  let book = sessionBooks.get(key);
  if (!book) { book = createComposerDraftBook({ targetId, preview }); sessionBooks.set(key, book); }
  return book;
}

/** The window-layout store uses the same safe presence predicate as persistence. */
export function hasPersistableDraft(targetId: string | null, owner: string | undefined, preview = false): boolean {
  return sessionComposerDraftBook(targetId, preview).hasPersistableDraft(owner);
}

function shouldPersist(record: ComposerDraftRecord | undefined): boolean {
  return record !== undefined && (record.submission !== undefined || hasDraftChatSettings(record) || snapshotHasPersistableDraft(record.snapshot));
}

function sameSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  return left.size === right.size && [...left].every(key => right.has(key));
}

export function createComposerDraftBook(options: ComposerDraftBookOptions = {}): ComposerDraftBook {
  const targetId = options.targetId ?? null, preview = options.preview === true;
  const persistence = preview ? createMemoryDraftPersistence() : options.persistence ?? getDefaultDraftPersistence();
  const drafts = new Map<string, ComposerDraftRecord>(), boundSessions = new Map<string, string>(), sessionsByDraft = new Map<string, string>();
  const dirty = new Map<string, DirtyChange>(), persisted = new Map<string, PersistedDraftRecord>();
  const touchedOwners = new Set<string>();
  const pendingWorktreeClears = new Set<string>();
  const deletedSessions = new Set<string>(), removedWorkspaces = new Map<string, boolean>();
  const failedImages = new WeakSet<PromptImage>();
  const knownImages = new WeakMap<PromptImage, string>(), imageWrites = new Map<PromptImage, Promise<void>>();
  const blobCache = new Map<string, PromptImage>(), blobLoads = new Map<string, Promise<ComposerSnapshot | undefined>>();
  const presenceListeners = new Set<() => void>(), newChatListeners = new Set<() => void>();
  let presence: ReadonlySet<string> = new Set(), newChats: readonly NewChatDraftSummary[] = [];
  let pendingOwner: string | undefined;
  let activeOwner: string | undefined, localeZh = true, hydrated = preview, disposed = false;
  let managedActiveOwner = false;
  let flushTimer: ReturnType<typeof setTimeout> | undefined, titleTimer: ReturnType<typeof setTimeout> | undefined;
  let hydration: Promise<void> | undefined, flushing: Promise<void> | undefined, clock = 0;
  const now = (): number => clock = Math.max((options.now ?? Date.now)(), clock + 1);
  const resolveOwner = (owner: string): string => boundSessions.get(owner) ?? owner;
  const recordFor = (owner: string | undefined): ComposerDraftRecord | undefined => owner === undefined ? undefined : drafts.get(resolveOwner(owner));
  const imageId = (image: PromptImage): string | undefined => knownImages.get(image);

  const publishPresence = (force = false): void => {
    const next = new Set<string>();
    for (const record of drafts.values()) if (record.submission || snapshotHasPersistableDraft(record.snapshot)) {
      next.add(record.key); if (record.boundSessionId) next.add(record.boundSessionId);
    }
    if (!force && sameSet(presence, next)) return;
    presence = next; for (const listener of presenceListeners) listener();
  };
  const summaries = (): NewChatDraftSummary[] => {
    const rows = new Map<string, NewChatDraftSummary>();
    for (const record of drafts.values()) {
      if (record.kind === "session" || (!record.submission && !snapshotHasPersistableDraft(record.snapshot))) continue;
      const { snapshot, pendingBlobIds: _, submission: _submission, ...metadata } = record;
      if (record.kind === "new-chat") rows.set(record.key, { ...metadata, kind: "new-chat" });
      else if (record.promptDraftId && !rows.has(record.promptDraftId)) {
        // A first message can be the only surviving record after a restart.
        rows.set(record.promptDraftId, { ...metadata, key: record.promptDraftId, kind: "new-chat",
          titlePreview: draftTitlePreview(sanitizeDraftSnapshot(snapshot).text),
          ...(record.promptSessionId !== record.promptDraftId && { boundSessionId: record.promptSessionId }) });
      }
    }
    return [...rows.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  };
  const publishNewChats = (): void => {
    if (titleTimer !== undefined) clearTimeout(titleTimer);
    titleTimer = undefined; newChats = summaries(); for (const listener of newChatListeners) listener();
  };
  const refreshNewChats = (titleChanged = false, force = false): void => {
    const next = summaries();
    const structural = force || next.length !== newChats.length || next.some((record, index) => {
      const old = newChats[index];
      return !old || old.key !== record.key || old.workspaceId !== record.workspaceId || old.boundSessionId !== record.boundSessionId || old.forkedFromSessionId !== record.forkedFromSessionId
        || old.noContextFiles !== record.noContextFiles || old.preset !== record.preset
        || old.sessionKind !== record.sessionKind || old.chatSystemPrompt !== record.chatSystemPrompt;
    });
    if (structural) { publishNewChats(); return; }
    if (titleChanged && next.some((record, index) => record.titlePreview !== newChats[index]?.titlePreview)) {
      if (titleTimer !== undefined) clearTimeout(titleTimer);
      titleTimer = setTimeout(publishNewChats, 140);
    }
  };
  const scheduleFlush = (): void => {
    if (disposed || !dirty.size) return;
    if (flushTimer !== undefined) clearTimeout(flushTimer);
    flushTimer = setTimeout(() => { flushTimer = undefined; void book.flush().catch(() => {}); }, 300);
  };
  const markDirty = (record: ComposerDraftRecord): void => {
    const storageKey = draftStorageKey(targetId, record.kind, record.key);
    if (shouldPersist(record)) dirty.set(storageKey, { storageKey, updatedAt: record.updatedAt, record });
    else if (dirty.has(storageKey) || persisted.has(storageKey)) dirty.set(storageKey, { storageKey, updatedAt: record.updatedAt });
    scheduleFlush();
  };
  const rememberImages = (stored: PersistedDraftRecord, snapshot: ComposerSnapshot): void => {
    const byChip = new Map(stored.doc.nodes.flatMap(node => node.type === "chip" && node.chip.imageBlobId ? [[node.chip.id, node.chip.imageBlobId] as const] : []));
    for (const node of snapshot.doc.nodes) if (node.type === "chip" && node.chip.image) {
      const id = byChip.get(node.chip.id); if (id) knownImages.set(node.chip.image, id);
    }
  };
  const prepareImages = (snapshot: ComposerSnapshot, previous: ComposerDraftRecord | undefined): void => {
    const previousByChip = new Map(previous?.snapshot.doc.nodes.flatMap(node => node.type === "chip" && node.chip.image ? [[node.chip.id, imageId(node.chip.image)] as const] : []) ?? []);
    for (const node of sanitizeDraftSnapshot(snapshot).doc.nodes) {
      if (node.type !== "chip" || !node.chip.image || (knownImages.has(node.chip.image) && !failedImages.has(node.chip.image))) continue;
      const image = node.chip.image, oldId = previousByChip.get(node.chip.id);
      if (image.data === "" && oldId) { knownImages.set(image, oldId); continue; }
      failedImages.delete(image);
      const prepared = prepareImageBlobId(image);
      knownImages.set(image, prepared.blobId);
      const blob = (blobId: string): PersistedDraftBlob => ({ blobId, mimeType: image.mimeType, data: image.data, bytes: image.data.length });
      // The provisional address is durable before switching to the SHA address.
      const write = persistence.putBlob(blob(prepared.blobId)).then(async () => {
        const canonical = await prepared.settled;
        if (disposed) return;
        if (canonical !== prepared.blobId) await persistence.putBlob(blob(canonical));
        if (!disposed) knownImages.set(image, canonical);
      });
      imageWrites.set(image, write);
      void write.then(() => imageWrites.delete(image), () => {
        failedImages.add(image);
        imageWrites.delete(image);
      });
    }
  };
  const installRestored = (stored: PersistedDraftRecord): void => {
    const snapshot = restorePersistedSnapshot(stored, new Map(), localeZh, true);
    rememberImages(stored, snapshot);
    const { doc: _doc, text: _text, blobIds, storageKey: _storageKey, version: _version, ...metadata } = stored;
    drafts.set(stored.key, { ...metadata, snapshot, ...(blobIds.length ? { pendingBlobIds: blobIds } : {}) });
    persisted.set(stored.storageKey, stored);
    if (stored.boundSessionId) { boundSessions.set(stored.boundSessionId, stored.key); sessionsByDraft.set(stored.key, stored.boundSessionId); }
    clock = Math.max(clock, stored.updatedAt);
  };
  const deleteRecord = (key: string, record = drafts.get(key)): void => {
    touchedOwners.add(key);
    const session = record?.boundSessionId ?? sessionsByDraft.get(key);
    if (session) boundSessions.delete(session);
    sessionsByDraft.delete(key); drafts.delete(key);
    if (record) {
      const storageKey = draftStorageKey(targetId, record.kind, record.key);
      if (snapshotHasPersistableDraft(record.snapshot) || persisted.has(storageKey) || dirty.has(storageKey)) dirty.set(storageKey, { storageKey, updatedAt: now() });
    }
    publishPresence(); refreshNewChats(); scheduleFlush();
  };
  const cacheImage = (id: string, blob: PersistedDraftBlob): PromptImage => {
    let image = blobCache.get(id);
    if (!image) image = { type: "image", mimeType: blob.mimeType, data: blob.data };
    blobCache.delete(id); blobCache.set(id, image); knownImages.set(image, id);
    let bytes = [...blobCache.values()].reduce((sum, value) => sum + value.data.length, 0);
    for (const [key, value] of blobCache) {
      if (bytes <= (options.imageCacheBytes ?? 8 * 1024 * 1024)) break;
      blobCache.delete(key); bytes -= value.data.length;
    }
    return image;
  };
  const unloadInactiveImages = (): void => {
    if (!managedActiveOwner) return;
    for (const record of drafts.values()) {
      const storageKey = draftStorageKey(targetId, record.kind, record.key);
      const stored = persisted.get(storageKey);
      if (record.kind === "pending-prompt" || record.key === activeOwner || record.key === pendingOwner || dirty.has(storageKey) || !stored || !record.snapshot.doc.nodes.some(node => node.type === "chip" && node.chip.image?.data.length)) continue;
      const byChip = new Map(stored.doc.nodes.flatMap(node => node.type === "chip" && node.chip.imageBlobId ? [[node.chip.id, node.chip.imageBlobId] as const] : []));
      const pending = new Set(record.pendingBlobIds), nodes = record.snapshot.doc.nodes.map(node => {
        if (node.type !== "chip" || !node.chip.image || !node.chip.image.data.length) return node;
        const blobId = byChip.get(node.chip.id);
        if (!blobId || imageId(node.chip.image) !== blobId) return node;
        const image: PromptImage = { type: "image", mimeType: node.chip.image.mimeType, data: "" };
        knownImages.set(image, blobId); pending.add(blobId);
        return { ...node, chip: { ...node.chip, image } };
      });
      if (pending.size) drafts.set(record.key, { ...record, snapshot: snapshotFromDoc({ ...record.snapshot.doc, nodes }), pendingBlobIds: [...pending] });
    }
  };

  const book: InternalBook = {
    persistence,
    get(owner) { return recordFor(owner)?.snapshot; },
    getRecord: recordFor,
    set(owner, snapshot, meta = {}) {
      if (disposed) return;
      const key = resolveOwner(owner), previous = drafts.get(key);
      if (deletedSessions.has(owner) || (meta.promptSessionId && deletedSessions.has(meta.promptSessionId)) || (previous?.boundSessionId && deletedSessions.has(previous.boundSessionId))) return;
      const kind = meta.kind ?? previous?.kind ?? (sessionsByDraft.has(key) ? "new-chat" : "session");
      const workspaceId = meta.workspaceId ?? previous?.workspaceId;
      const removedWorkspace = workspaceId === undefined ? undefined : removedWorkspaces.get(workspaceId);
      if (removedWorkspace !== undefined && (kind === "new-chat" || removedWorkspace)) return;
      touchedOwners.add(key);
      if (!managedActiveOwner) activeOwner = key;
      const updatedAt = now();
      // A restored new-chat draft may move to its session before its images
      // are loaded. The placeholder still owns its original blob address.
      const pendingBlobIds = snapshot.doc.nodes.flatMap(node => {
        if (node.type !== "chip" || node.chip.image?.data !== "") return [];
        const id = imageId(node.chip.image);
        return id ? [id] : [];
      });
      let record: ComposerDraftRecord = {
        key, targetId, snapshot, updatedAt,
        ...(previous?.submission && { submission: previous.submission }),
        ...(previous?.workspaceId === undefined ? {} : { workspaceId: previous.workspaceId }),
        ...(previous?.preset === undefined ? {} : { preset: previous.preset }),
        ...(previous?.noContextFiles === undefined ? {} : { noContextFiles: previous.noContextFiles }),
        ...(previous?.sessionKind === undefined ? {} : { sessionKind: previous.sessionKind }),
        ...(previous?.chatSystemPrompt === undefined ? {} : { chatSystemPrompt: previous.chatSystemPrompt }),
        ...(previous?.boundSessionId ?? sessionsByDraft.get(key) ? { boundSessionId: previous?.boundSessionId ?? sessionsByDraft.get(key) } : {}),
        ...(previous?.forkedFromSessionId ? { forkedFromSessionId: previous.forkedFromSessionId } : {}),
        ...meta,
        kind,
        ...(pendingBlobIds?.length ? { pendingBlobIds } : {}),
        ...(kind === "new-chat" ? { titlePreview: draftTitlePreview(sanitizeDraftSnapshot(snapshot).text) } : {}),
      };
      if (record.preset?.worktree && (kind !== "new-chat" || record.boundSessionId || record.sessionKind === "chat"
        || record.workspaceId === CHAT_WORKSPACE_ID || (previous?.workspaceId !== undefined && previous.workspaceId !== record.workspaceId))) {
        record = { ...record, preset: withoutDraftWorktree(record.preset) };
      }
      if (snapshotIsEmpty(snapshot) && !record.submission && !hasDraftChatSettings(record)) { deleteRecord(key, previous); return; }
      prepareImages(snapshot, previous);
      if (previous && previous.kind !== kind) {
        const oldKey = draftStorageKey(targetId, previous.kind, key); dirty.set(oldKey, { storageKey: oldKey, updatedAt });
      }
      if (record.boundSessionId) { boundSessions.set(record.boundSessionId, key); sessionsByDraft.set(key, record.boundSessionId); }
      drafts.set(key, record); markDirty(record); publishPresence(); refreshNewChats(previous?.titlePreview !== record.titlePreview);
    },
    protectSubmission(input, snapshot) {
      book.set(input.id, snapshot, {
        kind: "pending-prompt", submission: saveSubmission(input, snapshot),
        promptSessionId: input.sessionId ?? input.draftId, promptDraftId: input.draftId, workspaceId: input.workspaceId,
        sessionKind: input.create?.sessionKind,
      });
    },
    pendingSubmissions() {
      return [...drafts.values()].filter(record => record.kind === "pending-prompt" && record.submission);
    },
    async confirmSubmission(id) {
      const record = drafts.get(id);
      if (!record?.submission) throw new Error("Submission copy unavailable");
      const images = record.snapshot.images;
      // A normal draft can save its prose when an attachment fails. An
      // outbox item may not cross the transport boundary on that promise.
      await Promise.all(images.map(image => imageWrites.get(image)));
      await book.flush();
      const key = draftStorageKey(targetId, "pending-prompt", id);
      const saved = await persistence.readRecord(key);
      if (!saved || saved.updatedAt < record.updatedAt || !drafts.has(id)) throw new Error("Submission copy unavailable");
      if (!images.length) return;
      const blobs = new Map((await persistence.listBlobMetadata()).map(row => [row.blobId, row.bytes]));
      for (const image of images) {
        const ref = imageId(image);
        if (!ref || !image.data || failedImages.has(image) || !saved.blobIds.includes(ref) || blobs.get(ref) !== image.data.length) {
          failedImages.add(image);
          throw new Error("Submission image unavailable");
        }
      }
    },
    attachWorkspace(owner, workspaceId) {
      const record = recordFor(owner); if (!record || record.workspaceId === workspaceId) return;
      if (record.preset?.worktree) { book.set(record.key, record.snapshot, { workspaceId }); return; }
      const next = { ...record, workspaceId, updatedAt: now() }; drafts.set(record.key, next); markDirty(next); refreshNewChats();
    },
    clearWorktreeIntent(owner) {
      const record = recordFor(owner);
      if (!record && !hydrated) pendingWorktreeClears.add(owner);
      if (record?.preset?.worktree) book.set(record.key, record.snapshot, { preset: withoutDraftWorktree(record.preset) });
    },
    bindSession(draftId, sessionId) {
      const key = resolveOwner(draftId);
      // Clear before installing the alias: a worktree-only record becomes empty.
      book.clearWorktreeIntent(key);
      const record = drafts.get(key);
      const previousSession = sessionsByDraft.get(key); if (previousSession && previousSession !== sessionId) boundSessions.delete(previousSession);
      boundSessions.set(sessionId, key); sessionsByDraft.set(key, sessionId);
      if (!record || (record.kind === "new-chat" && record.boundSessionId === sessionId)) return;
      const next: ComposerDraftRecord = { ...record, kind: "new-chat", boundSessionId: sessionId, updatedAt: now(), titlePreview: draftTitlePreview(sanitizeDraftSnapshot(record.snapshot).text) };
      if (record.kind !== "new-chat") {
        const oldKey = draftStorageKey(targetId, record.kind, key); dirty.set(oldKey, { storageKey: oldKey, updatedAt: next.updatedAt });
      }
      drafts.set(key, next); markDirty(next); publishPresence(); refreshNewChats();
    },
    promoteToHistory(sessionId) {
      const key = boundSessions.get(sessionId); if (!key) return;
      const record = drafts.get(key); deleteRecord(key, record);
      if (record && !snapshotIsEmpty(record.snapshot)) book.set(sessionId, record.snapshot, { kind: "session", workspaceId: record.workspaceId, sessionKind: record.sessionKind });
    },
    deleteDraft(owner) { const key = resolveOwner(owner); deleteRecord(key); },
    deleteSession(sessionId) {
      deletedSessions.add(sessionId);
      const bound = boundSessions.get(sessionId); if (bound) deleteRecord(bound);
      if (drafts.has(sessionId)) deleteRecord(sessionId);
      for (const record of drafts.values()) if (record.promptSessionId === sessionId) deleteRecord(record.key, record);
    },
    deleteWorkspace(workspaceId, { includeSessions }) {
      removedWorkspaces.set(workspaceId, (removedWorkspaces.get(workspaceId) ?? false) || includeSessions);
      for (const record of [...drafts.values()]) if (record.workspaceId === workspaceId && (record.kind === "new-chat" || includeSessions)) deleteRecord(record.key, record);
    },
    hasPersistableDraft(owner) { return shouldPersist(recordFor(owner)); },
    prepareActivation(owner) { pendingOwner = resolveOwner(owner); },
    setActiveOwner(owner) {
      managedActiveOwner = true;
      activeOwner = owner === undefined ? undefined : resolveOwner(owner);
      if (activeOwner === pendingOwner) pendingOwner = undefined;
      unloadInactiveImages();
    },
    subscribePresence(listener) { presenceListeners.add(listener); return () => { presenceListeners.delete(listener); }; },
    getPresenceSnapshot: () => presence,
    subscribeNewChats(listener) { newChatListeners.add(listener); return () => { newChatListeners.delete(listener); }; },
    getNewChatsSnapshot: () => newChats,
    hydrateMetadata(zh = true) {
      localeZh = zh;
      if (hydrated) return Promise.resolve();
      return hydration ??= (async () => {
        try {
          if (!preview) await mergeRescueIntoPersistence(persistence);
          const rows = await persistence.listRecords(targetId);
          if (disposed) return;
          for (const stored of rows) {
            const removedWorkspace = stored.workspaceId === undefined ? undefined : removedWorkspaces.get(stored.workspaceId);
            if (deletedSessions.has(stored.key) || (stored.promptSessionId && deletedSessions.has(stored.promptSessionId)) || (stored.boundSessionId && deletedSessions.has(stored.boundSessionId))
              || (removedWorkspace !== undefined && (stored.kind === "new-chat" || removedWorkspace))) {
              touchedOwners.add(stored.key); clock = Math.max(clock, stored.updatedAt);
              dirty.set(stored.storageKey, { storageKey: stored.storageKey, updatedAt: now() }); scheduleFlush(); continue;
            }
            // A user's edit/deletion wins even if the saved record has a future clock.
            if (touchedOwners.has(stored.key) || dirty.has(stored.storageKey) || drafts.has(stored.key)) {
              persisted.set(stored.storageKey, stored); clock = Math.max(clock, stored.updatedAt);
              const live = drafts.get(stored.key);
              if (live) {
                if (live.kind !== stored.kind) dirty.set(stored.storageKey, { storageKey: stored.storageKey, updatedAt: now() });
                const next = { ...live, updatedAt: now() }; drafts.set(live.key, next); markDirty(next);
              } else { dirty.set(stored.storageKey, { storageKey: stored.storageKey, updatedAt: now() }); scheduleFlush(); }
              continue;
            }
            installRestored(stored);
            if (pendingWorktreeClears.has(stored.key)) book.clearWorktreeIntent(stored.key);
          }
        } catch { /* Storage unavailable: retain the live in-memory draft. */ }
        pendingWorktreeClears.clear();
        if (!disposed) { hydrated = true; publishPresence(true); refreshNewChats(false, true); }
      })();
    },
    ensureBlobsLoaded(owner, zh = localeZh) {
      localeZh = zh;
      const key = resolveOwner(owner), initial = drafts.get(key);
      if (!initial?.pendingBlobIds?.length) return Promise.resolve(initial?.snapshot);
      const existing = blobLoads.get(key); if (existing) return existing;
      const promise = (async () => {
        // Another window may have repaired a failed provisional blob under
        // its final SHA address. Follow that revision only for an unchanged copy.
        if (initial.kind === "pending-prompt") {
          const storageKey = draftStorageKey(targetId, initial.kind, key);
          const saved = await persistence.readRecord(storageKey);
          if (saved && saved.updatedAt > initial.updatedAt && drafts.get(key) === initial && !dirty.has(storageKey))
            installRestored(saved);
        }
        const pending = drafts.get(key)?.pendingBlobIds ?? [];
        const loaded = new Map<string, PromptImage | undefined>();
        await Promise.all(pending.map(async id => {
          const cached = blobCache.get(id);
          if (cached) { blobCache.delete(id); blobCache.set(id, cached); loaded.set(id, cached); return; }
          const blob = await persistence.readBlob(id); loaded.set(id, blob ? cacheImage(id, blob) : undefined);
        }));
        const current = drafts.get(key); if (disposed || !current) return current?.snapshot;
        if (current.kind === "pending-prompt" && [...loaded.values()].some(image => !image))
          throw new Error("Submission image unavailable");
        const nodes = current.snapshot.doc.nodes.flatMap((node): ComposerNode[] => {
          if (node.type !== "chip" || !node.chip.image || node.chip.image.data !== "") return [node];
          const id = imageId(node.chip.image); if (!id || !loaded.has(id)) return [node];
          const image = loaded.get(id);
          if (!image && !node.chip.path) return [];
          const { image: _image, ...chip } = node.chip;
          return [{ type: "chip", chip: { ...chip, ...(image ? { image } : {}) } }];
        });
        const remaining = current.pendingBlobIds?.filter(id => !loaded.has(id));
        const candidate: ComposerDraftRecord = { ...current, snapshot: snapshotFromDoc({ ...current.snapshot.doc, nodes }), pendingBlobIds: remaining?.length ? remaining : undefined };
        // Keep process-local secret/mode chips and the newest prose while filling
        // only the still-unmodified image placeholders.
        const snapshot = localizeDraftSnapshot(candidate.snapshot, localeZh);
        const next = { ...candidate, snapshot, titlePreview: current.kind === "new-chat" ? draftTitlePreview(sanitizeDraftSnapshot(snapshot).text) : current.titlePreview };
        if (snapshotIsEmpty(snapshot) && !hasDraftChatSettings(next)) { deleteRecord(key, current); return undefined; }
        drafts.set(key, next);
        if ([...loaded.values()].some(image => image === undefined)) { const changed = { ...next, updatedAt: now() }; drafts.set(key, changed); markDirty(changed); }
        else if (dirty.has(draftStorageKey(targetId, current.kind, key))) markDirty(next);
        publishPresence(); refreshNewChats(current.titlePreview !== next.titlePreview);
        return snapshot;
      })().finally(() => blobLoads.delete(key));
      blobLoads.set(key, promise); return promise;
    },
    flush() {
      if (flushTimer !== undefined) clearTimeout(flushTimer); flushTimer = undefined;
      if (disposed || !dirty.size) return flushing ?? Promise.resolve();
      if (flushing) return flushing.then(() => book.flush());
      const changes = [...dirty.values()];
      flushing = Promise.allSettled([...imageWrites.values()]).then(() => runDraftPersistenceTask(persistence, async () => {
        if (disposed) return;
        const committed: DraftRescueEntry[] = [];
        for (const change of changes) {
          if (disposed) return;
          const record = change.record && sanitizeForPersistence(change.record, imageId);
          if (record) { await persistence.putRecord(record); persisted.set(record.storageKey, record); committed.push({ op: "put", record }); }
          else { await persistence.deleteRecord(change.storageKey); persisted.delete(change.storageKey); committed.push({ op: "delete", storageKey: change.storageKey, updatedAt: change.updatedAt }); }
          if (dirty.get(change.storageKey) === change) dirty.delete(change.storageKey);
        }
        if (!preview) getDraftRescueCoordinator().acknowledge(committed);
        const [records, blobs] = await Promise.all([persistence.listRecords(), persistence.listBlobMetadata()]);
        if (disposed) return;
        const protectedStorageKeys = new Set<string>(), protectedBlobIds = new Set<string>(preview ? [] : getDraftRescueCoordinator().getProtectedBlobIds());
        for (const other of allBooks) if (other.persistence === persistence) {
          const protection = other.protection();
          for (const key of protection.storageKeys) protectedStorageKeys.add(key);
          for (const id of protection.blobIds) protectedBlobIds.add(id);
        }
        const evicted = evictOverBudget(records, blobs, protectedStorageKeys, { maxRecords: options.maxRecords, maxImageBytes: options.maxImageBytes, protectedBlobIds });
        for (const key of evicted.removedStorageKeys) await persistence.deleteRecord(key);
        for (const record of evicted.changedRecords) await persistence.putRecord(record);
        for (const id of evicted.removedBlobIds) { await persistence.deleteBlob(id); blobCache.delete(id); }
        for (const other of allBooks) if (other.persistence === persistence) other.applyEviction(evicted.changedRecords, evicted.removedStorageKeys);
        unloadInactiveImages();
      })).finally(() => { flushing = undefined; if (dirty.size) scheduleFlush(); });
      return flushing;
    },
    getRescueEntries() {
      return [...dirty.values()].map(change => {
        const record = change.record && sanitizeForPersistence(change.record, imageId);
        return record ? { op: "put", record } : { op: "delete", storageKey: change.storageKey, updatedAt: change.updatedAt };
      });
    },
    protection() {
      const storageKeys = new Set(dirty.keys()), blobIds = new Set<string>();
      const active = recordFor(activeOwner); if (active) storageKeys.add(draftStorageKey(targetId, active.kind, active.key));
      for (const record of drafts.values()) if (record.kind === "pending-prompt")
        storageKeys.add(draftStorageKey(targetId, record.kind, record.key));
      for (const change of dirty.values()) if (change.record) for (const node of change.record.snapshot.doc.nodes) {
        if (node.type !== "chip" || !node.chip.image) continue;
        const id = imageId(node.chip.image); if (id) blobIds.add(id);
      }
      return { storageKeys, blobIds };
    },
    applyEviction(changed, deleted) {
      let touched = false;
      for (const storageKey of deleted) {
        const record = [...drafts.values()].find(value => draftStorageKey(targetId, value.kind, value.key) === storageKey);
        if (!record) continue;
        touchedOwners.add(record.key); drafts.delete(record.key); persisted.delete(storageKey); touched = true;
        if (record.boundSessionId) boundSessions.delete(record.boundSessionId); sessionsByDraft.delete(record.key);
      }
      for (const stored of changed) {
        if (stored.targetId !== targetId) continue;
        const record = drafts.get(stored.key); if (!record) continue;
        const imageIds = new Set(stored.doc.nodes.flatMap(node => node.type === "chip" && node.chip.imageBlobId ? [node.chip.id] : []));
        const nodes = record.snapshot.doc.nodes.flatMap((node): ComposerNode[] => {
          if (node.type === "text" || !node.chip.image || imageIds.has(node.chip.id)) return [node];
          if (!node.chip.path) return [];
          const { image: _image, ...chip } = node.chip;
          return [{ type: "chip", chip }];
        });
        const snapshot = localizeDraftSnapshot(snapshotFromDoc({ ...record.snapshot.doc, nodes }), localeZh);
        drafts.set(record.key, { ...record, snapshot, titlePreview: stored.titlePreview }); persisted.set(stored.storageKey, stored); touched = true;
      }
      if (touched) { publishPresence(); refreshNewChats(true); }
    },
    dispose() {
      disposed = true; unregister?.();
      if (flushTimer !== undefined) clearTimeout(flushTimer);
      if (titleTimer !== undefined) clearTimeout(titleTimer);
      flushTimer = titleTimer = undefined; presenceListeners.clear(); newChatListeners.clear();
      dirty.clear(); blobCache.clear(); blobLoads.clear(); imageWrites.clear(); allBooks.delete(book);
    },
    get hydrated() { return hydrated; },
    get size() { return drafts.size; },
  };
  const unregister = preview ? undefined : getDraftRescueCoordinator().register(book);
  allBooks.add(book);
  return book;
}

export function __resetComposerDraftBooksForTests(options: { preservePersistence?: boolean } = {}): void {
  for (const book of [...allBooks]) book.dispose();
  sessionBooks.clear(); __resetDraftPersistenceForTests(options.preservePersistence); __resetDraftImageHashesForTests();
}
