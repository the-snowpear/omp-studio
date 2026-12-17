/** Logical positions from the virtualizer, including rows outside the current DOM. */
export interface ScrollRow {
  readonly rowKey: string;
  readonly start: number;
  readonly size: number;
  readonly projectHeadKey?: string;
}

export interface ScrollAnchor {
  readonly rowKey: string;
  readonly offsetPx: number;
  readonly index: number;
  readonly before: readonly ScrollRow[];
}

export function captureScrollAnchor(rows: readonly ScrollRow[], scrollTop: number): ScrollAnchor | undefined {
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const row = rows[mid]!;
    if (row.start + row.size <= scrollTop) lo = mid + 1;
    else hi = mid;
  }
  const first = rows[lo];
  return first && { rowKey: first.rowKey, offsetPx: scrollTop - first.start, index: lo, before: rows };
}

export function restoreScrollAnchor(
  anchor: ScrollAnchor | undefined, rows: readonly ScrollRow[], scrollTop: number,
  options: { scrolling?: boolean; dragging?: boolean; scrollIntoView?: boolean; collapsedHeads?: ReadonlySet<string>; maxScrollTop?: number } = {},
): number {
  if (!anchor || options.scrolling || options.dragging || options.scrollIntoView) return scrollTop;
  const { before, index, rowKey, offsetPx } = anchor;
  const head = before[index]!.projectHeadKey;
  const clamp = (top: number) => Math.max(0, Math.min(top, options.maxScrollTop ?? Infinity));
  const key = head && options.collapsedHeads?.has(head) ? head : rowKey;
  if (rows[index]?.rowKey === key) return clamp(rows[index]!.start + offsetPx);
  const positions = new Map(rows.map(row => [row.rowKey, row.start]));
  const start = positions.get(key);
  if (start !== undefined) return clamp(start + offsetPx);

  // The anchor itself was removed. Preserve the nearest surviving neighbour's
  // original viewport coordinate, preferring the row below in a tie.
  for (let distance = 1; distance < before.length; distance++) {
    for (const candidate of [before[index + distance], before[index - distance]]) {
      if (!candidate) continue;
      const next = positions.get(candidate.rowKey);
      if (next !== undefined) return clamp(next + before[index]!.start + offsetPx - candidate.start);
    }
  }
  return clamp(scrollTop);
}
