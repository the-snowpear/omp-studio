import { memo, useEffect, useRef, useState } from "react";
import type { HighlightResult } from "./pool";
import { HIGHLIGHT_MAX_UNITS, type HighlightToken } from "./protocol";
import { renderHighlightTokens, splitTokensByLine } from "./renderTokens";
import { highlightPool } from "./service";
import { useHighlightVisibility } from "./visibility";

const STREAM_UNITS = 16 * 1024;
const STREAM_INTERVAL_MS = 180;

function diffLines(code: string, tokens?: HighlightToken[]) {
  const rows = code.split("\n");
  const colors = tokens && splitTokensByLine(tokens);
  return rows.map((row, index) => {
    if (!row && index === rows.length - 1) return null;
    const kind = /^(@@|diff |index |--- |\+\+\+ )/.test(row) ? "hunk" : row[0] === "+" ? "add" : row[0] === "-" ? "del" : "context";
    const segments = colors?.[index];
    return <span key={index} className={"md-diff-line " + kind}>
      {segments ? renderHighlightTokens(segments) : row}{index < rows.length - 1 ? "\n" : ""}
    </span>;
  });
}

/** The header and the scroll box remain mounted while the worker paints this code. */
export const HighlightedCode = memo(function HighlightedCode({ language, code, streaming = false }: {
  language: string; code: string; streaming?: boolean;
}) {
  const element = useRef<HTMLElement>(null);
  const last = useRef(performance.now());
  const eligible = code.length <= (streaming ? STREAM_UNITS : HIGHLIGHT_MAX_UNITS);
  const [result, setResult] = useState<{ code: string; language: string; value: HighlightResult } | undefined>(() => {
    const value = eligible ? highlightPool.peek(language, code) : undefined;
    return value === undefined ? undefined : { code, language, value };
  });
  const current = result?.code === code && result.language === language ? result.value : undefined;
  const { active, visibleRef } = useHighlightVisibility(element, eligible && current === undefined);

  useEffect(() => {
    if (!eligible || !active || current !== undefined) return;
    let alive = true;
    let cancel: (() => void) | undefined;
    const request = () => {
      if (cancel !== undefined || !alive) return;
      const response = highlightPool.request(language, code, {
        priority: () => !alive ? "none" : visibleRef.current ? "visible" : "overscan",
        result: value => { if (alive) setResult({ code, language, value }); },
      });
      if (response.status === "accepted") { cancel = response.cancel; last.current = performance.now(); }
      if (response.status === "rejected") setResult({ code, language, value: { ok: false, reason: "unavailable" } });
    };
    let unsubscribe: (() => void) | undefined;
    const start = () => { unsubscribe = highlightPool.onSlot(request); request(); };
    const wait = streaming ? STREAM_INTERVAL_MS - (performance.now() - last.current) : 0;
    const timer = wait > 0 ? setTimeout(start, wait) : undefined;
    if (!timer) start();
    return () => { alive = false; clearTimeout(timer); cancel?.(); unsubscribe?.(); };
  }, [code, language, eligible, streaming, active, current, visibleRef]);

  const tokens = current?.ok ? current.tokens : undefined;
  const prefix = streaming && eligible && result?.value.ok && language === result.language && code.startsWith(result.code) ? result : undefined;
  return <code ref={element} className={"syntax language-" + language} data-highlight-state={tokens ? "ready" : eligible && !current ? "pending" : "plain"}>
    {language === "diff" ? diffLines(code, tokens) : tokens ? renderHighlightTokens(tokens)
      : prefix?.value.ok ? <>{renderHighlightTokens(prefix.value.tokens)}{code.slice(prefix.code.length)}</> : code}
  </code>;
});
