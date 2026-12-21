import type { RichText, SecretAtom } from "@omp-studio/studio-protocol";
import type { PromptTextInput } from "@omp-studio/client-contract";
import { magicKeywordPrefix, type MagicKeyword } from "../composerMode";
import { flattenRichText, secretFields } from "./richText";
import { composerDocToRichText, defaultImageChipLabel, normalizeDoc, parseFramedReferences, snapshotFromDoc } from "./serialize";
import { sessionChipFromMention } from "./sessionReference";
import { fileLabel, newChipId, type ComposerChip, type ComposerDoc, type ComposerNode, type ComposerSnapshot, type PromptImage } from "./types";

export function secretChip(atom: SecretAtom, sessionId?: string, zh = true): ComposerChip {
  return { id: newChipId(), kind: "secret", label: atom.ephemeral ? (zh ? "临时秘密" : "Session secret") : `@s:${atom.id}`,
    secretAtom: { kind: "secret", ...secretFields(atom) },
    ...(sessionId ? { sessionRef: { sessionId, ...(atom.ref === undefined ? {} : { ref: atom.ref }) } } : {}) };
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
