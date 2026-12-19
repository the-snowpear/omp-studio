import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useI18n } from "../i18n";
import { timelineStructureToken, type TimelineRow } from "./conversationViewModel";
import type { AssistantRunEntry } from "./ConversationItemView";
import "./replyUsage.css";

type Turn = { input: number; output: number; cost: number | undefined };
type Line = { request: string; turn: string; detail: string };
const UsageContext = createContext<ReadonlyMap<string, Line> | null>(null);

const count = (value: number) => value.toLocaleString("en-US");
const dollars = (value?: number) => !value ? "" : value < 0.005 ? "<$0.01" : `$${value.toFixed(2)}`;
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

/** A notice may split a visual run. Count from the prompt, never from the first mounted virtual row. */
function usageLines(rows: readonly TimelineRow[], items: Set<string>, zh: boolean) {
  const lines = new Map<string, Line>();
  let start: number | undefined;
  let turn: Turn | undefined;
  for (const row of rows) {
    if (row.type === "resetBoundary") {
      turn = undefined;
      start = undefined;
    }
    if (row.type === "user" || row.type === "extension") {
      // Older peers omit turnStartedAt. Live delegations and agent assignments do not restart the clock.
      const legacyPrompt = row.type === "user" || row.forwardedBy === "btw";
      if (row.turnStartedAt === null || (row.turnStartedAt === undefined && !legacyPrompt)) continue;
      start = row.turnStartedAt ?? Date.parse(row.createdAt);
      turn = { input: 0, output: 0, cost: 0 };
    }
    if (row.type !== "assistant") continue;
    const usage = row.requestUsage;
    if (!usage) {
      // Old messages or a partial archive must not give a plausible-looking subtotal.
      turn = undefined;
      continue;
    }
    const elapsed = start && usage.completedAt && usage.completedAt > start ? usage.completedAt - start : undefined;
    const duration = row.turnLatency?.totalMs;
    const ttft = row.turnLatency?.ttftMs;
    const stamp = usage.completedAt ?? Date.parse(row.createdAt);
    const request = [
      items.has("request.stamp") && Number.isFinite(stamp) && new Date(stamp).toLocaleTimeString(zh ? "zh-CN" : "en-US", { hour12: false }),
      items.has("request.delta") && elapsed && `Δ ${seconds(elapsed)}`,
      items.has("request.duration") && duration && seconds(duration),
      items.has("request.input") && `${zh ? "输入" : "In"} ${count(usage.input)}`,
      items.has("request.output") && `${zh ? "输出" : "Out"} ${count(usage.output)}`,
      items.has("request.cache") && `${zh ? "缓存读取" : "Cache read"} ${count(usage.cacheRead)}`,
      items.has("request.ttft") && ttft !== undefined && `${zh ? "首个 token" : "TTFT"} ${ttft} ms`,
      items.has("request.rate") && duration && `${(1000 * usage.output / duration).toFixed(1)} tok/s`,
      items.has("request.cost") && dollars(usage.cost),
    ].filter(Boolean).join(" · ");
    let summary = "", detail = "";
    if (turn) {
      turn.input += usage.input;
      turn.output += usage.output;
      turn.cost = turn.cost === undefined || usage.cost === undefined ? undefined : turn.cost + usage.cost;
      if (usage.final && (turn.input + turn.output || turn.cost)) {
        summary = [
          items.has("turn.time") && elapsed && seconds(elapsed),
          items.has("turn.tokens") && `${count(turn.input + turn.output)} tokens`,
          items.has("turn.cost") && dollars(turn.cost),
        ].filter(Boolean).join(" · ");
        if (items.has("turn.tokens")) detail = zh
          ? `输入 ${count(turn.input)} · 输出 ${count(turn.output)} · 不含缓存读取`
          : `${count(turn.input)} in · ${count(turn.output)} out · Excludes cache reads`;
      }
    }
    if (usage.final) { turn = undefined; start = undefined; }
    if (summary || request) lines.set(row.itemId, { request, turn: summary, detail });
  }
  return lines;
}

export function ReplyUsageProvider({ rows, items, children }: {
  rows: readonly TimelineRow[]; items: readonly string[] | undefined; children: ReactNode;
}) {
  const zh = useI18n().resolvedLanguage === "zh";
  const selection = items?.join(",");
  const token = timelineStructureToken(rows);
  const lines = useMemo(() => selection ? usageLines(rows, new Set(selection.split(",")), zh) : null, [selection, token, zh]);
  return <UsageContext.Provider value={lines}>{children}</UsageContext.Provider>;
}

export function ReplyUsage({ entries }: { entries: readonly AssistantRunEntry[] }) {
  const lines = useContext(UsageContext);
  const zh = useI18n().resolvedLanguage === "zh";
  if (!lines?.size) return null;
  const requests: ReactNode[] = [], totals: ReactNode[] = [];
  for (const { row } of entries) {
    const line = lines.get(row.itemId);
    if (line?.request) requests.push(<li key={row.itemId}>{line.request}</li>);
    if (line?.turn) totals.push(<span key={row.itemId} data-tip={line.detail || undefined}>{zh ? "本轮" : "This turn"} · {line.turn}</span>);
  }
  if (!requests.length && !totals.length) return null;
  return <div className="reply-usage">
    {totals}
    {requests.length > 0 && <details>
      <summary>{zh ? "请求明细" : "Request details"} ({requests.length})</summary>
      <ol>{requests}</ol>
    </details>}
  </div>;
}
