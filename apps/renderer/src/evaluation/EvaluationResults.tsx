import { useEffect, useId, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import type {
  EvaluationRecord,
  EvaluationResultPage,
  EvaluationMetricRow,
} from "@omp-studio/studio-protocol";
import { evaluationComparable } from "@omp-studio/studio-protocol";
import { AppSelect } from "../AppSelect";
import { Icon } from "../icons";
import { asObject, displayNumber as number, configDifferences } from "./model";

type T = (cn: string, en: string) => string;
type Vars = CSSProperties & Record<`--${string}`, string | number>;

/** A region that folds open under the control that owns it. The body mounts on
 * first open and stays mounted, so closing folds it away instead of cutting it.
 * Accepts a render function so collapsed rows skip eager JSX and JSON.stringify work. */
export function Fold({ open, children, className }: { open: boolean; children: ReactNode | (() => ReactNode); className?: string }) {
  const [seen, setSeen] = useState(open);
  if (open && !seen) setSeen(true);
  return (
    <div className={`eval-fold${className ? ` ${className}` : ""}`} data-open={open || undefined} aria-hidden={!open || undefined} inert={!open || undefined}>
      <div className="eval-fold-inner">{seen ? (typeof children === "function" ? children() : children) : null}</div>
    </div>
  );
}

function LazyJsonPre({ value }: { value: unknown }) {
  const formatted = useMemo(() => JSON.stringify(value, null, 2), [value]);
  return <pre>{formatted}</pre>;
}

/* Provider identity: a stable hue per provider, never a status colour. */
const PROVIDER_TINTS: Record<string, string> = {
  anthropic: "--tint-orange",
  openai: "--tint-teal",
  "openai-codex": "--tint-teal",
  google: "--tint-blue",
  gemini: "--tint-blue",
  deepseek: "--tint-indigo",
  xai: "--tint-pink",
  mistral: "--tint-rose",
  qwen: "--tint-violet",
};
const TINT_CYCLE = ["--tint-violet", "--tint-blue", "--tint-teal", "--tint-pink", "--tint-cyan", "--tint-green", "--tint-indigo", "--tint-lime"];
function providerTint(provider: string): string {
  const known = PROVIDER_TINTS[provider.toLowerCase()];
  if (known) return known;
  let hash = 0;
  for (const char of provider) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return TINT_CYCLE[hash % TINT_CYCLE.length]!;
}
export function splitSelector(selector: string): { provider: string; name: string } {
  const slash = selector.indexOf("/");
  return slash > 0
    ? { provider: selector.slice(0, slash), name: selector.slice(slash + 1) }
    : { provider: "", name: selector };
}
/** A model as a provider mark plus its name; the selector itself stays in the tooltip. */
export function ModelBadge({ selector, compact = false, className }: { selector: string; compact?: boolean; className?: string }) {
  const { provider, name } = splitSelector(selector);
  const style: Vars = { "--tint": `var(${providerTint(provider || name)})` };
  return (
    <span className={`eval-model${compact ? " compact" : ""}${className ? ` ${className}` : ""}`} style={style} title={selector}>
      <span className="eval-model-mark" aria-hidden="true">{(provider || name).charAt(0).toUpperCase()}</span>
      <span className="eval-model-text">
        <strong>{name}</strong>
        {provider && !compact ? <small>{provider}</small> : null}
      </span>
    </span>
  );
}
/** Completion as a ring: the share that is done, drawn from twelve o'clock. */
export function ProgressRing({ value, max, tone = "accent", size = 48 }: { value: number; max: number; tone?: "accent" | "green" | "amber" | "red"; size?: number }) {
  const share = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  const style: Vars = { "--ring": share, "--size": `${size}px` };
  return (
    <span className={`eval-ring tone-${tone}`} style={style} aria-hidden="true">
      <svg viewBox="0 0 36 36">
        <circle className="eval-ring-track" cx="18" cy="18" r="15.5" pathLength={100} />
        <circle className="eval-ring-value" cx="18" cy="18" r="15.5" pathLength={100} />
      </svg>
      <b>{Math.round(share * 100)}<small>%</small></b>
    </span>
  );
}
function NativeDetails({ value, t }: { value: unknown; t: T }) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="eval-advanced eval-native"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>{t("原生数据", "Native data")}</summary>
      {open ? <pre>{JSON.stringify(value, null, 2)}</pre> : null}
    </details>
  );
}
function Probability({ value }: { value: unknown }) {
  const valid = typeof value === "number" && Number.isFinite(value);
  const pct = valid ? Math.max(0, Math.min(100, value * 100)) : 0;
  return (
    <span className="eval-probability">
      <span className="eval-probability-track">
        <i style={{ width: `${pct}%` }} />
      </span>
      {valid ? `${(value * 100).toFixed(1)}%` : "—"}
    </span>
  );
}
/** Train and held-out score per round. Lines and the area are drawn in a
 * stretched SVG; points and labels are HTML placed by percentage, so text and
 * dots keep their size at any width. */
function RatchetChart({ metrics, best, lowerBetter = false, t }: { metrics: EvaluationMetricRow[]; best: unknown; lowerBetter?: boolean; t: T }) {
  const gradient = useId().replace(/:/g, "");
  const values = metrics
    .flatMap((r) => [r.metrics.train, r.metrics.test])
    .filter((x): x is number => typeof x === "number" && Number.isFinite(x));
  if (!values.length) return null;
  const rawLow = Math.min(...values),
    rawHigh = Math.max(...values),
    flat = rawHigh === rawLow,
    axisLow = flat ? rawLow - 0.05 : rawLow,
    axisHigh = flat ? rawHigh + 0.05 : rawHigh,
    pad = (axisHigh - axisLow) * 0.18,
    low = axisLow - pad,
    high = axisHigh + pad,
    extent = high - low;
  const x = (i: number) => (metrics.length < 2 ? 50 : 4 + (i * 92) / (metrics.length - 1));
  const y = (n: number) => 100 - ((n - low) / extent) * 100;
  const points = (key: "train" | "test") =>
    metrics.flatMap((m, i) => {
      const value = m.metrics[key];
      return typeof value === "number" && Number.isFinite(value) ? [[x(i), y(value)] as const] : [];
    });
  const test = points("test");
  const area = test.length > 1
    ? `M${test[0]![0]},100 ${test.map(([px, py]) => `L${px},${py}`).join(" ")} L${test.at(-1)![0]},100 Z`
    : "";
  const baseline = metrics[0]?.metrics.test;
  const bestRow = metrics.find((m) => m.id === best) ?? metrics.reduce<EvaluationMetricRow | undefined>(
    (top, m) => {
      const candidate = m.metrics.test;
      const current = top?.metrics.test;
      if (typeof candidate !== "number" || !Number.isFinite(candidate)) return top;
      if (typeof current !== "number" || !Number.isFinite(current)) return m;
      return (lowerBetter ? candidate < current : candidate > current) ? m : top;
    },
    undefined,
  );
  const lift =
    typeof bestRow?.metrics.test === "number" &&
    Number.isFinite(bestRow.metrics.test) &&
    typeof baseline === "number" &&
    Number.isFinite(baseline)
      ? bestRow.metrics.test - baseline
      : undefined;
  const improved = lift !== undefined && (lowerBetter ? lift <= 0 : lift >= 0);
  const ticks = [0, 0.5, 1].map((p) => axisHigh - p * (axisHigh - axisLow));
  return (
    <figure className="eval-trend">
      <figcaption>
        <span className="eval-board-title">
          <span className="eval-tile tone-accent" aria-hidden="true"><Icon name="chart" /></span>
          <span>
            <strong>{t("训练与留出集", "Train and held-out")}</strong>
            <small>{t("每轮目标指标，留出集决定是否保留", "Target metric per round; held-out decides what is kept")}</small>
          </span>
        </span>
        <span className="eval-trend-meta">
          {bestRow ? (
            <span className="eval-trend-best">
              <Icon name="sparkles" />
              {t("最佳", "Best")} <b>{bestRow.label}</b>
              <span className="mono">{number(bestRow.metrics.test, 3)}</span>
              {lift !== undefined && bestRow.id !== metrics[0]?.id ? (
                <em className={improved ? "up" : "down"}>{lift >= 0 ? "+" : ""}{number(lift, 3)}</em>
              ) : null}
            </span>
          ) : null}
          <span className="eval-legend">
            <i className="eval-train-dot" />
            {t("训练", "Train")}
            <i className="eval-test-dot" />
            {t("留出", "Held-out")}
          </span>
        </span>
      </figcaption>
      <div className="eval-chart" role="img" aria-label={t("各轮目标指标变化", "Target metric across rounds")}>
        <div className="eval-chart-y" aria-hidden="true">
          {ticks.map((tick, index) => (
            <span key={index} style={{ top: `${y(tick)}%` }}>{number(tick, 2)}</span>
          ))}
        </div>
        <div className="eval-chart-plot">
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <defs>
              <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" className="eval-area-top" />
                <stop offset="100%" className="eval-area-bottom" />
              </linearGradient>
            </defs>
            {ticks.map((tick, index) => (
              <line key={index} className="eval-chart-grid" x1="0" x2="100" y1={y(tick)} y2={y(tick)} vectorEffect="non-scaling-stroke" />
            ))}
            <g className="eval-chart-series">
              {area ? <path className="eval-chart-area" d={area} fill={`url(#${gradient})`} /> : null}
              {(["train", "test"] as const).map((key) => (
                <polyline
                  key={key}
                  className={`eval-line-${key}`}
                  fill="none"
                  stroke="currentColor"
                  vectorEffect="non-scaling-stroke"
                  points={points(key).map(([px, py]) => `${px},${py}`).join(" ")}
                />
              ))}
            </g>
          </svg>
          <div className="eval-chart-points">
            {metrics.flatMap((m, i) =>
              (["train", "test"] as const).map((key) => {
                const value = m.metrics[key];
                return typeof value !== "number" || !Number.isFinite(value) ? null : (
                  <span
                    key={`${m.id}:${key}`}
                    className={`eval-chart-dot ${key}${key === "test" && m.id === bestRow?.id ? " best" : ""}`}
                    style={{ left: `${x(i)}%`, top: `${y(value)}%` }}
                    title={`${m.label} · ${key === "train" ? t("训练", "Train") : t("留出", "Held-out")}: ${number(value, 3)}`}
                  />
                );
              }),
            )}
          </div>
        </div>
        <div className="eval-chart-x" aria-hidden="true">
          {metrics.map((m, i) => (
            <span key={m.id} style={{ left: `${x(i)}%` }} className={m.id === bestRow?.id ? "best" : undefined}>{m.label}</span>
          ))}
        </div>
      </div>
    </figure>
  );
}

/* Which way is better for each column; neutral columns get no winner. */
const LOWER_BETTER = new Set(["ttft", "ttftP95", "cold.ttft", "warm.ttft", "cost", "durationMs", "testHalf", "prewarmed"]);
const NEUTRAL = new Set(["lowerBound", "upperBound", "totalB", "pi90LowB", "pi90HighB"]);
function columnStats(rows: EvaluationMetricRow[], key: string, ratchetLower = false) {
  const values = rows.map((row) => row.metrics[key]).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const max = Math.max(0, ...values.map(Math.abs));
  const distinct = new Set(values).size > 1;
  const lower = LOWER_BETTER.has(key) || (ratchetLower && (key === "train" || key === "test"));
  const best = !distinct || NEUTRAL.has(key) || values.length < 2
    ? undefined
    : lower ? Math.min(...values) : Math.max(...values);
  return { max, best };
}
const decisionTone: Record<string, string> = { baseline: "neutral", keep: "green", revert: "red", rerun: "amber" };

export function EvaluationResults({
  record,
  page,
  t,
  toolbar,
}: {
  record: EvaluationRecord;
  page: EvaluationResultPage | undefined;
  /** Filter and range for the evidence rows, owned by the workspace. */
  toolbar?: ReactNode;
  t: T;
}) {
  const benchmarkProfile = record.spec.kind === "benchmark" ? record.spec.profile : "";
  const defaultMetric = benchmarkProfile === "cache" ? "cold.ttft" : "ttft";
  const [expanded, setExpanded] = useState<string>();
  const [metric, setMetric] = useState(defaultMetric);
  useEffect(() => {
    setExpanded(undefined);
    setMetric(defaultMetric);
  }, [record.id, record.spec.kind, benchmarkProfile, defaultMetric]);
  const validMetrics =
    benchmarkProfile === "cache"
      ? ["ttft", "cold.ttft", "warm.ttft", "decode", "prefill", "parallel.aggregateTps", "cost"]
      : ["ttft", "decode", "prefill", "parallel.aggregateTps", "cost"];
  const effectiveMetric = validMetrics.includes(metric) ? metric : defaultMetric;
  const ranked =
    record.spec.kind === "benchmark"
      ? [...record.metrics].sort((a, b) => {
          const x = a.metrics[effectiveMetric],
            y = b.metrics[effectiveMetric];
          if (x == null) return y == null ? 0 : 1;
          if (y == null) return -1;
          return ["ttft", "ttftP95", "cold.ttft", "warm.ttft", "cost"].includes(effectiveMetric)
            ? x - y
            : y - x;
        })
      : record.metrics;
  const kind = record.spec.kind;
  const columns: Array<[string, string]> =
    kind === "benchmark"
      ? record.spec.profile === "detailed"
        ? [
            ["ttft", "TTFT p50 · ms"],
            ["single.aggregateTps", t("单请求 tok/s", "Single tok/s")],
            ["parallel.aggregateTps", t("并发总 tok/s", "Parallel tok/s")],
            ["scaling", t("扩展倍率", "Scaling ×")],
            ["prefill.prefill", "Prefill tok/s"],
          ]
        : record.spec.profile === "cache"
          ? [
              ["cold.ttft", t("冷 TTFT p50 · ms", "Cold TTFT p50 · ms")],
              ["warm.ttft", t("热 TTFT p50 · ms", "Warm TTFT p50 · ms")],
              ["cacheProof", t("有缓存证据的配对", "Pairs with cache proof")],
              ["prewarmed", t("冷请求已预热", "Prewarmed cold requests")],
            ]
          : [
              ["ttft", "TTFT p50 · ms"],
              ["ttftP95", "p95 · ms"],
              ["prefill", "Prefill tok/s"],
              ["decode", "Decode tok/s"],
              ["cost", "USD / req"],
            ]
      : kind === "judgment" ? [["mean", t("均值 / P(是)", "Mean / P(yes)")], ["confidence", t("平均置信度", "Mean confidence")], ["answered", t("成功样本数", "Answered items")]] : kind === "instruction"
        ? [
            ["turnsPassed", t("通过轮数", "Turns passed")],
            ["actionsPassed", t("正确动作", "Actions passed")],
            ["durationMs", t("耗时 ms", "Duration ms")],
            ["cost", "USD"],
          ]
        : kind === "wm-bench" ? [
            ["span", t("跨度估算", "Estimated span")],
            ["lowerBound", t("下界", "Lower bound")],
            ["upperBound", t("上界", "Upper bound")],
            ["cost", "USD"],
          ] : kind === "size-bench" ? [
            ["totalB", t("参数量估算（十亿）", "Estimated parameters (B)")],
            ["pi90LowB", t("90% 预测区间下界（十亿）", "90% prediction interval low (B)")],
            ["pi90HighB", t("90% 预测区间上界（十亿）", "90% prediction interval high (B)")],
            ["cost", "USD"],
          ] : [
            ["train", t("训练均值", "Train mean")],
            ["test", t("留出均值", "Held-out mean")],
            ["testHalf", t("95% 区间半宽", "95% CI half-width")],
          ];
  const best = asObject(record.detail.best).variant;
  const ratchetLower = record.spec.kind === "ratchet" && record.spec.direction === "lower";
  const stats = Object.fromEntries(columns.map(([key]) => [key, columnStats(ranked, key, ratchetLower)]));
  const rankedColumn =
    kind === "benchmark"
      ? ({ decode: "decode", prefill: record.spec.kind === "benchmark" && record.spec.profile === "detailed" ? "prefill.prefill" : "prefill" } as Record<string, string>)[effectiveMetric] ?? effectiveMetric
      : undefined;
  const [nativeOpen, setNativeOpen] = useState<string>();
  useEffect(() => setNativeOpen(undefined), [record.id]);
  const boardTitle =
    kind === "ratchet"
      ? t("版本对比", "Variants")
      : kind === "judgment"
        ? t("问题汇总", "Questions")
        : t("模型对比", "Model comparison");
  const boardHint =
    kind === "benchmark"
      ? t("高亮为每列最优值，条形按列内最大值缩放", "Highlights mark the best value per column; bars scale to the column maximum")
      : kind === "size-bench"
        ? t("区间为估算值，不比较优劣", "Intervals are estimates, not rankings")
        : t("高亮为每列最优值", "Highlights mark the best value per column");
  return (
    <>
      {kind === "ratchet" ? <RatchetChart metrics={record.metrics} best={best} lowerBetter={ratchetLower} t={t} /> : null}
      {record.metrics.length ? (
        <section className="eval-board" aria-label={boardTitle}>
          <header className="eval-board-head">
            <span className="eval-board-title">
              <span className="eval-tile tone-accent" aria-hidden="true"><Icon name={kind === "judgment" ? "check" : kind === "ratchet" ? "layers" : "columns"} /></span>
              <span>
                <strong>{boardTitle}</strong>
                <small>{boardHint}</small>
              </span>
            </span>
            {kind === "benchmark" ? (
              <div className="eval-ranking">
                <label>
                  {t("排名指标", "Rank by")}
                  <AppSelect value={effectiveMetric} onChange={(e) => setMetric(e.target.value)}>
                    <option value="ttft">TTFT p50 ↓</option>
                    {record.spec.kind === "benchmark" && record.spec.profile === "cache" ? (
                      <>
                        <option value="cold.ttft">{t("冷 TTFT ↓", "Cold TTFT ↓")}</option>
                        <option value="warm.ttft">{t("热 TTFT ↓", "Warm TTFT ↓")}</option>
                      </>
                    ) : null}
                    <option value="decode">Decode ↑</option>
                    <option value="prefill">Prefill ↑</option>
                    <option value="parallel.aggregateTps">
                      {t("并发吞吐 ↑", "Parallel throughput ↑")}
                    </option>
                    <option value="cost">USD ↓</option>
                  </AppSelect>
                </label>
              </div>
            ) : (
              <span className="eval-count">
                {ranked.length}{" "}
                {kind === "judgment"
                  ? t("个问题", ranked.length === 1 ? "question" : "questions")
                  : kind === "ratchet"
                    ? t("个版本", ranked.length === 1 ? "variant" : "variants")
                    : t("个模型", ranked.length === 1 ? "model" : "models")}
              </span>
            )}
          </header>
          {kind === "size-bench" ? (
            <p className="eval-board-note"><Icon name="info" />{t(
              "参数量根据事实问答与逐字续写成绩，经开放权重模型的回归曲线校准估算。区间反映该方法的预测不确定性。",
              "Parameter counts are estimates calibrated by regression on open-weight models using factual recall and verbatim completion. The interval reflects prediction uncertainty.",
            )}</p>
          ) : null}
          <div className="eval-table-wrap">
            <table className="eval-table eval-compare">
              <thead>
                <tr>
                  <th>{kind === "ratchet" ? t("版本", "Variant") : kind === "judgment" ? t("问题", "Question") : t("模型", "Model")}</th>
                  <th>{t("进度／判定", "Progress / decision")}</th>
                  {columns.map(([key, label]) => (
                    <th key={key} className={`numeric${key === rankedColumn ? " ranked" : ""}`}>
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {ranked.map((row, index) => {
                  const native = nativeOpen === row.id;
                  const share = row.total ? Math.min(1, row.completed / row.total) : 0;
                  return [
                    <tr
                      key={row.id}
                      className={`eval-compare-row${native ? " open" : ""}${row.id === best ? " best" : ""}`}
                      style={{ "--i": Math.min(index, 8) } as Vars}
                    >
                      <td>
                        <div className="eval-entity">
                          {kind === "benchmark" ? (
                            <span className={`eval-rank${index === 0 ? " first" : ""}`}>{index + 1}</span>
                          ) : null}
                          {kind === "ratchet" || kind === "judgment" ? (
                            <span className="eval-entity-name">
                              <strong>{row.label}</strong>
                              {row.id === best ? <span className="eval-tag"><Icon name="sparkles" />{t("最佳", "Best")}</span> : null}
                              {row.detail?.change ? <small>{String(row.detail.change)}</small> : null}
                            </span>
                          ) : (
                            <ModelBadge selector={row.label} />
                          )}
                        </div>
                        <button
                          type="button"
                          className="eval-native-toggle"
                          aria-expanded={native}
                          onClick={() => setNativeOpen(native ? undefined : row.id)}
                        >
                          <Icon name="chevron-r" extra="eval-disclosure" />
                          {t("原生数据", "Native data")}
                        </button>
                      </td>
                      <td>
                        {kind === "ratchet" ? (
                          <span className={`eval-pill tone-${decisionTone[row.state] ?? "neutral"}`}>
                            {{
                              baseline: t("基线", "Baseline"),
                              keep: t("保留", "Keep"),
                              revert: t("还原", "Revert"),
                              rerun: t("重测", "Rerun"),
                            }[row.state] ?? row.state}
                          </span>
                        ) : (
                          <span className={`eval-mini-progress${row.failed ? " has-failed" : ""}`}>
                            <span className="eval-mini-track"><i style={{ width: `${share * 100}%` }} /></span>
                            <span className="mono">{row.completed} / {row.total}</span>
                          </span>
                        )}
                        {row.failed ? (
                          <small className="eval-error">
                            {row.failed} {t("失败", "failed")}
                          </small>
                        ) : null}
                        {Array.isArray(row.detail?.reasons)
                          ? row.detail.reasons.map((reason, i) => (
                              <small key={i}>{String(reason)}</small>
                            ))
                          : null}
                      </td>
                      {columns.map(([key]) => {
                        const value = row.metrics[key];
                        const finite = typeof value === "number" && Number.isFinite(value);
                        const stat = stats[key]!;
                        const isBest = finite && stat.best !== undefined && value === stat.best;
                        const width = finite && stat.max > 0 ? Math.min(100, (Math.abs(value) / stat.max) * 100) : 0;
                        return (
                          <td className={`numeric${isBest ? " is-best" : ""}${key === rankedColumn ? " ranked" : ""}`} key={key}>
                            <span className="eval-num">
                              <span className="eval-num-value">
                                {isBest ? <i className="eval-best-dot" role="img" aria-label={t("最优", "Best")} /> : null}
                                {number(value, key === "cost" ? 5 : kind === "ratchet" ? 3 : kind === "judgment" && key !== "answered" ? 2 : 1)}
                              </span>
                              {finite && !NEUTRAL.has(key) ? (
                                <span className="eval-num-bar" aria-hidden="true"><i style={{ width: `${width}%` }} /></span>
                              ) : null}
                            </span>
                          </td>
                        );
                      })}
                    </tr>,
                    <tr key={`${row.id}:native`} className={`eval-native-row${native ? " open" : ""}`} aria-hidden={!native || undefined}>
                      <td colSpan={columns.length + 2}>
                        <Fold open={native}>
                          {() => <LazyJsonPre value={row.detail ?? row.metrics} />}
                        </Fold>
                      </td>
                    </tr>,
                  ];
                })}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
      {kind === "benchmark" &&
      (record.spec.profile === "mix" || record.spec.profile === "detailed") ? (
        <details className="eval-advanced eval-disclosure-card">
          <summary>{t("各阶段独立统计", "Statistics by phase")}</summary>
          <div className="eval-table-wrap">
            <table className="eval-table">
              <thead>
                <tr>
                  <th>{t("模型 / 阶段", "Model / phase")}</th>
                  <th>TTFT p50 / p95</th>
                  <th>Prefill p50</th>
                  <th>Decode p50</th>
                  <th>Total p50</th>
                  <th>USD / req</th>
                </tr>
              </thead>
              <tbody>
                {record.metrics.flatMap((row) =>
                  Object.entries(
                    asObject(
                      record.spec.kind === "benchmark" && record.spec.profile === "mix"
                        ? row.detail?.byChallenge
                        : row.detail?.phases,
                    ),
                  ).map(([phase, raw]) => {
                    const entry = asObject(raw),
                      stats = asObject(entry.stats ?? raw);
                    return (
                      <tr key={row.id + phase}>
                        <td>
                          {row.label}
                          <small>{phase}</small>
                        </td>
                        <td>
                          {number(asObject(stats.ttftMs).p50)} /{" "}
                          {number(asObject(stats.ttftMs).p95)}
                        </td>
                        <td>{number(asObject(stats.prefillTps).p50)}</td>
                        <td>{number(asObject(stats.generationTps).p50)}</td>
                        <td>{number(asObject(stats.tokensPerSecond).p50)}</td>
                        <td>{number(stats.cost, 5)}</td>
                      </tr>
                    );
                  }),
                )}
              </tbody>
            </table>
          </div>
        </details>
      ) : null}
      {kind === "benchmark" && record.spec.profile === "mix" ? (
        <p className="eval-hint">
          {t(
            "概览采用 Chat 指标；展开原生数据查看各工作负载的独立统计。",
            "Overview uses Chat metrics. Native details retain each workload's statistics.",
          )}
        </p>
      ) : null}
      <div className="eval-section-heading">
        <span className="eval-board-title">
          <span className="eval-tile tone-neutral" aria-hidden="true"><Icon name="rows" /></span>
          <h3>
          {kind === "judgment"
            ? t("样本结果", "Item results")
            : kind === "instruction"
              ? t("逐轮记录", "Turn records")
              : kind === "ratchet"
                ? t("轮次证据", "Round evidence")
                : t("请求明细", "Request details")}
          </h3>
        </span>
        {toolbar ?? (
          <span className="eval-count">
            {page?.total ?? 0} {t("条", "records")}
          </span>
        )}
      </div>
      {!page?.rows.length ? (
        <div className="eval-inline-empty">
          <span className="eval-tile tone-neutral" aria-hidden="true"><Icon name="rows" /></span>
          <strong>{t("还没有结果", "No results yet")}</strong>
          <span>
            {t(
              "尚无已完成的结果。运行后的记录会自动出现在这里。",
              "No settled results yet. Completed work appears here automatically.",
            )}
          </span>
        </div>
      ) : (
        <div className="eval-result-list">
          {page.rows.map((row, index) => {
            const data = asObject(row.data),
              open = expanded === row.key,
              failed = !!data.error || data.ok === false || data.passed === false ||
                data.status === "error" || asObject(data.result).status === "provider";
            const verdict = failed
              ? "fail"
              : (kind === "wm-bench" && asObject(data.result).status !== "pass") ||
                  (kind === "size-bench" && data.status !== "correct") ||
                  (kind === "ratchet" && (data.decision === "revert" || data.decision === "rerun"))
                ? "warn"
                : "ok";
            const source =
              record.spec.kind === "judgment"
                ? record.spec.items.find((item) => String(item.key) === String(data.key ?? row.key))
                : undefined;
            return (
              <article
                className={`eval-result-item verdict-${verdict}${open ? " expanded" : ""}`}
                key={row.key}
                style={{ "--i": Math.min(index, 8) } as Vars}
              >
                <button
                  className="eval-result-toggle"
                  aria-expanded={open}
                  onClick={() => setExpanded(open ? undefined : row.key)}
                >
                  <span className={`eval-result-dot${failed ? " failed" : ""}`} aria-hidden="true">
                    <Icon name={verdict === "fail" ? "x" : verdict === "warn" ? "alert" : "check"} />
                  </span>
                  <span>
                    <strong>
                      {kind === "instruction"
                        ? t(`第 ${data.turn} 轮`, `Turn ${data.turn}`)
                        : kind === "wm-bench"
                          ? t(`${data.size} 个名字`, `${data.size} names`)
                        : kind === "size-bench"
                          ? row.phase === "fact" ? t("事实问答", "Factual recall")
                            : row.phase === "verbatim" ? t("逐字续写", "Verbatim completion") : t("凭据检查", "Credential check")
                        : kind === "ratchet"
                          ? String(data.variant)
                          : String(data.key ?? row.key.split(":").at(-1))}
                    </strong>
                    {row.model ? <small>{row.model}</small> : null}
                  </span>
                  {row.phase && kind !== "size-bench" ? <span className="eval-phase">{row.phase}</span> : null}
                  <span className="eval-result-summary">
                    {kind === "judgment" ? (
                      <span className="eval-answer-summary">
                        {Object.entries(asObject(data.answers))
                          .slice(0, 3)
                          .map(([id, raw]) => {
                            const answer = asObject(raw);
                            return (
                              <span key={id}>
                                {id} ·{" "}
                                {answer.type === "bool"
                                  ? typeof answer.bool === "number" && Number.isFinite(answer.bool)
                                    ? `${number(answer.bool * 100)}%`
                                    : "—"
                                  : String(answer.choice ?? number(answer.score, 3))}
                              </span>
                            );
                          })}
                      </span>
                    ) : kind === "instruction" ? (
                      failed ? (
                        t("未通过", "Failed")
                      ) : (
                        t("通过", "Passed")
                      )
                    ) : kind === "ratchet" ? (
                      String(data.change ?? "")
                    ) : kind === "wm-bench" ? (
                      asObject(data.result).status === "pass" ? t("通过", "Passed")
                        : asObject(data.result).status === "output-limit" ? t("达到输出上限", "Output limit reached")
                          : failed ? t("请求失败", "Request failed") : t("未通过", "Failed")
                    ) : kind === "size-bench" ? (
                      data.status === "correct" ? t("正确", "Correct")
                        : data.status === "refused" ? t("未作答", "Refused")
                          : failed ? t("请求失败", "Request failed") : t("错误答案", "Incorrect")
                    ) : row.phase === "cache" ? (
                      t("冷／热配对", "Cold / warm pair")
                    ) : (
                      `${number(data.ttftMs, 0)} ms`
                    )}
                    <Icon name="chevron-d" extra="eval-chevron" />
                  </span>
                </button>
                <Fold open={open}>
                  {() => (
                  <div className="eval-result-body">
                    {failed ? (
                      <p className="eval-error">
                        {String(data.error ?? data.failure ?? t("请求未成功", "Request failed"))}
                      </p>
                    ) : null}
                    {source ? (
                      <section>
                        <h4>{t("原始样本", "Original input")}</h4>
                        {typeof source.state === "string" ? (
                          <pre>{source.state}</pre>
                        ) : (
                          <LazyJsonPre value={source.state} />
                        )}
                        {source.images?.length ? (
                          <p>
                            {t("图片", "Images")}: {source.images.join(", ")}
                          </p>
                        ) : null}
                      </section>
                    ) : null}
                    {kind === "judgment"
                      ? Object.entries(asObject(data.answers)).map(([id, raw]) => {
                          const answer = asObject(raw);
                          return (
                            <section key={id}>
                              <h4>{id}</h4>
                              <p>
                                {record.spec.kind === "judgment"
                                  ? record.spec.questions[id]?.instructions
                                  : ""}
                              </p>
                              {answer.type === "bool" ? (
                                <Probability value={answer.bool} />
                              ) : (
                                <>
                                  <strong>
                                    {String(answer.choice ?? number(answer.score, 3))}
                                  </strong>
                                  <div className="eval-probabilities">
                                    {Object.entries(asObject(answer.probabilities)).map(
                                      ([label, probability]) => (
                                        <div key={label}>
                                          <span>{label}</span>
                                          <Probability value={probability} />
                                        </div>
                                      ),
                                    )}
                                  </div>
                                  <small>
                                    {t("置信度", "Confidence")} ·{" "}
                                    {typeof answer.confidence === "number" && Number.isFinite(answer.confidence)
                                      ? `${number(answer.confidence * 100)}%`
                                      : "—"}
                                  </small>
                                </>
                              )}
                            </section>
                          );
                        })
                      : null}
                    {kind === "instruction" ? (
                      <div className="eval-fields">
                        <section>
                          <h4>{t("预期结果", "Expected")}</h4>
                          <pre>{String(data.expected ?? "")}</pre>
                        </section>
                        <section>
                          <h4>{t("模型响应", "Response")}</h4>
                          <pre>{String(data.response ?? "")}</pre>
                        </section>
                      </div>
                    ) : null}
                    {row.phase === "cache" ? (
                      <>
                        {data.coldAlreadyWarm ? (
                          <p className="eval-warning">
                            {t(
                              "冷请求已观察到缓存复用，不能作为真正的冷基线。",
                              "The cold request already reused cache and is not a true cold baseline.",
                            )}
                          </p>
                        ) : null}
                        <div className="eval-fields">
                          {["cold", "warm"].map((phase) => {
                            const part = asObject(data[phase]),
                              result = asObject(part.result),
                              usage = asObject(part.usage);
                            return (
                              <section key={phase}>
                                <h4>
                                  {phase === "cold" ? t("冷请求", "Cold") : t("热请求", "Warm")}
                                </h4>
                                <dl className="eval-facts">
                                  <dt>TTFT</dt>
                                  <dd>{number(result.ttftMs)} ms</dd>
                                  <dt>{t("缓存读取", "Cache read")}</dt>
                                  <dd>{number(usage.cacheReadTokens, 0)} tok</dd>
                                  <dt>{t("缓存写入", "Cache write")}</dt>
                                  <dd>{number(usage.cacheWriteTokens, 0)} tok</dd>
                                </dl>
                                <p className="eval-hint">
                                  {Array.isArray(part.observations)
                                    ? part.observations
                                        .map(
                                          (proof) =>
                                            ({
                                              prompt_cache_read_observed: t(
                                                "已观察到提示缓存读取",
                                                "Prompt cache read observed",
                                              ),
                                              prompt_cache_write_observed: t(
                                                "已观察到提示缓存写入",
                                                "Prompt cache write observed",
                                              ),
                                              response_cache_hit_observed: t(
                                                "已观察到响应缓存命中",
                                                "Response cache hit observed",
                                              ),
                                              no_provider_proof: t(
                                                "供应商未提供缓存证据",
                                                "No provider proof",
                                              ),
                                            })[String(proof)] ?? String(proof),
                                        )
                                        .join(" · ")
                                    : t("无缓存证据", "No cache evidence")}
                                </p>
                              </section>
                            );
                          })}
                        </div>
                      </>
                    ) : null}
                    {kind === "ratchet" ? (
                      <>
                        <p>{Array.isArray(data.reasons) ? data.reasons.join(" · ") : ""}</p>
                        <GateEvidence value={data.gate} t={t} />
                        <NativeDetails
                          value={{ train: data.train, heldOut: data.test, gate: data.gate }}
                          t={t}
                        />
                      </>
                    ) : (
                      <NativeDetails value={row.data} t={t} />
                    )}
                  </div>
                  )}
                </Fold>
              </article>
            );
          })}
        </div>
      )}
    </>
  );
}

function GateEvidence({ value, t }: { value: unknown; t: T }) {
  const gate = asObject(value),
    deltas = asObject(gate.deltas);
  return (
    <>
      {Array.isArray(gate.warnings)
        ? gate.warnings.map((warning, index) => (
            <p className="eval-warning" key={index}>
              {String(warning)}
            </p>
          ))
        : null}
      {Object.keys(deltas).length ? (
        <div className="eval-table-wrap">
          <table className="eval-table">
            <thead>
              <tr>
                <th>{t("目标／保护指标", "Target / guardrail")}</th>
                <th>{t("训练变化", "Train delta")}</th>
                <th>{t("留出变化", "Held-out delta")}</th>
                <th>{t("原生判定", "Native verdict")}</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(deltas).map(([metric, raw]) => {
                const delta = asObject(raw),
                  train = asObject(delta.train),
                  test = asObject(delta.test);
                return (
                  <tr key={metric}>
                    <td>{metric}</td>
                    <td>
                      {number(train.mean, 4)} ± {number(train.half, 4)}
                    </td>
                    <td>
                      {number(test.mean, 4)} ± {number(test.half, 4)}
                    </td>
                    <td>{String(test.verdict ?? "—")}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
      {gate.plateau ? (
        <p>
          {t(
            "原生判定已进入停滞，应检查剩余失败原因。",
            "The native gate detected a plateau. Review the remaining failure causes.",
          )}
        </p>
      ) : null}
    </>
  );
}
export function EvaluationComparison({
  before,
  after,
  t,
}: {
  before: EvaluationRecord;
  after: EvaluationRecord;
  t: T;
}) {
  const comparable = evaluationComparable(before, after),
    differences = configDifferences(before, after);
  return (
    <div className="eval-comparison">
      <h3>
        {before.title} <span>→</span> {after.title}
      </h3>
      <p className={comparable ? "eval-hint" : "eval-warning"}>
        {comparable
          ? t(
              "配置一致，可结合样本规模解读指标变化。",
              "Matching configuration. Interpret changes alongside sample size.",
            )
          : t(
              "配置或 Runtime 版本不同，以下数值不构成直接的改善／回退结论。",
              "Configuration or Runtime versions differ. These values do not establish an improvement or regression.",
            )}
      </p>
      {differences.length ? (
        <details open>
          <summary>{t("配置差异", "Configuration differences")}</summary>
          <dl className="eval-config-diff">
            {differences.map((d) => (
              <div key={d.field}>
                <dt>{d.field}</dt>
                <dd>
                  <del>{d.before}</del>
                  <span>{d.after}</span>
                </dd>
              </div>
            ))}
          </dl>
        </details>
      ) : null}
      <div className="eval-table-wrap">
        <table className="eval-table">
          <thead>
            <tr>
              <th>{t("模型／版本", "Model / variant")}</th>
              <th>{t("指标", "Metric")}</th>
              <th>{t("之前", "Before")}</th>
              <th>{t("之后", "After")}</th>
              <th>Δ</th>
            </tr>
          </thead>
          <tbody>
            {after.metrics.flatMap((row) => {
              const previous = before.metrics.find((r) => r.id === row.id);
              return Object.entries(row.metrics)
                .filter(([, value]) => value !== null)
                .map(([key, value]) => (
                  <tr key={`${row.id}:${key}`}>
                    <td>{row.label}</td>
                    <td>{key}</td>
                    <td>{number(previous?.metrics[key], 3)}</td>
                    <td>{number(value, 3)}</td>
                    <td>
                      {typeof previous?.metrics[key] === "number" && value !== null
                        ? number(value - previous.metrics[key]!, 3)
                        : "—"}
                    </td>
                  </tr>
                ));
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
