// The Renderer passes chart state between upstream functions without inspecting it.
declare const analysisBrand: unique symbol;
declare const planBrand: unique symbol;
declare const chartBrand: unique symbol;

type TableAnalysis = { readonly [analysisBrand]: true };
type ChartPlan = { readonly [planBrand]: true; readonly kind: string };
type ChartSpec = { readonly [chartBrand]: true };

export function analyzeTable(header: readonly string[], rows: readonly (readonly string[])[]): TableAnalysis;
export function planChart(table: TableAnalysis): ChartPlan | undefined;
export function buildChart(table: TableAnalysis, plan: ChartPlan): ChartSpec | undefined;
export function worthCharting(spec: ChartSpec): boolean;
export function renderChartSvg(spec: ChartSpec): string;
