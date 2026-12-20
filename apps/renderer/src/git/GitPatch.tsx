import { useMemo, useState } from "react";
import { useI18n } from "../i18n";
import { ChunkedRows } from "../conversation/textChunks";
import { DiffLine } from "../review/DiffLine";
import { parsePatch, type ParsedPatch } from "./parsePatch";

const PAGE_ROWS = 600;
type Props = { split: boolean } & ({ patch: string; parsed?: never } | { parsed: ParsedPatch; patch?: never });

export function GitPatch({ patch, parsed, split }: Props) {
  const result = useMemo(() => parsed ?? parsePatch(patch), [parsed, patch]);
  const zh = useI18n().resolvedLanguage === "zh";
  const [position, setPosition] = useState({ result, page: 0 });
  const page = position.result === result ? position.page : 0;
  const start = page * PAGE_ROWS, end = Math.min(result.rows.length, start + PAGE_ROWS);
  const pages = Math.ceil(result.rows.length / PAGE_ROWS);
  return <>
    {result.limited && <div className="file-banner" role="status">{zh ? "补丁行数过多，仅显示部分内容。完整差异请在外部 Git 工具中查看。" : "Partial patch. Open an external Git client to see all lines."}</div>}
    {pages > 1 && <nav className="file-subbar" aria-label={zh ? "补丁分页" : "Patch pages"}>
      <button className="btn small outline" disabled={!page} onClick={() => setPosition({ result, page: page - 1 })}>{zh ? "上一页" : "Previous"}</button>
      <span>{page + 1} / {pages}</span>
      <button className="btn small outline" disabled={page + 1 >= pages} onClick={() => setPosition({ result, page: page + 1 })}>{zh ? "下一页" : "Next"}</button>
    </nav>}
    <ChunkedRows count={end - start} chunkClassName="cv-chunk-rows" renderRow={index => {
      const row = result.rows[start + index]!;
      return row.kind === "header" ? <div key={index} className="diff-head-row">{row.text}</div>
        : <DiffLine key={index} line={row} split={split} />;
    }} />
  </>;
}
