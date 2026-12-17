import type { JsonValue } from "@omp-studio/client-contract";
import { jsonRecord, jsonString } from "../conversationViewModel";
import type { GrepMatchRange } from "../grepMatches";
import type { ToolRecord } from "./envelope";
import { groupedDisplay } from "./groupedDisplay";
import { markedSnippet } from "./searchSnippet";
import { jsonNumber } from "./values";

export type SearchRow = { line: string; text: string; offset?: number; match?: GrepMatchRange | undefined };
export type SearchFile = { path: string; rows: SearchRow[]; count?: number };

export function explicitMatch(row: ToolRecord): GrepMatchRange | undefined {
  return typeof row.matchStart === "number" && typeof row.matchEnd === "number" ? [row.matchStart, row.matchEnd] : undefined;
}

export function searchFiles(display: string | undefined, matches: JsonValue | undefined): SearchFile[] {
  const files = new Map<string, SearchFile>();
  if (Array.isArray(matches)) for (const value of matches) {
    const entry = jsonRecord(value);
    const path = jsonString(entry?.path ?? entry?.file ?? entry?.rel) ?? jsonString(value);
    if (!path) continue;
    const file: SearchFile = files.get(path) ?? { path, rows: [] };
    const count = jsonNumber(entry?.count);
    if (count !== undefined) file.count = count;
    const text = jsonString(entry?.text ?? entry?.content ?? entry?.snippet);
    if (entry && text !== undefined && !display) {
      file.rows.push({ line: String(entry.line ?? ""), text, match: explicitMatch(entry) });
    }
    files.set(path, file);
  }
  if (!display) return [...files.values()];
  const result: SearchFile[] = [];
  for (const group of groupedDisplay(display)) {
    const path = group.path || (files.size === 1 ? files.keys().next().value! : "");
    if (!path) return [];
    const file: SearchFile = files.get(path) ?? { path, rows: [] };
    for (const { text, offset } of group.lines) {
      const row = /^(\s*\*?(\d+)│)(.*)$/u.exec(text);
      file.rows.push(row ? { line: row[2]!, text: row[3]!, offset: offset + row[1]!.length } : { text, line: "" });
    }
    result.push(file);
  }
  return result;
}

/** Convert matches once, in source order. A regex can span several lines. */
export function searchRows(rows: readonly SearchRow[], ranges: readonly GrepMatchRange[][], display?: string) {
  let cursor = 0;
  const all = ranges[0] ?? [];
  return rows.map((row, index) => {
    if (row.match) return markedSnippet(row.text, [row.match]);
    if (!display || row.offset === undefined) return markedSnippet(row.text, display ? [] : ranges[index] ?? []);
    const start = row.offset, end = start + row.text.length;
    while (cursor < all.length && all[cursor]![1] <= start) cursor++;
    const matches: GrepMatchRange[] = [];
    for (let i = cursor; i < all.length && all[i]![0] < end; i++) {
      const [from, to] = all[i]!;
      matches.push([Math.max(from, start) - start, Math.min(to, end) - start]);
    }
    return markedSnippet(row.text, matches);
  });
}
