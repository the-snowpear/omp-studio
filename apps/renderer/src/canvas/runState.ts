import type { CanvasRunState, MediaJob } from "@omp-studio/studio-protocol";

export const activeRun = (state?: string) => state === "submitting" || state === "queued" || state === "running" || state === "waiting";
export const resumable = (run?: CanvasRunState) => !!run?.canResume && !activeRun(run.state);

export function runState(job: MediaJob): CanvasRunState {
  return {
    jobId: job.id,
    startedAt: job.createdAt,
    state: job.state,
    canResume: job.canResume,
    ...(job.error ? { error: job.error } : {}),
    ...(job.cost !== undefined ? { cost: job.cost } : {}),
  };
}
