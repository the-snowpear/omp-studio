import { clipboardRichText } from "./richTextAdapter";
import type { IconName } from "../icons";
import type { ComposerChip, ComposerChipKind, PromptImage } from "./types";
import { isImageMimeType } from "./types";

export function chipIconName(kind: ComposerChipKind): IconName {
  switch (kind) {
    case "secret": return "lock";
    case "video": return "play";
    case "audio": return "speaker";
    case "paste": return "file";
    case "session": return "message";
    case "browser": return "globe";
    case "github": return "link";
    case "git-commit": return "commit";
    case "dir":
      return "folder";
    case "image":
      return "image";
    case "skill":
      return "sparkles";
    case "model":
    case "agent":
      return "bot";
    case "mode":
      return "zap";
    default:
      return "file";
  }
}

export function isImageFile(file: File): boolean {
  if (isImageMimeType(file.type)) return true;
  return /\.(png|jpe?g|gif|webp|svg|svgz)$/iu.test(file.name);
}

export function isAudioFile(file: File): boolean {
  return /\.(mp3|wav|m4a|ogg|opus|flac|aac|aiff?|wma)$/iu.test(file.name);
}

export function isVideoFile(file: File): boolean {
  return file.type.startsWith("video/") || /\.(mp4|webm|mov|mkv|avi|m4v)$/iu.test(file.name);
}

function mimeFromFile(file: File): PromptImage["mimeType"] | null {
  if (isImageMimeType(file.type)) return file.type;
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".webp")) return "image/webp";
  // SVG 一律走 bytes + Runtime 栅格化，磁盘路径 @mention 的文本引用不受影响。
  if (lower.endsWith(".svg") || lower.endsWith(".svgz")) return "image/svg+xml";
  return null;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export interface FileReadOptions {
  readonly onProgress?: (percent: number) => void;
  readonly signal?: AbortSignal;
}

export function textToBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}

function readFileArrayBuffer(file: File, options?: FileReadOptions): Promise<ArrayBuffer> {
  if (options?.signal?.aborted) return Promise.reject(new DOMException("File read cancelled", "AbortError"));
  if (!options?.onProgress && !options?.signal) return file.arrayBuffer();
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    const onAbort = () => {
      try { reader.abort(); } catch {}
    };
    const cleanup = () => options.signal?.removeEventListener("abort", onAbort);
    options.signal?.addEventListener("abort", onAbort, { once: true });
    reader.onprogress = event => {
      if (event.lengthComputable && event.total > 0) {
        options.onProgress?.(Math.min(100, Math.round((event.loaded / event.total) * 100)));
      }
    };
    reader.onload = () => { cleanup(); options.onProgress?.(100); resolve(reader.result as ArrayBuffer); };
    reader.onerror = () => { cleanup(); reject(reader.error ?? new Error("File read failed")); };
    reader.onabort = () => { cleanup(); reject(new DOMException("File read cancelled", "AbortError")); };
    reader.readAsArrayBuffer(file);
  });
}

export async function fileToBase64(file: File, options?: FileReadOptions): Promise<string> {
  const buffer = await readFileArrayBuffer(file, options);
  return bytesToBase64(new Uint8Array(buffer));
}

export async function fileToPromptImage(
  file: File,
  progressOrOptions?: ((percent: number) => void) | FileReadOptions,
): Promise<PromptImage | null> {
  const mimeType = mimeFromFile(file);
  if (mimeType === null) return null;
  const options = typeof progressOrOptions === "function" ? { onProgress: progressOrOptions } : progressOrOptions;
  const buffer = await readFileArrayBuffer(file, options);
  return { type: "image", mimeType, data: bytesToBase64(new Uint8Array(buffer)) };
}

export function imagePreviewUrl(image: PromptImage): string {
  return `data:${image.mimeType};base64,${image.data}`;
}

export function chipPayload(chip: ComposerChip): string {
  return JSON.stringify({
    id: chip.id,
    kind: chip.kind,
    label: chip.label,
    ...(chip.secretAtom ? { secretAtom: { kind: "secret", id: chip.secretAtom.id, n: chip.secretAtom.n, ephemeral: chip.secretAtom.ephemeral, ref: chip.secretAtom.ref } } : {}),
    ...(chip.atom ? { atom: clipboardRichText(chip.atom)[0] } : {}),
    ...(chip.sessionRef ? { sessionRef: chip.sessionRef } : {}),
    ...(chip.reference ? { reference: chip.reference } : {}),
    ...(chip.sessionReference ? { sessionReference: chip.sessionReference } : {}),
    ...(chip.path === undefined ? {} : { path: chip.path }),
    ...(chip.name === undefined ? {} : { name: chip.name }),
    ...(chip.capability ? { capability: chip.capability } : {}),
  });
}

function isCapabilityActivation(value: unknown): value is NonNullable<ComposerChip["capability"]> {
  if (value === null || typeof value !== "object") return false;
  const kind = (value as { kind?: unknown }).kind;
  return kind === "browser" || kind === "computer" || kind === "integration" && typeof (value as { name?: unknown }).name === "string";
}

export function parseChipPayload(value: string): Omit<ComposerChip, "image"> | null {
  try {
    const parsed = JSON.parse(value) as Partial<ComposerChip>;
    if (typeof parsed.id !== "string" || typeof parsed.kind !== "string" || typeof parsed.label !== "string") {
      return null;
    }
    if (parsed.kind !== "secret" && parsed.kind !== "video" && parsed.kind !== "audio" && parsed.kind !== "paste" && parsed.kind !== "file" && parsed.kind !== "dir" && parsed.kind !== "image" && parsed.kind !== "skill" && parsed.kind !== "agent" && parsed.kind !== "model" && parsed.kind !== "mode" && parsed.kind !== "github" && parsed.kind !== "git-commit" && parsed.kind !== "browser" && parsed.kind !== "session") {
      return null;
    }
    return {
      id: parsed.id,
      kind: parsed.kind,
      label: parsed.label,
      ...(parsed.secretAtom ? { secretAtom: parsed.secretAtom } : {}),
      ...(parsed.atom ? { atom: parsed.atom } : {}),
      ...(parsed.sessionRef ? { sessionRef: parsed.sessionRef } : {}),
      ...((parsed.kind === "github" || parsed.kind === "git-commit" || parsed.kind === "browser") && parsed.reference ? { reference: parsed.reference } : {}),
      ...(parsed.kind === "session" && parsed.sessionReference ? { sessionReference: parsed.sessionReference } : {}),
      ...(typeof parsed.path === "string" ? { path: parsed.path } : {}),
      ...(typeof parsed.name === "string" ? { name: parsed.name } : {}),
      ...(isCapabilityActivation(parsed.capability) ? { capability: parsed.capability } : {}),
    };
  } catch {
    return null;
  }
}
