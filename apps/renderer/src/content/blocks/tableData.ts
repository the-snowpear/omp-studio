import type { Element, ElementContent } from "hast";
import type { NumericTableData } from "../../graphics/native-table-chart";
import { renderBytes } from "../../conversation/renderCache";

export function cellText(node: ElementContent): string {
  if (node.type === "text") return node.value;
  return node.type === "element" ? node.children.map(cellText).join("") : "";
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
      const values = cells.map(cellText);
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
