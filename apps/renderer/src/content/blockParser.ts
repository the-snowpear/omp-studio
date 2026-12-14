import { endsInsideOpenFence, repairOrphanClosingFence } from "@omp-vendor/markdown-stream";
import type { Element, Root } from "hast";
import type { Definition, FootnoteDefinition, Root as MdRoot } from "mdast";
import { toHast } from "mdast-util-to-hast";
import { visit } from "unist-util-visit";
import { RenderCache } from "../conversation/renderCache";
import { registerRendererResource } from "../rendererResources";
import { sessionSwitchPerformance } from "../sessionSwitchPerformance";
import { estimateValueBytes } from "../valueBytes";
import { scanBlocks } from "./blockScanner";
import { parseMarkdown } from "./plugins/grammar";
import { rehypeSafeHtml } from "./plugins/rehypeSafeHtml";
import { remarkGfmAlerts } from "./plugins/remarkGfmAlerts";
import { streamHeal } from "./streamHeal";
import type { BlockScanState, DocumentDefinitions, Footnote, ScannedBlock } from "./types";

interface ParsedBlock {
  readonly tree: Root;
  readonly references: readonly string[];
}
export interface ContentBlock extends ParsedBlock {
  readonly block: ScannedBlock;
  readonly dependencies: string;
  readonly display: string;
  readonly live: boolean;
}
export interface ParsedDocument {
  readonly scan: BlockScanState;
  readonly blocks: readonly ContentBlock[];
  readonly footnotes: readonly Footnote[];
}

const cache = new RenderCache<ParsedBlock>(512, 12 * 1024 * 1024);
let hits = 0, misses = 0;
const counters = () => ({
  markdownHastEntries: cache.size, markdownHastBytes: cache.bytes, markdownHastHits: hits, markdownHastMisses: misses,
});
const offSwitch = sessionSwitchPerformance.register(counters);
const offMetrics = registerRendererResource("content", counters);
import.meta.hot?.dispose(() => { offSwitch(); offMetrics(); });

function linkSource(definition: Definition): string {
  const title = definition.title ? ' "' + definition.title.replace(/["\\]/g, "\\$&") + '"' : "";
  return "[" + definition.identifier + "]: <" + definition.url.replace(/[<>\\]/g, "\\$&") + ">" + title;
}

// Only matched labels participate in the key. An unrelated late definition cannot
// invalidate the other paragraphs. Note numbers and DOM ids are per mounted document.
function matchedDefinitions(block: ScannedBlock, definitions: DocumentDefinitions) {
  const lines: string[] = [];
  for (const label of block.labels) {
    const link = definitions.links.get(label);
    if (link) lines.push(linkSource(link));
    if (label.startsWith("^") && definitions.notes.has(label.slice(1)) && definitions.notes.get(label.slice(1)) !== block) lines.push("[" + label + "]: _");
  }
  return lines.length ? "\n\n" + lines.join("\n\n") : "";
}

export function renderTree(root: MdRoot): ParsedBlock {
  remarkGfmAlerts()(root);
  const references: string[] = [];
  const tree = toHast(root, {
    allowDangerousHtml: true,
    handlers: {
      footnoteReference(state, node) {
        const result: Element = {
          type: "element", tagName: "omp-note", children: [],
          properties: { label: node.identifier, occurrence: references.length },
        };
        references.push(node.identifier);
        state.patch(node, result);
        return result;
      },
    },
  }) as Root;
  rehypeSafeHtml()(tree);
  return { tree, references };
}

function openCode(source: string, fence: NonNullable<ScannedBlock["fence"]>): ParsedBlock {
  const value = source.slice(fence.bodyAt).replace(/\r\n?/g, "\n");
  const code: Element = {
    type: "element", tagName: "code", data: { meta: fence.meta },
    properties: { className: ["language-" + fence.language] },
    children: [{ type: "text", value }],
  };
  return { tree: { type: "root", children: [{ type: "element", tagName: "pre", properties: {}, children: [code] }] }, references: [] };
}

function parseBlock(source: string, dependencies: string, live: boolean, footnote = ""): ParsedBlock {
  // A length-prefixed exact key also covers collisions between different source strings.
  const key = footnote.length + ":" + footnote + source.length + ":" + source + dependencies;
  if (!live) {
    const found = cache.get(key);
    if (found) { hits++; return found; }
    misses++;
  }
  const root = parseMarkdown(source + dependencies);
  if (footnote) {
    const notes: FootnoteDefinition[] = [];
    visit(root, "footnoteDefinition", note => { if (note.identifier === footnote) notes.push(note); });
    root.children = [...notes[0]?.children ?? [], ...root.children.filter(n => n.type === "definition")];
  }
  const parsed = renderTree(root);
  if (!live) cache.put(key, parsed, estimateValueBytes(parsed));
  return parsed;
}

function collectFootnotes(blocks: readonly ContentBlock[], definitions: DocumentDefinitions): Footnote[] {
  if (definitions.notes.size === 0) return [];
  const notes = new Map<string, Footnote & { references: string[] }>();
  const queue: { key: string; references: readonly string[] }[] = [];
  for (const block of blocks) if (block.references.length) queue.push({ key: block.block.key, references: block.references });
  for (const { key, references } of queue) {
    references.forEach((id, index) => {
      const definition = definitions.notes.get(id);
      if (!definition) return;
      let note = notes.get(id);
      if (!note) {
        const parsed = parseBlock(definition.source, matchedDefinitions(definition, definitions), false, id);
        note = { id, ordinal: notes.size + 1, references: [], tree: parsed.tree };
        notes.set(id, note);
        if (parsed.references.length) queue.push({ key: "note-" + note.ordinal, references: parsed.references });
      }
      note.references.push(key + "-" + index);
    });
  }
  return [...notes.values()];
}

export function parseDocument(text: string, streaming = false, repair = false, previous?: ParsedDocument, cacheTail = true): ParsedDocument {
  const source = !streaming && repair && /(?:\x60{3}|~~~)/.test(text) ? repairOrphanClosingFence(text) : text;
  const scan = scanBlocks(source, previous?.scan);
  const blocks = scan.blocks.map((block, index): ContentBlock => {
    const old = previous?.blocks[index];
    const dependencies = matchedDefinitions(block, scan.definitions);
    const live = streaming && index === scan.blocks.length - 1;
    const tail = live ? source.slice(block.sourceStart) : block.source;
    const display = live && block.kind !== "code" ? streamHeal(tail) : tail;
    if (old?.block === block && old.dependencies === dependencies && old.display === display && old.live === live) return old;
    const parsed = live && block.fence ? openCode(display, block.fence)
      : parseBlock(display, dependencies, live || (!cacheTail && index === scan.blocks.length - 1));
    return { ...parsed, block, dependencies, display, live };
  });
  return { scan, blocks, footnotes: collectFootnotes(blocks, scan.definitions) };
}

export function isOpenCode(block: ContentBlock) {
  return block.live && (block.block.fence !== undefined || endsInsideOpenFence(block.display));
}
