import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { XYPosition } from "@xyflow/react";
import {
  canvasRunActive,
  canvasRunResumable,
  type CanvasDocument,
  type CanvasEdge,
  type CanvasNode,
  type CanvasNodeKind,
  type CanvasPort,
} from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { Icon, type IconName } from "../icons";
import { formatShortcut, SHORTCUTS } from "../keyboard/shortcuts";
import { usePreviewMode } from "../preview/PreviewContext";
import { KIND, isGen, openCompareSlot } from "./kinds";
import { COMPARE_MODES, readCompareSettings, type CompareSettings } from "./mediaClipboard";
import type { AlignAxis, DistributeAxis } from "./arrange";
import type { GenCardHandle } from "./nodes/NodeFields";

export type CanvasContextTarget =
  | { readonly kind: "pane"; readonly client: XYPosition; readonly flow: XYPosition }
  | { readonly kind: "node"; readonly client: XYPosition; readonly nodeId: string; readonly selectedText?: string }
  | { readonly kind: "selection"; readonly client: XYPosition; readonly nodeIds: readonly string[] }
  | { readonly kind: "edge"; readonly client: XYPosition; readonly edgeId: string };

export type CanvasMenuCommands = {
  addNodeAt(kind: CanvasNodeKind, point: XYPosition): void;
  openQuickAdd(client: XYPosition): void;
  openLibrary(point?: XYPosition): void;
  openImport(point?: XYPosition): void;
  openRecord(point?: XYPosition): void;
  pasteNodesAt(point: XYPosition): void;
  smartPaste(point: XYPosition): void;
  canPasteNodes: boolean;
  copyNodes(ids: readonly string[]): void;
  duplicateNodes(ids: readonly string[]): void;
  deleteNodes(ids: readonly string[]): void;
  deleteEdge(edgeId: string): void;
  focusNode(nodeId: string): void;
  fitView(): void;
  fitNodes(ids: readonly string[]): void;
  resetZoom(): void;
  toggleMinimap(): void;
  minimap: boolean;
  selectAll(): void;
  undo(): void;
  redo(): void;
  canUndo: boolean;
  canRedo: boolean;
  autoArrange(): void;
  align(ids: readonly string[], axis: AlignAxis): void;
  distribute(ids: readonly string[], axis: DistributeAxis): void;
  matchWidth(ids: readonly string[]): void;
  resetSizes(ids: readonly string[]): void;
  renameNode(nodeId: string): void;
  disconnectNode(nodeId: string): void;
  inspectNode(nodeId: string): void;
  copyImage(node: CanvasNode): void;
  saveArtifact(artifactId: string): void;
  copyText(text: string, noticeKey?: string): void;
  pasteAppendText(nodeId: string): void;
  saveTextNode(node: CanvasNode): void;
  splitTextCard(nodeId: string): void;
  clearTextCard(nodeId: string): void;
  mergeTextCards(ids: readonly string[]): void;
  captureVideoFrame(nodeId: string): void;
  extendWithPort(sourceId: string, targetKind: CanvasNodeKind, port?: CanvasPort): void;
  sendToCompare(imageId: string, compareNodeId?: string): void;
  compareImages(imageIds: readonly [string, string]): void;
  compareGeneratorOutputs(genId: string): void;
  hasComparableOutputs(genId: string): boolean;
  compiledPrompt(genId: string): string;
  extractGenPrompt(genId: string): void;
  copyGenSettings(genId: string): void;
  pasteGenSettings(genId: string): void;
  canPasteGenSettings(kind: CanvasNodeKind): boolean;
  resetGenParams(genId: string): void;
  genHandle(genId: string): GenCardHandle | undefined;
  patchCompare(compareId: string, patch: Partial<CompareSettings>): void;
  swapCompare(compareId: string): void;
  saveCompareSnapshot(compareId: string): void;
};

type ItemProps = {
  icon?: IconName;
  hue?: string;
  label: string;
  kbd?: string;
  disabled?: boolean;
  tip?: string | undefined;
  danger?: boolean;
  role?: "menuitem" | "menuitemradio" | "menuitemcheckbox";
  checked?: boolean;
  onClick(): void;
};

function CtxItem({ icon, hue, label, kbd, disabled, tip, danger, role = "menuitem", checked, onClick }: ItemProps) {
  return (
    <button
      type="button"
      role={role}
      aria-checked={role === "menuitem" ? undefined : !!checked}
      className={`cnv-ctx-item${danger ? " is-danger" : ""}`}
      disabled={disabled}
      data-tip={tip}
      onClick={onClick}
    >
      <span className="cnv-ctx-lead" style={hue ? ({ "--k": hue } as CSSProperties) : undefined} aria-hidden="true">
        {role !== "menuitem" ? (
          checked ? <Icon name="check" extra="sm" /> : null
        ) : icon ? (
          <Icon name={icon} extra="sm" />
        ) : null}
      </span>
      <span className="cnv-ctx-text">{label}</span>
      {kbd && (
        <span className="cnv-ctx-kbd" aria-hidden="true">
          {kbd}
        </span>
      )}
    </button>
  );
}

function CtxSubmenu({
  icon,
  label,
  disabled,
  tip,
  children,
}: {
  icon?: IconName;
  label: string;
  disabled?: boolean;
  tip?: string | undefined;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [side, setSide] = useState<"right" | "left">("right");
  const zoneRef = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  useLayoutEffect(() => {
    if (!open || !zoneRef.current || !subRef.current) return;
    const z = zoneRef.current.getBoundingClientRect();
    const s = subRef.current;
    const w = s.offsetWidth || 210;
    const h = s.offsetHeight || 200;
    const pad = 8;
    const toRight = window.innerWidth - z.right >= w + pad || z.left < w + pad;
    setSide(toRight ? "right" : "left");
    const topShift = Math.min(0, window.innerHeight - pad - (z.top + h));
    s.style.top = `${topShift}px`;
  }, [open]);

  if (disabled) {
    return <CtxItem {...(icon ? { icon } : {})} label={label} disabled tip={tip} onClick={() => {}} />;
  }

  return (
    <div
      ref={zoneRef}
      className="cnv-ctx-subzone"
      onMouseEnter={() => {
        window.clearTimeout(timerRef.current);
        setOpen(true);
      }}
      onMouseLeave={() => {
        window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => setOpen(false), 140);
      }}
    >
      <button
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open}
        className="cnv-ctx-item"
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") {
            e.preventDefault();
            e.stopPropagation();
            setOpen(true);
            requestAnimationFrame(() =>
              subRef.current?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)')?.focus({ preventScroll: true }),
            );
          }
        }}
      >
        <span className="cnv-ctx-lead" aria-hidden="true">
          {icon ? <Icon name={icon} extra="sm" /> : null}
        </span>
        <span className="cnv-ctx-text">{label}</span>
        <Icon name={side === "right" ? "chevron-r" : "chevron-l"} extra="xs" />
      </button>
      {open && (
        <div
          ref={subRef}
          role="menu"
          className={`cnv-ctx cnv-ctx-sub is-${side}`}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
              zoneRef.current?.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.focus({ preventScroll: true });
            }
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}

const Sep = () => <hr className="cnv-ctx-sep" aria-hidden="true" />;

export function CanvasContextMenu({
  target,
  doc,
  commands,
  close,
}: {
  target: CanvasContextTarget;
  doc: CanvasDocument;
  commands: CanvasMenuCommands;
  close(): void;
}) {
  const { t } = useI18n();
  const { preview, marks } = usePreviewMode();
  const menuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const pad = 8;
    const w = el.offsetWidth || 236;
    const h = el.offsetHeight || 280;
    const x = Math.max(pad, Math.min(target.client.x, window.innerWidth - w - pad));
    const y = Math.max(pad, Math.min(target.client.y, window.innerHeight - h - pad));
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    el.focus({ preventScroll: true });
  }, [target]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
    };
    const onViewportChange = (e: Event) => {
      if (e.type === "wheel" && menuRef.current?.contains(e.target as Node)) return;
      close();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("wheel", onViewportChange, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("wheel", onViewportChange);
    };
  }, [close]);

  const onMenuKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Tab") {
      close();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const group = (e.target as HTMLElement).closest<HTMLElement>('[role="menu"]') ?? menuRef.current;
    if (!group) return;
    const items = [...group.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)')].filter(
      (item) => item.closest('[role="menu"]') === group,
    );
    if (!items.length) return;
    e.preventDefault();
    const idx = items.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? items.length - 1
          : (idx + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus({ preventScroll: true });
  };

  const run = (fn: () => void, keepOpen = false) => () => {
    fn();
    if (!keepOpen) close();
  };
  const demoReason = preview ? (marks ? t("canvas.demoDisabled") : t("common.unavailable")) : undefined;
  const exportReason = preview
    ? demoReason
    : !globalThis.ompStudioChrome?.exportArtifact
      ? t("common.unavailable")
      : undefined;

  const nodeBusy = (node: CanvasNode) => canvasRunActive(node.run?.state) || canvasRunResumable(node.run);

  function renderPane(point: XYPosition, client: XYPosition) {
    return (
      <>
        <CtxItem icon="plus" label={t("canvas.ctxAddNode")} kbd="Tab" onClick={run(() => commands.openQuickAdd(client))} />
        <CtxSubmenu icon="sparkles" label={t("canvas.ctxQuickCreate")}>
          {(["text", "compare", "gen.image", "gen.video", "gen.speech", "gen.transcribe"] as const).map((k) => (
            <CtxItem
              key={k}
              icon={KIND[k].icon}
              hue={KIND[k].hue}
              label={t(`canvas.${KIND[k].label}`)}
              onClick={run(() => commands.addNodeAt(k, point))}
            />
          ))}
        </CtxSubmenu>
        <Sep />
        {commands.canPasteNodes && (
          <CtxItem
            icon="copy"
            label={t("canvas.ctxPasteNodes")}
            kbd={formatShortcut(SHORTCUTS.paste)}
            onClick={run(() => commands.pasteNodesAt(point))}
          />
        )}
        <CtxItem
          icon="copy"
          label={t("canvas.ctxPasteClipboard")}
          {...(!commands.canPasteNodes ? { kbd: formatShortcut(SHORTCUTS.paste) } : {})}
          onClick={run(() => commands.smartPaste(point))}
        />
        <CtxItem icon="layers" label={t("canvas.library")} onClick={run(() => commands.openLibrary(point))} />
        <CtxItem
          icon="folder-open"
          label={t("canvas.import")}
          disabled={preview}
          tip={demoReason}
          onClick={run(() => commands.openImport(point))}
        />
        <CtxItem
          icon="mic"
          label={t("canvas.record")}
          disabled={preview}
          tip={demoReason}
          onClick={run(() => commands.openRecord(point))}
        />
        <Sep />
        <CtxItem
          icon="layout"
          label={t("canvas.ctxAutoArrange")}
          disabled={doc.nodes.length < 2}
          onClick={run(() => commands.autoArrange())}
        />
        <CtxItem icon="expand" label={t("canvas.fit")} kbd="F" onClick={run(() => commands.fitView())} />
        <CtxItem icon="search" label={t("canvas.zoomReset")} onClick={run(() => commands.resetZoom())} />
        <CtxItem
          role="menuitemcheckbox"
          checked={commands.minimap}
          label={t("canvas.minimap")}
          onClick={run(() => commands.toggleMinimap(), true)}
        />
        <Sep />
        <CtxItem
          icon="check"
          label={t("canvas.ctxSelectAll")}
          kbd={formatShortcut(SHORTCUTS.selectAll)}
          disabled={!doc.nodes.length}
          onClick={run(() => commands.selectAll())}
        />
        <CtxItem icon="undo" label={t("canvas.undo")} kbd={formatShortcut(SHORTCUTS.undo)} disabled={!commands.canUndo} onClick={run(() => commands.undo())} />
        <CtxItem icon="refresh" label={t("canvas.redo")} kbd={formatShortcut(SHORTCUTS.redo)} disabled={!commands.canRedo} onClick={run(() => commands.redo())} />
      </>
    );
  }

  function renderCommonFooter(node: CanvasNode) {
    const busy = nodeBusy(node);
    const hasEdges = doc.edges.some((e) => e.targetPort !== "result" && (e.source === node.id || e.target === node.id));
    const hasCustomSize = node.w !== undefined || node.h !== undefined;
    return (
      <>
        <Sep />
        <CtxItem icon="pencil" label={t("canvas.ctxRenameCard")} onClick={run(() => commands.renameNode(node.id))} />
        <CtxItem icon="copy" label={t("canvas.ctxCopyCard")} kbd={formatShortcut(SHORTCUTS.copy)} onClick={run(() => commands.copyNodes([node.id]))} />
        <CtxItem icon="layers" label={t("canvas.duplicate")} kbd={formatShortcut({ key: "D" })} onClick={run(() => commands.duplicateNodes([node.id]))} />
        <CtxItem icon="expand" label={t("canvas.ctxFocusCard")} onClick={run(() => commands.focusNode(node.id))} />
        <CtxItem
          icon="restore"
          label={t("canvas.resetSize")}
          disabled={!hasCustomSize}
          onClick={run(() => commands.resetSizes([node.id]))}
        />
        <CtxItem
          icon="link"
          label={t("canvas.ctxDisconnectAll")}
          disabled={!hasEdges}
          onClick={run(() => commands.disconnectNode(node.id))}
        />
        <Sep />
        <CtxItem
          icon="trash"
          label={t("canvas.delete")}
          kbd="Del"
          danger
          disabled={busy}
          tip={busy ? t("canvas.removeBusy") : undefined}
          onClick={run(() => commands.deleteNodes([node.id]))}
        />
      </>
    );
  }

  function renderNode(node: CanvasNode, selectedText?: string) {
    const openCompares = doc.nodes.filter((n) => n.kind === "compare" && openCompareSlot(doc.edges, n.id) !== undefined);

    if (node.kind === "image") {
      return (
        <>
          <CtxItem icon="maximize" label={t("canvas.inspectFullscreen")} onClick={run(() => commands.inspectNode(node.id))} />
          {openCompares.length > 0 ? (
            <CtxSubmenu icon="columns" label={t("canvas.ctxSendCompare")}>
              <CtxItem
                icon="plus"
                hue={KIND.compare.hue}
                label={t("canvas.ctxNewCompareCard")}
                onClick={run(() => commands.sendToCompare(node.id))}
              />
              <Sep />
              {openCompares.map((c) => {
                const slot = openCompareSlot(doc.edges, c.id) === "imageA" ? "A" : "B";
                return (
                  <CtxItem
                    key={c.id}
                    icon="columns"
                    hue={KIND.compare.hue}
                    label={`${c.title ?? t("canvas.compare")} (${slot})`}
                    onClick={run(() => commands.sendToCompare(node.id, c.id))}
                  />
                );
              })}
            </CtxSubmenu>
          ) : (
            <CtxItem
              icon="columns"
              hue={KIND.compare.hue}
              label={t("canvas.ctxSendCompare")}
              onClick={run(() => commands.sendToCompare(node.id))}
            />
          )}
          <Sep />
          <CtxItem icon="copy" label={t("canvas.ctxCopyImage")} onClick={run(() => commands.copyImage(node))} />
          <CtxItem
            icon="download"
            label={t("media.saveAs")}
            disabled={!node.artifactId || !!exportReason}
            tip={exportReason}
            onClick={run(() => node.artifactId && commands.saveArtifact(node.artifactId))}
          />
          {node.name && (
            <CtxItem
              icon="tag"
              label={t("canvas.ctxCopyFilename")}
              onClick={run(() => commands.copyText(node.name!, "canvas.copied"))}
            />
          )}
          <Sep />
          <CtxSubmenu icon="sparkles" label={t("canvas.ctxConnectTo")}>
            <CtxItem
              icon={KIND["gen.image"].icon}
              hue={KIND["gen.image"].hue}
              label={t("canvas.ctxUseForGenImage")}
              onClick={run(() => commands.extendWithPort(node.id, "gen.image", "inputs"))}
            />
            <CtxItem
              icon={KIND["gen.video"].icon}
              hue={KIND["gen.video"].hue}
              label={t("canvas.ctxUseAsFirstFrame")}
              onClick={run(() => commands.extendWithPort(node.id, "gen.video", "firstFrame"))}
            />
            <CtxItem
              icon={KIND["gen.video"].icon}
              hue={KIND["gen.video"].hue}
              label={t("canvas.ctxUseAsLastFrame")}
              onClick={run(() => commands.extendWithPort(node.id, "gen.video", "lastFrame"))}
            />
            <CtxItem
              icon={KIND["gen.video"].icon}
              hue={KIND["gen.video"].hue}
              label={t("canvas.ctxUseAsVideoRef")}
              onClick={run(() => commands.extendWithPort(node.id, "gen.video", "references"))}
            />
          </CtxSubmenu>
          {renderCommonFooter(node)}
        </>
      );
    }

    if (node.kind === "video") {
      return (
        <>
          <CtxItem icon="maximize" label={t("canvas.inspectFullscreen")} onClick={run(() => commands.inspectNode(node.id))} />
          <CtxItem
            icon="camera"
            label={t("canvas.ctxCaptureFrame")}
            disabled={preview}
            tip={demoReason}
            onClick={run(() => commands.captureVideoFrame(node.id))}
          />
          <Sep />
          <CtxItem
            icon="download"
            label={t("media.saveAs")}
            disabled={!node.artifactId || !!exportReason}
            tip={exportReason}
            onClick={run(() => node.artifactId && commands.saveArtifact(node.artifactId))}
          />
          {node.name && (
            <CtxItem
              icon="tag"
              label={t("canvas.ctxCopyFilename")}
              onClick={run(() => commands.copyText(node.name!, "canvas.copied"))}
            />
          )}
          <Sep />
          <CtxItem
            icon={KIND["gen.video"].icon}
            hue={KIND["gen.video"].hue}
            label={t("canvas.ctxUseAsVideoRef")}
            onClick={run(() => commands.extendWithPort(node.id, "gen.video", "references"))}
          />
          {renderCommonFooter(node)}
        </>
      );
    }

    if (node.kind === "audio") {
      return (
        <>
          <CtxItem
            icon="download"
            label={t("media.saveAs")}
            disabled={!node.artifactId || !!exportReason}
            tip={exportReason}
            onClick={run(() => node.artifactId && commands.saveArtifact(node.artifactId))}
          />
          {node.name && (
            <CtxItem
              icon="tag"
              label={t("canvas.ctxCopyFilename")}
              onClick={run(() => commands.copyText(node.name!, "canvas.copied"))}
            />
          )}
          <Sep />
          <CtxItem
            icon={KIND["gen.transcribe"].icon}
            hue={KIND["gen.transcribe"].hue}
            label={t("canvas.ctxTranscribeAudio")}
            onClick={run(() => commands.extendWithPort(node.id, "gen.transcribe", "audio"))}
          />
          <CtxItem
            icon={KIND["gen.video"].icon}
            hue={KIND["gen.video"].hue}
            label={t("canvas.ctxUseAsVideoRef")}
            onClick={run(() => commands.extendWithPort(node.id, "gen.video", "references"))}
          />
          {renderCommonFooter(node)}
        </>
      );
    }

    if (node.kind === "text") {
      const text = node.text ?? "";
      const hasParagraphs = text.trim().split(/\r?\n\s*\r?\n/u).filter((s) => s.trim()).length >= 2;
      return (
        <>
          {selectedText && (
            <CtxItem
              icon="copy"
              label={t("canvas.ctxCopySelection")}
              onClick={run(() => commands.copyText(selectedText, "canvas.copied"))}
            />
          )}
          <CtxItem
            icon="copy"
            label={t("canvas.ctxCopyText")}
            disabled={!text}
            onClick={run(() => commands.copyText(text, "canvas.copied"))}
          />
          <CtxItem
            icon="plus"
            label={t("canvas.ctxPasteAppend")}
            onClick={run(() => commands.pasteAppendText(node.id))}
          />
          <CtxItem
            icon="download"
            label={t("canvas.ctxSaveText")}
            disabled={!text}
            onClick={run(() => commands.saveTextNode(node))}
          />
          {node.textTruncated && node.artifactId && (
            <CtxItem
              icon="doc"
              label={t("canvas.fullTranscript")}
              disabled={!!exportReason}
              tip={exportReason}
              onClick={run(() => commands.saveArtifact(node.artifactId!))}
            />
          )}
          <Sep />
          <CtxItem
            icon="split"
            label={t("canvas.ctxSplitParagraphs")}
            disabled={!hasParagraphs}
            onClick={run(() => commands.splitTextCard(node.id))}
          />
          <CtxItem
            icon="x"
            label={t("canvas.ctxClearText")}
            disabled={!text}
            onClick={run(() => commands.clearTextCard(node.id))}
          />
          <Sep />
          <CtxSubmenu icon="sparkles" label={t("canvas.ctxConnectTo")}>
            {(["gen.image", "gen.video", "gen.speech"] as const).map((k) => (
              <CtxItem
                key={k}
                icon={KIND[k].icon}
                hue={KIND[k].hue}
                label={t(`canvas.${KIND[k].label}`)}
                onClick={run(() => commands.extendWithPort(node.id, k))}
              />
            ))}
          </CtxSubmenu>
          {renderCommonFooter(node)}
        </>
      );
    }

    if (node.kind === "compare") {
      const settings = readCompareSettings(node.params);
      const isCurtain = settings.mode === "curtain-x" || settings.mode === "curtain-y";
      const edgeA = doc.edges.find((e) => e.target === node.id && e.targetPort === "imageA");
      const edgeB = doc.edges.find((e) => e.target === node.id && e.targetPort === "imageB");
      const imgA = edgeA ? doc.nodes.find((n) => n.id === edgeA.source) : undefined;
      const imgB = edgeB ? doc.nodes.find((n) => n.id === edgeB.source) : undefined;
      return (
        <>
          <CtxItem
            icon="maximize"
            label={t("canvas.inspectFullscreen")}
            disabled={!imgA && !imgB}
            onClick={run(() => commands.inspectNode(node.id))}
          />
          <CtxSubmenu icon="columns" label={t("canvas.compareMode")}>
            {COMPARE_MODES.map(({ id, label }) => (
              <CtxItem
                key={id}
                role="menuitemradio"
                checked={settings.mode === id}
                label={t(`canvas.${label}`)}
                onClick={run(() => commands.patchCompare(node.id, { mode: id }), true)}
              />
            ))}
            {isCurtain && (
              <>
                <Sep />
                <CtxItem
                  role="menuitemcheckbox"
                  checked={settings.hoverFollow}
                  label={t("canvas.compareHoverFollow")}
                  onClick={run(() => commands.patchCompare(node.id, { hoverFollow: !settings.hoverFollow }), true)}
                />
              </>
            )}
            {settings.mode === "overlay" && (
              <>
                <Sep />
                <CtxItem
                  role="menuitemcheckbox"
                  checked={settings.diff}
                  label={t("canvas.compareDiff")}
                  onClick={run(() => commands.patchCompare(node.id, { diff: !settings.diff }), true)}
                />
              </>
            )}
          </CtxSubmenu>
          <CtxItem
            icon="flip-h"
            label={t("canvas.compareSwap")}
            disabled={!imgA && !imgB}
            onClick={run(() => commands.swapCompare(node.id))}
          />
          {isCurtain && (
            <CtxItem
              icon="split"
              label={t("canvas.ctxCenterSplit")}
              onClick={run(() => commands.patchCompare(node.id, { split: 50 }))}
            />
          )}
          <Sep />
          <CtxItem
            icon="download"
            label={t("canvas.ctxSaveSnapshot")}
            disabled={preview || (!imgA && !imgB)}
            tip={preview ? demoReason : undefined}
            onClick={run(() => commands.saveCompareSnapshot(node.id))}
          />
          {imgA?.artifactId && (
            <CtxItem
              icon="save"
              label={t("canvas.ctxSaveImageA")}
              disabled={!!exportReason}
              tip={exportReason}
              onClick={run(() => commands.saveArtifact(imgA.artifactId!))}
            />
          )}
          {imgB?.artifactId && (
            <CtxItem
              icon="save"
              label={t("canvas.ctxSaveImageB")}
              disabled={!!exportReason}
              tip={exportReason}
              onClick={run(() => commands.saveArtifact(imgB.artifactId!))}
            />
          )}
          {renderCommonFooter(node)}
        </>
      );
    }

    if (isGen(node.kind)) {
      const handle = commands.genHandle(node.id);
      const pending = canvasRunActive(node.run?.state);
      const resumable = canvasRunResumable(node.run);
      const textKey = node.kind === "gen.speech" ? "text" : "prompt";
      const inlinePrompt = typeof node.params?.[textKey] === "string" ? String(node.params[textKey]).trim() : "";
      const compiled = commands.compiledPrompt(node.id);
      const hasParams = Object.keys(node.params ?? {}).some((k) => k !== "prompt" && k !== "text");
      return (
        <>
          {resumable ? (
            <>
              <CtxItem icon="refresh" label={t("canvas.resume")} onClick={run(() => handle?.resume())} />
              <CtxItem icon="x" label={t("canvas.closeJob")} onClick={run(() => handle?.closeJob())} />
            </>
          ) : pending ? (
            <CtxItem
              icon="stop"
              label={t("canvas.stop")}
              disabled={node.run?.state === "submitting"}
              onClick={run(() => handle?.cancel())}
            />
          ) : (
            <CtxItem
              icon="sparkles"
              hue={KIND[node.kind].hue}
              label={t(node.run?.state === "completed" ? "canvas.runAgain" : "canvas.run")}
              disabled={!handle?.canRun}
              onClick={run(() => handle?.run())}
            />
          )}
          {commands.hasComparableOutputs(node.id) && (
            <CtxItem
              icon="columns"
              hue={KIND.compare.hue}
              label={t("canvas.ctxCompareOutputs")}
              onClick={run(() => commands.compareGeneratorOutputs(node.id))}
            />
          )}
          <Sep />
          {node.kind !== "gen.transcribe" && (
            <>
              <CtxItem
                icon="copy"
                label={t("canvas.ctxCopyCompiledPrompt")}
                disabled={!compiled}
                onClick={run(() => commands.copyText(compiled, "canvas.copied"))}
              />
              <CtxItem
                icon="type"
                hue={KIND.text.hue}
                label={t("canvas.ctxExtractPrompt")}
                disabled={!inlinePrompt}
                onClick={run(() => commands.extractGenPrompt(node.id))}
              />
            </>
          )}
          <CtxItem icon="sliders" label={t("canvas.ctxToggleParams")} onClick={run(() => handle?.toggleParams())} />
          <CtxItem icon="copy" label={t("canvas.ctxCopySettings")} onClick={run(() => commands.copyGenSettings(node.id))} />
          <CtxItem
            icon="check"
            label={t("canvas.ctxPasteSettings")}
            disabled={!commands.canPasteGenSettings(node.kind)}
            onClick={run(() => commands.pasteGenSettings(node.id))}
          />
          <CtxItem
            icon="restore"
            label={t("canvas.ctxResetParams")}
            disabled={!hasParams}
            onClick={run(() => commands.resetGenParams(node.id))}
          />
          {renderCommonFooter(node)}
        </>
      );
    }

    return renderCommonFooter(node);
  }

  function renderSelection(ids: readonly string[]) {
    const picked = doc.nodes.filter((n) => ids.includes(n.id));
    const images = picked.filter((n) => n.kind === "image");
    const texts = picked.filter((n) => n.kind === "text");
    const hasCustomSize = picked.some((n) => n.w !== undefined || n.h !== undefined);
    const anyBusy = picked.some(nodeBusy);
    const alignItems: readonly [AlignAxis, IconName, string][] = [
      ["left", "arrow-l", "ctxAlignLeft"],
      ["centerX", "columns", "ctxAlignCenterX"],
      ["right", "arrow-r", "ctxAlignRight"],
      ["top", "arrow-u", "ctxAlignTop"],
      ["centerY", "rows", "ctxAlignCenterY"],
      ["bottom", "arrow-d", "ctxAlignBottom"],
    ];

    return (
      <>
        <div className="cnv-ctx-label">{t("canvas.ctxSelectedCount", { count: picked.length })}</div>
        {picked.length === 2 && images.length === 2 && (
          <CtxItem
            icon="columns"
            hue={KIND.compare.hue}
            label={t("canvas.ctxCompareTwoImages")}
            onClick={run(() => commands.compareImages([images[0]!.id, images[1]!.id]))}
          />
        )}
        {texts.length >= 2 && (
          <CtxItem
            icon="type"
            hue={KIND.text.hue}
            label={t("canvas.ctxMergeTexts")}
            onClick={run(() => commands.mergeTextCards(texts.map((n) => n.id)))}
          />
        )}
        <CtxSubmenu icon="layout" label={t("canvas.ctxAlignDistribute")}>
          {alignItems.map(([axis, icon, key]) => (
            <CtxItem key={axis} icon={icon} label={t(`canvas.${key}`)} onClick={run(() => commands.align(ids, axis))} />
          ))}
          <Sep />
          <CtxItem
            icon="columns"
            label={t("canvas.ctxDistributeH")}
            disabled={picked.length < 3}
            onClick={run(() => commands.distribute(ids, "horizontal"))}
          />
          <CtxItem
            icon="rows"
            label={t("canvas.ctxDistributeV")}
            disabled={picked.length < 3}
            onClick={run(() => commands.distribute(ids, "vertical"))}
          />
          <Sep />
          <CtxItem icon="expand" label={t("canvas.ctxMatchWidth")} onClick={run(() => commands.matchWidth(ids))} />
        </CtxSubmenu>
        <Sep />
        <CtxItem icon="copy" label={t("canvas.ctxCopySelected")} kbd={formatShortcut(SHORTCUTS.copy)} onClick={run(() => commands.copyNodes(ids))} />
        <CtxItem icon="layers" label={t("canvas.duplicate")} kbd={formatShortcut({ key: "D" })} onClick={run(() => commands.duplicateNodes(ids))} />
        <CtxItem icon="expand" label={t("canvas.ctxFitSelection")} onClick={run(() => commands.fitNodes(ids))} />
        <CtxItem
          icon="restore"
          label={t("canvas.ctxResetSizes")}
          disabled={!hasCustomSize}
          onClick={run(() => commands.resetSizes(ids))}
        />
        <Sep />
        <CtxItem
          icon="trash"
          label={t("canvas.ctxDeleteSelected", { count: picked.length })}
          kbd="Del"
          danger
          disabled={anyBusy}
          tip={anyBusy ? t("canvas.removeBusy") : undefined}
          onClick={run(() => commands.deleteNodes(ids))}
        />
      </>
    );
  }

  function renderEdge(edge: CanvasEdge) {
    return (
      <>
        <CtxItem icon="arrow-l" label={t("canvas.ctxGoToSource")} onClick={run(() => commands.focusNode(edge.source))} />
        <CtxItem icon="arrow-r" label={t("canvas.ctxGoToTarget")} onClick={run(() => commands.focusNode(edge.target))} />
        {edge.targetPort !== "result" && (
          <>
            <Sep />
            <CtxItem icon="x" label={t("canvas.unlink")} danger onClick={run(() => commands.deleteEdge(edge.id))} />
          </>
        )}
      </>
    );
  }

  let body: ReactNode = null;
  if (target.kind === "pane") {
    body = renderPane(target.flow, target.client);
  } else if (target.kind === "node") {
    const node = doc.nodes.find((n) => n.id === target.nodeId);
    if (!node) return null;
    body = renderNode(node, target.selectedText);
  } else if (target.kind === "selection") {
    body = renderSelection(target.nodeIds);
  } else if (target.kind === "edge") {
    const edge = doc.edges.find((e) => e.id === target.edgeId);
    if (!edge) return null;
    body = renderEdge(edge);
  }

  return createPortal(
    <div
      ref={menuRef}
      tabIndex={-1}
      className="cnv-ctx"
      role="menu"
      aria-label={t("canvas.ctxMenuLabel")}
      onKeyDown={onMenuKeyDown}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {body}
    </div>,
    document.body,
  );
}
