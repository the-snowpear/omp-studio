import {
  canvasRunActive,
  canvasRunFromJob,
  canvasRunResumable,
  mergeCanvasRuns,
  type CanvasNode,
  type MediaDetail,
  type MediaJob,
} from "@omp-studio/studio-protocol";
import { defaultWidth, type CanvasBuffer } from "./document";
import type { CanvasMedia } from "./useCanvasSession";

function results(detail: MediaDetail, parent: CanvasNode) {
  const nodes: CanvasNode[] = [];
  const collected = new Set(parent.run?.collected ?? []);
  // Completed documents predating collection IDs already contain their results.
  const legacyComplete = parent.run?.state === "completed" && parent.run.collected === undefined;
  let slot = 0;
  const add = (key: string, item: Pick<CanvasNode, "kind" | "artifactId" | "name" | "mimeType" | "text" | "textTruncated">) => {
    const y = parent.y + slot++ * 300;
    if (collected.has(key)) return;
    collected.add(key);
    if (!legacyComplete) nodes.push({
      ...item,
      id: key,
      x: parent.x + (parent.w ?? defaultWidth(parent.kind)) + 96,
      y,
    });
  };
  if (detail.text !== undefined) {
    // Keep explanations and transcripts; excerpts link to the complete artifact.
    const transcript = detail.outputs.find(output => output.kind === "transcript");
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
  const node = buffer.get().nodes.find(node => node.id === nodeId);
  if (node?.run?.jobId !== job.id) return;
  if (canvasRunActive(job.state)) {
    const run = canvasRunFromJob(job, node.run.collected);
    if (JSON.stringify(node.run) !== JSON.stringify(run)) buffer.patch(nodeId, { run }, false);
    return;
  }
  const detail = await media.read(job.id);
  if (!current()) return;
  buffer.edit(doc => {
    const parent = doc.nodes.find(node => node.id === nodeId && node.run?.jobId === job.id);
    if (!parent) return doc;
    const result = results(detail, parent);
    const existing = new Set(doc.nodes.map(node => node.id));
    const added = result.nodes.filter(node => !existing.has(node.id));
    const run = canvasRunFromJob(detail.job, result.collected);
    if (!added.length && JSON.stringify(parent.run) === JSON.stringify(run)) return doc;
    return {
      ...doc,
      nodes: [...doc.nodes.map(node => node === parent ? { ...node, run } : node), ...added],
      edges: [...doc.edges, ...added.map(node => ({
        id: crypto.randomUUID(), source: nodeId, target: node.id, targetPort: "result" as const,
      }))],
    };
  }, false);
  await buffer.flush();
  const saved = buffer.get().nodes.find(node => node.id === nodeId)?.run;
  if (!canvasRunActive(detail.job.state) && !detail.job.canResume && current() &&
    saved?.jobId === job.id && saved.state === detail.job.state)
    await media.close(job.id);
}

/** Recover the durable owner first, then adopt jobs from canvases predating reservations. */
async function recoverJobs(buffer: CanvasBuffer, media: CanvasMedia, current: () => boolean) {
  let bindings = await media.runs();
  if (!current()) return;
  buffer.edit(doc => mergeCanvasRuns(doc, bindings), false);
  const jobs = await media.list();
  if (!current()) return;
  const owns = (job: MediaJob) => buffer.get().nodes.some(node => node.run?.jobId === job.id);
  if (jobs.some(job => !owns(job))) {
    // A submission can finish between the two reads; give it its original owner.
    bindings = await media.runs();
    if (!current()) return;
    buffer.edit(doc => mergeCanvasRuns(doc, bindings), false);
  }
  for (const job of jobs) {
    if (owns(job)) continue;
    const detail = await media.read(job.id);
    if (!current()) return;
    const { type, model, ...params } = detail.request;
    buffer.edit(doc => owns(job) ? doc : {
      ...doc,
      nodes: [...doc.nodes, {
        id: `job:${job.id}`,
        kind: type === "transcription" ? "gen.transcribe" : `gen.${type}`,
        x: 0, y: doc.nodes.length * 32,
        ...(model ? { model } : {}), params,
        run: canvasRunFromJob(job, []),
      }],
    }, false);
  }
  return { jobs, bindings };
}

async function reconcileMissingJob(
  buffer: CanvasBuffer,
  media: CanvasMedia,
  node: CanvasNode,
  reserved: boolean,
  current: () => boolean,
) {
  const run = node.run!;
  if (run.state === "submitting") return;
  if (canvasRunActive(run.state) || canvasRunResumable(run)) {
    // Another view may have saved and closed this job. Recover its results
    // before marking it lost and allowing another paid generation.
    await buffer.refreshRun(node.id, run.jobId);
    if (!current()) return;
    const latest = buffer.get().nodes.find(item => item.id === node.id)?.run;
    if (latest?.jobId !== run.jobId) return;
    if (canvasRunActive(latest.state) || canvasRunResumable(latest))
      buffer.patch(node.id, { run: { ...latest, state: "lost", canResume: false } }, false);
  }
  if (reserved) {
    await buffer.flush();
    if (current()) await media.close(run.jobId);
  }
}

/** One polling pass; the hook owns scheduling and cancellation. */
export async function syncCanvasJobs(
  buffer: CanvasBuffer,
  media: CanvasMedia,
  current: () => boolean,
  problem: (error: unknown) => void,
) {
  const recovered = await recoverJobs(buffer, media, current);
  if (!recovered) return;
  const jobs = new Map(recovered.jobs.map(job => [job.id, job]));
  const reservations = new Set(recovered.bindings.map(binding => binding.run.jobId));
  for (const node of buffer.get().nodes) {
    if (!current()) return;
    const run = node.run;
    if (!run || buffer.isHeld(node.id)) continue;
    if (buffer.get().nodes.find(item => item.id === node.id)?.run?.jobId !== run.jobId) continue;
    const job = jobs.get(run.jobId);
    try {
      if (job) {
        await reconcileJob(buffer, media, node.id, job, current);
      } else {
        await reconcileMissingJob(buffer, media, node, reservations.has(run.jobId), current);
      }
    } catch (error) {
      if (current()) problem(error);
    }
  }
}
