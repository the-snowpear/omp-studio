import "./messageMotion.css";
import { useLayoutEffect } from "react";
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
type InkRange = { readonly range: Range; readonly born: number; level: number };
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

function inkTick() {
  const levels = inkHighlights;
  if (levels === null) return;
  const now = performance.now();
  const step = MOTION_MS.slow / INK_LEVELS;
  for (const entry of inkRanges) {
    const level = Math.floor((now - entry.born) / step);
    if (level === entry.level) continue;
    levels[entry.level]?.delete(entry.range);
    if (level >= INK_LEVELS || entry.range.collapsed) { inkRanges.delete(entry); continue; }
    entry.level = level;
    levels[level]!.add(entry.range);
  }
  inkFrame = inkRanges.size > 0 ? requestAnimationFrame(inkTick) : 0;
}

function ink(node: Text, start: number, end: number) {
  const levels = highlights();
  if (levels === null || end <= start) return;
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  const entry: InkRange = { range, born: performance.now(), level: 0 };
  inkRanges.add(entry);
  levels[0]!.add(range);
  if (inkFrame === 0) inkFrame = requestAnimationFrame(inkTick);
}

function lastText(root: Node): Text | null {
  let node: Node | null = root.lastChild;
  while (node !== null) {
    if (node.nodeType === Node.TEXT_NODE && (node.nodeValue ?? "").length > 0) return node as Text;
    if (node.lastChild !== null) { node = node.lastChild; continue; }
    while (node !== null && node !== root && node.previousSibling === null) node = node.parentNode;
    if (node === null || node === root) return null;
    node = node.previousSibling;
  }
  return null;
}

/** A burst longer than this (a pasted block, a resync) shows at once; only its last characters ink in. */
const INK_MAX_CHARS = 240;

/**
 * Inks in the characters a streaming message gains. Markdown re-parses the
 * last block on every delta and rebuilds its nodes, so nodes are no guide to
 * what is new: the message's text only grows at its end, so the characters it
 * gained since the last change are the last ones, wherever they now sit.
 * Words you have already read never fade again.
 */
export function useStreamingInk(ref: { readonly current: HTMLElement | null }, streaming: boolean): void {
  useLayoutEffect(() => {
    const root = ref.current;
    if (!streaming || root === null || typeof MutationObserver !== "function" || motionReduced() || highlights() === null) return;
    let seen = root.textContent?.length ?? 0;
    const observer = new MutationObserver(() => {
      const total = root.textContent?.length ?? 0;
      let fresh = Math.min(total - seen, INK_MAX_CHARS);
      seen = total;
      if (fresh <= 0 || motionReduced()) return;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let node = lastText(root);
      while (node !== null && fresh > 0) {
        const length = node.nodeValue?.length ?? 0;
        const take = Math.min(length, fresh);
        ink(node, length - take, length);
        fresh -= take;
        walker.currentNode = node;
        node = walker.previousNode() as Text | null;
      }
    });
    observer.observe(root, { subtree: true, childList: true, characterData: true });
    return () => observer.disconnect();
  }, [ref, streaming]);
}
