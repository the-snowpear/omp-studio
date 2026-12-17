/**
 * Local preview bytes for sent user-bubble thumbnails.
 * Public transcript still strips images; this store is renderer UI memory
 * (IndexedDB), not Host / client-contract / Studio Bridge.
 */

import type { ComposerDoc, PromptImage } from "../composer/types";
import { localizeImageChipLabel } from "../composer/serialize";
import { toThumbnail } from "./thumbnailImage";

export type UserMessageThumb = {
  readonly label: string;
  readonly path?: string;
  readonly image: PromptImage;
};

export type UserThumbMap = { readonly [itemId: string]: readonly UserMessageThumb[] };

export type UserThumbStore = {
  load(sessionId: string, itemIds: readonly string[]): Promise<UserThumbMap>;
  save(sessionId: string, itemId: string, thumbs: readonly UserMessageThumb[], clientSubmissionId?: string): Promise<readonly UserMessageThumb[]>;
  recent?(sessionId: string, itemId: string, clientSubmissionId: string): readonly UserMessageThumb[] | undefined;
  dropSession(sessionId: string): Promise<void>;
  copySession(sourceSessionId: string, destinationSessionId: string, keptItemIds: readonly string[]): Promise<void>;
};

const DB_NAME = "omp-studio-ui";
const STORE_NAME = "user-message-thumbs";
/**
 * v2 起存的是降采样后的缩略图（`toThumbnail`），v1 存的是原图 base64。
 * 升级时直接删表重建：这是纯本地预览缓存，历史消息的缩略图退回附件占位而已，
 * 不值得为它写迁移，更不值得把一堆原图继续读进内存。
 */
const DB_VERSION = 2;

/** Encode outside the IndexedDB transaction. Never persist an oversized original. */
async function thumbnailsForStorage(thumbs: readonly UserMessageThumb[]): Promise<readonly UserMessageThumb[]> {
  const rows = await Promise.all(thumbs.map(async thumb => {
    const image = await toThumbnail(thumb.image);
    return image && { ...thumb, image };
  }));
  return rows.filter(row => row !== undefined);
}

/**
 * 用户消息里图片字节的保留预算。
 *
 * `userDisplays` / `userThumbs` 原来只有 `slice(-maxRows)` 的**条数**上限（2000 条），
 * 没有字节上限，而每个 chip 携带的是**原图** base64（composer 侧允许单张 16 MiB、
 * 单次 64 MiB）。一张 4K 截图 base64 就是 6~7 MB，几十张就是 GB 级，而且
 * `trimAncillary` 只会在条目数超过 2000 时才开始丢。
 *
 * 8 MiB 与对话窗口本身的 `DEFAULT_MAX_BYTES`（24 MiB）同量级：图片是装饰，
 * 不该比转写正文更能占内存。超出预算时从最旧的消息开始丢，历史消息的行内缩略图
 * 退回附件占位，正文与附件名不受影响。
 */
export const USER_IMAGE_BUDGET_BYTES = 8 * 1024 * 1024;

/** base64 是 ASCII，一字符一字节，所以直接用长度即可，不必再编码一遍。 */
function imageBytes(image: PromptImage | undefined): number {
  return image === undefined ? 0 : image.data.length;
}

const docImageBytesCache = new WeakMap<object, number>();

/** 一个展示用 doc 携带的图片字节数。doc 不可变，所以按对象身份记忆。 */
export function docImageBytes(doc: ComposerDoc): number {
  const cached = docImageBytesCache.get(doc);
  if (cached !== undefined) return cached;
  let bytes = 0;
  for (const node of doc.nodes) {
    if (node.type === "chip" && node.chip.kind === "image") bytes += imageBytes(node.chip.image);
  }
  docImageBytesCache.set(doc, bytes);
  return bytes;
}

const thumbsImageBytesCache = new WeakMap<object, number>();

export function thumbsImageBytes(thumbs: readonly UserMessageThumb[]): number {
  const cached = thumbsImageBytesCache.get(thumbs);
  if (cached !== undefined) return cached;
  let bytes = 0;
  for (const thumb of thumbs) bytes += imageBytes(thumb.image);
  thumbsImageBytesCache.set(thumbs, bytes);
  return bytes;
}

/**
 * 从最新往回保留，直到图片字节超过预算为止。零字节的条目（纯文本消息）永不因为
 * 预算被丢弃 —— 它们不占图片预算，丢掉只会白白损失正文的展示副本。
 */
export function capByImageBytes<T>(
  entries: readonly (readonly [string, T])[],
  bytesOf: (value: T) => number,
  budget = USER_IMAGE_BUDGET_BYTES,
): Array<readonly [string, T]> {
  let spent = 0;
  const kept: Array<readonly [string, T]> = [];
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    const bytes = bytesOf(entry[1]);
    if (bytes > 0) {
      if (spent + bytes > budget) continue;
      spent += bytes;
    }
    kept.push(entry);
  }
  kept.reverse();
  return kept;
}

export function thumbsFromDoc(doc: ComposerDoc): UserMessageThumb[] {
  const thumbs: UserMessageThumb[] = [];
  for (const node of doc.nodes) {
    if (node.type !== "chip" || node.chip.kind !== "image" || node.chip.image === undefined) continue;
    thumbs.push({
      label: node.chip.label,
      image: node.chip.image,
      ...(node.chip.path === undefined ? {} : { path: node.chip.path }),
    });
  }
  return thumbs;
}

export function attachUserThumbs(doc: ComposerDoc, thumbs: readonly UserMessageThumb[]): ComposerDoc {
  if (thumbs.length === 0) return doc;
  const byPath = new Map<string, number>();
  const byLabel = new Map<string, number>();
  const unused = new Set<number>();
  for (const [index, thumb] of thumbs.entries()) {
    if (thumb.path !== undefined) byPath.set(thumb.path.replaceAll("\\", "/"), index);
    byLabel.set(localizeImageChipLabel(thumb.label, true), index);
    unused.add(index);
  }
  return {
    nodes: doc.nodes.map((node) => {
      if (node.type !== "chip" || node.chip.kind !== "image") return node;
      const fromPath = node.chip.path === undefined ? undefined : byPath.get(node.chip.path.replaceAll("\\", "/"));
      const fromLabel = byLabel.get(localizeImageChipLabel(node.chip.label, true));
      let index = fromPath ?? (fromLabel !== undefined &&
        (node.chip.path !== undefined || thumbs[fromLabel]!.path === undefined) ? fromLabel : undefined);
      if (node.chip.image !== undefined) {
        if (index !== undefined) unused.delete(index);
        return node;
      }
      index ??= [...unused].find(candidate => (thumbs[candidate]!.path !== undefined) === (node.chip.path !== undefined));
      if (index === undefined) return node;
      unused.delete(index);
      return { type: "chip", chip: { ...node.chip, image: thumbs[index]!.image } };
    }),
  };
}

export function mergeThumbMaps(base: UserThumbMap, extra: UserThumbMap): UserThumbMap {
  if (Object.keys(extra).length === 0) return base;
  return { ...base, ...extra };
}

type StoredRow = {
  readonly id: string;
  readonly sessionId: string;
  readonly itemId: string;
  readonly images: readonly UserMessageThumb[];
};

function recordId(sessionId: string, itemId: string): string {
  return `${sessionId}\u0000${itemId}`;
}

/** Read newest visible messages first, retaining the same image budget as the conversation. */
async function loadSelectedThumbs(
  itemIds: readonly string[],
  read: (itemId: string) => Promise<readonly UserMessageThumb[] | undefined>,
): Promise<UserThumbMap> {
  const kept: Array<readonly [string, readonly UserMessageThumb[]]> = [];
  let spent = 0;
  for (let index = itemIds.length - 1; index >= 0; index -= 1) {
    const itemId = itemIds[index]!;
    const images = await read(itemId);
    if (images === undefined || images.length === 0) continue;
    const bytes = thumbsImageBytes(images);
    if (spent + bytes > USER_IMAGE_BUDGET_BYTES) continue;
    spent += bytes;
    kept.push([itemId, images]);
  }
  return Object.fromEntries(kept.reverse());
}

/** A replacement engine can open the same message while its preview is still encoding. */
function withThumbnailStorage(storage: Omit<UserThumbStore, "save"> & {
  save(sessionId: string, itemId: string, images: readonly UserMessageThumb[]): Promise<void>;
}): UserThumbStore {
  const writes = new Map<string, Map<string, Promise<readonly UserMessageThumb[]>>>();
  // A replacement view can paint before IndexedDB answers. Only a recent
  // exact receipt may bridge that frame. Never retain a transcript or a draft.
  type Preview = { submission: string; images: readonly UserMessageThumb[] };
  let recent = new Map<string, Preview>();
  function remember(key: string, submission: string, images: readonly UserMessageThumb[]) {
    recent.delete(key);
    if (!images.length) return;
    recent.set(key, { submission, images });
    recent = new Map(capByImageBytes([...recent].slice(-32), row => thumbsImageBytes(row.images)));
  }
  return {
    recent(sessionId, itemId, submission) {
      const row = recent.get(recordId(sessionId, itemId));
      return row?.submission === submission ? row.images : undefined;
    },
    async save(sessionId, itemId, thumbs, submission) {
      const pending = writes.get(sessionId) ?? new Map<string, Promise<readonly UserMessageThumb[]>>();
      const existing = pending.get(itemId);
      if (existing) return existing;
      const key = recordId(sessionId, itemId);
      if (submission) remember(key, submission, thumbs);
      const writing = thumbnailsForStorage(thumbs).then(async images => {
        if (submission) remember(key, submission, images);
        if (images.length) await storage.save(sessionId, itemId, images);
        return images;
      });
      pending.set(itemId, writing);
      writes.set(sessionId, pending);
      try { return await writing; }
      finally {
        pending.delete(itemId);
        if (!pending.size) writes.delete(sessionId);
      }
    },
    async load(sessionId, itemIds) {
      const pending = writes.get(sessionId);
      if (pending) await Promise.allSettled(pending.values());
      return storage.load(sessionId, itemIds);
    },
    async dropSession(sessionId) {
      const pending = writes.get(sessionId);
      if (pending) await Promise.allSettled(pending.values());
      for (const key of recent.keys()) if (key.startsWith(recordId(sessionId, ""))) recent.delete(key);
      return storage.dropSession(sessionId);
    },
    async copySession(source, destination, keptItemIds) {
      const pending = writes.get(source);
      if (pending) await Promise.allSettled(pending.values());
      return storage.copySession(source, destination, keptItemIds);
    },
  };
}

export function createMemoryThumbStore(): UserThumbStore {
  const sessions = new Map<string, Map<string, readonly UserMessageThumb[]>>();
  return withThumbnailStorage({
    async load(sessionId, itemIds) {
      const rows = sessions.get(sessionId);
      if (rows === undefined) return {};
      return loadSelectedThumbs(itemIds, async itemId => rows.get(itemId));
    },
    async save(sessionId, itemId, stored) {
      const rows = sessions.get(sessionId) ?? new Map();
      rows.set(itemId, stored);
      sessions.set(sessionId, rows);
    },
    async dropSession(sessionId) {
      sessions.delete(sessionId);
    },
    async copySession(sourceSessionId, destinationSessionId, keptItemIds) {
      const source = sessions.get(sourceSessionId);
      if (!source) return;
      const destination = sessions.get(destinationSessionId) ?? new Map();
      for (const id of keptItemIds) { const images = source.get(id); if (images) destination.set(id, images); }
      sessions.set(destinationSessionId, destination);
    },
  });
}

function requestValue<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function openThumbDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      // v1 的行是原图；删表重建，别把它们带进 v2。
      if (db.objectStoreNames.contains(STORE_NAME)) db.deleteObjectStore(STORE_NAME);
      const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
      store.createIndex("sessionId", "sessionId", { unique: false });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
  });
}

export function createIndexedDbThumbStore(): UserThumbStore {
  const withStore = async <T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => Promise<T>): Promise<T> => {
    const db = await openThumbDb();
    try {
      const tx = db.transaction(STORE_NAME, mode);
      return await run(tx.objectStore(STORE_NAME));
    } finally {
      db.close();
    }
  };
  return withThumbnailStorage({
    async load(sessionId, itemIds) {
      if (itemIds.length === 0) return {};
      return withStore("readonly", async (store) => {
        const keys = new Set(
          (await requestValue(store.index("sessionId").getAllKeys(sessionId))) as string[],
        );
        if (keys.size === 0) return {};
        return loadSelectedThumbs(itemIds, async (itemId) => {
          const id = recordId(sessionId, itemId);
          if (!keys.has(id)) return undefined;
          const row = await requestValue(store.get(id)) as StoredRow | undefined;
          return row?.images;
        });
      });
    },
    async save(sessionId, itemId, stored) {
      await withStore("readwrite", async (store) => {
        const row: StoredRow = { id: recordId(sessionId, itemId), sessionId, itemId, images: stored };
        await requestValue(store.put(row));
      });
    },
    async copySession(sourceSessionId, destinationSessionId, keptItemIds) {
      if (sourceSessionId === destinationSessionId || keptItemIds.length === 0) return;
      const db = await openThumbDb();
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(STORE_NAME, "readwrite");
          const store = tx.objectStore(STORE_NAME);
          tx.oncomplete = () => resolve();
          tx.onerror = tx.onabort = () => reject(tx.error ?? new Error("IndexedDB copy failed"));
          for (const itemId of new Set(keptItemIds)) {
            const read = store.get(recordId(sourceSessionId, itemId));
            read.onsuccess = () => {
              const row = read.result as StoredRow | undefined;
              if (row) store.put({ ...row, id: recordId(destinationSessionId, itemId), sessionId: destinationSessionId });
            };
          }
        });
      } finally { db.close(); }
    },
    async dropSession(sessionId) {
      await withStore("readwrite", async (store) => {
        await new Promise<void>((resolve, reject) => {
          const cursor = store.index("sessionId").openKeyCursor(sessionId);
          cursor.onerror = () => reject(cursor.error ?? new Error("IndexedDB cursor failed"));
          cursor.onsuccess = () => {
            const row = cursor.result;
            if (row === null) { resolve(); return; }
            store.delete(row.primaryKey);
            row.continue();
          };
        });
      });
    },
  });
}

export function createDefaultThumbStore(): UserThumbStore {
  return typeof indexedDB === "undefined" ? createMemoryThumbStore() : createIndexedDbThumbStore();
}

let sharedThumbStore: UserThumbStore | undefined;

/**
 * Module-level shared thumbnail store. Conversation engines use this by
 * default so a deleted session's preview bytes can be dropped from IndexedDB
 * from anywhere (e.g. App after a successful session.delete). Tests inject
 * their own store through `input.thumbStore` and never touch this singleton.
 */
export function getDefaultThumbStore(): UserThumbStore {
  if (sharedThumbStore === undefined) sharedThumbStore = createDefaultThumbStore();
  return sharedThumbStore;
}
