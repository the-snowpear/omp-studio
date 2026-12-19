import type { Root } from "mdast";
import { directiveGrammar } from "./micromarkDirectives";
import { fromMarkdown } from "mdast-util-from-markdown";
import remarkCjk from "remark-cjk-friendly/parseOnly";
import remarkStrike from "remark-cjk-friendly-gfm-strikethrough/parseOnly";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { mathNodes, micromarkOmpMath } from "./micromarkOmpMath";
import { micromarkOmpTokens, tokenNodes } from "./micromarkOmpTokens";

const grammar = unified().use(remarkParse).use(remarkGfm).use(remarkCjk).use(remarkStrike).freeze().data();

/** Each lexer closes over its own source, including the per-block definition suffix. */
export function parseMarkdown(source: string): Root {
  return parseSection(source, 0);
}

function parseSection(source: string, depth: number, parent?: string): Root {
  // Long unbroken tokens occur in logs and pasted data. With no Markdown
  // punctuation, line breaks or indentation the only possible tree is prose.
  if (source.length > 1024 && /^[\p{L}\p{N}][\p{L}\p{N} ·，。！？、]*[\p{L}\p{N}。，！？]$/u.test(source)) {
    const position = { start: { line: 1, column: 1, offset: 0 }, end: { line: 1, column: source.length + 1, offset: source.length } };
    return { type: "root", position, children: [{ type: "paragraph", position, children: [{ type: "text", value: source, position }] }] };
  }
  // A deeply nested generated reply stays readable as plain Markdown past this point.
  const rich = depth < 32 && source.includes(":::")
    ? directiveGrammar(source, parent, (body, name) => parseSection(body, depth + 1, name))
    : undefined;
  return fromMarkdown(source, {
    extensions: [
      ...grammar.micromarkExtensions ?? [],
      // HTML is a sequence of inline tokens. Never consume the rest of a generic's paragraph as raw HTML.
      { disable: { null: ["htmlFlow"] } },
      micromarkOmpMath(source),
      micromarkOmpTokens(source),
      ...(rich ? [rich.syntax] : []),
    ],
    mdastExtensions: [...grammar.fromMarkdownExtensions ?? [], tokenNodes, mathNodes, ...(rich ? [rich.nodes] : [])],
  });
}
