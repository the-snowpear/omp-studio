import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Element, ElementContent } from "hast";
import { useI18n } from "../i18n";
import type { NumericTableData } from "../graphics/native-table-chart";
import { SvgFigureImage } from "../graphics/SvgFigureImage";
import { afterPreviewScroll, usePreviewVisibility } from "../graphics/previewActivity";
import { tableChartPool, type TableFigure } from "../content/workers/tableChartPool";
import { renderBytes } from "./renderCache";

function content(node: ElementContent): string {
  if (node.type === "text") return node.value;
  return node.type === "element" ? node.children.map(content).join("") : "";
}

// Require a column of measurements, not merely digits in version numbers and path names.
const measurement = /^[+-]?(?:[$€£¥]\s*)?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:e[+-]?\d+)?(?:\/\d+|\s*(?:%|[kmbt]|[a-zµ]+(?:\/[a-z]+)?|[万亿]))?$/i;

export function tableData(node?: Element): NumericTableData | undefined {
  if (!node) return;
  const rows: string[][] = [];
  let units = 0;
  for (const group of node.children) {
    if (group.type !== "element") continue;
    for (const row of group.tagName === "tr" ? [group] : group.children) {
      if (row.type !== "element" || row.tagName !== "tr") continue;
      if (rows.length > 2000) return;
      const cells = row.children.filter(cell => cell.type === "element" && (cell.tagName === "th" || cell.tagName === "td"));
      if (cells.length < 2 || cells.length > 8 || (rows[0] && cells.length !== rows[0].length)) return;
      const values = cells.map(content);
      if (values.some(value => value.length > 256)) return;
      for (const value of values) units += value.length;
      if (units > 256_000) return;
      rows.push(values);
    }
  }
  const header = rows.shift();
  if (!header || rows.length < 2 || !header.some((_, index) => {
    let count = 0;
    for (const row of rows) if (measurement.test(row[index]!.trim()) && ++count >= Math.max(2, rows.length / 2)) return true;
    return false;
  })) return;
  const data = { header, rows };
  return renderBytes(JSON.stringify(data)) <= 256_000 ? data : undefined;
}

export function NumericMarkdownTable({ node, children, streaming }: {
  node: Element | undefined; children: ReactNode; streaming: boolean;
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
  return <div ref={host}>
    <div className="md-table-wrap"><table>{children}</table></div>
    {figure && <div className="graphic-controls">
      <button type="button" className="btn small ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t(open ? "content.hideChart" : "content.showChart")}
      </button>
    </div>}
    {open && figure && <div className="md-native-table-chart">
      <SvgFigureImage source={figure.svg} alt={figure.alt} onFailure={() => setFigure(undefined)} />
    </div>}
  </div>;
}
