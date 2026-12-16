import type { EditDiffRow } from "./extractChanges";
import { cachedParser } from "./parseCache";

type Range = readonly [number, number];
type Pair = readonly [Range[], Range[]];
export type InlineMarks = ReadonlyMap<number, readonly Range[]>;
type Change = readonly [minus: number, plus: number, before: string, after: string];
export type InlineRequest = { id: number; changes: readonly Change[] };
export type InlineResponse = { id: number; marks: InlineMarks };

const MAX_PAIRS = 200;
const MAX_BLOCK = 20;
const MAX_LINE = 512;

function split(text: string) {
  return text.match(/[\p{L}\p{N}_$]+|\s+|./gu) ?? [];
}

/** Outer equal runs use character offsets. LCS preserves equal tokens inside,
 * leaving only differing spans for the highlighter to decorate. */
function compare(before: string, after: string): Pair {
  let start = 0, left = before.length, right = after.length;
  while (start < left && start < right && before[start] === after[start]) start++;
  if (start && /[\uD800-\uDBFF]/u.test(before[start - 1]!)) start--;
  while (left > start && right > start && before[left - 1] === after[right - 1]) { left--; right--; }
  if (left < before.length && /[\uDC00-\uDFFF]/u.test(before[left]!)) { left++; right++; }
  const a = split(before.slice(start, left)), b = split(after.slice(start, right));
  const minus: Range[] = [], plus: Range[] = [];
  const width = b.length + 1;
  const lengths = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      const k = i * width + j;
      lengths[k] = a[i] === b[j] ? 1 + lengths[k + width + 1]! : Math.max(lengths[k + width]!, lengths[k + 1]!);
    }
  }
  let i = 0, j = 0, x = start, y = start, del = start, add = start;
  const flush = () => {
    if (x > del) minus.push([del, x]);
    if (y > add) plus.push([add, y]);
  };
  while (i < a.length && j < b.length) {
    const k = i * width + j;
    if (a[i] === b[j]) {
      flush();
      del = x += a[i++]!.length;
      add = y += b[j++]!.length;
    } else if (lengths[k + width]! >= lengths[k + 1]!) x += a[i++]!.length;
    else y += b[j++]!.length;
  }
  x = left;
  y = right;
  flush();
  return [minus, plus];
}

const pairRanges = cachedParser("inlineDiff", (pair: string) => {
  const split = pair.indexOf("\n");
  return compare(pair.slice(0, split), pair.slice(split + 1));
});

function* pairedBlocks(rows: readonly EditDiffRow[]) {
  for (let i = 0; i < rows.length;) {
    if (rows[i]!.mark !== "-") { i++; continue; }
    const start = i;
    while (rows[i]?.mark === "-") i++;
    const mid = i;
    while (rows[i]?.mark === "+") i++;
    const count = mid - start;
    if (count === i - mid) yield { start, mid, count };
  }
}

/** Apply the same cap to a card with many small file diffs. */
export function exceedsInlineLimit(files: readonly { rows: readonly EditDiffRow[] }[]) {
  let count = 0;
  for (const file of files) for (const block of pairedBlocks(file.rows)) {
    count += block.count;
    if (count > MAX_PAIRS) return true;
  }
  return false;
}

/** Only the paired, bounded lines go to the worker. Context lines and
 * original tool payloads never leave the card. */
export function inlineChanges(rows: readonly EditDiffRow[], live = false): Change[] {
  const changes: Change[] = [];
  if (live) return changes;
  let pairs = 0;
  for (const { start, mid, count } of pairedBlocks(rows)) {
    pairs += count;
    if (pairs > MAX_PAIRS) return [];
    if (count > MAX_BLOCK) continue;
    for (let minus = start; minus < mid; minus++) {
      const plus = minus + count;
      const before = rows[minus]!.text, after = rows[plus]!.text;
      if (before === after || before.length > MAX_LINE || after.length > MAX_LINE) continue;
      changes.push([minus, plus, before, after]);
    }
  }
  return changes;
}

export function compareChanges(changes: readonly Change[]): InlineMarks {
  const marks = new Map<number, Range[]>();
  for (const [minus, plus, before, after] of changes) {
    const [del, add] = pairRanges(before + "\n" + after);
    if (del.length) marks.set(minus, del);
    if (add.length) marks.set(plus, add);
  }
  return marks;
}

/** Bound even punctuation-only lines by the worst-case token matrix. */
export function prepareInlineDiff(rows: readonly EditDiffRow[], disabled: boolean) {
  const changes = inlineChanges(rows, disabled);
  const small = changes.length <= 8 && changes.reduce((cost, [, , a, b]) => cost + a.length * b.length, 0) <= 16_384;
  return small || typeof Worker === "undefined" ? { marks: compareChanges(changes) } : { changes };
}

export function inlineDiff(rows: readonly EditDiffRow[], live = false): InlineMarks {
  return compareChanges(inlineChanges(rows, live));
}
