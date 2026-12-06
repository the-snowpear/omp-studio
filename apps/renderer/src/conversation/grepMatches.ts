export type GrepMatchRange = readonly [start: number, end: number];
export type GrepMatchRequest = {
  texts: string[];
  pattern: string;
  caseSensitive: boolean;
  codeFrame?: boolean;
};

// Search the source alone, then map offsets back to the untouched display text.
// File headings and gaps break blocks; gutters must not change ^ or multiline matches.
function sourceBlocks(text: string, codeFrame: boolean) {
  type Segment = { source: number; display: number; length: number };
  const blocks: Array<{ text: string; segments: Segment[] }> = [];
  if (!codeFrame) return [{ text, segments: [{ source: 0, display: 0, length: text.length }] }];
  let block: (typeof blocks)[number] | undefined;
  let offset = 0;
  for (const line of text.split("\n")) {
    const row = /^(\s*\*?\d+│)(.*)$/.exec(line);
    if (row) {
      if (!block) { block = { text: "", segments: [] }; blocks.push(block); }
      if (block.segments.length) block.text += "\n";
      block.segments.push({ source: block.text.length, display: offset + row[1]!.length, length: row[2]!.length });
      block.text += row[2]!;
    } else block = undefined;
    offset += line.length + 1;
  }
  return blocks;
}

/** Runs in a disposable Worker: arbitrary search regexes must never block the UI. */
export function findGrepMatches(request: GrepMatchRequest): GrepMatchRange[][] {
  let pattern = request.pattern;
  let flags = `gmu${request.caseSensitive ? "" : "i"}`;
  // Rust grep accepts leading inline flags; JavaScript uses constructor flags.
  const inlineFlags = /^\(\?([ims]+)\)/.exec(pattern);
  if (inlineFlags) { flags += inlineFlags[1]; pattern = pattern.slice(inlineFlags[0].length); }
  let regex: RegExp;
  try { regex = new RegExp(pattern, [...new Set(flags)].join("")); }
  catch { return request.texts.map(() => []); }
  let remaining = 3000;
  return request.texts.map((text) => {
    const ranges: GrepMatchRange[] = [];
    if (!pattern || remaining <= 0) return ranges;
    for (const block of sourceBlocks(text.slice(0, 96 * 1024), request.codeFrame ?? false)) {
      regex.lastIndex = 0;
      for (const match of block.text.matchAll(regex)) {
        if (remaining-- <= 0) break;
        if (!match[0].length) continue;
        const start = match.index, end = start + match[0].length;
        for (const segment of block.segments) {
          const from = Math.max(start, segment.source), to = Math.min(end, segment.source + segment.length);
          if (from < to) ranges.push([segment.display + from - segment.source, segment.display + to - segment.source]);
        }
      }
      if (remaining <= 0) break;
    }
    return ranges;
  });
}
