/**
 * 侧栏分叉树：从同一会话分叉出的对话收在原会话下面。
 *
 * 父子关系来自会话目录（`forkedFromSessionId`）；刚分叉、目录还没刷新到的
 * 新会话先用本窗口记下的来源顶上。折叠与「移出」是纯 Renderer 布局记忆
 * （localStorage，与 expandMemory 同介质），不进 Host；预览模式只留在内存里。
 */

/** Session IDs can be copied between projects and execution targets. */
export function forkKey(targetId: string | null, workspaceId: string, sessionId: string): string {
  return JSON.stringify([targetId, workspaceId, sessionId]);
}

export interface ForkTreeSnapshot {
  readonly folded: ReadonlySet<string>;
  /** Forks the operator moved out of their source's family. */
  readonly detached: ReadonlySet<string>;
  /** Forks made in this window, until the catalog lists their source itself. */
  readonly sources: ReadonlyMap<string, string>;
  /** The row that just moved or appeared, so it can land where the eye finds it. */
  readonly arrived: string | undefined;
}

export interface ForkRow<T> {
  readonly item: T;
  readonly key: string | undefined;
  /** Every fork below this row, shown or folded away. */
  readonly forks: number;
  readonly folded: boolean;
  readonly children: readonly ForkRow<T>[];
  /** The listed row this one was forked from; `attached` while it hangs there. */
  readonly source?: { readonly item: T; readonly path: readonly string[]; readonly attached: boolean } | undefined;
}

export interface ForkLayout<T> {
  readonly rows: readonly ForkRow<T>[];
  /** Rows on screen, open forks included. */
  readonly shown: number;
  /** Rows inside folds: there to open, not to load. */
  readonly hidden: number;
  /** Independent of fold state, so manually closing the current family sticks. */
  readonly activePath: readonly string[] | undefined;
}

/** How one list names its rows. */
export interface ForkListRules<T> {
  sessionIdOf: (item: T) => string | undefined;
  rankOf: (item: T) => number;
  /** The source the session catalog records for a row. */
  listedSourceOf: (item: T) => string | undefined;
  isActive: (item: T) => boolean;
}

/**
 * Nests a list's rows under the rows they were forked from. Input order is kept
 * inside every family, and a family takes the place of whichever member sorts
 * first, so a fork in use lifts its older source along with it. A folded family
 * shows only its head. Only top-level rows count against the limit: opening or
 * folding a family never moves other conversations behind "load more".
 */
export function layoutForks<T>(
  items: readonly T[], { sessionIdOf, listedSourceOf, rankOf, isActive }: ForkListRules<T>,
  state: ForkTreeSnapshot, limit: number, targetId: string | null, workspaceId: string,
): ForkLayout<T> {
  const ids = items.map(sessionIdOf);
  const keys = ids.map(id => id === undefined ? undefined : forkKey(targetId, workspaceId, id));
  const indexOf = new Map<string, number>();
  ids.forEach((id, index) => { if (id !== undefined && !indexOf.has(id)) indexOf.set(id, index); });
  const sources = items.map((item, index) => {
    const key = keys[index];
    const source = key === undefined ? undefined : listedSourceOf(item) ?? state.sources.get(key);
    const at = source === undefined ? undefined : indexOf.get(source);
    return at === index ? undefined : at;
  });
  const hangsUnder = (index: number) => state.detached.has(keys[index] ?? "") ? undefined : sources[index];
  // A chain that loops back on itself (damaged headers) leaves its rows at the top.
  const parents = items.map((_, index) => {
    const seen = new Set([index]);
    for (let at = hangsUnder(index); at !== undefined; at = hangsUnder(at)) {
      if (seen.has(at)) return undefined;
      seen.add(at);
    }
    return hangsUnder(index);
  });
  const children = items.map((): number[] => []);
  parents.forEach((parent, index) => { if (parent !== undefined) children[parent]!.push(index); });

  function pathTo(index: number | undefined): string[] {
    const path: string[] = [];
    for (let at = index; at !== undefined; at = parents[at]) path.push(keys[at]!);
    return path;
  }
  let budget = limit;
  let shownRows = 0;
  let hidden = 0;
  let activePath: readonly string[] | undefined;
  const walk = (index: number, shown: boolean): ForkRow<T> => {
    const key = keys[index];
    const folded = key !== undefined && children[index]!.length > 0 && state.folded.has(key);
    if (isActive(items[index]!)) activePath = pathTo(parents[index]);
    if (shown) shownRows += 1;
    else hidden += 1;
    let forks = 0;
    const rows: ForkRow<T>[] = [];
    for (const child of children[index]!) {
      const result = walk(child, shown && !folded);
      forks += 1 + result.forks;
      if (shown && !folded) rows.push(result);
    }
    const source = sources[index];
    return {
      item: items[index]!, key, forks, folded, children: rows,
      ...(source === undefined ? {} : { source: { item: items[source]!, path: pathTo(source), attached: parents[index] === source } }),
    };
  };
  // Keep a detached fork near its source only within the same priority tier.
  // Each family's priority comes from its first (highest-ranked) member.
  const priorities = new Map<number, number>();
  const roots = items.map((item, index) => {
    let root = index;
    while (parents[root] !== undefined) root = parents[root]!;
    if (!priorities.has(root)) priorities.set(root, rankOf(item));
    return root;
  });
  const movedOut = items.map((): number[] => []);
  sources.forEach((source, index) => {
    if (source === undefined || parents[index] !== undefined) return;
    const root = roots[source]!;
    if (priorities.get(index) === priorities.get(root)) movedOut[root]!.push(index);
  });
  const rows: ForkRow<T>[] = [];
  const placed = new Set<number>();
  const place = (root: number) => {
    if (placed.has(root) || budget <= 0) return;
    placed.add(root);
    budget -= 1;
    rows.push(walk(root, true));
    movedOut[root]!.forEach(place);
  };
  priorities.forEach((_, root) => place(root));
  return { rows, shown: shownRows, hidden, activePath };
}

const STORAGE_KEY = "omp.sidebar.forkTree";
/* 上限只防存储无限膨胀；正常使用远达不到。 */
const MAX_KEYS = 512;

function readStored(): { folded: string[]; detached: string[] } {
  const ids = (value: unknown) => Array.isArray(value)
    ? value.filter((id): id is string => typeof id === "string" && id.length > 0).slice(-MAX_KEYS)
    : [];
  try {
    const stored = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? "{}") as Record<string, unknown>;
    return { folded: ids(stored.folded), detached: ids(stored.detached) };
  } catch {
    return { folded: [], detached: [] };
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
  private readonly listeners = new Set<() => void>();

  constructor(private readonly persist: boolean) {
    const stored = persist ? readStored() : { folded: [], detached: [] };
    this.state = { folded: new Set(stored.folded), detached: new Set(stored.detached), sources: new Map(), arrived: undefined };
  }

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.state;

  toggleFolded(key: string): void {
    this.update({ folded: this.state.folded.has(key) ? without(this.state.folded, key) : new Set(this.state.folded).add(key) });
  }

  /** Opens folds that hide a row the operator went to; a fold they close over it stays closed. */
  unfold(keys: Iterable<string>): void {
    let folded = this.state.folded;
    for (const key of keys) folded = without(folded, key);
    if (folded !== this.state.folded) this.update({ folded });
  }

  detach(key: string): void {
    this.update({ detached: new Set(this.state.detached).add(key), arrived: key });
  }

  reattach(key: string, path: readonly string[]): void {
    const folded = new Set(this.state.folded);
    for (const ancestor of path) folded.delete(ancestor);
    this.update({ detached: without(this.state.detached, key), folded, arrived: key });
  }

  recordFork(targetId: string | null, workspaceId: string, sessionId: string, source: string): void {
    const key = forkKey(targetId, workspaceId, sessionId);
    const folded = without(this.state.folded, forkKey(targetId, workspaceId, source));
    this.update({ sources: new Map(this.state.sources).set(key, source), folded, arrived: key });
  }

  settle(key: string): void {
    if (this.state.arrived === key) this.update({ arrived: undefined });
  }

  private update(patch: Partial<ForkTreeSnapshot>): void {
    const next = { ...this.state, ...patch };
    if (this.persist && (next.folded !== this.state.folded || next.detached !== this.state.detached)) {
      try {
        globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify({
          folded: [...next.folded].slice(-MAX_KEYS),
          detached: [...next.detached].slice(-MAX_KEYS),
        }));
      } catch {
        /* 存储被阻塞时记忆只活在本次会话内存里。 */
      }
    }
    this.state = next;
    for (const listener of this.listeners) listener();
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
