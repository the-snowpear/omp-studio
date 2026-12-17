import { execFile } from "node:child_process";
import { Worker } from "node:worker_threads";
import { windowsProcessBinary } from "./windows-process.js";

type WorkingSets = ReadonlyMap<number, number>;
const pending = new Map<string, Promise<WorkingSets>>();

const memoryWorker = new URL("data:text/javascript," + encodeURIComponent(`
import { parentPort, workerData } from "node:worker_threads";
import { createRequire } from "node:module";
const { binary, pids } = workerData;
const api = createRequire(binary)(binary);
const rows = [];
for (const pid of pids) {
  const kib = api.privateWorkingSet(pid);
  if (kib !== undefined) rows.push([pid, kib]);
}
parentPort.postMessage(rows);
`));

function nativeSample(pids: readonly number[]): Promise<WorkingSets> {
  return new Promise(resolve => {
    const worker = new Worker(memoryWorker, { name: "studio-memory", execArgv: [],
      workerData: { binary: windowsProcessBinary, pids } });
    worker.once("message", rows => resolve(new Map(rows)));
    worker.once("error", () => resolve(new Map()));
  });
}

export function legacyWorkingSets(pids: readonly number[]): Promise<WorkingSets> {
  const requested = new Set(pids);
  const filter = pids.map(pid => `IDProcess = ${pid}`).join(" OR ");
  // WorkingSetPrivate is resident, unshared physical memory in bytes, not commit.
  const probe = `
$ErrorActionPreference = 'Stop'
try {
  Get-CimInstance -ClassName Win32_PerfRawData_PerfProc_Process -Property IDProcess,WorkingSetPrivate -Filter '${filter}' | ForEach-Object {
    if ($null -ne $_.WorkingSetPrivate) {
      [Console]::WriteLine("$($_.IDProcess)|$($_.WorkingSetPrivate)")
    }
  }
} catch {}`;
  return new Promise<WorkingSets>(resolve => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", probe],
      { windowsHide: true, timeout: 3000, maxBuffer: 32 * 1024, encoding: "utf8" }, (error, stdout) => {
        if (error && !stdout) {
          resolve(new Map());
          return;
        }
        const values = new Map<number, number>();
        // A killed probe may still have reported some processes. Ignore its unfinished line.
        const lines = stdout.split(/\r?\n/u);
        lines.pop();
        for (const line of lines) {
          const match = /^(\d+)\|(\d+)$/u.exec(line);
          if (!match) continue;
          const pid = Number(match[1]);
          if (requested.has(pid)) values.set(pid, Number(match[2]) / 1024);
        }
        resolve(values);
      });
  });
}

/** Best-effort private resident working sets in KiB; unavailable PIDs are absent. */
export function windowsPrivateWorkingSets(pids: readonly number[], sample = windowsProcessBinary ? nativeSample : legacyWorkingSets): Promise<WorkingSets> {
  // Only OS PID numbers may enter the PowerShell/WQL expression.
  const requested = [...new Set(pids.filter(pid => Number.isInteger(pid) && pid > 0 && pid <= 0xffff_ffff))]
    .sort((a, b) => a - b);
  if (!requested.length) return Promise.resolve(new Map());
  const key = requested.join(",");
  let result = pending.get(key);
  if (!result) {
    result = sample(requested).finally(() => { pending.delete(key); });
    pending.set(key, result);
  }
  return result;
}
