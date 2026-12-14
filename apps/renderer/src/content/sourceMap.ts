import { decodeNamedCharacterReference } from "decode-named-character-reference";
import type { Position } from "unist";
import { chipCopyToken } from "../composer/serialize";
import type { ComposerDoc, ComposerNode } from "../composer/types";

export interface ComposerSource {
  readonly source: string;
  readonly doc: ComposerDoc;
  readonly starts: readonly number[];
  readonly prefix: string;
}

/** The nonce is deterministic across language changes and absent from every original text run. */
export function composerSource(doc: ComposerDoc): ComposerSource {
  const text = doc.nodes.map(n => n.type === "text" ? n.value : "").join("");
  let nonce = 0;
  while (text.includes("\uE000" + nonce + ":")) nonce++;
  const prefix = "\uE000" + nonce + ":";
  const starts: number[] = [];
  let source = "";
  doc.nodes.forEach((node, index) => {
    starts.push(source.length);
    source += node.type === "text" ? node.value : prefix + index + "\uE001";
  });
  return { source, doc, starts, prefix };
}

export function capsuleIndex(value: string, source: ComposerSource): number | undefined {
  if (!value.startsWith(source.prefix) || !value.endsWith("\uE001")) return;
  const index = Number(value.slice(source.prefix.length, -1));
  if (source.doc.nodes[index]?.type === "chip") return index;
}

export function restoreCapsuleText(text: string, map?: ComposerSource) {
  if (!map || !text.includes(map.prefix)) return text;
  return text.replace(/\uE000\d+:\d+\uE001/g, token => {
    const node = map.doc.nodes[capsuleIndex(token, map) ?? -1];
    return node?.type === "chip" ? chipCopyToken(node.chip) : token;
  });
}

/** Edits made by streaming speculation replace a suffix only. Inserted closers map to its source boundary. */
export function displayBoundary(source: string, display: string, offset: number) {
  let end = Math.min(source.length, display.length);
  if (source !== display) {
    let i = 0;
    while (i < end && source[i] === display[i]) i++;
    end = i;
  }
  return Math.min(offset, end);
}

export function sourceRange(position: Position | undefined, start: number, raw: string, display: string) {
  if (position?.start.offset === undefined || position.end.offset === undefined) return;
  return {
    start: start + displayBoundary(raw, display, position.start.offset),
    end: start + displayBoundary(raw, display, position.end.offset),
  };
}

function entity(value: string) {
  if (value[0] !== "#") return decodeNamedCharacterReference(value) || undefined;
  const hex = value[1]?.toLowerCase() === "x";
  const cp = Number.parseInt(value.slice(hex ? 2 : 1), hex ? 16 : 10);
  return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "\uFFFD";
}

/** Walk the selected text only. A boundary never bisects an entity, escape, CRLF or scalar. */
export function sourceOffset(raw: string, offset: number, ending = false): number {
  let visible = 0, at = 0;
  while (visible < offset && at < raw.length) {
    const escaped = raw[at] === "\\" && /[!-/:-@[-\x60{-~]/.test(raw[at + 1] ?? "");
    const match = raw[at] === "&" && /^&(#(?:[xX][\da-fA-F]{1,6}|\d{1,7})|[A-Za-z]\w{1,31});/.exec(raw.slice(at));
    const decoded = match && entity(match[1]!);
    const pair = (raw.codePointAt(at) ?? 0) > 0xffff;
    const width = decoded ? decoded.length : pair ? 2 : 1;
    if (visible + width > offset && !ending) break;
    at += decoded && match ? match[0].length : escaped || raw.startsWith("\r\n", at) || pair ? 2 : 1;
    visible += width;
  }
  return at;
}

function selectedOffsets(element: HTMLElement, range: Range, raw: string) {
  const prefix = range.cloneRange();
  prefix.selectNodeContents(element);
  const bound = (node: Node, offset: number, ending: boolean) => {
    if (!element.contains(node)) return ending ? raw.length : 0;
    prefix.setEnd(node, offset);
    return sourceOffset(raw, prefix.toString().length, ending);
  };
  // The end prefix must be measured before shortening it to the start.
  const to = bound(range.endContainer, range.endOffset, true);
  const from = bound(range.startContainer, range.startOffset, false);
  return { from, to };
}

export function selectedMessageDoc(host: HTMLElement, range: Range, map: ComposerSource): ComposerDoc {
  let from = Infinity, to = 0;
  for (const node of host.querySelectorAll<HTMLElement>("[data-md-start], [data-composer-node]")) {
    if (!range.intersectsNode(node)) continue;
    const index = node.dataset.composerNode;
    if (index !== undefined) {
      from = Math.min(from, map.starts[Number(index)]!);
      to = Math.max(to, map.starts[Number(index) + 1] ?? map.source.length);
      continue;
    }
    const start = Number(node.dataset.mdStart), end = Number(node.dataset.mdEnd);
    const selected = node.hasAttribute("data-md-atomic") ? { from: 0, to: end - start }
      : selectedOffsets(node, range, map.source.slice(start, end));
    if (selected.from === selected.to) continue;
    from = Math.min(from, start + selected.from);
    to = Math.max(to, start + selected.to);
  }
  const nodes: ComposerNode[] = [];
  map.doc.nodes.forEach((node, index) => {
    const start = map.starts[index]!, end = map.starts[index + 1] ?? map.source.length;
    if (start >= to || end <= from) return;
    nodes.push(node.type === "chip" ? node : { type: "text", value: node.value.slice(Math.max(0, from - start), to - start) });
  });
  return { nodes };
}

/** Restore selected formulas from MathML without copying both KaTeX presentation layers. */
export function selectedTex(range: Range): string | undefined {
  const copy = range.cloneRange();
  for (const end of [false, true]) {
    const node = end ? copy.endContainer : copy.startContainer;
    const formula = (node.nodeType === 1 ? node as Element : node.parentElement)?.closest("[data-tex]");
    if (formula) {
      if (end) copy.setEndAfter(formula);
      else copy.setStartBefore(formula);
    }
  }
  const fragment = copy.cloneContents();
  const formulas = fragment.querySelectorAll<HTMLElement>("[data-tex]");
  if (!formulas.length) return;
  for (const formula of formulas) {
    const raw = formula.querySelector('annotation[encoding="application/x-tex"]')?.textContent ?? formula.dataset.tex;
    const marker = formula.dataset.display === "true" ? "$$" : "$";
    formula.replaceWith(marker + raw + marker);
  }
  fragment.querySelectorAll("button, [aria-hidden=true], .md-code-head").forEach(node => node.remove());
  fragment.querySelectorAll("br").forEach(node => node.replaceWith("\n"));
  fragment.querySelectorAll("p, li, tr, pre").forEach(node => node.append("\n"));
  return fragment.textContent?.replace(/\n$/, "");
}
