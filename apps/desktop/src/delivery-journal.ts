import { createHash } from "node:crypto";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import type { ConversationSubmission, OutboxEntry, SessionId, WorkspaceId } from "@omp-studio/client-contract";
import { canonicalJson } from "@omp-studio/studio-protocol";

export type Destination = { workspaceId: WorkspaceId; sessionId: SessionId };
export type DeliveryRecord = {
  entry: OutboxEntry;
  digest?: string;
  source: Pick<ConversationSubmission, "workspaceId" | "sessionId" | "draftId">;
  stage: "accepted" | "creating" | "created" | "checkout" | "switching" | "bound" | "dispatching" | "settled";
  reservation?: Destination;
  worktree?: { operationId?: string; workspaceId?: WorkspaceId; worktreeId?: string };
};

export function submissionDigest(input: ConversationSubmission) {
  const { retry: _, prompt, ...rest } = input;
  // Staged upload IDs change on retry. Hash the actual bytes, without retaining
  // a second base64 copy in the canonical request.
  const images = prompt.images?.map(image => image.type === "image"
    ? { mimeType: image.mimeType, sha256: createHash("sha256").update(image.data).digest("hex") } : image);
  return createHash("sha256").update(canonicalJson({ ...rest, prompt: { ...prompt, images } })).digest("hex");
}

// FULL synchronous WAL commits run off the Host control loop. Only the
// receipt and stable target are stored. No prompt, paths, images, launch
// details, error messages, capability tokens or secret values enter SQLite.
const entry = new URL("data:text/javascript," + encodeURIComponent(`
import { parentPort, workerData } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync(workerData);
db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS deliveries (id TEXT PRIMARY KEY, record TEXT NOT NULL)");
const upsert = db.prepare("INSERT INTO deliveries VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET record=excluded.record");
parentPort.on("message", ({ sequence, action, record }) => {
  try {
    let rows;
    if (action === "load") rows = db.prepare("SELECT record FROM deliveries ORDER BY rowid").all().map(row => JSON.parse(row.record));
    if (action === "put") upsert.run(record.entry.id, JSON.stringify(record));
    if (action === "close") db.close();
    parentPort.postMessage({ sequence, rows });
    if (action === "close") parentPort.close();
  } catch (error) { parentPort.postMessage({ sequence, error: error.message }); }
});
`));

/** A single private journal per AuthorityLock. Reopening never reconstructs
 * a job or invokes a model. Only an explicit action can supply the body again. */
export class DeliveryJournal {
  readonly records = new Map<string, DeliveryRecord>();
  readonly #pending = new Map<number, { resolve(records: DeliveryRecord[]): void; reject(error: Error): void }>();
  readonly #barriers = new Map<string, Promise<void>>();
  #worker?: Worker;
  #sequence = 0;
  #revision = 0;
  #failed?: Error;
  #closing = false;
  constructor(readonly file?: string) {}

  static async open(profile: string) {
    const journal = new DeliveryJournal(join(profile, "outbox.sqlite"));
    try { await access(journal.file!); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return journal;
      throw error;
    }
    try {
      for (const row of await journal.#send("load")) {
        journal.records.set(row.entry.id, row);
        journal.#revision = Math.max(journal.#revision, row.entry.revision ?? 0);
      }
      return journal;
    } catch (error) {
      await journal.close();
      throw error;
    }
  }

  #send(action: "load" | "put" | "close", record?: DeliveryRecord) {
    if (this.#failed) return Promise.reject(this.#failed);
    if (!this.#worker) {
      const worker = this.#worker = new Worker(entry, { name: "studio-outbox", workerData: this.file, execArgv: [] });
      const fail = (error: Error) => {
        this.#failed = error;
        for (const task of this.#pending.values()) task.reject(error);
        this.#pending.clear();
      };
      worker.on("error", fail);
      worker.on("exit", () => { if (this.#pending.size || !this.#closing) fail(new Error("Outbox journal closed")); });
      worker.on("message", ({ sequence, rows, error }) => {
        const selected = this.#pending.get(sequence);
        this.#pending.delete(sequence);
        if (error) selected?.reject(new Error(error));
        else selected?.resolve(rows ?? []);
        if (!this.#pending.size) worker.unref();
      });
    }
    const worker = this.#worker;
    worker.ref();
    const sequence = ++this.#sequence;
    return new Promise<DeliveryRecord[]>((resolve, reject) => {
      this.#pending.set(sequence, { resolve, reject });
      worker.postMessage({ sequence, action, record });
    });
  }

  save(row: DeliveryRecord): OutboxEntry {
    const current = row.entry = { ...row.entry, revision: ++this.#revision };
    this.records.set(current.id, row);
    if (this.file) {
      const { error: _, launch: _launch, ...entry } = current;
      const pending = this.#send("put", { ...row, entry }).then(() => {});
      this.#barriers.set(current.id, pending);
      void pending.then(() => {
        if (this.#barriers.get(current.id) === pending) this.#barriers.delete(current.id);
      }, () => { /* observed by the caller at admission or the next effect boundary */ });
    }
    return current;
  }

  durable(id: string) { return this.#barriers.get(id) ?? Promise.resolve(); }
  async close() {
    if (!this.#worker || this.#closing || this.#failed) return;
    this.#closing = true;
    await this.#send("close");
  }
}
