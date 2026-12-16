/**
 * 侧栏分叉树：从同一会话分叉出的对话收在原会话下面。
 *
 * 父子关系来自会话目录（`parentSessionId`）；刚分叉、目录还没刷新到的
 * 新会话先用本窗口记下的来源顶上。折叠与「移出」是纯 Renderer 布局记忆
 * （localStorage，与 expandMemory 同介质），不进 Host；预览模式只留在内存里。
 */

/** Session IDs can be copied between projects and execution targets. */
export function forkKey(targetId: string | null, workspaceId: string, sessionId: string): string {
  return JSON.stringify([targetId, workspaceId, sessionId]);
}

export interface ForkTreeSnapshot {
  readonly folded: ReadonlySet<string>;
  readonly expanded: ReadonlySet<string>;
  /** Forks the operator moved out of their source's family. */
  readonly detached: ReadonlySet<string>;
  /** Forks made in this window, until the catalog lists their source itself. */
  readonly sources: ReadonlyMap<string, string>;
  /** The row that just moved or appeared, so it can land where the eye finds it. */
  readonly arrived: string | undefined;
}

const STORAGE_KEY = "omp.sidebar.forkTree";
/* 上限只防存储无限膨胀；正常使用远达不到。 */
const MAX_KEYS = 512;

function readStored(): { folded: string[]; expanded: string[]; detached: string[] } {
  const ids = (value: unknown) => Array.isArray(value)
    ? value.filter((id): id is string => typeof id === "string" && id.length > 0).slice(-MAX_KEYS)
    : [];
  try {
    const stored = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? "{}") as Record<string, unknown>;
    return { folded: ids(stored.folded), expanded: ids(stored.expanded), detached: ids(stored.detached) };
  } catch {
    return { folded: [], expanded: [], detached: [] };
  }
}

function without(keys: ReadonlySet<string>, key: string): ReadonlySet<string> {
  if (!keys.has(key)) return keys;
  const next = new Set(keys);
  next.delete(key);
  return next;
}

export class ForkTreeMemory {
  private state: ForkTreeSnapshot;
  private readonly listeners = new Set<(keys: readonly string[]) => void>();

  constructor(private readonly persist: boolean) {
    const stored = persist ? readStored() : { folded: [], expanded: [], detached: [] };
    this.state = { folded: new Set(stored.folded), expanded: new Set(stored.expanded), detached: new Set(stored.detached), sources: new Map(), arrived: undefined };
  }

  /** Project stores only need to inspect the keys changed by this gesture.
   * Settling an arrival is visual only and has no layout keys. */
  subscribe = (listener: (keys: readonly string[]) => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  snapshot = () => this.state;

  toggleFolded(key: string, folded = this.state.folded.has(key)): void {
    this.update({
      folded: folded ? without(this.state.folded, key) : new Set(this.state.folded).add(key),
      expanded: folded ? new Set(this.state.expanded).add(key) : without(this.state.expanded, key),
    }, [key]);
  }

  /** Opens folds that hide a row the operator went to; a fold they close over it stays closed. */
  unfold(keys: Iterable<string>): void {
    const changed = [...keys].filter(key => this.state.folded.has(key));
    if (!changed.length) return;
    const folded = new Set(this.state.folded);
    for (const key of changed) folded.delete(key);
    this.update({ folded }, changed);
  }

  detach(key: string): void {
    this.update({ detached: new Set(this.state.detached).add(key), arrived: key }, [key]);
  }

  reattach(key: string, path: readonly string[]): void {
    const folded = new Set(this.state.folded);
    for (const ancestor of path) folded.delete(ancestor);
    this.update({ detached: without(this.state.detached, key), folded, arrived: key }, [key, ...path]);
  }

  recordFork(targetId: string | null, workspaceId: string, sessionId: string, source: string): void {
    const key = forkKey(targetId, workspaceId, sessionId);
    const parent = forkKey(targetId, workspaceId, source);
    const folded = without(this.state.folded, parent);
    const sources = new Map(this.state.sources).set(key, source);
    const changed = folded === this.state.folded ? [key] : [key, parent];
    if (sources.size > MAX_KEYS) {
      const oldest = sources.keys().next().value!;
      sources.delete(oldest);
      changed.push(oldest);
    }
    this.update({ sources, folded, arrived: key }, changed);
  }

  settle(key: string): void {
    if (this.state.arrived === key) this.update({ arrived: undefined });
  }

  private update(patch: Partial<ForkTreeSnapshot>, keys: readonly string[] = []): void {
    const next = { ...this.state, ...patch };
    if (this.persist && (next.folded !== this.state.folded || next.expanded !== this.state.expanded || next.detached !== this.state.detached)) {
      try {
        globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify({
          folded: [...next.folded].slice(-MAX_KEYS),
          expanded: [...next.expanded].slice(-MAX_KEYS),
          detached: [...next.detached].slice(-MAX_KEYS),
        }));
      } catch {
        /* 存储被阻塞时记忆只活在本次会话内存里。 */
      }
    }
    this.state = next;
    for (const listener of this.listeners) listener(keys);
  }
}

const memories: { real?: ForkTreeMemory; preview?: ForkTreeMemory } = {};

/** Preview fixtures never write the real layout memory. */
export function forkTreeMemory(preview: boolean): ForkTreeMemory {
  return preview ? (memories.preview ??= new ForkTreeMemory(false)) : (memories.real ??= new ForkTreeMemory(true));
}

/** Test helper: forget both memories and the stored layout. */
export function __resetForkTreeForTests(): void {
  delete memories.real;
  delete memories.preview;
  try { globalThis.localStorage?.removeItem(STORAGE_KEY); } catch { /* ignore */ }
}
