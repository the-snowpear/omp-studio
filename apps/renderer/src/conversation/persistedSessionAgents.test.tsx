import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioAgentSnapshot } from "@omp-studio/studio-protocol";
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

function child(overrides: Partial<StudioAgentSnapshot> = {}): StudioAgentSnapshot {
  return {
    agentId: "worker", generation: 1, kind: "sub", displayName: "worker",
    status: "running", updatedAt: "2026-08-29T09:05:15.000Z", hasLiveSession: true,
    hasTranscript: true, unreadCount: 0, activeJobIds: [], ...overrides,
  } as StudioAgentSnapshot;
}

it("keeps the last live switch after parking, scoped to the client, session and generation", async () => {
  const archived = child({ status: "parked", hasLiveSession: false, resolvedModel: "old", modelIsFallback: true });
  const client = { query: vi.fn(async () => ({ agents: [archived] })) } as unknown as StudioClient;
  const other = { query: vi.fn(async () => ({ agents: [] })) } as unknown as StudioClient;
  const props = { client, sessionId: "one", agent: child() };
  const view = renderHook(({ client, sessionId, agent }) => usePersistedSessionAgents({
    preview: false, client, sessionId, liveSessionId: sessionId, liveAgents: [agent],
  }), { initialProps: props });
  const row = () => view.result.current.agents[0];
  await waitFor(() => expect(row()?.resolvedModel).toBe("old"));
  view.rerender({ ...props, agent: child({ resolvedModel: "new" }) });
  expect(row()?.modelFromHistory).toBeUndefined();
  const parked = child({ status: "parked", hasLiveSession: false });
  view.rerender({ ...props, agent: parked });
  await act(async () => {});
  expect(row()).toMatchObject({ resolvedModel: "new", modelFromHistory: true });
  expect(row()?.modelIsFallback).toBeUndefined();

  view.rerender({ ...props, agent: child({ generation: 2 as StudioAgentSnapshot["generation"] }) });
  await act(async () => {});
  expect(row()?.resolvedModel).toBeUndefined();
  view.rerender({ ...props, agent: child({ resolvedModel: "local" }) });
  view.rerender({ ...props, client: other, agent: parked });
  expect(row()?.resolvedModel).toBeUndefined();
  view.rerender({ ...props, client: other, agent: child({ resolvedModel: "remote" }) });
  view.rerender({ ...props, client: other, sessionId: "two", agent: parked });
  await act(async () => {});
  expect(row()?.resolvedModel).toBeUndefined();
});

it("refreshes missing models on arrival and park, ignoring usage ticks and stale reads", async () => {
  const pending = Promise.withResolvers<{ agents: StudioAgentSnapshot[] }>();
  const query = vi.fn().mockResolvedValueOnce({ agents: [] }).mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ agents: [child({ resolvedModel: "saved" })] });
  const client = { query } as unknown as StudioClient;
  const view = renderHook((liveAgents: StudioAgentSnapshot[]) => usePersistedSessionAgents({
    preview: false, client, sessionId: "one", liveSessionId: "one", liveAgents,
  }), { initialProps: [] as StudioAgentSnapshot[] });
  await waitFor(() => expect(view.result.current.ready).toBe(true));
  view.rerender([child()]);
  view.rerender([child({ usage: { tokens: 42, requests: 1, tools: 0, cost: 0, durationMs: 500 } })]);
  expect(query).toHaveBeenCalledTimes(2);
  view.rerender([child({ status: "parked", hasLiveSession: false })]);
  await waitFor(() => expect(view.result.current.agents[0]?.resolvedModel).toBe("saved"));
  await act(async () => pending.resolve({ agents: [child({ resolvedModel: "stale" })] }));
  expect(query).toHaveBeenCalledTimes(3);
  expect(view.result.current.agents[0]).toMatchObject({ resolvedModel: "saved", modelFromHistory: true });
});
