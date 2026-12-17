import { Worker } from "node:worker_threads";

const YEAR_LOOKBACK_DAYS = 400;

export interface UsageDbRows {
  readonly byHour: readonly { date: string; hour: number | null; model: string; tokens: number }[];
  readonly sideChannels: readonly { purpose: string; api: string; provider: string; model: string; requests: number; tokens: number }[];
}

export function localDate(ts: number): string {
  const date = new Date(ts);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

// As with file-digests, a self-contained Worker runs in the desktop and bundled
// Web/SSH Hosts. SQLite scans and groups the rows before returning aggregates.
const workerSource = `
import { parentPort } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
function aggregate({ dbPath, cutoff, todayStart, tomorrowStart }) {
function localDate(raw) {
  const ts = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(ts)) return null;
  const date = new Date(ts);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return \`\${year}-\${month}-\${day}\`;
}
function localHour(raw) {
  const ts = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(ts) && ts >= todayStart && ts < tomorrowStart ? new Date(ts).getHours() : null;
}
const db = new DatabaseSync(dbPath, { readOnly: true });
try {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'messages'").get()) {
    return undefined;
  } else {
    db.function("local_date", localDate);
    db.function("local_hour", localHour);
    const hasPurpose = db.prepare("PRAGMA table_info(messages)").all().some(column => column.name === "purpose");
    const byHour = db.prepare(
      "SELECT local_date(timestamp) AS date, local_hour(timestamp) AS hour, " +
      "model, SUM(CAST(total_tokens AS REAL)) AS tokens FROM messages " +
      "WHERE timestamp >= ? AND CAST(timestamp AS REAL) >= ? AND CAST(total_tokens AS REAL) > 0" +
      (hasPurpose ? " AND (purpose IS NULL OR purpose = 'discarded-turn')" : "") +
      " GROUP BY date, hour, model"
    ).all(cutoff, cutoff);
    const sideChannels = hasPurpose ? db.prepare(
      "SELECT purpose, api, provider, model, COUNT(*) AS requests, SUM(CAST(total_tokens AS REAL)) AS tokens " +
      "FROM messages WHERE timestamp >= ? AND CAST(timestamp AS REAL) >= ? AND purpose IS NOT NULL AND purpose != 'discarded-turn' " +
      "GROUP BY purpose, api, provider, model"
    ).all(cutoff, cutoff) : [];
    return { byHour, sideChannels };
  }
} finally {
  db.close();
}
}
parentPort.on("message", job => {
  try { parentPort.postMessage(aggregate(job)); }
  catch { parentPort.postMessage(undefined); }
});
`;
const workerEntry = new URL(`data:text/javascript,${encodeURIComponent(workerSource)}`);

// One connection per read, one lightweight thread per Host. Never retain
// database handles across profile switches, failed reads or WAL checkpoints.
let worker: Worker | undefined;
let tail = Promise.resolve();
export function readUsageDbRows(dbPath: string, nowMs: number): Promise<UsageDbRows | undefined> {
  const today = new Date(nowMs);
  today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const result = tail.then(() => new Promise<UsageDbRows | undefined>((resolve, reject) => {
    const current = worker ??= new Worker(workerEntry, { name: "studio-usage" });
    const finish = (rows: UsageDbRows | undefined) => {
      current.off("error", failed);
      current.unref();
      resolve(rows);
    };
    const failed = (error: Error) => {
      worker = undefined;
      current.off("message", finish);
      reject(error);
    };
    current.ref();
    current.once("message", finish);
    current.once("error", failed);
    current.postMessage({ dbPath, cutoff: nowMs - YEAR_LOOKBACK_DAYS * 86_400_000,
      todayStart: today.getTime(), tomorrowStart: tomorrow.getTime() });
  }));
  tail = result.then(() => {}, () => {});
  return result;
}
