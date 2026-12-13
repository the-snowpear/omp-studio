import { filePanelDrop } from "./fileCapsule";
import type { FilePanelDescriptor } from "../dock/types";
import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent, type SetStateAction, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import {
  ANNOTATION_COLORS,
  ANNOTATION_SIZES,
  annotationMetrics,
  clampAnnotationCoord,
  createArrowOp,
  createRectOp,
  renderAnnotations,
  type AnnotationOp,
  type AnnotationPoint,
  type AnnotationSizePreset,
  type AnnotationTool,
} from "../composer/imageAnnotation";
import { surfaceWindow, useSurfaceDocument } from "../dock/SurfaceContext";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { isPrimaryModifier } from "../keyboard/shortcuts";
import { useRowMenuAnchor } from "../menus";
import {
  clampCrop,
  clampZoom,
  fitAspect,
  normalizeRotation,
  outputSize,
  renderEditedImage,
  resizeCrop,
  toFramePoint,
  toSourcePoint,
  transformCrop,
  transformedSize,
  type CropHandle,
  type ImageCrop,
  type ImageSize,
  type ImageTransform,
} from "./imageEdit";

/** Everything the header tools and the canvas share. Lives above both so hiding the window keeps the edits. */
export type ImageView = ImageTransform & {
  /** Source pixels, known once the image has loaded. */
  readonly natural: ImageSize | null;
  /** Fixed zoom; null fits the window. */
  readonly scale: number | null;
  /** Scale that currently fits the window; the header readout needs it while `scale` is null. */
  readonly fit: number;
  readonly crop: ImageCrop | null;
  readonly ops: readonly AnnotationOp[];
  readonly tool: AnnotationTool | null;
  readonly color: string;
  readonly sizePreset: AnnotationSizePreset;
  readonly cropping: boolean;
  readonly cropDraft: ImageCrop | null;
  readonly aspect: number | null;
};

export const INITIAL_IMAGE_VIEW: ImageView = {
  natural: null,
  scale: null,
  fit: 1,
  rotation: 0,
  flipH: false,
  flipV: false,
  crop: null,
  ops: [],
  tool: null,
  color: ANNOTATION_COLORS[0]!.value,
  sizePreset: "medium",
  cropping: false,
  cropDraft: null,
  aspect: null,
};

/** View state resets when the file behind it changes, never on a plain reload. */
export function useImageView(resetKey: string) {
  const [view, setView] = useState(INITIAL_IMAGE_VIEW);
  useEffect(() => setView(INITIAL_IMAGE_VIEW), [resetKey]);
  return [view, setView] as const;
}

const STAGE_PADDING = 16;
const MAX_OVERLAY_SIDE = 4096;
const CROP_HANDLES: readonly CropHandle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const ASPECTS: ReadonlyArray<{ readonly id: string; readonly label: { readonly zh: string; readonly en: string }; readonly value: number | null }> = [
  { id: "free", label: { zh: "自由", en: "Free" }, value: null },
  { id: "square", label: { zh: "1:1", en: "1:1" }, value: 1 },
  { id: "wide", label: { zh: "16:9", en: "16:9" }, value: 16 / 9 },
  { id: "classic", label: { zh: "4:3", en: "4:3" }, value: 4 / 3 },
];
const TOOLS: ReadonlyArray<{ readonly id: AnnotationTool; readonly icon: "pencil" | "box" | "arrow" | "type"; readonly label: string }> = [
  { id: "pen", icon: "pencil", label: "composer.imageAnnotate.toolPen" },
  { id: "rect", icon: "box", label: "composer.imageAnnotate.toolRect" },
  { id: "arrow", icon: "arrow", label: "composer.imageAnnotate.toolArrow" },
  { id: "text", icon: "type", label: "composer.imageAnnotate.toolText" },
];
const SIZE_LABELS: Record<AnnotationSizePreset, string> = { small: "composer.imageAnnotate.sizeSmall", medium: "composer.imageAnnotate.sizeMedium", large: "composer.imageAnnotate.sizeLarge" };

/** Zoom controls and the edit popover, rendered into the file header's action row. */
export function ImageHeaderTools({ url, name, jpeg, view, onView, preview, marks, onNotice }: {
  url: string; name: string; jpeg: boolean; view: ImageView; onView: Dispatch<SetStateAction<ImageView>>; preview: boolean; marks: boolean; onNotice: (notice: string) => void;
}) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const document = useSurfaceDocument(), window = surfaceWindow(document);
  const [open, setOpen] = useState(false), [busy, setBusy] = useState<"copy" | "save" | null>(null);
  const { buttonRef, menuRef, anchor } = useRowMenuAnchor(open, null, window);
  const chrome = window.ompStudioChrome;
  const exportReason = preview ? (marks ? (zh ? "预览演示中不可用" : "Unavailable in preview demo") : undefined) : !chrome?.copyImage && !chrome?.saveImage ? (zh ? "仅桌面工作台可用" : "Available in desktop app only") : undefined;
  const percent = Math.round((view.scale ?? view.fit) * 100);
  const edited = view.rotation !== 0 || view.flipH || view.flipV || view.crop !== null || view.ops.length > 0;
  const exported = view.natural ? outputSize(view.natural, view, view.crop) : null;

  const zoom = (factor: number) => onView(current => ({ ...current, scale: clampZoom((current.scale ?? current.fit) * factor) }));
  const transform = (change: { rotation?: number; flipH?: boolean; flipV?: boolean }) => onView(current => {
    const frame = current.natural ? transformedSize(current.natural, current.rotation) : null;
    const delta = { rotation: change.rotation ?? 0, flipH: !!change.flipH, flipV: !!change.flipV };
    const swapFlipAxes = normalizeRotation(current.rotation) % 180 !== 0;
    return {
      ...current,
      rotation: current.rotation + delta.rotation,
      flipH: (swapFlipAxes ? delta.flipV : delta.flipH) ? !current.flipH : current.flipH,
      flipV: (swapFlipAxes ? delta.flipH : delta.flipV) ? !current.flipV : current.flipV,
      crop: frame && current.crop ? transformCrop(current.crop, frame, delta) : current.crop,
      cropping: false,
      cropDraft: null,
    };
  });
  const startCrop = () => onView(current => {
    const frame = current.natural ? transformedSize(current.natural, current.rotation) : null;
    if (!frame) return current;
    const base = current.crop ?? { x: frame.width * 0.1, y: frame.height * 0.1, width: frame.width * 0.8, height: frame.height * 0.8 };
    return { ...current, tool: null, cropping: true, cropDraft: fitAspect(base, frame, current.aspect) };
  });
  const setAspect = (aspect: number | null) => onView(current => {
    const frame = current.natural ? transformedSize(current.natural, current.rotation) : null;
    return { ...current, aspect, cropDraft: frame && current.cropDraft ? fitAspect(current.cropDraft, frame, aspect) : current.cropDraft };
  });
  const setTool = (tool: AnnotationTool) => onView(current => ({ ...current, cropping: false, cropDraft: null, tool: current.tool === tool ? null : tool }));
  const undo = () => onView(current => current.ops.length > 0 ? { ...current, ops: current.ops.slice(0, -1) } : current);
  const close = () => { setOpen(false); onView(current => ({ ...current, tool: null, cropping: false, cropDraft: null })); };

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !buttonRef.current?.contains(target) && !buttonRef.current?.closest(".file-pane")?.contains(target)) close();
    };
    const key = (event: KeyboardEvent) => {
      // The canvas text draft owns Escape and undo while it has focus.
      if (event.target instanceof window.HTMLTextAreaElement) return;
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
      else if (isPrimaryModifier(event) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "z") { event.preventDefault(); event.stopPropagation(); undo(); }
    };
    const blur = () => close();
    window.addEventListener("mousedown", outside); window.addEventListener("keydown", key, true); window.addEventListener("blur", blur);
    return () => { window.removeEventListener("mousedown", outside); window.removeEventListener("keydown", key, true); window.removeEventListener("blur", blur); };
  }, [open, window, onView]);

  const run = async (action: "copy" | "save") => {
    if (busy || preview || exportReason || !chrome) return;
    setBusy(action);
    try {
      const { mime, bytes } = await renderEditedImage({ url, jpeg, transform: { rotation: view.rotation, flipH: view.flipH, flipV: view.flipV }, crop: view.crop, ops: view.ops, document });
      const result = action === "copy" ? await chrome.copyImage({ mime, bytes }) : await chrome.saveImage({ mime, bytes, suggestedName: `${name.replace(/\.[^.]+$/, "")}-edited.${jpeg ? "jpg" : "png"}` });
      if (result.ok) onNotice(action === "copy" ? (zh ? "已复制图片" : "Image copied") : (zh ? "已保存图片" : "Image saved"));
      else if ("cancelled" in result && result.cancelled) onNotice(zh ? "已取消保存" : "Save cancelled");
      else if ("message" in result) onNotice(result.message);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "";
      onNotice(reason === "too-large" ? (zh ? "图片过大，无法导出" : "Image is too large to export")
        : zh ? `${action === "copy" ? "复制" : "保存"}图片失败${reason ? `：${reason}` : "，请重试。"}` : `Failed to ${action === "copy" ? "copy" : "save"} image${reason ? `: ${reason}` : ". Try again."}`);
    } finally { setBusy(null); }
  };

  return <>
    <div className="file-image-tools">
      <span className="file-seg">
        <button type="button" className={view.scale === null ? "active" : ""} onClick={() => onView(current => ({ ...current, scale: null }))} data-tip={zh ? "适应窗口" : "Fit to window"}><Icon name="expand" extra="sm" /><span className="file-seg-label">{zh ? "适应" : "Fit"}</span></button>
        <button type="button" className={view.scale === 1 ? "active" : ""} onClick={() => onView(current => ({ ...current, scale: 1 }))} data-tip={zh ? "实际大小" : "Actual size"}>1:1</button>
      </span>
      <span className="file-zoom">
        <button type="button" aria-label={zh ? "缩小" : "Zoom out"} data-tip={zh ? "缩小" : "Zoom out"} disabled={percent <= Math.round(clampZoom(0) * 100)} onClick={() => zoom(1 / 1.25)}>−</button>
        <span>{percent}%</span>
        <button type="button" aria-label={zh ? "放大" : "Zoom in"} data-tip={zh ? "放大" : "Zoom in"} disabled={percent >= Math.round(clampZoom(1e9) * 100)} onClick={() => zoom(1.25)}>+</button>
      </span>
      <button ref={buttonRef} type="button" className={`icon-btn file-tool file-edit-toggle${open ? " is-active" : ""}`} aria-expanded={open} aria-haspopup="dialog" aria-label={zh ? "编辑图片" : "Edit image"} data-tip={zh ? "编辑图片：旋转、裁剪、标注、导出" : "Edit image: rotate, crop, annotate, export"} onClick={() => setOpen(value => !value)}><Icon name="pencil" extra="sm" /><span>{zh ? "编辑" : "Edit"}</span></button>
    </div>
    {open ? createPortal(
      <div ref={menuRef} className="menu file-image-editor" role="dialog" aria-label={zh ? "编辑图片" : "Edit image"} style={{ top: anchor.top, left: anchor.left }}>
        <section className="file-editor-section">
          <span className="file-menu-label">{zh ? "变换" : "Transform"}</span>
          <div className="file-editor-row" role="group" aria-label={zh ? "变换" : "Transform"}>
            <button type="button" className="icon-btn" aria-label={zh ? "向左旋转 90°" : "Rotate left 90°"} data-tip={zh ? "向左旋转 90°" : "Rotate left 90°"} onClick={() => transform({ rotation: -90 })}><Icon name="rotate-left" extra="sm" /></button>
            <button type="button" className="icon-btn" aria-label={zh ? "向右旋转 90°" : "Rotate right 90°"} data-tip={zh ? "向右旋转 90°" : "Rotate right 90°"} onClick={() => transform({ rotation: 90 })}><Icon name="rotate" extra="sm" /></button>
            <button type="button" className={`icon-btn${view.flipH ? " active" : ""}`} aria-pressed={view.flipH} aria-label={zh ? "水平翻转" : "Flip horizontal"} data-tip={zh ? "水平翻转" : "Flip horizontal"} onClick={() => transform({ flipH: true })}><Icon name="flip-h" extra="sm" /></button>
            <button type="button" className={`icon-btn${view.flipV ? " active" : ""}`} aria-pressed={view.flipV} aria-label={zh ? "垂直翻转" : "Flip vertical"} data-tip={zh ? "垂直翻转" : "Flip vertical"} onClick={() => transform({ flipV: true })}><Icon name="flip-v" extra="sm" /></button>
          </div>
        </section>
        <section className="file-editor-section">
          <span className="file-menu-label">{zh ? "裁剪" : "Crop"}</span>
          {view.cropping ? <>
            <span className="seg file-editor-aspects" role="radiogroup" aria-label={zh ? "裁剪比例" : "Crop aspect"}>
              {ASPECTS.map(option => <button key={option.id} type="button" role="radio" aria-checked={view.aspect === option.value} className={view.aspect === option.value ? "active" : ""} onClick={() => setAspect(option.value)}>{zh ? option.label.zh : option.label.en}</button>)}
            </span>
            <div className="file-editor-row">
              <button type="button" className="btn small primary" disabled={!view.cropDraft} onClick={() => onView(current => ({ ...current, cropping: false, crop: current.cropDraft, cropDraft: null, scale: null }))}><Icon name="check" extra="sm" />{zh ? "应用" : "Apply"}</button>
              <button type="button" className="btn small outline" onClick={() => onView(current => ({ ...current, cropping: false, cropDraft: null }))}>{zh ? "取消" : "Cancel"}</button>
            </div>
          </> : <div className="file-editor-row">
            <button type="button" className="btn small outline" disabled={!view.natural} onClick={startCrop}><Icon name="crop" extra="sm" />{view.crop ? (zh ? "重新裁剪" : "Crop again") : zh ? "裁剪" : "Crop"}</button>
          </div>}
        </section>
        <section className="file-editor-section">
          <span className="file-menu-label">{zh ? "标注" : "Annotate"}</span>
          <div className="file-editor-row" role="group" aria-label={t("composer.imageAnnotate.toolsAria")}>
            {TOOLS.map(tool => <button key={tool.id} type="button" className="icon-btn file-editor-tool" aria-pressed={view.tool === tool.id} aria-label={t(tool.label)} data-tip={t(tool.label)} disabled={!view.natural} onClick={() => setTool(tool.id)}><Icon name={tool.icon} extra="sm" /></button>)}
            <button type="button" className="icon-btn file-editor-undo" aria-label={t("composer.imageAnnotate.undo")} data-tip={t("composer.imageAnnotate.undo")} disabled={view.ops.length === 0} onClick={undo}><Icon name="undo" extra="sm" /></button>
          </div>
          <div className="file-editor-row" role="group" aria-label={t("composer.imageAnnotate.colorsAria")}>
            {ANNOTATION_COLORS.map(entry => <button key={entry.id} type="button" className="file-editor-swatch" style={{ backgroundColor: entry.value }} aria-pressed={view.color.toLowerCase() === entry.value.toLowerCase()} aria-label={t(`composer.imageAnnotate.colorNames.${entry.id}`)} data-tip={t(`composer.imageAnnotate.colorNames.${entry.id}`)} onClick={() => onView(current => ({ ...current, color: entry.value }))} />)}
          </div>
          <div className="file-editor-row" role="group" aria-label={t("composer.imageAnnotate.sizesAria")}>
            {ANNOTATION_SIZES.map(preset => <button key={preset} type="button" className="file-editor-size" aria-pressed={view.sizePreset === preset} aria-label={t(SIZE_LABELS[preset])} data-tip={t(SIZE_LABELS[preset])} onClick={() => onView(current => ({ ...current, sizePreset: preset }))}><span className="file-editor-size-dot" data-size={preset} aria-hidden="true" /></button>)}
          </div>
        </section>
        <section className="file-editor-section">
          <span className="file-menu-label">{zh ? "导出" : "Export"}{exported ? <i className="file-editor-meta">{exported.width} × {exported.height}</i> : null}</span>
          <div className="file-editor-row">
            <button type="button" className="btn small outline" disabled={busy !== null || preview || !chrome?.copyImage} onClick={() => void run("copy")}><Icon name="copy" extra="sm" />{busy === "copy" ? (zh ? "复制中…" : "Copying…") : zh ? "复制" : "Copy"}</button>
            <button type="button" className="btn small outline" disabled={busy !== null || preview || !chrome?.saveImage} onClick={() => void run("save")}><Icon name="save" extra="sm" />{busy === "save" ? (zh ? "保存中…" : "Saving…") : zh ? "另存为…" : "Save as…"}</button>
            <button type="button" className="btn small outline file-editor-reset" disabled={!edited} onClick={() => onView(current => ({ ...INITIAL_IMAGE_VIEW, natural: current.natural, fit: current.fit }))}><Icon name="refresh" extra="sm" />{zh ? "复位" : "Reset"}</button>
          </div>
        </section>
        <p className="file-editor-hint">{exportReason ?? (view.cropping ? (zh ? "拖动选框或手柄调整范围；应用后才会裁剪。" : "Drag the frame or its handles; the crop applies when you confirm.")
          : view.tool ? (zh ? "在图片上拖动即可绘制；再点一次工具恢复拖动平移。" : "Drag on the image to draw; click the tool again to pan.")
            : zh ? "变换、裁剪和标注只改视图，不会写回原文件。" : "Transform, crop and annotations change the view only; the file on disk is untouched.")}</p>
      </div>,
      document.body,
    ) : null}
  </>;
}

type PanDrag = { readonly drop?: ReturnType<typeof filePanelDrop>; readonly kind: "pan"; readonly pointerId: number; readonly x: number; readonly y: number; readonly left: number; readonly top: number };
type DrawDrag = { readonly kind: "draw"; readonly pointerId: number; readonly tool: "pen" | "rect" | "arrow"; readonly color: string; readonly strokeWidth: number; points: AnnotationPoint[] };
type CropDrag = { readonly kind: "crop"; readonly pointerId: number; readonly mode: CropHandle | "move" | "new"; readonly start: AnnotationPoint; readonly origin: ImageCrop };
type Drag = PanDrag | DrawDrag | CropDrag;

function draftOp(drag: DrawDrag): AnnotationOp | null {
  if (drag.tool === "pen") return { kind: "pen", color: drag.color, strokeWidth: drag.strokeWidth, points: drag.points };
  const start = drag.points[0]!, end = drag.points[drag.points.length - 1]!;
  return drag.tool === "rect" ? createRectOp(drag.color, drag.strokeWidth, start, end) : createArrowOp(drag.color, drag.strokeWidth, start, end);
}

/** The image itself: zoom, pan, and the drawing / crop surfaces the edit popover turns on. */
export function ImagePane({ url, name, view, onView, onInfo, descriptor }: {
  descriptor?: FilePanelDescriptor;
  url: string; name: string; view: ImageView; onView: Dispatch<SetStateAction<ImageView>>; onInfo: (info: string) => void;
}) {
  const { t, resolvedLanguage } = useI18n();
  const document = useSurfaceDocument(), window = surfaceWindow(document);
  const viewport = useRef<HTMLDivElement>(null), stage = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), textInput = useRef<HTMLTextAreaElement>(null);
  const drag = useRef<Drag | null>(null);
  const [viewportSize, setViewportSize] = useState<ImageSize>({ width: 0, height: 0 });
  const [draft, setDraft] = useState<AnnotationOp | null>(null);
  const [textDraft, setTextDraft] = useState<{ readonly x: number; readonly y: number; readonly value: string } | null>(null);
  const natural = view.natural, frame = natural ? transformedSize(natural, view.rotation) : null;
  // Cropping edits the whole frame; otherwise the committed crop is what is on screen.
  const visible: ImageCrop | null = frame ? (view.cropping || !view.crop ? { x: 0, y: 0, width: frame.width, height: frame.height } : view.crop) : null;
  const fit = visible && viewportSize.width > 0 && viewportSize.height > 0 ? Math.min(1, (viewportSize.width - STAGE_PADDING * 2) / visible.width, (viewportSize.height - STAGE_PADDING * 2) / visible.height) : 1;
  const scale = view.scale ?? view.fit;
  const metrics = annotationMetrics(view.sizePreset, natural?.width ?? 1000, natural?.height ?? 1000);
  const rotation = normalizeRotation(view.rotation), flip = `rotate(${rotation}deg) scale(${view.flipH ? -1 : 1}, ${view.flipV ? -1 : 1})`;
  const sourceBox = natural && frame ? { left: (frame.width - natural.width) / 2 * scale, top: (frame.height - natural.height) / 2 * scale, width: natural.width * scale, height: natural.height * scale, transform: flip } : undefined;

  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const measure = () => {
      const width = element.clientWidth, height = element.clientHeight;
      setViewportSize(previous => previous.width === width && previous.height === height ? previous : { width, height });
    };
    measure();
    const observer = window.ResizeObserver ? new window.ResizeObserver(measure) : null;
    observer?.observe(element);
    return () => observer?.disconnect();
  }, [window]);

  useEffect(() => { onView(current => current.fit === fit ? current : { ...current, fit }); }, [fit, onView]);

  // Rotation, flips and crop change what is on screen; keep the middle of it in view.
  useEffect(() => {
    const element = viewport.current;
    if (element) { element.scrollLeft = (element.scrollWidth - element.clientWidth) / 2; element.scrollTop = (element.scrollHeight - element.clientHeight) / 2; }
  }, [view.rotation, view.flipH, view.flipV, view.crop, view.cropping]);

  useEffect(() => {
    setDraft(null);
    return () => {
      if (drag.current?.kind === "pan") drag.current.drop?.clear();
      drag.current = null;
    };
  }, [view.tool, view.cropping, url]);
  useEffect(() => { if (textDraft !== null) textInput.current?.focus(); }, [textDraft?.x, textDraft?.y]);

  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element || !natural) return;
    const ratio = Math.min(scale * (window.devicePixelRatio || 1), MAX_OVERLAY_SIDE / Math.max(natural.width, natural.height));
    const width = Math.max(1, Math.round(natural.width * ratio)), height = Math.max(1, Math.round(natural.height * ratio));
    if (element.width !== width) element.width = width;
    if (element.height !== height) element.height = height;
    const context = element.getContext("2d");
    if (!context) return;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, width, height);
    context.setTransform(width / natural.width, 0, 0, height / natural.height, 0, 0);
    renderAnnotations(context, draft ? [...view.ops, draft] : view.ops);
  }, [natural, scale, view.ops, draft, window]);

  /** Pointer position in transformed natural pixels of the frame. */
  const framePoint = (event: PointerEvent<HTMLDivElement>): AnnotationPoint | null => {
    const element = stage.current;
    if (!element || !frame || !visible) return null;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: clampAnnotationCoord((event.clientX - rect.left) / rect.width * visible.width + visible.x, 0, frame.width),
      y: clampAnnotationCoord((event.clientY - rect.top) / rect.height * visible.height + visible.y, 0, frame.height),
    };
  };

  const commitText = () => {
    const current = textDraft;
    if (!current) return;
    const text = current.value.trim();
    if (text) onView(state => ({ ...state, ops: [...state.ops, { kind: "text", color: view.color, fontSize: metrics.fontSize, x: current.x, y: current.y, text }] }));
    setTextDraft(null);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || event.target instanceof window.HTMLTextAreaElement) return;
    const element = event.currentTarget;
    if (view.cropping && frame) {
      const point = framePoint(event);
      if (!point) return;
      const mode = (event.target instanceof window.Element ? (event.target as HTMLElement).dataset.crop : undefined) as CropHandle | "move" | undefined;
      drag.current = { kind: "crop", pointerId: event.pointerId, mode: mode ?? "new", start: point, origin: mode && view.cropDraft ? view.cropDraft : { x: point.x, y: point.y, width: 0, height: 0 } };
      if (!mode) onView(current => ({ ...current, cropDraft: { x: point.x, y: point.y, width: 0, height: 0 } }));
      element.setPointerCapture?.(event.pointerId);
      event.preventDefault();
      return;
    }
    if (view.tool && natural) {
      const point = framePoint(event);
      if (!point) return;
      const source = toSourcePoint(point.x, point.y, natural, view);
      if (view.tool === "text") {
        event.preventDefault();
        if (textDraft) commitText();
        else setTextDraft({ x: clampAnnotationCoord(source.x, 0, Math.max(0, natural.width - metrics.fontSize * 2)), y: clampAnnotationCoord(source.y, 0, Math.max(0, natural.height - metrics.fontSize * 1.4)), value: "" });
        return;
      }
      if (textDraft) commitText();
      const next: DrawDrag = { kind: "draw", pointerId: event.pointerId, tool: view.tool, color: view.color, strokeWidth: metrics.strokeWidth, points: [source] };
      drag.current = next;
      setDraft(draftOp(next));
      element.setPointerCapture?.(event.pointerId);
      event.preventDefault();
      return;
    }
    const drop = descriptor && filePanelDrop(document, descriptor, resolvedLanguage === "zh");
    drag.current = { kind: "pan", drop, pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: element.scrollLeft, top: element.scrollTop };
    element.setPointerCapture?.(event.pointerId);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    if (current.kind === "pan") {
      if (current.drop?.hover({ x: event.clientX, y: event.clientY })) return;
      event.currentTarget.scrollLeft = current.left - event.clientX + current.x;
      event.currentTarget.scrollTop = current.top - event.clientY + current.y;
      return;
    }
    const point = framePoint(event);
    if (!point || !natural || !frame) return;
    if (current.kind === "crop") {
      const dx = point.x - current.start.x, dy = point.y - current.start.y;
      const next = current.mode === "new"
        ? fitAspect({ x: Math.min(current.start.x, point.x), y: Math.min(current.start.y, point.y), width: Math.abs(dx), height: Math.abs(dy) }, frame, view.aspect)
        : current.mode === "move" ? clampCrop({ ...current.origin, x: current.origin.x + dx, y: current.origin.y + dy }, frame)
          : resizeCrop(current.origin, current.mode, dx, dy, frame, view.aspect);
      onView(state => ({ ...state, cropDraft: next }));
      return;
    }
    const source = toSourcePoint(point.x, point.y, natural, view);
    if (current.tool === "pen") {
      const last = current.points[current.points.length - 1]!;
      if (Math.hypot(source.x - last.x, source.y - last.y) < 0.5) return;
      current.points.push(source);
      setDraft({ kind: "pen", color: current.color, strokeWidth: current.strokeWidth, points: [...current.points] });
      return;
    }
    current.points = [current.points[0]!, source];
    setDraft(draftOp(current));
  };

  const finish = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture?.(event.pointerId);
    if (current.kind === "pan" && current.drop) {
      if (event.type === "pointerup") {
        const point = { x: event.clientX, y: event.clientY };
        current.drop.hover(point);
        current.drop.drop(point);
      } else current.drop.clear();
    }
    if (current.kind !== "draw") return;
    const committed = draftOp(current);
    setDraft(null);
    if (committed) onView(state => ({ ...state, ops: [...state.ops, committed] }));
  };

  const onLoad = (event: SyntheticEvent<HTMLImageElement>) => {
    const image = event.currentTarget, width = image.naturalWidth, height = image.naturalHeight;
    if (width <= 0 || height <= 0) return;
    onView(current => current.natural?.width === width && current.natural.height === height ? current : { ...current, natural: { width, height } });
    onInfo(`${width} × ${height}`);
  };
  const textAnchor = textDraft && natural && visible ? toFramePoint(textDraft, natural, view) : null;
  const mode = view.cropping ? "crop" : view.tool ? "draw" : "pan";

  return <div className="file-image">
    <div className="file-image-canvas" ref={viewport} data-mode={mode} onWheel={event => { if (event.ctrlKey || event.metaKey) { event.preventDefault(); onView(current => ({ ...current, scale: clampZoom((current.scale ?? current.fit) * (event.deltaY < 0 ? 1.1 : 1 / 1.1)) })); } }} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}>
      <div className="file-image-stage" ref={stage} style={visible ? { width: visible.width * scale, height: visible.height * scale } : undefined}>
        {natural && frame && visible ? <>
          <div className="file-image-layer" style={{ left: -visible.x * scale, top: -visible.y * scale, width: frame.width * scale, height: frame.height * scale }}>
            <img className="file-image-source" src={url} alt={name} draggable={false} onLoad={onLoad} style={sourceBox} />
            <canvas className="file-image-annotations" ref={canvas} aria-hidden="true" style={sourceBox} />
          </div>
          {view.cropping && view.cropDraft ? <div className="file-image-crop" data-crop="move" style={{ left: (view.cropDraft.x - visible.x) * scale, top: (view.cropDraft.y - visible.y) * scale, width: view.cropDraft.width * scale, height: view.cropDraft.height * scale }}>
            {CROP_HANDLES.map(handle => <span key={handle} className={`file-image-crop-handle is-${handle}`} data-crop={handle} />)}
          </div> : null}
          {textDraft && textAnchor ? <div className="file-image-text" style={{ left: (textAnchor.x - visible.x) * scale, top: (textAnchor.y - visible.y) * scale, transform: `rotate(${rotation}deg)` }}>
            <textarea ref={textInput} className="file-image-text-input" value={textDraft.value} rows={2} placeholder={t("composer.imageAnnotate.textPlaceholder")} aria-label={t("composer.imageAnnotate.textInputAria")} style={{ color: view.color, fontSize: `${Math.max(12, Math.round(metrics.fontSize * scale))}px` }}
              onChange={event => setTextDraft(current => current === null ? null : { ...current, value: event.target.value })}
              onBlur={commitText}
              onKeyDown={(event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); event.stopPropagation(); commitText(); }
                else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setTextDraft(null); }
              }} />
            <span className="file-image-text-hint">{t("composer.imageAnnotate.textHint")}</span>
          </div> : null}
        </> : <img className="file-image-source is-pending" src={url} alt={name} draggable={false} onLoad={onLoad} />}
      </div>
    </div>
  </div>;
}
