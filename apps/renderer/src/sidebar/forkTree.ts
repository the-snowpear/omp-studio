/**
 * 侧栏分叉树：从同一会话分叉出的对话收在原会话下面。
 *
 * 父子关系来自会话目录（`forkedFromSessionId`）；刚分叉、目录还没刷新到的
 * 新会话先用本窗口记下的来源顶上。折叠与「移出」是纯 Renderer 布局记忆
 * （localStorage，与 expandMemory 同介质），不进 Host；预览模式只留在内存里。
 */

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
  readonly source?: { readonly item: T; readonly key: string; readonly attached: boolean } | undefined;
}

export interface ForkLayout<T> {
  readonly rows: readonly ForkRow<T>[];
  /** Rows on screen, open forks included. */
  readonly shown: number;
  /** Rows inside folds: there to open, not to load. */
  readonly hidden: number;
  /** Folds over the active row, or undefined when the list does not hold it. */
  readonly foldsOverActive: readonly string[] | undefined;
}

/** How one list names its rows. */
export interface ForkListRules<T> {
  keyOf: (item: T) => string | undefined;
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
export function layoutForks<T>(items: readonly T[], { keyOf, listedSourceOf, isActive }: ForkListRules<T>, state: ForkTreeSnapshot, limit: number): ForkLayout<T> {
  const keys = items.map(keyOf);
  const indexOf = new Map<string, number>();
  keys.forEach((key, index) => { if (key !== undefined && !indexOf.has(key)) indexOf.set(key, index); });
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

  let budget = limit;
  let shownRows = 0;
  let hidden = 0;
  let foldsOverActive: readonly string[] | undefined;
  /** `underShown` is whether the parent row is on screen; top-level rows have none. */
  const walk = (index: number, folds: readonly string[], underShown?: boolean): { row?: ForkRow<T>; forks: number } => {
    const key = keys[index];
    const fold = key !== undefined && children[index]!.length > 0 && state.folded.has(key) ? key : undefined;
    if (folds.length > 0) hidden += 1;
    if (isActive(items[index]!)) foldsOverActive = folds;
    const shown = underShown === undefined ? budget > 0 : underShown && folds.length === 0;
    if (shown) shownRows += 1;
    if (shown && underShown === undefined) budget -= 1;
    let forks = 0;
    const rows: ForkRow<T>[] = [];
    for (const child of children[index]!) {
      const result = walk(child, fold === undefined ? folds : [...folds, fold], shown);
      forks += 1 + result.forks;
      if (result.row) rows.push(result.row);
    }
    if (!shown) return { forks };
    const source = sources[index];
    return { forks, row: {
      item: items[index]!, key, forks, folded: fold !== undefined, children: rows,
      ...(source === undefined ? {} : { source: { item: items[source]!, key: keys[source]!, attached: parents[index] === source } }),
    } };
  };
  // A fork moved out of its family lands right after it instead of sinking to
  // its own place further down; one that already sorts above keeps its place.
  const movedOut = items.map((): number[] => []);
  sources.forEach((source, index) => { if (source !== undefined && parents[index] === undefined) movedOut[source]!.push(index); });
  const members = (index: number): number[] => [index, ...children[index]!.flatMap(members)];
  const rows: ForkRow<T>[] = [];
  const placed = new Set<number>();
  const place = (root: number) => {
    if (placed.has(root)) return;
    placed.add(root);
    const { row } = walk(root, []);
    if (row) rows.push(row);
    for (const member of members(root)) movedOut[member]!.forEach(place);
  };
  items.forEach((_, index) => {
    let root = index;
    while (parents[root] !== undefined) root = parents[root]!;
    place(root);
  });
  return { rows, shown: shownRows, hidden, foldsOverActive };
}

const STORAGE_KEY = "omp.sidebar.forkTree";
/* 上限只防存储无限膨胀；正常使用远达不到。 */
const MAX_KEYS = 512;

function readStored(): { folded: string[]; detached: string[] } {
  const ids = (value: unknown) => Array.isArray(value)
    ? value.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 256).slice(-MAX_KEYS)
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

  reattach(key: string, source: string): void {
    this.update({ detached: without(this.state.detached, key), folded: without(this.state.folded, source), arrived: key });
  }

  recordFork(key: string, source: string): void {
    this.update({ sources: new Map(this.state.sources).set(key, source), folded: without(this.state.folded, source), arrived: key });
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
