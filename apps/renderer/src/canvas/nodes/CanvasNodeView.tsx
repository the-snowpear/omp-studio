import { memo, useContext, useRef, useState, type CSSProperties } from "react";
import { Handle, NodeToolbar, Position, type NodeProps } from "@xyflow/react";
import type { CanvasNode, CanvasNodeKind } from "@omp-studio/studio-protocol";
import { Icon, type IconName } from "../../icons";
import { useI18n } from "../../i18n";
import { usePreviewMode } from "../../preview/PreviewContext";
import { hostErrorMessage } from "../../hostError";
import { canvasPreviewUrl } from "../../preview/canvasPreview";
import { artifactUrl } from "../../media/artifactUrl";
import type { FlowNode } from "../document";
import { KIND, consumers, isGen, waveform } from "../kinds";
import { useWireSource } from "../CanvasEdge";
import { GenNodeFrame } from "./GenNodeFrame";
import { ActionsContext, BufferContext, DraftText } from "./NodeFields";

export const nodeLabels: Record<CanvasNodeKind, string> = Object.fromEntries(
  Object.entries(KIND).map(([k, v]) => [k, v.label]),
) as Record<CanvasNodeKind, string>;
export const nodeIcons: Record<CanvasNodeKind, IconName> = Object.fromEntries(
  Object.entries(KIND).map(([k, v]) => [k, v.icon]),
) as Record<CanvasNodeKind, IconName>;

/** The coloured square that names a node's kind, on cards, menus and the palette. */
export function KindTile({ kind, size = "md" }: { kind: CanvasNodeKind; size?: "sm" | "md" | "lg" }) {
  return (
    <span className={`cnv-tile cnv-tile-${size}`} style={{ "--k": KIND[kind].hue } as CSSProperties} aria-hidden="true">
      {size === "lg" ? <Icon name={KIND[kind].icon} /> : <Icon name={KIND[kind].icon} extra="sm" />}
    </span>
  );
}

export const CanvasNodeView = memo(function CanvasNodeView({ data: { item }, selected }: NodeProps<FlowNode>) {
  const { t } = useI18n();
  const label = t(`canvas.${KIND[item.kind].label}`);
  const wire = useWireSource();
  /* While a wire is being pulled, cards that could take it stay lit and the
     rest step back, so the eligible targets read at a glance. */
  const wireState = !wire
    ? undefined
    : wire.node === item.id
      ? "source"
      : wire.handle === "source" && isGen(item.kind) && consumers(wire.kind).includes(item.kind)
        ? "eligible"
        : wire.handle === "target" && !isGen(item.kind)
          ? "eligible"
          : "muted";
  return (
    <article
      className="cnv-node"
      data-kind={item.kind}
      data-family={isGen(item.kind) ? "gen" : item.kind}
      data-wire={wireState}
      style={{ "--k": KIND[item.kind].hue } as CSSProperties}
    >
      {isGen(item.kind) ? (
        <GenNodeFrame item={item} />
      ) : item.kind === "text" ? (
        <TextCard item={item} label={label} />
      ) : item.kind === "audio" ? (
        <AudioCard item={item} label={label} />
      ) : (
        <MediaCard item={item} label={label} selected={selected} />
      )}
      {!isGen(item.kind) && (
        <Handle type="target" position={Position.Left} id="result" isConnectable={false} className="cnv-result-handle" />
      )}
      <Handle
        type="source"
        position={Position.Right}
        id="out"
        className="cnv-port-out"
        isConnectable={!isGen(item.kind)}
      />
      <QuickBar item={item} />
    </article>
  );
});

function useMediaUrl(item: CanvasNode) {
  const { preview } = usePreviewMode();
  return item.artifactId ? (preview ? canvasPreviewUrl(item.kind) : artifactUrl(item.artifactId)) : undefined;
}

function CardHead({ item, label, meta }: { item: CanvasNode; label: string; meta?: string | undefined }) {
  return (
    <header className="cnv-card-head">
      <KindTile kind={item.kind} size="sm" />
      <b>{item.title ?? label}</b>
      {meta && <small>{meta}</small>}
    </header>
  );
}

function MediaCard({ item, label, selected }: { item: CanvasNode; label: string; selected: boolean }) {
  const url = useMediaUrl(item);
  const [size, setSize] = useState("");
  const video = useRef<HTMLVideoElement>(null);
  return (
    <div className="cnv-media">
      <CardHead item={item} label={label} meta={size} />
      <div className="cnv-frame">
        {item.kind === "image" ? (
          <img
            src={url}
            alt={item.name ?? label}
            loading="lazy"
            decoding="async"
            draggable={false}
            onLoad={(e) => setSize(`${e.currentTarget.naturalWidth}×${e.currentTarget.naturalHeight}`)}
          />
        ) : (
          /* Hovering previews the clip silently, the way a contact sheet would;
             selecting the card hands over the real controls. */
          <video
            ref={video}
            className={selected ? "nodrag" : undefined}
            src={url}
            preload="metadata"
            muted={!selected}
            loop={!selected}
            playsInline
            controls={selected}
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration;
              if (Number.isFinite(d)) setSize(`${Math.floor(d / 60)}:${String(Math.round(d % 60)).padStart(2, "0")}`);
            }}
            onPointerEnter={() => {
              if (!selected) void video.current?.play().catch(() => {});
            }}
            onPointerLeave={() => {
              if (!selected) video.current?.pause();
            }}
          />
        )}
        {item.kind === "video" && !selected && (
          <span className="cnv-play-badge" aria-hidden="true">
            <Icon name="play" />
          </span>
        )}
      </div>
      {item.name && <span className="cnv-caption">{item.name}</span>}
    </div>
  );
}

function SaveArtifact({ artifactId, label }: { artifactId: string; label: string }) {
  const { t } = useI18n();
  const { preview } = usePreviewMode();
  const [error, setError] = useState<unknown>();
  return (
    <>
      <button
        type="button"
        className="cnv-ghost nodrag"
        disabled={!preview && !globalThis.ompStudioChrome?.exportArtifact}
        onClick={async () => {
          if (preview) return;
          setError(undefined);
          try {
            const result = await globalThis.ompStudioChrome!.exportArtifact!({ artifactId });
            if (!result.ok) setError(result);
          } catch (e) {
            setError(e);
          }
        }}
      >
        {label}
      </button>
      {error && <p role="alert" className="cnv-gen-error">{hostErrorMessage(error, t("media.failed"))}</p>}
    </>
  );
}

function AudioCard({ item, label }: { item: CanvasNode; label: string }) {
  const { t } = useI18n();
  const url = useMediaUrl(item);
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false),
    [progress, setProgress] = useState(0),
    [length, setLength] = useState(""),
    [failed, setFailed] = useState(false);
  const bars = waveform(item.artifactId ?? item.id);
  if (item.mimeType === "audio/pcm") return (
    <div className="cnv-audio">
      <CardHead item={item} label={label} />
      <p className="cnv-gen-note">{t("canvas.pcmPlayback")}</p>
      {item.artifactId && <SaveArtifact artifactId={item.artifactId} label={t("media.saveAs")} />}
    </div>
  );
  return (
    <div className="cnv-audio">
      <CardHead item={item} label={label} meta={length} />
      <div className="cnv-audio-body nodrag">
        <button
          type="button"
          className="cnv-audio-play"
          aria-label={t(playing ? "canvas.pause" : "canvas.play")}
          onClick={() => {
            const el = audio.current;
            if (!el) return;
            if (el.paused) void el.play().catch(() => setFailed(true));
            else el.pause();
          }}
        >
          <Icon name={playing ? "pause" : "play"} />
        </button>
        <div
          className="cnv-wave"
          role="slider"
          tabIndex={0}
          aria-label={item.name ?? label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
          style={{ "--p": progress } as CSSProperties}
          onPointerDown={(e) => {
            const el = audio.current;
            if (!el || !Number.isFinite(el.duration)) return;
            const box = e.currentTarget.getBoundingClientRect();
            el.currentTime = ((e.clientX - box.left) / box.width) * el.duration;
          }}
          onKeyDown={(e) => {
            const el = audio.current;
            if (!el || !Number.isFinite(el.duration)) return;
            if (e.key === "ArrowRight") el.currentTime = Math.min(el.duration, el.currentTime + 5);
            else if (e.key === "ArrowLeft") el.currentTime = Math.max(0, el.currentTime - 5);
            else return;
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          {bars.map((h, i) => (
            <i
              key={i}
              style={{ "--h": h } as CSSProperties}
              data-on={i / bars.length < progress || undefined}
            />
          ))}
        </div>
      </div>
      <audio
        ref={audio}
        src={url}
        preload="metadata"
        onError={() => setFailed(true)}
        onPlay={() => { setPlaying(true); setFailed(false); }}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setProgress(0);
        }}
        onTimeUpdate={(e) => {
          const el = e.currentTarget;
          if (el.duration) setProgress(el.currentTime / el.duration);
        }}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d)) setLength(`${Math.floor(d / 60)}:${String(Math.round(d % 60)).padStart(2, "0")}`);
        }}
      />
      {failed && <p role="alert" className="cnv-gen-error">{t("canvas.playbackFailed")}</p>}
      {item.name && <span className="cnv-caption">{item.name}</span>}
    </div>
  );
}

function TextCard({ item, label }: { item: CanvasNode; label: string }) {
  const { t } = useI18n();
  const buffer = useContext(BufferContext)!;
  const count = (item.text ?? "").length;
  return (
    <div className="cnv-note">
      <CardHead item={item} label={label} meta={count ? t("canvas.chars", { count }) : undefined} />
      <DraftText
        className="cnv-note-text"
        value={item.text ?? ""}
        label={label}
        placeholder={t("canvas.notePlaceholder")}
        commit={(text, group) => buffer.patch(item.id, { text }, true, group)}
      />
      {item.textTruncated && (
        <>
          <p className="cnv-gen-note" role="status">{t("canvas.excerpt")}</p>
          {item.artifactId && <SaveArtifact artifactId={item.artifactId} label={t("canvas.fullTranscript")} />}
        </>
      )}
    </div>
  );
}

/** Floating actions over the one selected card: extend it into a generator
 *  that takes it as input (wired up and placed to its right), duplicate, remove. */
function QuickBar({ item }: { item: CanvasNode }) {
  const { t } = useI18n();
  const actions = useContext(ActionsContext);
  if (!actions) return null;
  const next = isGen(item.kind) ? [] : consumers(item.kind);
  // No isVisible: React Flow shows it only while this is the one selected node.
  return (
    <NodeToolbar position={Position.Top} offset={12} className="cnv-quickbar">
      {next.map((kind) => (
        <button
          key={kind}
          type="button"
          className="cnv-quick-extend"
          style={{ "--k": KIND[kind].hue } as CSSProperties}
          onClick={() => actions.extend(item.id, kind)}
        >
          <Icon name={KIND[kind].icon} extra="sm" />
          {t(`canvas.${KIND[kind].label}`)}
        </button>
      ))}
      {next.length > 0 && <i aria-hidden="true" />}
      <button
        type="button"
        aria-label={t("canvas.duplicate")}
        data-tip={t("canvas.duplicate")}
        onClick={() => actions.duplicate([item.id])}
      >
        <Icon name="copy" extra="sm" />
      </button>
      <button
        type="button"
        className="cnv-quick-danger"
        aria-label={t("canvas.delete")}
        data-tip={t("canvas.delete")}
        onClick={() => actions.remove([item.id])}
      >
        <Icon name="trash" extra="sm" />
      </button>
    </NodeToolbar>
  );
}
