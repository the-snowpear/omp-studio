import { hasOpenFence } from "./streamHeal";
import type { Definition, FootnoteDefinition, Root, RootContent } from "mdast";
import { normalizeIdentifier } from "micromark-util-normalize-identifier";
import { visit } from "unist-util-visit";
import { parseMarkdown } from "./plugins/grammar";
import type { BlockScanState, DocumentDefinitions, ScannedBlock } from "./types";

function referenceLabels(source: string) {
  const labels = new Set<string>();
  if (source.includes("[")) {
    for (const match of source.matchAll(/\[((?:\\.|[^\]\\[]){1,999})\]/g)) {
      labels.add(normalizeIdentifier(match[1]!).toLowerCase());
    }
  }
  return [...labels];
}

function definitions(blocks: readonly ScannedBlock[]): DocumentDefinitions {
  const links = new Map<string, Definition>(), notes = new Map<string, ScannedBlock>();
  for (const block of blocks) {
    for (const link of block.links) if (!links.has(link.identifier)) links.set(link.identifier, link);
    for (const note of block.notes) if (!notes.has(note.identifier)) notes.set(note.identifier, block);
  }
  return { links, notes };
}

function blockOf(source: string, offset: number, nodes: RootContent[]): ScannedBlock {
  const first = nodes[0]!;
  const at = first.position!.start.offset!;
  const start = at ? source.lastIndexOf("\n", at - 1) + 1 : 0;
  const end = nodes.at(-1)!.position!.end.offset!;
  const raw = source.slice(start, end);
  const links: Definition[] = [], notes: FootnoteDefinition[] = [];
  const fence = first.type === "code" && /^(?:\x60{3,}|~{3,})[^\n]*\n/.exec(raw);
  if (raw.includes("[")) {
    const root: Root = { type: "root", children: nodes };
    visit(root, "definition", node => { links.push(node); });
    visit(root, "footnoteDefinition", node => { notes.push(node); });
  }
  return {
    key: "block-" + (offset + start), sourceStart: offset + start, sourceEnd: offset + end,
    source: raw, kind: first.type, labels: first.type === "code" ? [] : referenceLabels(raw), links, notes,
    ...(first.type === "code" && fence && hasOpenFence(raw)
      ? { fence: { language: first.lang ?? "", meta: first.meta ?? "", bodyAt: fence[0].length } } : {}),
  };
}

/** Take block boundaries from the actual flow grammar, including lazy continuations,
 * indented code, container prefixes, variable-length fences and setext headings.
 * An unfinished details or display block owns its entire suffix until closed. */
function scanSuffix(source: string, offset: number): ScannedBlock[] {
  const result: ScannedBlock[] = [];
  let group: RootContent[] = [], details = 0;
  let openDisplay = false;
  for (const node of parseMarkdown(source).children) {
    group.push(node);
    if (node.type === "paragraph") {
      visit(node, "html", tag => {
        if (/^<details(?:\s+open)?\s*>$/i.test(tag.value)) details++;
        if (/^<\/details\s*>$/i.test(tag.value)) details = Math.max(0, details - 1);
      });
      const at = node.position!.start.offset!;
      const opener = /^(?:\$\$|\\\[)[ \t]*(?:\r?\n|$)/.exec(source.slice(at, node.position!.end.offset!));
      if (opener) openDisplay = true;
    }
    if (details || openDisplay) continue;
    result.push(blockOf(source, offset, group));
    group = [];
  }
  if (group.length) result.push(blockOf(source, offset, group));
  return result;
}

export function scanBlocks(source: string, previous?: BlockScanState): BlockScanState {
  if (previous?.source === source) return previous;
  const append = previous && source.startsWith(previous.source);
  const last = append ? previous.blocks.at(-1) : undefined;
  if (last?.fence && previous) {
    // The grammar has already identified the opening line. Only the old partial
    // line and the appended bytes can close it, including a split CRLF.
    const lineStart = previous.source.lastIndexOf("\n") + 1;
    if (!/^(?: {0,3})(?:\x60{3,}|~{3,})/m.test(source.slice(lineStart))) {
      const block = { ...last, source: source.slice(last.sourceStart), sourceEnd: source.length };
      return { source, blocks: [...previous.blocks.slice(0, -1), block], definitions: previous.definitions };
    }
  }
  // A partial new line can still join the preceding list or become its underline.
  const from = append ? Math.max(0, previous.blocks.length - 2) : 0;
  const start = from ? previous!.blocks[from]!.sourceStart : 0;
  const blocks = from ? previous!.blocks.slice(0, from) : [];
  // V8 slices retain the parent string. The two re-scanned paragraphs can live
  // for the rest of the conversation, so detach a short suffix from its old
  // frame. Splitting by code unit preserves lone surrogates and CRLF offsets.
  const suffix = source.slice(start);
  const independent = suffix.length < start ? suffix.split("").join("") : suffix;
  for (const block of scanSuffix(independent, start)) {
    const old = previous?.blocks[blocks.length];
    blocks.push(old && old.sourceStart === block.sourceStart && old.source === block.source ? old : block);
  }
  return { source, blocks, definitions: definitions(blocks) };
}
