import { useEffect, useState } from "react";
import { highlightPool } from "../highlight/service";
import type { HighlightResult } from "../highlight/pool";
import { renderHighlightTokens } from "../highlight/renderTokens";
import { useI18n } from "../i18n";
import type { Grammar } from "../highlight/languages";
import { HIGHLIGHT_MAX_UNITS } from "../highlight/protocol";
import type { FileDocumentSnapshot } from "./fileDocuments";

/** Shiki runs only in an explicitly opened read-only source view, with the shared worker limits. */
export function HighlightedSource({ state, grammar, fontSize, wrap }: {
  state: FileDocumentSnapshot; grammar: Grammar; fontSize: number; wrap: boolean;
}) {
  const zh = useI18n().resolvedLanguage === "zh";
  const { draft } = state;
  const [revision, retry] = useState(0);
  const [result, setResult] = useState<{ draft: typeof draft; grammar: Grammar; value: HighlightResult }>();
  const ready = result?.draft === draft && result.grammar === grammar ? result.value : undefined;
  const large = draft.length > HIGHLIGHT_MAX_UNITS;
  useEffect(() => {
    if (large) return;
    let active = true;
    const done = (value: HighlightResult) => { if (active) setResult({ draft, grammar, value }); };
    const request = highlightPool.request(grammar, draft.toString(), { priority: () => active ? "visible" : "none", result: done });
    if (request.status !== "accepted") done({ ok: false, reason: request.status });
    return () => { active = false; request.cancel(); };
  }, [grammar, draft, revision, large]);
  return <div className="file-highlighted-source">
    <div className="file-subbar" role="status">
      {large ? (zh ? "超出只读着色范围，显示原文。" : "Highlight limit exceeded. Showing plain text.")
        : ready?.ok ? (zh ? "当前草稿 · 只读着色" : "Current draft · Read-only highlight")
        : ready ? (zh ? "着色失败，已保留原文。" : "Highlighting failed. Showing plain text.")
        : (zh ? "正在加载语法…" : "Loading syntax…")}
      {ready && !ready.ok && <button className="btn small outline" onClick={() => { setResult(undefined); retry(value => value + 1); }}>{zh ? "重试" : "Retry"}</button>}
    </div>
    <pre tabIndex={0} style={{ fontSize, whiteSpace: wrap ? "pre-wrap" : "pre" }}><code>{ready?.ok ? renderHighlightTokens(ready.tokens) : state.text}</code></pre>
  </div>;
}
