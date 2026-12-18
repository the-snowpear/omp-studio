import { countTokens as cl100k, setMergeCacheSize } from "gpt-tokenizer/encoding/cl100k_base";

// Never retain parts of a pasted credential in the tokenizer's merge cache.
setMergeCacheSize(0);

export const Encoding = { Cl100kBase: cl100k };
export function countTokens(text: string, encode: typeof cl100k): number {
  return encode(text, { disallowedSpecial: new Set() });
}
