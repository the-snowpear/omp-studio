import type { XYPosition } from "@xyflow/react";
import type { CanvasAssetKind, CanvasNode, CanvasNodeKind } from "@omp-studio/studio-protocol";

export const CANVAS_CLIPBOARD_MIME = "application/x-omp-canvas-nodes";
export const MAX_PASTE_MEDIA_BYTES = 64 * 1024 * 1024;
export const MAX_PASTE_TEXT_FILE_BYTES = 256 * 1024;
export const MAX_PASTE_TEXT_CHARS = 20_000;
export const LONG_TEXT_THRESHOLD = 200;
export const LONG_TEXT_WIDTH = 340;

const EXT_MEDIA_MIME: Readonly<Record<string, { readonly kind: CanvasAssetKind; readonly mimeType: string }>> = {
  ".png": { kind: "image", mimeType: "image/png" },
  ".jpg": { kind: "image", mimeType: "image/jpeg" },
  ".jpeg": { kind: "image", mimeType: "image/jpeg" },
  ".webp": { kind: "image", mimeType: "image/webp" },
  ".gif": { kind: "image", mimeType: "image/gif" },
  ".svg": { kind: "image", mimeType: "image/svg+xml" },
  ".bmp": { kind: "image", mimeType: "image/bmp" },
  ".avif": { kind: "image", mimeType: "image/avif" },
  ".mp4": { kind: "video", mimeType: "video/mp4" },
  ".webm": { kind: "video", mimeType: "video/webm" },
  ".mov": { kind: "video", mimeType: "video/quicktime" },
  ".m4v": { kind: "video", mimeType: "video/mp4" },
  ".ogv": { kind: "video", mimeType: "video/ogg" },
  ".mp3": { kind: "audio", mimeType: "audio/mpeg" },
  ".wav": { kind: "audio", mimeType: "audio/wav" },
  ".ogg": { kind: "audio", mimeType: "audio/ogg" },
  ".opus": { kind: "audio", mimeType: "audio/opus" },
  ".flac": { kind: "audio", mimeType: "audio/flac" },
  ".m4a": { kind: "audio", mimeType: "audio/mp4" },
};

const TEXT_FILE_EXTS = new Set([".txt", ".md", ".markdown"]);

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot).toLowerCase() : "";
}

export type ClassifiedFile =
  | { readonly category: "media"; readonly kind: CanvasAssetKind; readonly file: File }
  | { readonly category: "text"; readonly file: File }
  | { readonly category: "oversize" }
  | { readonly category: "unsupported" };

/** Classify a pasted or dropped File, inferring MIME from extension when the OS omits it. */
export function classifyPastedFile(file: File): ClassifiedFile {
  const baseMime = (file.type || "").split(";")[0]?.trim().toLowerCase() ?? "";
  const ext = extensionOf(file.name);
  const byExt = EXT_MEDIA_MIME[ext];

  let mediaKind: CanvasAssetKind | undefined;
  let mimeType = baseMime;
  if (baseMime.startsWith("image/")) mediaKind = "image";
  else if (baseMime.startsWith("video/")) mediaKind = "video";
  else if (baseMime.startsWith("audio/")) mediaKind = "audio";
  else if (byExt) {
    mediaKind = byExt.kind;
    mimeType = byExt.mimeType;
  }

  if (mediaKind) {
    if (file.size <= 0 || file.size > MAX_PASTE_MEDIA_BYTES) return { category: "oversize" };
    const defaultExt = mimeType.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || (mediaKind === "video" ? "mp4" : mediaKind === "audio" ? "wav" : "png");
    const safeName = file.name?.trim() || `clipboard-${mediaKind}.${defaultExt}`;
    const normalized = file.type === mimeType && file.name === safeName
      ? file
      : new File([file], safeName, { type: mimeType });
    return { category: "media", kind: mediaKind, file: normalized };
  }

  if (baseMime === "text/plain" || baseMime === "text/markdown" || TEXT_FILE_EXTS.has(ext)) {
    if (file.size > MAX_PASTE_TEXT_FILE_BYTES) return { category: "oversize" };
    return { category: "text", file };
  }

  return { category: "unsupported" };
}

/** Collect unique Files from both `DataTransfer.files` and `DataTransfer.items`. */
export function extractClipboardFiles(data: DataTransfer | null | undefined): File[] {
  if (!data) return [];
  const out: File[] = [];
  const seen = new Set<string>();
  const add = (file: File | null | undefined) => {
    if (!file) return;
    const key = `${file.name}|${file.size}|${file.type}|${file.lastModified}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(file);
  };
  for (const file of Array.from(data.files ?? [])) add(file);
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind === "file") add(item.getAsFile());
  }
  return out;
}

export type PasteScope =
  | { readonly kind: "ignore" }
  | { readonly kind: "editable"; readonly nodeId?: string }
  | { readonly kind: "canvas" };

/** Determine whether a copy/paste event belongs to the canvas, an inline card editor, or another surface. */
export function pasteScopeForTarget(target: EventTarget | null, editorRoot: HTMLElement | null): PasteScope {
  if (!editorRoot) return { kind: "ignore" };
  // Never hijack paste while any modal dialog is open.
  if (document.querySelector("dialog[open]")) return { kind: "ignore" };
  const el = target instanceof HTMLElement ? target : null;
  if (!el) return { kind: "canvas" };
  if (el.closest("dialog,.cnv-palette,.cnv-ctx,.cnv-drawer")) return { kind: "ignore" };

  const editable = el.closest("input,textarea,select,[contenteditable=true],[role=combobox]");
  if (editable) {
    if (!editorRoot.contains(editable)) return { kind: "ignore" };
    const nodeEl = editable.closest<HTMLElement>(".react-flow__node[data-id]");
    const nodeId = nodeEl?.getAttribute("data-id") ?? undefined;
    return { kind: "editable", ...(nodeId ? { nodeId } : {}) };
  }

  // Allow paste when focus is inside the canvas editor or on document.body while the canvas is active.
  if (editorRoot.contains(el) || el === document.body || el === document.documentElement) {
    return { kind: "canvas" };
  }
  return { kind: "ignore" };
}

export type PastedCardDraft =
  | {
      readonly kind: CanvasAssetKind;
      readonly artifactId: string;
      readonly name: string;
      readonly mimeType: string;
    }
  | {
      readonly kind: "text";
      readonly text: string;
      readonly title?: string;
    };

/** Arrange one or more newly pasted cards in a neat grid starting at `origin`. */
export function buildPastedNodes(
  drafts: readonly PastedCardDraft[],
  origin: XYPosition,
  findStart: (point: XYPosition, kind: CanvasNodeKind) => XYPosition,
): CanvasNode[] {
  if (!drafts.length) return [];
  const start = findStart(origin, drafts[0]!.kind);
  const cols = Math.min(3, drafts.length);
  const colStep = 312;
  const rowStep = 328;

  return drafts.map((draft, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = Math.round((start.x + col * colStep) / 16) * 16;
    const y = Math.round((start.y + row * rowStep) / 16) * 16;
    if (draft.kind === "text") {
      const text = draft.text.slice(0, MAX_PASTE_TEXT_CHARS);
      const w = text.length > LONG_TEXT_THRESHOLD ? LONG_TEXT_WIDTH : undefined;
      return {
        id: crypto.randomUUID(),
        kind: "text",
        x,
        y,
        ...(w !== undefined ? { w } : {}),
        ...(draft.title ? { title: draft.title.slice(0, 200) } : {}),
        text,
      };
    }
    return {
      id: crypto.randomUUID(),
      kind: draft.kind,
      x,
      y,
      artifactId: draft.artifactId,
      name: draft.name,
      mimeType: draft.mimeType,
    };
  });
}
