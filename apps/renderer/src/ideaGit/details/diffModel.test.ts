import { expect, it } from "vitest";
import { buildDiffModel } from "./diffModel";

/** 两个 hunk：第一处是改了几行，后面是只加、只删；两个 hunk 之间省略了没改动的行。 */
const SAMPLE = [
  "@@ -12,7 +12,9 @@ render(source)",
  "   const cache = readCache();",
  "-  return cache.get(source);",
  "+  const entry = cache.get(source);",
  "+  return entry;",
  " }",
  "+  // done",
  "   const more = 1;",
  "-  const gone = 2;",
  "-  const goneToo = 3;",
  "   const last = 4;",
  "@@ -40,0 +43,3 @@",
  "+x",
].join("\n");

const texts = (lines: readonly { readonly text: string }[]): string[] => lines.map(line => line.text);

it("splits a unified diff into differences: one per run of removed and added lines, never across an unchanged line", () => {
  const model = buildDiffModel(SAMPLE);
  expect(model.changes).toEqual([
    { index: 0, kind: "changed", removed: 1, added: 2, start: 2, end: 5, rowStart: 1, rowEnd: 3 },
    { index: 1, kind: "inserted", removed: 0, added: 1, start: 6, end: 7, rowStart: 4, rowEnd: 5 },
    { index: 2, kind: "deleted", removed: 2, added: 0, start: 8, end: 10, rowStart: 6, rowEnd: 8 },
    { index: 3, kind: "inserted", removed: 0, added: 1, start: 12, end: 13, rowStart: 10, rowEnd: 11 },
  ]);
  // 统一视图里每一行属于哪一处差异：没改动的行、hunk 头不属于任何一处。
  expect(model.owner).toEqual([undefined, undefined, 0, 0, 0, undefined, 1, undefined, 2, 2, undefined, undefined, 3]);
});

it("pairs the two sides by position for the side-by-side view and leaves the shorter side blank", () => {
  const model = buildDiffModel(SAMPLE);
  expect(model.rows.map(row => `${row.gap ? "gap" : row.left?.oldNumber ?? "-"}|${row.gap ? "gap" : row.right?.newNumber ?? "-"}|${row.change ?? ""}`)).toEqual([
    "12|12|", "13|13|0", "-|14|0", "14|15|", "-|16|1", "15|17|", "16|-|2", "17|-|2", "18|18|", "gap|gap|", "-|43|3",
  ]);
  // 改掉的行在另一边有对应的那一行，多出来的没有。
  expect(model.counterpart.get(model.lines[2]!)).toBe(model.lines[3]);
  expect(model.counterpart.get(model.lines[3]!)).toBe(model.lines[2]);
  expect(model.counterpart.get(model.lines[4]!)).toBeUndefined();
  expect(model.counterpart.has(model.lines[1]!)).toBe(false);
});

it("keeps a difference in one piece across the «no newline» note, and reads an empty diff as nothing", () => {
  const model = buildDiffModel(["@@ -3,1 +3,1 @@", "-old", "\\ No newline at end of file", "+new", "\\ No newline at end of file"].join("\n"));
  expect(model.changes.map(change => [change.kind, change.start, change.end])).toEqual([["changed", 1, 5]]);
  expect(model.owner).toEqual([undefined, 0, 0, 0, 0]);
  expect(buildDiffModel("")).toEqual({ lines: [], changes: [], rows: [], owner: [], counterpart: new Map() });
  expect(texts(buildDiffModel(SAMPLE).lines)).toEqual([...SAMPLE.split("\n")].map(text => (text[0] === "@" || text[0] === "\\" ? text : text.slice(1))));
});
