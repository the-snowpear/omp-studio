import type { CanvasNode, CanvasNodeKind } from "@omp-studio/studio-protocol";

export type ResizeHandle = "n" | "s" | "e" | "w" | "nw" | "ne" | "sw" | "se";

export type SizeBounds = {
  readonly defaultWidth: number;
  readonly minWidth: number;
  readonly minHeight: number;
  readonly maxWidth: number;
  readonly maxHeight: number;
};

export const NODE_BOUNDS: Record<CanvasNodeKind, SizeBounds> = {
  text: { defaultWidth: 248, minWidth: 180, minHeight: 120, maxWidth: 1600, maxHeight: 1600 },
  image: { defaultWidth: 260, minWidth: 160, minHeight: 120, maxWidth: 2000, maxHeight: 2000 },
  video: { defaultWidth: 260, minWidth: 200, minHeight: 140, maxWidth: 2000, maxHeight: 2000 },
  audio: { defaultWidth: 280, minWidth: 220, minHeight: 108, maxWidth: 1200, maxHeight: 400 },
  "gen.image": { defaultWidth: 304, minWidth: 260, minHeight: 290, maxWidth: 1200, maxHeight: 1400 },
  "gen.video": { defaultWidth: 304, minWidth: 260, minHeight: 290, maxWidth: 1200, maxHeight: 1400 },
  "gen.speech": { defaultWidth: 304, minWidth: 260, minHeight: 290, maxWidth: 1200, maxHeight: 1400 },
  "gen.transcribe": { defaultWidth: 304, minWidth: 260, minHeight: 220, maxWidth: 1200, maxHeight: 1400 },
  compare: { defaultWidth: 380, minWidth: 260, minHeight: 240, maxWidth: 2000, maxHeight: 2000 },
};

/** Fallback height when a node has not been measured or explicitly sized yet. */
export const ESTIMATED_CARD_H = 300;

export function estimatedHeight(node: Pick<CanvasNode, "kind" | "h">): number {
  if (node.h !== undefined) return node.h;
  if (node.kind === "audio") return 132;
  if (node.kind === "compare") return 360;
  return ESTIMATED_CARD_H;
}

export function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function handleAxes(handle: ResizeHandle) {
  const left = handle.includes("w");
  const right = handle.includes("e");
  const top = handle.includes("n");
  const bottom = handle.includes("s");
  const horiz = left || right;
  const vert = top || bottom;
  return { left, right, top, bottom, horiz, vert, corner: horiz && vert };
}

export type ResizeStart = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly fixedHeight: boolean;
};

export type ResizeResult = {
  readonly x: number;
  readonly y: number;
  /** Committed width when horizontal resize occurred. */
  readonly w: number | undefined;
  /** Committed height when vertical resize occurred (undefined keeps auto height). */
  readonly h: number | undefined;
  /** Rendered width for live feedback. */
  readonly displayW: number;
  /** Rendered height for live feedback. */
  readonly displayH: number;
  readonly setsW: boolean;
  readonly setsH: boolean;
};

export function computeResize(
  start: ResizeStart,
  handle: ResizeHandle,
  dx: number,
  dy: number,
  bounds: SizeBounds,
  opts: { keepAspectRatio?: boolean; aspectRatio?: number } = {},
): ResizeResult {
  const { left, top, horiz, vert, corner } = handleAxes(handle);

  if (horiz && !vert) {
    const rawW = left ? start.width - dx : start.width + dx;
    const width = Math.round(clampNumber(rawW, bounds.minWidth, bounds.maxWidth));
    const x = left ? Math.round(start.x + (start.width - width)) : start.x;
    return {
      x,
      y: start.y,
      w: width,
      h: start.fixedHeight ? start.height : undefined,
      displayW: width,
      displayH: Math.round(start.height),
      setsW: true,
      setsH: false,
    };
  }

  if (vert && !horiz) {
    const rawH = top ? start.height - dy : start.height + dy;
    const height = Math.round(clampNumber(rawH, bounds.minHeight, bounds.maxHeight));
    const y = top ? Math.round(start.y + (start.height - height)) : start.y;
    return {
      x: start.x,
      y,
      w: undefined,
      h: height,
      displayW: Math.round(start.width),
      displayH: height,
      setsW: false,
      setsH: true,
    };
  }

  // Corner resize (both axes).
  const rawW = left ? start.width - dx : start.width + dx;
  const rawH = top ? start.height - dy : start.height + dy;
  let width: number;
  let height: number;

  if (corner && opts.keepAspectRatio) {
    const ratio =
      opts.aspectRatio && Number.isFinite(opts.aspectRatio) && opts.aspectRatio > 0
        ? opts.aspectRatio
        : start.width / Math.max(1, start.height);
    const effMinW = Math.max(bounds.minWidth, bounds.minHeight * ratio);
    const effMaxW = Math.min(bounds.maxWidth, bounds.maxHeight * ratio);
    const wDelta = Math.abs(rawW - start.width) / Math.max(1, start.width);
    const hDelta = Math.abs(rawH - start.height) / Math.max(1, start.height);
    const drivenW = wDelta >= hDelta ? rawW : rawH * ratio;
    if (effMinW <= effMaxW) {
      const clampedW = clampNumber(drivenW, effMinW, effMaxW);
      width = Math.round(clampedW);
      height = Math.round(clampNumber(clampedW / ratio, bounds.minHeight, bounds.maxHeight));
    } else {
      width = Math.round(clampNumber(rawW, bounds.minWidth, bounds.maxWidth));
      height = Math.round(clampNumber(rawH, bounds.minHeight, bounds.maxHeight));
    }
  } else {
    width = Math.round(clampNumber(rawW, bounds.minWidth, bounds.maxWidth));
    height = Math.round(clampNumber(rawH, bounds.minHeight, bounds.maxHeight));
  }

  const x = left ? Math.round(start.x + (start.width - width)) : start.x;
  const y = top ? Math.round(start.y + (start.height - height)) : start.y;
  return {
    x,
    y,
    w: width,
    h: height,
    displayW: width,
    displayH: height,
    setsW: true,
    setsH: true,
  };
}
