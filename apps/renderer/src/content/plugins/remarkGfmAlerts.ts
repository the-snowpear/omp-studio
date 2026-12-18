import type { Root } from "mdast";
import { visit } from "unist-util-visit";

export function remarkGfmAlerts() {
  return (tree: Root) => {
    visit(tree, "blockquote", quote => {
      if (quote.data?.hName) return;
      const first = quote.children[0];
      if (first?.type !== "paragraph") return;
      const marker = first.children[0];
      if (marker?.type !== "text") return;
      const match = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\r?\n|$)/i.exec(marker.value);
      if (!match) return;
      marker.value = marker.value.slice(match[0].length);
      if (!marker.value) first.children.shift();
      if (!first.children.length) quote.children.shift();
      quote.data = { hName: "aside", hProperties: { dataAlert: match[1]!.toLowerCase() } };
    });
  };
}
