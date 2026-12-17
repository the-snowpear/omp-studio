import { createCounterRegistry, createDiagnosticsSampler, createMemorySampleGate, RENDERER_COUNTERS, selectCounters, type MemorySample } from "@omp-studio/studio-protocol";
import { collectRendererResources } from "./rendererResources";
import { highlightPool } from "./highlight/service";
import { mermaidQueue } from "./conversation/LazyMermaid";

type Reporter = { reportPerformanceSample?: (sample: MemorySample) => Promise<boolean> };
export function createRendererPerformanceReporter(chrome: Reporter | undefined, memory = () =>
  (performance as Performance & { memory?: { usedJSHeapSize: number; totalJSHeapSize: number } }).memory): () => void {
  if (chrome?.reportPerformanceSample === undefined) return () => {};
  const registry = createCounterRegistry();
  const frames = { long: 0, maxMs: 0, interactions: 0, maxInputMs: 0 };
  const observer = typeof PerformanceObserver === "undefined" ? undefined : new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      if (entry.entryType === "event") {
        frames.interactions++;
        frames.maxInputMs = Math.max(frames.maxInputMs, entry.duration);
      } else {
        frames.long++;
        frames.maxMs = Math.max(frames.maxMs, entry.duration);
      }
    }
  });
  if (observer) {
    const supported = PerformanceObserver.supportedEntryTypes;
    if (supported.includes("long-animation-frame")) observer.observe({ type: "long-animation-frame" });
    if (supported.includes("event")) observer.observe({ type: "event", durationThreshold: 16 } as PerformanceObserverInit);
  }
  const unregister = [registry.register("frames", () => frames), registry.register("conversation", collectRendererResources),
    registry.register("highlight", () => highlightPool.getDiagnostics()), registry.register("mermaid", () => mermaidQueue.getDiagnostics())];
  const sampler = createDiagnosticsSampler({
    gate: createMemorySampleGate({ now: Date.now }),
    sample: () => {
      const heap = memory();
      const counters = selectCounters(registry.collect(), RENDERER_COUNTERS);
      return { role: "renderer", ...(heap === undefined ? {} : { heapUsedBytes: heap.usedJSHeapSize, heapTotalBytes: heap.totalJSHeapSize }), counters };
    },
    emit: (sample) => { void chrome.reportPerformanceSample!(sample).catch(() => {}); },
    setInterval: (callback, ms) => setInterval(callback, ms), clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
  });
  void sampler.tick().finally(() => sampler.start());
  return () => { observer?.disconnect(); sampler.dispose(); for (const off of unregister) off(); };
}
