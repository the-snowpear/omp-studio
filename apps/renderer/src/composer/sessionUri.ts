import { maskNonProse } from "../magicKeywords";

const SCHEME = "session://";
// Session IDs, read selectors and query options use URI characters; adjacent
// Chinese prose is not part of a query. Consume backslashes to reject a path
// as a whole rather than matching a shorter session ID before it.
const URI_SOURCE = SCHEME + /[\w.!$&*+,;=~:@/?#%\\-]+/u.source;
const WHOLE_URI = new RegExp(`^${URI_SOURCE}$`, "u");
const URI_TOKEN = new RegExp(URI_SOURCE, "gu");
const UUID_SHAPE = "00000000-0000-0000-0000-000000000000";

export function isSessionIdCandidate(text: string): boolean {
  return text.length === UUID_SHAPE.length && isUuidPrefix(text);
}

function isUuidPrefix(id: string): boolean {
  return id.length > 0 && UUID_SHAPE.startsWith(id.replace(/[0-9a-f]/giu, "0"));
}

// A native completion can name an opaque ID. In prose, infer only IDs (including
// UUID prefixes); whether a prefix actually names a unique session is a lookup.
function looksLikeSessionId(id: string): boolean {
  return isUuidPrefix(id) || /^[0-9a-f]+$/iu.test(id) || /^preview-session-[a-z0-9_-]+$/iu.test(id)
    || /^[0-7][0-9a-hjkmnp-tv-z]{0,25}$/iu.test(id) || /^[0-9][0-9a-z]{25}$/iu.test(id);
}

// Runtime tools/details/read.ts peels read selectors, not a URL port. Keep the
// selector on the wire; only the authority's ID is used to locate the session.
const LINE = String.raw`(?:-\d+|L?\d+(?:(?:-|\.\.)(?:L?\d+)?|\+L?\d+)?)`;
const SELECTOR = `(?:${LINE}|raw|conflicts|img)`;
const SELECTORS = new RegExp(`^:${SELECTOR}(?:(?:,?:|,)${SELECTOR})*$`, "iu");

export function hasSessionReadOptions(url: string | undefined): boolean {
  return url !== undefined && /^session:\/\/[^:?#/]+[:?#]/u.test(url);
}

export function parseSessionUri(url: string): string | undefined {
  if (!WHOLE_URI.test(url) || url.includes("\\") || trimProseSuffix(url) !== url) return undefined;
  const [authority, options] = url.slice(SCHEME.length).split(/[?#]/u, 2);
  if (!authority || authority.includes("/")) return undefined; // atoms/parse.ts: no session pathname
  const colon = authority.indexOf(":");
  // Read peels *trailing* selectors: the combined form is id?turns=-2:1-3.
  if (colon !== -1 && (options !== undefined || !SELECTORS.test(authority.slice(colon)))) return undefined;
  try {
    const id = decodeURIComponent(colon === -1 ? authority : authority.slice(0, colon));
    return /^[a-z0-9_-]+$/iu.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

// Keep both halves of [label](destination) literal, even with nested brackets
// in the label or balanced parentheses in the destination. Code is masked first.
function maskLinks(prose: string): string {
  if (!prose.includes("](") && !prose.includes("]:")) return prose;
  const chars = prose.split("");
  const brackets: number[] = [], parens: number[] = [];
  let lineBlank = true;
  for (let i = 0; i < prose.length; i++) {
    const ch = prose[i];
    if (ch === "\n") {
      if (lineBlank) { brackets.length = 0; parens.length = 0; }
      lineBlank = true;
      continue;
    }
    if (ch !== " " && ch !== "\t" && ch !== "\r") lineBlank = false;
    switch (ch) {
      case "\\": i++; break;
      case "[": brackets.push(i); break;
      case "]": {
        const start = brackets.pop();
        if (start !== undefined && prose[i + 1] === "(") { parens.push(start); i++; }
        break;
      }
      case "(": parens.push(-1); break;
      case ")": {
        const start = parens.pop();
        if (start !== undefined && start !== -1) chars.fill(" ", start, i + 1);
        break;
      }
    }
  }
  return chars.join("").replace(/^ {0,3}\[[^\]\n]+\]:[^\n]*/gmu, match => " ".repeat(match.length));
}

const LEFT_BOUNDARY = /[\s\p{Ps}\p{Pi}'"，。；：！？、…]/u;

function trimProseSuffix(raw: string): string {
  // As in atoms/parse.ts, trailing punctuation is not sent. Two dots after
  // a line number are themselves a valid open-ended read selector.
  return raw.replace(/[.,;:!?]+$/u, (tail, at: number) =>
    tail.startsWith("..") && /[:,]L?\d+$/iu.test(raw.slice(0, at)) ? ".." : "");
}

/** One length-preserving Markdown mask for both URLs and length-framed Studio references. */
export function referenceProse(text: string, frames: readonly { start: number; end: number }[]): (index: number) => boolean {
  let visible = "", from = 0;
  for (const { start, end } of frames) {
    // A marker remains visible unless the whole frame is in code/a link. Its
    // quoted contents cannot open or close a Markdown span in the outer prose.
    visible += text.slice(from, start) + "x" + text.slice(start + 1, end).replace(/[^\r\n]/g, " ");
    from = end;
  }
  const prose = maskLinks(maskNonProse(visible + text.slice(from)));
  return index => /\S/u.test(prose[index] ?? "");
}

export function nextSessionUri(text: string, from: number, isBoundary: (index: number) => boolean):
  { start: number; end: number; url: string; sessionId: string } | null {
  URI_TOKEN.lastIndex = from;
  for (let match = URI_TOKEN.exec(text); match; match = URI_TOKEN.exec(text)) {
    if (!isBoundary(match.index) || (match.index > 0 && !LEFT_BOUNDARY.test(text[match.index - 1]!))) continue;
    const url = trimProseSuffix(match[0]);
    const sessionId = parseSessionUri(url);
    if (sessionId && looksLikeSessionId(sessionId)) return { start: match.index, end: match.index + url.length, url, sessionId };
  }
  return null;
}
