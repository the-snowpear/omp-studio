import { describe, expect, it, vi } from "vitest";
import type { SessionId, StudioClient, ThreadId } from "@omp-studio/client-contract";
import { ensureSelectedSessionActive } from "./sessionLifecycle";

function completedResumeClient(sessionId: SessionId, snapshotEpoch = 1, sessionBound = true) {
  const command = vi.fn(async () => ({ requestId: "resume-request" }));
  const client = {
    command,
    subscribe: () => () => {},
    getState: () => ({
      connection: { runtime: { status: "connected", sessionBound, runtimeId: "worker", runtimeEpoch: 1 } },
      entities: { snapshot: { sessionId, runtimeId: "worker", runtimeEpoch: snapshotEpoch } },
      commands: {
        "resume-request": {
          requestId: "resume-request",
          name: "session.resume",
          status: "completed",
          result: { sessionId },
        },
      },
    }),
  } as unknown as StudioClient;
  return { client, command };
}

describe("ensureSelectedSessionActive", () => {
  it("resumes the selected conversation when its cached snapshot belongs to a previous Runtime epoch", async () => {
    const selectedSessionId = "historical-session" as SessionId;
    const selectedThreadId = "historical-thread" as ThreadId;
    const { client, command } = completedResumeClient(selectedSessionId, 0);

    await ensureSelectedSessionActive(client, {
      selectedSessionId,
      selectedThreadId,
    });

    expect(command).toHaveBeenCalledWith("session.resume", { threadId: selectedThreadId });
  });

  it("restores a detached conversation in a ready Host even when both cached identities match", async () => {
    const session = "saved" as SessionId, thread = "saved-thread" as ThreadId;
    const { client, command } = completedResumeClient(session, 1, false);
    await ensureSelectedSessionActive(client, { selectedSessionId: session, selectedThreadId: thread });
    expect(command).toHaveBeenCalledWith("session.resume", { threadId: thread });
  });

  it("does not resume when the viewed session is already active", async () => {
    const selectedSessionId = "active-session" as SessionId;
    const { client, command } = completedResumeClient(selectedSessionId);

    await ensureSelectedSessionActive(client, {
      selectedSessionId,
      selectedThreadId: "active-thread" as ThreadId,
    });

    expect(command).not.toHaveBeenCalled();
  });
});
