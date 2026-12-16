import type { GrepMatchRange } from "../grepMatches";

const WIDTH = 160;

/** Offsets are UTF-16 positions, relative to the source line, never line numbers.
 * Leave the source untouched if the caller cannot identify a match. */
export function searchSnippet(text: string, match?: GrepMatchRange) {
  const start = match?.[0], end = match?.[1];
  if (text.length <= WIDTH || start === undefined || end === undefined ||
      !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > text.length) {
    return { text, shift: 0, start: 0, end: text.length };
  }
  const room = WIDTH - 2;
  let from = Math.max(0, Math.min(text.length - room, Math.floor((start + end - room) / 2)));
  let to = from + room;
  if (from && isLow(text.charCodeAt(from))) from++;
  if (to < text.length && isLow(text.charCodeAt(to))) to--;
  const left = from > 0 ? "…" : "";
  return { text: left + text.slice(from, to) + (to < text.length ? "…" : ""),
    shift: from - left.length, start: from, end: to };
}

function isLow(unit: number) {
  return unit >= 0xdc00 && unit <= 0xdfff;
}

export function markedSnippet(text: string, matches: readonly GrepMatchRange[]) {
  const slice = searchSnippet(text, matches[0]);
  if (slice.text === text) return { text, matches };
  const visible: GrepMatchRange[] = [];
  for (const [start, end] of matches) {
    if (start >= slice.end) break;
    if (end > slice.start) visible.push([Math.max(slice.start, start) - slice.shift, Math.min(slice.end, end) - slice.shift]);
  }
  return { text: slice.text, matches: visible };
}
