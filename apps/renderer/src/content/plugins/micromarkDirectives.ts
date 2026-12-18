import { directiveReader } from "@omp-vendor/markdown-directives";
import type { Blockquote, Root } from "mdast";
import type { Extension as FromMarkdown } from "mdast-util-from-markdown";
import { visit } from "unist-util-visit";
import { literal } from "./micromarkOmpTokens";

declare module "micromark-util-types" {
  interface TokenTypeMap { ompDirective: "ompDirective" }
}

/** Keep the existing Markdown, atom and HTML policies inside each native block. */
export function directiveGrammar(source: string, parent: string | undefined, parse: (body: string, name: string) => Root) {
  const at = directiveReader(source, parent);
  const flow = literal("ompDirective", start => at(start)?.end);
  // Lists and quotes belong to the body, even after a blank line.
  flow.concrete = true;
  const nodes: FromMarkdown = {
    enter: {
      ompDirective(token) {
        const block = at(token.start.offset)!;
        const begin = block.bodyStart;
        const body = parse(source.slice(begin, block.bodyEnd), block.name);
        visit(body, node => {
          if (!node.position) return;
          for (const point of [node.position.start, node.position.end]) {
            point.offset = begin + (point.offset ?? 0);
            point.line += token.start.line - (token.start.offset === begin ? 1 : 0);
          }
        });
        this.enter({ type: "blockquote", children: body.children as Blockquote["children"],
          data: { hName: "omp-directive", hProperties: { name: block.name, kind: block.kind, title: block.title } },
        }, token);
      },
    },
    exit: { ompDirective(token) { this.exit(token); } },
  };
  return { syntax: { flow: { 58: flow } }, nodes };
}
