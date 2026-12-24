import {
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { Handle, Position } from "@xyflow/react";
import type { CanvasNode } from "@omp-studio/studio-protocol";
import { useI18n } from "../../i18n";
import { Icon } from "../../icons";
import { usePreviewMode } from "../../preview/PreviewContext";
import { useWireSource } from "../CanvasEdge";
import { KIND } from "../kinds";
import {
  COMPARE_MODES,
  nodeMediaUrl,
  readCompareSettings,
  type CompareMode,
  type CompareSettings,
} from "../mediaClipboard";
import { ActionsContext, BufferContext, nodeTitle } from "./NodeFields";

export function CompareModeTabs({
  mode,
  onSelect,
  inline = false,
}: {
  mode: CompareMode;
  onSelect(mode: CompareMode): void;
  inline?: boolean;
}) {
  const { t } = useI18n();
  return (
    <div className={`cnv-cmp-modes${inline ? " is-inline" : ""} nodrag`} role="radiogroup" aria-label={t("canvas.compareMode")}>
      {COMPARE_MODES.map((m) => (
        <button
          key={m.id}
          type="button"
          role="radio"
          aria-checked={mode === m.id}
          aria-label={t(`canvas.${m.label}`)}
          data-tip={t(`canvas.${m.label}`)}
          onClick={() => onSelect(m.id)}
        >
          <Icon name={m.icon} extra="xs" />
        </button>
      ))}
    </div>
  );
}

export function resolveCompareImages(
  item: CanvasNode,
  doc: { nodes: readonly CanvasNode[]; edges: readonly { source: string; target: string; targetPort: string }[] },
  preview: boolean,
) {
  const sourceOf = (port: "imageA" | "imageB") => {
    const edge = doc.edges.find((e) => e.target === item.id && e.targetPort === port);
    if (!edge) return undefined;
    const node = doc.nodes.find((n) => n.id === edge.source && n.kind === "image");
    if (!node) return undefined;
    return { node, url: nodeMediaUrl("image", node.artifactId, preview) };
  };
  return { a: sourceOf("imageA"), b: sourceOf("imageB") };
}

export function CompareStage({
  urlA,
  urlB,
  labelA,
  labelB,
  settings,
  onPatch,
  fullscreen = false,
}: {
  urlA?: string | undefined;
  urlB?: string | undefined;
  labelA?: string | undefined;
  labelB?: string | undefined;
  settings: CompareSettings;
  onPatch(patch: Partial<CompareSettings>): void;
  fullscreen?: boolean;
}) {
  const { t } = useI18n();
  const stageRef = useRef<HTMLDivElement>(null);
  const dividerRef = useRef<HTMLDivElement>(null);
  const splitRef = useRef(settings.split);
  const draggingRef = useRef(false);
  const [pinned, setPinned] = useState(false);
  const [peekA, setPeekA] = useState(false);

  useEffect(() => {
    splitRef.current = settings.split;
    stageRef.current?.style.setProperty("--split", `${settings.split}%`);
    dividerRef.current?.setAttribute("aria-valuenow", String(Math.round(settings.split)));
  }, [settings.split]);

  useEffect(() => {
    setPinned(false);
  }, [settings.mode, settings.hoverFollow]);

  const isCurtain = settings.mode === "curtain-x" || settings.mode === "curtain-y";
  const isVertical = settings.mode === "curtain-y";

  const applySplitDom = (pct: number) => {
    splitRef.current = pct;
    stageRef.current?.style.setProperty("--split", `${pct.toFixed(2)}%`);
    dividerRef.current?.setAttribute("aria-valuenow", String(Math.round(pct)));
  };

  const updateSplitFromClient = (clientX: number, clientY: number) => {
    const stage = stageRef.current;
    if (!stage || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return;
    const rect = stage.getBoundingClientRect();
    const raw = isVertical
      ? ((clientY - rect.top) / Math.max(1, rect.height)) * 100
      : ((clientX - rect.left) / Math.max(1, rect.width)) * 100;
    applySplitDom(Math.max(0, Math.min(100, raw)));
  };

  const onStagePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!isCurtain || (!urlA && !urlB)) return;
    if (draggingRef.current) {
      e.stopPropagation();
      updateSplitFromClient(e.clientX, e.clientY);
      return;
    }
    if (settings.hoverFollow && !pinned) {
      updateSplitFromClient(e.clientX, e.clientY);
    }
  };

  const onStagePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!isCurtain || e.button !== 0 || (!urlA && !urlB)) return;
    e.stopPropagation();
    if (settings.hoverFollow) {
      updateSplitFromClient(e.clientX, e.clientY);
      const nextPinned = !pinned;
      setPinned(nextPinned);
      if (nextPinned) onPatch({ split: Math.round(splitRef.current) });
      return;
    }
    draggingRef.current = true;
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch { /* JSDOM */ }
    updateSplitFromClient(e.clientX, e.clientY);
  };

  const onStagePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch { /* JSDOM */ }
    onPatch({ split: Math.round(splitRef.current) });
  };

  const onHandleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!isCurtain) return;
    const step = e.shiftKey ? 10 : 2;
    let next: number | undefined;
    if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = Math.max(0, splitRef.current - step);
    else if (e.key === "ArrowRight" || e.key === "ArrowDown") next = Math.min(100, splitRef.current + step);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = 100;
    if (next === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    applySplitDom(next);
    onPatch({ split: Math.round(next) });
  };

  if (!urlA && !urlB) {
    return (
      <div className="cnv-cmp-empty">
        <Icon name="columns" />
        <span>{t("canvas.compareEmpty")}</span>
      </div>
    );
  }

  if (settings.mode === "side" || settings.mode === "stack") {
    return (
      <div className={`cnv-cmp-grid is-${settings.mode}${fullscreen ? " is-full" : ""} nodrag nowheel`}>
        <figure className="cnv-cmp-cell">
          {urlA ? <img src={urlA} alt={labelA ?? "A"} draggable={false} /> : <span className="cnv-cmp-slot-empty">A</span>}
          <figcaption className="cnv-cmp-badge is-a">
            <b>A</b>
            {labelA && <small>{labelA}</small>}
          </figcaption>
        </figure>
        <figure className="cnv-cmp-cell">
          {urlB ? <img src={urlB} alt={labelB ?? "B"} draggable={false} /> : <span className="cnv-cmp-slot-empty">B</span>}
          <figcaption className="cnv-cmp-badge is-b">
            <b>B</b>
            {labelB && <small>{labelB}</small>}
          </figcaption>
        </figure>
      </div>
    );
  }

  if (settings.mode === "overlay") {
    const bOpacity = peekA ? 0 : settings.diff ? 1 : settings.mix / 100;
    return (
      <div className={`cnv-cmp-overlay-wrap${fullscreen ? " is-full" : ""} nodrag nowheel`}>
        <div className="cnv-cmp-stage is-overlay">
          {urlA && <img className="cnv-cmp-img" src={urlA} alt={labelA ?? "A"} draggable={false} />}
          {urlB && (
            <img
              className={`cnv-cmp-img cnv-cmp-img-b${settings.diff && !peekA ? " is-diff" : ""}`}
              src={urlB}
              alt={labelB ?? "B"}
              draggable={false}
              style={{ opacity: bOpacity }}
            />
          )}
          <span className="cnv-cmp-badge is-a is-corner-tl">
            {peekA ? "A" : settings.diff ? "A Δ B" : `A / B · ${Math.round(settings.mix)}%`}
          </span>
        </div>
        <div className="cnv-cmp-controls">
          <button
            type="button"
            className="cnv-cmp-mini"
            aria-pressed={peekA}
            onPointerDown={() => setPeekA(true)}
            onPointerUp={() => setPeekA(false)}
            onPointerLeave={() => setPeekA(false)}
            onBlur={() => setPeekA(false)}
            data-tip={t("canvas.compareHoldA")}
          >
            {t("canvas.compareHoldAShort")}
          </button>
          <input
            type="range"
            className="cnv-cmp-slider"
            min={0}
            max={100}
            value={Math.round(settings.mix)}
            disabled={settings.diff}
            aria-label={t("canvas.compareOpacity")}
            onChange={(e) => onPatch({ mix: Number(e.currentTarget.value) })}
          />
          <button
            type="button"
            className="cnv-cmp-mini"
            aria-pressed={settings.diff}
            onClick={() => onPatch({ diff: !settings.diff })}
            data-tip={t("canvas.compareDiff")}
          >
            Δ
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={stageRef}
      className={`cnv-cmp-stage is-${settings.mode}${settings.hoverFollow ? " is-hover-follow" : ""}${pinned ? " is-pinned" : ""}${fullscreen ? " is-full" : ""} nodrag nowheel`}
      style={{ "--split": `${settings.split}%` } as CSSProperties}
      onPointerMove={onStagePointerMove}
      onPointerDown={onStagePointerDown}
      onPointerUp={onStagePointerUp}
      onPointerCancel={onStagePointerUp}
    >
      {urlB && <img className="cnv-cmp-img" src={urlB} alt={labelB ?? "B"} draggable={false} />}
      {urlA && <img className="cnv-cmp-img cnv-cmp-clip" src={urlA} alt={labelA ?? "A"} draggable={false} />}
      <div
        ref={dividerRef}
        className="cnv-cmp-divider"
        role="slider"
        tabIndex={0}
        aria-label={t("canvas.compareSplit")}
        aria-orientation={isVertical ? "vertical" : "horizontal"}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(settings.split)}
        onKeyDown={onHandleKeyDown}
      >
        <span className="cnv-cmp-knob" aria-hidden="true">
          <Icon name={isVertical ? "chevron-ud" : "columns"} extra="xs" />
        </span>
      </div>
      <span className="cnv-cmp-badge is-a is-corner-tl">
        <b>A</b>
        {!urlA && <small>—</small>}
      </span>
      <span className={`cnv-cmp-badge is-b ${isVertical ? "is-corner-bl" : "is-corner-tr"}`}>
        <b>B</b>
        {!urlB && <small>—</small>}
      </span>
      {settings.hoverFollow && (
        <span className="cnv-cmp-hint-pill" aria-hidden="true">
          {pinned ? t("canvas.comparePinned") : t("canvas.compareHoverHint")}
        </span>
      )}
    </div>
  );
}

export function CompareNodeFrame({ item }: { item: CanvasNode }) {
  const { t } = useI18n();
  const { preview } = usePreviewMode();
  const buffer = useContext(BufferContext)!;
  const actions = useContext(ActionsContext);
  const doc = useSyncExternalStore(buffer.subscribe, buffer.get);
  const wire = useWireSource();

  const settings = readCompareSettings(item.params);
  const { a, b } = resolveCompareImages(item, doc, preview);
  const isCurtain = settings.mode === "curtain-x" || settings.mode === "curtain-y";

  const patchSettings = (patch: Partial<CompareSettings>) => {
    // View preferences persist without cluttering graph undo history.
    const current = buffer.get().nodes.find((n) => n.id === item.id)?.params ?? {};
    buffer.patch(item.id, { params: { ...current, ...patch } }, false);
  };

  const renderPort = (port: "imageA" | "imageB", label: string, bound?: { node: CanvasNode; url: string | undefined }) => {
    const eligible =
      wire && wire.handle === "source" && wire.node !== item.id
        ? wire.kind === "image"
          ? "yes"
          : "no"
        : undefined;
    const hue = port === "imageA" ? "var(--tint-cyan)" : "var(--tint-indigo)";
    return (
      <div
        key={port}
        className="cnv-port"
        data-eligible={eligible}
        data-linked={bound ? true : undefined}
        style={{ "--p": hue } as CSSProperties}
      >
        <Handle type="target" position={Position.Left} id={port} />
        <span className="cnv-cmp-port-tag">{label}</span>
        <span className="cnv-cmp-port-name">{bound ? (bound.node.title ?? bound.node.name ?? t("canvas.image")) : t("canvas.compareUnlinked")}</span>
        {bound && actions && (
          <button
            type="button"
            className="cnv-cmp-unlink nodrag"
            aria-label={t("canvas.unlink")}
            data-tip={t("canvas.unlink")}
            onClick={(e) => {
              e.stopPropagation();
              actions.disconnectPort(item.id, port);
            }}
          >
            <Icon name="x" extra="xs" />
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="cnv-cmp">
      <header className="cnv-cmp-head">
        <span className="cnv-tile cnv-tile-sm" style={{ "--k": KIND.compare.hue } as CSSProperties} aria-hidden="true">
          <Icon name={KIND.compare.icon} extra="sm" />
        </span>
        <b>{nodeTitle(item, t("canvas.compare"))}</b>
        <div className="cnv-cmp-head-actions nodrag">
          {isCurtain && (
            <button
              type="button"
              className="cnv-cmp-tool"
              aria-pressed={settings.hoverFollow}
              aria-label={t("canvas.compareHoverFollow")}
              data-tip={t("canvas.compareHoverFollow")}
              onClick={() => patchSettings({ hoverFollow: !settings.hoverFollow })}
            >
              <Icon name="cursor" extra="xs" />
            </button>
          )}
          <button
            type="button"
            className="cnv-cmp-tool"
            disabled={!a && !b}
            aria-label={t("canvas.compareSwap")}
            data-tip={t("canvas.compareSwap")}
            onClick={() => actions?.swapCompare(item.id)}
          >
            <Icon name="flip-h" extra="xs" />
          </button>
          <button
            type="button"
            className="cnv-cmp-tool"
            disabled={!a && !b}
            aria-label={t("canvas.inspectFullscreen")}
            data-tip={t("canvas.inspectFullscreen")}
            onClick={() => actions?.inspect(item.id)}
          >
            <Icon name="maximize" extra="xs" />
          </button>
        </div>
      </header>

      <div className="cnv-ports cnv-cmp-ports">
        {renderPort("imageA", "A", a)}
        {renderPort("imageB", "B", b)}
      </div>

      <CompareModeTabs mode={settings.mode} onSelect={(mode) => patchSettings({ mode })} />

      <div className="cnv-cmp-viewport">
        <CompareStage
          urlA={a?.url}
          urlB={b?.url}
          labelA={a?.node.title ?? a?.node.name}
          labelB={b?.node.title ?? b?.node.name}
          settings={settings}
          onPatch={patchSettings}
        />
      </div>
    </div>
  );
}
