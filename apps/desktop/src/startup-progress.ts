import type { InstallProgress } from "@omp-studio/runtime-installer";
import type { ReportStartup, StartupSnapshot, StartupStage } from "./startup-progress-shared.js";

const HISTORY_LIMIT = 16;

export function installReporter(report: ReportStartup): InstallProgress {
  return (stage, bytes, total) => report(stage, undefined, bytes, total);
}

export function verificationReporter(report: ReportStartup, stage: StartupStage) {
  return (bytes: number, total: number) => total ? report(stage, undefined, bytes, total) : report(stage);
}

/** Process lifetime, independent of window loads and the deferred Host transport. */
export function createStartupProgress(publish: (snapshot: StartupSnapshot) => void) {
  const startedAt = Date.now();
  let snapshot: StartupSnapshot = { revision: 0, startedAt, mode: "normal", stage: "host", history: [] };
  const report: ReportStartup = (stage, mode = snapshot.mode, bytes, total) => {
    const previous = snapshot;
    if (stage === "failed" || stage === "settled") mode = "normal";
    const measured = bytes !== undefined && total !== undefined && total > 0;
    if (stage === previous.stage && mode === previous.mode && (measured
      ? bytes === previous.bytes && total === previous.total : previous.bytes === undefined)) return;
    snapshot = {
      revision: previous.revision + 1, startedAt, stage, mode,
      history: previous.stage === stage ? previous.history : [...previous.history, previous.stage].slice(-HISTORY_LIMIT),
      ...(measured ? { bytes, total } : {}),
    };
    publish(snapshot);
  };
  // An independent Host may have already finished some steps when Desktop attaches.
  // Keep Main's clock and revision sequence, including preceding update work.
  function followHost() {
    const before = snapshot;
    const history = before.stage === "host" ? before.history : [...before.history, before.stage];
    let revision = -1;
    return (host: StartupSnapshot) => {
      if (host.revision <= revision) return;
      revision = host.revision;
      const continuing = host.mode === "normal" && host.stage !== "failed" && host.stage !== "settled"
        && !host.history.includes("failed");
      snapshot = {
        ...host, mode: continuing ? before.mode : host.mode,
        startedAt, revision: snapshot.revision + 1, history: [...history, ...host.history].slice(-HISTORY_LIMIT),
      };
      publish(snapshot);
    };
  }
  return { current: () => snapshot, report, followHost };
}
