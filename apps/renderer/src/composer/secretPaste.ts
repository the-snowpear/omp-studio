import type { RichTextPart } from "@omp-studio/studio-protocol";
import { fileToPromptImage } from "./ingest";
import { flattenRichText } from "./richTextAdapter";
import type { RichPaste } from "./richPaste";
import type { PromptImage } from "./types";

type DetectText = (text: string) => Promise<{ readonly detected: boolean; readonly richText: readonly RichTextPart[] }>;

/** Cold drafts load only the native pure scanner, without starting a Runtime. */
export async function pasteNeedsSecrets(text: string, rich: RichPaste | null, custom?: readonly RichTextPart[]): Promise<boolean> {
  const { hasPastedSecrets } = await import("@omp-vendor/secrets-detect");
  const containsSecret = (parts: readonly RichTextPart[]): boolean => parts.some(part => {
    if (typeof part === "string" || part.type === "md") return hasPastedSecrets(typeof part === "string" ? part : part.data);
    if (part.type === "secret") return true;
    return part.type === "paste" && containsSecret(flattenRichText(part.content));
  });
  if (custom) return containsSecret(custom);
  return hasPastedSecrets(text) || !!rich?.parts.some(part => hasPastedSecrets(part.kind === "text" ? part.text : part.alt));
}

/** Scan text in place so media and nested paste boundaries keep their order. */
export async function protectPasteText(parts: readonly RichTextPart[], detect: DetectText): Promise<RichTextPart[]> {
  const result: RichTextPart[] = [];
  for (const part of parts) {
    if (typeof part === "string" || part.type === "md") {
      const checked = await detect(typeof part === "string" ? part : part.data);
      result.push(...(checked.detected ? checked.richText : [part]));
    } else if (part.type === "paste") {
      result.push({ ...part, content: await protectPasteText(flattenRichText(part.content), detect) });
    } else result.push(part);
  }
  return result;
}

/** Decode only clipboard-backed slots; embedded images already carry their bytes. */
export async function richPasteContent(rich: RichPaste, files: readonly File[], current: () => boolean) {
  const parts: RichTextPart[] = [];
  const images: PromptImage[] = [];
  for (const part of rich.parts) {
    if (!current()) return undefined;
    if (part.kind === "text") {
      parts.push(part.text);
      continue;
    }
    const file = part.slot === undefined ? undefined : files[part.slot];
    const image = part.image ?? (file ? await fileToPromptImage(file).catch(() => undefined) : undefined);
    if (image) {
      images.push(image);
      parts.push({ type: "image", n: images.length });
    } else if (part.alt) parts.push(`[${part.alt}]`);
  }
  return { parts, images };
}
