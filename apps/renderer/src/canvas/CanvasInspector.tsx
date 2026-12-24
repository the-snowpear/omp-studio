import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import type { CanvasDocument, CanvasNode } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { usePreviewMode } from "../preview/PreviewContext";
import { KIND } from "./kinds";
import {
  captureVideoFrameFile,
  nodeMediaUrl,
  readCompareSettings,
  type CompareSettings,
} from "./mediaClipboard";
import { CompareModeTabs, CompareStage, resolveCompareImages } from "./nodes/CompareNodeFrame";
import { nodeTitle } from "./nodes/NodeFields";

export function CanvasInspector({
  node,
  doc,
  onPatchCompare,
  onSwapCompare,
  onCopyImage,
  onSaveArtifact,
  onSaveCompareSnapshot,
  onCaptureVideoFrame,
  close,
}: {
  node: CanvasNode;
  doc: CanvasDocument;
  onPatchCompare(patch: Partial<CompareSettings>): void;
  onSwapCompare(): void;
  onCopyImage(url: string, mime?: string): void;
  onSaveArtifact(artifactId: string): void;
  onSaveCompareSnapshot(): void;
  onCaptureVideoFrame(file: File): void;
  close(): void;
}) {
  const { t } = useI18n();
  const { preview, marks } = usePreviewMode();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [checker, setChecker] = useState(true);
  const dragRef = useRef<{ id: number; sx: number; sy: number; ox: number; oy: number } | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  const title = nodeTitle(node, t(`canvas.${KIND[node.kind].label}`));
  const mediaUrl = nodeMediaUrl(node.kind, node.artifactId, preview);

  const canSaveArtifact = !preview && !!node.artifactId && !!globalThis.ompStudioChrome?.exportArtifact;
  const demoTip = preview && marks ? t("canvas.demoDisabled") : undefined;

  const onImgPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || scale <= 1) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragRef.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: offset.x, oy: offset.y };
  };
  const onImgPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.id !== e.pointerId) return;
    setOffset({ x: d.ox + (e.clientX - d.sx), y: d.oy + (e.clientY - d.sy) });
  };
  const onImgPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.id !== e.pointerId) return;
    dragRef.current = null;
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };

  const compare = node.kind === "compare" ? resolveCompareImages(node, doc, preview) : null;
  const compareSettings = node.kind === "compare" ? readCompareSettings(node.params) : null;
  const isCurtain = compareSettings?.mode === "curtain-x" || compareSettings?.mode === "curtain-y";

  return (
    <dialog
      ref={dialogRef}
      className="cnv-inspector"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onPointerDown={(e) => {
        if (e.target === dialogRef.current) {
          const box = dialogRef.current.getBoundingClientRect();
          if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) close();
        }
      }}
    >
      <header className="cnv-inspector-head">
        <span className="cnv-tile cnv-tile-sm" style={{ "--k": KIND[node.kind].hue } as CSSProperties} aria-hidden="true">
          <Icon name={KIND[node.kind].icon} extra="sm" />
        </span>
        <h2>{title}</h2>
        {node.name && <small>{node.name}</small>}

        <div className="cnv-inspector-tools">
          {node.kind === "image" && (
            <>
              <button
                type="button"
                className="cnv-icon-btn"
                aria-label={t("canvas.zoomOut")}
                data-tip={t("canvas.zoomOut")}
                onClick={() => setScale((s) => Math.max(0.25, +(s - 0.25).toFixed(2)))}
              >
                <span aria-hidden="true">−</span>
              </button>
              <button
                type="button"
                className="cnv-inspector-pill"
                aria-label={t("canvas.zoomReset")}
                data-tip={t("canvas.zoomReset")}
                onClick={() => {
                  setScale(1);
                  setOffset({ x: 0, y: 0 });
                }}
              >
                {Math.round(scale * 100)}%
              </button>
              <button
                type="button"
                className="cnv-icon-btn"
                aria-label={t("canvas.zoomIn")}
                data-tip={t("canvas.zoomIn")}
                onClick={() => setScale((s) => Math.min(4, +(s + 0.25).toFixed(2)))}
              >
                <span aria-hidden="true">+</span>
              </button>
              <button
                type="button"
                className="cnv-icon-btn"
                aria-pressed={checker}
                aria-label={t("canvas.inspectorChecker")}
                data-tip={t("canvas.inspectorChecker")}
                onClick={() => setChecker((c) => !c)}
              >
                <Icon name="grip-dots" extra="sm" />
              </button>
              {mediaUrl && (
                <button
                  type="button"
                  className="cnv-ghost cnv-inspector-btn"
                  onClick={() => onCopyImage(mediaUrl, node.mimeType)}
                >
                  <Icon name="copy" extra="sm" />
                  {t("canvas.ctxCopyImage")}
                </button>
              )}
              {node.artifactId && (
                <button
                  type="button"
                  className="cnv-ghost cnv-inspector-btn"
                  disabled={!canSaveArtifact}
                  data-tip={!canSaveArtifact ? demoTip : undefined}
                  onClick={() => onSaveArtifact(node.artifactId!)}
                >
                  <Icon name="download" extra="sm" />
                  {t("media.saveAs")}
                </button>
              )}
            </>
          )}

          {node.kind === "video" && (
            <>
              <button
                type="button"
                className="cnv-ghost cnv-inspector-btn"
                disabled={preview}
                data-tip={preview ? demoTip : undefined}
                onClick={async () => {
                  if (!videoRef.current) return;
                  const file = await captureVideoFrameFile(videoRef.current, node.name ?? "video");
                  if (file) {
                    onCaptureVideoFrame(file);
                    close();
                  }
                }}
              >
                <Icon name="camera" extra="sm" />
                {t("canvas.ctxCaptureFrame")}
              </button>
              {node.artifactId && (
                <button
                  type="button"
                  className="cnv-ghost cnv-inspector-btn"
                  disabled={!canSaveArtifact}
                  data-tip={!canSaveArtifact ? demoTip : undefined}
                  onClick={() => onSaveArtifact(node.artifactId!)}
                >
                  <Icon name="download" extra="sm" />
                  {t("media.saveAs")}
                </button>
              )}
            </>
          )}

          {node.kind === "compare" && compareSettings && (
            <>
              <CompareModeTabs inline mode={compareSettings.mode} onSelect={(mode) => onPatchCompare({ mode })} />
              {isCurtain && (
                <button
                  type="button"
                  className="cnv-icon-btn"
                  aria-pressed={compareSettings.hoverFollow}
                  aria-label={t("canvas.compareHoverFollow")}
                  data-tip={t("canvas.compareHoverFollow")}
                  onClick={() => onPatchCompare({ hoverFollow: !compareSettings.hoverFollow })}
                >
                  <Icon name="cursor" extra="sm" />
                </button>
              )}
              <button
                type="button"
                className="cnv-icon-btn"
                aria-label={t("canvas.compareSwap")}
                data-tip={t("canvas.compareSwap")}
                onClick={onSwapCompare}
              >
                <Icon name="flip-h" extra="sm" />
              </button>
              <button
                type="button"
                className="cnv-ghost cnv-inspector-btn"
                disabled={preview || (!compare?.a?.url && !compare?.b?.url)}
                data-tip={preview ? demoTip : undefined}
                onClick={onSaveCompareSnapshot}
              >
                <Icon name="download" extra="sm" />
                {t("canvas.ctxSaveSnapshot")}
              </button>
            </>
          )}

          <button type="button" className="cnv-icon-btn" aria-label={t("canvas.close")} onClick={close}>
            <Icon name="x" />
          </button>
        </div>
      </header>

      <div
        className={`cnv-inspector-body${node.kind === "image" && checker ? " is-checker" : ""}`}
        onWheel={(e) => {
          if (node.kind !== "image") return;
          e.preventDefault();
          setScale((s) => Math.max(0.25, Math.min(4, +(s + (e.deltaY < 0 ? 0.15 : -0.15)).toFixed(2))));
        }}
        onPointerDown={node.kind === "image" ? onImgPointerDown : undefined}
        onPointerMove={node.kind === "image" ? onImgPointerMove : undefined}
        onPointerUp={node.kind === "image" ? onImgPointerUp : undefined}
        onPointerCancel={node.kind === "image" ? onImgPointerUp : undefined}
      >
        {node.kind === "image" && mediaUrl && (
          <img
            className="cnv-inspector-img"
            src={mediaUrl}
            alt={node.name ?? title}
            draggable={false}
            style={{
              transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
              cursor: scale > 1 ? "grab" : "default",
            }}
          />
        )}
        {node.kind === "video" && mediaUrl && (
          <video ref={videoRef} className="cnv-inspector-video" src={mediaUrl} controls autoPlay playsInline />
        )}
        {node.kind === "compare" && compare && compareSettings && (
          <CompareStage
            urlA={compare.a?.url}
            urlB={compare.b?.url}
            labelA={compare.a?.node.title ?? compare.a?.node.name}
            labelB={compare.b?.node.title ?? compare.b?.node.name}
            settings={compareSettings}
            onPatch={onPatchCompare}
            fullscreen
          />
        )}
      </div>
    </dialog>
  );
}
