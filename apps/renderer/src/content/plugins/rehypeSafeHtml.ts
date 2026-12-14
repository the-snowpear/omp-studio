import type { Element, ElementContent, Root, RootContent } from "hast";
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

const safeTag = /^<(\/?)(details|summary|sup|sub|kbd|mark|u)(\s+open)?\s*>$/i;
const blockTag = /^<\/?(details|summary)(?:\s+open)?\s*>$/i;

function safeChildren(children: RootContent[]): RootContent[] {
  const result: RootContent[] = [];
  const stack: Element[] = [];
  const add = (node: RootContent) => {
    const parent = stack.at(-1);
    if (parent) parent.children.push(node as ElementContent);
    else result.push(node);
  };
  for (const child of children) {
    if (child.type === "element") {
      child.children = safeChildren(child.children) as ElementContent[];
      add(child);
      continue;
    }
    if (child.type !== "raw") { add(child); continue; }
    const raw = child.value;
    const position = child.position ? { position: child.position } : {};
    const tag = safeTag.exec(raw);
    const name = tag?.[2]?.toLowerCase();
    if (/^<br\s*\/?>$/i.test(raw)) {
      add({ type: "element", tagName: "br", properties: {}, children: [], ...position });
    } else if (name && tag && (!tag[3] || name === "details")) {
      if (!tag[1]) {
        const node: Element = { type: "element", tagName: name, properties: tag[3] ? { open: true } : {}, children: [], ...position };
        add(node);
        stack.push(node);
      } else if (stack.at(-1)?.tagName === name) {
        const node = stack.pop()!;
        if (node.position && child.position) node.position = { start: node.position.start, end: child.position.end };
      } else add({ type: "text", value: raw, ...position });
    } else {
      const image = imageTag(raw);
      if (image) add({ ...image, ...position });
      else add({ type: "text", value: raw, ...position });
    }
  }
  return result;
}

export function rehypeSafeHtml() {
  return (tree: Root) => {
    // Flow HTML is disabled in the lexer. Hoist details delimiters out of
    // paragraph wrappers before pairing them across normal Markdown blocks.
    visit(tree, (node) => {
      if (!("children" in node)) return;
      for (let index = node.children.length - 1; index >= 0; index--) {
        const child = node.children[index]!;
        if (child.type === "element" && child.tagName === "p" &&
            child.children.some(part => part.type === "raw" && blockTag.test(part.value))) {
          node.children.splice(index, 1, ...child.children);
        }
      }
    });
    tree.children = safeChildren(tree.children);
  };
}
