import { Lexer, type Token } from "../../omp-patch/vendor/oh-my-pi/packages/utils/src/marked";
import { DIRECTIVES, directiveExtension, isDirective } from "../../omp-patch/vendor/oh-my-pi/packages/tui/src/text/markdown/directives";
import type { Directive } from "./src/content/vendor-directives";

/** OMP owns aliases, grouping, fences and closing rules. Studio's Markdown parser reads the body once. */
class DirectiveLexer extends Lexer {
  override blockTokens(_source: string, tokens: Token[] = []) { return tokens; }
  override inline(_source: string, tokens: Token[] = []) { return tokens; }
}

export function directiveReader(source: string, parent?: string) {
  // Keep every UTF-16 offset stable while giving the native scanner LF line endings.
  const text = source.replace(/\r(?=\n)/g, " ").replace(/\r/g, "\n");
  const context = { lexer: new DirectiveLexer(), source: text, end: text.length };
  const blocks = new Map<number, Directive>();

  function remember(token: Token, start: number) {
    if (!isDirective(token)) return;
    // In an existing group, emit its members directly. The scanner already found every sibling.
    if (token.implicit && token.name === parent) {
      for (const child of token.tokens) {
        if (isDirective(child)) remember(child, start + child.raw.indexOf(":"));
        start += child.raw.length;
      }
      return;
    }
    const after = start + token.raw.length - token.raw.indexOf(":");
    const end = after - (source.slice(after - 2, after) === "\r\n" ? 2 : text[after - 1] === "\n" ? 1 : 0);
    const newline = text.indexOf("\n", start);
    blocks.set(start, {
      name: token.name, kind: DIRECTIVES[token.name].kind, title: token.title, end,
      bodyStart: token.implicit ? start : newline < 0 ? end : Math.min(newline + 1, end),
      bodyEnd: token.closed && !token.implicit ? text.lastIndexOf("\n", end - 1) + 1 : end,
    });
  }

  return (start: number) => {
    if (!text.startsWith(":::", start)) return;
    if (!blocks.has(start)) {
      const token = directiveExtension.tokenizer.call(context, text.slice(start), []);
      if (token) remember(token, start);
    }
    return blocks.get(start);
  };
}
