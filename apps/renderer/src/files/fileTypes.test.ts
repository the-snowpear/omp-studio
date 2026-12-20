import { Text } from "@codemirror/state";
import { editorRange } from "./references";
import { describe, it, expect } from "vitest";
import { fileKind, parseFileReference, relativeFileReference, textEditable } from "./fileTypes";
describe("file links", () => {
  it("recognizes Windows and workspace links with Chinese names and line locations", () => {
    expect(parseFileReference("D:\\项目\\main.ts:42:8")).toEqual({ path: "D:\\项目\\main.ts", line: 42, column: 8 });
    expect(parseFileReference("/D:/项目/main.ts#L42", true)).toEqual({ path: "/D:/项目/main.ts", line: 42 });
    expect(parseFileReference("file:///D:/%E9%A1%B9%E7%9B%AE/main.ts#L42", true)).toEqual({ path: "D:/项目/main.ts", line: 42 });
    expect(parseFileReference("file:///Users/demo/notes%20doc.md:10:2", true)).toEqual({ path: "/Users/demo/notes doc.md", line: 10, column: 2 });
    expect(parseFileReference("docs/说明%20文档.md", true)).toEqual({ path: "docs/说明 文档.md" });
    expect(parseFileReference("https://example.org/report.pdf", true)).toBeNull();
    expect(parseFileReference("#heading", true)).toBeNull();
    expect(parseFileReference("client.query")).toEqual({ path: "client.query" }); // Candidate only; the Host decides whether it exists.
    expect(parseFileReference("说明.md")).toEqual({ path: "说明.md" });
  });
  it("preserves both range endpoints through path decoding and refuses invalid editor coordinates", () => {
    const doc = Text.of(["a", "二三", "last"]);
    const reference = parseFileReference("docs/说明%20文档.md#L2C2-L3C2", true)!;
    expect(reference).toEqual({ path: "docs/说明 文档.md", line: 2, column: 2, endLine: 3, endColumn: 2 });
    const selection = editorRange(doc, reference)!;
    expect(doc.sliceString(selection.anchor, selection.head)).toBe("三\nla");
    expect(parseFileReference("D:\\src\\file.lua:3:4-9:7")).toMatchObject({ line: 3, column: 4, endLine: 9, endColumn: 7 });
    expect(parseFileReference("readme.md#chapter:3", true)).toMatchObject({ fragment: "chapter:3" });
    for (const range of ["#L3-L1", "#L1-L4", "#L0", "#L2C9", "#L2C2-L2C1"]) {
      expect(editorRange(doc, parseFileReference("note.md" + range, true)!)).toBeUndefined();
    }
  });
  it("routes Office, spreadsheets, SVG and source HTML to their intended viewers", () => {
    expect(fileKind("REPORT.DOCX")).toBe("office"); expect(fileKind("report.XLSX")).toBe("spreadsheet");
    expect(fileKind("report.DOCM")).toBe("office"); expect(fileKind("deck.PPTM")).toBe("office");
    expect(fileKind("report.XLSM")).toBe("spreadsheet"); expect(fileKind("report.XLSB")).toBe("spreadsheet"); expect(fileKind("report.ODS")).toBe("spreadsheet");
    expect(textEditable("report.XLSM")).toBe(false); expect(textEditable("report.XLSB")).toBe(false); expect(textEditable("report.ODS")).toBe(false);
    expect(fileKind("image.svg")).toBe("image"); expect(fileKind("index.html")).toBe("text");
    expect(relativeFileReference("docs/guide.md", "images/chart.png")).toBe("docs/images/chart.png");
    expect(relativeFileReference("docs/guide.md", "../AGENTS.md")).toBe("AGENTS.md");
    expect(relativeFileReference("docs/sub/guide.md", "./../AGENTS.md")).toBe("docs/AGENTS.md");
  });
});
