import type { ResidentSessionRow } from "@omp-studio/client-contract";
import { residentForSession, type ResidentRows } from "./threadRunning";

/**
 * Resolve whether a sidebar thread row is stopped on an API/provider error.
 * Live resident state takes precedence over the cached catalog entry so a
 * retry or successful follow-up clears the error icon immediately.
 */
export function threadErrorFromLive(input: {
  readonly sessionId?: string;
  readonly resident?: ResidentSessionRow;
  readonly residents?: ResidentRows;
  readonly snapshotSessionId?: string;
  readonly snapshotStreaming?: boolean;
  readonly snapshotCompacting?: boolean;
  readonly snapshotRetryActive?: boolean;
  readonly snapshotLastTurnError?: boolean;
  readonly snapshotLastTurnOutcome?: "completed" | "interrupted";
  readonly persistedLastTurnError?: boolean;
}): boolean {
  const { sessionId, resident, residents, snapshotSessionId } = input;
  if (sessionId === undefined) return false;
  const liveResident = resident ?? residentForSession(residents, sessionId);
  if (liveResident !== undefined) {
    if (liveResident.phase !== "idle") return false;
    if (liveResident.lastTurnError !== undefined) return liveResident.lastTurnError;
  }
  if (snapshotSessionId === sessionId) {
    if (input.snapshotStreaming === true || input.snapshotCompacting === true || input.snapshotRetryActive === true) {
      return false;
    }
    if (input.snapshotLastTurnError !== undefined) return input.snapshotLastTurnError;
    if (input.snapshotLastTurnOutcome === "completed") return false;
  }
  return input.persistedLastTurnError === true;
}
