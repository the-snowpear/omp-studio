/** Desktop memory counters are KiB. Private resident memory and commit are distinct. */
export interface ProcessMemoryRow {
  readonly kind: string;
  readonly ordinal: number;
  readonly workingSetKb: number;
  readonly peakWorkingSetKb?: number;
  readonly privateWorkingSetKb?: number;
  readonly privateBytesKb?: number;
}

export interface ProcessMemorySample {
  readonly capturedAt: string;
  readonly platform?: string;
  readonly totalWorkingSetKb: number;
  readonly totalPrivateWorkingSetKb?: number;
  readonly totalPrivateBytesKb?: number;
  readonly rows: readonly ProcessMemoryRow[];
}

export type MemoryMetric = "privateWorkingSet" | "workingSet" | "privateBytes";
export const MEMORY_SAMPLE_MS = 5_000;
export const MEMORY_WINDOW_MS = 5 * 60_000;
export const MEMORY_HISTORY_LIMIT = MEMORY_WINDOW_MS / MEMORY_SAMPLE_MS + 1;

const ROW_FIELD = {
  privateWorkingSet: "privateWorkingSetKb",
  workingSet: "workingSetKb",
  privateBytes: "privateBytesKb",
} as const;
const TOTAL_FIELD = {
  privateWorkingSet: "totalPrivateWorkingSetKb",
  workingSet: "totalWorkingSetKb",
  privateBytes: "totalPrivateBytesKb",
} as const;

export function rowMemory(row: ProcessMemoryRow, metric: MemoryMetric): number | undefined {
  return row[ROW_FIELD[metric]];
}

export function totalMemory(sample: ProcessMemorySample, metric: MemoryMetric): number | undefined {
  return sample[TOTAL_FIELD[metric]];
}

export function trimMemoryHistory(history: readonly ProcessMemorySample[], now: number): ProcessMemorySample[] {
  return history.filter(sample => Date.parse(sample.capturedAt) >= now - MEMORY_WINDOW_MS).slice(-MEMORY_HISTORY_LIMIT);
}

export function memoryMetricLabel(metric: MemoryMetric, zh: boolean): string {
  if (metric === "privateWorkingSet") return zh ? "专用工作集" : "Private working set";
  if (metric === "privateBytes") return zh ? "专用提交量" : "Private commit";
  return zh ? "工作集（含共享）" : "Working set (with shared pages)";
}

export function memoryMetricDescription(metric: MemoryMetric, zh: boolean): string {
  if (metric === "privateWorkingSet") return zh
    ? "仅计算各进程独占且驻留在物理内存中的页面。可与任务管理器的专用工作集列对照；比较时需保持相同进程范围。"
    : "Resident pages private to each process. Compare with Task Manager’s private working set column using the same set of processes.";
  if (metric === "privateBytes") return zh
    ? "各进程的专用已提交内存，可能位于 RAM 或分页文件；不是当前物理内存占用。"
    : "Private committed memory, which may reside in RAM or the page file; not current physical memory usage.";
  return zh
    ? "各进程驻留工作集相加，包含共享页面；同一共享页可能被多个进程重复计入，不等于应用独占的物理内存。"
    : "Sum of resident working sets, including shared pages. Shared pages may be counted in multiple processes; this is not the app’s exclusive physical memory usage.";
}
