/**
 * Slash-command frecency: how often and how recently each command ran. Used
 * only to order the `/` menu; it never hides a command. Stored locally per
 * device, capped, and safe to lose.
 */
export const COMMAND_FRECENCY_KEY = "omp-studio.commandFrecency.v1";
const HALF_LIFE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 64;

export type FrecencyEntry = { readonly count: number; readonly last: number };
export type FrecencyTable = Readonly<Record<string, FrecencyEntry>>;

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

function storage(): Storage | undefined {
  try { return typeof window === "undefined" ? undefined : window.localStorage; } catch { return undefined; }
}

export function readFrecency(store: Storage | undefined = storage()): FrecencyTable {
  try {
    const raw = store?.getItem(COMMAND_FRECENCY_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const table: Record<string, FrecencyEntry> = {};
    for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
      const entry = value as Partial<FrecencyEntry> | null;
      if (entry && typeof entry.count === "number" && typeof entry.last === "number" && entry.count > 0) table[name] = { count: entry.count, last: entry.last };
    }
    return table;
  } catch { return {}; }
}

/** Score decays by half every week; a command run today outranks one run often a month ago. */
export function frecencyScore(entry: FrecencyEntry | undefined, now: number): number {
  if (!entry) return 0;
  const age = Math.max(0, now - entry.last);
  return entry.count * Math.pow(0.5, age / HALF_LIFE_MS);
}

export function recordCommandUse(name: string, now = Date.now(), store: Storage | undefined = storage()): FrecencyTable {
  const key = name.replace(/^\//u, "").toLowerCase();
  if (!key) return readFrecency(store);
  const table: Record<string, FrecencyEntry> = { ...readFrecency(store) };
  const current = table[key];
  // Decay the old count into the new one so a burst long ago doesn't pin a command forever.
  table[key] = { count: frecencyScore(current, now) + 1, last: now };
  const kept = Object.entries(table).sort(([, a], [, b]) => frecencyScore(b, now) - frecencyScore(a, now)).slice(0, MAX_ENTRIES);
  const next = Object.fromEntries(kept);
  try { store?.setItem(COMMAND_FRECENCY_KEY, JSON.stringify(next)); } catch { /* storage full or blocked: ordering just stays as it was */ }
  return next;
}

/**
 * Stable sort by frecency. Items with no history keep their catalog order, and
 * ties keep the incoming order, so the menu doesn't jump while typing.
 */
export function sortByFrecency<T>(items: readonly T[], nameOf: (item: T) => string, table: FrecencyTable, now = Date.now()): T[] {
  return items
    .map((item, index) => ({ item, index, score: frecencyScore(table[nameOf(item).toLowerCase()], now) }))
    .sort((a, b) => (b.score - a.score) || (a.index - b.index))
    .map(entry => entry.item);
}
