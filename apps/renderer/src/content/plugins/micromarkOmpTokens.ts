import type { Extension as FromMarkdown } from "mdast-util-from-markdown";
import type { Construct, Extension, State, TokenType } from "micromark-util-types";

declare module "micromark-util-types" {
  interface TokenTypeMap {
    ompToken: "ompToken";
    ompFormula: "ompFormula";
    ompDisplay: "ompDisplay";
    ompChunk: "ompChunk";
  }
}

export const wireToken = /\$\$(?:IMG|VID|AUD|ATT|MDL|SEC)[1-9]\d*\$\$/y;
const atomToken = /(?:@s:[\p{L}\p{N}_.-]+|\uE000\d+:\d+\uE001)/uy;

/** Micromark already accounts for tab expansion and CRLF in source offsets. */
export function literal(type: TokenType, endAt: (offset: number) => number | undefined): Construct {
  return {
    name: type,
    tokenize(effects, ok, nok) {
      const end = endAt(this.now().offset);
      let inChunk = false;
      const consume: State = code => {
        if (end === undefined) return nok(code);
        if (this.now().offset >= end) {
          if (inChunk) effects.exit("ompChunk");
          effects.exit(type);
          return ok(code);
        }
        if (code === null) return nok(code);
        // Micromark rejoins per-line chunks using a void token at each line break.
        if (!inChunk) { effects.enter("ompChunk"); inChunk = true; }
        effects.consume(code);
        if (code < -2) { effects.exit("ompChunk"); inChunk = false; }
        return consume;
      };
      return code => {
        if (end === undefined) return nok(code);
        effects.enter(type);
        return consume(code);
      };
    },
  };
}

export function tokenAt(source: string, offset: number): string | undefined {
  const pattern = source[offset] === "$" ? wireToken : atomToken;
  pattern.lastIndex = offset;
  return pattern.exec(source)?.[0];
}

export function micromarkOmpTokens(source: string): Extension {
  const token = literal("ompToken", at => {
    const value = tokenAt(source, at);
    if (value) return at + value.length;
  });
  return { text: { 36: token, 64: token, 57344: token } };
}

// Keep literal content separate from adjacent text so character escapes cannot manufacture atoms.
export const tokenNodes: FromMarkdown = {
  enter: {
    ompToken(token) {
      this.enter({ type: "inlineCode", value: this.sliceSerialize(token), data: { hName: "omp-token" } }, token);
    },
  },
  exit: { ompToken(token) { this.exit(token); } },
};
