/**
 * Pure TypeScript 16×16 RGBA PNG encoder for Windows taskbar overlay badges and
 * status indicator dots (Electron-free, zero native/external image dependencies).
 *
 * Uses Node's built-in `zlib.deflateSync` so generated buffers feed directly into
 * `nativeImage.createFromBuffer(...)` and can be verified headlessly in tests.
 */

import { deflateSync } from "node:zlib";

export type BadgeTone = "running" | "waiting" | "error";

interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

const TONE_FILL: Record<BadgeTone, Rgba> = {
  running: { r: 22, g: 163, b: 74, a: 255 },   // emerald-600
  waiting: { r: 217, g: 119, b: 6, a: 255 },   // amber-600
  error: { r: 220, g: 38, b: 38, a: 255 },     // red-600
};

const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 255 };
const RING: Rgba = { r: 255, g: 255, b: 255, a: 235 };

// Compact 3×5 pixel glyphs for digits 1..9, "+", "!"
const GLYPHS: Readonly<Record<string, readonly string[]>> = {
  "1": ["010", "110", "010", "010", "111"],
  "2": ["111", "001", "111", "100", "111"],
  "3": ["111", "001", "011", "001", "111"],
  "4": ["101", "101", "111", "001", "001"],
  "5": ["111", "100", "111", "001", "111"],
  "6": ["111", "100", "111", "101", "111"],
  "7": ["111", "001", "010", "010", "010"],
  "8": ["111", "101", "111", "101", "111"],
  "9": ["111", "101", "111", "001", "111"],
  "+": ["000", "010", "111", "010", "000"],
  "!": ["010", "010", "010", "000", "010"],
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

function drawGlyph(buf: Uint8Array, size: number, text: string, scale = 1): void {
  const chars = [...text].filter((c) => GLYPHS[c] !== undefined);
  if (chars.length === 0) return;
  const glyphW = 3 * scale;
  const glyphH = 5 * scale;
  const gap = chars.length > 1 ? scale : 0;
  const totalW = chars.length * glyphW + (chars.length - 1) * gap;
  const startX = Math.round((size - totalW) / 2);
  const startY = Math.round((size - glyphH) / 2);

  for (let i = 0; i < chars.length; i += 1) {
    const bitmap = GLYPHS[chars[i]!]!;
    const baseX = startX + i * (glyphW + gap);
    for (let gy = 0; gy < 5; gy += 1) {
      const row = bitmap[gy]!;
      for (let gx = 0; gx < 3; gx += 1) {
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
 * Renders a 16×16 antialiased circular taskbar overlay badge PNG.
 * `count`: 0 renders a clean status dot (or `!` for error); 1..9 renders the digit; 10+ renders `9+`.
 */
export function renderTaskbarOverlayPng(tone: BadgeTone, count = 0): Buffer {
  const label = count <= 0 ? (tone === "error" ? "!" : "") : count > 9 ? "9+" : String(count);
  const key = `${tone}:${label}`;
  const cached = badgeCache.get(key);
  if (cached !== undefined) return cached;

  const size = 16;
  const buf = new Uint8Array(size * size * 4);
  const fill = TONE_FILL[tone];
  const center = (size - 1) / 2;
  const outerR = 7.4;
  const innerR = 6.2;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dist = Math.hypot(x - center, y - center);
      if (dist <= innerR) {
        blendPixel(buf, size, x, y, fill);
      } else if (dist <= outerR) {
        const edge = dist > outerR - 0.8 ? Math.max(0, (outerR - dist) / 0.8) : 1;
        blendPixel(buf, size, x, y, RING, edge);
      }
    }
  }

  if (label.length > 0) {
    drawGlyph(buf, size, label, 1);
  } else {
    // Subtle inner highlight dot for active running state.
    for (let y = 6; y <= 9; y += 1) {
      for (let x = 6; x <= 9; x += 1) {
        const dist = Math.hypot(x - center, y - center);
        if (dist <= 2.1) blendPixel(buf, size, x, y, WHITE, 0.9);
      }
    }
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
