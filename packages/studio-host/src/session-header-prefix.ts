import { open } from "node:fs/promises";
import { readGunzipPrefix } from "./gzip-file.js";

export const SESSION_HEADER_PREFIX_BYTES = 64 * 1024;
// A custom Chat prompt is capped at 32 KiB, but each byte of a control
// character can take six bytes in JSON. Only extend a truncated session header.
export const MAX_SESSION_HEADER_BYTES = 256 * 1024;

function needsLongHeader(prefix: Buffer, maxBytes: number): boolean {
  if (prefix.length < SESSION_HEADER_PREFIX_BYTES || prefix.length >= maxBytes) return false;
  // Current transcripts put a fixed-width title slot before the session header.
  // Older transcripts can start directly with the header.
  const headerStart = prefix.indexOf(0x0a) + 1;
  if (headerStart > 0) {
    if (prefix.includes(0x0a, headerStart)) return false;
    if (!/^\{\s*"type"\s*:\s*"title"/u.test(prefix.toString("utf8", 0, 64))) return false;
  }
  return /^\{\s*"type"\s*:\s*"session"/u.test(prefix.toString("utf8", headerStart, headerStart + 64));
}

export async function readSessionHeaderPrefix(path: string, byteLimit: number, maxBytes: number): Promise<string> {
  return (await readSessionHeaderBytes(path, byteLimit, maxBytes)).toString("utf8");
}

/** Keep byte offsets intact when a catalog prefix ends inside a UTF-8 character. */
export async function readSessionHeaderBytes(path: string, byteLimit: number, maxBytes: number): Promise<Buffer> {
  const longLimit = Math.min(MAX_SESSION_HEADER_BYTES, maxBytes);
  if (path.endsWith(".jsonl.gz")) {
    const prefix = await readGunzipPrefix(path, byteLimit, maxBytes);
    return needsLongHeader(prefix, longLimit) ? readGunzipPrefix(path, longLimit, maxBytes) : prefix;
  }
  const file = await open(path, "r");
  try {
    async function read(bytes: number): Promise<Buffer> {
      const buffer = Buffer.alloc(bytes);
      const { bytesRead } = await file.read(buffer, 0, bytes, 0);
      return buffer.subarray(0, bytesRead);
    }
    const prefix = await read(byteLimit);
    return needsLongHeader(prefix, longLimit) ? await read(longLimit) : prefix;
  } finally {
    await file.close();
  }
}
