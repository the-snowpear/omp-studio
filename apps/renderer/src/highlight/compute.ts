import { tokenizer } from "./shikiEngine";
import { HIGHLIGHT_MAX_UNITS, validateTokens, type HighlightToken } from "./protocol";

/** Worker-only computation. NUL separates independent grep hits and diff fragments. */
async function compute(language: string, code: string, batch: boolean): Promise<HighlightToken[]> {
  if (code.length > HIGHLIGHT_MAX_UNITS) throw new Error("highlight-size");
  const tokenize = await tokenizer(language);
  const tokens: HighlightToken[] = [];
  const parts = batch ? code.split("\u0000") : [code];
  for (const [index, source] of parts.entries()) {
    if (index) tokens.push({ type: "text", value: "\u0000" });
    if (source) for (const token of tokenize(source)) tokens.push(token);
  }
  if (!validateTokens(tokens, code)) throw new Error("token-budget");
  return tokens;
}

export const computeHighlight = (language: string, code: string) => compute(language, code, false);
export const computeHighlightBatch = (language: string, code: string) => compute(language, code, true);
