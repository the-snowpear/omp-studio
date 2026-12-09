import { smoothPath, type ChartPx } from "./tokenChart";

export interface SpeedPoint {
  /** Seconds since turn start, or epoch milliseconds in the session view. */
  x: number;
  value: number;
  detail: string;
}
export interface SpeedGap {
  start: number;
  end: number;
  label: string;
  detail: string;
}
export interface SpeedPlot {
  segments: readonly (readonly SpeedPoint[])[];
  gaps: readonly SpeedGap[];
  start: number;
  end: number;
  average?: number | undefined;
  live?: boolean | undefined;
  idle?: boolean | undefined;
  head?: SpeedPoint | undefined;
  /** Session extrema include the slowest turn; turn traces only mark the peak. */
  showMinimum?: boolean | undefined;
  navigation: "points" | "seconds";
  ticks: readonly { x: number; label: string }[];
  label: string;
  empty: string;
  emptyHint: string;
}

export const SPEED_CHART_HEIGHT = 128;
export const SPEED_CHART_TOP = 16;
export const SPEED_CHART_BOTTOM = 106;

export function speedAxisMax(value: number): number {
  if (value <= 0) return 20;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const step = [1, 1.2, 1.6, 2, 2.4, 3, 4, 5, 6, 8, 10].find(step => step * magnitude >= value)!;
  return step * magnitude;
}

export function speedPaths(points: readonly ChartPx[], baseline: number) {
  const first = points[0], last = points.at(-1);
  if (!first || !last) return { line: "", area: "" };
  const line = points.length === 1 ? `M${first[0]} ${first[1]}` : smoothPath(points);
  return { line, area: `${line}L${last[0]} ${baseline}L${first[0]} ${baseline}Z` };
}

export function speedClock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

export function speedDuration(seconds: number): string {
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const rounded = Math.round(seconds);
  return `${Math.floor(rounded / 60)}m ${rounded % 60}s`;
}

/** Time axes use clock-friendly intervals rather than decimal value-axis steps. */
export function speedTimeTicks(start: number, end: number, format: (value: number) => string, intervals = 4.2) {
  const target = (end - start) / intervals;
  const step = [1, 2, 5, 10, 15, 20, 30, 60, 90, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 21600, 43200, 86400].find(step => step >= target)
    ?? Math.ceil(target / 86400) * 86400;
  const ticks: { x: number; label: string }[] = [];
  for (let x = Math.ceil(start / step) * step; x <= end; x += step) ticks.push({ x, label: format(x) });
  return ticks;
}
