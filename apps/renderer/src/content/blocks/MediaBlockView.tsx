import { useCallback, useState, type ReactNode } from "react";
import { mermaidBudget } from "../../conversation/mermaidQueue";
import { LazyMermaid } from "../../conversation/LazyMermaid";
import { DiagramFigure } from "../../diagrams/MermaidFigure";
import { GraphicPreview } from "../../graphics/GraphicPreview";
import type { GraphicFormat } from "../../graphics/graphic-types";
import { useI18n } from "../../i18n";
import { Icon } from "../../icons";

export function MediaBlockView({ kind, code, streaming, frame }: {
  kind: GraphicFormat; code: string; streaming: boolean; frame: ReactNode;
}) {
  const { t } = useI18n();
  const [source, setSource] = useState(false);
  const [failed, setFailed] = useState<string>();
  const fail = useCallback(() => setFailed(code), [code]);
  const showSource = useCallback(() => setSource(true), []);
  const mermaid = kind === "mermaid" || kind === "mmd";
  if (failed === code || (mermaid && !mermaidBudget(code).allowed)) return <>{frame}</>;
  if (source) return <div className="md-media-source">
    <button type="button" className="btn small ghost" onClick={() => setSource(false)}><Icon name="eye" extra="sm" />{t("content.preview")}</button>
    {frame}
  </div>;
  if (kind === "svg") return <DiagramFigure kind="svg" code={code} svg={code} streaming={streaming} onFailure={fail} onSource={showSource} />;
  if (mermaid) return <LazyMermaid code={code} onFailure={fail} onSource={showSource} />;
  return <GraphicPreview name={"graphic." + kind} text={code} onFailure={fail} onSource={showSource} />;
}
