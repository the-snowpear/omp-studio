import type { RichTextPart } from "@omp-studio/studio-protocol";
import { composerDocToRichText, richTextToComposerDoc } from "../composer/richTextAdapter";
import { copyRichMessage, writeRichClipboard } from "../composer/richPaste";
import { chipPayload } from "../composer/ingest";
import { GitHubReferencePreview } from "../composer/GitHubReferencePreview";
import { SessionReferenceDialog } from "../composer/SessionReferenceDialog";
import { useSessionReferences } from "../composer/SessionReferences";
import { sessionReferenceLabel, type SessionReference } from "../composer/sessionReference";
import { useI18n } from "../i18n";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { ImagePreview, type ImagePreviewSubject } from "../composer/ImagePreview";
import { chipIconName, imagePreviewUrl } from "../composer/ingest";
import { chipCopyToken, displayDocForUserMessage, docHasDisplayChips } from "../composer/serialize";
import type { ComposerChip, ComposerDoc, ComposerNode } from "../composer/types";
import { splitChipLabel } from "../composer/types";
import { Icon } from "../icons";
import { renderMagicKeywordText } from "../MagicKeywordText";
import { syncChipTruncation } from "../composer/editorDom";
import { MarkdownText } from "./markdown";
import { attachUserThumbs, thumbsFromDoc, type UserMessageThumb } from "./userMessageThumbs";
import "../composer/capabilityPills.css";

function ChipLabel({ label }: { label: string }) {
  const { stem, ext } = splitChipLabel(label);
  const inner = (
    <>
      <span className="cm-chip-stem">{stem}</span>
      {ext === "" ? null : <span className="cm-chip-ext">{ext}</span>}
    </>
  );
  return (
    <span className="cm-chip-label">
      <span className="cm-chip-sizer" aria-hidden="true">{inner}</span>
      <span className="cm-chip-clip">
        <span className="cm-chip-scroll">{inner}</span>
      </span>
    </span>
  );
}

function SessionUserCapsule({ chip, reference }: { chip: ComposerChip; reference: SessionReference }) {
  const { t, resolvedLanguage } = useI18n();
  const access = useSessionReferences();
  const [open, setOpen] = useState(false);
  const source = reference.source;
  const zh = resolvedLanguage === "zh";
  const label = (source && access?.previewTitle(source, zh)) || sessionReferenceLabel(reference, zh);
  const count = reference.messages.length;
  const note = [
    source && access?.crossEnvironment(source) ? access.environmentName(source.targetId) : "",
    count ? t("sessionReference.attached", { count }) : "",
  ].filter(Boolean).join(" · ");
  return <>
    <span className="cm-chip cm-chip-session is-static" title={reference.sessionId} data-chip={chipPayload(chip)}
      role="button" tabIndex={0} aria-label={[label, note].filter(Boolean).join(" · ")} onClick={() => setOpen(true)}
      onKeyDown={event => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        setOpen(true);
      }}>
      <Icon name="message" extra="sm" />
      <ChipLabel label={label} />
      {note ? <span className="session-chip-note" aria-hidden="true">{note}</span> : null}
    </span>
    {open ? <SessionReferenceDialog reference={reference} initialSources={reference.matches} nativeAvailable={chip.atom?.type === "mention"} onClose={() => setOpen(false)} /> : null}
  </>;
}

function UserCapsule({
  chip,
  onOpenImage,
}: {
  chip: ComposerChip;
  onOpenImage?: (subject: ImagePreviewSubject) => void;
}) {
  const [referenceOpen, setReferenceOpen] = useState(false);
  if (chip.sessionReference) return <SessionUserCapsule chip={chip} reference={chip.sessionReference} />;
  const clickable = chip.kind === "image" && chip.image !== undefined && onOpenImage !== undefined;
  return (<>
    <span
      className={`cm-chip cm-chip-${chip.kind}${chip.capability ? ` cm-chip-capability capability-${chip.capability.kind}` : ""} is-static`}
      title={chip.kind === "secret" ? undefined : chip.path ?? chip.name ?? chip.label}
      data-chip={chipPayload(chip)}
      {...(chip.reference ? { role: "button", tabIndex: 0,
        onClick: () => setReferenceOpen(true), onKeyDown: (event: KeyboardEvent<HTMLSpanElement>) => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setReferenceOpen(true); }
      } } : {})}
      {...(clickable
        ? {
            role: "button" as const,
            tabIndex: 0,
            onClick: () => {
              if (chip.image === undefined) return;
              onOpenImage({
                url: imagePreviewUrl(chip.image),
                label: chip.label,
                mimeType: chip.image.mimeType,
                data: chip.image.data,
              });
            },
            onKeyDown: (event: KeyboardEvent<HTMLSpanElement>) => {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              if (chip.image === undefined) return;
              onOpenImage({
                url: imagePreviewUrl(chip.image),
                label: chip.label,
                mimeType: chip.image.mimeType,
                data: chip.image.data,
              });
            },
          }
        : {})}
    >
      {chip.kind === "mode" ? null : <Icon name={chipIconName(chip.kind)} extra="sm" />}
      <ChipLabel label={chip.label} />
    </span>
    {referenceOpen && chip.reference ? <GitHubReferencePreview reference={chip.reference} onClose={() => setReferenceOpen(false)} /> : null}
    </>
  );
}

export type CopyRichMessage = (document: Document) => boolean;

function messageClipboardParts(doc: ComposerDoc) {
  return composerDocToRichText({ nodes: doc.nodes.map(node => {
    if (node.type !== "chip" || node.chip.kind !== "image" || node.chip.path) return node;
    // A sent thumbnail is not a new attachment. Keep the original atom/ordinal or just its [图N] marker.
    const { image: _thumbnail, ...chip } = node.chip;
    return chip.atom ? { type: "chip", chip } : { type: "text", value: chipCopyToken(chip) };
  }) });
}

/** RichUserText renders one span per node. Clip prose to the range, but keep touched capsules whole. */
function selectedMessageDoc(host: HTMLElement, range: Range, doc: ComposerDoc): ComposerDoc {
  const nodes = doc.nodes.flatMap<ComposerNode>((node, index) => {
    const span = host.children[index];
    if (!span || !range.intersectsNode(span)) return [];
    if (node.type === "chip") return [node];
    const slice = range.cloneRange();
    slice.selectNodeContents(span);
    if (span.contains(range.startContainer)) slice.setStart(range.startContainer, range.startOffset);
    if (span.contains(range.endContainer)) slice.setEnd(range.endContainer, range.endOffset);
    return [{ type: "text", value: slice.toString() }];
  });
  return { nodes };
}

function imageSubjectsFromDoc(doc: ComposerDoc, restoring: boolean): (ImagePreviewSubject | null)[] {
  const subjects: (ImagePreviewSubject | null)[] = [];
  for (const node of doc.nodes) {
    if (node.type !== "chip" || node.chip.kind !== "image") continue;
    if (!node.chip.image) {
      if (restoring) subjects.push(null);
      continue;
    }
    subjects.push({
      url: imagePreviewUrl(node.chip.image),
      label: node.chip.label,
      mimeType: node.chip.image.mimeType,
      data: node.chip.image.data,
    });
  }
  return subjects;
}

function RichUserText({
  doc,
  magicKeywords,
  bodyRef,
  onOpenImage,
}: {
  doc: ComposerDoc;
  magicKeywords: boolean;
  bodyRef: (node: HTMLDivElement | null) => void;
  onOpenImage: (subject: ImagePreviewSubject) => void;
}) {
  const nodes: ReactNode[] = [];
  doc.nodes.forEach((node, index) => {
    if (node.type === "text") {
      nodes.push(
        <span key={`t-${index}`}>
          {magicKeywords ? renderMagicKeywordText(node.value, true) : node.value}
        </span>,
      );
      return;
    }
    nodes.push(
      <UserCapsule
        key={node.chip.sessionReference ? `${index}:session:${node.chip.sessionReference.sessionId}` : node.chip.id}
        chip={node.chip}
        {...(node.chip.kind === "image" && node.chip.image !== undefined ? { onOpenImage } : {})}
      />,
    );
  });
  return <div ref={bodyRef} className="ev-body ev-user-rich">{nodes}</div>;
}

export function UserMessageBody({
  text,
  historical = false,
  doc,
  richText,
  sessionId,
  thumbs,
  restoringThumbs = false,
  magicKeywords,
  copyText,
  actions,
}: {
  text: string;
  historical?: boolean;
  doc?: ComposerDoc;
  richText?: readonly RichTextPart[];
  sessionId?: string;
  thumbs?: readonly UserMessageThumb[];
  restoringThumbs?: boolean;
  magicKeywords?: boolean;
  copyText?: string;
  actions?: ReactNode | ((copyRich: CopyRichMessage) => ReactNode);
}) {
  const { resolvedLanguage } = useI18n(), zh = resolvedLanguage === "zh";
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [preview, setPreview] = useState<ImagePreviewSubject | null>(null);
  const display = useMemo(() => {
    if (!richText) return attachUserThumbs(displayDocForUserMessage(text, doc, undefined, zh), thumbs ?? []);
    // Runtime owns the atoms and their refs, but never echoes the image bytes.
    const message = richTextToComposerDoc(richText, { ...(sessionId ? { sessionId } : {}), zh });
    const local = doc && thumbsFromDoc(doc);
    return attachUserThumbs(message, local?.length ? local : thumbs ?? []);
  }, [text, doc, richText, sessionId, thumbs, zh]);
  const chips = docHasDisplayChips(display);
  const copyRich: CopyRichMessage = owner => chips && copyRichMessage(owner, copyText ?? text, richText ?? messageClipboardParts(display), sessionId);
  // 每个 subject 都带一份等长的 data URL（`imagePreviewUrl` 是字符串拼接），
  // 不 memo 的话流式期间挂载中的每条用户消息每帧都要重新拼出几 MB 的字符串。
  const subjects = useMemo(() => imageSubjectsFromDoc(display, restoringThumbs), [display, restoringThumbs]);
  const paintKeywords = magicKeywords === true;

  useLayoutEffect(() => {
    if (bodyRef.current === null) return;
    syncChipTruncation(bodyRef.current);
  }, [display]);

  const onCopy = (event: ClipboardEvent<HTMLDivElement>): void => {
    const host = bodyRef.current;
    const selection = host?.ownerDocument.getSelection();
    if (!event.clipboardData || !host || !selection?.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (!host.contains(range.commonAncestorContainer)) return;
    const selected = selectedMessageDoc(host, range, display);
    if (!docHasDisplayChips(selected)) return;
    const plain = selected.nodes.map(node => node.type === "chip" ? chipCopyToken(node.chip) : node.value).join("");
    event.preventDefault();
    writeRichClipboard(event.clipboardData, messageClipboardParts(selected), sessionId, plain);
  };

  const body = chips ? (
    <RichUserText
      doc={display}
      magicKeywords={paintKeywords}
      bodyRef={(node) => {
        bodyRef.current = node;
      }}
      onOpenImage={setPreview}
    />
  ) : (
    <MarkdownText text={text} historical={historical} {...(paintKeywords ? { magicKeywords: true } : {})} />
  );

  const thumbsRow = subjects.length === 0 ? null : (
    <div className="ev-thumbs cm-thumbs" aria-label={zh ? "已附加的图片" : "Attached images"} aria-busy={restoringThumbs || undefined}>
      {subjects.map((thumb, index) => (
        <figure key={index} className="cm-thumb">
          {thumb === null ? (
            <span className="ev-thumb-placeholder" aria-hidden="true"><Icon name="image" /></span>
          ) : (
            <button
              type="button"
              className="cm-thumb-open"
              aria-label={zh ? `预览${thumb.label}` : `Preview ${thumb.label}`}
              onClick={() => setPreview(thumb)}
            >
              <img src={thumb.url} alt="" loading="lazy" decoding="async" />
            </button>
          )}
        </figure>
      ))}
    </div>
  );

  const previewLayer = preview === null ? null : (
    <ImagePreview image={preview} onClose={() => setPreview(null)} />
  );

  if (!chips && actions === undefined && (copyText === undefined || copyText.length === 0) && thumbsRow === null) {
    return (
      <>
        {body}
        {previewLayer}
      </>
    );
  }
  return (
    <div className="ev-copy-host" onCopy={onCopy}>
      {thumbsRow}
      {body}
      {typeof actions === "function" ? actions(copyRich) : actions}
      {previewLayer}
    </div>
  );
}
