import { secondaryRead } from "./conversationWorkspace/projectReads";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import { usePreviewMode } from "./preview/PreviewContext";
import { PREVIEW_STATS_TOTALS } from "./preview/fixtures";
import { useI18n } from "./i18n";
import { hostErrorMessage } from "./hostError";
import { Icon, type IconName } from "./icons";
import { buildPreviewUsage, fmtTokens } from "./usage/tokenUsage";
import "./statistics.css";

type Phase = "loading" | "ready" | "unavailable";

/**
 * Native statistics page.
 *
 * Everything below the shell's tab bar is the upstream `omp stats` dashboard
 * itself, embedded from its loopback origin. It already ships every section,
 * drill-down and trace view, and it carries its own range switcher and sync
 * button, so this page deliberately adds no toolbar of its own: a second set of
 * controls would drift from the panel and duplicate what is already on screen.
 *
 * Studio only owns the two states the embed cannot express — while the panel is
 * starting, and when no panel could be reached at all.
 *
 * Preview mode never fakes the embed: an iframe pointed at a fabricated URL
 * would claim a local service exists when it does not. Preview shows demo
 * aggregates and says so.
 */
export function StatisticsPage({ client, workspaceId, sessionId }: { client: StudioClient; workspaceId?: string | undefined; sessionId?: string | undefined }) {
  const { preview, marks } = usePreviewMode();
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [phase, setPhase] = useState<Phase>("loading");
  const [url, setUrl] = useState<string | undefined>(undefined);
  const [reason, setReason] = useState("");
  const [attempt, setAttempt] = useState(0);
  const source = useMemo(() => secondaryRead(client, "stats.dashboard", { workspaceId, sessionId, locale: resolvedLanguage }, {}),
    [client, workspaceId, sessionId, resolvedLanguage]);
  const loadedUrl = useRef<string | undefined>(undefined);
  const epochRef = useRef(0);

  const connect = useCallback(async (probeOnly: boolean) => {
    const epoch = ++epochRef.current;
    setPhase("loading");
    let failure: string;
    try {
      // Chromium fires load even for chrome-error:// pages. Verify the live endpoint
      // without consuming a prefetched URL or restarting the service behind the frame.
      const result = probeOnly ? await client.query("stats.dashboard", { probeOnly: true }) : await source.refresh();
      if (epoch !== epochRef.current) return;
      if (result.available && result.url) {
        const dashboard = new URL(result.url);
        const next = globalThis.OMP_STUDIO_WEB_ENTRY ? `/stats/${dashboard.search}${dashboard.hash}` : result.url;
        if (probeOnly) loadedUrl.current = next;
        setUrl(next);
        if (loadedUrl.current === next) setPhase("ready");
        return;
      }
      failure = result.reason ?? (zh ? "本机统计面板不可用。" : "The local statistics panel is unavailable.");
    } catch (cause) {
      if (epoch !== epochRef.current) return;
      failure = hostErrorMessage(cause, zh ? "统计面板不可用" : "Statistics panel unavailable");
    }
    source.invalidate();
    loadedUrl.current = undefined;
    setUrl(undefined);
    setReason(failure);
    setPhase("unavailable");
  }, [client, source, zh]);

  useEffect(() => {
    if (preview) {
      loadedUrl.current = undefined;
      setUrl(undefined);
    } else {
      void connect(false);
    }
    return () => { epochRef.current++; };
  }, [connect, preview, attempt]);

  const openExternal = useCallback(() => {
    void client.command("usage.openDashboard", {});
  }, [client]);

  if (preview) {
    return <StatisticsPreview zh={zh} marks={marks} />;
  }

  if (phase === "unavailable") {
    return (
      <div className="stats-page">
        <div className="stats-fallback">
          <div className="stats-fallback-card">
            <span className="stats-fallback-icon" aria-hidden="true"><Icon name="plug" /></span>
            <p className="stats-fallback-title">{zh ? "无法连接本机统计面板" : "Cannot reach the local statistics panel"}</p>
            <p className="stats-fallback-detail">{reason}</p>
            <p className="stats-fallback-hint">
              {zh
                ? "统计面板由本机 OMP Runtime 提供。确认 Runtime 已启动后重试，或在浏览器中单独打开。"
                : "The panel is served by the local OMP Runtime. Make sure the Runtime is running and retry, or open it in a browser."}
            </p>
            <div className="stats-fallback-actions">
              <button type="button" className="btn small primary" onClick={() => setAttempt(n => n + 1)}><Icon name="refresh" />{zh ? "重试" : "Retry"}</button>
              <button type="button" className="btn small outline" onClick={openExternal}><Icon name="external" />{zh ? "在浏览器打开" : "Open in browser"}</button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="stats-page">
      <div className="stats-frame" data-phase={phase}>
        {/* Mount the frame only once the Host named an endpoint: an `about:blank`
            frame fires `load` immediately and the probe would call it ready. */}
        {url !== undefined ? (
          <iframe
            className="stats-frame-body"
            src={url}
            title={zh ? "OMP 统计面板" : "OMP statistics panel"}
            onLoad={() => void connect(true)}
          />
        ) : null}
        {phase === "loading" ? (
          <div className="stats-overlay">
            <div className="stats-ghost" aria-hidden="true">
              <span className="stats-ghost-tiles"><i /><i /><i /><i /></span>
              <span className="stats-ghost-chart">{GHOST_BARS.map((h, index) => <i key={index} style={{ "--h": `${h}%`, "--i": index } as CSSProperties} />)}</span>
            </div>
            <div className="stats-overlay-card">
              <span className="stats-spinner" aria-hidden="true"><Icon name="chart" /></span>
              <p className="stats-overlay-title">{zh ? "正在连接本机统计面板" : "Connecting to the local statistics panel"}</p>
              <p className="stats-overlay-detail">
                {zh ? "首次进入需要启动统计数据服务，通常几秒内完成。" : "The first visit starts the statistics service; this usually takes a few seconds."}
              </p>
              <span className="stats-progress" aria-hidden="true" />
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

const GHOST_BARS = [38, 52, 44, 61, 70, 48, 35, 57, 66, 74, 59, 42, 50, 68, 80, 63, 47, 55, 72, 58];

/**
 * Preview: never an embed. Demo aggregates from the shared fixtures, laid out
 * as the overview a person would land on: KPIs, the last 30 days, model share.
 */
function StatisticsPreview({ zh, marks }: { zh: boolean; marks: boolean }) {
  const demo = PREVIEW_STATS_TOTALS;
  const usage = useMemo(() => buildPreviewUsage(), []);
  // The demo curve keeps its shape but is scaled so the whole demo year adds up
  // to the KPI total above; otherwise the chart and the tiles would disagree.
  const { days, hourly, hourPeak, busiest, peak, total30, shares, shareTotal } = useMemo(() => {
    const scale = demo.tokens / Math.max(1, usage.days.reduce((sum, day) => sum + day.totalTokens, 0));
    const days = usage.days.slice(-30).map(day => ({ date: day.date, totalTokens: Math.round(day.totalTokens * scale) }));
    const hourly = Array.from({ length: 24 }, (_, hour) => usage.hours.filter(row => row.hour === hour).reduce((sum, row) => sum + row.tokens, 0));
    const rawHourPeak = Math.max(0, ...hourly);
    const hourPeak = Math.max(1, rawHourPeak);
    const busiest = rawHourPeak > 0 ? hourly.indexOf(rawHourPeak) : 0;
    const peak = Math.max(1, ...days.map(day => day.totalTokens));
    const total30 = days.reduce((sum, day) => sum + day.totalTokens, 0);
    const inRange = new Set(days.map(day => day.date));
    const shares = usage.models.map(model => ({
      id: model.id,
      tokens: Math.round(usage.byModel.filter(row => row.model === model.id && inRange.has(row.date)).reduce((sum, row) => sum + row.tokens, 0) * scale),
    })).sort((a, b) => b.tokens - a.tokens);
    const shareTotal = Math.max(1, shares.reduce((sum, row) => sum + row.tokens, 0));
    return { days, hourly, hourPeak, busiest, peak, total30, shares, shareTotal };
  }, [demo.tokens, usage]);
  const errorRate = demo.requests ? demo.errors / demo.requests : 0;
  const perRequest = demo.requests ? Math.round(demo.tokens / demo.requests) : 0;
  const dateLabel = (key: string) => {
    const [, month, day] = key.split("-");
    return zh ? `${Number(month)}月${Number(day)}日` : `${Number(month)}/${Number(day)}`;
  };
  const tiles: Array<{ icon: IconName; label: string; value: string; sub: string; tone?: "warn" }> = [
    { icon: "zap", label: "Tokens", value: demo.tokens.toLocaleString(), sub: zh ? `平均每次请求 ${fmtTokens(perRequest)}` : `${fmtTokens(perRequest)} per request` },
    { icon: "send", label: zh ? "请求" : "Requests", value: demo.requests.toLocaleString(), sub: zh ? "全部会话与子代理" : "All sessions and subagents" },
    { icon: "alert-c", label: zh ? "错误" : "Errors", value: demo.errors.toLocaleString(), sub: zh ? `错误率 ${(errorRate * 100).toFixed(1)}%` : `${(errorRate * 100).toFixed(1)}% error rate`, tone: "warn" },
    { icon: "chart", label: zh ? "API 等价估算" : "API-equivalent", value: `$${demo.costEstimate.toFixed(2)}`, sub: zh ? "按公开 API 单价折算" : "At public API list prices" },
  ];
  const ticks = new Set([0, Math.floor(days.length / 2), days.length - 1]);
  return (
    <div className="stats-page stats-page-preview">
      <div className="stats-preview">
        <header className="stats-hero">
          <span className="stats-hero-icon" aria-hidden="true"><Icon name="chart" /></span>
          <div className="stats-hero-copy">
            <span className="stats-eyebrow">
              {marks
                ? (zh ? "本机统计 · 演示汇总" : "Local statistics · demo aggregates")
                : (zh ? "本机统计" : "Local statistics")}
            </span>
            <h2>{zh ? "用量总览" : "Usage overview"}</h2>
          </div>
          <span className="stats-range"><Icon name="clock" />{zh ? "近 30 天" : "Last 30 days"}</span>
        </header>
        {marks ? (
          <p className="stats-demo-note">
            <Icon name="info" />
            <span>
              {zh
                ? "统计面板由本机 OMP Runtime 提供，需关闭预览后查看；下面是演示汇总。"
                : "The statistics panel is served by the local OMP Runtime. Turn preview off to view it; demo aggregates follow."}
            </span>
          </p>
        ) : null}
        <div className="stats-demo">
          {tiles.map((tile, index) => (
            <div className="stats-demo-cell" data-tone={tile.tone} key={tile.label} style={{ "--i": index } as CSSProperties}>
              <span className="l"><Icon name={tile.icon} />{tile.label}</span>
              <span className="v">{tile.value}</span>
              <span className="s">{tile.sub}</span>
            </div>
          ))}
        </div>
        <div className="stats-panels">
          <section className="stats-panel stats-panel-chart" aria-label={zh ? "每日 Token" : "Daily tokens"}>
            <header className="stats-panel-head">
              <h3>{zh ? "每日 Token" : "Daily tokens"}</h3>
              <span className="stats-panel-meta">{zh ? `合计 ${fmtTokens(total30)} · 峰值 ${fmtTokens(peak)}` : `${fmtTokens(total30)} total · ${fmtTokens(peak)} peak`}</span>
            </header>
            <div className="stats-chart" role="img" aria-label={zh ? `近 30 天每日 Token，峰值 ${fmtTokens(peak)}` : `Daily tokens for the last 30 days, peak ${fmtTokens(peak)}`}>
              {days.map((day, index) => (
                <span className="stats-bar" key={day.date} data-peak={day.totalTokens === peak || undefined}
                  style={{ "--h": `${Math.max(2, (day.totalTokens / peak) * 100)}%` } as CSSProperties}
                  title={`${dateLabel(day.date)} · ${fmtTokens(day.totalTokens)}`}>
                  <i />
                  {ticks.has(index) ? <b>{dateLabel(day.date)}</b> : null}
                </span>
              ))}
            </div>
          </section>
          <section className="stats-panel stats-panel-share" aria-label={zh ? "模型占比" : "Model share"}>
            <header className="stats-panel-head">
              <h3>{zh ? "模型占比" : "Model share"}</h3>
              <span className="stats-panel-meta">{zh ? "近 30 天" : "Last 30 days"}</span>
            </header>
            <div className="stats-share-bar" aria-hidden="true">
              {shares.map((row, index) => <i key={row.id} data-series={index} style={{ "--w": `${(row.tokens / shareTotal) * 100}%` } as CSSProperties} />)}
            </div>
            <ul className="stats-share-list">
              {shares.map((row, index) => (
                <li key={row.id} data-series={index} style={{ "--i": index } as CSSProperties}>
                  <span className="stats-share-dot" aria-hidden="true" />
                  <span className="stats-share-name">{row.id}</span>
                  <span className="stats-share-value">{fmtTokens(row.tokens)}</span>
                  <span className="stats-share-pct">{((row.tokens / shareTotal) * 100).toFixed(0)}%</span>
                </li>
              ))}
            </ul>
            {marks ? (
              <p className="stats-panel-foot">
                <Icon name="info" />
                <span>{zh ? "关闭预览后，这里是完整的 omp stats 面板：范围切换、钻取与调用追踪。" : "With preview off, this page is the full omp stats panel: ranges, drill-downs and call traces."}</span>
              </p>
            ) : null}
          </section>
          <section className="stats-panel stats-panel-hours" aria-label={zh ? "活跃时段" : "Active hours"}>
            <header className="stats-panel-head">
              <h3>{zh ? "活跃时段" : "Active hours"}</h3>
              <span className="stats-panel-meta">{zh ? `最忙 ${busiest}:00–${busiest + 1}:00` : `Busiest ${busiest}:00–${busiest + 1}:00`}</span>
            </header>
            <div className="stats-hours" role="img" aria-label={zh ? `按小时分布，最忙时段 ${busiest} 点` : `Hourly distribution, busiest at ${busiest}:00`}>
              {hourly.map((value, hour) => (
                <span key={hour} className="stats-hour" data-peak={hour === busiest || undefined}
                  style={{ "--k": value ? Math.max(0.12, Math.sqrt(value / hourPeak)) : 0, "--i": hour } as CSSProperties}
                  title={`${hour}:00 · ${value ? Math.round((value / hourPeak) * 100) : 0}%`}>
                  {hour % 6 === 0 ? <b>{`${hour}:00`}</b> : null}
                </span>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
