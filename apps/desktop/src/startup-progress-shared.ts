import type { InstallProgress } from "@omp-studio/runtime-installer";

export type StartupMode = "normal" | "install" | "update" | "recovery";
export type StartupStage = Parameters<InstallProgress>[0] | "host" | "check" | "archive" | "extract" | "packageCheck"
  | "resolve" | "launch" | "retry" | "restore" | "confirm" | "failed" | "settled";
export type StartupSnapshot = Readonly<{
  revision: number;
  startedAt: number;
  mode: StartupMode;
  stage: StartupStage;
  history: readonly StartupStage[];
  bytes?: number;
  total?: number;
}>;
export type ReportStartup = (stage: StartupStage, mode?: StartupMode, bytes?: number, total?: number) => void;

export const STARTUP_CHANNELS = {
  snapshot: "omp-studio:desktop:startup-snapshot",
  changed: "omp-studio:desktop:startup-changed",
} as const;

export interface OmpStudioStartupApi {
  getSnapshot(): Promise<StartupSnapshot | null>;
  onChanged(listener: (snapshot: StartupSnapshot) => void): () => void;
}
