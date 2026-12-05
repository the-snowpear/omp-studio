/**
 * Desktop-chrome 进程内存指标 IPC 契约。
 *
 * Shared by Main and the sandboxed preload（无 Electron Main API）。
 * 这不是 Host / Studio Bridge 面：Renderer 只请求一次采样，Main 把
 * `app.getAppMetrics()` 投影成「进程类型 + 工作集」，**永不回传 pid 与可执行路径**
 * （沿用「路径/PID 永不到 Renderer」的既有约束）。
 *
 * 存在的理由：这个应用曾经在长对话里涨到 3GB 都没人拦，因为全仓一处内存埋点都没有，
 * 排查时连「是渲染进程、主进程还是 runtime 子进程」都答不出来。
 */

export const CHROME_METRICS_CHANNELS = {
  sample: "omp-studio:desktop:chrome-metrics-sample",
} as const;

/** `app.getAppMetrics()` 里 `type` 的取值，外加一个兜底。 */
export const PROCESS_KINDS = [
  "Browser",
  "Tab",
  "Utility",
  "Zygote",
  "Sandbox helper",
  "GPU",
  "Pepper Plugin",
  "Pepper Plugin Broker",
  "Unknown",
] as const;

export type ProcessKind = (typeof PROCESS_KINDS)[number];

export interface ProcessMemoryRow {
  /** 进程类型；同类型可能有多个（多个渲染进程 / 多个 utility）。 */
  readonly kind: ProcessKind;
  /** 同类型内的序号，从 1 开始。用来在 UI 上区分而不暴露 pid。 */
  readonly ordinal: number;
  /** 含共享页的驻留工作集，单位 KiB；跨进程求和不去重共享页。 */
  readonly workingSetKb: number;
  readonly peakWorkingSetKb?: number;
  /** Windows 专用驻留工作集，可与任务管理器的专用工作集列对照。 */
  readonly privateWorkingSetKb?: number;
  /** 专用提交量，不等于专用驻留工作集。 */
  readonly privateBytesKb?: number;
}

export interface ProcessMemorySample {
  readonly capturedAt: string;
  readonly platform?: string;
  readonly rows: readonly ProcessMemoryRow[];
  /** 仅 Electron 进程的工作集之和，含重复计入的共享页。 */
  readonly totalWorkingSetKb: number;
  /** 只有所有进程均采集成功才提供合计，避免把部分结果当成总数。 */
  readonly totalPrivateWorkingSetKb?: number;
  readonly totalPrivateBytesKb?: number;
}

const KINDS: ReadonlySet<string> = new Set(PROCESS_KINDS);

export function isProcessKind(value: unknown): value is ProcessKind {
  return typeof value === "string" && KINDS.has(value);
}

/** 采样请求没有入参；任何非空载荷都拒绝，和其余 chrome 面一致。 */
export function parseChromeMetricsPayload(value: unknown): boolean {
  if (value === undefined) return true;
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.keys(value).length === 0;
}

/**
 * 把 Electron 的 `AppMetrics[]` 投影成可以交给 Renderer 的行。
 *
 * 只取 `type` 与 `memory`：`pid`、`name`、`serviceName`、`integrityLevel` 都不外传。
 * 按工作集降序，方便一眼看出是谁在涨。
 */
export interface AppProcessMetric {
  readonly pid?: number;
  readonly type?: unknown;
  readonly memory?: { readonly workingSetSize?: number; readonly peakWorkingSetSize?: number; readonly privateBytes?: number };
}

export function projectProcessMemory(
  metrics: readonly AppProcessMetric[],
  capturedAt: string,
  options: { platform?: string; privateWorkingSets?: ReadonlyMap<number, number> } = {},
): ProcessMemorySample {
  const counts = new Map<ProcessKind, number>();
  const rows: ProcessMemoryRow[] = [];
  let totalWorkingSetKb = 0;
  for (const entry of metrics) {
    const kind = isProcessKind(entry.type) ? entry.type : "Unknown";
    const workingSetKb = typeof entry.memory?.workingSetSize === "number" && entry.memory.workingSetSize >= 0
      ? Math.round(entry.memory.workingSetSize)
      : 0;
    const peak = entry.memory?.peakWorkingSetSize;
    const privateWorkingSetKb = entry.pid === undefined ? undefined : options.privateWorkingSets?.get(entry.pid);
    const privateBytesKb = entry.memory?.privateBytes;
    const ordinal = (counts.get(kind) ?? 0) + 1;
    counts.set(kind, ordinal);
    totalWorkingSetKb += workingSetKb;
    rows.push({
      kind,
      ordinal,
      workingSetKb,
      ...(typeof peak === "number" && peak > 0 ? { peakWorkingSetKb: Math.round(peak) } : {}),
      ...(privateWorkingSetKb === undefined ? {} : { privateWorkingSetKb }),
      ...(privateBytesKb === undefined ? {} : { privateBytesKb: Math.round(privateBytesKb) }),
    });
  }
  rows.sort((left, right) => right.workingSetKb - left.workingSetKb);
  const total = (key: "privateWorkingSetKb" | "privateBytesKb") =>
    rows.length > 0 && rows.every(row => row[key] !== undefined)
      ? rows.reduce((sum, row) => sum + row[key]!, 0)
      : undefined;
  const totalPrivateWorkingSetKb = total("privateWorkingSetKb");
  const totalPrivateBytesKb = total("privateBytesKb");
  return {
    capturedAt, rows, totalWorkingSetKb,
    ...(options.platform === undefined ? {} : { platform: options.platform }),
    ...(totalPrivateWorkingSetKb === undefined ? {} : { totalPrivateWorkingSetKb }),
    ...(totalPrivateBytesKb === undefined ? {} : { totalPrivateBytesKb }),
  };
}
