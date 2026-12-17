import { groupedDisplay } from "./groupedDisplay";
import type { EditDiffRow } from "./extractChanges";
import { cachedParser } from "./parseCache";

type DiffMark = EditDiffRow["mark"];
export function normalizedPath(path: string | undefined): string | undefined {
  if (path === undefined) return undefined;
  const normalized = path.replaceAll("\\", "/").trim();
  if (normalized.length === 0 || normalized.includes(" → ") || /^[a-z][a-z0-9+.-]*:\/\//iu.test(normalized)) return undefined;
  return normalized;
}

function markOf(value: unknown): DiffMark {
  return value === "+" || value === "-" ? value : " ";
}

function diffLine(mark: DiffMark, oldLn: string, newLn: string, text: string): EditDiffRow {
  return { mark, oldLn: mark === "+" ? "" : oldLn, newLn: mark === "-" ? "" : newLn, text };
}

export const astEditDisplayDiffs = cachedParser("astDiff", (display: string) => {
  const byFile = new Map<string, EditDiffRow[]>();
  for (const group of groupedDisplay(display)) {
    const path = normalizedPath(group.path);
    if (!path) continue;
    const rows = byFile.get(path) ?? [];
    for (const { text } of group.lines) {
      const body = /^([ +\-])\s*(\d*)│(.*)$/u.exec(text);
      if (body) rows.push(diffLine(markOf(body[1]), body[2]!, body[2]!, body[3]!));
    }
    byFile.set(path, rows);
  }
  return byFile;
});
