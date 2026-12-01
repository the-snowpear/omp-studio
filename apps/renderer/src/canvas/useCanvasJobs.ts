import { useEffect, useRef } from "react";
import type { CanvasNode, CanvasRunBinding, MediaDetail, MediaJob } from "@omp-studio/studio-protocol";
import { defaultWidth, type CanvasBuffer } from "./document";
import type { CanvasMedia } from "./useCanvasSession";
import { activeRun, resumable, runState } from "./runState";
export { activeRun, resumable, runState } from "./runState";
function results(detail: MediaDetail, parent: CanvasNode) {
  const nodes: CanvasNode[] = [];
  const collected = new Set(parent.run?.collected ?? []);
  const add = (key: string, item: Pick<CanvasNode, "kind" | "artifactId" | "name" | "mimeType" | "text" | "textTruncated">) => {
    if (collected.has(key)) return;
    collected.add(key);
    // Results line up to the generator's right, clear of it and of each other.
    nodes.push({
      ...item,
      id: key,
      x: parent.x + (parent.w ?? defaultWidth(parent.kind)) + 96,
      y: parent.y + nodes.length * 300,
    });
  };
  if (detail.text !== undefined) {
    // Keep model explanations as well as transcripts. Bounded excerpts retain a full-result link.
    const transcript = detail.outputs.find((o) => o.kind === "transcript");
    for (let offset = 0; offset < Math.max(1, detail.text.length); offset += 20000)
      add(`text:${detail.job.id}:${offset}`, {
        kind: "text",
        text: detail.text.slice(offset, offset + 20000),
        ...(detail.textTruncated ? { textTruncated: true } : {}),
        ...(transcript ? { artifactId: transcript.artifactId, name: transcript.name, mimeType: transcript.mimeType } : {}),
      });
  }
  for (const { kind, artifactId, name, mimeType } of detail.outputs)
    if (kind !== "transcript") add(`asset:${artifactId}`, { kind, artifactId, name, mimeType });
  return { nodes, collected: [...collected] };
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
    const run = { ...node.run, ...runState(job) };
    if (JSON.stringify(node.run) !== JSON.stringify(run)) buffer.patch(nodeId, { run }, false);
    return;
  }
  const detail = await media.read(job.id);
  if (!current()) return;
  buffer.edit((doc) => {
    const parent = doc.nodes.find((n) => n.id === nodeId && n.run?.jobId === job.id);
    if (!parent) return doc;
    // Older completed canvases already saved their results before this field existed.
    const legacyComplete = parent.run?.state === "completed" && parent.run.collected === undefined;
    const result = results(detail, parent);
    if (legacyComplete) result.nodes = [];
    const added = result.nodes.filter(item => !doc.nodes.some(existing => existing.id === item.id));
    const run = { ...runState(detail.job), collected: result.collected };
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
      again = false;
    let timer: ReturnType<typeof setTimeout>;
    const finished = new Set<string>();
    function attach(bindings: CanvasRunBinding[]) {
      buffer.edit(doc => {
        let changed = false;
        const nodes = [...doc.nodes];
        for (const { node, run } of bindings) {
          const index = nodes.findIndex(item => item.id === node.id);
          if (index < 0) { nodes.push({ ...node, run }); changed = true; }
          else if (nodes[index]!.run?.jobId !== run.jobId ||
            (nodes[index]!.run?.state === "submitting" && run.state !== "submitting")) {
            nodes[index] = { ...nodes[index]!, run };
            changed = true;
          }
        }
        return changed ? { ...doc, nodes } : doc;
      }, false);
    }
    async function poll() {
      clearTimeout(timer);
      if (!current || document.hidden) return;
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      let tracked = buffer.get().nodes.flatMap((n) => (n.run ? [{ id: n.id, run: n.run }] : []));
      try {
        let bindings = await media!.runs();
        if (!current) return;
        attach(bindings);
        const jobs = await media!.list();
        if (jobs.some(job => !buffer.get().nodes.some(node => node.run?.jobId === job.id))) {
          // A start can be accepted between the two reads. Attach its real owner
          // before recovering legacy orphans, even if the start receipt is late.
          bindings = await media!.runs();
          if (!current) return;
          attach(bindings);
        }
        // Adopt retained jobs from an older canvas or a previously lost receipt.
        // Their session belongs exclusively to this project; no new provider call is made.
        for (const job of jobs) {
          if (!current) return;
          if (buffer.get().nodes.some(node => node.run?.jobId === job.id)) continue;
          const detail = await media!.read(job.id);
          if (!current) return;
          const { type, model, ...params } = detail.request;
          buffer.edit(doc => doc.nodes.some(node => node.run?.jobId === job.id) ? doc : {
            ...doc, nodes: [...doc.nodes, { id: `job:${job.id}`, kind: type === "transcription" ? "gen.transcribe" : `gen.${type}`,
              x: 0, y: doc.nodes.length * 32, ...(model ? { model } : {}), params,
              run: { ...runState(job), state: activeRun(job.state) ? job.state : "queued", collected: [] } }],
          }, false);
        }
        tracked = buffer.get().nodes.flatMap(n => n.run ? [{ id: n.id, run: n.run }] : []);
        for (const { id, run } of tracked) {
          if (!current) return;
          if (finished.has(run.jobId)) continue;
          if (buffer.isHeld(id)) continue;
          const job = jobs.find((j) => j.id === run.jobId);
          if (buffer.get().nodes.find((n) => n.id === id)?.run?.jobId !== run.jobId) continue;
          if (!job) {
            if (run.state === "submitting") continue;
            if (!activeRun(run.state) && !resumable(run) && bindings.some(binding => binding.run.jobId === run.jobId)) {
              await buffer.flush();
              await media!.close(run.jobId);
              finished.add(run.jobId);
              continue;
            }
            if (activeRun(run.state) || resumable(run))
              await buffer.refreshRun(id, run.jobId);
            // Another view may have saved and closed this job. Read those results
            // before treating it as missing or offering another paid generation.
            const latest = buffer.get().nodes.find(node => node.id === id)?.run;
            if (latest?.jobId === run.jobId && (activeRun(latest.state) || resumable(latest)))
              buffer.patch(id, { run: { ...latest, state: "lost", canResume: false } }, false);
            if (bindings.some(binding => binding.run.jobId === run.jobId)) {
              await buffer.flush();
              await media!.close(run.jobId);
            }
            continue;
          }
          try {
            await reconcileJob(buffer, media!, id, job, () => current);
            if (!activeRun(job.state) && !job.canResume) finished.add(job.id);
          } catch (e) {
            if (current) {
              problem(e);
            }
          }
        }
      } catch (e) {
        if (current) {
          problem(e);
        }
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
