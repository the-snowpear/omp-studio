import type { CanvasNodeKind } from "@omp-studio/studio-protocol";
import type { IconName } from "../icons";
import { artifactUrl } from "../media/artifactUrl";
import { canvasPreviewUrl } from "../preview/canvasPreview";

export type CompareMode = "curtain-x" | "curtain-y" | "side" | "stack" | "overlay";

export const COMPARE_MODES: readonly { readonly id: CompareMode; readonly icon: IconName; readonly label: string }[] = [
  { id: "curtain-x", icon: "split", label: "compareCurtainX" },
  { id: "curtain-y", icon: "panel-bottom", label: "compareCurtainY" },
  { id: "side", icon: "columns", label: "compareSide" },
  { id: "stack", icon: "rows", label: "compareStack" },
  { id: "overlay", icon: "layers", label: "compareOverlay" },
];

export function nodeMediaUrl(kind: CanvasNodeKind, artifactId: string | undefined, preview: boolean): string | undefined {
  if (!artifactId) return undefined;
  return preview ? canvasPreviewUrl(kind, artifactId) : artifactUrl(artifactId);
}

export type CompareSettings = {
  readonly mode: CompareMode;
  readonly split: number; // 0..100
  readonly hoverFollow: boolean;
  readonly mix: number; // 0..100
  readonly diff: boolean;
};

const COMPARE_MODE_SET = new Set<CompareMode>(COMPARE_MODES.map((m) => m.id));

export function readCompareSettings(params?: Readonly<Record<string, unknown>>): CompareSettings {
  const rawMode = params?.mode;
  const mode: CompareMode = typeof rawMode === "string" && COMPARE_MODE_SET.has(rawMode as CompareMode)
    ? (rawMode as CompareMode)
    : "curtain-x";
  const rawSplit = typeof params?.split === "number" && Number.isFinite(params.split) ? params.split : 50;
  const rawMix = typeof params?.mix === "number" && Number.isFinite(params.mix) ? params.mix : 50;
  return {
    mode,
    split: Math.max(0, Math.min(100, rawSplit)),
    hoverFollow: params?.hoverFollow !== false,
    mix: Math.max(0, Math.min(100, rawMix)),
    diff: params?.diff === true,
  };
}

type SupportedCopyMime = "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/svg+xml";

function normalizeMime(value?: string): SupportedCopyMime {
  if (
    value === "image/png" ||
    value === "image/jpeg" ||
    value === "image/gif" ||
    value === "image/webp" ||
    value === "image/svg+xml"
  ) {
    return value;
  }
  return "image/png";
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Image could not be loaded"));
    img.src = src;
  });
}

async function blobToPngBytes(blob: Blob): Promise<Uint8Array> {
  const url = URL.createObjectURL(blob);
  try {
    const img = await loadImage(url);
    const width = Math.max(1, img.naturalWidth || 512);
    const height = Math.max(1, img.naturalHeight || 512);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context unavailable");
    ctx.drawImage(img, 0, 0, width, height);
    const pngBlob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG encoding failed"))), "image/png"),
    );
    return new Uint8Array(await pngBlob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function copyImageFromUrl(
  url: string,
  mimeHint?: string,
): Promise<{ ok: true } | { ok: false; message?: string }> {
  const response = await fetch(url);
  if (!response.ok) return { ok: false, message: `HTTP ${response.status}` };
  const blob = await response.blob();
  const mime = normalizeMime(mimeHint || blob.type);

  const chrome = globalThis.ompStudioChrome;
  if (chrome?.copyImage) {
    const needsPng = mime === "image/svg+xml" || (mime !== "image/png" && mime !== "image/jpeg");
    const bytes = needsPng ? await blobToPngBytes(blob) : new Uint8Array(await blob.arrayBuffer());
    return chrome.copyImage({ mime: needsPng ? "image/png" : mime, bytes });
  }

  if (typeof navigator !== "undefined" && navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
    const pngBlob = mime === "image/png" ? blob : new Blob([await blobToPngBytes(blob) as BlobPart], { type: "image/png" });
    await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
    return { ok: true };
  }
  return { ok: false };
}

export type SaveArtifactResult =
  | { readonly ok: true; readonly cancelled?: boolean }
  | { readonly ok: false; readonly cancelled?: boolean; readonly message?: string };

export async function saveArtifactFile(artifactId: string): Promise<SaveArtifactResult> {
  const exporter = globalThis.ompStudioChrome?.exportArtifact;
  if (!exporter) return { ok: false };
  return exporter({ artifactId });
}

export function saveTextAsFile(text: string, suggestedName: string) {
  const name = suggestedName.endsWith(".txt") ? suggestedName : `${suggestedName}.txt`;
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function savePngBytes(
  bytes: Uint8Array,
  suggestedName: string,
): Promise<{ ok: true } | { ok: false; cancelled?: boolean; message?: string }> {
  const name = suggestedName.endsWith(".png") ? suggestedName : `${suggestedName}.png`;
  const chrome = globalThis.ompStudioChrome;
  if (chrome?.saveImage) {
    return chrome.saveImage({ mime: "image/png", bytes, suggestedName: name });
  }
  const blob = new Blob([bytes as BlobPart], { type: "image/png" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { ok: true };
}

export async function captureVideoFrameFile(video: HTMLVideoElement, baseName = "frame"): Promise<File | null> {
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (!width || !height) return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, width, height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) return null;
  const clean = baseName.replace(/\.[^.]+$/u, "") || "video";
  return new File([blob], `${clean}-frame.png`, { type: "image/png" });
}

function drawContain(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
) {
  const iw = Math.max(1, img.naturalWidth || dw);
  const ih = Math.max(1, img.naturalHeight || dh);
  const scale = Math.min(dw / iw, dh / ih);
  const w = iw * scale;
  const h = ih * scale;
  ctx.drawImage(img, dx + (dw - w) / 2, dy + (dh - h) / 2, w, h);
}

function drawBadge(ctx: CanvasRenderingContext2D, label: string, x: number, y: number) {
  ctx.save();
  ctx.font = "600 13px system-ui, -apple-system, sans-serif";
  const padX = 8;
  const w = ctx.measureText(label).width + padX * 2;
  const h = 24;
  ctx.fillStyle = "rgba(18, 20, 28, 0.72)";
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 8);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.textBaseline = "middle";
  ctx.fillText(label, x + padX, y + h / 2);
  ctx.restore();
}

export async function renderCompareSnapshotPng(
  urlA: string | undefined,
  urlB: string | undefined,
  settings: CompareSettings,
): Promise<Uint8Array> {
  const [imgA, imgB] = await Promise.all([
    urlA ? loadImage(urlA) : Promise.resolve(undefined),
    urlB ? loadImage(urlB) : Promise.resolve(undefined),
  ]);
  const baseW = Math.max(imgA?.naturalWidth ?? 0, imgB?.naturalWidth ?? 0, 800);
  const baseH = Math.max(imgA?.naturalHeight ?? 0, imgB?.naturalHeight ?? 0, 600);
  const cap = 2000;
  const scale = Math.min(1, cap / Math.max(baseW, baseH));
  const cellW = Math.max(1, Math.round(baseW * scale));
  const cellH = Math.max(1, Math.round(baseH * scale));
  const gap = 8;

  const canvas = document.createElement("canvas");
  canvas.width = settings.mode === "side" ? cellW * 2 + gap : cellW;
  canvas.height = settings.mode === "stack" ? cellH * 2 + gap : cellH;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable");

  ctx.fillStyle = "#161822";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  if (settings.mode === "side") {
    if (imgA) drawContain(ctx, imgA, 0, 0, cellW, cellH);
    if (imgB) drawContain(ctx, imgB, cellW + gap, 0, cellW, cellH);
    drawBadge(ctx, "A", 12, 12);
    drawBadge(ctx, "B", cellW + gap + 12, 12);
  } else if (settings.mode === "stack") {
    if (imgA) drawContain(ctx, imgA, 0, 0, cellW, cellH);
    if (imgB) drawContain(ctx, imgB, 0, cellH + gap, cellW, cellH);
    drawBadge(ctx, "A", 12, 12);
    drawBadge(ctx, "B", 12, cellH + gap + 12);
  } else if (settings.mode === "overlay") {
    if (imgA) drawContain(ctx, imgA, 0, 0, cellW, cellH);
    if (imgB) {
      ctx.save();
      if (settings.diff) ctx.globalCompositeOperation = "difference";
      else ctx.globalAlpha = settings.mix / 100;
      drawContain(ctx, imgB, 0, 0, cellW, cellH);
      ctx.restore();
    }
    drawBadge(ctx, settings.diff ? "A Δ B" : `A / B ${Math.round(settings.mix)}%`, 12, 12);
  } else if (settings.mode === "curtain-x") {
    if (imgB) drawContain(ctx, imgB, 0, 0, cellW, cellH);
    const cutX = Math.round((cellW * settings.split) / 100);
    if (imgA) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, cutX, cellH);
      ctx.clip();
      drawContain(ctx, imgA, 0, 0, cellW, cellH);
      ctx.restore();
    }
    ctx.fillStyle = "rgba(255, 255, 255, 0.92)";
    ctx.fillRect(cutX - 1, 0, 2, cellH);
    drawBadge(ctx, "A", 12, 12);
    drawBadge(ctx, "B", Math.max(cutX + 12, cellW - 44), 12);
  } else {
    if (imgB) drawContain(ctx, imgB, 0, 0, cellW, cellH);
    const cutY = Math.round((cellH * settings.split) / 100);
    if (imgA) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, cellW, cutY);
      ctx.clip();
      drawContain(ctx, imgA, 0, 0, cellW, cellH);
      ctx.restore();
    }
    ctx.fillStyle = "rgba(255, 255, 255, 0.92)";
    ctx.fillRect(0, cutY - 1, cellW, 2);
    drawBadge(ctx, "A", 12, 12);
    drawBadge(ctx, "B", 12, Math.max(cutY + 12, cellH - 36));
  }

  const pngBlob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Snapshot encoding failed"))), "image/png"),
  );
  return new Uint8Array(await pngBlob.arrayBuffer());
}
