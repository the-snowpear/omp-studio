import { useEffect, useMemo, useRef, useState } from "react";
import type { ModelProviderRecord, ModelRoleRecord } from "@omp-studio/client-contract";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import "./modelFrontier.css";

export type FrontierPoint = { selector: string; name: string; provider: string; price: number; score: number; roles?: string[] };

/** Blended price per million tokens: (3 × input + output) / 4. */
export function blendedPrice(input: number | undefined, output: number | undefined): number | undefined {
  if (input === undefined || output === undefined || !Number.isFinite(input) || !Number.isFinite(output)) return undefined;
  return (3 * input + output) / 4;
}

/** Points that no other model beats on both price (lower) and score (higher), cheapest first. */
export function paretoFrontier(points: readonly FrontierPoint[]): FrontierPoint[] {
  const sorted = [...points].sort((a, b) => a.price - b.price || b.score - a.score);
  const frontier: FrontierPoint[] = [];
  let best = -Infinity;
  for (const point of sorted) if (point.score > best) { frontier.push(point); best = point.score; }
  return frontier;
}

type ChartProps = { providers: readonly ModelProviderRecord[]; roles?: readonly ModelRoleRecord[] | undefined };
export function frontierPoints(providers: readonly ModelProviderRecord[], roles: readonly ModelRoleRecord[] = []): { points: FrontierPoint[]; skipped: Array<{ selector: string; name: string; reason: "score" | "price" }> } {
  const groups = new Map<string, FrontierPoint[]>();
  const assigned = new Map<string, string[]>();
  for (const role of roles) {
    if (role.primary) assigned.set(role.primary, [...(assigned.get(role.primary) ?? []), role.name]);
  }
  const skipped: Array<{ selector: string; name: string; reason: "score" | "price" }> = [];
  for (const provider of providers) {
    if (!provider.enabled) continue;
    for (const model of provider.models) {
      if ((model.kind ?? "chat") !== "chat" || model.status === "disabled") continue;
      const price = model.pricingStatus === "unknown" || model.pricingStatus === "variable" ? undefined
        : model.pricingStatus === "free" || model.pricingStatus === "included" ? blendedPrice(model.cost?.input ?? 0, model.cost?.output ?? 0) : blendedPrice(model.cost?.input, model.cost?.output);
      if (model.intelligenceScore === undefined) { skipped.push({ selector: model.selector, name: model.name, reason: "score" }); continue; }
      if (price === undefined || price <= 0) { skipped.push({ selector: model.selector, name: model.name, reason: "price" }); continue; }
      const key = model.id.split("/").at(-1)!.toLowerCase();
      const routes = groups.get(key) ?? [];
      routes.push({ selector: model.selector, name: model.name, provider: provider.name, price, score: model.intelligenceScore, roles: assigned.get(model.selector) ?? [] });
      groups.set(key, routes);
    }
  }
  // Match the Runtime's modal route price, choosing the lower price on a tie.
  const points = Array.from(groups.values(), routes => {
    const counts = new Map<number, number>();
    for (const route of routes) counts.set(route.price, (counts.get(route.price) ?? 0) + 1);
    const price = [...counts].sort(([a, n], [b, m]) => m - n || a - b)[0]![0];
    const preferred = routes.find(route => route.roles?.length) ?? routes[0]!;
    return { ...preferred, price, roles: routes.flatMap(route => route.roles ?? []), provider: [...new Set(routes.map(route => route.provider))].join(", ") };
  });
  return { points, skipped };
}

/** 1, 2 or 5 times a power of ten, at least `raw`. */
function niceStep(raw: number): number {
  const power = 10 ** Math.floor(Math.log10(Math.max(raw, 1e-9)));
  return [1, 2, 5, 10].map(factor => factor * power).find(step => step >= raw) ?? 10 * power;
}

const W = 640, H = 300, PAD = { l: 44, r: 16, t: 14, b: 34 };

/**
 * Price against intelligence for the configured models. The x axis is the
 * blended price on a log scale, the y axis the Runtime's intelligence score;
 * the line joins the models nothing else beats on both.
 */
export function ModelFrontierChart({ providers, roles, highlight, onPick }: ChartProps & { highlight?: string; onPick?: (selector: string) => void }) {
  const { t, resolvedLanguage } = useI18n();
  const { points, skipped } = useMemo(() => frontierPoints(providers, roles), [providers, roles]);
  const frontier = useMemo(() => paretoFrontier(points), [points]);
  const onFrontier = useMemo(() => new Set(frontier.map(point => point.selector)), [frontier]);
  const [hover, setHover] = useState<string>();
  if (!points.length) return <div className="mf-empty muted small">{t("r195.frontier.empty")}</div>;
  const floor = Number.MIN_VALUE;
  const xs = points.map(point => Math.max(floor, point.price));
  const minX = Math.log10(Math.min(...xs)) - 0.15, maxX = Math.log10(Math.max(...xs)) + 0.15;
  const ys = points.map(point => point.score);
  const stepY = niceStep((Math.max(...ys) - Math.min(...ys) + 4) / 4);
  const minY = Math.floor((Math.min(...ys) - 2) / stepY) * stepY, maxY = Math.ceil((Math.max(...ys) + 2) / stepY) * stepY;
  const sx = (price: number) => PAD.l + ((Math.log10(Math.max(floor, price)) - minX) / Math.max(0.001, maxX - minX)) * (W - PAD.l - PAD.r);
  const sy = (score: number) => PAD.t + (1 - (score - minY) / Math.max(1, maxY - minY)) * (H - PAD.t - PAD.b);
  const ticksX: number[] = [];
  for (let e = Math.ceil(minX); e <= Math.floor(maxX); e++) ticksX.push(10 ** e);
  const ticksY = Array.from({ length: Math.round((maxY - minY) / stepY) + 1 }, (_, index) => minY + stepY * index);
  const money = (value: number) => `$${value < 1 ? value.toFixed(2) : value.toLocaleString(resolvedLanguage === "zh" ? "zh-CN" : "en-US", { maximumFractionDigits: 1 })}`;
  const hovered = points.find(point => point.selector === (hover ?? highlight));
  return <figure className="mf">
    <svg viewBox={`0 0 ${W} ${H}`} className="mf-svg" role="img" aria-label={t("r195.frontier.aria", { count: points.length, frontier: frontier.length })}>
      {ticksY.map(value => <g key={`y${value}`}><line className="mf-grid" x1={PAD.l} x2={W - PAD.r} y1={sy(value)} y2={sy(value)} /><text className="mf-tick" x={PAD.l - 6} y={sy(value) + 3} textAnchor="end">{value}</text></g>)}
      {ticksX.map(value => <g key={`x${value}`}><line className="mf-grid" y1={PAD.t} y2={H - PAD.b} x1={sx(value)} x2={sx(value)} /><text className="mf-tick" x={sx(value)} y={H - PAD.b + 14} textAnchor="middle">{money(value)}</text></g>)}
      <text className="mf-axis" x={(W + PAD.l) / 2} y={H - 4} textAnchor="middle">{t("r195.frontier.xAxis")}</text>
      <text className="mf-axis" x={12} y={(H - PAD.b) / 2} textAnchor="middle" transform={`rotate(-90 12 ${(H - PAD.b) / 2})`}>{t("r195.frontier.yAxis")}</text>
      {frontier.length > 1 ? <polyline className="mf-line" points={frontier.map(point => `${sx(point.price)},${sy(point.score)}`).join(" ")} /> : null}
      {points.map(point => {
        const active = point.selector === (hover ?? highlight);
        return <g key={point.selector} className={`mf-point${point.roles?.length ? " assigned" : ""}${onFrontier.has(point.selector) ? " frontier" : ""}${active ? " active" : ""}`}
          tabIndex={0} role="button" aria-label={`${point.name} · ${money(point.price)} · ${point.score}`}
          onMouseEnter={() => setHover(point.selector)} onMouseLeave={() => setHover(undefined)} onFocus={() => setHover(point.selector)} onBlur={() => setHover(undefined)}
          onClick={() => onPick?.(point.selector)} onKeyDown={event => { if (event.key === "Enter") onPick?.(point.selector); }}>
          <circle cx={sx(point.price)} cy={sy(point.score)} r={active ? 6 : 4.5} />
          {onFrontier.has(point.selector) || active ? <text className="mf-label" x={sx(point.price) > W * 0.7 ? sx(point.price) - 8 : sx(point.price) + 8} y={sy(point.score) - 8} textAnchor={sx(point.price) > W * 0.7 ? "end" : "start"}>{point.name}</text> : null}
        </g>;
      })}
    </svg>
    <figcaption className="mf-caption">
      {hovered ? <span className="mf-detail"><strong>{hovered.name}</strong>{hovered.roles?.length ? <span className="chip purple xs">{hovered.roles.join(" · ")}</span> : null}<span className="muted">{hovered.provider}</span><span>{t("r195.frontier.price", { price: money(hovered.price) })}</span><span>{t("r195.frontier.score", { score: hovered.score })}</span>{onFrontier.has(hovered.selector) ? <span className="r195-pill green">{t("r195.frontier.onLine")}</span> : null}</span>
        : <span className="muted">{points.some(point => point.roles?.length) ? <span className="chip purple xs">{resolvedLanguage === "zh" ? "已分配" : "Assigned"}</span> : null} {t("r195.frontier.hint")}</span>}
      {skipped.length ? <details className="mf-skipped"><summary>{t("r195.frontier.skipped", { count: skipped.length })}</summary>
        <ul>{skipped.map(item => <li key={item.selector}><span className="mono">{item.name}</span><span className="muted">{item.reason === "score" ? t("r195.frontier.noScore") : t("r195.frontier.noPrice")}</span></li>)}</ul>
      </details> : null}
    </figcaption>
  </figure>;
}

/** Folded section for the providers tab; the chart renders only while open. */
export function ModelFrontierSection({ providers, roles, initiallyOpen = false }: ChartProps & { initiallyOpen?: boolean }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(initiallyOpen);
  const section = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (initiallyOpen) {
      setOpen(true);
      section.current?.scrollIntoView({ block: "center" });
    }
  }, [initiallyOpen]);
  return <details ref={section} id="model-frontier" className="model-native-fold mp-sec mf-sec" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary data-marker="none"><h3>{t("r195.frontier.title")}</h3><Icon name="chevron-r" extra="sm" /></summary>
    {open ? <div className="model-native-fold-body"><p className="sec-desc">{t("r195.frontier.desc")}</p><ModelFrontierChart providers={providers} roles={roles} /></div> : null}
  </details>;
}
