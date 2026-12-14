import type { StartupSnapshot } from "../../../desktop/src/startup-progress-shared";

export function startupPreview(): StartupSnapshot {
  return {
    revision: 1, mode: "install", startedAt: Date.now() - 12_000,
    stage: "staged", history: ["host", "check", "source", "copy"],
    bytes: 64 * 1024 * 1024, total: 100 * 1024 * 1024,
  };
}
