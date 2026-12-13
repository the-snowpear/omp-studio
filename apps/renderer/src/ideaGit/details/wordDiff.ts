/** 一行里改动过的几段，`[start, end)` 是 UTF-16 下标。 */
export type TextRanges = readonly (readonly [number, number])[];

export interface WordChanges {
  readonly left: TextRanges;
  readonly right: TextRanges;
}

/** 汉字一个字一个词，别的文字连成一个词，数字一串一个词，其余（空白、标点）连成一串。 */
const TOKEN = /\p{Script=Han}|\p{L}+|\p{N}+|[^\p{L}\p{N}]+/gu;
/** 两头各去掉一样的部分之后，剩下的词再多就不逐词比了，整段都算改动。 */
const COMPARE_LIMIT = 512 * 512;
const NONE: TextRanges = [];

interface Tokens {
  readonly words: string[];
  readonly starts: number[];
}

function tokenize(text: string): Tokens {
  const words: string[] = [];
  const starts: number[] = [];
  for (const match of text.matchAll(TOKEN)) {
    words.push(match[0]);
    starts.push(match.index);
  }
  return { words, starts };
}

/** 把连着的几个词合成一段。`changed` 里的下标是从小到大来的。 */
const rangesOf = (tokens: Tokens, changed: readonly number[]): TextRanges => {
  const ranges: [number, number][] = [];
  for (const index of changed) {
    const start = tokens.starts[index]!;
    const end = start + tokens.words[index]!.length;
    const last = ranges[ranges.length - 1];
    if (last !== undefined && last[1] === start) last[1] = end;
    else ranges.push([start, end]);
  }
  return ranges;
};

/**
 * [fork] 同一处差异里左右对应的两行，按词比出各自改动过的区间（IDEA 的 Highlight words）。
 * 先去掉两头相同的词，再对剩下的做最长公共子序列；行太长时中间整段算改动。纯函数。
 */
export function wordChanges(left: string, right: string): WordChanges {
  const a = tokenize(left);
  const b = tokenize(right);
  let head = 0;
  while (head < a.words.length && head < b.words.length && a.words[head] === b.words[head]) head += 1;
  let tail = 0;
  while (tail < a.words.length - head && tail < b.words.length - head && a.words[a.words.length - 1 - tail] === b.words[b.words.length - 1 - tail]) tail += 1;
  const p = a.words.length - head - tail;
  const q = b.words.length - head - tail;
  if (p === 0 && q === 0) return { left: NONE, right: NONE };

  // common[i * (q + 1) + j]：a 剩下的后 i 个词和 b 剩下的后 j 个词最长能对上几个。
  const width = q + 1;
  const common = p * q > COMPARE_LIMIT ? undefined : new Uint32Array((p + 1) * width);
  if (common !== undefined) {
    for (let i = p - 1; i >= 0; i -= 1) {
      for (let j = q - 1; j >= 0; j -= 1) {
        common[i * width + j] = a.words[head + i] === b.words[head + j]
          ? common[(i + 1) * width + j + 1]! + 1
          : Math.max(common[(i + 1) * width + j]!, common[i * width + j + 1]!);
      }
    }
  }
  const removed: number[] = [];
  const added: number[] = [];
  let i = 0;
  let j = 0;
  while (i < p || j < q) {
    // 对得上的跳过去；对不上时，丢掉之后还能对上更多词的那一边。比不了（行太长）就先把 a 剩下的都算改动。
    if (common !== undefined && i < p && j < q && a.words[head + i] === b.words[head + j]) { i += 1; j += 1; }
    else if (i < p && (j >= q || common === undefined || common[(i + 1) * width + j]! >= common[i * width + j + 1]!)) { removed.push(head + i); i += 1; }
    else { added.push(head + j); j += 1; }
  }
  return { left: rangesOf(a, removed), right: rangesOf(b, added) };
}
