import { EventEmitter } from "node:events";
import { Worker } from "node:worker_threads";
import type { ChildProcess, ExecFileException, SpawnOptions } from "node:child_process";

/**
 * Each stream-owning child gets its own event loop. A subsequent native
 * process creation cannot stall its stdin, drain, exit or containment events.
 * Worker stdio supplies backpressure in both directions. There is no public
 * IPC method that can choose a binary or forward a command line.
 */
const entry = new URL("data:text/javascript," + encodeURIComponent(`
import { parentPort, workerData } from "node:worker_threads";
import { spawn, execFile } from "node:child_process";
const { file, args, options, collect } = workerData;
const start = performance.now();
const child = collect ? execFile(file, args, options, (error, stdout) => {
  parentPort.postMessage({ type: "result", error, code: error?.code, signal: error?.signal, killed: error?.killed, stdout });
}) : spawn(file, args, options);
const createMs = performance.now() - start;
if (child.stdin) {
  child.stdin.on("error", error => parentPort.postMessage({ type: "stdinError", error, code: error.code }));
  process.stdin.pipe(child.stdin);
}
if (!collect) {
  child.stdout?.pipe(process.stdout, { end: false });
  child.stderr?.pipe(process.stderr, { end: false });
}
parentPort.on("message", signal => child.kill(signal));
child.once("spawn", () => parentPort.postMessage({ type: "spawn", pid: child.pid, createMs }));
child.on("error", error => parentPort.postMessage({ type: "error", error, code: error.code }));
child.once("exit", (code, signal) => parentPort.postMessage({ type: "exit", code, signal }));
child.once("close", (code, signal) => {
  if (child.stdin) { process.stdin.unpipe(child.stdin); process.stdin.pause(); }
  parentPort.postMessage({ type: "close", code, signal });
  parentPort.close();
});
`));

export type CollectedOutput = (error: ExecFileException | null, stdout: string) => void;
export interface WorkerProcessOptions extends SpawnOptions {
  onComplete?: CollectedOutput;
  maxBuffer?: number;
  onCreated?(milliseconds: number): void;
}

/** The caller uses spawn/error/exit/close, kill, ref/unref and piped stdio only. */
export function spawnInWorker(file: string, args: readonly string[], options: WorkerProcessOptions = {}): ChildProcess {
  const { signal, onCreated, onComplete, ...launch } = options;
  signal?.throwIfAborted();
  const stdio = options.stdio ?? "pipe";
  const piped = (index: number) => typeof stdio === "string" ? stdio === "pipe" : (stdio[index] ?? "pipe") === "pipe";
  if (stdio === "inherit" || (Array.isArray(stdio) && stdio.includes("inherit")))
    throw new Error("Worker children cannot inherit stdio");
  const worker = new Worker(entry, {
    name: "studio-child", stdin: piped(0), stdout: true, stderr: true, execArgv: [],
    workerData: { file, args, collect: Boolean(onComplete), options: { ...launch, env: { ...(options.env ?? process.env) } } },
  });
  const child = Object.assign(new EventEmitter(), {
    pid: undefined as number | undefined, exitCode: null as number | null, signalCode: null as NodeJS.Signals | null,
    killed: false, stdin: worker.stdin, stdout: piped(1) ? worker.stdout : null, stderr: piped(2) ? worker.stderr : null,
    kill(sig: NodeJS.Signals | number = "SIGTERM") {
      if (closed || child.exitCode !== null || child.signalCode !== null) return false;
      worker.postMessage(sig);
      child.killed = true;
      return true;
    },
    ref() { worker.ref(); },
    unref() { worker.unref(); },
  });
  let closed = false;
  const abort = () => child.kill(options.killSignal);
  signal?.addEventListener("abort", abort, { once: true });
  const finish = (code: number | null, sig: NodeJS.Signals | null) => {
    closed = true;
    signal?.removeEventListener("abort", abort);
    child.emit("close", code, sig);
  };
  worker.on("message", message => {
    switch (message.type) {
      case "spawn":
        child.pid = message.pid;
        onCreated?.(message.createMs);
        child.emit("spawn");
        break;
      case "result":
        onComplete?.(message.error && Object.assign(message.error, {
          code: message.code, killed: message.killed, signal: message.signal,
        }), message.stdout);
        break;
      case "error": child.emit("error", Object.assign(message.error, { code: message.code })); break;
      case "stdinError": child.stdin?.destroy(Object.assign(message.error, { code: message.code })); break;
      case "exit":
        child.exitCode = message.code;
        child.signalCode = message.signal;
        child.emit("exit", message.code, message.signal);
        break;
      case "close": finish(message.code, message.signal); break;
    }
  });
  worker.once("error", error => {
    onComplete?.(error as ExecFileException, "");
    child.emit("error", error);
  });
  worker.once("exit", code => {
    if (!closed) finish(code || 1, null);
  });
  return child as unknown as ChildProcess;
}
