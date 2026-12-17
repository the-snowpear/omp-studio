/**
 * Pure TypeScript 32×32 RGBA PNG encoder for Windows taskbar overlay badges and
 * status indicator dots (Electron-free, zero native/external image dependencies).
 *
 * Uses Node's built-in `zlib.deflateSync` so generated buffers feed directly into
 * `nativeImage.createFromBuffer(...)` and can be verified headlessly in tests.
 */

import { deflateSync } from "node:zlib";

export type BadgeTone = "completed" | "waiting" | "error";

interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

const TONE_FILL: Record<BadgeTone, Rgba> = {
  completed: { r: 22, g: 163, b: 74, a: 255 },   // emerald-600
  waiting: { r: 217, g: 119, b: 6, a: 255 },   // amber-600
  error: { r: 220, g: 38, b: 38, a: 255 },     // red-600
};

const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 255 };
const RING: Rgba = { r: 255, g: 255, b: 255, a: 235 };

// Crisp 5×7 pixel glyphs for digits 1..9, "+", "!"
const GLYPH_WIDTH = 5;
const GLYPH_HEIGHT = 7;

const GLYPHS: Readonly<Record<string, readonly string[]>> = {
  "1": [
    "00100",
    "01100",
    "10100",
    "00100",
    "00100",
    "00100",
    "11111",
  ],
  "2": [
    "01110",
    "10001",
    "00001",
    "00110",
    "01000",
    "10000",
    "11111",
  ],
  "3": [
    "01110",
    "10001",
    "00001",
    "00110",
    "00001",
    "10001",
    "01110",
  ],
  "4": [
    "00010",
    "00110",
    "01010",
    "10010",
    "11111",
    "00010",
    "00010",
  ],
  "5": [
    "11111",
    "10000",
    "11110",
    "00001",
    "00001",
    "10001",
    "01110",
  ],
  "6": [
    "01110",
    "10000",
    "11110",
    "10001",
    "10001",
    "10001",
    "01110",
  ],
  "7": [
    "11111",
    "00001",
    "00010",
    "00100",
    "01000",
    "01000",
    "01000",
  ],
  "8": [
    "01110",
    "10001",
    "10001",
    "01110",
    "10001",
    "10001",
    "01110",
  ],
  "9": [
    "01110",
    "10001",
    "10001",
    "01111",
    "00001",
    "00010",
    "01100",
  ],
  "+": [
    "00000",
    "00100",
    "00100",
    "11111",
    "00100",
    "00100",
    "00000",
  ],
  "!": [
    "00100",
    "00100",
    "00100",
    "00100",
    "00100",
    "00000",
    "00100",
  ],
};

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const chunk = Buffer.allocUnsafe(4 + 4 + data.length + 4);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 4, "ascii");
  chunk.set(data, 8);
  const crc = crc32(chunk.subarray(4, 8 + data.length));
  chunk.writeUInt32BE(crc, 8 + data.length);
  return chunk;
}

export function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.allocUnsafe((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function blendPixel(buf: Uint8Array, width: number, x: number, y: number, color: Rgba, alphaScale = 1): void {
  if (x < 0 || y < 0 || x >= width) return;
  const idx = (y * width + x) * 4;
  if (idx + 3 >= buf.length) return;
  const srcA = (color.a / 255) * alphaScale;
  if (srcA <= 0) return;
  const dstA = buf[idx + 3]! / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA <= 0) return;
  buf[idx] = Math.round((color.r * srcA + buf[idx]! * dstA * (1 - srcA)) / outA);
  buf[idx + 1] = Math.round((color.g * srcA + buf[idx + 1]! * dstA * (1 - srcA)) / outA);
  buf[idx + 2] = Math.round((color.b * srcA + buf[idx + 2]! * dstA * (1 - srcA)) / outA);
  buf[idx + 3] = Math.round(outA * 255);
}

function drawGlyph(buf: Uint8Array, size: number, text: string, scale: number): void {
  const chars = [...text].filter((c) => GLYPHS[c] !== undefined);
  if (chars.length === 0) return;
  const glyphW = GLYPH_WIDTH * scale;
  const glyphH = GLYPH_HEIGHT * scale;
  const gap = chars.length > 1 ? scale : 0;
  const totalW = chars.length * glyphW + (chars.length - 1) * gap;
  const startX = Math.round((size - totalW) / 2);
  const startY = Math.round((size - glyphH) / 2);

  for (let i = 0; i < chars.length; i += 1) {
    const bitmap = GLYPHS[chars[i]!]!;
    const baseX = startX + i * (glyphW + gap);
    for (let gy = 0; gy < GLYPH_HEIGHT; gy += 1) {
      const row = bitmap[gy]!;
      for (let gx = 0; gx < GLYPH_WIDTH; gx += 1) {
        if (row[gx] !== "1") continue;
        for (let sy = 0; sy < scale; sy += 1) {
          for (let sx = 0; sx < scale; sx += 1) {
            blendPixel(buf, size, baseX + gx * scale + sx, startY + gy * scale + sy, WHITE);
          }
        }
      }
    }
  }
}

const badgeCache = new Map<string, Buffer>();

/**
 * Renders a 32×32 antialiased circular taskbar overlay badge PNG.
 * `count`: 0 renders a plain solid status dot (or `!` for error); 1..9 renders a bold digit; 10+ renders `9+`.
 */
export function renderTaskbarOverlayPng(tone: BadgeTone, count = 0): Buffer {
  const label = count <= 0 ? (tone === "error" ? "!" : "") : count > 9 ? "9+" : String(count);
  const key = `${tone}:${label}`;
  const cached = badgeCache.get(key);
  if (cached !== undefined) return cached;

  const size = 32;
  const buf = new Uint8Array(size * size * 4);
  const fill = TONE_FILL[tone];
  const center = (size - 1) / 2;
  const radius = label.length > 0 ? 15.2 : 12.5;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dist = Math.hypot(x - center, y - center);
      if (dist <= radius) {
        const edge = dist > radius - 1 ? Math.max(0, radius - dist) : 1;
        blendPixel(buf, size, x, y, fill, edge);
      }
    }
  }

  if (label.length > 0) {
    drawGlyph(buf, size, label, label.length === 1 ? 3 : 2);
  }

  const png = encodeRgbaPng(size, size, buf);
  badgeCache.set(key, png);
  return png;
}

/**
 * Stamps a small crisp status indicator dot with a white ring onto the bottom-right
 * corner of a BGRA bitmap buffer (Electron `NativeImage.toBitmap()` format).
 */
export function stampBgraStatusDot(
  source: Uint8Array,
  width: number,
  height: number,
  tone: BadgeTone,
): Buffer {
  const out = Buffer.from(source);
  if (width <= 0 || height <= 0 || out.length < width * height * 4) return out;
  const fill = TONE_FILL[tone];
  const minDim = Math.min(width, height);
  const outerR = Math.max(3, minDim * 0.24);
  const innerR = Math.max(2, outerR - Math.max(1, minDim * 0.06));
  const cx = width - outerR - 0.5;
  const cy = height - outerR - 0.5;

  const yMin = Math.max(0, Math.floor(cy - outerR - 1));
  const yMax = Math.min(height - 1, Math.ceil(cy + outerR + 1));
  const xMin = Math.max(0, Math.floor(cx - outerR - 1));
  const xMax = Math.min(width - 1, Math.ceil(cx + outerR + 1));

  for (let y = yMin; y <= yMax; y += 1) {
    for (let x = xMin; x <= xMax; x += 1) {
      const dist = Math.hypot(x - cx, y - cy);
      if (dist > outerR) continue;
      const color = dist <= innerR ? fill : RING;
      const alphaScale = dist > outerR - 0.8 ? Math.max(0, (outerR - dist) / 0.8) : 1;
      const idx = (y * width + x) * 4;
      const srcA = (color.a / 255) * alphaScale;
      const dstA = out[idx + 3]! / 255;
      const outA = srcA + dstA * (1 - srcA);
      if (outA <= 0) continue;
      // Electron bitmap layout is BGRA.
      out[idx] = Math.round((color.b * srcA + out[idx]! * dstA * (1 - srcA)) / outA);
      out[idx + 1] = Math.round((color.g * srcA + out[idx + 1]! * dstA * (1 - srcA)) / outA);
      out[idx + 2] = Math.round((color.r * srcA + out[idx + 2]! * dstA * (1 - srcA)) / outA);
      out[idx + 3] = Math.round(outA * 255);
    }
  }
  return out;
}

export interface BitmapImageLike {
  isEmpty(): boolean;
  getSize(): { width: number; height: number };
  resize(options: { width: number; height: number; quality?: "good" | "better" | "best" }): BitmapImageLike;
  toBitmap(): Buffer;
}

/** Creates a cached tone-icon provider that stamps a subtle status dot onto a base tray icon. */
export function createTrayToneIconProvider<T extends BitmapImageLike>(
  fromBitmap: (buffer: Buffer, options: { width: number; height: number }) => T,
): (tone: "idle" | BadgeTone, baseIcon: T) => T {
  const cache = new Map<BadgeTone, T>();
  return (tone, baseIcon) => {
    if (tone === "idle") return baseIcon;
    const cached = cache.get(tone);
    if (cached !== undefined) return cached;
    try {
      const sized = baseIcon.getSize().width > 32
        ? baseIcon.resize({ width: 32, height: 32, quality: "best" })
        : baseIcon;
      const { width, height } = sized.getSize();
      const bitmap = sized.toBitmap();
      if (width <= 0 || height <= 0 || bitmap.length === 0) return baseIcon;
      const composed = fromBitmap(stampBgraStatusDot(bitmap, width, height, tone), { width, height });
      if (!composed.isEmpty()) {
        cache.set(tone, composed);
        return composed;
      }
    } catch {
      /* Fall back to base icon if bitmap manipulation is unavailable. */
    }
    return baseIcon;
  };
}
