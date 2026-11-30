import { createContext, memo, useContext, useEffect, useState } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import type { CanvasNodeKind } from "@omp-studio/studio-protocol";
import { Icon, type IconName } from "../../icons";
import { useI18n } from "../../i18n";
import { usePreviewMode } from "../../preview/PreviewContext";
import { previewMediaUrl } from "../../preview/mediaFixtureUrls";
import { artifactUrl } from "../../media/artifactUrl";
import type { CanvasBuffer, FlowNode } from "../document";

export const BufferContext = createContext<CanvasBuffer | null>(null);
export const nodeLabels: Record<CanvasNodeKind, string> = { text: "text", image: "image", audio: "audio", video: "video", "gen.image": "genImage", "gen.video": "genVideo", "gen.speech": "speech", "gen.transcribe": "transcribe" };
export const nodeIcons: Record<CanvasNodeKind, IconName> = { text: "type", image: "image", audio: "pulse", video: "play", "gen.image": "wand", "gen.video": "slides", "gen.speech": "mic", "gen.transcribe": "type" };
export function DraftText({ value, label, commit }: { value: string; label: string; commit(value: string): void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return <textarea className="nodrag nowheel" aria-label={label} placeholder={label} maxLength={20000} value={draft} onChange={e => setDraft(e.target.value)} onBlur={() => { if (draft !== value) commit(draft); }} />;
}
export const CanvasNodeView = memo(function CanvasNodeView({ data: { item }, selected }: NodeProps<FlowNode>) {
  const buffer = useContext(BufferContext)!;
  const { t } = useI18n(), { preview } = usePreviewMode();
  const label = t(`canvas.${nodeLabels[item.kind]}`);
  const url = item.artifactId ? preview ? previewMediaUrl(item.kind) : artifactUrl(item.artifactId) : undefined;
  return <article className="cv-node" data-kind={item.kind}>
    <header><Icon name={nodeIcons[item.kind]} /><b>{item.title ?? label}</b></header>
    {item.kind === "text" && <DraftText value={item.text ?? ""} label={label} commit={text => buffer.patch(item.id,{text})} />}
    {item.kind === "image" && <img className="cv-image" src={url} alt={item.name ?? label} loading="lazy" decoding="async" draggable={false} />}
    {item.kind === "video" && <video className="cv-image nodrag" src={url} preload="metadata" muted playsInline controls={selected} />}
    {item.kind === "audio" && <audio className="nodrag" src={url} controls preload="none" />}
    {item.name && <small className="cv-filename">{item.name}</small>}
    {!item.kind.startsWith("gen.") && <Handle type="target" position={Position.Left} id="result" isConnectable={false} className="cv-result-handle" />}
    <Handle type="source" position={Position.Right} id="out" />
  </article>;
});
