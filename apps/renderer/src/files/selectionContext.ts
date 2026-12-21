import type { FileDocumentSnapshot } from "./fileDocuments";
import type { ContextInsert, LineRange } from "./fileActions";

export type FileSelection = {
  text: string; from: number; to: number; start: number; end: number; multiple: boolean;
};
export const rangeLabel = ([first, last]: LineRange) => "L" + first + (first === last ? "" : "–L" + last);

/** Only an unchanged, contiguous gap is eligible. Testing endpoints alone misses edits in the middle. */
export function diskLines(state: FileDocumentSnapshot, selection: FileSelection): LineRange | undefined {
  if (!state.loaded || !state.file.version || state.write || state.external || state.blocked || state.error ||
    state.loading || selection.multiple || selection.end <= selection.start) return;
  let mapped: LineRange | undefined;
  state.mapping.iterGaps((disk, draft, length) => {
    if (selection.start < draft || selection.end > draft + length) return;
    const start = disk + selection.start - draft, end = start + selection.end - selection.start;
    mapped = [state.base.lineAt(start).number, state.base.lineAt(end - 1).number];
  });
  return mapped;
}

// The existing secrets.detectPaste operation accepts at most 128 Ki UTF-16 units including the source line.
export const SELECTION_LIMIT = 128 * 1024;
export function selectionText(request: Extract<ContextInsert, { kind: "selection" }>, zh: boolean) {
  const title = request.source === "draft" ? (zh ? "草稿选区" : "Draft selection") : (zh ? "磁盘选区" : "Disk selection");
  const name = (request.name.split(/[\\/]/).at(-1) ?? "").replace(/[\r\n\u2028\u2029]/g, " ");
  return title + " · " + name + " · " + rangeLabel(request.lines) + "\n" + request.text;
}

export function editedSelectionText(text: string, zh: boolean) {
  return text.replace(/^(?:草稿选区|磁盘选区|Draft selection|Disk selection)(?= · [^\n]* · L\d+(?:–L\d+)?\n)/u,
    zh ? "已编辑的片段" : "Edited excerpt");
}
