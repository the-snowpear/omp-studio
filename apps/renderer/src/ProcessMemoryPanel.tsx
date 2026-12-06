/** Local Electron memory only; Runtime/PTY child processes are not in app.getAppMetrics(). */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useI18n } from "./i18n";
import { Icon } from "./icons";
import { AppSelect } from "./AppSelect";
import { PLATFORM } from "./platform";
import { previewMemoryHistory } from "./preview/memoryPreview";
import {
  MEMORY_SAMPLE_MS, MEMORY_WINDOW_MS, MEMORY_HISTORY_LIMIT,
  memoryMetricLabel, memoryMetricDescription, rowMemory, totalMemory, trimMemoryHistory,
  type MemoryMetric, type ProcessMemorySample,
} from "./processMemory";
export type { ProcessMemoryRow, ProcessMemorySample } from "./processMemory";

export function formatWorkingSet(kb: number): string {
  if (kb >= 1024 * 1024) return `${(kb / (1024 * 1024)).toFixed(2)} GiB`;
  if (kb >= 1024) return `${(kb / 1024).toFixed(1)} MiB`;
  return `${kb} KiB`;
}

export function processLabel(kind: string, ordinal: number, total: number, zh: boolean): string {
  const base = kind === "Browser" ? (zh ? "主进程" : "Main process")
    : kind === "Tab" ? (zh ? "渲染进程" : "Renderer")
    : kind === "GPU" ? "GPU"
    : kind === "Utility" ? (zh ? "辅助进程" : "Utility")
    : kind === "Unknown" ? (zh ? "其他进程" : "Other process") : kind;
  return total > 1 ? `${base} #${ordinal}` : base;
}

export function useProcessMemory(enabled: boolean) {
  const [sample, setSample] = useState<ProcessMemorySample | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [failed, setFailed] = useState(false);
  const alive = useRef(true);
  const inFlight = useRef(false);
  const refresh = useCallback(async () => {
    if (inFlight.current || document.hidden) return;
    const chrome = globalThis.ompStudioChrome;
    if (!chrome?.sampleProcessMemory) { setUnsupported(true); return; }
    inFlight.current = true;
    try {
      const next = await chrome.sampleProcessMemory();
      if (!alive.current) return;
      setFailed(next === null);
      if (next !== null) { setUnsupported(false); setSample(next); }
    } catch {
      if (alive.current) setFailed(true);
    } finally { inFlight.current = false; }
  }, []);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let timer: number | undefined;
    const clear = () => { window.clearTimeout(timer); timer = undefined; };
    const tick = () => {
      clear();
      if (!active || document.hidden) return;
      void refresh().finally(() => {
        if (active && !document.hidden) timer = window.setTimeout(tick, MEMORY_SAMPLE_MS);
      });
    };
    const onVisibility = () => { if (document.hidden) clear(); else tick(); };
    tick();
    document.addEventListener("visibilitychange", onVisibility);
    return () => { active = false; clear(); document.removeEventListener("visibilitychange", onVisibility); };
  }, [enabled, refresh]);
  return { sample, unsupported, failed, refresh };
}

function useMemoryHistory(enabled: boolean, preview: boolean) {
  const { sample, unsupported, failed } = useProcessMemory(enabled && !preview);
  const [real, setReal] = useState<ProcessMemorySample[]>([]);
  const [cursor, setCursor] = useState(MEMORY_HISTORY_LIMIT - 1);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!sample) return;
    const at = Date.now();
    setNow(at);
    setReal(old => trimMemoryHistory(old.at(-1)?.capturedAt === sample.capturedAt ? old : [...old, sample], at));
  }, [sample]);
  useEffect(() => {
    if (!enabled) return;
    const tick = () => {
      if (document.hidden) return;
      if (preview) setCursor(value => value + 1);
      setNow(Date.now());
    };
    tick();
    const timer = window.setInterval(tick, MEMORY_SAMPLE_MS);
    document.addEventListener("visibilitychange", tick);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, [preview, enabled]);
  const history = useMemo(() => preview
    ? previewMemoryHistory(cursor, MEMORY_HISTORY_LIMIT, MEMORY_SAMPLE_MS, now)
    : trimMemoryHistory(real, now), [preview, cursor, now, real]);
  return { history, now, unsupported: !preview && unsupported, failed: !preview && failed, latest: history.at(-1) ?? null };
}

type SeriesKey = "main" | "renderer" | "gpu" | "other";
const SERIES: readonly SeriesKey[] = ["main", "renderer", "gpu", "other"];
const VIEW_W = 600;
const VIEW_H = 160;
function seriesOf(kind: string): SeriesKey {
  return kind === "Browser" ? "main" : kind === "Tab" ? "renderer" : kind === "GPU" ? "gpu" : "other";
}
function seriesLabel(key: SeriesKey, zh: boolean): string {
  if (key === "main") return zh ? "主进程" : "Main";
  if (key === "renderer") return zh ? "渲染进程" : "Renderer";
  if (key === "gpu") return "GPU";
  return zh ? "其他" : "Other";
}
type Point = { at: number; total: number; parts: Record<SeriesKey, number> };
function toPoint(sample: ProcessMemorySample, metric: MemoryMetric): Point | undefined {
  const total = totalMemory(sample, metric);
  if (total === undefined) return undefined;
  const parts: Point["parts"] = { main: 0, renderer: 0, gpu: 0, other: 0 };
  for (const row of sample.rows) parts[seriesOf(row.kind)] += rowMemory(row, metric) ?? 0;
  return { at: Date.parse(sample.capturedAt), total, parts };
}
function niceCeiling(kb: number): number {
  const mb = Math.max(kb / 1024, 1) * 1.1;
  const unit = 10 ** Math.floor(Math.log10(mb / 2));
  const step = [1, 2, 2.5, 5, 10].map(factor => factor * unit).find(value => value * 2 >= mb) ?? unit * 10;
  return step * 2 * 1024;
}
function curve(points: ReadonlyArray<readonly [number, number]>, move: boolean): string {
  return points.map(([x, y], index) => {
    if (!index) return `${move ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    const [px, py] = points[index - 1]!;
    const mid = ((px + x) / 2).toFixed(1);
    return ` C${mid},${py.toFixed(1)} ${mid},${y.toFixed(1)} ${x.toFixed(1)},${y.toFixed(1)}`;
  }).join("");
}
function signedSize(kb: number): string {
  return Math.abs(kb) < 1024 ? "±0" : `${kb > 0 ? "+" : "−"}${formatWorkingSet(Math.abs(kb))}`;
}

export function ProcessMemoryPanel({ enabled, preview = false, demo = false }: { enabled: boolean; preview?: boolean; demo?: boolean }) {
  const { history, now, unsupported, failed, latest } = useMemoryHistory(enabled, preview);
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const gradientId = useId();
  const metricId = useId();
  const titleId = useId();
  const [selectedMetric, setMetric] = useState<MemoryMetric | null>(null);
  const windows = (latest?.platform ?? PLATFORM) === "win32";
  const metric = windows ? selectedMetric ?? "privateWorkingSet" : "workingSet";
  const label = memoryMetricLabel(metric, zh);
  const [hoverAt, setHover] = useState<number | null>(null);
  const [focus, setFocus] = useState<SeriesKey | null>(null);
  const points = useMemo(() => history.flatMap(sample => toPoint(sample, metric) ?? []), [history, metric]);
  const geometry = useMemo(() => {
    const ceiling = niceCeiling(Math.max(0, ...points.map(point => point.total)));
    const x = (index: number) => Math.max(0, Math.min(VIEW_W, VIEW_W * (1 - (now - points[index]!.at) / MEMORY_WINDOW_MS)));
    const y = (kb: number) => VIEW_H - kb / ceiling * VIEW_H;
    // Leave genuine sampling gaps blank instead of compressing time or interpolating across them.
    const segments: number[][] = [];
    points.forEach((point, index) => {
      if (!index || point.at - points[index - 1]!.at > MEMORY_SAMPLE_MS * 2) segments.push([]);
      segments.at(-1)!.push(index);
    });
    let below = points.map(() => 0);
    const layers = SERIES.map(key => {
      const top = points.map((point, index) => below[index]! + point.parts[key]);
      const paths = segments.filter(segment => segment.length > 1).map(segment => {
        const upper = segment.map(index => [x(index), y(top[index]!)] as const);
        const lower = segment.map(index => [x(index), y(below[index]!)] as const).reverse();
        return { line: curve(upper, true), area: `${curve(upper, true)} ${curve(lower, false)} Z` };
      });
      below = top;
      return { key, top, paths, visible: points.some(point => point.parts[key] > 0) };
    });
    return { ceiling, x, y, layers };
  }, [points, now]);
  if (unsupported) return null;

  const n = points.length;
  const latestTotal = latest ? totalMemory(latest, metric) : undefined;
  const last = points.at(-1);
  const current = latest ? toPoint(latest, metric) : undefined;
  const first = points[0];
  const peak = n ? Math.max(...points.map(point => point.total)) : undefined;
  const delta = current && first ? current.total - first.total : undefined;
  const hoverIndex = points.findIndex(point => point.at === hoverAt);
  const active = hoverIndex >= 0 ? hoverIndex : null;
  const shown = active === null ? current : points[active];
  const counts = new Map<string, number>();
  for (const row of latest?.rows ?? []) counts.set(row.kind, (counts.get(row.kind) ?? 0) + 1);
  const pick = (clientX: number, box: DOMRect) => {
    if (!n) return;
    const at = now - MEMORY_WINDOW_MS + (clientX - box.left) / box.width * MEMORY_WINDOW_MS;
    setHover(points.reduce((nearest, point) => Math.abs(point.at - at) < Math.abs(nearest.at - at) ? point : nearest).at);
  };
  const ago = (index: number) => {
    const seconds = Math.max(0, Math.round((now - points[index]!.at) / 1000));
    if (seconds < 5) return zh ? "现在" : "now";
    return seconds < 60 ? (zh ? `${seconds} 秒前` : `${seconds}s ago`) : zh ? `${Math.round(seconds / 60)} 分钟前` : `${Math.round(seconds / 60)} min ago`;
  };
  const xPct = (index: number) => geometry.x(index) / VIEW_W * 100;
  const yPct = (kb: number) => geometry.y(kb) / VIEW_H * 100;
  const unavailable = latest !== null && latestTotal === undefined;
  const summary = shown
    ? `${label} ${formatWorkingSet(shown.total)}${active === null ? "" : ` · ${ago(active)}`} · ${SERIES.map(key => `${seriesLabel(key, zh)} ${formatWorkingSet(shown.parts[key])}`).join(", ")}`
    : zh ? `${label}暂无可用采样` : `No samples available for ${label}`;
  const rows = [...(latest?.rows ?? [])].sort((a, b) => (rowMemory(b, metric) ?? -1) - (rowMemory(a, metric) ?? -1));

  return (
    <section className="dx-panel dx-mem" aria-labelledby={titleId} data-focus={focus ?? undefined}>
      <header className="dx-panel-head">
        <span className="dx-panel-icon" aria-hidden="true"><Icon name="chart" extra="sm" /></span>
        <h3 id={titleId}>
          {zh ? "Electron 进程内存" : "Electron process memory"}
          {demo ? <span className="chip gray xs">{zh ? "演示" : "Demo"}</span> : null}
        </h3>
        <span className="dx-mem-live" data-failed={failed || unavailable ? "" : undefined}>
          <i />{zh ? "约每 5 秒采样" : "Sample about every 5s"}
        </span>
      </header>
      <div className="dx-mem-controls">
        <label htmlFor={metricId}>{zh ? "统计口径" : "Memory metric"}</label>
        <AppSelect id={metricId} value={metric} onChange={event => {
          setMetric(event.target.value as MemoryMetric);
          setHover(null);
        }}>
          {windows ? <option value="privateWorkingSet">{memoryMetricLabel("privateWorkingSet", zh)}</option> : null}
          <option value="workingSet">{memoryMetricLabel("workingSet", zh)}</option>
          {windows ? <option value="privateBytes">{memoryMetricLabel("privateBytes", zh)}</option> : null}
        </AppSelect>
        <span className="dx-mem-scope">{zh ? "仅本机 Electron · 不含 Runtime / PTY" : "Local Electron only · excludes Runtime / PTY"}</span>
      </div>
      <p className="dx-mem-explanation">{memoryMetricDescription(metric, zh)}</p>
      {failed ? <p className="dx-mem-status" role="status">{zh ? "采样失败，显示最近成功结果；稍后自动重试。" : "Sampling failed; showing the last successful result. Retrying automatically."}</p> : null}
      {unavailable ? <p className="dx-mem-status" role="status">{zh ? "此口径未取得全部进程数据，合计暂不可用。可切换其他口径查看，后续采样会自动重试。" : "This metric is missing data for one or more processes, so its total is unavailable. Switch metrics or wait for the next sample."}</p> : null}
      <div className="dx-mem-stats">
        <div className="dx-mem-stat is-total"><span>{label} · {failed ? (zh ? "最近采样" : "Last sample") : (zh ? "合计" : "Total")}</span><b>{latestTotal === undefined ? "—" : formatWorkingSet(latestTotal)}</b></div>
        <div className="dx-mem-stat"><span>{zh ? "近 5 分钟峰值" : "Peak in last 5 min"}</span><b>{peak === undefined ? "—" : formatWorkingSet(peak)}</b></div>
        <div className="dx-mem-stat" data-trend={delta !== undefined && delta > 1024 ? "up" : delta !== undefined && delta < -1024 ? "down" : "flat"}>
          <span>{zh ? "窗口内变化" : "Change in window"}</span><b><Icon name={delta !== undefined && delta > 1024 ? "arrow-u" : delta !== undefined && delta < -1024 ? "arrow-d" : "arrow-r"} extra="sm" />{n > 1 && delta !== undefined ? signedSize(delta) : "—"}</b>
        </div>
      </div>
      <div className="dx-mem-body">
        <div className="dx-mem-chart">
          <div className="dx-mem-axis" aria-hidden="true"><span>{formatWorkingSet(geometry.ceiling)}</span><span>{formatWorkingSet(geometry.ceiling / 2)}</span><span>0</span></div>
          <div className="dx-mem-plot" role="img" aria-label={summary} tabIndex={n ? 0 : -1}
            onPointerMove={event => pick(event.clientX, event.currentTarget.getBoundingClientRect())}
            onPointerLeave={() => setHover(null)} onBlur={() => setHover(null)}
            onKeyDown={event => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              event.preventDefault();
              const from = active ?? n - 1;
              setHover(points[Math.min(n - 1, Math.max(0, from + (event.key === "ArrowLeft" ? -1 : 1)))]!.at);
            }}>
            <svg viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} preserveAspectRatio="none" aria-hidden="true">
              <defs>{SERIES.map(key => <linearGradient key={key} id={`${gradientId}-${key}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" className={`dx-mem-stop-hi s-${key}`} /><stop offset="100%" className={`dx-mem-stop-lo s-${key}`} /></linearGradient>)}</defs>
              <line className="dx-mem-grid" x1="0" x2={VIEW_W} y1={VIEW_H / 2} y2={VIEW_H / 2} vectorEffect="non-scaling-stroke" />
              <line className="dx-mem-grid" x1="0" x2={VIEW_W} y1="0.5" y2="0.5" vectorEffect="non-scaling-stroke" />
              {geometry.layers.filter(layer => layer.visible).map(layer => <g key={layer.key} className={`dx-mem-layer s-${layer.key}`}>{layer.paths.map((path, index) => <g key={index}><path className="dx-mem-area" d={path.area} fill={`url(#${gradientId}-${layer.key})`} /><path className="dx-mem-line" d={path.line} vectorEffect="non-scaling-stroke" /></g>)}</g>)}
            </svg>
            {!n ? <span className="dx-mem-empty">{failed || unavailable ? (zh ? "暂无可用采样" : "No samples available") : (zh ? "正在采样…" : "Sampling…")}</span> : null}
            {last && active === null ? <span className="dx-mem-head" aria-hidden="true" style={{ left: `${xPct(n - 1)}%`, top: `${yPct(last.total)}%` }} /> : null}
            {active !== null && shown ? <>
              <span className="dx-mem-cross" aria-hidden="true" style={{ left: `${xPct(active)}%` }} />
              {geometry.layers.filter(layer => layer.visible).map(layer => <span key={layer.key} className={`dx-mem-dot s-${layer.key}`} aria-hidden="true" style={{ left: `${xPct(active)}%`, top: `${yPct(layer.top[active]!)}%` }} />)}
              <div className={`dx-mem-tip${xPct(active) > 62 ? " is-left" : ""}`} style={{ left: `${xPct(active)}%` }} aria-hidden="true">
                <div className="dx-mem-tip-head"><span>{ago(active)}</span><b>{formatWorkingSet(shown.total)}</b></div>
                {SERIES.filter(key => shown.parts[key] > 0).map(key => <div key={key} className={`dx-mem-tip-row s-${key}`}><i />{seriesLabel(key, zh)}<span>{formatWorkingSet(shown.parts[key])}</span></div>)}
              </div>
            </> : null}
          </div>
          <div className="dx-mem-time" aria-hidden="true"><span>{zh ? "5 分钟前" : "5 min ago"}</span><span>{zh ? "现在" : "now"}</span></div>
        </div>
        <ul className="dx-mem-legend" aria-label={zh ? "按进程类型" : "By process kind"}>
          {SERIES.filter(key => (shown?.parts[key] ?? 0) > 0).map(key => {
            const value = shown!.parts[key];
            const share = shown!.total ? Math.round(value / shown!.total * 100) : 0;
            return <li key={key} className={`s-${key}`} onPointerEnter={() => setFocus(key)} onPointerLeave={() => setFocus(null)}>
              <span className="dx-mem-swatch" aria-hidden="true" /><span className="dx-mem-name">{seriesLabel(key, zh)}</span><span className="dx-mem-val">{formatWorkingSet(value)}</span>
              <span className="dx-mem-share" aria-hidden="true"><i style={{ width: `${share}%` }} /></span><span className="dx-mem-pct">{share}%</span>
            </li>;
          })}
        </ul>
      </div>
      {latest ? <details className="dx-mem-procs">
        <summary data-marker="none"><Icon name="chevron-r" extra="sm" />{zh ? `Electron 进程明细 · ${rows.length}` : `Electron process details · ${rows.length}`} · {label}</summary>
        <div className="dx-mem-rows">{rows.map(row => {
          const value = rowMemory(row, metric);
          return <div key={`${row.kind}-${row.ordinal}`} className={`dx-mem-row s-${seriesOf(row.kind)}`}>
            <i aria-hidden="true" /><span className="dx-mem-row-label">{processLabel(row.kind, row.ordinal, counts.get(row.kind) ?? 1, zh)}</span>
            <span className="dx-mem-row-value">
              {value === undefined ? (zh ? "不可用" : "Unavailable") : formatWorkingSet(value)}
            </span>
            {metric === "workingSet" && row.peakWorkingSetKb !== undefined ? <span className="dx-mem-row-peak">{zh ? "进程生命周期峰值" : "Process lifetime peak"} {formatWorkingSet(row.peakWorkingSetKb)}</span> : null}
          </div>;
        })}</div>
      </details> : null}
      <p className="dx-mem-note">{zh ? "范围：本机 Electron 主进程、渲染进程、GPU 与辅助进程。不含独立 Runtime Worker、PTY、工具或外部浏览器子进程；这不是整个应用进程树的内存总量。" : "Scope: local Electron main, renderer, GPU and utility processes. Excludes independent Runtime Workers, PTYs, tools and external browser processes; this is not the memory total of the entire application process tree."}</p>
      {latest ? <p className="dx-mem-note">{zh ? "最近成功采样" : "Last successful sample"} · {new Date(latest.capturedAt).toLocaleTimeString(resolvedLanguage === "zh" ? "zh-CN" : "en-US")} · KiB / MiB / GiB (1024)</p> : null}
    </section>
  );
}
