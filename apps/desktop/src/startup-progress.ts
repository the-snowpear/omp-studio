import type { InstallProgress } from "@omp-studio/runtime-installer";
import type { ReportStartup, StartupSnapshot } from "./startup-progress-shared.js";

export function installReporter(report: ReportStartup): InstallProgress {
  return (stage, bytes, total) => report(stage, undefined, bytes, total);
}

/** Process lifetime, independent of window loads and the deferred Host transport. */
export function createStartupProgress(publish: (snapshot: StartupSnapshot) => void) {
  const startedAt = Date.now();
  let snapshot: StartupSnapshot = { revision: 0, startedAt, mode: "normal", stage: "host", history: [] };
  const report: ReportStartup = (stage, mode = snapshot.mode, bytes, total) => {
    const previous = snapshot;
    const measured = bytes !== undefined && total !== undefined && total > 0;
    if (stage === previous.stage && mode === previous.mode && (measured
      ? bytes === previous.bytes && total === previous.total : previous.bytes === undefined)) return;
    snapshot = {
      revision: previous.revision + 1, startedAt, stage, mode,
      history: previous.stage === stage ? previous.history : [...previous.history.slice(-15), previous.stage],
      ...(measured ? { bytes, total } : {}),
    };
    publish(snapshot);
  };
  return { current: () => snapshot, report };
}
