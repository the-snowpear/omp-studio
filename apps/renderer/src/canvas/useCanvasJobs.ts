import { useEffect, useRef } from "react";
import { canvasRunActive } from "@omp-studio/studio-protocol";
import type { CanvasBuffer } from "./document";
import type { CanvasMedia } from "./useCanvasSession";
import { syncCanvasJobs } from "./jobs";

export function useCanvasJobs(
  buffer: CanvasBuffer,
  media: CanvasMedia | undefined,
  preview: boolean,
  problem: (error: unknown) => void,
) {
  const wake = useRef<() => void>(() => {});
  useEffect(() => {
    if (!media) return;
    const api = media;
    let current = true, busy = false, again = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      clearTimeout(timer);
      if (!current || document.hidden) return;
      if (busy) { again = true; return; }
      busy = true;
      try {
        await syncCanvasJobs(buffer, api, () => current, problem);
      } catch (error) {
        if (current) problem(error);
      } finally {
        busy = false;
        if (current && !document.hidden) {
          timer = setTimeout(poll, again ? 0 : preview ? 250 : 3000);
          again = false;
        }
      }
    }
    wake.current = () => void poll();
    const visible = () => {
      if (document.hidden) clearTimeout(timer);
      else void poll();
    };
    const activeJobs = () => new Set(buffer.get().nodes.flatMap(node =>
      canvasRunActive(node.run?.state) ? [node.run!.jobId] : []));
    let watching = activeJobs();
    const unsubscribe = buffer.subscribe(() => {
      const next = activeJobs();
      const added = [...next].some(id => !watching.has(id));
      watching = next;
      if (added) void poll();
    });
    document.addEventListener("visibilitychange", visible);
    void poll();
    return () => {
      current = false;
      clearTimeout(timer);
      wake.current = () => {};
      unsubscribe();
      document.removeEventListener("visibilitychange", visible);
    };
  }, [buffer, media, preview, problem]);
  return wake;
}
