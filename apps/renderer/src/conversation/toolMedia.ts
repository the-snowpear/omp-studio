import { toolArguments, toolResultFields } from "./tools/envelope";
import { type ImageMimeType } from "../composer/types";
import { type JsonValue } from "@omp-studio/client-contract";
import { type ToolView, jsonRecord, jsonString, toolSummaryOnly } from "./conversationViewModel";
import { isRasterBase64 } from "../terminalGraphics";
import { jsonNumber } from "./tools/values";
import { toolHeaderFileTarget } from "./filePathMeta";
import { toolKind } from "./tools/registry";

export type ComputerToolMediaItem = {
  key: string;
  image?: JsonValue;
  frame?: { frameId: string; sessionId?: string; toolCallId?: string; agentId?: string };
};

/** Typed frame references and legacy inline screenshots share one identity-based media outlet. */
export function computerToolMedia(tool: ToolView): ComputerToolMediaItem[] {
  const fields = tool.result ? toolResultFields(tool) : toolArguments(tool), data = jsonRecord(tool.result?.data) ?? {};
  const candidates: JsonValue[] = [];
  const add = (value: JsonValue | undefined) => { if (Array.isArray(value)) candidates.push(...value); else if (value !== undefined) candidates.push(value); };
  add(data.media); if (fields.media !== data.media) add(fields.media);
  add(fields.computerFrames);
  if (toolKind(tool) === "computer") { add(fields.frames); add(fields.images); add(fields.screenshot); add(fields.shots); }
  if (Array.isArray(fields.cells)) for (const cell of fields.cells) { const row = jsonRecord(cell); add(row?.media); add(row?.computerFrames); }
  const items = new Map<string, ComputerToolMediaItem>();
  const imageKeys = new Set<string>();
  for (const value of candidates) {
    const row = jsonRecord(value);
    if (!row) continue;
    const reference = jsonRecord(row.computerFrame) ?? row;
    const frameId = jsonString(reference.frameId);
    const image = typeof row.data === "string" && typeof row.mimeType === "string" ? value : undefined;
    if (!frameId && !image) continue;
    const imageKey = image ? `${row.mimeType}:${row.data}` : undefined;
    const key = frameId ? `frame:${frameId}` : `image:${imageKey}`;
    const existing = items.get(key);
    if (existing) { if (image && !existing.image) existing.image = image; continue; }
    if (imageKey && imageKeys.has(imageKey) && !frameId) continue;
    if (imageKey) imageKeys.add(imageKey);
    items.set(key, { key, ...(image ? { image } : {}), ...(frameId ? { frame: {
      frameId, toolCallId: jsonString(reference.toolCallId) ?? tool.toolCallId,
      ...(jsonString(reference.sessionId) ? { sessionId: jsonString(reference.sessionId)! } : {}),
      ...(jsonString(reference.agentId) ? { agentId: jsonString(reference.agentId)! } : {}),
    } } : {}) });
  }
  return [...items.values()];
}

export function hasComputerMedia(tool: ToolView): boolean {
  return toolKind(tool) === "computer" || toolKind(tool) === "eval" && computerToolMedia(tool).some(item => item.frame !== undefined);
}

export type ComputerFrameRef = NonNullable<ComputerToolMediaItem["frame"]>;

/**
 * 一张模型在工具结果里看过的图，供工具行与批次摘要画缩略图。
 *
 * - `inline`：结果里带着字节（Runtime 投影的 `data.media` 等，有大小预算）。
 * - `frame`：电脑工具的帧引用，字节在 Computer 面板里按需读取。
 * - `file`：字节因预算被省略，但工具参数指向一张图片文件，可以打开文件查看。
 * - `omitted`：看过但界面拿不到（超出预算、格式不支持、归档里剥掉了），只计数。
 */
export type ToolImage =
  | { readonly kind: "inline"; readonly key: string; readonly mimeType: ImageMimeType; readonly data: string; readonly url: string; readonly frame?: ComputerFrameRef }
  | { readonly kind: "frame"; readonly key: string; readonly frame: ComputerFrameRef }
  | { readonly kind: "file"; readonly key: string; readonly path: string }
  | { readonly kind: "omitted"; readonly key: string; readonly count: number };

export type ToolImages = { readonly items: readonly ToolImage[]; readonly count: number };

const NO_TOOL_IMAGES: ToolImages = { items: [], count: 0 };

const IMAGE_FILE_PATH = /\.(?:png|jpe?g|gif|webp|bmp|avif|svg)$/i;

// 派生层复用 ToolView 对象（流式期间只有在跑的那张卡换对象），按身份缓存就不会每帧
// 重扫 base64，也不会每帧拼出新的 data: URL 让 <img> 重新解码。
const toolImagesCache = new WeakMap<ToolView, ToolImages>();

export function toolImages(tool: ToolView): ToolImages {
  if (toolSummaryOnly(tool)) return NO_TOOL_IMAGES;
  const cached = toolImagesCache.get(tool);
  if (cached !== undefined) return cached;
  const items: ToolImage[] = [];
  const seen = new Set<string>();
  const pushInline = (value: JsonValue | undefined, frame?: ComputerFrameRef): boolean => {
    const row = jsonRecord(value);
    if (row === undefined || !isRasterBase64(row.data, row.mimeType)) return false;
    const data = row.data, mimeType = row.mimeType as ImageMimeType;
    const key = `${mimeType}:${data.length}:${data.slice(0, 24)}:${data.slice(-24)}`;
    if (seen.has(key)) return true;
    seen.add(key);
    items.push({ kind: "inline", key, mimeType, data, url: `data:${mimeType};base64,${data}`, ...(frame === undefined ? {} : { frame }) });
    return true;
  };
  const data = jsonRecord(tool.result?.data);
  if (hasComputerMedia(tool)) {
    for (const media of computerToolMedia(tool)) {
      if (media.image !== undefined && pushInline(media.image, media.frame)) continue;
      if (media.frame !== undefined) items.push({ kind: "frame", key: media.key, frame: media.frame });
    }
  } else {
    const fields = tool.result ? toolResultFields(tool) : toolArguments(tool);
    const each = (value: JsonValue | undefined) => {
      if (Array.isArray(value)) for (const entry of value) pushInline(entry);
      else pushInline(value);
    };
    each(data?.media);
    each(fields.media);
    each(fields.image);
    each(fields.images);
    each(fields.screenshot);
    if (typeof fields.screenshotData === "string") pushInline({ data: fields.screenshotData, mimeType: fields.mimeType ?? null });
  }
  const summary = tool.result?.mediaSummary;
  const missingFrames = summary ? Math.max(0, summary.frameRefTotal - items.filter(item => "frame" in item && item.frame).length) : 0;
  let omitted = (summary?.omittedCount ?? jsonNumber(data?.mediaOmitted) ?? (data?.omitted === "image" ? 1 : 0)) + missingFrames;
  if (omitted > 0 && items.length === 0) {
    const kind = toolKind(tool);
    const path = kind === "read" || kind === "inspect_image" ? toolHeaderFileTarget(tool)?.meta.path : undefined;
    if (path !== undefined && IMAGE_FILE_PATH.test(path)) {
      items.push({ kind: "file", key: `file:${path}`, path });
      omitted -= 1;
    }
  }
  if (omitted > 0) items.push({ kind: "omitted", key: "omitted", count: omitted });
  const result = items.length === 0
    ? NO_TOOL_IMAGES
    : { items, count: items.reduce((total, item) => total + (item.kind === "omitted" ? item.count : 1), 0) };
  toolImagesCache.set(tool, result);
  return result;
}
