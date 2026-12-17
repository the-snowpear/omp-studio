import { registerRendererResource } from "../rendererResources";
import { HighlightPool } from "./pool";

export const highlightPool = new HighlightPool({
  cores: typeof navigator === "undefined" ? 1 : navigator.hardwareConcurrency,
  createWorker: () => new Worker(new URL("./highlight.worker.ts", import.meta.url), { type: "module" }),
});
const unregister = registerRendererResource("content", () => {
  const counters = highlightPool.getDiagnostics();
  return { highlightBytes: counters.cacheBytes!, highlightEntries: counters.cacheEntries!, highlightJobs: counters.submitted! };
});
const dispose = () => { unregister(); highlightPool.dispose(); };
if (typeof window !== "undefined") window.addEventListener("pagehide", dispose, { once: true });
import.meta.hot?.dispose(() => { window.removeEventListener("pagehide", dispose); dispose(); });
