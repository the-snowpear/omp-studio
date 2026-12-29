import type { ModelConfigReadModel } from "@omp-studio/client-contract";
import type { ModelAvailableOperation, ModelAvailablePage } from "@omp-studio/studio-protocol";
import { withRuntimeModels } from "./omp-models-adapter.js";

export interface RuntimeModelReadTarget {
  readonly owner: object;
  /** Runtime id/epoch, session, workspace, locale and Host model-write generation. */
  readonly key: string;
  readonly sessionId: string;
  readonly revalidate?: boolean;
  readonly isCurrent: () => boolean;
  readonly read: (operation: ModelAvailableOperation) => Promise<ModelAvailablePage | { released: boolean }>;
}

function assertTarget(target: RuntimeModelReadTarget, signal: AbortSignal): void {
  signal.throwIfAborted();
  if (!target.isCurrent()) throw Object.assign(new Error("Runtime model target changed"), { code: "STALE_EPOCH" });
}

type Flight = { first?: ModelAvailablePage; task: Promise<ModelConfigReadModel> };

/** A simultaneous burst shares page zero. Later callers must prove the lease is still current. */
export class RuntimeModelSnapshotReads {
  readonly #pending = new WeakMap<object, Map<string, Flight>>();

  async read(
    target: RuntimeModelReadTarget,
    loadConfig: () => ModelConfigReadModel | Promise<ModelConfigReadModel>,
    signal: AbortSignal,
  ): Promise<ModelConfigReadModel> {
    let pending = this.#pending.get(target.owner);
    if (!pending) { pending = new Map(); this.#pending.set(target.owner, pending); }
    const key = JSON.stringify([target.key, target.sessionId, target.revalidate === true]);
    for (let attempt = 0; ; attempt++) {
      assertTarget(target, signal);
      const shared = pending.get(key);
      try {
        if (shared?.first) await this.#check(target, shared.first);
        const flight = shared ?? this.#start(pending, key, target, loadConfig, signal);
        const model = await flight.task;
        assertTarget(target, signal);
        return model;
      } catch (error) {
        assertTarget(target, signal);
        const failure = error as { code?: string; retryable?: boolean };
        // A joiner can outlive the caller that owned the lease. Retry once under
        // its own lifetime, or join a newer flight if another reader already did.
        const expired = failure.code === "COMMAND_BLOCKED" && failure.retryable === true;
        if (attempt > 0 || (!shared && !expired)) throw error;
        if (shared && pending.get(key) === shared) pending.delete(key);
      }
    }
  }

  #start(
    pending: Map<string, Flight>,
    key: string,
    target: RuntimeModelReadTarget,
    loadConfig: () => ModelConfigReadModel | Promise<ModelConfigReadModel>,
    signal: AbortSignal,
  ): Flight {
    const flight: Flight = {
      task: this.#consume(target, loadConfig, signal, first => { flight.first = first; }).finally(() => {
        if (pending.get(key) === flight) pending.delete(key);
      }),
    };
    pending.set(key, flight);
    return flight;
  }

  #check(target: RuntimeModelReadTarget, first: ModelAvailablePage) {
    return target.read({ kind: "models.available.read", sessionId: target.sessionId, cursor: first.cursor, limit: 0 });
  }

  async #consume(
    target: RuntimeModelReadTarget,
    loadConfig: () => ModelConfigReadModel | Promise<ModelConfigReadModel>,
    signal: AbortSignal,
    publish: (first: ModelAvailablePage) => void,
  ): Promise<ModelConfigReadModel> {
    const page = target.read({ kind: "models.available.read", sessionId: target.sessionId, limit: 200,
      ...(target.revalidate && { revalidate: true }) });
    const loading = Promise.resolve().then(loadConfig);
    void loading.catch(() => {}); // The first page may fail independently.
    const first = await page as ModelAvailablePage;
    publish(first);
    let releasing: Promise<unknown> | undefined;
    const release = () => releasing ??= target.read({ kind: "models.available.release", sessionId: target.sessionId, snapshotId: first.snapshotId }).catch(() => {});
    const onAbort = () => { void release(); };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      assertTarget(target, signal);
      const config = await loading;
      assertTarget(target, signal);
      return await this.#pages(target, first, config, signal);
    } finally {
      signal.removeEventListener("abort", onAbort);
      await release();
    }
  }

  async #pages(target: RuntimeModelReadTarget, first: ModelAvailablePage, config: ModelConfigReadModel, signal: AbortSignal) {
    const models = [...first.models];
    let cursor = first.nextCursor;
    // Native snapshots have at most 10k rows and bounded pages; this also bounds bridge work on a lost peer.
    for (let page = 0; cursor && page < 128; page++) {
      const next = await target.read({ kind: "models.available.read", sessionId: target.sessionId, cursor }) as ModelAvailablePage;
      assertTarget(target, signal);
      models.push(...next.models);
      cursor = next.nextCursor;
    }
    if (cursor) throw Object.assign(new Error("Runtime model snapshot exceeds the read budget"), { code: "CAPABILITY_UNAVAILABLE" });
    // Ordinary continuation pages only check memory. Prove the final generation against disk.
    await this.#check(target, first);
    assertTarget(target, signal);
    return withRuntimeModels(config, { ...first, models });
  }
}
