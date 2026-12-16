import type { SessionHistoryBranchSummary } from "@omp-studio/client-contract";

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

export interface ForkRow<T> {
  readonly item: T;
  readonly key: string | undefined;
  /** A path is a view of its owning session, never another paginated item. */
  readonly branch?: { summary: SessionHistoryBranchSummary; number: number };
  /** Every descendant below this row, shown or folded away. */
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
  pathsOf?: (item: T) => readonly SessionHistoryBranchSummary[] | undefined;
  originOf?: (item: T) => string | undefined;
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
  items: readonly T[], { sessionIdOf, listedSourceOf, pathsOf, originOf, rankOf, isActive }: ForkListRules<T>,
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

  // The History page also lists other sessions in a family's root summary.
  // All actual conversations already have rows. Only insert this session's leaves.
  const paths = items.map((item, i) => {
    const local = new Map<string, SessionHistoryBranchSummary>();
    if (keys[i]) for (const branch of pathsOf?.(item) ?? []) {
      if (branch.leafId && (!branch.sessionId || branch.sessionId === ids[i])) local.set(branch.leafId, branch);
    }
    return local.size > 1 ? local : undefined;
  });
  const pathKey = (index: number, leaf: string) => JSON.stringify([keys[index], leaf]);
  const origins = items.map((item, index) => {
    const parent = sources[index];
    const leaf = originOf?.(item);
    return parent !== undefined && leaf && paths[parent]?.has(leaf) ? pathKey(parent, leaf) : undefined;
  });
  function pathTo(index: number, parent = parents[index]): string[] {
    const path: string[] = [];
    while (parent !== undefined) {
      const origin = origins[index];
      if (origin) path.push(origin);
      path.push(keys[parent]!);
      index = parent;
      parent = parents[index];
    }
    return path;
  }
  let budget = limit;
  let shownRows = 0;
  let hidden = 0;
  let activePath: readonly string[] | undefined;
  const walk = (index: number, shown: boolean): ForkRow<T> => {
    const key = keys[index], item = items[index]!, local = paths[index];
    const kids = children[index]!;
    const active = isActive(item);
    // Keep inactive history-only rows compact until explicitly opened.
    const folded = key !== undefined && (kids.length > 0 || !!local) &&
      (state.folded.has(key) || (!!local && !kids.length && !active && !state.expanded.has(key)));
    if (active) activePath = [...(local && key ? [key] : []), ...pathTo(index)];
    if (shown) shownRows += 1;
    else hidden += 1;
    let forks = 0;
    const rows: ForkRow<T>[] = [];
    const groups = new Map<string | undefined, number[]>();
    for (const child of kids) {
      const group = groups.get(origins[child]) ?? [];
      group.push(child);
      groups.set(origins[child], group);
    }
    const renderKids = (group: string | undefined, visible: boolean, out: ForkRow<T>[]) => {
      let count = 0;
      for (const child of groups.get(group) ?? []) {
        const result = walk(child, visible);
        count += 1 + result.forks;
        if (visible) out.push(result);
      }
      return count;
    };
    if (local) {
      let number = 0;
      for (const [leaf, summary] of local) {
        const id = pathKey(index, leaf);
        const closed = groups.has(id) && state.folded.has(id);
        const children: ForkRow<T>[] = [];
        const count = renderKids(id, shown && !folded && !closed, children);
        forks += 1 + count;
        if (shown && !folded) rows.push({ key: id, item, branch: { summary, number: ++number }, forks: count, folded: closed, children });
      }
    }
    forks += renderKids(undefined, shown && !folded, rows);
    const source = sources[index];
    return {
      item, key, forks, folded, children: rows,
      ...(source === undefined ? {} : { source: { item: items[source]!, path: pathTo(index, source), attached: parents[index] === source } }),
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
