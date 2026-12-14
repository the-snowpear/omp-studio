import type { Element, Root } from "hast";
import { visit } from "unist-util-visit";

/** Parse only inert attributes. Parsing arbitrary HTML in a document can start network requests. */
function imageTag(raw: string): Element | undefined {
  const match = /^<img\s+([^<>]+?)\s*\/?>$/i.exec(raw);
  if (!match) return;
  const text = match[1]!;
  const attributes = /(?:^|\s+)(src|alt|width|height)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))/igy;
  const properties: Element["properties"] = {};
  while (attributes.lastIndex < text.length) {
    const next = attributes.exec(text);
    if (!next) return;
    const name = next[1]!.toLowerCase();
    const value = (next[2] ?? next[3] ?? next[4]!).replaceAll("&amp;", "&");
    if (name === "width" || name === "height") {
      if (/^\d+$/.test(value)) properties[name] = Math.min(4096, Number(value));
    } else properties[name] = value;
  }
  if (properties.src) return { type: "element", tagName: "img", properties, children: [] };
}

export function rehypeSafeHtml() {
  return (tree: Root) => {
    visit(tree, "raw", (node, index, parent) => {
      if (!parent || index === undefined) return;
      const image = imageTag(node.value);
      if (image) parent.children[index] = { ...image, ...(node.position && { position: node.position }) };
    });
  };
}
