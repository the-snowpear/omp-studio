import { RangeSet, StateEffect, StateField, type Extension } from "@codemirror/state";
import { gutter, GutterMarker } from "@codemirror/view";

import { parsePatch, type PatchMarks } from "../git/parsePatch";
export { EMPTY_MARKS, type PatchMarks } from "../git/parsePatch";
export const parsePatchMarks = (patch: string) => parsePatch(patch).marks;

/** A patch may arrive after the user has started typing. Anchor it against the disk baseline. */
export function draftMarks(marks: PatchMarks, { base, draft, mapping }: Pick<import("./documentReducer").DocumentState, "base" | "draft" | "mapping">): PatchMarks {
  const map = (lines: number[]) => lines.flatMap(number => {
    if (number < 1 || number > base.lines) return [];
    return [draft.lineAt(mapping.mapPos(base.line(number).from, 1)).number];
  });
  return { ...marks, added: map(marks.added), modified: map(marks.modified), deleted: map(marks.deleted) };
}

class GitMarker extends GutterMarker {
  constructor(readonly kind: "added" | "modified" | "deleted") { super(); }
  override eq(other: GitMarker) { return other.kind === this.kind; }
  override toDOM() { const element = document.createElement("span"); element.className = `cm-git-mark is-${this.kind}`; return element; }
}
const markers = { added: new GitMarker("added"), modified: new GitMarker("modified"), deleted: new GitMarker("deleted") };
export const setGitMarks = StateEffect.define<PatchMarks>();
const gitField = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(value, transaction) {
    value = value.map(transaction.changes);
    for (const effect of transaction.effects) if (effect.is(setGitMarks)) {
      const doc = transaction.state.doc, ranges = [];
      for (const kind of ["added", "modified", "deleted"] as const) for (const number of effect.value[kind]) if (number >= 1 && number <= doc.lines) ranges.push(markers[kind].range(doc.line(number).from));
      value = RangeSet.of(ranges, true);
    }
    return value;
  },
});
/** Mapped through edits so unsaved typing does not shift markers onto the wrong lines. */
export function gitChangeGutter(): Extension {
  return [gitField, gutter({ class: "cm-git-gutter", markers: view => view.state.field(gitField) })];
}
