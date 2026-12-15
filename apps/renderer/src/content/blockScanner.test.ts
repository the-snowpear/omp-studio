import { describe, expect, it } from "vitest";
import { scanBlocks } from "./blockScanner";
import { isOpenCode, parseDocument } from "./blockParser";
import type { BlockScanState } from "./types";

const scanShape = ({ blocks }: BlockScanState) => blocks.map(block => [
  block.kind, block.sourceStart, block.sourceEnd, block.source, block.fence, block.labels,
  block.links.map(link => [link.identifier, link.url]), block.notes.map(note => note.identifier),
]);

describe("incremental block boundaries", () => {
  it.each([
    ["paragraphs", Array.from({ length: 40 }, (_, index) => "第 " + index + " 段正文").join("\n\n")],
    ["nested content and Setext headings", "intro\n\n~~~ts\nconst a = 1\n\n## not heading\n~~~\n\n- item\n\n  continuation\n\nTitle\n---\nbody\n\n尾巴"],
    ["a reference split at its label", "[docs][id]\n\n## Tail\n\nbody\n\n[id]: https://example.com\n\nmore"],
    ["CRLF and UTF-16", "中文🙂\uD800 and \uDC00\r\n\r\n二段\r\n\r\n~~~typescriptreact\r\nconst x = 1\r\n"],
  ])("matches a one-shot scan at every prefix of %s", (_name, text) => {
    let scan: BlockScanState | undefined;
    for (let i = 1; i <= text.length; i++) {
      const next = text.slice(0, i);
      scan = scanBlocks(next, scan);
      expect(scanShape(scan)).toEqual(scanShape(scanBlocks(next)));
    }
    expect(scanBlocks(text, scan)).toBe(scan);
  });

  it("reuses the 200 completed paragraphs while new tokens arrive", () => {
    let text = Array.from({ length: 200 }, (_, i) => "paragraph " + i).join("\n\n") + "\n\ntail";
    const first = parseDocument(text, true);
    let document = first;
    for (let i = 0; i < 100; i++) {
      document = parseDocument(text += "x", true, false, document);
      expect(document.blocks.slice(0, -1).every((block, index) => first.blocks[index] === block)).toBe(true);
    }
    expect(document.blocks).toHaveLength(201);
  });

  it("keeps long fence metadata and switches out of source mode on the final delimiter", () => {
    const intro = "中文🙂\uD800 and \uDC00";
    let source = intro + "\r\n\r\n~~~typescriptreact title=demo\r\n";
    let doc = parseDocument(source, true);
    for (let i = 0; i < 400; i++) {
      source += "const v" + i + " = " + i + ";\r\n";
      doc = parseDocument(source, true, false, doc);
    }
    expect(doc.blocks[0]?.block.source).toBe(intro);
    expect(doc.blocks[1]?.block.fence).toMatchObject({ language: "typescriptreact", meta: "title=demo" });
    expect(isOpenCode(doc.blocks[1]!)).toBe(true);
    const closed = parseDocument(source + "~~~\r\n", true, false, doc);
    expect(isOpenCode(closed.blocks[1]!)).toBe(false);
    expect(closed.blocks[0]).toBe(doc.blocks[0]);
  });
});
