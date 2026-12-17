import type { SessionLease } from "@omp-studio/studio-host";

/** A cold start can outlast the file lease. Keep the reservation live, stop
 * on loss, and drain the last write before releasing or transferring it. */
export async function prepareWithLease<T>(
  lease: SessionLease | undefined, interval: number, signal: AbortSignal, prepare: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (!lease?.heartbeat) return prepare(signal);
  const lost = new AbortController();
  const guarded = AbortSignal.any([signal, lost.signal]);
  let pulse: Promise<void> | undefined;
  const renew = () => pulse ??= Promise.resolve().then(() => lease.heartbeat?.()).catch(error => {
    lost.abort(error);
  }).finally(() => { pulse = undefined; });
  const timer = setInterval(renew, interval);
  timer.unref();
  try {
    const result = await prepare(guarded);
    guarded.throwIfAborted();
    await renew();
    guarded.throwIfAborted();
    return result;
  } finally {
    clearInterval(timer);
    await pulse;
  }
}

type Release = () => void;
type QueueEntry = { owner: symbol; exclusive: boolean; grant(): void };

/** A key serializes work on one session. Only admission and commit need a
 * pool permit. Slow process creation/authentication explicitly gives it up. */
export interface PoolPermit {
  readonly exclusive: boolean;
  outside<T>(work: () => Promise<T>): Promise<T>;
  /** During a version swap no other owner may admit a Worker on the old bytes. */
  fenceMaintenance(): void;
}
type Operation<T> = (permit: PoolPermit) => Promise<T>;

export class RuntimePoolCoordinator {
  readonly #queue: QueueEntry[] = [];
  readonly #scopes = new Map<string, Promise<void>>();
  #readers = 0;
  #writer = false;
  #maintenance: symbol | undefined;

  runExclusive<T>(operation: Operation<T>): Promise<T> {
    return this.#run(true, operation);
  }

  runScoped<T>(key: string, operation: Operation<T>): Promise<T> {
    const previous = this.#scopes.get(key) ?? Promise.resolve();
    const run = previous.then(() => this.#run(false, operation));
    const tail = run.then(() => {}, () => {});
    this.#scopes.set(key, tail);
    void tail.then(() => { if (this.#scopes.get(key) === tail) this.#scopes.delete(key); });
    return run;
  }

  async #run<T>(exclusive: boolean, operation: Operation<T>): Promise<T> {
    const owner = Symbol();
    const acquire = () => this.#acquire(owner, exclusive);
    let release = await acquire();
    try {
      return await operation({
        exclusive,
        fenceMaintenance: () => { this.#maintenance = owner; },
        async outside(work) {
          release();
          try { return await work(); }
          finally { release = await acquire(); }
        },
      });
    } finally {
      if (this.#maintenance === owner) this.#maintenance = undefined;
      release();
    }
  }

  #acquire(owner: symbol, exclusive: boolean): Promise<Release> {
    return new Promise(resolve => {
      this.#queue.push({ owner, exclusive, grant: () => {
        if (exclusive) this.#writer = true;
        else this.#readers++;
        resolve(() => {
          if (exclusive) this.#writer = false;
          else this.#readers--;
          this.#pump();
        });
      } });
      this.#pump();
    });
  }

  #pump() {
    while (!this.#writer && this.#queue.length) {
      const index = this.#maintenance ? this.#queue.findIndex(row => row.owner === this.#maintenance) : 0;
      if (index < 0 || (this.#readers && this.#queue[index]!.exclusive)) return;
      this.#queue.splice(index, 1)[0]!.grant();
    }
  }
}
