import * as native from "node:child_process";
import { promisify } from "node:util";
import { Worker, isMainThread } from "node:worker_threads";
import { spawnInWorker } from "@omp-studio/studio-host";

// These adapters are internal shell seams, never exposed through preload.
// The headless builds use the native implementations on their own threads.
const main = isMainThread && "type" in process && process.type === "browser";
export const spawn: typeof native.spawn = main ? spawnInWorker as typeof native.spawn : native.spawn;

const entry = new URL("data:text/javascript," + encodeURIComponent(`
import { parentPort, workerData } from "node:worker_threads";
import { execFile } from "node:child_process";
const { file, args, options } = workerData;
const controller = new AbortController();
parentPort.once("message", () => controller.abort());
execFile(file, args, { ...options, signal: controller.signal }, (error, stdout, stderr) => {
  parentPort.postMessage({ error, code: error?.code, stdout, stderr });
  parentPort.close();
});
`));

type Output = string | Buffer;
type Callback = (error: Error | null, stdout: Output, stderr: Output) => void;

function execute(file: string, args: readonly string[] = [], settings: native.ExecFileOptions | Callback = {}, done?: Callback) {
  const callback = typeof settings === "function" ? settings : done!;
  const { signal, ...options } = typeof settings === "function" ? {} : settings;
  const worker = new Worker(entry, { name: "studio-shell", execArgv: [],
    workerData: { file, args, options: { ...options, env: { ...(options.env ?? process.env) } } } });
  const abort = () => worker.postMessage("abort");
  if (signal?.aborted) abort();
  else signal?.addEventListener("abort", abort, { once: true });
  const restore = (data: string | Uint8Array) => typeof data === "string" ? data : Buffer.from(data);
  worker.once("message", ({ error, code, stdout, stderr }) => {
    callback(error && Object.assign(error, { code }), restore(stdout), restore(stderr));
  });
  worker.once("error", error => callback(error as Error, "", ""));
  worker.once("exit", () => signal?.removeEventListener("abort", abort));
}

function run(file: string, args: readonly string[], options: native.ExecFileOptions = {}) {
  return new Promise<{ stdout: Output; stderr: Output }>((resolve, reject) => {
    execute(file, args, options, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stdout, stderr }));
      else resolve({ stdout, stderr });
    });
  });
}

export const execFile = main
  ? Object.assign(execute, { [promisify.custom]: run }) as unknown as typeof native.execFile
  : native.execFile;

export const runShell = main
  ? (command: string, options: native.ExecOptions) => run(command, [], { ...options, shell: true }) as Promise<{ stdout: string; stderr: string }>
  : promisify(native.exec);
