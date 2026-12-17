import { describe, expect, it } from "vitest";
import type { Nodes } from "hast";
import { contentCorpus } from "../test/contentCorpus";
import { parseDocument, renderTree, type ParsedDocument } from "./blockParser";
import { parseMarkdown } from "./plugins/grammar";

function shape(node: Nodes): unknown {
  if (node.type === "text") return node.value;
  if (node.type === "element") {
    const { occurrence: _occurrence, ...properties } = node.properties;
    return [node.tagName, properties, node.children.map(shape)];
  }
  return node.type;
}
const visible = (nodes: readonly Nodes[]) => nodes.filter(n => n.type !== "text" || n.value.trim()).map(shape);

describe("incremental Markdown", () => {
  it.each(Object.entries(contentCorpus))("replays %s with whole-document semantics", (_id, text) => {
    let doc: ParsedDocument | undefined;
    for (let i = 1; i <= text.length; i++) doc = parseDocument(text.slice(0, i), true, false, doc);
    const final = parseDocument(text, false, false, doc);
    expect(visible(final.blocks.flatMap(block => block.tree.children))).toEqual(visible(renderTree(parseMarkdown(text)).tree.children));
  });
  it("invalidates only blocks using a new definition and isolates cached targets", () => {
    const prefix = "Stable paragraph.\n\n[Read][doc]\n\nUnrelated [other].\n\n";
    const live = parseDocument(prefix, true);
    const done = parseDocument(prefix + "[doc]: https://example.org/a", false, false, live);
    const other = parseDocument(prefix + "[doc]: https://example.org/b");
    expect(done.blocks[0]).toBe(live.blocks[0]);
    expect(done.blocks[1]?.tree).not.toBe(live.blocks[1]?.tree);
    expect(JSON.stringify(done.blocks[1]?.tree)).toContain("https://example.org/a");
    expect(JSON.stringify(other.blocks[1]?.tree)).toContain("https://example.org/b");
    expect(other.blocks[2]?.tree).toBe(done.blocks[2]?.tree);
  });
  it("numbers unique notes in reading order and resolves links inside their bodies", () => {
    const { footnotes } = parseDocument(contentCorpus.references);
    expect(footnotes.map(n => [n.id, n.ordinal, n.references.length])).toEqual([["b", 1, 2], ["a", 2, 1]]);
    expect(JSON.stringify(footnotes[1]?.tree)).toContain("https://example.org/manual");
  });
  it("preserves the exact growing body and a split closing fence after a long code stream", () => {
    let source = "before\n\n````tsx title=Demo\r\n";
    let doc = parseDocument(source, true);
    const prefix = doc.blocks[0];
    for (let i = 0; i < 200; i++) {
      source += "const v" + i + " = " + i + ";\r\n";
      doc = parseDocument(source, true, false, doc);
      expect(doc.blocks[0]).toBe(prefix);
    }
    for (const chunk of ["```", "`\r", "\n\r\nAfter"]) {
      source += chunk;
      doc = parseDocument(source, true, false, doc);
    }
    const final = parseDocument(source, false, false, doc);
    expect(visible(final.blocks.flatMap(b => b.tree.children))).toEqual(visible(renderTree(parseMarkdown(source)).tree.children));
    expect(final.blocks.at(-1)?.block.source).toBe("After");
  });
  it("heals orphan fences only for an opted-in model document", () => {
    const text = "Answer\n\n```\n## Next\n\n|x|y|\n|---|---|\n|1|2|";
    expect(parseDocument(text).blocks.map(b => b.block.kind)).toContain("code");
    expect(parseDocument(text, false, true).blocks.map(b => b.block.kind)).toContain("table");
  });
});
