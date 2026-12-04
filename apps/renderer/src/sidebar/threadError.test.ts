import { describe, expect, it } from "vitest";
import type { ResidentSessionRow, SessionId, WorkspaceId } from "@omp-studio/client-contract";
import { threadErrorFromLive } from "./threadError";

const resident = (
  sessionId: string,
  phase: ResidentSessionRow["phase"],
  lastTurnError?: boolean,
): ResidentSessionRow => ({
  sessionId: sessionId as SessionId,
  workspaceId: "workspace-a" as WorkspaceId,
  phase,
  pendingMessages: 0,
  lastActivityAt: "2026-12-04T00:00:00.000Z",
  ...(lastTurnError === undefined ? {} : { lastTurnError }),
});

describe("threadErrorFromLive", () => {
  it("reports true when an idle resident ended with an API error", () => {
    expect(threadErrorFromLive({
      sessionId: "s1",
      residents: [resident("s1", "idle", true)],
    })).toBe(true);
  });

  it("clears a stale persisted error while running or after a clean resident completion", () => {
    expect(threadErrorFromLive({
      sessionId: "s1",
      residents: [resident("s1", "running", true)],
      persistedLastTurnError: true,
    })).toBe(false);
    expect(threadErrorFromLive({
      sessionId: "s1",
      residents: [resident("s1", "idle", false)],
      persistedLastTurnError: true,
    })).toBe(false);
  });

  it("suppresses error while auto-retry is active on the live snapshot", () => {
    expect(threadErrorFromLive({
      sessionId: "s1",
      snapshotSessionId: "s1",
      snapshotRetryActive: true,
      snapshotLastTurnError: true,
      persistedLastTurnError: true,
    })).toBe(false);
  });

  it("falls back to persisted catalog error when not resident or on older runtimes", () => {
    expect(threadErrorFromLive({
      sessionId: "s1",
      persistedLastTurnError: true,
    })).toBe(true);
    expect(threadErrorFromLive({
      sessionId: "s1",
      residents: [resident("s1", "idle")],
      snapshotSessionId: "s1",
      snapshotLastTurnOutcome: "interrupted",
      persistedLastTurnError: true,
    })).toBe(true);
    expect(threadErrorFromLive({
      sessionId: "s1",
      residents: [resident("s1", "idle")],
      snapshotSessionId: "s1",
      snapshotLastTurnOutcome: "completed",
      persistedLastTurnError: true,
    })).toBe(false);
  });
});
