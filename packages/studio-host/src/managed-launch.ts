import { execFile, spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { spawnInWorker, type CollectedOutput } from "./child-process-worker.js";

type LaunchKind = "session" | "probe" | "maintenance" | "statistics";
type Spawner = (file: string, args: readonly string[], options: SpawnOptions & { encoding?: "utf8"; maxBuffer?: number }, collect?: CollectedOutput) => ChildProcess;
type Waiting = { kind: LaunchKind; enter(): void };

export interface LaunchObservation { kind: LaunchKind; queueMs: number; createMs: number }

/** One OS creation at a time per Host. Handshake, streams, shutdown and
 * approvals never consume the creation slot. A queued statistics refresh is
 * always lower priority than foreground work. */
export class ManagedLaunchQueue {
  #busy = false;
  readonly #waiting: Waiting[] = [];

  #advance() {
    if (this.#busy) return;
    const index = this.#waiting.findIndex(row => row.kind !== "statistics");
    this.#waiting.splice(Math.max(index, 0), 1)[0]?.enter();
  }

  reserve(kind: LaunchKind, signal?: AbortSignal, observe?: (timing: LaunchObservation) => void): Promise<Spawner> {
    const queued = performance.now();
    return new Promise<Spawner>((resolve, reject) => {
      signal?.throwIfAborted();
      const discard = () => {
        const index = this.#waiting.indexOf(row);
        if (index >= 0) this.#waiting.splice(index, 1);
        reject(signal?.reason);
      };
      const row = { kind, enter: () => {
        signal?.removeEventListener("abort", discard);
        this.#busy = true;
        const queueMs = performance.now() - queued;
        let released = false;
        const release = () => {
          if (released) return;
          released = true;
          this.#busy = false;
          this.#advance();
        };
        resolve((file, args, options, collect) => {
          try {
            signal?.throwIfAborted();
            const report = (createMs: number) => observe?.({ kind, queueMs, createMs });
            const legacy = process.env.OMP_STUDIO_LAUNCH_MODE === "native";
            const start = performance.now();
            const child = legacy
              ? collect ? execFile(file, args, { ...options, encoding: "utf8" }, collect) : spawn(file, args, options)
              : spawnInWorker(file, args, { ...options, onCreated: report, ...(collect && { onComplete: collect }) });
            child.once("spawn", release);
            child.once("error", release);
            if (legacy) report(performance.now() - start);
            return child;
          } catch (error) {
            release();
            throw error;
          }
        });
      } };
      this.#waiting.push(row);
      signal?.addEventListener("abort", discard, { once: true });
      this.#advance();
    });
  }
}

export const managedLaunches = new ManagedLaunchQueue();
