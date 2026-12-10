import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { acquireProjectReads, bindProjectReads } from "../conversationWorkspace/projectReads";
import { usePersistedSessionAgents } from "./persistedSessionAgents";

afterEach(() => { cleanup(); vi.useRealTimers(); });

it("reuses archived agents across temporary views and isolates the same session id on another target", async () => {
  const root = { subscribe: () => () => {} } as unknown as StudioClient;
  const remote = { subscribe: () => () => {} } as unknown as StudioClient;
  const shared = acquireProjectReads(root, "workspace" as never), other = acquireProjectReads(remote, "workspace" as never);
  const localResult = { sessionId: "session", agents: [{ agentId: "local-agent", kind: "child", status: "parked" }] };
  const first = { query: vi.fn(async () => localResult) } as unknown as StudioClient;
  const replacement = { query: vi.fn() } as unknown as StudioClient;
  const pending = Promise.withResolvers<typeof localResult>();
  const remoteClient = { query: vi.fn(() => pending.promise) } as unknown as StudioClient;
  bindProjectReads(first, shared.reads); bindProjectReads(replacement, shared.reads); bindProjectReads(remoteClient, other.reads);
  const view = renderHook(({ client, preview }) => usePersistedSessionAgents({ client, preview, sessionId: "session", liveSessionId: undefined, liveAgents: undefined }), { initialProps: { client: first, preview: false } });
  try {
    await waitFor(() => expect(view.result.current.ready).toBe(true));
    expect(view.result.current.agents[0]?.agentId).toBe("local-agent");
    view.rerender({ client: replacement, preview: false });
    await act(async () => {});
    expect(view.result.current.agents[0]?.agentId).toBe("local-agent");
    expect(replacement.query).not.toHaveBeenCalled();
    view.rerender({ client: remoteClient, preview: false });
    expect(view.result.current.agents).toEqual([]);
    await act(async () => pending.resolve({ sessionId: "session", agents: [{ agentId: "remote-agent", kind: "child", status: "parked" }] }));
    expect(view.result.current.agents[0]?.agentId).toBe("remote-agent");
    view.rerender({ client: remoteClient, preview: true });
    expect(view.result.current.agents).toEqual([]);
    expect(remoteClient.query).toHaveBeenCalledOnce();
  } finally {
    view.unmount(); vi.useFakeTimers(); shared.release(); other.release(); await vi.runAllTimersAsync();
  }
});
