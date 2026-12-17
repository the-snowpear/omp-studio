import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ImagePreview, type ImagePreviewSubject } from "../composer/ImagePreview";
import { useComputerLink } from "../computer/links";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { usePreviewMode } from "../preview/PreviewContext";
import type { ToolImage } from "./toolMedia";
import "./toolImageThumbs.css";

/** 一张缩略图与它的显示名；`activate` 处理没有内联字节的那几类（打开文件、展开所在卡片）。 */
export type ToolImageEntry = {
  readonly image: ToolImage;
  readonly label: string;
  readonly activate?: () => void;
};

/** 与子代理悬停预览同一节奏：指针停稳再弹，扫过一串缩略图时不闪。 */
const PEEK_DELAY_MS = 300;
const PEEK_GAP = 8;

function entryCount(entry: ToolImageEntry): number {
  return entry.image.kind === "omitted" ? entry.image.count : 1;
}

function hint(entry: ToolImageEntry, zh: boolean, canOpenComputer: boolean): string {
  const image = entry.image;
  if (image.kind === "inline") return zh ? "点击查看大图" : "Click to view full size";
  if (image.kind === "frame") {
    return canOpenComputer
      ? (zh ? "执行截图 · 点击在电脑中查看" : "Execution frame · Click to view in Computer")
      : (zh ? "执行截图" : "Execution frame");
  }
  if (image.kind === "file") {
    return zh ? "图片未随对话传输 · 点击打开文件" : "Image not sent with the conversation · Click to open the file";
  }
  return zh
    ? `${image.count} 张图片超出大小限制、格式不受支持或未随记录保存`
    : `${image.count} ${image.count === 1 ? "image" : "images"} not shown: over the size limit, unsupported, or not kept in history`;
}

function ariaLabel(entry: ToolImageEntry, zh: boolean, interactive: boolean): string {
  const image = entry.image;
  if (image.kind === "omitted") {
    return zh ? `${image.count} 张图片未在界面中显示` : `${image.count} ${image.count === 1 ? "image" : "images"} not shown`;
  }
  if (!interactive) return entry.label;
  if (image.kind === "inline") return zh ? `${entry.label}，查看大图` : `${entry.label}, view full size`;
  if (image.kind === "frame") return zh ? `${entry.label}，在电脑中查看` : `${entry.label}, view in Computer`;
  return zh ? `${entry.label}，打开文件` : `${entry.label}, open file`;
}

function glyph(image: ToolImage): ReactNode {
  if (image.kind === "inline") return <img src={image.url} alt="" draggable={false} decoding="async" />;
  return <Icon name={image.kind === "frame" ? "monitor" : image.kind === "file" ? "image" : "eye-off"} extra="sm" />;
}

/**
 * 悬停预览：挂在缩略图所在窗口的 body 上（对话可能在独立系统窗口里），定位读锚点。
 * 画框尺寸固定，图片加载前后高度不变，所以布局只量一次。`pointer-events: none`，
 * 它不会抢走缩略图的悬停。
 */
function ThumbPeek({ entry, anchor, zh, canOpenComputer }: { entry: ToolImageEntry; anchor: HTMLElement; zh: boolean; canOpenComputer: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const view = anchor.ownerDocument.defaultView ?? window;
    const box = anchor.getBoundingClientRect();
    const own = element.getBoundingClientRect();
    const above = box.top - own.height - PEEK_GAP >= PEEK_GAP;
    const top = above ? box.top - own.height - PEEK_GAP : Math.min(box.bottom + PEEK_GAP, view.innerHeight - own.height - PEEK_GAP);
    const left = Math.max(PEEK_GAP, Math.min(box.right - own.width, view.innerWidth - own.width - PEEK_GAP));
    element.style.top = `${Math.max(PEEK_GAP, top)}px`;
    element.style.left = `${left}px`;
    // 锚点在下方时从下往上长出来，在上方时往下落。
    element.style.setProperty("--pop-from", above ? "1" : "-1");
    element.dataset.placed = "true";
  }, [anchor, entry]);
  const image = entry.image;
  return createPortal(
    <div ref={ref} className="tool-thumb-peek" data-kind={image.kind} aria-hidden="true">
      <div className="tool-thumb-peek-frame">
        {image.kind === "inline"
          ? <img src={image.url} alt="" draggable={false} decoding="async" />
          : <Icon name={image.kind === "frame" ? "monitor" : image.kind === "file" ? "image" : "eye-off"} />}
      </div>
      <div className="tool-thumb-peek-caption">
        <span className="tool-thumb-peek-name">{image.kind === "file" ? image.path : entry.label}</span>
        <span className="tool-thumb-peek-hint">{hint(entry, zh, canOpenComputer)}</span>
      </div>
    </div>,
    anchor.ownerDocument.body,
  );
}

/**
 * 工具行 / 批次摘要上的「模型看过的图」缩略条。高度不超过所在行的行盒，
 * 挂上或卸下都不改变行高（虚拟列表的行高缓存与卡片展开过渡因此不受影响）。
 * 点击不冒泡到行：缩略图打开图片，行本身仍负责展开 / 收起。
 */
export function ToolImageThumbs({ entries, variant, max = 3 }: {
  entries: readonly ToolImageEntry[];
  variant: "row" | "summary";
  max?: number;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { preview } = usePreviewMode();
  const openComputer = useComputerLink();
  const [peek, setPeek] = useState<{ readonly index: number; readonly anchor: HTMLElement } | null>(null);
  const [viewing, setViewing] = useState<ImagePreviewSubject | null>(null);
  const timer = useRef<{ view: Window; id: number } | null>(null);
  const cancelTimer = () => {
    if (timer.current) timer.current.view.clearTimeout(timer.current.id);
    timer.current = null;
  };
  useEffect(() => cancelTimer, []);
  useEffect(() => {
    if (peek === null) return;
    const view = peek.anchor.ownerDocument.defaultView ?? window;
    const close = () => setPeek(null);
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    view.addEventListener("scroll", close, true);
    view.addEventListener("keydown", onKey, true);
    view.addEventListener("blur", close);
    return () => {
      view.removeEventListener("scroll", close, true);
      view.removeEventListener("keydown", onKey, true);
      view.removeEventListener("blur", close);
    };
  }, [peek]);
  if (entries.length === 0) return null;
  const shown = entries.slice(0, max);
  const total = entries.reduce((sum, entry) => sum + entryCount(entry), 0);
  const rest = total - shown.reduce((sum, entry) => sum + entryCount(entry), 0);
  const open = (entry: ToolImageEntry) => {
    const image = entry.image;
    if (image.kind === "inline") setViewing({ url: image.url, label: entry.label, mimeType: image.mimeType, data: image.data });
    else if (image.kind === "frame" && openComputer) openComputer(image.frame);
    else entry.activate?.();
  };
  const group = zh ? `查看的图片，共 ${total} 张` : `${total} ${total === 1 ? "image" : "images"} viewed`;
  return (
    <span className="tool-thumbs" data-variant={variant} role="group" aria-label={group}>
      {shown.map((entry, index) => {
        const image = entry.image;
        const interactive = image.kind === "inline" || (image.kind === "frame" && openComputer !== undefined) || entry.activate !== undefined;
        const common = {
          className: `tool-thumb is-${image.kind}`,
          "aria-label": ariaLabel(entry, zh, interactive),
          onPointerEnter: (event: ReactPointerEvent<HTMLElement>) => {
            if (event.pointerType === "touch") return;
            cancelTimer();
            const anchor = event.currentTarget;
            const view = anchor.ownerDocument.defaultView ?? window;
            timer.current = { view, id: view.setTimeout(() => setPeek({ index, anchor }), PEEK_DELAY_MS) };
          },
          onPointerLeave: () => { cancelTimer(); setPeek(null); },
        };
        return interactive ? (
          <button
            key={image.key}
            type="button"
            {...common}
            onFocus={(event) => { cancelTimer(); setPeek({ index, anchor: event.currentTarget }); }}
            onBlur={() => setPeek(null)}
            onClick={(event) => {
              event.stopPropagation();
              cancelTimer();
              setPeek(null);
              open(entry);
            }}
          >
            {glyph(image)}
          </button>
        ) : (
          <span key={image.key} role="img" {...common}>{glyph(image)}</span>
        );
      })}
      {rest > 0 ? <span className="tool-thumbs-more" aria-hidden="true">+{rest}</span> : null}
      {peek !== null && shown[peek.index] !== undefined
        ? <ThumbPeek entry={shown[peek.index]!} anchor={peek.anchor} zh={zh} canOpenComputer={openComputer !== undefined} />
        : null}
      {viewing !== null ? <ImagePreview image={viewing} actionsEnabled={!preview} onClose={() => setViewing(null)} /> : null}
    </span>
  );
}
