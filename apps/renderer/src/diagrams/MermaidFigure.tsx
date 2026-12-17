import { useState } from "react";
import { useOptionalDock } from "../dock/DockContext";
import type { DiagramPanelDescriptor } from "../dock/types";
import { useConversationView } from "../conversationWorkspace/Context";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { SvgFigureImage } from "../graphics/SvgFigureImage";
import { DiagramActions, type DiagramCanvas } from "./DiagramActions";
import { openDiagram } from "./diagramWindows";
import "./diagrams.css";

export function DiagramFigure({ code, svg, kind = "mermaid", title, alt, streaming, onFailure, onSource }: DiagramPanelDescriptor & {
  svg: string; alt?: string; streaming?: boolean; onFailure?: ((reason: string) => void) | undefined; onSource?: (() => void) | undefined;
}) {
  const dock = useOptionalDock(), view = useConversationView(), { t } = useI18n();
  const [canvas, setCanvas] = useState<DiagramCanvas>("theme");
  const label = title ?? (kind === "mermaid" ? "Mermaid" : kind === "svg" ? "SVG" : t("content.chartTitle"));
  return <figure className={"mermaid-figure diagram-figure is-" + kind}>
    <div className="mermaid-figure-head">
      <span className="diagram-kind">{label}</span>
      {onSource && <button type="button" className="icon-btn" aria-label={t("diagrams.source")} data-tip={t("diagrams.source")}
        onClick={onSource}><Icon name="code" /></button>}
      {!streaming && <DiagramActions svg={svg} {...(kind === "svg" && { canvas, onCanvas: setCanvas })} />}
      {dock && !streaming && <button type="button" className="icon-btn" aria-label={t("diagrams.open")} data-tip={t("diagrams.open")}
        onClick={() => openDiagram(dock.store, code, svg, view?.store.nextWindowRect({ width: 900, height: 680 }), { kind, ...(title && { title }) })}>
        <Icon name="expand" />
      </button>}
    </div>
    <div className="mermaid-box" data-canvas={canvas}>
      <SvgFigureImage source={svg} alt={alt || label} streaming={!!streaming} onFailure={onFailure} />
    </div>
  </figure>;
}

export const MermaidFigure = DiagramFigure;
