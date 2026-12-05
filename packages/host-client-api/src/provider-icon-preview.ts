import { lstat, open } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";

const MAX_ICON_BYTES = 512 * 1024;
const rasterTypes: Record<string, (bytes: Buffer) => string | undefined> = {
  ".png": bytes => bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) ? "image/png" : undefined,
  ".jpg": jpeg,
  ".jpeg": jpeg,
  ".gif": bytes => /^GIF8[79]a$/.test(bytes.toString("ascii", 0, 6)) ? "image/gif" : undefined,
  ".webp": bytes => bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP" ? "image/webp" : undefined,
};
function jpeg(bytes: Buffer): string | undefined {
  return bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex")) ? "image/jpeg" : undefined;
}

/** Serve bounded raster previews from the models.yml directory. External paths and URLs stay inert. */
export async function readProviderIconPreview(modelsPath: string, value: string): Promise<string | undefined> {
  if (typeof value !== "string" || !value || value.length > 1024 || /[\u0000-\u001f\u007f:]/u.test(value) ||
      /^[\\/]/.test(value) || isAbsolute(value)) return undefined;
  const raster = rasterTypes[extname(value).toLowerCase()];
  if (!raster) return undefined;
  const directory = dirname(modelsPath);
  const inside = relative(directory, resolve(directory, value));
  if (!inside || inside === ".." || inside.startsWith(".." + sep) || isAbsolute(inside)) return undefined;
  try {
    let current = directory;
    for (const segment of inside.split(sep)) {
      current = join(current, segment);
      if ((await lstat(current)).isSymbolicLink()) return undefined;
    }
    if (!(await lstat(current)).isFile()) return undefined;
    const file = await open(current, "r");
    try {
      const info = await file.stat();
      const { size } = info;
      if (!info.isFile() || size > MAX_ICON_BYTES || size < 12) return undefined;
      const bytes = Buffer.alloc(size);
      if ((await file.read(bytes)).bytesRead !== size) return undefined;
      const mime = raster(bytes);
      return mime && `data:${mime};base64,${bytes.toString("base64")}`;
    } finally {
      await file.close();
    }
  } catch {
    return undefined;
  }
}
