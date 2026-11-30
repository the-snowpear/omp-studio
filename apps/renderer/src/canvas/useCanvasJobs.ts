import { useEffect, useRef } from "react";
import type { CanvasNode, MediaDetail, MediaJob } from "@omp-studio/studio-protocol";
import { defaultWidth, type CanvasBuffer } from "./document";
import type { CanvasMedia } from "./useCanvasSession";
import { activeRun, resumable, runState } from "./runState";
export { activeRun, resumable, runState } from "./runState";
function results(detail: MediaDetail, parent: CanvasNode) {
  const nodes: CanvasNode[] = [];
  const add = (item: Pick<CanvasNode, "kind" | "artifactId" | "name" | "mimeType" | "text" | "textTruncated">) => {
    // Results line up to the generator's right, clear of it and of each other.
    nodes.push({
      ...item,
      id: crypto.randomUUID(),
      x: parent.x + (parent.w ?? defaultWidth(parent.kind)) + 96,
      y: parent.y + nodes.length * 300,
    });
  };
  if (detail.text !== undefined) {
    // Keep model explanations as well as transcripts. Bounded excerpts retain a full-result link.
    const transcript = detail.outputs.find((o) => o.kind === "transcript");
    for (let offset = 0; offset < Math.max(1, detail.text.length); offset += 20000)
      add({
        kind: "text",
        text: detail.text.slice(offset, offset + 20000),
        ...(detail.textTruncated ? { textTruncated: true } : {}),
        ...(transcript ? { artifactId: transcript.artifactId, name: transcript.name, mimeType: transcript.mimeType } : {}),
      });
  }
  for (const { kind, artifactId, name, mimeType } of detail.outputs)
    if (kind !== "transcript") add({ kind, artifactId, name, mimeType });
  return nodes;
}
export async function reconcileJob(
  buffer: CanvasBuffer,
  media: Pick<CanvasMedia, "read" | "close">,
  nodeId: string,
  job: MediaJob,
  current: () => boolean,
) {
  const node = buffer.get().nodes.find((n) => n.id === nodeId);
  if (!node || node.run?.jobId !== job.id) return;
  if (activeRun(job.state)) {
    const run = runState(job);
    if (JSON.stringify(node.run) !== JSON.stringify(run)) buffer.patch(nodeId, { run }, false);
    return;
  }
  const detail = await media.read(job.id);
  if (!current()) return;
  buffer.edit((doc) => {
    const parent = doc.nodes.find((n) => n.id === nodeId && n.run?.jobId === job.id);
    if (!parent) return doc;
    const run = runState(detail.job);
    // A previous visit may have saved the results and disconnected before close.
    const added = run.state === "completed" && parent.run?.state !== "completed" ? results(detail, parent) : [];
    if (!added.length && JSON.stringify(parent.run) === JSON.stringify(run)) return doc;
    return {
      ...doc,
      nodes: [...doc.nodes.map((n) => (n === parent ? { ...n, run } : n)), ...added],
      edges: [
        ...doc.edges,
        ...added.map((n) => ({
          id: crypto.randomUUID(),
          source: nodeId,
          target: n.id,
          targetPort: "result" as const,
        })),
      ],
    };
  }, false);
  await buffer.flush();
  if (
    !resumable(runState(detail.job)) &&
    current() &&
    buffer
      .get()
      .nodes.some((n) => n.id === nodeId && n.run?.jobId === job.id && n.run.state === detail.job.state)
  )
    await media.close(job.id);
}

export function useCanvasJobs(
  buffer: CanvasBuffer,
  media: CanvasMedia | undefined,
  preview: boolean,
  problem: (e: unknown) => void,
) {
  const wake = useRef<() => void>(() => {});
  useEffect(() => {
    if (!media) return;
    let current = true,
      busy = false,
      again = false,
      retry = false,
      opened = false;
    let timer: ReturnType<typeof setTimeout>;
    const finished = new Set<string>();
    async function poll() {
      clearTimeout(timer);
      if (!current || document.hidden) return;
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      retry = false;
      const tracked = buffer.get().nodes.flatMap((n) => (n.run ? [{ id: n.id, run: n.run }] : []));
      try {
        const jobs = await media!.list();
        opened = true;
        for (const { id, run } of tracked) {
          if (!current) return;
          if (finished.has(run.jobId)) continue;
          const job = jobs.find((j) => j.id === run.jobId);
          if (buffer.get().nodes.find((n) => n.id === id)?.run?.jobId !== run.jobId) continue;
          if (!job) {
            if (activeRun(run.state) || resumable(run))
              buffer.patch(id, { run: { ...run, state: "lost", canResume: false } }, false);
            continue;
          }
          try {
            await reconcileJob(buffer, media!, id, job, () => current);
            if (!activeRun(job.state) && !job.canResume) finished.add(job.id);
          } catch (e) {
            if (current) {
              retry = true;
              problem(e);
            }
          }
        }
      } catch (e) {
        if (current) {
          retry = tracked.some((n) => activeRun(n.run.state));
          problem(e);
        }
      } finally {
        busy = false;
        if (
          current &&
          !document.hidden &&
          (again || retry || buffer.get().nodes.some((n) => activeRun(n.run?.state)))
        ) {
          timer = setTimeout(poll, again ? 0 : preview ? 250 : 3000);
          again = false;
        }
      }
    }
    wake.current = () => void poll();
    const visible = () => {
      if (document.hidden) clearTimeout(timer);
      else if (!opened || retry || buffer.get().nodes.some((n) => activeRun(n.run?.state))) void poll();
    };
    const activeJobs = () => new Set(buffer.get().nodes.flatMap((n) => activeRun(n.run?.state) ? [n.run!.jobId] : []));
    let watching = activeJobs();
    const unsubscribe = buffer.subscribe(() => {
      const next = activeJobs();
      const added = [...next].some((id) => !watching.has(id));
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
