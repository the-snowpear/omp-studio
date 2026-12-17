import { useEffect, useState, type ReactNode } from "react";
import type { HighlightToken } from "../highlight/protocol";
import { renderHighlightTokens } from "../highlight/renderTokens";
import type { GrepMatchRange, GrepMatchRequest } from "./grepMatches";

export type GrepSearch = { pattern: string; caseSensitive: boolean };

export function useGrepMatches(texts: string[], search: GrepSearch | undefined, codeFrame = false): GrepMatchRange[][] {
  const key = search?.pattern && texts.length ? JSON.stringify({ texts, ...search, codeFrame } satisfies GrepMatchRequest) : "";
  const [result, setResult] = useState<{ key: string; ranges: GrepMatchRange[][] }>();
  useEffect(() => {
    if (!key || typeof Worker === "undefined") return;
    let worker: Worker;
    try { worker = new Worker(new URL("./grepMatches.worker.ts", import.meta.url), { type: "module" }); }
    catch { return; }
    let active = true;
    const stop = () => { active = false; clearTimeout(timeout); worker.terminate(); };
    const timeout = setTimeout(stop, 2000);
    worker.onmessage = (event: MessageEvent<GrepMatchRange[][]>) => {
      if (active) setResult({ key, ranges: event.data });
      stop();
    };
    worker.onerror = stop;
    worker.postMessage(JSON.parse(key) as GrepMatchRequest);
    return stop;
  }, [key]);
  return result?.key === key ? result.ranges : [];
}

/** Decorate text leaves so matches can cross syntax tokens without losing their colors. */
export function renderGrepMatches(text: string, ranges: readonly GrepMatchRange[] = [], tokens?: readonly HighlightToken[], className = "grep-match"): ReactNode {
  if (!ranges.length) return tokens?.length ? renderHighlightTokens(tokens) : text;
  let offset = 0, rangeIndex = 0;
  const renderText = (value: string): ReactNode => {
    const parts: ReactNode[] = [];
    const end = offset + value.length;
    let cursor = offset;
    while (rangeIndex < ranges.length) {
      const [start, stop] = ranges[rangeIndex]!;
      if (start >= end) break;
      if (stop <= cursor) { rangeIndex++; continue; }
      const from = Math.max(cursor, start), to = Math.min(end, stop);
      if (from > cursor) parts.push(value.slice(cursor - offset, from - offset));
      parts.push(<mark className={className} key={from}>{value.slice(from - offset, to - offset)}</mark>);
      cursor = to;
      if (stop <= end) rangeIndex++;
      else break;
    }
    if (cursor < end) parts.push(value.slice(cursor - offset));
    offset = end;
    return parts;
  };
  const renderTokens = (items: readonly HighlightToken[]): ReactNode => items.map((token, index) => token.type === "text"
    ? renderText(token.value)
    : <span key={index} className={token.classes.join(" ")}>{renderTokens(token.children)}</span>);
  return tokens?.length ? renderTokens(tokens) : renderText(text);
}
