import { useMemo, useRef } from "react";
import { ChunkedRows } from "../conversation/textChunks";
import { useHighlightedBatch, renderHighlightTokens, splitTokensByLine, usePathLanguage } from "../highlight/toolCodeHighlight";
import { DiffLine, type ChangesDiffLine } from "./DiffLine";

type Row = ChangesDiffLine | { kind: "header"; text: string };
type Side = { language: string | undefined; text: string; indices: number[]; side: "before" | "after" };

/** Headers, collapsed sections and gaps end a lexical context. Neither signs nor numbers enter the grammar. */
export function highlightSources(rows: readonly Row[], oldLanguage?: string, newLanguage?: string) {
  const sources: Side[] = [];
  for (const side of ["before", "after"] as const) {
    const language = side === "before" ? oldLanguage : newLanguage;
    if (!language) continue;
    let group: Side | undefined;
    let previous = -1;
    rows.forEach((line, index) => {
      if (line.kind !== "row") { group = undefined; return; }
      if (line.mark === (side === "before" ? "+" : "-")) return;
      const number = Number(side === "before" ? line.oldLn : line.newLn);
      if (!group || number !== previous + 1) {
        group = { language, text: "", indices: [], side };
        sources.push(group);
      }
      group.text += (group.indices.length ? "\n" : "") + line.text;
      group.indices.push(index);
      previous = number;
    });
  }
  return sources;
}

export function ReviewRows({ rows, path, originalPath, split }: {
  rows: readonly Row[]; path?: string | undefined; originalPath?: string | undefined; split: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const language = usePathLanguage();
  const sources = useMemo(() => highlightSources(rows, language(originalPath ?? path), language(path)), [rows, path, originalPath, language]);
  const tokens = useHighlightedBatch(sources, { rootRef: root });
  const styled = useMemo(() => {
    const result: { before?: React.ReactNode; after?: React.ReactNode }[] = rows.map(() => ({}));
    sources.forEach(({ indices, side }, i) => {
      const value = tokens[i];
      if (!value) return;
      const groups = splitTokensByLine(value);
      if (groups.length !== indices.length) return;
      indices.forEach((row, j) => { result[row]![side] = renderHighlightTokens(groups[j]!); });
    });
    return result;
  }, [rows, tokens, sources]);
  return <div ref={root} className="review-lines">
    <ChunkedRows count={rows.length} chunkClassName="cv-chunk-rows" renderRow={index => {
      const row = rows[index]!;
      return row.kind === "header" ? <div key={index} className="diff-head-row">{row.text}</div>
        : <DiffLine key={index} line={row} split={split} {...styled[index]} />;
    }} />
  </div>;
}
