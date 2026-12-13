import type { ShellProgramStep } from "@omp-studio/studio-protocol";

/** `git status → rg → sed ×3`: repeated adjacent programs collapse with a count. */
export function summarizeChain(chain: readonly ShellProgramStep[], limit = 5, separator = " → "): string {
  const runs: Array<{ program: string; count: number }> = [];
  for (const step of chain) {
    const last = runs[runs.length - 1];
    if (last && last.program === step.program) last.count++;
    else runs.push({ program: step.program, count: 1 });
  }
  const shown = runs.slice(0, limit).map(run => run.count > 1 ? `${run.program} ×${run.count}` : run.program);
  if (runs.length > limit) shown.push(`+${runs.length - limit}`);
  return shown.join(separator);
}
