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
import { parentPort, workerData } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
const { dbPath, cutoff, todayStart, tomorrowStart } = workerData;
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
    parentPort.postMessage(undefined);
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
    parentPort.postMessage({ byHour, sideChannels });
  }
} finally {
  db.close();
}
`;
const workerEntry = new URL(`data:text/javascript,${encodeURIComponent(workerSource)}`);

export function readUsageDbRows(dbPath: string, nowMs: number): Promise<UsageDbRows | undefined> {
  const today = new Date(nowMs);
  today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerEntry, {
      workerData: {
        dbPath,
        cutoff: nowMs - YEAR_LOOKBACK_DAYS * 86_400_000,
        todayStart: today.getTime(),
        tomorrowStart: tomorrow.getTime(),
      },
      name: "studio-usage",
    });
    let result: UsageDbRows | undefined;
    worker.once("message", (rows: UsageDbRows | undefined) => { result = rows; });
    worker.once("error", reject);
    worker.once("exit", code => {
      if (code === 0) resolve(result);
      else reject(new Error(`Usage worker exited (${code})`));
    });
  });
}
