import { clampAnnotationCoord, renderAnnotations, type AnnotationOp, type AnnotationPoint } from "../composer/imageAnnotation";
import { surfaceWindow } from "../dock/SurfaceContext";

export type ImageSize = { readonly width: number; readonly height: number };
/** Crop rectangle in transformed natural pixels: the frame the user sees after rotation and flips. */
export type ImageCrop = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
export type ImageTransform = { readonly rotation: number; readonly flipH: boolean; readonly flipV: boolean };
export type CropHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 8;
/** Chromium canvas limits: 16384 px per side and 2^28 pixels in total. */
const MAX_EXPORT_SIDE = 16_384;
const MAX_EXPORT_PIXELS = 268_435_456;
const MIN_CROP = 16;

export const clampZoom = (scale: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));
export const normalizeRotation = (rotation: number) => ((rotation % 360) + 360) % 360;

/** Size of the visible frame for a source under `rotation`; 90° / 270° swap the axes. */
export function transformedSize(size: ImageSize, rotation: number): ImageSize {
  return normalizeRotation(rotation) % 180 === 0 ? size : { width: size.height, height: size.width };
}

/**
 * Source pixel under a point of the transformed frame. The viewer applies
 * `rotate(r) scale(flip)` about the image centre, so the inverse undoes the
 * rotation first and the flips second.
 */
export function toSourcePoint(frameX: number, frameY: number, size: ImageSize, transform: ImageTransform): AnnotationPoint {
  const frame = transformedSize(size, transform.rotation), rotation = normalizeRotation(transform.rotation);
  const x = frameX - frame.width / 2, y = frameY - frame.height / 2;
  const sourceX = rotation === 90 ? y : rotation === 180 ? -x : rotation === 270 ? -y : x;
  const sourceY = rotation === 90 ? -x : rotation === 180 ? -y : rotation === 270 ? x : y;
  return {
    x: clampAnnotationCoord(sourceX * (transform.flipH ? -1 : 1) + size.width / 2, 0, size.width),
    y: clampAnnotationCoord(sourceY * (transform.flipV ? -1 : 1) + size.height / 2, 0, size.height),
  };
}

/** Transformed-frame pixel of a source point: the inverse of `toSourcePoint`. */
export function toFramePoint(point: AnnotationPoint, size: ImageSize, transform: ImageTransform): AnnotationPoint {
  const frame = transformedSize(size, transform.rotation), rotation = normalizeRotation(transform.rotation);
  const x = (point.x - size.width / 2) * (transform.flipH ? -1 : 1), y = (point.y - size.height / 2) * (transform.flipV ? -1 : 1);
  const frameX = rotation === 90 ? -y : rotation === 180 ? -x : rotation === 270 ? y : x;
  const frameY = rotation === 90 ? x : rotation === 180 ? -y : rotation === 270 ? -x : y;
  return { x: frameX + frame.width / 2, y: frameY + frame.height / 2 };
}

/** Keep a crop inside the frame; a rectangle larger than the frame shrinks to it. */
export function clampCrop(crop: ImageCrop, frame: ImageSize): ImageCrop {
  const minimum = Math.min(MIN_CROP, frame.width, frame.height);
  const width = Math.min(frame.width, Math.max(minimum, crop.width)), height = Math.min(frame.height, Math.max(minimum, crop.height));
  return { x: Math.min(frame.width - width, Math.max(0, crop.x)), y: Math.min(frame.height - height, Math.max(0, crop.y)), width, height };
}

/** Largest rectangle of `aspect` centred in `within`; a free aspect only clamps it into the frame. */
export function fitAspect(within: ImageCrop, frame: ImageSize, aspect: number | null): ImageCrop {
  const base = clampCrop(within, frame);
  if (aspect === null) return base;
  let width = base.width, height = width / aspect;
  if (height > base.height) { height = base.height; width = height * aspect; }
  return { x: base.x + (base.width - width) / 2, y: base.y + (base.height - height) / 2, width, height };
}

/** Drag of one handle: the opposite corner or edge stays put, and `aspect` locks the shape. */
export function resizeCrop(start: ImageCrop, handle: CropHandle, dx: number, dy: number, frame: ImageSize, aspect: number | null): ImageCrop {
  const minimum = Math.min(MIN_CROP, frame.width, frame.height);
  let left = start.x, top = start.y, right = start.x + start.width, bottom = start.y + start.height;
  if (handle.includes("w")) left = Math.min(right - minimum, Math.max(0, left + dx));
  if (handle.includes("e")) right = Math.max(left + minimum, Math.min(frame.width, right + dx));
  if (handle.includes("n")) top = Math.min(bottom - minimum, Math.max(0, top + dy));
  if (handle.includes("s")) bottom = Math.max(top + minimum, Math.min(frame.height, bottom + dy));
  if (aspect !== null) {
    const vertical = handle === "n" || handle === "s", horizontal = handle === "e" || handle === "w";
    let width = right - left, height = bottom - top;
    if (vertical) width = height * aspect;
    else if (horizontal) height = width / aspect;
    // Corner: whichever side the pointer moved further (in aspect-normalized units) drives the other.
    else if (Math.abs(width - start.width) / aspect >= Math.abs(height - start.height)) height = width / aspect;
    else width = height * aspect;
    // Bound both dimensions together so the opposite handle stays fixed and the aspect survives frame edges.
    const centreX = (left + right) / 2, centreY = (top + bottom) / 2;
    const availableWidth = handle.includes("w") ? right : handle.includes("e") ? frame.width - left : 2 * Math.min(centreX, frame.width - centreX);
    const availableHeight = handle.includes("n") ? bottom : handle.includes("s") ? frame.height - top : 2 * Math.min(centreY, frame.height - centreY);
    const maximumWidth = Math.min(availableWidth, availableHeight * aspect);
    width = Math.min(maximumWidth, Math.max(Math.min(maximumWidth, Math.max(minimum, minimum * aspect)), width));
    height = width / aspect;
    if (handle.includes("w")) left = right - width;
    else if (handle.includes("e")) right = left + width;
    else { const centre = (left + right) / 2; left = centre - width / 2; right = centre + width / 2; }
    if (handle.includes("n")) top = bottom - height;
    else if (handle.includes("s")) bottom = top + height;
    else { const centre = (top + bottom) / 2; top = centre - height / 2; bottom = centre + height / 2; }
    return { x: left, y: top, width, height };
  }
  return clampCrop({ x: left, y: top, width: right - left, height: bottom - top }, frame);
}

/**
 * Carry a crop through a change of the transform. The viewer applies
 * `rotate(r) scale(flip)`; `change` holds deltas in the displayed frame's
 * axes, not the new source-transform values.
 */
export function transformCrop(crop: ImageCrop, frame: ImageSize, change: ImageTransform): ImageCrop {
  const rotation = normalizeRotation(change.rotation);
  const next = rotation % 180 === 0 ? frame : { width: frame.height, height: frame.width };
  const map = (x: number, y: number): AnnotationPoint => {
    const cx = (x - frame.width / 2) * (change.flipH ? -1 : 1), cy = (y - frame.height / 2) * (change.flipV ? -1 : 1);
    const frameX = rotation === 90 ? -cy : rotation === 180 ? -cx : rotation === 270 ? cy : cx;
    const frameY = rotation === 90 ? cx : rotation === 180 ? -cy : rotation === 270 ? -cx : cy;
    return { x: frameX + next.width / 2, y: frameY + next.height / 2 };
  };
  const a = map(crop.x, crop.y), b = map(crop.x + crop.width, crop.y + crop.height);
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
}

/** Whole-number export size of a view; the crop is already in transformed natural pixels. */
export function outputSize(size: ImageSize, transform: ImageTransform, crop: ImageCrop | null): ImageSize {
  const frame = transformedSize(size, transform.rotation), region = crop ? clampCrop(crop, frame) : frame;
  return { width: Math.max(1, Math.round(region.width)), height: Math.max(1, Math.round(region.height)) };
}

/**
 * Bake annotations, rotation, flips and crop into one image. The source is
 * fetched rather than read from the live `<img>`: a cross-origin element
 * taints its canvas, and a Blob URL never does.
 */
export async function renderEditedImage(input: {
  readonly url: string;
  readonly jpeg: boolean;
  readonly transform: ImageTransform;
  readonly crop: ImageCrop | null;
  readonly ops: ReadonlyArray<AnnotationOp>;
  readonly document: Document;
}): Promise<{ mime: "image/png" | "image/jpeg"; bytes: Uint8Array }> {
  const window = surfaceWindow(input.document), document = input.document;
  const response = await window.fetch(input.url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const objectUrl = window.URL.createObjectURL(await response.blob());
  const image = new window.Image();
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("decode"));
      image.src = objectUrl;
    });
    const width = image.naturalWidth, height = image.naturalHeight, rotation = normalizeRotation(input.transform.rotation);
    const frame = transformedSize({ width, height }, rotation);
    if (frame.width > MAX_EXPORT_SIDE || frame.height > MAX_EXPORT_SIDE || frame.width * frame.height > MAX_EXPORT_PIXELS) throw new Error("too-large");
    const paint = (w: number, h: number) => {
      const canvas = document.createElement("canvas");
      canvas.width = w; canvas.height = h;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("canvas");
      return { canvas, context };
    };
    const annotated = paint(width, height);
    annotated.context.drawImage(image, 0, 0);
    renderAnnotations(annotated.context, input.ops);
    const transformed = paint(frame.width, frame.height);
    transformed.context.translate(frame.width / 2, frame.height / 2);
    transformed.context.rotate(rotation * Math.PI / 180);
    transformed.context.scale(input.transform.flipH ? -1 : 1, input.transform.flipV ? -1 : 1);
    transformed.context.drawImage(annotated.canvas, -width / 2, -height / 2);
    annotated.canvas.width = 0; annotated.canvas.height = 0;
    let output = transformed.canvas;
    if (input.crop) {
      const { width: cropWidth, height: cropHeight } = outputSize({ width, height }, input.transform, input.crop);
      const cropped = paint(cropWidth, cropHeight);
      cropped.context.drawImage(transformed.canvas, -Math.round(input.crop.x), -Math.round(input.crop.y));
      transformed.canvas.width = 0; transformed.canvas.height = 0;
      output = cropped.canvas;
    }
    const mime = input.jpeg ? "image/jpeg" : "image/png";
    const blob = await new Promise<Blob>((resolve, reject) => output.toBlob(next => next ? resolve(next) : reject(new Error("encode")), mime, 0.92));
    output.width = 0; output.height = 0;
    return { mime, bytes: new Uint8Array(await blob.arrayBuffer()) };
  } finally {
    image.onload = null;
    image.onerror = null;
    image.removeAttribute("src");
    window.URL.revokeObjectURL(objectUrl);
  }
}
