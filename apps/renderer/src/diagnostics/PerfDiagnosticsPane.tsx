import { useEffect, useRef, useState } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { PerfSamplingReport, ProcessCaptureResult } from "@omp-studio/studio-protocol";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { DemoMark, UpgradeNotice, useRuntime195 } from "../client/Runtime195Context";
import { previewPerfReport } from "../preview/runtime195Preview";
import "../client/runtime195.css";
import "./perfDiagnostics.css";

const RANGES = [1, 7, 30] as const;

/**
 * `diagnostics.perf.read`: CPU hotspots and event-loop stalls sampled by the
 * Runtime over the last few days, with an anonymized export. Opened from the
 * Diagnostics page and by `/perf [days]`.
 */
export function PerfDiagnosticsPane({ client, sessionId, visible = true, initialDays = 7, framed = true }: {
  client: StudioClient | undefined;
  sessionId: string | undefined;
  visible?: boolean;
  initialDays?: number;
  framed?: boolean;
}) {
  const { t, resolvedLanguage } = useI18n();
  const { preview, marks } = usePreviewMode();
  const runtime = useRuntime195();
  const supported = preview || runtime.has("diagnostics.perf.read");
  const [days, setDays] = useState(() => Math.max(1, Math.min(30, Math.round(initialDays) || 7)));
  const [report, setReport] = useState<PerfSamplingReport>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exported, setExported] = useState<ProcessCaptureResult>();
  const [revision, setRevision] = useState(0);
  const epoch = useRef(0);

  useEffect(() => {
    if (!visible || !supported) return;
    const current = ++epoch.current;
    setLoading(true); setError(""); setReport(undefined); setExported(undefined);
    const load = preview
      ? new Promise<PerfSamplingReport>(resolve => window.setTimeout(() => resolve(previewPerfReport(days, Date.now())), 260))
      : client && sessionId ? client.query("diagnostics.perf.read", { sessionId, days }) as Promise<PerfSamplingReport> : Promise.reject(new Error(t("common.unavailable")));
    void load.then(value => { if (epoch.current === current) { setReport(value); setLoading(false); } },
      cause => { if (epoch.current === current) { setError(hostErrorMessage(cause, t("r195.perf.loadFailed"))); setLoading(false); } });
    return () => { epoch.current++; };
  }, [visible, supported, preview, client, sessionId, days, revision]); // eslint-disable-line react-hooks/exhaustive-deps

  const exportReport = async () => {
    if (exporting || !report) return;
    setExporting(true); setError(""); setExported(undefined);
    try {
      if (preview) {
        await new Promise(resolve => window.setTimeout(resolve, 500));
        setExported({ id: "preview-perf", capturedAt: Date.now(), kind: "perf", asset: { artifactId: "preview-perf" as never, name: `perf-${days}d.json`, mimeType: "application/json", bytes: 18_432, sha256: "", kind: "export" } });
      } else {
        const handle = await client!.command("diagnostics.perf.export", { sessionId: sessionId!, days, anonymize: true });
        const { result } = await waitReceipt<{ result: ProcessCaptureResult }>(client!, handle.requestId, 60_000);
        setExported(result);
        await globalThis.ompStudioChrome?.exportArtifact?.({ artifactId: result.asset.artifactId });
      }
    } catch (cause) { setError(hostErrorMessage(cause, t("r195.perf.exportFailed"))); }
    finally { setExporting(false); }
  };

  const number = (value: number) => value.toLocaleString(resolvedLanguage === "zh" ? "zh-CN" : "en-US", { maximumFractionDigits: 1 });
  const ms = (value: number) => value >= 1000 ? `${number(value / 1000)} s` : `${number(value)} ms`;
  const peak = report ? Math.max(1, ...report.eventLoopStalls.map(bucket => bucket.maxLagMs)) : 1;
  const topShare = report ? Math.max(0.01, ...report.cpuHotspots.map(entry => entry.share)) : 1;
  const body = !supported ? <UpgradeNotice /> : <>
    <div className="perf-toolbar">
      <div className="seg" role="group" aria-label={t("r195.perf.range")}>
        {RANGES.map(value => <button key={value} type="button" className={value === days ? "active" : ""} aria-pressed={value === days} onClick={() => setDays(value)}>{value === 1 ? t("r195.perf.day") : t("r195.perf.days", { count: value })}</button>)}
      </div>
      {!RANGES.includes(days as typeof RANGES[number]) ? <span className="r195-pill">{t("r195.perf.days", { count: days })}</span> : null}
      <DemoMark marks={preview && marks} />
      <span className="perf-toolbar-end">
        <button type="button" className="icon-btn small" aria-label={t("common.refresh")} data-tip={t("common.refresh")} disabled={loading} onClick={() => setRevision(value => value + 1)}><Icon name="refresh" extra="sm" /></button>
        <button type="button" className="btn small" disabled={!report || exporting || !report.enabled} data-tip={t("r195.perf.exportTip")} onClick={() => void exportReport()}>
          <Icon name="download" extra="sm" />{exporting ? t("r195.perf.exporting") : t("r195.perf.export")}
        </button>
      </span>
    </div>
    {error ? <p className="r195-error" role="alert">{error}</p> : null}
    {exported ? <p className="perf-exported" role="status"><Icon name="check" extra="sm" />{t("r195.perf.exported", { name: exported.asset.name, size: number(exported.asset.bytes / 1024) })}</p> : null}
    {report && !report.enabled ? <p className="perf-off" role="note">{t("r195.perf.off")}</p> : null}
    {report ? <div className={`perf-body${loading ? " is-loading" : ""}`} aria-busy={loading}>
      <dl className="perf-tiles">
        <div><dt>{t("r195.perf.samples")}</dt><dd>{number(report.sampleCount)}</dd></div>
        <div><dt>{t("r195.perf.stalls")}</dt><dd>{number(report.summary.totalStalls)}</dd></div>
        <div><dt>{t("r195.perf.maxLag")}</dt><dd className={report.summary.maxLagMs > 500 ? "warn" : ""}>{ms(report.summary.maxLagMs)}</dd></div>
        <div><dt>{t("r195.perf.avgLag")}</dt><dd>{ms(report.summary.avgLagMs)}</dd></div>
      </dl>
      <section className="perf-section">
        <h4>{t("r195.perf.loop")}<span className="perf-legend"><i className="max" />{t("r195.perf.max")}<i className="p95" />p95</span></h4>
        {report.eventLoopStalls.length ? <div className="perf-bars" role="img" aria-label={t("r195.perf.loopAria", { count: report.eventLoopStalls.length, max: ms(peak) })}>
          {report.eventLoopStalls.map(bucket => <span key={bucket.bucketAt} className="perf-bar" data-tip={`${new Date(bucket.bucketAt).toLocaleString(resolvedLanguage === "zh" ? "zh-CN" : "en-US", { month: "short", day: "numeric", hour: "2-digit" })} · ${t("r195.perf.max")} ${ms(bucket.maxLagMs)} · p95 ${ms(bucket.p95LagMs)} · ${t("r195.perf.stallsN", { count: bucket.stallCount })}`}>
            <i className="max" style={{ height: `${(bucket.maxLagMs / peak) * 100}%` }} />
            <i className="p95" style={{ height: `${(bucket.p95LagMs / peak) * 100}%` }} />
          </span>)}
        </div> : <p className="muted small">{t("r195.perf.noStalls")}</p>}
      </section>
      <section className="perf-section">
        <h4>{t("r195.perf.hotspots")}</h4>
        {report.cpuHotspots.length ? <table className="perf-table">
          <thead><tr><th>{t("r195.perf.fn")}</th><th className="num">{t("r195.perf.self")}</th><th className="num">{t("r195.perf.total")}</th><th>{t("r195.perf.share")}</th></tr></thead>
          <tbody>{report.cpuHotspots.map(entry => <tr key={`${entry.module ?? ""}:${entry.name}`}>
            <td><span className="mono perf-fn">{entry.name}</span>{entry.module ? <span className="perf-module">{entry.module}</span> : null}</td>
            <td className="num">{ms(entry.selfMs)}</td>
            <td className="num">{ms(entry.totalMs)}</td>
            <td><span className="perf-share"><span style={{ width: `${(entry.share / topShare) * 100}%` }} /></span><span className="perf-share-text">{number(entry.share * 100)}%</span></td>
          </tr>)}</tbody>
        </table> : <p className="muted small">{t("r195.perf.noHotspots")}</p>}
      </section>
    </div> : loading ? <div className="r195-handoff-skeleton" aria-busy="true"><span /><span /><span /><span /></div> : null}
  </>;
  if (!framed) return <div className="perf-pane">{body}</div>;
  return <section className="dx-panel perf-pane" aria-label={t("r195.perf.title")}>
    <header className="dx-panel-head"><span className="dx-panel-icon"><Icon name="chart" /></span><h3>{t("r195.perf.title")}</h3></header>
    {body}
  </section>;
}
