import { createElement, Fragment, memo, useContext, type ReactNode } from "react";
import type { Element, Root, RootContent } from "hast";
import { parseMergeRequestLink } from "../git/mrLink";
import { BrowserLink } from "../browser/browserLinks";
import { ExtensionAwareLink } from "../conversation/ExtensionLinks";
import { TableBlockView } from "./blocks/TableBlockView";
import { FileLink } from "../files/fileLinks";
import { parseFileReference } from "../files/references";
import { useI18n } from "../i18n";
import { NoteContext } from "./ContentContext";
import { CodeBlockView } from "./blocks/CodeBlockView";
import { DirectiveView } from "./blocks/DirectiveView";
import { CalloutBlockView } from "./blocks/CalloutBlockView";
import { MathBlockView } from "./blocks/MathBlockView";
import { AtomChipView } from "./inline/AtomChipView";
import { ImageView, isImageSource } from "./inline/ImageView";
import { InlineCodeView } from "./inline/InlineCodeView";
import { OmpResourceChip } from "./inline/OmpResourceChip";
import { isResourceUri } from "./resourceRoutes";
import { inlineProse } from "./plugins/rehypeOmpInline";
import { restoreCapsuleText, sourceRange, type ComposerSource } from "./sourceMap";
import type { ContentPolicy } from "./types";

export function isSafeMarkdownUrl(value: string, image = false): boolean {
  const url = value.trim();
  if (image) return isImageSource(url);
  return !!parseFileReference(url, true) || /^(?:https?:\/\/|mailto:|[#?])/i.test(url);
}

function MarkdownLink({ href, children, policy }: { href: string; children: ReactNode; policy: ContentPolicy }) {
  if (!policy.interactive) return <span className="md-static-link">{children}</span>;
  if (href.startsWith("#")) return <a href={href}>{children}</a>;
  // Explicit MR links in Forge output can open the read-only viewer. Local
  // paths, general Studio resources and terminal controls stay unavailable.
  if (policy.mergeRequestLinks && parseMergeRequestLink(href)) return <OmpResourceChip uri={href} readOnly>{children}</OmpResourceChip>;
  if (policy.resources !== "none" && isResourceUri(href)) return <OmpResourceChip uri={href} readOnly={policy.resources === "read"}>{children}</OmpResourceChip>;
  if (parseFileReference(href, true)) return policy.files ? <FileLink href={href}>{children}</FileLink> : <>{children}</>;
  const url = href.startsWith("//") ? "https:" + href : href;
  const safe = /^(?:https?:\/\/|mailto:)/i.test(url);
  if (policy.resources !== "open") return safe ? <BrowserLink href={url}>{children}</BrowserLink> : <>{children}</>;
  return <ExtensionAwareLink href={url} safe={safe}>{children}</ExtensionAwareLink>;
}

function NoteReference({ label, anchor }: { label: string; anchor: string }) {
  const { namespace, footnotes } = useContext(NoteContext);
  const note = footnotes.find(value => value.id === label);
  if (!note) return <>[^{label}]</>;
  return <sup id={namespace + "-ref-" + anchor}>
    <a href={"#" + namespace + "-fn-" + note.ordinal} data-footnote-ref="">{note.ordinal}</a>
  </sup>;
}

function textValue(node: RootContent): string {
  if (node.type === "text") return node.value;
  return node.type === "element" ? node.children.map(textValue).join("") : "";
}

interface RenderOptions {
  policy: ContentPolicy;
  magic: boolean;
  sourceOffset?: number | undefined;
  map?: ComposerSource | undefined;
}
interface TreeProps extends RenderOptions {
  tree: Root;
  blockKey: string;
  raw: string;
  display: string;
  streaming: boolean;
  inline?: boolean | undefined;
  start: number;
}

const LOCATED = new Set(["p", "li", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "tr", "hr", "pre", "table", "img", "aside", "details"]);
const size = (value: unknown) => typeof value === "number" ? value : undefined;

/** The tree contains only Markdown elements, sanitized tags and private lexer nodes.
 * Never spread raw attributes into React or create components inside render. */
export const HastRenderer = memo(function HastRenderer({ tree, blockKey, policy, magic, sourceOffset, map, raw, display, streaming, start, inline }: TreeProps) {
  const render = (node: RootContent, key: number, linked: boolean): ReactNode => {
    const range = sourceOffset !== undefined || map ? sourceRange(node.position, start, raw, display) : undefined;
    const selection = map && range ? { "data-md-start": range.start, "data-md-end": range.end } : undefined;
    if (node.type === "text") {
      const prose = inlineProse(node.value, magic && !linked, linked ? "none" : policy.resources);
      return selection ? <span key={key} {...selection}>{prose}</span> : typeof prose === "string" ? prose : <Fragment key={key}>{prose}</Fragment>;
    }
    if (node.type !== "element") return null;
    const { tagName: tag, properties: props } = node;
    const location = sourceOffset !== undefined && range && LOCATED.has(tag)
      ? { "data-source-start": sourceOffset + range.start, "data-source-end": sourceOffset + range.end } : undefined;
    const atomic = (child: ReactNode) => location || selection
      ? createElement(tag === "pre" || tag === "table" ? "div" : "span", { key, ...location, ...selection, ...(selection && { "data-md-atomic": "" }) }, child)
      : <Fragment key={key}>{child}</Fragment>;
    const tableStructure = tag === "table" || tag === "thead" || tag === "tbody" || tag === "tr";
    const children = () => node.children.map((child, index) => tableStructure && child.type === "text" && !child.value.trim()
      ? null : render(child, index, linked || tag === "a"));
    if (inline && tag === "p") return <Fragment key={key}>{children()}</Fragment>;
    switch (tag) {
      case "omp-token":
        if (!policy.interactive || linked || policy.automaticImages === false) return <Fragment key={key}>{restoreCapsuleText(textValue(node), map)}</Fragment>;
        return <AtomChipView key={key} token={textValue(node)} />;
      case "omp-note":
        return policy.interactive
          ? <NoteReference key={key} label={String(props.label)} anchor={blockKey + "-" + props.occurrence} />
          : <Fragment key={key}>[^{props.label}]</Fragment>;
      case "omp-math":
        return atomic(<MathBlockView tex={restoreCapsuleText(textValue(node), map)} display={!!props.dataDisplay} interactive={policy.interactive && !linked} />);
      case "pre": {
        const code = node.children.find((n): n is Element => n.type === "element" && n.tagName === "code");
        const language = /language-([\w+#.-]+)/.exec(String(code?.properties.className ?? ""))?.[1] ?? "";
        const body = restoreCapsuleText(textValue(node), map);
        // mdast adds a line terminator to a finished code block. During
        // streaming, preserve the exact last character of the open line.
        const value = streaming && !display.endsWith("\n") ? body.replace(/\n$/, "") : body;
        return atomic(<CodeBlockView language={language} meta={String(code?.data?.meta ?? "")}
          code={value} streaming={streaming} policy={policy} />);
      }
      case "code":
        return atomic(<InlineCodeView value={restoreCapsuleText(textValue(node), map)} policy={policy} linked={linked} />);
      case "omp-directive":
        return <DirectiveView key={key} node={node} interactive={policy.interactive}
          render={(child, i) => render(child, i, linked)} />;
      case "aside":
        return <CalloutBlockView key={key} kind={String(props.dataAlert)} {...location}>{children()}</CalloutBlockView>;
      case "a":
        return <MarkdownLink key={key} href={String(props.href ?? "").trim()} policy={policy}>{children()}</MarkdownLink>;
      case "img": {
        if (policy.omitImages) return null;
        if (policy.automaticImages === false) return <span key={key}>{String(props.alt ?? "")}</span>;
        const width = size(props.width), height = size(props.height);
        return atomic(<ImageView src={String(props.src ?? "")} alt={String(props.alt ?? "")} local={policy.files} resources={policy.resources !== "none"}
          interactive={policy.interactive && !linked} {...(width && { width })} {...(height && { height })} />);
      }
      case "table": {
        const body = children();
        const table = policy.interactive ? <TableBlockView node={node} source={display.slice(node.position?.start.offset, node.position?.end.offset)} streaming={streaming}>{body}</TableBlockView>
          : <div className="md-table-wrap"><table>{body}</table></div>;
        return location ? <div key={key} {...location}>{table}</div> : <Fragment key={key}>{table}</Fragment>;
      }
      case "input": return policy.interactive
        ? <input key={key} type="checkbox" checked={Boolean(props.checked)} disabled />
        : <span key={key} className="md-task-marker" aria-hidden="true">{props.checked ? "✓" : ""}</span>;
      case "br": return <br key={key} />;
      case "hr": return <hr key={key} {...location} />;
      case "details":
        return policy.interactive ? <details key={key} open={props.open === true || undefined} {...location}>{children()}</details>
          : <div key={key}>{children()}</div>;
      default: {
        const elementTag = policy.flattenHeadings && /^h[1-6]$/.test(tag) ? policy.flattenHeadings : tag;
        return createElement(elementTag, {
          key, ...location,
          ...(Array.isArray(props.className) && { className: props.className.join(" ") }),
          ...(tag === "ol" && props.start !== undefined && { start: props.start }),
          ...(props.align && { style: { textAlign: props.align } }),
        }, children());
      }
    }
  };
  return <>{tree.children.map((node, index) => render(node, index, false))}</>;
});

export function UnifiedFootnotesSection({ policy, magic }: RenderOptions) {
  const { namespace, footnotes } = useContext(NoteContext);
  const { t } = useI18n();
  if (!footnotes.length || !policy.interactive) return null;
  return <section className="md-footnotes" data-footnotes="" aria-label={t("content.footnotes")}>
    <ol>{footnotes.map(note => <li key={note.id} id={namespace + "-fn-" + note.ordinal}>
      <HastRenderer tree={note.tree} policy={policy} magic={magic} blockKey={"note-" + note.ordinal} raw="" display="" start={0} streaming={false} />
      {note.references.map((reference, index) => <a key={reference} data-footnote-backref="" href={"#" + namespace + "-ref-" + reference}
        aria-label={t("content.backref", { number: note.ordinal, index: index + 1 })}>↩{index ? <sup>{index + 1}</sup> : null}</a>)}
    </li>)}</ol>
  </section>;
}
