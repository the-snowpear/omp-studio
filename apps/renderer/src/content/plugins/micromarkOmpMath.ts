import type { Extension as FromMarkdown, Handle } from "mdast-util-from-markdown";
import type { Extension } from "micromark-util-types";
import { mathBlockAt, mathSpanAt } from "@omp-vendor/math-delimiters";
import { literal, tokenAt } from "./micromarkOmpTokens";

export function micromarkOmpMath(source: string): Extension {
  const formula = literal("ompFormula", at => {
    if (source[at] === "$" && tokenAt(source, at)) return;
    return mathSpanAt(source, at)?.end;
  });
  const display = literal("ompDisplay", at => {
    if (!/^(?:\$\$|\\\[)[ \t]*\r?\n/.test(source.slice(at))) return;
    const block = mathBlockAt(source.slice(at));
    if (block) return at + block.raw.replace(/\r?\n$/, "").length;
  });
  return { text: { 36: formula, 92: formula }, flow: { 36: display, 92: display } };
}

const mathNode: Handle = function (token) {
  const raw = this.sliceSerialize(token);
  const block = token.type === "ompDisplay" ? mathBlockAt(raw) : undefined;
  const span = block ? undefined : mathSpanAt(raw, 0);
  const value = block?.body ?? span?.body ?? raw;
  this.enter({
    type: "inlineCode", value,
    data: {
      hName: "omp-math",
      hProperties: { dataDisplay: Boolean(block || span?.display) },
      hChildren: [{ type: "text", value }],
    },
  }, token);
};
const close: Handle = function (token) { this.exit(token); };
export const mathNodes: FromMarkdown = {
  enter: { ompFormula: mathNode, ompDisplay: mathNode },
  exit: { ompFormula: close, ompDisplay: close },
};
