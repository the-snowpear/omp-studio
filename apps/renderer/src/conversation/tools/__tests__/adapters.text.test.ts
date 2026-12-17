import { expect, it } from "vitest";
import { collectRendererResources } from "../../../rendererResources";
import { collectLatestPlanDocument } from "../../planExtraction";
import { toolWorkTape } from "../envelope";
import type { EditDiffRow } from "../extractChanges";
import { exceedsInlineLimit, inlineDiff } from "../inlineDiff";
import { markedSnippet, searchSnippet } from "../searchSnippet";
import { searchFiles } from "../searchResults";

const row = (mark: EditDiffRow["mark"], text: string): EditDiffRow => ({ mark, text, oldLn: "", newLn: "" });
const pair = (a: string, b: string) => [row("-", a), row("+", b)];

it("keeps common syntax and complete Unicode characters outside the changed ranges", () => {
  const lines = pair("count = old(input) + 2", "count = new(input) + 5");
  const changes = inlineDiff(lines);
  const marked = (index: number) => changes.get(index)?.map(([start, end]) => lines[index]!.text.slice(start, end));
  expect(marked(0)).toEqual(["old", "2"]);
  expect(marked(1)).toEqual(["new", "5"]);
  const emoji = inlineDiff(pair("hi😀!", "hi🙂!"));
  expect(emoji.get(0)).toEqual([[2, 4]]);
  expect(emoji.get(1)).toEqual([[2, 4]]);
});

it("skips live diffing, unmatched hunks, long lines, blocks over 20 and cards over 200 pairs", () => {
  const two = pair("old", "new");
  expect(inlineDiff(two, true).size).toBe(0);
  expect(inlineDiff([...two, row("+", "extra")]).size).toBe(0);
  expect(inlineDiff(pair("a".repeat(513), "b")).size).toBe(0);
  const group = (n: number) => [...Array(n).fill(two[0]), ...Array(n).fill(two[1])];
  expect(inlineDiff(group(20)).size).toBe(40);
  expect(inlineDiff(group(21)).size).toBe(0);
  expect(inlineDiff(Array(200).fill(two).flat()).size).toBe(400);
  expect(inlineDiff(Array(201).fill(two).flat()).size).toBe(0);
  const files = Array(10).fill({ rows: group(20) });
  expect(exceedsInlineLimit([...files, { rows: Array(300).fill(two[1]) }])).toBe(false);
  expect(exceedsInlineLimit([...files, { rows: two }])).toBe(true);
});

it("centers only reliable hits, preserving the original line otherwise and respecting surrogate boundaries", () => {
  const text = "x".repeat(500) + "target" + "😀".repeat(300);
  expect(searchSnippet(text).text).toBe(text);
  expect(searchSnippet(text, [4, 4]).text).toBe(text);
  expect(searchSnippet(text, [0, 8000]).text).toBe(text);
  const snippet = markedSnippet(text, [[500, 506]]);
  expect(snippet.text.length).toBeLessThanOrEqual(160);
  expect(snippet.text).toMatch(/^….*target.*…$/u);
  expect(snippet.text.slice(...snippet.matches[0]!)).toBe("target");
  expect(snippet.text).not.toMatch(/[\ud800-\udfff]/u);
});

it("uses the native directory depth and keeps display caches within their registered budgets", () => {
  const display = "# src/\n## a.ts#ffc1\n*42│changed\n## more/\n### b.ts\n*9│other";
  expect(searchFiles(display, undefined).map(file => file.path)).toEqual(["src/a.ts", "src/more/b.ts"]);
  for (let index = 0; index < 180; index++) {
    inlineDiff(pair("before" + index, "after" + index));
    searchFiles(display + index, undefined);
  }
  const counters = collectRendererResources();
  expect(counters["content.inlineDiffEntries"]).toBeLessThanOrEqual(128);
  expect(counters["content.groupedDisplayInputChars"]).toBeLessThanOrEqual(128 * 1024);
});

it("keeps the finished work tape independent of result payloads and pending clears", () => {
  expect(toolWorkTape({ waitingAgentIds: ["worker"], output: "stdout", media: [{ data: "raster" }], workTapeCleared: ["program"] }))
    .toEqual({ waitingAgentIds: ["worker"] });
  expect(toolWorkTape({ changedFilesCount: 2, changesOmitted: 0, diff: "file change" }))
    .toEqual({ changedFilesCount: 2, changesOmitted: 0 });
});

it("preserves the last structured plan across a short native proposal receipt and ignores help lookups", () => {
  const tools = ["publish", "confirm", "help"].map((id, index) => ({
    toolName: "propose", toolCallId: id, status: "succeeded" as const, arguments: { title: id, mode: index === 2 ? "help" : "execute" },
    result: { type: "toolResult" as const, isError: false, toolCallId: id, output: "ok",
      data: index === 0 ? { planContent: "# Keep this" } : {} },
  }));
  expect(collectLatestPlanDocument([{
    type: "assistant", itemId: "submission", createdAt: "now", status: "completed",
    segments: [{ type: "batch", key: "proposals", tools }],
  }]))
    .toEqual({ title: "confirm", body: "# Keep this" });
});
