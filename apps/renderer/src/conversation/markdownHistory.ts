import { fnv1aHex } from "@omp-studio/studio-protocol";
import type { Root } from "hast";
import { urlAttributes } from "html-url-attributes";
import { defaultUrlTransform, type Options } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import { isImageSource } from "../content/inline/ImageView";
import { rehypeSafeHtml } from "../content/plugins/rehypeSafeHtml";
import { parseFileReference } from "../files/fileTypes";
import { commandLanguages } from "../highlight/commandLanguages";
import { performanceOptions } from "../performanceOptions";
import { sessionSwitchPerformance } from "../sessionSwitchPerformance";
import { estimateValueBytes } from "../valueBytes";
import { RenderCache } from "./renderCache";

export const HIGHLIGHT: NonNullable<Options["rehypePlugins"]> = [rehypeSafeHtml, [rehypeHighlight, { detect: false, plainText: ["mermaid"], languages: commandLanguages, aliases: { powershell: ["pwsh", "ps1"] } }]];
export function markdownUrlTransform(url: string, key: string): string {
  return key === "href" || (key === "src" ? isImageSource(url) : parseFileReference(url, true)) ? url : defaultUrlTransform(url);
}

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkRehype, { allowDangerousHtml: true }).use(rehypeSafeHtml);
const highlightedParser = parser().use(HIGHLIGHT);
const cache = new RenderCache<{ source: string; tree: Root }>(256, 8 * 1024 * 1024);
let hits = 0, misses = 0;
const unregister = sessionSwitchPerformance.register(() => ({
  markdownHastEntries: cache.size, markdownHastBytes: cache.bytes, markdownHastHits: hits, markdownHastMisses: misses,
}));
import.meta.hot?.dispose(unregister);

/** Match ReactMarkdown's handling of raw HTML and URL properties before storing the tree. */
function compile(text: string, highlightEligible: boolean): Root {
  const processor = highlightEligible && !performanceOptions.highlightWorker ? highlightedParser : parser;
  const tree = processor.runSync(processor.parse(text), text);
  visit(tree, (node, index, parent) => {
    if (node.type === "raw" && parent && index !== undefined) {
      parent.children[index] = { type: "text", value: node.value };
    } else if (node.type === "element") {
      for (const key of Object.keys(node.properties)) {
        const tags = urlAttributes[key];
        if (tags === null || tags?.includes(node.tagName)) {
          node.properties[key] = markdownUrlTransform(String(node.properties[key] ?? ""), key);
        }
      }
    }
  });
  return tree;
}

export function historicalMarkdownTree(text: string, magicKeywords: boolean, staticPreview: boolean, sourceOffset: number | undefined, highlightEligible: boolean): Root {
  const key = `${fnv1aHex(text)}:${magicKeywords}:${staticPreview}:${sourceOffset ?? ""}:${highlightEligible}`;
  const cached = cache.get(key);
  if (cached?.source === text) {
    hits++;
    return cached.tree;
  }
  misses++;
  const tree = compile(text, highlightEligible);
  cache.put(key, { source: text, tree }, estimateValueBytes(text) + estimateValueBytes(tree));
  return tree;
}
