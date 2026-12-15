import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Element } from "hast";
import { useI18n } from "../../i18n";
import { afterPreviewScroll, usePreviewVisibility } from "../../graphics/previewActivity";
import { DiagramFigure } from "../../diagrams/MermaidFigure";
import { tableChartPool, type TableFigure } from "../workers/tableChartPool";
import { CopyControl } from "./CopyControl";
import { cellText, tableData } from "./tableData";

function tableTsv(table: Element) {
  const rows: string[] = [];
  for (const section of table.children) {
    if (section.type !== "element") continue;
    for (const row of section.children) {
      if (row.type === "element" && row.tagName === "tr") {
        rows.push(row.children.filter(cell => cell.type === "element")
          .map(cell => cellText(cell).replace(/[\t\r\n]+/g, " ")).join("\t"));
      }
    }
  }
  return rows.join("\n");
}

export function TableBlockView({ node, children, streaming, source }: {
  node: Element; children: ReactNode; streaming: boolean; source: string;
}) {
  const { t } = useI18n();
  const host = useRef<HTMLDivElement>(null);
  const visible = usePreviewVisibility(host, true);
  const [open, setOpen] = useState(true);
  const [figure, setFigure] = useState<TableFigure>();
  useEffect(() => {
    setFigure(undefined);
    if (streaming || !visible || typeof Worker === "undefined") return;
    const data = tableData(node);
    if (!data) return;
    let cancelCommit = () => {};
    const cancel = tableChartPool.request(data, next => {
      cancelCommit = afterPreviewScroll(host.current, () => setFigure(next));
    });
    return () => { cancelCommit(); cancel(); };
  }, [node, streaming, visible]);
  return <div ref={host} className="md-table-block">
    <div className="md-table-shell">
      <div className="md-table-tools">
        <CopyControl value={source} label={t("content.copyMarkdown")}>MD</CopyControl>
        <CopyControl value={tableTsv(node)} label={t("content.copyTsv")}>TSV</CopyControl>
      </div>
      <div className="md-table-wrap"><table>{children}</table></div>
    </div>
    {figure && <div className="graphic-controls">
      <button type="button" className="btn small ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t(open ? "content.hideChart" : "content.showChart")}
      </button>
    </div>}
    {open && figure && <div className="md-native-table-chart">
      <DiagramFigure kind="chart" code={source} svg={figure.svg} alt={figure.alt} onFailure={() => setFigure(undefined)} />
    </div>}
  </div>;
}
