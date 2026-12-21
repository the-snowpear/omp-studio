import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createGunzip } from "node:zlib";

export type GzipFileErrorCode = "TOO_LARGE" | "CORRUPT";

export class GzipFileError extends Error {
  constructor(readonly code: GzipFileErrorCode, message: string) {
    super(message);
    this.name = "GzipFileError";
  }
}

/** Streaming and whole-file readers share both limits, including on early exit. */
export async function* readGunzipChunks(path: string, maxBytes: number): AsyncGenerator<Buffer> {
  const metadata = await stat(path);
  if (metadata.size > maxBytes) {
    throw new GzipFileError("TOO_LARGE", "compressed session exceeds the configured read limit");
  }
  const source = createReadStream(path);
  const gunzip = createGunzip();
  source.on("error", error => gunzip.destroy(error));
  source.pipe(gunzip);
  let total = 0;
  try {
    for await (const chunk of gunzip) {
      total += chunk.length;
      if (total > maxBytes) {
        throw new GzipFileError("TOO_LARGE", "decompressed session exceeds the configured read limit");
      }
      yield chunk;
    }
  } catch (error) {
    if (error instanceof GzipFileError || (error as NodeJS.ErrnoException).code === "ENOENT") throw error;
    throw new GzipFileError("CORRUPT", `gzip stream is corrupt: ${(error as Error).message}`);
  } finally {
    source.destroy();
    gunzip.destroy();
  }
}

export async function readGunzipCapped(path: string, maxBytes: number): Promise<Buffer> {
  return readGunzipPrefix(path, Infinity, maxBytes);
}

/** Stop decompressing once the requested number of bytes has been collected. */
export async function readGunzipPrefix(path: string, prefixBytes: number, maxTotalBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of readGunzipChunks(path, maxTotalBytes)) {
    chunks.push(chunk);
    total += chunk.length;
    if (total >= prefixBytes) break;
  }
  return Buffer.concat(chunks, Math.min(total, prefixBytes));
}
