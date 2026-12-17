import { createMemorySampleGate, RENDERER_COUNTERS, type MemorySample, type MemorySampleGateDecision } from "@omp-studio/studio-protocol";
import { CHROME_PERFORMANCE_CHANNEL } from "./chrome-performance-shared.js";
import type { ChromeMetricsIpcMain, ChromeMetricsSender } from "./chrome-metrics.js";

const allowed = new Set<string>(RENDERER_COUNTERS);
const numeric = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
function parseRendererPerformanceSample(value: unknown): MemorySample | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (raw.role !== "renderer" || Object.keys(raw).some((key) => !["role", "heapUsedBytes", "heapTotalBytes", "counters"].includes(key))) return undefined;
  if (raw.counters === null || typeof raw.counters !== "object" || Array.isArray(raw.counters)) return undefined;
  const counters = Object.entries(raw.counters);
  if (counters.length > RENDERER_COUNTERS.length || counters.some(([key, number]) => !allowed.has(key) || !numeric(number))) return undefined;
  const sample: MemorySample = { role: "renderer", counters: Object.fromEntries(counters) };
  for (const key of ["heapUsedBytes", "heapTotalBytes"] as const) {
    if (raw[key] !== undefined) { if (!numeric(raw[key])) return undefined; sample[key] = raw[key]; }
  }
  if (JSON.stringify(sample).length > 4096) return undefined;
  return sample;
}

let nextInstance = 0;
export function registerChromePerformanceIpc(options: { ipcMain: ChromeMetricsIpcMain;
  isTrustedSender: (sender: ChromeMetricsSender) => boolean; now?: () => number;
  emit: (sample: MemorySample, decision: MemorySampleGateDecision, instance: number) => void }) {
  const now = options.now ?? Date.now;
  const senders = new WeakMap<object, { at: number; instance: number; gate: ReturnType<typeof createMemorySampleGate> }>();
  options.ipcMain.handle(CHROME_PERFORMANCE_CHANNEL, ({ sender }, input) => {
    if (sender.isDestroyed() || !options.isTrustedSender(sender)) return false;
    const previous = senders.get(sender);
    if (previous !== undefined && now() - previous.at < 60_000) return false;
    const sample = parseRendererPerformanceSample(input);
    if (sample === undefined) return false;
    const entry = previous ?? { at: now(), instance: ++nextInstance, gate: createMemorySampleGate({ now }) };
    entry.at = now(); senders.set(sender, entry);
    const decision = entry.gate.observe(sample);
    if (decision.log) { try { options.emit(sample, decision, entry.instance); } catch { /* Best effort local diagnostics. */ } }
    return true;
  });
  return { dispose: () => options.ipcMain.removeHandler(CHROME_PERFORMANCE_CHANNEL) };
}
