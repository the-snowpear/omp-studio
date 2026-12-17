import { describe, expect, it } from "vitest";
import { captureScrollAnchor, restoreScrollAnchor, type ScrollRow } from "../scrollAnchor";

function layout(keys: readonly string[]): ScrollRow[] {
  let start = 0;
  return keys.map(rowKey => {
    const size = rowKey === "project" ? 31.75 : rowKey.startsWith("path") ? 23.2 : 34.125;
    const row = { rowKey, start, size, projectHeadKey: "project" };
    start += size;
    return row;
  });
}

const list = ["project", "old", "parent", "reading", "next", "end"];
const before = layout(list);
const top = before[3]!.start + 9.25;
const anchor = captureScrollAnchor(before, top);

describe("viewport reading position", () => {
  it.each([
    ["insert above", ["project", "draft", ...list.slice(1)]],
    ["move waiting session", ["project", "next", "old", "parent", "reading", "end"]],
    ["archive above", ["project", "parent", "reading", "next", "end"]],
    ["expand family", ["project", "old", "parent", "path-1", "path-2", "reading", "next", "end"]],
    ["collapse family", ["project", "reading", "next", "end"]],
  ] as const)("keeps the same fractional row offset within 1px after %s", (_, keys) => {
    const after = layout(keys);
    const restored = restoreScrollAnchor(anchor, after, top);
    expect(Math.abs(restored - after.find(row => row.rowKey === "reading")!.start - 9.25)).toBeLessThanOrEqual(1);
  });

  it("keeps a surviving neighbour at its old viewport coordinate when the anchor itself is archived", () => {
    for (const keep of ["next", "parent"]) {
      const after = layout(["project", "insert", "old", keep, "end"]);
      const restored = restoreScrollAnchor(anchor, after, top);
      const offset = (rows: ScrollRow[], scroll: number) => rows.find(row => row.rowKey === keep)!.start - scroll;
      expect(Math.abs(offset(after, restored) - offset(before, top))).toBeLessThanOrEqual(1);
    }
  });

  it("anchors collapsed projects to their header and lets gestures or intentional navigation win", () => {
    const after = layout(["above", "project", "end"]);
    expect(restoreScrollAnchor(anchor, after, top, { collapsedHeads: new Set(["project"]) })).toBe(after[1]!.start + 9.25);
    for (const options of [{ scrolling: true }, { dragging: true }, { scrollIntoView: true }]) {
      expect(restoreScrollAnchor(anchor, after, top, options)).toBe(top);
    }
    expect(captureScrollAnchor(before, before[2]!.start)?.rowKey).toBe("parent");
    expect(restoreScrollAnchor(anchor, before, top, { maxScrollTop: 20 })).toBe(20);
  });
});
