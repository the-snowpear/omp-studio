import type { RichText, RichTextAtom, RichTextPart, SecretAtom } from "@omp-studio/studio-protocol";
import type { PromptTextInput } from "@omp-studio/client-contract";
import { magicKeywordPrefix, type MagicKeyword } from "../composerMode";
import { defaultImageChipLabel, normalizeDoc, parseFramedReferences, serializeChip, snapshotFromDoc } from "./serialize";
import { sessionChipFromMention, sessionChipWire } from "./sessionReference";
import { fileLabel, newChipId, type ComposerChip, type ComposerDoc, type ComposerNode, type ComposerSnapshot, type PromptImage } from "./types";

export const RICH_TEXT_CLIPBOARD_TYPE = "application/x-omp-richtext";

export function flattenRichText(rich: RichText): RichTextPart[] {
  return Array.isArray(rich) ? rich.flatMap(part => flattenRichText(part)) : [rich as RichTextPart];
}

export function localizedAtomChipLabel(chip: ComposerChip, zh: boolean): string {
  if (chip.kind === "secret" && chip.secretAtom?.ephemeral) return zh ? "临时秘密" : "Session secret";
  if (chip.kind === "paste" && chip.atom?.type === "paste") return `${zh ? "粘贴" : "Paste"}${chip.atom.n}`;
  if (chip.atom?.type === "audio") return `${zh ? "音频" : "Audio"}${chip.atom.n}`;
  if (chip.kind === "video" && chip.atom?.type === "video") return `${zh ? "视频" : "Video"}${chip.atom.n}`;
  return chip.label;
}

function secretFields(atom: { id: string; n?: number; ephemeral?: boolean; ref?: string }) {
  return { id: atom.id, ...(atom.n === undefined ? {} : { n: atom.n }), ...(atom.ephemeral === undefined ? {} : { ephemeral: atom.ephemeral }), ...(atom.ref === undefined ? {} : { ref: atom.ref }) };
}

export function secretChip(atom: SecretAtom, sessionId?: string, zh = true): ComposerChip {
  return { id: newChipId(), kind: "secret", label: atom.ephemeral ? (zh ? "临时秘密" : "Session secret") : `@s:${atom.id}`,
    secretAtom: { kind: "secret", ...secretFields(atom) },
    ...(sessionId ? { sessionRef: { sessionId, ...(atom.ref === undefined ? {} : { ref: atom.ref }) } } : {}) };
}

export function composerDocToRichText(doc: ComposerDoc): readonly RichTextPart[] {
  let image = 0, video = 0, audio = 0, paste = 0;
  return doc.nodes.flatMap((node): RichTextPart[] => {
    if (node.type === "text") return [node.value];
    const chip = node.chip;
    if (chip.kind === "mode") return [];
    const sessionWire = sessionChipWire(chip);
    if (sessionWire) return [sessionWire.kind === "native" ? sessionWire.atom : sessionWire.text];
    if (chip.kind === "secret" && chip.secretAtom) {
      return [{ type: "secret", ...secretFields(chip.secretAtom) }];
    }
    if (chip.kind === "image" && chip.image && !chip.path) {
      image++;
      const atom = chip.atom?.type === "image" ? chip.atom : undefined;
      return [{ type: "image", n: image, ...(atom?.ref === undefined ? {} : { ref: atom.ref }), ...(atom?.dims ? { dims: atom.dims } : {}) }];
    }
    if (chip.atom) {
      if (chip.atom.type === "audio") return [{ ...chip.atom, n: ++audio }];
      if (chip.atom.type === "video") {
        return [{ ...chip.atom, n: ++video, ...(chip.path && !chip.atom.link ? { link: chip.path } : {}) }];
      }
      if (chip.atom.type === "paste") {
        return [{ ...chip.atom, n: ++paste }];
      }
      return [chip.atom];
    }
    if (chip.kind === "audio" && chip.path) return [{type: "audio", n: ++audio, link: chip.path}];
    if (chip.kind === "video") return [{ type: "video", n: ++video, ...(chip.path ? { link: chip.path } : {}) }];
    if (chip.kind === "paste") return [{ type: "paste", n: ++paste, content: [], wrapped: true }];
    if (chip.kind === "model") return [{ type: "model", selector: chip.name ?? chip.label, name: chip.label }];
    if (chip.kind === "skill") return [{ type: "skill", name: chip.name ?? chip.label, ...(chip.path ? { path: chip.path } : {}) }];
    // Existing Studio references retain their stable serialized representation.
    return [serializeChip(chip)];
  });
}

export function richTextToComposerDoc(
  rich: RichText,
  options: { sessionId?: string; images?: readonly PromptImage[]; zh?: boolean; parseReferences?: boolean } = {},
): ComposerDoc {
  const { sessionId, images, zh = true, parseReferences = true } = options;
  return normalizeDoc({ nodes: flattenRichText(rich).flatMap((part): ComposerNode[] => {
    if (typeof part === "string") return parseReferences ? parseFramedReferences(part, zh) : (part.length > 0 ? [{ type: "text", value: part }] : []);
    if (part.type === "md") return [{ type: "text", value: part.data }];
    if (part.type === "secret") return [{ type: "chip", chip: secretChip({ kind: "secret", ...part }, sessionId, zh) }];
    let chip: ComposerChip;
    const sessionRef = sessionId ? { sessionId, ...("ref" in part && part.ref !== undefined ? { ref: part.ref } : {}) } : undefined;
    switch (part.type) {
      case "audio":
        chip = { id: newChipId(), kind: "audio", label: `${zh ? "音频" : "Audio"}${part.n}`,
          atom: part, ...(sessionRef ? { sessionRef } : {}), ...(part.link ? { path: part.link } : {}) };
        break;
      case "image": case "video": {
        // Native rewind can return both a source link and the image it originally carried.
        // Keep the bytes authoritative even when the old session's local path is unavailable.
        const image = part.type === "image" ? images?.[part.n - 1] : undefined;
        chip = { id: newChipId(), kind: part.type, label: part.type === "image" ? defaultImageChipLabel(part.n, zh) : `${zh ? "视频" : "Video"}${part.n}`,
          atom: part, ...(sessionRef && { sessionRef }), ...(image ? { image } : part.link ? { path: part.link } : {}) };
        break;
      }
      case "paste": chip = { id: newChipId(), kind: "paste", label: `${zh ? "粘贴" : "Paste"}${part.n}`, atom: part, ...(sessionRef ? { sessionRef } : {}) }; break;
      case "model": chip = { id: newChipId(), kind: "model", label: part.name, name: part.selector, atom: part, ...(sessionRef ? { sessionRef } : {}) }; break;
      case "skill": chip = { id: newChipId(), kind: "skill", label: part.name, name: part.name, ...(part.path ? { path: part.path } : {}), atom: part }; break;
      case "mention":
        if (part.url.startsWith("session://")) {
          const session = sessionChipFromMention(part, zh);
          if (session) return [{ type: "chip", chip: session }];
          if (part.category === "chat") return [{ type: "text", value: part.url }];
        }
        chip = { id: newChipId(), kind: part.category === "folder" ? "dir" : part.category === "agent" || part.url.startsWith("agent://") ? "agent" : "file", label: part.label || fileLabel(part.url), path: part.url, atom: part,
          // `@int:<name>` is an integration switch; replayed messages keep its pill look.
          ...(part.category === "int" ? { capability: { kind: "integration" as const, name: part.label || part.url } } : {}) };
        break;
    }
    return [{ type: "chip", chip }];
  }) });
}

/** The send path must use this rather than picking just text/images from a draft. */
export function promptInputFromSnapshot(snapshot: ComposerSnapshot, keyword: MagicKeyword | null = null): PromptTextInput {
  const text = snapshot.text.trim();
  const prefix = magicKeywordPrefix(text, keyword);
  const parts = snapshot.richText ?? composerDocToRichText(snapshot.doc);
  return { text: prefix + text, richText: prefix ? [prefix, ...parts] : parts, ...(snapshot.images.length ? { images: [...snapshot.images] } : {}) };
}

export function snapshotFromRichText(rich: RichText, options: Parameters<typeof richTextToComposerDoc>[1] = {}): ComposerSnapshot {
  return snapshotFromDoc(richTextToComposerDoc(rich, options));
}

function plainAtom(atom: RichTextAtom): string {
  switch (atom.type) {
    case "secret": return atom.ephemeral ? "" : atom.id ? `@s:${atom.id}` : "";
    case "image": return `[图${atom.n}]`;
    case "audio": return `$$AUD${atom.ref ?? atom.n}$$`;
    case "video": return `$$VID${atom.ref ?? atom.n}$$`;
    case "paste": return richTextToPlainCopy(atom.content);
    case "model": return `^${atom.selector}`;
    case "skill": return `/skill:${atom.name}`;
    case "mention": return atom.url;
  }
}
export function richTextToPlainCopy(rich: RichText): string {
  return flattenRichText(rich).map(part => typeof part === "string" ? part : part.type === "md" ? part.data : plainAtom(part)).join("");
}

/** Human-readable preview for collapsed paste chips; ephemeral secrets never expose values. */
export function pastePreviewText(rich: RichText, zh: boolean): string {
  return flattenRichText(rich).map(part => {
    if (typeof part === "string") return part;
    if (part.type === "md") return part.data;
    if (part.type === "secret") return part.ephemeral ? (zh ? "[受保护的秘密]" : "[Protected secret]") : `@s:${part.id}`;
    return plainAtom(part);
  }).join("");
}

export function richTextHasSecret(rich: RichText): boolean {
  return flattenRichText(rich).some(part => {
    if (typeof part === "string" || part.type === "md") return false;
    if (part.type === "secret") return true;
    return part.type === "paste" && richTextHasSecret(part.content);
  });
}

/** Project clipboard atoms field-by-field, never stringify arbitrary chip objects. */
export function clipboardRichText(rich: RichText): readonly RichTextPart[] {
  return flattenRichText(rich).map(part => {
    if (typeof part === "string") return part;
    switch (part.type) {
      case "secret": return { type: "secret", ...secretFields(part) };
      case "paste": return { type: "paste", n: part.n, ...(part.ref === undefined ? {} : { ref: part.ref }), ...(part.wrapped === undefined ? {} : { wrapped: part.wrapped }), content: clipboardRichText(part.content) };
      case "audio": return { type: "audio", n: part.n, ...(part.ref === undefined ? {} : { ref: part.ref }),
        ...(part.duration === undefined ? {} : { duration: part.duration }), ...(part.waveform ? { waveform: part.waveform } : {}),
        ...(part.link ? { link: part.link } : {}) };
      case "image": case "video": return { type: part.type, n: part.n, ...(part.ref === undefined ? {} : { ref: part.ref }), ...(part.dims ? { dims: part.dims } : {}), ...(part.link ? { link: part.link } : {}) };
      case "model": return { type: "model", selector: part.selector, name: part.name, ...(part.agent ? { agent: part.agent } : {}) };
      case "skill": return { type: "skill", name: part.name, ...(part.path ? { path: part.path } : {}) };
      case "mention": return { type: "mention", url: part.url, category: part.category, label: part.label, ...(part.fallbackLabel ? { fallbackLabel: part.fallbackLabel } : {}), ...(part.agent ? { agent: part.agent } : {}) };
      case "md": return { type: "md", data: part.data };
    }
  });
}
