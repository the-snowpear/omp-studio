import type { CSSProperties } from "react";
import type { GenerationSpeedTelemetry, ReportedCredits, SessionCopilotCredits, SessionTelemetrySnapshot } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { usePreviewMode } from "../preview/PreviewContext";
import { previewTokenUsage } from "../preview/tokenUsagePreview";
import type { ViewedSessionTelemetryState } from "../telemetry/useViewedSessionTelemetry";
import { fmtTokens } from "./tokenUsage";
import { GenerationSpeed } from "./GenerationSpeed";
import "./tokenUsagePanel.css";

type UsageRow = { label: string; value: string };
export interface TokenUsageData {
  total: string;
  turn: string;
  cost: string;
  cacheHit: string;
  parts: { kind: "input" | "output" | "cache"; value: string; weight: number }[];
  rows: UsageRow[];
  offTranscript?: readonly {kind: string; requests: number; tokens: number}[] | undefined;
  decisionModels?: readonly {purpose: string; provider: string; model: string; requests: number; tokens: number}[] | undefined;
  details: UsageRow[];
  copilotCredits?: SessionCopilotCredits | undefined;
  generationSpeed?: GenerationSpeedTelemetry | undefined;
}

function formatCost(value: number): string {
  return Number.isFinite(value) && value > 0 ? `≈$${value.toFixed(4)}` : "—";
}

function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function liveTokenUsage(telemetry: SessionTelemetrySnapshot, zh: boolean): TokenUsageData {
  const { tokens, lastCompletedTurn: turn } = telemetry;
  const cache = tokens.cacheRead + tokens.cacheWrite;
  const generationSpeed = telemetry.generationSpeed;
  const latest = generationSpeed?.latestTurn;
  const completedAt = latest ? latest.completedAt ?? Date.parse(telemetry.capturedAt) : turn ? Date.parse(turn.completedAt) : NaN;
  const turnDuration = latest ? completedAt - latest.startedAt : turn?.durationMs;
  const sessionStart = generationSpeed?.turns[0]?.startedAt;
  const details: UsageRow[] = [
    { label: zh ? "推理 Token" : "Reasoning tokens", value: fmtTokens(tokens.reasoning) },
    { label: zh ? "缓存读取" : "Cache read", value: fmtTokens(tokens.cacheRead) },
    { label: zh ? "缓存写入" : "Cache write", value: fmtTokens(tokens.cacheWrite) },
  ];
  if (!generationSpeed && telemetry.generationTps !== undefined) details.push({ label: zh ? "原生平滑速率" : "Native smoothed rate", value: `${telemetry.generationTps.toFixed(1)} tok/s` });
  if (telemetry.advisorCost !== undefined) details.push({ label: zh ? "Advisor 费用" : "Advisor cost", value: formatCost(telemetry.advisorCost) });
  if (telemetry.treeCost !== undefined) details.push({ label: zh ? "会话树费用 (USD)" : "Session tree (USD)", value: `$${telemetry.treeCost.toFixed(4)}` });
  if (telemetry.budget) details.push({
    label: zh ? "费用预算" : "Budget",
    value: `${telemetry.budget.maxCost === null ? "—" : `$${telemetry.budget.maxCost}`} · ${telemetry.budget.limitReached ? (zh ? "已达上限" : "Cap reached") : (zh ? "未达上限" : "Below cap")}`,
  });
  for (const [kind, count] of Object.entries(telemetry.editRejections ?? {})) {
    details.push({ label: `${zh ? "编辑拒绝" : "Edit rejection"} · ${kind}`, value: String(count) });
  }
  if (telemetry.servedModel) details.push({ label: zh ? "实际服务模型" : "Served model", value: telemetry.servedModel });
  if (telemetry.requestedModel && telemetry.requestedModel !== telemetry.servedModel) {
    details.push({ label: zh ? "请求模型" : "Requested model", value: telemetry.requestedModel });
  }
  return {
    total: fmtTokens(tokens.total),
    generationSpeed,
    copilotCredits: telemetry.copilotCredits,
    offTranscript: telemetry.offTranscript, decisionModels: telemetry.decisionModels,
    turn: latest?.totalTokens !== undefined ? fmtTokens(latest.totalTokens) : turn ? fmtTokens(turn.total) : "—",
    cost: formatCost(tokens.cost),
    cacheHit: `${tokens.cacheRead + tokens.input > 0 ? Math.round(tokens.cacheRead / (tokens.cacheRead + tokens.input) * 100) : 0}%`,
    parts: [
      { kind: "input", value: fmtTokens(tokens.input), weight: tokens.input },
      { kind: "output", value: fmtTokens(tokens.output), weight: tokens.output },
      { kind: "cache", value: fmtTokens(cache), weight: cache },
    ],
    rows: [
      { label: zh ? "本轮输入 / 输出" : "Turn input / output", value: latest?.inputTokens !== undefined ? `${fmtTokens(latest.inputTokens)} / ${fmtTokens(latest.outputTokens)}` : turn ? `${fmtTokens(turn.input)} / ${fmtTokens(turn.output)}` : "—" },
      { label: zh ? "本轮耗时" : "Turn duration", value: turnDuration !== undefined ? formatDuration(turnDuration) : "—" },
      sessionStart !== undefined && Number.isFinite(completedAt) && !generationSpeed?.historyTruncated
        ? { label: zh ? "会话总耗时" : "Session duration", value: formatDuration(completedAt - sessionStart) }
        : { label: zh ? "上轮完成于" : "Last completed", value: Number.isFinite(completedAt) ? new Date(completedAt).toLocaleTimeString(zh ? "zh-CN" : "en-GB") : "—" },
    ],
    details,
  };
}

function UsageRows({ rows }: { rows: UsageRow[] }) {
  return <dl className="usage-rows">{rows.map(row => <div className="usage-row" key={row.label}>
    <dt>{row.label}</dt><dd>{row.value}</dd>
  </div>)}</dl>;
}

function CopilotCredits({ credits, zh }: { credits: SessionCopilotCredits; zh: boolean }) {
  const number = new Intl.NumberFormat(zh ? "zh" : "en", { maximumFractionDigits: 9 });
  const format = (charge: ReportedCredits) => `${number.format(charge.reported)}${charge.unreportedCalls ? "+" : ""}`;
  const rows = [
    ...(credits.subagents ? [{ label: zh ? "其中子代理" : "Of which subagents", value: format(credits.subagents) }] : []),
    ...(credits.retries ? [{ label: zh ? "其中重试前已计费的尝试" : "Of which discarded retry attempts", value: format(credits.retries) }] : []),
    ...(credits.unreportedCalls ? [{ label: zh ? "服务端未报告费用的调用" : "Calls without a reported charge", value: number.format(credits.unreportedCalls) }] : []),
  ];
  const title = zh ? "Copilot AI 积分" : "Copilot AI Credits";
  return <section className="usage-round" aria-label={title}>
    <UsageRows rows={[{ label: title, value: format(credits) }, ...rows]} />
  </section>;
}

export function TokenUsagePanel({ telemetry, previewTelemetry, view, onOpenCounter, onClose }: {
  telemetry: SessionTelemetrySnapshot | null;
  previewTelemetry?: SessionTelemetrySnapshot | undefined;
  view: ViewedSessionTelemetryState | undefined;
  onOpenCounter: () => void;
  onClose: () => void;
}) {
  const { preview, marks } = usePreviewMode();
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const source = preview ? previewTelemetry : telemetry;
  const data = source ? liveTokenUsage(source, zh) : preview ? previewTokenUsage(zh) : null;
  const status = preview ? (marks ? (zh ? "演示" : "Demo") : null)
    : !telemetry ? t(view?.status === "loading" ? "common.loading" : "common.unavailable")
    : t(view?.source === "persisted" ? "shell.lastRecorded" : view?.source === "archive-recomputed" ? "shell.currentEnvRecomputed" : "shell.realtime");
  const labels = { input: t("shell.inputTokens"), output: t("shell.outputTokens"), cache: t("shell.cacheTokens") };
  return <section className="usage-panel">
    <header className="usage-header">
      <Icon name="zap" extra="sm" /><h2>{t("shell.tokenUsage")}</h2>
      {status ? <span className="usage-status">{status}</span> : null}
      <button type="button" className="icon-btn usage-close" aria-label={zh ? "关闭用量详情" : "Close usage details"} onClick={onClose}><Icon name="x" extra="sm" /></button>
    </header>
    <div className="usage-scroll">
      {data ? <>
        <div className="usage-totals">
          <div><span className="usage-label">{t("shell.totalTokens")}</span><strong>{data.total}</strong><span className="usage-sub">{zh ? "本轮" : "This turn"} <b>{data.turn}</b></span></div>
          <div><span className="usage-label">{t("shell.cost")}</span><strong>{data.cost}</strong><span className="usage-sub">{zh ? "缓存命中" : "Cache hit"} <b className="usage-cache-hit">{data.cacheHit}</b></span></div>
        </div>
        {data.copilotCredits && <CopilotCredits credits={data.copilotCredits} zh={zh} />}
        <section className="usage-composition" aria-label={t("shell.composition")}>
          <div className="usage-section-label">{zh ? "用量构成" : "Token breakdown"}</div>
          <div className="usage-bar" aria-hidden="true">{data.parts.filter(part => part.weight > 0).map(part => <i key={part.kind} className={`usage-${part.kind}`} style={{ flexGrow: part.weight }} />)}</div>
          <dl className="usage-legend">{data.parts.map(part => <div key={part.kind}>
            <dt><i className={`usage-${part.kind}`} />{labels[part.kind]}</dt><dd>{part.value}</dd>
          </div>)}</dl>
        </section>
        <div className="usage-round"><UsageRows rows={data.rows} /></div>
        <GenerationSpeed key={preview ? "preview" : telemetry?.sessionId} data={data.generationSpeed} />
        {([
          { key: "off", icon: "layers", title: zh ? "旁路辅助调用" : "Off-transcript calls", note: zh ? "不进入对话的后台调用" : "Background calls outside the chat", rows: data.offTranscript?.map(row => ({
            id: row.kind, label: ({ title: zh ? "会话标题" : "Session title", jobCaption: zh ? "作业摘要" : "Job caption", judge: zh ? "评判" : "Judge", cacheWarming: zh ? "缓存预热" : "Cache warming" } as Record<string, string>)[row.kind] ?? row.kind, detail: undefined, requests: row.requests, tokens: row.tokens })) },
          { key: "judge", icon: "brain", title: zh ? "评判模型" : "Decision models", note: zh ? "原生 Judge 按用途计" : "Native judges by purpose", rows: data.decisionModels?.map(row => ({
            id: `${row.provider}/${row.model}/${row.purpose}`, label: row.purpose, detail: `${row.provider}/${row.model}`, requests: row.requests, tokens: row.tokens })) },
        ] as const).map(group => {
          if (!group.rows?.length) return null;
          const tokens = group.rows.reduce((sum, row) => sum + row.tokens, 0);
          const requests = group.rows.reduce((sum, row) => sum + row.requests, 0);
          return <details key={group.key} className="usage-disclosure">
            <summary data-marker="none"><Icon name={group.icon} extra="sm" /><span>{group.title}</span><span className="usage-summary-meta">{fmtTokens(tokens)} · {requests} {zh ? "次" : requests === 1 ? "call" : "calls"}</span><Icon name="chevron-r" extra="sm usage-chevron" /></summary>
            <div className="usage-disclosure-body">
              <p className="usage-share-note">{group.note}</p>
              <ul className="usage-share">{group.rows.map(row => <li key={row.id}>
                <span className="usage-share-label">{row.label}{row.detail ? <code>{row.detail}</code> : null}</span>
                <span className="usage-share-value">{fmtTokens(row.tokens)}<small>{row.requests} {zh ? "次" : row.requests === 1 ? "call" : "calls"}</small></span>
                <i className="usage-share-bar" aria-hidden style={{ "--share": `${tokens > 0 ? Math.max(2, row.tokens / tokens * 100) : 0}%` } as CSSProperties} />
              </li>)}</ul>
            </div>
          </details>;
        })}
        <details className="usage-disclosure">
          <summary data-marker="none"><Icon name="chart" extra="sm" /><span>{zh ? "更多用量明细" : "More usage details"}</span><Icon name="chevron-r" extra="sm usage-chevron" /></summary>
          <div className="usage-disclosure-body"><UsageRows rows={data.details} /></div>
        </details>
      </> : <div className="usage-empty" role="status"><Icon name="chart" /><strong>{view?.status === "loading" ? (zh ? "正在读取用量…" : "Loading usage…") : (zh ? "暂无用量记录" : "No usage recorded")}</strong><p>{zh ? "会话用量可用后，将在这里显示。" : "Session usage will appear here when available."}</p></div>}
    </div>
    <footer className="telemetry-footer"><button type="button" onClick={onOpenCounter}><Icon name="code" extra="sm" /><span>{zh ? "离线 Token 计数" : "Offline token counter"}</span><Icon name="external" extra="sm" /></button></footer>
  </section>;
}
