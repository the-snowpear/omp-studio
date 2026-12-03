/**
 * 进程内存采样面板（Diagnostics 页）。
 *
 * 存在的理由：这个应用曾经在长对话里涨到 3GB 都没人拦，因为全仓一处内存埋点都没有 ——
 * 排查时连「涨的是渲染进程、主进程还是 runtime 子进程」都答不出来。这里把
 * `app.getAppMetrics()` 的工作集列出来，先解决归因问题。
 *
 * 数据来自 desktop chrome 面（不是 Host / Studio Bridge），只有 Electron 环境有；
 * 真实模式下 `sampleProcessMemory` 缺失时面板整体不渲染。预览模式改画
 * `preview/memoryPreview.ts` 的演示曲线，不采样。面板保留最近 5 分钟的样本，
 * 画成按进程类型堆叠的面积图。
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { isZh, useI18n } from "./i18n";
import { Icon } from "./icons";
import { previewMemoryHistory } from "./preview/memoryPreview";

export interface ProcessMemoryRow {
  readonly kind: string;
  readonly ordinal: number;
  readonly workingSetKb: number;
  readonly peakWorkingSetKb?: number;
}

export interface ProcessMemorySample {
  readonly capturedAt: string;
  readonly totalWorkingSetKb: number;
  readonly rows: readonly ProcessMemoryRow[];
}

/** 自动刷新间隔。够慢到不干扰主线程，够快到能看出趋势。 */
const SAMPLE_INTERVAL_MS = 5_000;

export function formatWorkingSet(kb: number): string {
  if (kb >= 1024 * 1024) return `${(kb / (1024 * 1024)).toFixed(2)} GB`;
  if (kb >= 1024) return `${(kb / 1024).toFixed(1)} MB`;
  return `${kb} KB`;
}

/**
 * 进程类型到人话的映射。Electron 的 `Browser` 就是主进程，`Tab` 是渲染进程；
 * runtime 是我们自己 spawn 的 Node 子进程，不在 `getAppMetrics()` 里 —— 面板上
 * 要说清楚这一点，否则会以为 runtime 不占内存。
 */
export function processLabel(kind: string, ordinal: number, total: number, zh = isZh()): string {
  const base = kind === "Browser"
    ? (zh ? "主进程" : "Main process")
    : kind === "Tab"
      ? (zh ? "渲染进程" : "Renderer")
      : kind === "GPU"
        ? "GPU"
        : kind;
  return total > 1 ? `${base} #${ordinal}` : base;
}

export function useProcessMemory(enabled: boolean): {
  readonly sample: ProcessMemorySample | null;
  readonly unsupported: boolean;
  refresh(): void;
} {
  const [sample, setSample] = useState<ProcessMemorySample | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const alive = useRef(true);
  const inFlight = useRef(false);

  const refresh = useCallback((): Promise<void> => {
    // `app.getAppMetrics()` may be slow under memory pressure. Never let the
    // fixed interval enqueue overlapping Main-process samples indefinitely.
    if (inFlight.current || globalThis.document?.hidden) return Promise.resolve();
    const chrome = globalThis.ompStudioChrome;
    if (chrome?.sampleProcessMemory === undefined) {
      setUnsupported(true);
      return Promise.resolve();
    }
    inFlight.current = true;
    return chrome
      .sampleProcessMemory()
      .then((next) => {
        if (!alive.current) return;
        if (next === null) setUnsupported(true);
        else setSample(next);
      })
      .catch(() => {
        if (alive.current) setUnsupported(true);
      })
      .finally(() => {
        inFlight.current = false;
      });
  }, []);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let timer: number | undefined;
    const clear = () => {
      if (timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }
    };
    const tick = () => {
      clear();
      if (!active || globalThis.document?.hidden) return;
      void refresh().finally(() => {
        if (active && !globalThis.document?.hidden) {
          timer = window.setTimeout(tick, SAMPLE_INTERVAL_MS);
        }
      });
    };
    const onVisibility = () => {
      if (globalThis.document?.hidden) clear();
      else tick();
    };
    tick();
    globalThis.document?.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      clear();
      globalThis.document?.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled, refresh]);

  return { sample, unsupported, refresh };
}

/* ---------- Trend chart ---------------------------------------------------
   Samples are kept for the last five minutes (60 × 5 s) and drawn as a
   stacked area per process kind, newest on the right. The x domain is the
   fixed window, so a freshly opened page fills in from the right instead of
   stretching two samples across the whole width. */

type SeriesKey = "main" | "renderer" | "gpu" | "other";
const SERIES: readonly SeriesKey[] = ["main", "renderer", "gpu", "other"];
const HISTORY = 60;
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

type Point = { readonly at: number; readonly total: number; readonly parts: Readonly<Record<SeriesKey, number>> };

function toPoint(sample: ProcessMemorySample): Point {
  const parts: Record<SeriesKey, number> = { main: 0, renderer: 0, gpu: 0, other: 0 };
  for (const row of sample.rows) parts[seriesOf(row.kind)] += row.workingSetKb;
  return { at: Date.parse(sample.capturedAt), total: sample.totalWorkingSetKb, parts };
}

/** A round ceiling for the y axis: 1, 2 or 5 × 10ⁿ MB steps, two gridlines. */
function niceCeiling(kb: number): number {
  const mb = Math.max(kb / 1024, 1) * 1.1;
  const unit = 10 ** Math.floor(Math.log10(mb / 2));
  const step = [1, 2, 2.5, 5, 10].map((factor) => factor * unit).find((value) => value * 2 >= mb) ?? unit * 10;
  return step * 2 * 1024;
}

/** Midpoint-tangent curve: smooth, and never overshoots between samples. */
function curve(points: ReadonlyArray<readonly [number, number]>, move: boolean): string {
  let d = "";
  points.forEach(([x, y], index) => {
    if (index === 0) {
      d += `${move ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
      return;
    }
    const [px, py] = points[index - 1]!;
    const mid = ((px + x) / 2).toFixed(1);
    d += ` C${mid},${py.toFixed(1)} ${mid},${y.toFixed(1)} ${x.toFixed(1)},${y.toFixed(1)}`;
  });
  return d;
}

function signedSize(kb: number): string {
  if (Math.abs(kb) < 1024) return "±0";
  return `${kb > 0 ? "+" : "−"}${formatWorkingSet(Math.abs(kb))}`;
}

function useMemoryHistory(enabled: boolean, preview: boolean): { history: readonly ProcessMemorySample[]; unsupported: boolean; latest: ProcessMemorySample | null } {
  const { sample, unsupported } = useProcessMemory(enabled && !preview);
  const [real, setReal] = useState<ProcessMemorySample[]>([]);
  const [cursor, setCursor] = useState(HISTORY - 1);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (sample === null) return;
    setReal((old) => (old.at(-1)?.capturedAt === sample.capturedAt ? old : [...old, sample].slice(-HISTORY)));
  }, [sample]);

  // Preview walks the demo loop one step per sampling tick so the chart moves
  // like the real one. Local UI only: nothing is read from or sent to the Host.
  useEffect(() => {
    if (!preview || !enabled) return;
    const timer = window.setInterval(() => {
      if (globalThis.document?.hidden) return;
      setCursor((value) => value + 1);
      setNow(Date.now());
    }, SAMPLE_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [preview, enabled]);

  const history = useMemo(
    () => (preview ? previewMemoryHistory(cursor, HISTORY, SAMPLE_INTERVAL_MS, now) : real),
    [preview, cursor, now, real],
  );
  return { history, unsupported: !preview && unsupported, latest: history.at(-1) ?? null };
}

export function ProcessMemoryPanel({ enabled, preview = false, demo = false }: { enabled: boolean; preview?: boolean; demo?: boolean }) {
  const { history, unsupported, latest } = useMemoryHistory(enabled, preview);
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const gradientId = useId();
  const [hover, setHover] = useState<number | null>(null);
  const [focus, setFocus] = useState<SeriesKey | null>(null);

  const points = useMemo(() => history.map(toPoint), [history]);
  const geometry = useMemo(() => {
    const n = points.length;
    const ceiling = niceCeiling(Math.max(0, ...points.map((point) => point.total)));
    const x = (index: number) => VIEW_W - ((n - 1 - index) / (HISTORY - 1)) * VIEW_W;
    const y = (kb: number) => VIEW_H - (kb / ceiling) * VIEW_H;
    let below = points.map(() => 0);
    const layers = SERIES.map((key) => {
      const top = points.map((point, index) => below[index]! + point.parts[key]);
      const upper = top.map((value, index) => [x(index), y(value)] as const);
      const lower = below.map((value, index) => [x(index), y(value)] as const).reverse();
      const layer = {
        key,
        line: curve(upper, true),
        area: `${curve(upper, true)} ${curve(lower, false)} Z`,
        top,
        visible: points.some((point) => point.parts[key] > 0),
      };
      below = top;
      return layer;
    });
    return { ceiling, x, y, layers };
  }, [points]);

  if (unsupported) return null;

  const n = points.length;
  const last = points.at(-1);
  const first = points[0];
  const peak = points.reduce((max, point) => Math.max(max, point.total), 0);
  const delta = last && first ? last.total - first.total : 0;
  const active = hover !== null && hover < n ? hover : null;
  const shown = active === null ? last : points[active];
  const counts = new Map<string, number>();
  for (const row of latest?.rows ?? []) counts.set(row.kind, (counts.get(row.kind) ?? 0) + 1);

  const pick = (clientX: number, box: DOMRect) => {
    const slot = Math.round(((clientX - box.left) / box.width) * (HISTORY - 1));
    setHover(Math.min(n - 1, Math.max(0, slot - (HISTORY - n))));
  };
  const ago = (index: number) => {
    const seconds = last ? Math.round((last.at - points[index]!.at) / 1000) : 0;
    if (seconds <= 0) return zh ? "现在" : "now";
    return seconds < 60 ? (zh ? `${seconds} 秒前` : `${seconds}s ago`) : zh ? `${Math.round(seconds / 60)} 分钟前` : `${Math.round(seconds / 60)} min ago`;
  };
  const xPct = (index: number) => (geometry.x(index) / VIEW_W) * 100;
  const yPct = (kb: number) => (geometry.y(kb) / VIEW_H) * 100;
  const summary = last
    ? zh
      ? `进程内存合计 ${formatWorkingSet(last.total)}，近 5 分钟峰值 ${formatWorkingSet(peak)}，变化 ${signedSize(delta)}`
      : `Process memory ${formatWorkingSet(last.total)} total, 5-minute peak ${formatWorkingSet(peak)}, change ${signedSize(delta)}`
    : "";

  return (
    <section className="dx-panel dx-mem" aria-labelledby="diagMemoryTitle" data-focus={focus ?? undefined}>
      <header className="dx-panel-head">
        <span className="dx-panel-icon" aria-hidden="true"><Icon name="chart" extra="sm" /></span>
        <h3 id="diagMemoryTitle">
          {zh ? "进程内存" : "Process memory"}
          {demo ? <span className="chip gray xs">{zh ? "演示" : "Demo"}</span> : null}
        </h3>
        <span className="dx-mem-live" aria-hidden="true"><i />{zh ? "每 5 秒采样" : "Every 5s"}</span>
      </header>

      <div className="dx-mem-stats">
        <div className="dx-mem-stat is-total">
          <span>{zh ? "合计" : "Total"}</span>
          <b>{last ? formatWorkingSet(last.total) : "—"}</b>
        </div>
        <div className="dx-mem-stat">
          <span>{zh ? "5 分钟峰值" : "5-min peak"}</span>
          <b>{peak ? formatWorkingSet(peak) : "—"}</b>
        </div>
        <div className="dx-mem-stat" data-trend={delta > 1024 ? "up" : delta < -1024 ? "down" : "flat"}>
          <span>{zh ? "窗口内变化" : "Change"}</span>
          <b><Icon name={delta > 1024 ? "arrow-u" : delta < -1024 ? "arrow-d" : "arrow-r"} extra="sm" />{n > 1 ? signedSize(delta) : "—"}</b>
        </div>
      </div>

      <div className="dx-mem-body">
        <div className="dx-mem-chart">
          <div className="dx-mem-axis" aria-hidden="true">
            <span>{formatWorkingSet(geometry.ceiling)}</span>
            <span>{formatWorkingSet(geometry.ceiling / 2)}</span>
            <span>0</span>
          </div>
          <div
            className="dx-mem-plot"
            role="img"
            aria-label={summary}
            tabIndex={n ? 0 : -1}
            onPointerMove={(event) => pick(event.clientX, event.currentTarget.getBoundingClientRect())}
            onPointerLeave={() => setHover(null)}
            onBlur={() => setHover(null)}
            onKeyDown={(event) => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              event.preventDefault();
              const from = active ?? n - 1;
              setHover(Math.min(n - 1, Math.max(0, from + (event.key === "ArrowLeft" ? -1 : 1))));
            }}
          >
            <svg viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} preserveAspectRatio="none" aria-hidden="true">
              <defs>
                {SERIES.map((key) => (
                  <linearGradient key={key} id={`${gradientId}-${key}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" className={`dx-mem-stop-hi s-${key}`} />
                    <stop offset="100%" className={`dx-mem-stop-lo s-${key}`} />
                  </linearGradient>
                ))}
              </defs>
              <line className="dx-mem-grid" x1="0" x2={VIEW_W} y1={VIEW_H / 2} y2={VIEW_H / 2} vectorEffect="non-scaling-stroke" />
              <line className="dx-mem-grid" x1="0" x2={VIEW_W} y1="0.5" y2="0.5" vectorEffect="non-scaling-stroke" />
              {n > 1 ? geometry.layers.filter((layer) => layer.visible).map((layer) => (
                <g key={layer.key} className={`dx-mem-layer s-${layer.key}`}>
                  <path className="dx-mem-area" d={layer.area} fill={`url(#${gradientId}-${layer.key})`} />
                  <path className="dx-mem-line" d={layer.line} vectorEffect="non-scaling-stroke" />
                </g>
              )) : null}
            </svg>
            {n === 0 ? <span className="dx-mem-empty">{zh ? "正在采样…" : "Sampling…"}</span> : null}
            {last && active === null ? (
              <span className="dx-mem-head" aria-hidden="true" style={{ left: `${xPct(n - 1)}%`, top: `${yPct(last.total)}%` }} />
            ) : null}
            {active !== null && shown ? (
              <>
                <span className="dx-mem-cross" aria-hidden="true" style={{ left: `${xPct(active)}%` }} />
                {geometry.layers.filter((layer) => layer.visible).map((layer) => (
                  <span key={layer.key} className={`dx-mem-dot s-${layer.key}`} aria-hidden="true" style={{ left: `${xPct(active)}%`, top: `${yPct(layer.top[active]!)}%` }} />
                ))}
                <div className={`dx-mem-tip${xPct(active) > 62 ? " is-left" : ""}`} style={{ left: `${xPct(active)}%` }} aria-hidden="true">
                  <div className="dx-mem-tip-head"><span>{ago(active)}</span><b>{formatWorkingSet(shown.total)}</b></div>
                  {SERIES.filter((key) => shown.parts[key] > 0).map((key) => (
                    <div key={key} className={`dx-mem-tip-row s-${key}`}><i />{seriesLabel(key, zh)}<span>{formatWorkingSet(shown.parts[key])}</span></div>
                  ))}
                </div>
              </>
            ) : null}
          </div>
          <div className="dx-mem-time" aria-hidden="true">
            <span>{zh ? "5 分钟前" : "5 min ago"}</span>
            <span>{zh ? "现在" : "now"}</span>
          </div>
        </div>

        <ul className="dx-mem-legend" aria-label={zh ? "按进程类型" : "By process kind"}>
          {SERIES.filter((key) => (shown?.parts[key] ?? 0) > 0).map((key) => {
            const value = shown!.parts[key];
            const share = shown!.total ? Math.round((value / shown!.total) * 100) : 0;
            return (
              <li
                key={key}
                className={`s-${key}`}
                onPointerEnter={() => setFocus(key)}
                onPointerLeave={() => setFocus(null)}
              >
                <span className="dx-mem-swatch" aria-hidden="true" />
                <span className="dx-mem-name">{seriesLabel(key, zh)}</span>
                <span className="dx-mem-val">{formatWorkingSet(value)}</span>
                <span className="dx-mem-share" aria-hidden="true"><i style={{ width: `${share}%` }} /></span>
                <span className="dx-mem-pct">{share}%</span>
              </li>
            );
          })}
        </ul>
      </div>

      {latest ? (
        <details className="dx-mem-procs">
          <summary data-marker="none"><Icon name="chevron-r" extra="sm" />{zh ? `全部进程 · ${latest.rows.length}` : `All processes · ${latest.rows.length}`}</summary>
          <div className="dx-mem-rows">
            {latest.rows.map((row) => (
              <div key={`${row.kind}-${row.ordinal}`} className={`dx-mem-row s-${seriesOf(row.kind)}`}>
                <i aria-hidden="true" />
                <span className="dx-mem-row-label">{processLabel(row.kind, row.ordinal, counts.get(row.kind) ?? 1, zh)}</span>
                <span className="dx-mem-row-value">{formatWorkingSet(row.workingSetKb)}</span>
                {row.peakWorkingSetKb === undefined ? <span /> : (
                  <span className="dx-mem-row-peak">{zh ? `峰值 ${formatWorkingSet(row.peakWorkingSetKb)}` : `Peak ${formatWorkingSet(row.peakWorkingSetKb)}`}</span>
                )}
              </div>
            ))}
          </div>
        </details>
      ) : null}

      <p className="dx-mem-note">
        {zh
          ? "Runtime Worker 是独立 Node 子进程，不在这张图里 —— 长对话下三方都要看。"
          : "The Runtime Worker is a separate Node child process not shown here — watch all three during long sessions."}
      </p>
    </section>
  );
}
