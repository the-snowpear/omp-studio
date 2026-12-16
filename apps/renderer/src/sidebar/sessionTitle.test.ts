import { describe, expect, it } from "vitest";
import type { SessionId, WorkspaceId } from "@omp-studio/client-contract";
import { renameNeedsSessionResume, workspaceForSession } from "./sessionTitle";

const sessionId = "session-1" as SessionId;
const workspace = (value: string) => value as WorkspaceId;

describe("session title renderer seam", () => {
  it("prefers resident workspace, then the target catalog, then project fallbacks", () => {
    expect(workspaceForSession({
      residentWorkspaceId: workspace("resident"),
      selectedWorkspaceId: workspace("selected"),
      activeWorkspaceId: workspace("active"),
    })).toBe(workspace("resident"));

    expect(workspaceForSession({
      catalogWorkspaceId: workspace("cached"),
      selectedWorkspaceId: workspace("selected"),
      activeWorkspaceId: workspace("active"),
    })).toBe(workspace("cached"));

    expect(workspaceForSession({
      selectedWorkspaceId: workspace("selected"),
      activeWorkspaceId: workspace("active"),
    })).toBe(workspace("selected"));
  });

  it("resumes a viewed history session before rename when another Runtime is live", () => {
    expect(renameNeedsSessionResume({
      hasViewedHistory: true,
      viewedSessionId: sessionId,
      liveSessionId: "session-other" as SessionId,
    })).toBe(true);
    expect(renameNeedsSessionResume({
      hasViewedHistory: true,
      viewedSessionId: sessionId,
      liveSessionId: sessionId,
    })).toBe(false);
    expect(renameNeedsSessionResume({
      hasViewedHistory: false,
      liveSessionId: "session-other" as SessionId,
    })).toBe(false);
  });

});
