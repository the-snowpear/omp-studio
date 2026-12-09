import type { DraftBlobMetadata, DraftRescueEntry, PersistedDraftBlob, PersistedDraftRecord } from "./draftSanitize";

export interface DraftPersistence {
  listRecords(targetId?: string | null): Promise<readonly PersistedDraftRecord[]>;
  readRecord(storageKey: string): Promise<PersistedDraftRecord | undefined>;
  putRecord(record: PersistedDraftRecord): Promise<void>;
  deleteRecord(storageKey: string): Promise<void>;
  readBlob(blobId: string): Promise<PersistedDraftBlob | undefined>;
  putBlob(blob: PersistedDraftBlob): Promise<void>;
  listBlobMetadata(): Promise<readonly DraftBlobMetadata[]>;
  deleteBlob(blobId: string): Promise<void>;
  dispose?(): void;
}

export function createMemoryDraftPersistence(): DraftPersistence {
  const records = new Map<string, PersistedDraftRecord>(), blobs = new Map<string, PersistedDraftBlob>();
  return {
    async listRecords(targetId) { return [...records.values()].filter(record => targetId === undefined || record.targetId === targetId); },
    async readRecord(key) { return records.get(key); },
    async putRecord(record) { records.set(record.storageKey, record); },
    async deleteRecord(key) { records.delete(key); },
    async readBlob(id) { return blobs.get(id); },
    async putBlob(blob) { if (!blobs.has(blob.blobId)) blobs.set(blob.blobId, blob); },
    async listBlobMetadata() { return [...blobs.values()].map(({ blobId, bytes }) => ({ blobId, bytes })); },
    async deleteBlob(id) { blobs.delete(id); },
  };
}

export const DRAFT_DATABASE_NAME = "omp-studio-drafts";
export const DRAFT_RESCUE_KEY = "omp.draft-rescue.v1";
export const DRAFT_RESCUE_BUDGET_BYTES = 256 * 1024;

function requestValue<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

export function createIndexedDbDraftPersistence(): DraftPersistence {
  let database: Promise<IDBDatabase> | undefined;
  const open = (): Promise<IDBDatabase> => database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DRAFT_DATABASE_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore("records", { keyPath: "storageKey" });
      const blobs = db.createObjectStore("blobs", { keyPath: "blobId" });
      // Key cursors expose sizes without materializing up to 128 MiB of base64.
      blobs.createIndex("bytes", "bytes");
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => { request.result.close(); database = undefined; };
      resolve(request.result);
    };
    request.onerror = () => { database = undefined; reject(request.error ?? new Error("IndexedDB open failed")); };
  });
  const withStore = async <T>(name: "records" | "blobs", mode: IDBTransactionMode, run: (store: IDBObjectStore) => Promise<T>): Promise<T> => {
    const db = await open(), tx = db.transaction(name, mode);
    const committed = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    });
    const [result] = await Promise.all([run(tx.objectStore(name)), committed]);
    return result;
  };
  return {
    async listRecords(targetId) {
      const rows = await withStore("records", "readonly", store => requestValue(store.getAll())) as PersistedDraftRecord[];
      return targetId === undefined ? rows : rows.filter(record => record.targetId === targetId);
    },
    async readRecord(key) { return withStore("records", "readonly", store => requestValue(store.get(key))) as Promise<PersistedDraftRecord | undefined>; },
    async putRecord(record) { await withStore("records", "readwrite", store => requestValue(store.put(record))); },
    async deleteRecord(key) { await withStore("records", "readwrite", store => requestValue(store.delete(key))); },
    async readBlob(id) { return withStore("blobs", "readonly", store => requestValue(store.get(id))) as Promise<PersistedDraftBlob | undefined>; },
    async putBlob(blob) {
      await withStore("blobs", "readwrite", store => new Promise<void>((resolve, reject) => {
        const read = store.getKey(blob.blobId);
        read.onerror = () => reject(read.error);
        read.onsuccess = () => {
          if (read.result !== undefined) { resolve(); return; }
          requestValue(store.put(blob)).then(() => resolve(), reject);
        };
      }));
    },
    async listBlobMetadata() {
      return withStore("blobs", "readonly", store => new Promise<DraftBlobMetadata[]>((resolve, reject) => {
        const rows: DraftBlobMetadata[] = [], cursor = store.index("bytes").openKeyCursor();
        cursor.onerror = () => reject(cursor.error);
        cursor.onsuccess = () => {
          const entry = cursor.result;
          if (!entry) { resolve(rows); return; }
          rows.push({ blobId: entry.primaryKey as string, bytes: entry.key as number });
          entry.continue();
        };
      }));
    },
    async deleteBlob(id) { await withStore("blobs", "readwrite", store => requestValue(store.delete(id))); },
    dispose() { void database?.then(db => db.close(), () => {}); database = undefined; },
  };
}

let defaultPersistence: DraftPersistence | undefined;
export function getDefaultDraftPersistence(): DraftPersistence {
  return defaultPersistence ??= typeof indexedDB === "undefined" ? createMemoryDraftPersistence() : createIndexedDbDraftPersistence();
}

// All target books share a serial metadata/GC queue. An older flush must never
// collect a new target's attachment before that target has written its record.
let persistenceQueues = new WeakMap<DraftPersistence, Promise<unknown>>();
export function runDraftPersistenceTask<T>(persistence: DraftPersistence, run: () => Promise<T>): Promise<T> {
  const result = (persistenceQueues.get(persistence) ?? Promise.resolve()).then(run);
  persistenceQueues.set(persistence, result.catch(() => {}));
  return result;
}

export interface DraftRescueSource { getRescueEntries(): readonly DraftRescueEntry[]; }

function rescueKey(entry: DraftRescueEntry): string { return entry.op === "put" ? entry.record.storageKey : entry.storageKey; }
function rescueTime(entry: DraftRescueEntry): number { return entry.op === "put" ? entry.record.updatedAt : entry.updatedAt; }

function readRescueEntries(raw: string | null): readonly DraftRescueEntry[] {
  if (!raw) return [];
  try { const value = JSON.parse(raw) as readonly DraftRescueEntry[]; return Array.isArray(value) ? value : []; }
  catch { return []; }
}

/** Deletions win equal timestamps and get first claim on the bounded slot. */
function mergedRescueEntries(entries: readonly DraftRescueEntry[]): readonly DraftRescueEntry[] {
  const merged = new Map<string, DraftRescueEntry>();
  for (const entry of entries) {
    const previous = merged.get(rescueKey(entry));
    if (!previous || rescueTime(entry) > rescueTime(previous) || (rescueTime(entry) === rescueTime(previous) && entry.op === "delete")) merged.set(rescueKey(entry), entry);
  }
  const sorted = [...merged.values()].sort((a, b) => Number(b.op === "delete") - Number(a.op === "delete") || rescueTime(b) - rescueTime(a));
  const kept: DraftRescueEntry[] = [];
  let bytes = 2;
  const encoder = new TextEncoder();
  for (const entry of sorted) {
    const size = encoder.encode(JSON.stringify(entry)).byteLength + (kept.length ? 1 : 0);
    if (bytes + size > DRAFT_RESCUE_BUDGET_BYTES) continue;
    kept.push(entry); bytes += size;
  }
  return kept;
}

/** One listener set and one rescue key cover local and every remote target. */
export class DraftRescueCoordinator {
  private sources = new Set<DraftRescueSource>();
  private listening = false;
  private mergePromise: Promise<void> | undefined;
  private savedEntries: readonly DraftRescueEntry[] = [];

  register(source: DraftRescueSource): () => void {
    this.sources.add(source);
    if (!this.listening && typeof window !== "undefined") {
      window.addEventListener("pagehide", this.save);
      window.addEventListener("beforeunload", this.save);
      document.addEventListener("visibilitychange", this.onVisibilityChange);
      this.listening = true;
    }
    return () => { this.sources.delete(source); if (!this.sources.size) this.removeListeners(); };
  }

  private onVisibilityChange = (): void => { if (document.visibilityState === "hidden") this.save(); };

  save = (): void => {
    const changes = [...this.sources].flatMap(source => source.getRescueEntries());
    if (!changes.length) return;
    try {
      const entries = mergedRescueEntries([...readRescueEntries(localStorage.getItem(DRAFT_RESCUE_KEY)), ...changes]);
      localStorage.setItem(DRAFT_RESCUE_KEY, JSON.stringify(entries));
      this.savedEntries = entries;
    } catch { /* Private browsing/quota errors leave the in-memory draft intact. */ }
  };

  getProtectedBlobIds(): ReadonlySet<string> {
    return new Set(this.savedEntries.flatMap(entry => entry.op === "put" ? entry.record.blobIds : []));
  }

  /** A committed clear must also retire an older rescue put, or it could revive. */
  acknowledge(committed: readonly DraftRescueEntry[]): void {
    if (!this.savedEntries.length) return;
    try {
      const times = new Map(committed.map(entry => [rescueKey(entry), rescueTime(entry)]));
      const entries = readRescueEntries(localStorage.getItem(DRAFT_RESCUE_KEY)).filter(entry => rescueTime(entry) > (times.get(rescueKey(entry)) ?? -Infinity));
      if (entries.length) localStorage.setItem(DRAFT_RESCUE_KEY, JSON.stringify(entries));
      else localStorage.removeItem(DRAFT_RESCUE_KEY);
      this.savedEntries = entries;
    } catch { /* The next successful startup merge can still consume the slot. */ }
  }

  mergeIntoPersistence(persistence: DraftPersistence = getDefaultDraftPersistence()): Promise<void> {
    if (!this.mergePromise) {
      this.mergePromise = runDraftPersistenceTask(persistence, async () => {
        let raw: string | null;
        try { raw = localStorage.getItem(DRAFT_RESCUE_KEY); } catch { return; }
        while (raw !== null) {
          const entries = mergedRescueEntries(readRescueEntries(raw));
          const records = new Map((await persistence.listRecords()).map(record => [record.storageKey, record]));
          for (const entry of entries) {
            const previous = records.get(rescueKey(entry));
            if (entry.op === "delete") {
              if (!previous || previous.updatedAt <= entry.updatedAt) await persistence.deleteRecord(entry.storageKey);
            } else if (!previous || previous.updatedAt < entry.record.updatedAt) {
              await persistence.putRecord(entry.record);
            }
          }
          // A visibility event may have added newer edits while IDB was committing.
          const latest = localStorage.getItem(DRAFT_RESCUE_KEY);
          if (latest === raw) { localStorage.removeItem(DRAFT_RESCUE_KEY); this.savedEntries = []; return; }
          raw = latest;
        }
      }).catch(error => { this.mergePromise = undefined; throw error; });
    }
    return this.mergePromise;
  }

  private removeListeners(): void {
    if (!this.listening) return;
    window.removeEventListener("pagehide", this.save);
    window.removeEventListener("beforeunload", this.save);
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    this.listening = false;
  }

  dispose(): void {
    this.removeListeners(); this.sources.clear(); this.savedEntries = []; this.mergePromise = undefined;
  }
}

let rescueCoordinator: DraftRescueCoordinator | undefined;
export function getDraftRescueCoordinator(): DraftRescueCoordinator { return rescueCoordinator ??= new DraftRescueCoordinator(); }
export function mergeRescueIntoPersistence(persistence: DraftPersistence = getDefaultDraftPersistence()): Promise<void> {
  return getDraftRescueCoordinator().mergeIntoPersistence(persistence);
}

export function __resetDraftPersistenceForTests(preservePersistence = false): void {
  rescueCoordinator?.dispose(); rescueCoordinator = undefined;
  persistenceQueues = new WeakMap();
  if (!preservePersistence) { defaultPersistence?.dispose?.(); defaultPersistence = undefined; }
}
