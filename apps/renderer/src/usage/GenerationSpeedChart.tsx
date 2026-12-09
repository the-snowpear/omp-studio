import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { SPEED_CHART_BOTTOM as BOTTOM, SPEED_CHART_HEIGHT as HEIGHT, SPEED_CHART_TOP as TOP, speedAxisMax, speedPaths, type SpeedPlot, type SpeedPoint } from "./speedChartGeometry";

export function SpeedSparkline({ plot }: { plot: SpeedPlot }) {
  const max = Math.max(1, ...plot.segments.flat().map(point => point.value));
  const span = Math.max(1, plot.end - plot.start);
  return <svg className="usage-speed-spark" viewBox="0 0 44 14" aria-hidden="true">
    {plot.segments.map((segment, index) => {
      const path = speedPaths(segment.map(point => [(point.x - plot.start) / span * 44, 12.5 - point.value / max * 11]), 14);
      return <g key={index}><path className="ar" d={path.area} /><path className="ln" d={path.line} /></g>;
    })}
  </svg>;
}

export function GenerationSpeedChart({ plot }: { plot: SpeedPlot }) {
  const gradientId = useId();
  const chart = useRef<HTMLDivElement>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(338);
  const [tipWidth, setTipWidth] = useState(160);
  const [cursor, setCursor] = useState<number | null>(null);
  const [keyboard, setKeyboard] = useState(false);
  const { points, max, min, gutter, right, yMax, sx, sy, averageY, paths } = useMemo(() => {
    const points = plot.segments.flat();
    const max = points.reduce<SpeedPoint | undefined>((best, point) => !best || point.value > best.value ? point : best, undefined);
    const min = points.reduce<SpeedPoint | undefined>((best, point) => !best || point.value < best.value ? point : best, undefined);
    const gutter = Math.max(38, (plot.average?.toFixed(1).length ?? 0) * 6.1 + 15);
    const right = width - gutter;
    const yMax = speedAxisMax(Math.max(max?.value ?? 0, plot.average ?? 0) * 1.08);
    const sx = (x: number) => 4 + (x - plot.start) / Math.max(1, plot.end - plot.start) * (right - 14);
    const sy = (value: number) => BOTTOM - value / yMax * (BOTTOM - TOP);
    const averageY = !points.length || plot.average === undefined ? undefined : sy(plot.average);
    const paths = plot.segments.map(segment => speedPaths(segment.map(point => [sx(point.x), sy(point.value)]), BOTTOM));
    return { points, max, min, gutter, right, yMax, sx, sy, averageY, paths };
  }, [plot, width]);
  const gap = cursor === null ? undefined : plot.gaps.find(gap => cursor >= gap.start && cursor < gap.end);
  const hovered = cursor === null || gap ? undefined : points.reduce<SpeedPoint | undefined>((best, point) => !best || Math.abs(point.x - cursor) < Math.abs(best.x - cursor) ? point : best, undefined);
  const tip = gap ? { x: sx((gap.start + gap.end) / 2), value: gap.label, detail: gap.detail, unit: "" }
    : hovered ? { x: sx(hovered.x), value: hovered.value.toFixed(1), detail: hovered.detail, unit: "tok/s" } : null;
  const tipLeft = tip ? Math.max(0, Math.min(width - tipWidth, tip.x + 12 + tipWidth <= width ? tip.x + 12 : tip.x - tipWidth - 12)) : 0;
  const last = plot.head ?? points.at(-1);
  const markPoints = max ? [max, ...(plot.showMinimum && min && min !== max ? [min] : [])] : [];

  useEffect(() => {
    const element = chart.current;
    if (!element) return;
    const measure = () => { if (element.clientWidth) setWidth(element.clientWidth); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (tooltip.current) setTipWidth(tooltip.current.offsetWidth);
  }, [tip?.detail, tip?.value]);

  function moveKeyboard(event: KeyboardEvent) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End", "Escape"].includes(event.key) || !points.length) return;
    event.preventDefault();
    event.stopPropagation();
    setKeyboard(true);
    if (event.key === "Escape") { setCursor(null); return; }
    if (event.key === "Home") { setCursor(plot.start); return; }
    if (event.key === "End") { setCursor(plot.end); return; }
    const direction = event.key === "ArrowLeft" ? -1 : 1;
    if (plot.navigation === "points") {
      const index = hovered ? points.indexOf(hovered) : points.length - 1;
      setCursor(points[Math.max(0, Math.min(points.length - 1, index + direction * (event.shiftKey ? 5 : 1)))]!.x);
    } else {
      setCursor(Math.max(plot.start, Math.min(plot.end, (cursor ?? max?.x ?? plot.start) + direction * (event.shiftKey ? 10 : 1))));
    }
  }

  return <div className="usage-speed-chart" ref={chart} tabIndex={0} role="group" aria-label={plot.label}
    onPointerMove={event => {
      const rect = event.currentTarget.getBoundingClientRect();
      const x = (event.clientX - rect.left) * width / rect.width;
      setKeyboard(false);
      setCursor(Math.max(plot.start, Math.min(plot.end, plot.start + (x - 4) / (right - 14) * (plot.end - plot.start))));
    }}
    onPointerLeave={() => { if (!keyboard) setCursor(null); }}
    onFocus={() => { setKeyboard(true); setCursor(last?.x ?? null); }}
    onBlur={() => { setCursor(null); setKeyboard(false); }} onKeyDown={moveKeyboard}>
    <svg viewBox={`0 0 ${width} ${HEIGHT}`} aria-hidden="true">
      <defs><linearGradient id={gradientId} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={TOP} y2={BOTTOM}>
        <stop className="spd-stop-a" offset="0" /><stop className="spd-stop-b" offset="1" />
      </linearGradient></defs>
      {(points.length ? [0, yMax / 2, yMax] : [0]).map(value => {
        const y = Math.round(sy(value)) + 0.5;
        const distance = averageY === undefined ? Infinity : Math.abs(averageY - y);
        return <g key={value}>
          {(value === 0 || distance > 9) && <line className={`spd-grid${value === 0 ? " is-base" : ""}`} x1={0} x2={right} y1={y} y2={y} />}
          {points.length > 0 && distance > 12 && <text className="spd-tick" x={right + 6} y={y + 3.5}>{Number(value.toPrecision(3))}</text>}
        </g>;
      })}
      {points.length > 0 && plot.ticks.map(tick => <text key={tick.x} className="spd-tick" x={sx(tick.x)} y={BOTTOM + 15}
        textAnchor={sx(tick.x) < 14 ? "start" : sx(tick.x) > right - 14 ? "end" : "middle"}>{tick.label}</text>)}
      <g className="spd-data">
        {paths.map((path, index) => <g key={index}>
          <path fill={`url(#${gradientId})`} d={path.area} /><path className="spd-line" d={path.line} /></g>)}
      </g>
      <g className="spd-marks">
        {averageY !== undefined && <>
          <line className="spd-avg" x1={0} x2={right + 3} y1={averageY} y2={averageY} />
          <g className="spd-tag"><rect x={right + 3} y={averageY - 7.5} width={gutter - 5} height={15} rx={4} />
            <text x={right + 3 + (gutter - 5) / 2} y={averageY + 3.5} textAnchor="middle">{plot.average!.toFixed(1)}</text></g>
        </>}
        {markPoints.map((point, index) => <g key={index}>
          <circle className="spd-mark" cx={sx(point.x)} cy={sy(point.value)} r={3.5} />
          <text className="spd-mark-label" x={sx(point.x)} y={Math.min(BOTTOM - 3, sy(point.value) + (point === min && min !== max ? 16 : -9))}
            textAnchor={sx(point.x) < 18 ? "start" : sx(point.x) > right - 18 ? "end" : "middle"}>{point.value.toFixed(1)}</text>
        </g>)}
        {last && <g className={plot.live ? `spd-head${plot.idle ? " is-idle" : ""}` : ""} transform={`translate(${sx(last.x)} ${sy(last.value)})`}>
          {plot.live && <circle className="halo" r={4} />}
          <circle className={plot.live ? "dot" : "spd-mark is-current"} r={3.5} />
        </g>}
      </g>
      {gap && <rect className="spd-band" x={sx(gap.start)} y={TOP - 6} width={Math.max(2, sx(gap.end) - sx(gap.start))} height={BOTTOM - TOP + 6} rx={3} />}
      {hovered && <><line className="spd-cross" x1={sx(hovered.x)} x2={sx(hovered.x)} y1={TOP - 6} y2={BOTTOM} />
        <circle className="spd-hover-dot" cx={sx(hovered.x)} cy={sy(hovered.value)} r={4} /></>}
    </svg>
    {tip && <div className={`spd-tip is-on${gap ? " is-gap" : ""}`} ref={tooltip} style={{ left: tipLeft }} aria-hidden="true">
      <div className="spd-tip-v"><i /><span>{tip.value}</span><small>{tip.unit}</small></div><div className="spd-tip-s">{tip.detail}</div>
    </div>}
    {!points.length && <div className="spd-empty"><strong>{plot.empty}</strong><span>{plot.emptyHint}</span></div>}
    <div className="sr-only" aria-live="polite">{keyboard && tip ? `${tip.value} ${tip.unit}, ${tip.detail}` : ""}</div>
  </div>;
}
