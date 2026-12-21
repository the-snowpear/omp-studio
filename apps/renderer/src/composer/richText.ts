import type { RichText, RichTextAtom, RichTextPart } from "@omp-studio/studio-protocol";
import type { ComposerChip } from "./types";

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

export function secretFields(atom: { id: string; n?: number; ephemeral?: boolean; ref?: string }) {
  return { id: atom.id, ...(atom.n === undefined ? {} : { n: atom.n }), ...(atom.ephemeral === undefined ? {} : { ephemeral: atom.ephemeral }), ...(atom.ref === undefined ? {} : { ref: atom.ref }) };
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
