import type { RichTextPart } from "@omp-studio/studio-protocol";
import { richTextToPlainCopy } from "../composer/richText";
import { richTextToComposerDoc } from "../composer/richTextAdapter";
import { copyRichMessage, writeRichClipboard } from "../composer/richPaste";
import { chipPayload } from "../composer/ingest";
import { GitHubReferencePreview } from "../composer/GitHubReferencePreview";
import { SessionReferenceDialog } from "../composer/SessionReferenceDialog";
import { useSessionReferences } from "../composer/SessionReferences";
import { sessionReferenceLabel, type SessionReference } from "../composer/sessionReference";
import { useI18n } from "../i18n";
import {
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { MediaCapsule } from "../media/AttachmentPlayer";
import { PasteChipPreview } from "../composer/PasteChipPreview";
import { ImagePreview, type ImagePreviewSubject } from "../composer/ImagePreview";
import { chipIconName, imagePreviewUrl } from "../composer/ingest";
import { composerDocToRichText, chipCopyToken, displayDocForUserMessage, docHasDisplayChips, serializeDoc } from "../composer/serialize";
import type { ComposerChip, ComposerDoc } from "../composer/types";
import { splitChipLabel } from "../composer/types";
import { Icon } from "../icons";
import { syncChipTruncation } from "../composer/editorDom";
import { ContentView } from "./ContentView";
import { MessagePreset } from "./ContentContext";
import { composerSource, selectedMessageDoc } from "./sourceMap";
import { attachUserThumbs, thumbsFromDoc, type UserMessageThumb } from "../conversation/userMessageThumbs";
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
  if (chip.atom?.type === "audio" || chip.atom?.type === "video") return <MediaCapsule atom={chip.atom} payload={chipPayload(chip)} />;
  if (chip.sessionReference) return <SessionUserCapsule chip={chip} reference={chip.sessionReference} />;
  const clickable = chip.kind === "image" && chip.image !== undefined && onOpenImage !== undefined;
  return (<>
    <span
      className={`cm-chip cm-chip-${chip.kind}${chip.capability ? ` cm-chip-capability capability-${chip.capability.kind}` : ""} is-static`}
      title={chip.kind === "secret" ? undefined : chip.path ?? chip.name ?? chip.label}
      data-chip={chipPayload(chip)}
      {...(chip.reference || chip.atom?.type === "paste" ? { role: "button", tabIndex: 0,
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
    {referenceOpen && chip.atom?.type === "paste" && <PasteChipPreview label={chip.label} atom={chip.atom} onClose={() => setReferenceOpen(false)} />}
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

export interface UserContentViewProps {
  text?: string;
  historical?: boolean;
  doc?: ComposerDoc;
  richText?: readonly RichTextPart[];
  sessionId?: string;
  thumbs?: readonly UserMessageThumb[];
  restoringThumbs?: boolean;
  magicKeywords?: boolean;
  copyText?: string;
  status?: ReactNode;
  cancelAction?: ReactNode;
  wrapBody?: (body: ReactNode) => ReactNode;
  actions?: ReactNode | ((copyRich: CopyRichMessage) => ReactNode);
}

export function UserContentView({
  text: supplied, historical = false, doc, richText, sessionId, thumbs, restoringThumbs = false,
  magicKeywords = true, copyText, status, cancelAction, actions, wrapBody,
}: UserContentViewProps) {
  const staticPreview = useContext(MessagePreset) === "static-preview";
  const text = useMemo(() => supplied ?? (doc ? serializeDoc(doc).text : richText ? richTextToPlainCopy(richText) : ""), [supplied, doc, richText]);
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
  const map = useMemo(() => chips ? composerSource(display) : undefined, [chips, display]);
  const capsule = useCallback((chip: ComposerChip) => <UserCapsule chip={chip} onOpenImage={setPreview} />, []);

  useLayoutEffect(() => {
    if (bodyRef.current === null) return;
    syncChipTruncation(bodyRef.current);
  }, [display]);

  const onCopy = (event: ClipboardEvent<HTMLDivElement>): void => {
    const host = bodyRef.current;
    const selection = host?.ownerDocument.getSelection();
    if (!event.clipboardData || !map || !host || !selection?.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (!host.contains(range.commonAncestorContainer)) return;
    const selected = selectedMessageDoc(host, range, map);
    if (!docHasDisplayChips(selected)) return;
    const plain = selected.nodes.map(node => node.type === "chip" ? chipCopyToken(node.chip) : node.value).join("");
    event.preventDefault();
    writeRichClipboard(event.clipboardData, messageClipboardParts(selected), sessionId, plain);
  };

  if (staticPreview) return <ContentView preset="static-preview" text={text} />;

  const body = <ContentView text={map?.source ?? text} preset="user-message" historical={historical}
    {...(wrapBody && { wrapBody })} magicKeywords={magicKeywords} bodyRef={bodyRef} map={map} capsule={capsule} sessionId={sessionId} />;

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

  return (
    <div className="ev-copy-host" onCopy={onCopy}>
      {thumbsRow}
      {body}
      {status != null || cancelAction != null ? <div className="user-message-status">
        {status != null && <span role="status">{status}</span>}{cancelAction}
      </div> : null}
      {typeof actions === "function" ? actions(copyRich) : actions}
      {previewLayer}
    </div>
  );
}
