import { preparedFigure } from "../graphics/SvgFigureImage";

const MAX_SIDE = 4096;
const MAX_PIXELS = 16_777_216;

export function pngSize(width: number, height: number) {
  const scale = Math.min(2, MAX_SIDE / width, MAX_SIDE / height, Math.sqrt(MAX_PIXELS / width / height));
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
}

function dimension(value: string | null) {
  return value && /^\d+(\.\d+)?(px)?$/i.test(value) ? parseFloat(value) : 0;
}

export function diagramDocument(svg: string, doc: Document) {
  const root = preparedFigure(svg, doc) as SVGSVGElement;
  const box = root.getAttribute("viewBox")?.trim().split(/[,\s]+/).map(Number);
  const width = box?.[2] ?? (dimension(root.getAttribute("width")) || 300);
  const height = box?.[3] ?? (dimension(root.getAttribute("height")) || 150);
  if (![width, height].every(n => Number.isFinite(n) && n > 0)) throw new Error("Invalid diagram size");
  if (!box) root.setAttribute("viewBox", "0 0 " + width + " " + height);
  root.style.removeProperty("max-width");
  root.style.removeProperty("width");
  root.style.removeProperty("height");
  const natural = pngSize(width, height);
  root.setAttribute("width", String(Math.min(width, natural.width)));
  root.setAttribute("height", String(Math.min(height, natural.height)));
  const source = new XMLSerializer().serializeToString(root);
  return { width, height, blob: new Blob([source], { type: "image/svg+xml;charset=utf-8" }) };
}

async function rasterize(image: ReturnType<typeof diagramDocument>, doc: Document) {
  const url = URL.createObjectURL(image.blob);
  try {
    const img = doc.createElement("img");
    img.src = url;
    await img.decode();
    const canvas = doc.createElement("canvas");
    const { width, height } = pngSize(image.width, image.height);
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");
    ctx.drawImage(img, 0, 0, width, height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob =>
      blob ? resolve(blob) : reject(new Error("PNG unavailable")), "image/png"));
  } finally { URL.revokeObjectURL(url); }
}

export async function exportDiagram(svg: string, format: "svg" | "png", doc: Document) {
  const image = diagramDocument(svg, doc);
  const blob = format === "png" ? await rasterize(image, doc) : image.blob;
  const anchor = doc.createElement("a");
  anchor.href = URL.createObjectURL(blob);
  anchor.download = "diagram." + format;
  try { anchor.click(); }
  finally { setTimeout(() => URL.revokeObjectURL(anchor.href), 1000); }
}
