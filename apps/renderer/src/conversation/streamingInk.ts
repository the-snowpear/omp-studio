import "./messageMotion.css";
import { useLayoutEffect, useRef } from "react";
import { MOTION_MS, motionReduced } from "../motion";

/*
 * Streaming text inks in: the characters of each delta start faint and reach
 * full colour over `--dur-slow`, in four steps painted by CSS Custom
 * Highlights (`::highlight(omp-ink-N)` in messageMotion.css). Highlights paint
 * text without touching the DOM or layout, so the markdown renderer and the
 * selection never see them, and a renderer without the API simply shows the
 * text at once.
 */

/** Faint → full in this many steps; each step is one `::highlight(omp-ink-N)` rule in messageMotion.css. */
const INK_LEVELS = 4;
/** A burst longer than this (a pasted block, a resync) shows at once; only its last characters ink in. */
const INK_MAX_CHARS = 240;
/** Bounded tail window read backward from the end of `.convo-md` so every delta stays O(1). */
const TAIL_WINDOW = 512;
/** UI chrome inside `.convo-md` that is never streamed prose/code and should not be counted or inked. */
const INK_SKIP_SELECTOR =
  ".md-code-head, .md-code-copy, .md-code-hint, .md-code-lang, .md-command-actions, .md-command-notice, .mermaid-box, .atom-hover-card, button, svg, [aria-hidden='true']";

type InkRange = { readonly owner: HTMLElement; readonly range: Range; readonly born: number; level: number };
const inkRanges = new Set<InkRange>();
let inkFrame = 0;
let inkHighlights: Highlight[] | null = null;

function highlights(): Highlight[] | null {
  if (inkHighlights !== null) return inkHighlights;
  if (typeof CSS === "undefined" || !("highlights" in CSS) || typeof Highlight !== "function") return null;
  inkHighlights = Array.from({ length: INK_LEVELS }, (_, index) => {
    const highlight = new Highlight();
    CSS.highlights.set(`omp-ink-${index + 1}`, highlight);
    return highlight;
  });
  return inkHighlights;
}

function removeEntry(levels: Highlight[], entry: InkRange): void {
  levels[entry.level]?.delete(entry.range);
  inkRanges.delete(entry);
}

function pruneOwner(owner: HTMLElement, onlyDisconnected = false): void {
  const levels = inkHighlights;
  if (levels === null || inkRanges.size === 0) return;
  for (const entry of inkRanges) {
    if (entry.owner !== owner) continue;
    if (onlyDisconnected && entry.range.startContainer.isConnected && !entry.range.collapsed) continue;
    removeEntry(levels, entry);
  }
  if (inkRanges.size === 0 && inkFrame !== 0) {
    cancelAnimationFrame(inkFrame);
    inkFrame = 0;
  }
}

function inkTick() {
  const levels = inkHighlights;
  if (levels === null) { inkFrame = 0; return; }
  const now = performance.now();
  const step = MOTION_MS.slow / INK_LEVELS;
  for (const entry of inkRanges) {
    if (!entry.range.startContainer.isConnected || entry.range.collapsed) {
      removeEntry(levels, entry);
      continue;
    }
    const level = Math.floor((now - entry.born) / step);
    if (level === entry.level) continue;
    levels[entry.level]?.delete(entry.range);
    if (level >= INK_LEVELS) { inkRanges.delete(entry); continue; }
    entry.level = level;
    levels[level]!.add(entry.range);
  }
  inkFrame = inkRanges.size > 0 ? requestAnimationFrame(inkTick) : 0;
}

function ink(owner: HTMLElement, node: Text, start: number, end: number) {
  const levels = highlights();
  if (levels === null || end <= start) return;
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  const entry: InkRange = { owner, range, born: performance.now(), level: 0 };
  inkRanges.add(entry);
  levels[0]!.add(range);
  if (inkFrame === 0) inkFrame = requestAnimationFrame(inkTick);
}

function isSkippedElement(node: Node): boolean {
  return node instanceof Element && node.matches(INK_SKIP_SELECTOR);
}

/** Collects at most `limit` trailing text characters (and their Text nodes, in reverse order)
 *  by walking backward from the end of `root`, skipping frozen blocks and UI chrome. */
function collectTailText(root: HTMLElement, limit: number): { text: string; nodes: Text[] } {
  const parts: string[] = [];
  const nodes: Text[] = [];
  let collected = 0;
  let node: Node | null = root.lastChild;
  while (node !== null && collected < limit) {
    if (isSkippedElement(node)) {
      while (node !== null && node !== root && node.previousSibling === null) node = node.parentNode;
      if (node === null || node === root) break;
      node = node.previousSibling;
      continue;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.nodeValue ?? "";
      if (value.length > 0) {
        const take = Math.min(value.length, limit - collected);
        parts.push(take === value.length ? value : value.slice(value.length - take));
        nodes.push(node as Text);
        collected += take;
        if (collected >= limit) break;
      }
    } else if (node.lastChild !== null) {
      node = node.lastChild;
      continue;
    }
    while (node !== null && node !== root && node.previousSibling === null) node = node.parentNode;
    if (node === null || node === root) break;
    node = node.previousSibling;
  }
  parts.reverse();
  return { text: parts.join(""), nodes };
}

/** Computes how many visible characters were appended at the tail in O(1) bounded time. */
export function addedTailChars(prevTail: string, nextTail: string, rawDelta: string): number {
  if (nextTail.length === 0) return 0;
  if (prevTail.length === 0) return Math.min(nextTail.length, INK_MAX_CHARS);
  if (prevTail === nextTail) {
    const trimmed = rawDelta.replace(/\r/g, "");
    if (trimmed.length > 0 && nextTail.endsWith(trimmed)) return Math.min(trimmed.length, INK_MAX_CHARS);
    return 0;
  }
  const maxOverlap = Math.min(prevTail.length, nextTail.length);
  for (let overlap = maxOverlap; overlap >= 1; overlap -= 1) {
    if (prevTail.endsWith(nextTail.slice(0, overlap))) {
      const added = nextTail.length - overlap;
      if (overlap < 4 && rawDelta.length > 32) break;
      return Math.min(added, INK_MAX_CHARS);
    }
  }
  // Inline markdown syntax (e.g. closing `**bold**` or `[a](b)`) removes a few trailing
  // syntax chars while adding new text; align on an earlier anchor before taking the diff.
  const maxAnchor = Math.min(16, nextTail.length, prevTail.length);
  for (let anchorLen = maxAnchor; anchorLen >= 4; anchorLen -= 1) {
    const pos = prevTail.lastIndexOf(nextTail.slice(0, anchorLen));
    if (pos >= 0) {
      let match = anchorLen;
      while (pos + match < prevTail.length && match < nextTail.length && prevTail[pos + match] === nextTail[match]) {
        match += 1;
      }
      return Math.min(nextTail.length - match, INK_MAX_CHARS);
    }
  }
  return Math.min(nextTail.length, INK_MAX_CHARS);
}

/**
 * Inks in the characters a streaming message gains. Markdown re-parses only the
 * tail block on each delta, so walking backward for at most `TAIL_WINDOW` chars
 * keeps every delta O(1) regardless of how many frozen blocks precede it.
 * Words you have already read never fade again.
 */
export function useStreamingInk(ref: { readonly current: HTMLElement | null }, streaming: boolean, sourceText?: string): void {
  const prevRef = useRef<{ root: HTMLElement | null; tail: string; sourceLen: number; active: boolean }>({
    root: null,
    tail: "",
    sourceLen: 0,
    active: false,
  });

  useLayoutEffect(() => {
    const root = ref.current;
    const prev = prevRef.current;
    if (!streaming || root === null || motionReduced() || highlights() === null) {
      if (prev.root !== null) pruneOwner(prev.root, true);
      prev.root = root;
      prev.active = false;
      prev.tail = "";
      prev.sourceLen = sourceText?.length ?? 0;
      return;
    }

    const tail = collectTailText(root, TAIL_WINDOW);
    const nextSourceLen = sourceText?.length ?? tail.text.length;
    if (!prev.active || prev.root !== root) {
      if (prev.root !== null && prev.root !== root) pruneOwner(prev.root);
      prev.root = root;
      prev.active = true;
      prev.tail = tail.text;
      prev.sourceLen = nextSourceLen;
      return;
    }

    // Drop any ranges pointing at Text nodes replaced by this tail re-parse.
    pruneOwner(root, true);
    const rawDelta = sourceText !== undefined && nextSourceLen > prev.sourceLen
      ? sourceText.slice(prev.sourceLen)
      : "";
    let fresh = sourceText !== undefined && nextSourceLen <= prev.sourceLen
      ? 0
      : addedTailChars(prev.tail, tail.text, rawDelta);
    prev.tail = tail.text;
    prev.sourceLen = nextSourceLen;

    if (fresh <= 0) return;
    for (const node of tail.nodes) {
      if (fresh <= 0) break;
      const length = node.nodeValue?.length ?? 0;
      const take = Math.min(length, fresh);
      ink(root, node, length - take, length);
      fresh -= take;
    }
  }, [ref, streaming, sourceText]);

  useLayoutEffect(() => () => {
    const owner = prevRef.current.root ?? ref.current;
    if (owner !== null) pruneOwner(owner);
  }, [ref]);
}
