import { createReadStream } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { basename, extname, isAbsolute, resolve } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import type { ArtifactLibrary } from "@omp-studio/studio-host";
import type { ClipboardMediaPasteInput, ClipboardMediaPasteResult, ClipboardPasteEntry } from "./chrome-artifacts-shared.js";

const MAX_PASTE_FILES = 16;
const MAX_MEDIA_BYTES = 64 * 1024 * 1024;
const MAX_TEXT_FILE_BYTES = 256 * 1024;
const MAX_TEXT_CHARS = 20_000;

export const CLIPBOARD_MEDIA_MIME: Readonly<Record<string, { readonly kind: "image" | "video" | "audio"; readonly mimeType: string }>> = {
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

const TEXT_EXTENSIONS = new Set([".txt", ".md", ".markdown"]);

/** Parse Windows `CF_HDROP` (`DROPFILES` header + NUL-delimited path list). */
export function parseWin32DropFiles(buf: Buffer): string[] {
  if (buf.length < 22) return [];
  const offset = buf.readUInt32LE(0);
  const wide = buf.readUInt32LE(16) !== 0;
  if (offset < 20 || offset >= buf.length) return [];
  const raw = buf.subarray(offset).toString(wide ? "utf16le" : "utf8");
  const out: string[] = [];
  for (const part of raw.split("\0")) {
    if (!part) break;
    out.push(part);
  }
  return out;
}

/** Parse Windows single-file `FileNameW` UTF-16LE buffer. */
export function parseWin32FileNameW(buf: Buffer): string[] {
  if (!buf.length) return [];
  const first = buf.toString("utf16le").split("\0", 1)[0]?.trim();
  return first ? [first] : [];
}

function unescapeXml(value: string): string {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", "\"")
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

/** Parse macOS `NSFilenamesPboardType` XML plist string entries. */
export function parseMacFilenamesPlist(buf: Buffer): string[] {
  if (!buf.length) return [];
  const xml = buf.toString("utf8");
  const out: string[] = [];
  for (const match of xml.matchAll(/<string>([\s\S]*?)<\/string>/gu)) {
    const path = unescapeXml(match[1] ?? "").trim();
    if (path) out.push(path);
  }
  return out;
}

/** Parse `text/uri-list` or macOS `public.file-url` (`file://...` lines). */
export function parseFileUriList(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.replace(/\0+$/u, "").trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.toLowerCase().startsWith("file://")) continue;
    try {
      out.push(fileURLToPath(trimmed));
    } catch { /* ignore malformed URI */ }
  }
  return out;
}

export interface ClipboardImageBytes {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly name: string;
}

export interface ClipboardMediaSnapshot {
  readonly filePaths: readonly string[];
  readonly image?: ClipboardImageBytes | undefined;
}

export interface ClipboardItemLike {
  readonly types: readonly string[];
  getType(type: string): Promise<unknown>;
}

export interface ClipboardReaderLike {
  read(): Promise<readonly ClipboardItemLike[]>;
  has?(mimetype: string): Promise<boolean>;
}

const DIRECT_IMAGE_TYPES: readonly (readonly [mimeType: string, name: string])[] = [
  ["image/png", "clipboard-image.png"],
  ["image/webp", "clipboard-image.webp"],
  ["image/gif", "clipboard-image.gif"],
  ["image/jpeg", "clipboard-image.jpg"],
];

export function osClipboardFormat(name: string): string {
  return `electron application/osclipboard;format="${name}"`;
}

async function readClipboardTypeBytes(
  reader: ClipboardReaderLike,
  item: ClipboardItemLike,
  type: string,
): Promise<Buffer | undefined> {
  const listed = item.types.includes(type);
  if (!listed && (!reader.has || !(await reader.has(type).catch(() => false)))) return undefined;
  try {
    const payload = await item.getType(type);
    if (!payload || typeof payload !== "object" || typeof (payload as Blob).arrayBuffer !== "function") {
      return undefined;
    }
    const bytes = await (payload as Blob).arrayBuffer();
    return bytes.byteLength > 0 ? Buffer.from(bytes) : undefined;
  } catch {
    return undefined;
  }
}

/** Read copied OS file paths (or fallback clipboard bitmap) from Electron's async Clipboard API. */
export async function readClipboardMediaSnapshot(
  reader: ClipboardReaderLike,
  platform: NodeJS.Platform = process.platform,
  convertImageToPng?: (bytes: Buffer) => Uint8Array | undefined,
): Promise<ClipboardMediaSnapshot> {
  let items: readonly ClipboardItemLike[];
  try {
    items = await reader.read();
  } catch {
    return { filePaths: [] };
  }
  if (!items.length) return { filePaths: [] };

  const filePaths: string[] = [];
  for (const item of items) {
    const uriList = await readClipboardTypeBytes(reader, item, "text/uri-list");
    if (uriList) filePaths.push(...parseFileUriList(uriList.toString("utf8")));

    if (!filePaths.length) {
      if (platform === "win32") {
        const drop = await readClipboardTypeBytes(reader, item, osClipboardFormat("CF_HDROP"));
        if (drop) filePaths.push(...parseWin32DropFiles(drop));
        if (!filePaths.length) {
          const single = await readClipboardTypeBytes(reader, item, osClipboardFormat("FileNameW"));
          if (single) filePaths.push(...parseWin32FileNameW(single));
        }
      } else if (platform === "darwin") {
        const plist = await readClipboardTypeBytes(reader, item, osClipboardFormat("NSFilenamesPboardType"));
        if (plist) filePaths.push(...parseMacFilenamesPlist(plist));
        if (!filePaths.length) {
          const fileUrl = await readClipboardTypeBytes(reader, item, osClipboardFormat("public.file-url"));
          if (fileUrl) filePaths.push(...parseFileUriList(fileUrl.toString("utf8")));
        }
      } else {
        const rawUri = await readClipboardTypeBytes(reader, item, osClipboardFormat("text/uri-list"));
        if (rawUri) filePaths.push(...parseFileUriList(rawUri.toString("utf8")));
      }
    }
  }
  if (filePaths.length) return { filePaths };

  for (const item of items) {
    for (const [mimeType, name] of DIRECT_IMAGE_TYPES) {
      if (!item.types.includes(mimeType)) continue;
      const bytes = await readClipboardTypeBytes(reader, item, mimeType);
      if (bytes) {
        return {
          filePaths: [],
          image: { bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), mimeType, name },
        };
      }
    }
    if (convertImageToPng) {
      const otherImageType = item.types.find((type) => type.startsWith("image/"));
      if (otherImageType) {
        const raw = await readClipboardTypeBytes(reader, item, otherImageType);
        const png = raw ? convertImageToPng(raw) : undefined;
        if (png && png.byteLength > 0) {
          return { filePaths: [], image: { bytes: png, mimeType: "image/png", name: "clipboard-image.png" } };
        }
      }
    }
  }

  return { filePaths: [] };
}

function cleanScope(input: ClipboardMediaPasteInput): { workspaceId?: string; sessionId?: string } {
  const out: { workspaceId?: string; sessionId?: string } = {};
  for (const key of ["workspaceId", "sessionId"] as const) {
    const value = input[key];
    if (value !== undefined) {
      if (typeof value !== "string" || !value.trim() || value.length > 512 || /[\u0000-\u001f]/u.test(value)) {
        throw new Error("Invalid clipboard media scope");
      }
      out[key] = value;
    }
  }
  return out;
}

export async function ingestClipboardMedia(
  snapshot: ClipboardMediaSnapshot,
  library: ArtifactLibrary,
  rawInput: unknown,
): Promise<ClipboardMediaPasteResult> {
  if (rawInput !== undefined && (typeof rawInput !== "object" || rawInput === null || Array.isArray(rawInput))) {
    throw new Error("Invalid clipboard media input");
  }
  const input = (rawInput ?? {}) as ClipboardMediaPasteInput;
  if (Object.keys(input).some((k) => k !== "workspaceId" && k !== "sessionId" && k !== "filesOnly")) {
    throw new Error("Invalid clipboard media input");
  }
  if (input.filesOnly !== undefined && typeof input.filesOnly !== "boolean") {
    throw new Error("Invalid clipboard media input");
  }
  const scope = cleanScope(input);

  const items: ClipboardPasteEntry[] = [];
  let skippedOversize = 0;
  let skippedUnsupported = 0;

  if (snapshot.filePaths.length > 0) {
    const seen = new Set<string>();
    for (const rawPath of snapshot.filePaths) {
      if (items.length + skippedOversize + skippedUnsupported >= MAX_PASTE_FILES) break;
      if (!rawPath || rawPath.includes("\0") || rawPath.length > 4096 || !isAbsolute(rawPath)) {
        skippedUnsupported += 1;
        continue;
      }
      const filePath = resolve(rawPath);
      if (seen.has(filePath)) continue;
      seen.add(filePath);

      let info;
      try {
        info = await lstat(filePath);
      } catch {
        skippedUnsupported += 1;
        continue;
      }
      if (!info.isFile() || info.isSymbolicLink()) {
        skippedUnsupported += 1;
        continue;
      }

      const ext = extname(filePath).toLowerCase();
      const media = CLIPBOARD_MEDIA_MIME[ext];
      if (media) {
        if (info.size <= 0 || info.size > MAX_MEDIA_BYTES) {
          skippedOversize += 1;
          continue;
        }
        const artifact = await library.register(
          { kind: media.kind, name: basename(filePath), mimeType: media.mimeType, ...scope },
          createReadStream(filePath),
        );
        items.push({ kind: "artifact", artifact });
        continue;
      }

      if (TEXT_EXTENSIONS.has(ext)) {
        if (info.size > MAX_TEXT_FILE_BYTES) {
          skippedOversize += 1;
          continue;
        }
        const text = (await readFile(filePath, "utf8")).slice(0, MAX_TEXT_CHARS);
        if (text.trim()) items.push({ kind: "text", text, title: basename(filePath) });
        else skippedUnsupported += 1;
        continue;
      }

      skippedUnsupported += 1;
    }
    return { ok: true, items, skippedOversize, skippedUnsupported };
  }

  if (!input.filesOnly && snapshot.image && snapshot.image.bytes.byteLength > 0) {
    if (snapshot.image.bytes.byteLength > MAX_MEDIA_BYTES) {
      return { ok: true, items: [], skippedOversize: 1, skippedUnsupported: 0 };
    }
    const artifact = await library.register(
      { kind: "image", name: snapshot.image.name, mimeType: snapshot.image.mimeType, ...scope },
      Readable.from([snapshot.image.bytes]),
    );
    return { ok: true, items: [{ kind: "artifact", artifact }], skippedOversize: 0, skippedUnsupported: 0 };
  }

  return { ok: true, items: [], skippedOversize: 0, skippedUnsupported: 0 };
}
