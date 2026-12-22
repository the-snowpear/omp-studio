import type { ConversationAtomReferences, RichTextPart } from "@omp-studio/studio-protocol";
import { memo, useContext, useId, useLayoutEffect, useMemo, useRef, type ClipboardEvent, type ReactNode, type Ref } from "react";
import { PreviewSurface } from "../preview/PreviewContext";
import { useStreamingInk } from "../conversation/streamingInk";
import { AtomContext, MessagePreset, NoteContext, type AtomBindings } from "./ContentContext";
import { HastRenderer, UnifiedFootnotesSection } from "./hastRenderer";
import { TruncatedBlockBar } from "./blocks/TruncatedBlockBar";
import { isOpenCode, parseDocument, type ParsedDocument } from "./blockParser";
import { contentPolicies, type ContentPreset } from "./policy";
import { selectedTex } from "./sourceMap";
import "./content.css";

export interface ContentProps extends AtomBindings {
  text: string;
  preset?: ContentPreset;
  streaming?: boolean;
  truncated?: boolean;
  mark?: ReactNode;
  magicKeywords?: boolean;
  sourceOffset?: number | undefined;
  staticPreview?: boolean;
  historical?: boolean;
  atomReferences?: ConversationAtomReferences;
  richText?: readonly RichTextPart[];
  bodyRef?: Ref<HTMLDivElement>;
  wrapBody?: (body: ReactNode) => ReactNode;
  inline?: boolean;
}

function copyTex(event: ClipboardEvent<HTMLElement>) {
  const selection = event.currentTarget.ownerDocument.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed || !event.clipboardData) return;
  const range = selection.getRangeAt(0);
  if (!event.currentTarget.contains(range.commonAncestorContainer)) return;
  const value = selectedTex(range);
  if (value !== undefined) { event.preventDefault(); event.clipboardData.setData("text/plain", value); }
}

export const ContentView = memo(function ContentView({
  text, preset = "main-conversation", streaming = false, historical = false, truncated, mark, magicKeywords, sourceOffset,
  staticPreview, atomReferences, sessionId, map, capsule, bodyRef, wrapBody, inline,
}: ContentProps) {
  const parent = useContext(MessagePreset);
  const effective = staticPreview || parent === "static-preview" ? "static-preview" : preset;
  const policy = contentPolicies[effective];
  const live = streaming && policy.interactive;
  const magic = policy.magic && (magicKeywords ?? true);
  const offset = sourceOffset ?? (policy.sourceOffsets ? 0 : undefined);
  const previous = useRef<ParsedDocument | undefined>(undefined);
  const document = useMemo(() => parseDocument(text, live, policy.repairOrphanFences, previous.current, historical), [text, live, policy.repairOrphanFences, historical]);
  useLayoutEffect(() => { previous.current = document; }, [document]);
  const namespace = useId();
  const notes = useMemo(() => ({ namespace, footnotes: document.footnotes }), [namespace, document.footnotes]);
  const bindings = useMemo(() => ({ sessionId, references: atomReferences, map, capsule }), [sessionId, atomReferences, map, capsule]);
  const ink = useRef<HTMLDivElement>(null);
  useStreamingInk(ink, live, text);

  const contents = <>
    {document.blocks.map(entry => {
      const { block, tree, display } = entry;
      return <HastRenderer key={block.key} blockKey={block.key} tree={tree} start={block.sourceStart}
        raw={block.source} display={display} streaming={entry.live && (block.kind !== "code" || isOpenCode(entry))}
        policy={policy} magic={magic} sourceOffset={offset} map={map} inline={inline} />;
    })}
    <UnifiedFootnotesSection policy={policy} magic={magic} />
  </>;
  const body = <div ref={ink} className={live ? "convo-md is-streaming" : "convo-md"}>{contents}</div>;
  const view = <AtomContext.Provider value={bindings}><NoteContext.Provider value={notes}>
    {inline ? <span className="md-inline" onCopy={copyTex}>{contents}</span> :
      <div className={map ? "ev-body ev-user-rich" : "ev-body"} ref={bodyRef} onCopy={copyTex} data-content-preset={effective}>
        {wrapBody ? wrapBody(body) : body}
        {truncated && policy.interactive && <TruncatedBlockBar truncated mark={mark} />}
      </div>}
  </NoteContext.Provider></AtomContext.Provider>;
  return effective === "demo-preview" ? <PreviewSurface preview>{view}</PreviewSurface> : view;
});
