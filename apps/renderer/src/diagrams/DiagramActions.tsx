import { useState } from "react";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { exportDiagram } from "./diagramExport";

export type DiagramCanvas = "theme" | "light" | "grid";

export function DiagramActions({ svg, canvas, onCanvas }: {
  svg: string;
  canvas?: DiagramCanvas;
  onCanvas?: (value: DiagramCanvas) => void;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const next = canvas === "theme" ? "light" : canvas === "light" ? "grid" : "theme";
  const label = t("content.canvas." + next);
  return <>
    {onCanvas && <button type="button" className="icon-btn diagram-background" data-canvas={canvas} data-tip={label} aria-label={label}
      onClick={() => onCanvas(next)}><span className="diagram-swatch" /></button>}
    {(["svg", "png"] as const).map(format => {
      const tip = t(format === "svg" ? "content.saveSvg" : "content.savePng");
      return <button type="button" key={format} className="btn small ghost diagram-export" disabled={busy}
        data-tip={tip} aria-label={tip} onClick={event => {
          setBusy(true); setFailed(false);
          void exportDiagram(svg, format, event.currentTarget.ownerDocument)
            .catch(() => setFailed(true)).finally(() => setBusy(false));
        }}>
        <Icon name="download" extra="xs" />{format.toUpperCase()}
      </button>;
    })}
    {failed && <span role="alert" className="diagram-export-error">{t("content.exportFailed")}</span>}
  </>;
}
