import type { GenerationSpeedTelemetry, GenerationSpeedTrace, GenerationSpeedTurn } from "@omp-studio/studio-protocol";
import { fmtTokens } from "./tokenUsage";
import { speedClock, speedDuration, speedTimeTicks, type SpeedGap, type SpeedPlot } from "./speedChartGeometry";

export type SpeedScope = "session" | "turn";
export type SpeedStat = { label: string; value: string; unit?: string | undefined };
export interface SpeedView {
  plot: SpeedPlot;
  caption: string;
  stats: SpeedStat[];
  headers: string[];
  rows: (string | number)[][];
  note?: string | undefined;
  live: boolean;
  idle: boolean;
  reading: { prefix: string; value: string; unit: string };
}

const rate = (turn: { outputTokens: number; generationMs?: number | undefined }) =>
  turn.generationMs !== undefined && turn.generationMs > 0 ? turn.outputTokens / turn.generationMs * 1000 : undefined;
const value = (n: number | undefined) => n === undefined ? "—" : n.toFixed(1);
const duration = (ms: number | undefined) => ms === undefined ? "—" : speedDuration(ms / 1000);
const endAt = (turn: GenerationSpeedTurn) => turn.completedAt ?? turn.startedAt;

function weightedRate(turns: readonly GenerationSpeedTurn[]): number | undefined {
  const known = turns.filter(turn => rate(turn) !== undefined);
  const time = known.reduce((sum, turn) => sum + turn.generationMs!, 0);
  return time > 0 ? known.reduce((sum, turn) => sum + turn.outputTokens, 0) / time * 1000 : undefined;
}

/** Background tools may overlap generation. Only shade their non-generating spans. */
function turnGaps(trace: GenerationSpeedTrace, end: number, zh: boolean): SpeedGap[] {
  const relative = (at: number) => (at - trace.startedAt) / 1000;
  const firstOutput = (request: GenerationSpeedTrace["requests"][number]) => request.ttftMs ?? request.samples?.[0]?.atMs;
  const generating = trace.requests.flatMap(request => {
    const first = firstOutput(request);
    return first === undefined ? [] : [{ start: relative(request.startedAt + first), end: request.completedAt === undefined ? end : relative(request.completedAt) }];
  });
  const gaps = [
    ...trace.requests.map(request => ({
      start: relative(request.startedAt),
      end: firstOutput(request) !== undefined ? relative(request.startedAt + firstOutput(request)!) : request.completedAt === undefined ? end : relative(request.startedAt),
      label: zh ? "等待首字" : "Waiting for first token", tool: "",
    })),
    ...trace.tools.map(tool => ({ start: relative(tool.startedAt), end: tool.completedAt === undefined ? end : relative(tool.completedAt), label: zh ? "工具执行" : "Tool", tool: tool.tool })),
  ];
  return gaps.flatMap(gap => {
    let spans = [{ start: gap.start, end: gap.end }];
    for (const gen of generating) spans = spans.flatMap(span => gen.end <= span.start || gen.start >= span.end ? [span] : [
      { start: span.start, end: Math.min(span.end, gen.start) },
      { start: Math.max(span.start, gen.end), end: span.end },
    ].filter(part => part.end > part.start));
    return spans.filter(span => span.end > span.start).map(span => ({
      ...span, label: gap.label,
      detail: `${gap.tool ? `${gap.tool} · ` : ""}${speedClock(span.start)}–${speedClock(span.end)} · ${speedDuration(span.end - span.start)}`,
    }));
  });
}

export function generationSpeedView(data: GenerationSpeedTelemetry | undefined, scope: SpeedScope, zh: boolean): SpeedView {
  const turns = data?.turns ?? [];
  const trace = data?.latestTurn;
  const live = !!trace && trace.phase !== "idle";
  const idle = live && trace.phase !== "generating";
  const plot: SpeedPlot = {
    segments: [], gaps: [], start: 0, end: 1, ticks: [], live, idle,
    showMinimum: scope === "session", navigation: scope === "session" ? "points" : "seconds",
    label: zh ? "生成速度曲线：暂无数据" : "Generation speed curve: no data",
    empty: zh ? "暂无生成记录" : "No generation yet",
    emptyHint: zh ? "完成一次回复后，这里会画出速度曲线" : "The speed curve appears after a reply completes",
  };
  let caption = zh ? "尚无请求" : "No requests yet";
  let stats: SpeedStat[];
  let headers: string[];
  let rows: SpeedView["rows"] = [];
  let note: string | undefined;

  if (scope === "session") {
    const locale = zh ? "zh-CN" : "en-GB";
    const timeOptions = { hour: "2-digit", minute: "2-digit", hour12: false } as const;
    const timeFormat = new Intl.DateTimeFormat(locale, timeOptions);
    const wall = (at: number) => timeFormat.format(at);
    const known = turns.filter(turn => rate(turn) !== undefined);
    const points = turns.flatMap((turn, index) => {
      const tps = rate(turn);
      return tps === undefined ? [] : [{ x: endAt(turn), value: tps,
        detail: `${zh ? `第 ${index + 1} 轮` : `Turn ${index + 1}`} · ${wall(endAt(turn))} · ${zh ? "输出 " : ""}${fmtTokens(turn.outputTokens)}${zh ? "" : " out"}` }];
    });
    const speeds = points.map(point => point.value);
    plot.segments = points.length ? [points] : [];
    plot.start = turns[0]?.startedAt ?? 0;
    plot.end = Math.max(plot.start + 1000, points.at(-1)?.x ?? plot.start + 1000);
    plot.average = weightedRate(known);
    plot.live = live && turns.at(-1)?.id === trace?.id && rate(trace!) !== undefined;
    const tickFormat = plot.end - plot.start < 120_000
      ? new Intl.DateTimeFormat(locale, { ...timeOptions, second: "2-digit" })
      : timeFormat;
    const tickSeconds = speedTimeTicks(plot.start / 1000, plot.end / 1000, seconds => tickFormat.format(seconds * 1000), 6);
    plot.ticks = tickSeconds.map(tick => ({ x: tick.x * 1000, label: tick.label }));
    if (turns.length) caption = zh ? `${turns.length} 轮 · 共输出 ${fmtTokens(turns.reduce((sum, turn) => sum + turn.outputTokens, 0))}`
      : `${turns.length} turns · ${fmtTokens(turns.reduce((sum, turn) => sum + turn.outputTokens, 0))} output`;
    stats = [
      { label: zh ? "最快一轮" : "Fastest turn", value: speeds.length ? value(Math.max(...speeds)) : "—", unit: speeds.length ? "tok/s" : undefined },
      { label: zh ? "最慢一轮" : "Slowest turn", value: speeds.length ? value(Math.min(...speeds)) : "—", unit: speeds.length ? "tok/s" : undefined },
      { label: zh ? "轮次" : "Turns", value: String(turns.length) },
    ];
    headers = zh ? ["轮次", "完成时间", "输出 token", "均速 tok/s"] : ["Turn", "Completed", "Output tokens", "Avg tok/s"];
    rows = turns.map((turn, index) => [index + 1, turn.completedAt === undefined ? (zh ? "进行中" : "In progress") : wall(turn.completedAt), turn.outputTokens, value(rate(turn))]);
    if (points.length) plot.label = zh
      ? `会话各轮生成速度：共 ${turns.length} 轮，均速 ${value(plot.average)} tok/s。左右方向键逐轮查看，Home、End 跳到首尾。`
      : `Generation speed per turn: ${turns.length} turns, average ${value(plot.average)} tok/s. Use arrow keys to step through turns, Home and End to jump.`;
    if (known.length < turns.length) {
      note = zh ? "缺少生成时长的轮次不计入曲线和均速。" : "Turns without generation timing are excluded from the curve and average.";
      if (!points.length) { plot.empty = zh ? "缺少生成时长" : "Generation timing unavailable"; plot.emptyHint = note; }
    }
    if (data?.historyTruncated) note = `${note ?? ""}${zh ? "仅显示保留的最近轮次。" : " Only the most recent retained turns are shown."}`.trim();
  } else {
    const requests = trace?.requests ?? [];
    const requestNumber = (index: number) => (trace?.requestCount ?? requests.length) - requests.length + index + 1;
    const relative = (at: number) => (at - (trace?.startedAt ?? 0)) / 1000;
    plot.segments = requests.flatMap((request, index) => {
      const points = (request.samples ?? []).map(sample => ({
        x: relative(request.startedAt) + sample.atMs / 1000, value: sample.tps,
        detail: `${speedClock(relative(request.startedAt) + sample.atMs / 1000)} · ${zh ? `请求 ${requestNumber(index)}/${trace!.requestCount}` : `Request ${requestNumber(index)}/${trace!.requestCount}`}`,
      }));
      return points.length ? [points] : [];
    });
    const points = plot.segments.flat();
    const latestTime = Math.max(0, ...points.map(point => point.x), ...requests.map(request => relative(request.completedAt ?? request.startedAt)), ...(trace?.tools ?? []).map(tool => relative(tool.completedAt ?? tool.startedAt)));
    plot.end = trace?.completedAt !== undefined ? Math.max(1, relative(trace.completedAt)) : Math.max(30, latestTime / 0.9);
    plot.average = trace ? rate(trace) : undefined;
    if (live && points.length) plot.head = { x: latestTime, value: idle ? 0 : points.at(-1)!.value, detail: "" };
    plot.gaps = trace ? turnGaps(trace, latestTime, zh) : [];
    plot.ticks = speedTimeTicks(0, plot.end, speedClock);
    const peak = points.length ? Math.max(...points.map(point => point.value)) : undefined;
    if (trace) caption = zh ? `${trace.requestCount} 次请求 · ${trace.toolCallCount} 次工具调用`
      : `${trace.requestCount} request${trace.requestCount === 1 ? "" : "s"} · ${trace.toolCallCount} tool call${trace.toolCallCount === 1 ? "" : "s"}`;
    stats = [
      { label: zh ? "峰值" : "Peak", value: value(peak), unit: peak === undefined ? undefined : "tok/s" },
      { label: zh ? "首字延迟" : "TTFT", value: trace?.ttftMs === undefined ? "—" : value(trace.ttftMs / 1000), unit: trace?.ttftMs === undefined ? undefined : "s" },
      { label: zh ? "生成时长" : "Generation time", value: duration(trace?.generationMs) },
    ];
    headers = zh ? ["请求", "时间段", "输出 token", "均速 tok/s", "峰值 tok/s"] : ["Request", "Span", "Output tokens", "Avg tok/s", "Peak tok/s"];
    rows = requests.map((request, index) => [requestNumber(index),
      `${speedClock(relative(request.startedAt))}–${request.completedAt === undefined ? (zh ? "进行中" : "In progress") : speedClock(relative(request.completedAt))}`,
      Math.round(request.outputTokens), value(rate(request)), request.samples?.length ? value(Math.max(...request.samples.map(sample => sample.tps))) : "—"]);
    if (requests.length && !points.length) {
      plot.empty = live ? (zh ? "等待生成采样" : "Waiting for speed samples") : (zh ? "未记录逐时采样" : "No speed samples recorded");
      plot.emptyHint = live ? (zh ? "收到输出后开始绘制" : "The curve starts when output arrives") : (zh ? "历史请求保留统计，不补画估算曲线" : "Request statistics are retained; no curve is fabricated");
    }
    if (points.length) plot.label = zh
      ? `本轮生成速度曲线：均速 ${value(plot.average)} tok/s，峰值 ${value(peak)} tok/s，首字延迟 ${duration(trace?.ttftMs)}，生成时长 ${duration(trace?.generationMs)}。左右方向键逐秒查看，Shift 加速。`
      : `Generation speed this turn: average ${value(plot.average)} tok/s, peak ${value(peak)} tok/s, TTFT ${duration(trace?.ttftMs)}, generation time ${duration(trace?.generationMs)}. Use arrow keys to step through seconds, Shift to accelerate.`;
    if (trace?.sampleSource === "local-tokenizer" && points.length) note = zh
      ? "曲线与峰值为可见输出的本地分词估计；均速按计费用量和生成时长计算。"
      : "Curve and peak estimate visible output using a local tokenizer; average uses billed output and generation time.";
    if (trace?.samplesTruncated) note = `${note ?? ""}${zh ? "仅显示保留的最近采样。" : " Only the most recent retained samples are shown."}`.trim();
  }

  if (!data) {
    caption = zh ? "未提供时间线" : "Timeline unavailable";
    plot.empty = zh ? "暂无速度时间线" : "Speed timeline unavailable";
    plot.emptyHint = zh ? "当前运行时未提供采样记录" : "This runtime does not provide speed history";
    if (scope === "session") stats[2]!.value = "—";
  }
  const latestSample = trace?.requests.at(-1)?.samples?.at(-1);
  const reading = live
    ? idle ? { prefix: trace.phase === "tool" ? (zh ? "工具执行中" : "Running tool") : (zh ? "等待首字" : "Waiting for first token"), value: "", unit: "" }
      : { prefix: zh ? "实时" : "live", value: value(latestSample?.tps), unit: latestSample ? "tok/s" : "" }
    : { prefix: plot.average === undefined ? "" : (zh ? "均" : "avg"), value: value(plot.average), unit: plot.average === undefined ? "" : "tok/s" };
  return { plot, caption, stats, headers, rows, note, live, idle, reading };
}
