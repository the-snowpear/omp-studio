import type { GitCommitDiffReadModel, GitDiffReadModel } from "@omp-studio/client-contract";
import type { ChangesDiffLine } from "../review/DiffLine";

export interface PatchMarks { added: number[]; modified: number[]; deleted: number[]; additions: number; deletions: number }
const emptyMarks = (): PatchMarks => ({ added: [], modified: [], deleted: [], additions: 0, deletions: 0 });
export const EMPTY_MARKS = emptyMarks();
type PatchRow = ChangesDiffLine | { kind: "header"; text: string };
type Change = "rename" | "mode" | "binary";
export interface ParsedPatch {
  rows: readonly PatchRow[];
  marks: PatchMarks;
  headers: ReadonlySet<Change>;
  originalPath?: string | undefined;
  limited: boolean;
}
const MAX_ROWS = 50_000;
const parsed = new WeakMap<GitDiffReadModel | GitCommitDiffReadModel, ParsedPatch>();
export function patchFor(value: GitDiffReadModel | GitCommitDiffReadModel): ParsedPatch {
  const cached = parsed.get(value);
  if (cached) return cached;
  const result = parsePatch(value.patch);
  parsed.set(value, result);
  return result;
}

/** Decode header metadata, side-specific line numbers and gutter marks together. */
export function parsePatch(patch: string): ParsedPatch {
  const rows: PatchRow[] = [], marks = emptyMarks(), headers = new Set<Change>();
  let originalPath: string | undefined;
  let oldLine = 0, newLine = 0, inHunk = false, removed = false;
  const inserted: number[] = [];
  const flush = () => {
    if (inserted.length) {
      const dest = removed ? marks.modified : marks.added;
      for (const number of inserted) dest.push(number);
    } else if (removed) marks.deleted.push(Math.max(1, newLine - 1));
    removed = false; inserted.length = 0;
  };
  const lines = patch.split(/\r?\n/u, MAX_ROWS + 2);
  if (lines.at(-1) === "") lines.pop();
  const limited = lines.length > MAX_ROWS;
  for (const line of lines.slice(0, MAX_ROWS)) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(line);
    if (hunk) {
      flush(); oldLine = Number(hunk[1]); newLine = Number(hunk[2]); inHunk = true;
    } else if (line.startsWith("diff --git ")) {
      flush(); inHunk = false;
    } else if (inHunk) {
      const mark = line[0] ?? " ";
      if (mark === "+" || mark === "-" || mark === " ") {
        if (mark === "+") { inserted.push(newLine); marks.additions++; }
        else if (mark === "-") { removed = true; marks.deletions++; }
        else flush();
        rows.push({ kind: "row", mark, oldLn: mark === "+" ? "" : String(oldLine++),
          newLn: mark === "-" ? "" : String(newLine++), text: line.slice(1) });
        continue;
      }
      // A missing terminal newline may sit between the '-' and '+' halves of one edit.
      if (!line.startsWith("\\")) { flush(); inHunk = false; }
    }
    if (line.startsWith("rename from ")) originalPath = line.slice("rename from ".length);
    if (/^rename (?:from|to) /u.test(line)) headers.add("rename");
    if (/^(?:old|new|new file|deleted file) mode /u.test(line)) headers.add("mode");
    if (/^(?:Binary files |GIT binary patch)/u.test(line)) headers.add("binary");
    rows.push({ kind: "header", text: line });
  }
  flush();
  return { rows, marks, headers, originalPath, limited };
}
