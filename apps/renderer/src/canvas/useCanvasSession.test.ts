import { createElement, type ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { canvasRunFromJob as runState, type CanvasProject, type MediaJob } from "@omp-studio/studio-protocol";
import { I18nProvider } from "../i18n";
import { hostErrorMessage } from "../hostError";
import { useCanvasSession } from "./useCanvasSession";

afterEach(cleanup);

const project: CanvasProject = {
  projectId: "project", workspaceId: "workspace", name: "Canvas", createdAt: "", updatedAt: "", nodeCount: 0,
};
const job: MediaJob = {
  id: "job", sessionId: "canvas-session", type: "image", state: "queued", createdAt: 1, updatedAt: 1, canResume: false, outputCount: 0,
};
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
function clients() {
  let sequence = 0, startWait: Promise<void> | undefined;
  const receipts: Record<string, unknown> = {};
  const complete = (commandName: string, result: unknown) => {
    const requestId = `request-${++sequence}`;
    receipts[requestId] = { requestId, commandName, status: "completed", result, observedAt: "" };
    return { requestId };
  };
  const scoped = {
    bootstrap: vi.fn(async () => ({ snapshot: { sessionId: "canvas-session" } })),
    query: vi.fn(),
    command: vi.fn(async (name: string, _input: unknown) => {
      const result = name === "media.models" ? { models: [] } : name === "media.list" ? { jobs: [job] } : { job };
      return complete(name, { result });
    }),
    subscribe: vi.fn(() => () => {}),
    getState: () => ({ commands: receipts }),
    close: vi.fn(async () => {}),
  };
  const root = {
    supportsContexts: true,
    bootstrap: vi.fn(),
    openContext: vi.fn(async (_scope: unknown) => scoped),
    query: vi.fn(),
    command: vi.fn(async (name: string, _input: unknown) => {
      if (name === "canvas.project.start") { await startWait; return complete(name, { binding: { run: runState(job) } }); }
      return complete(name, { project, sessionId: "canvas-session" });
    }),
    subscribe: vi.fn(() => () => {}),
    getState: () => ({ commands: receipts }),
    close: vi.fn(async () => {}),
  };
  return { root, scoped, client: root as unknown as StudioClient, delayStart: (wait: Promise<void>) => { startWait = wait; } };
}

it("ensures on the root and sends media operations only to the ready canvas context", async () => {
  const { client, root, scoped } = clients();
  const hook = renderHook(() => useCanvasSession(client, project, false, true));
  await waitFor(() => expect(hook.result.current.media).toBeDefined());
  expect(root.command).toHaveBeenCalledWith("canvas.project.ensureSession", { projectId: project.projectId });
  expect(root.openContext).toHaveBeenCalledWith({ workspaceId: project.workspaceId, sessionId: "canvas-session" });
  await hook.result.current.media!.models();
  await hook.result.current.media!.list();
  expect(scoped.command.mock.calls.map(([name]) => name)).toEqual(["media.models", "media.list"]);
  expect(scoped.command.mock.calls.map(([, input]) => input)).toEqual([
    { sessionId: "canvas-session" }, { sessionId: "canvas-session" },
  ]);
  expect(root.command).toHaveBeenCalledTimes(1);
  expect(root.query).not.toHaveBeenCalled();
  hook.unmount();
  await waitFor(() => expect(scoped.close).toHaveBeenCalledTimes(1));
  expect(root.close).not.toHaveBeenCalled();
});

it("retries a rejected opening when availability recovers without reusing its failed lease", async () => {
  const { client, root, scoped } = clients();
  root.command.mockRejectedValueOnce(new Error("Runtime startup failed"));
  const hook = renderHook(({ available }) => useCanvasSession(client, project, false, available), { initialProps: { available: false } });
  await waitFor(() => expect(hook.result.current.error).toBeInstanceOf(Error));
  expect(scoped.command).not.toHaveBeenCalled();
  expect(root.openContext).not.toHaveBeenCalled();
  hook.rerender({ available: true });
  await waitFor(() => expect(hook.result.current.media).toBeDefined());
  expect(hook.result.current.error).toBeUndefined();
  expect(root.command).toHaveBeenCalledTimes(2);
  expect(root.command.mock.calls.map(([name]) => name)).toEqual(["canvas.project.ensureSession", "canvas.project.ensureSession"]);
});

it("retries closing directly and releases the Host reservation after Runtime closure", async () => {
  const { client, root, scoped } = clients();
  const hook = renderHook(() => useCanvasSession(client, project, false, true));
  await waitFor(() => expect(hook.result.current.media).toBeDefined());
  root.command.mockClear();
  const close = () => hook.result.current.media!.close(job.id);
  scoped.command.mockRejectedValueOnce(Error("Close receipt lost"));
  await expect(close()).rejects.toThrow("Close receipt lost");
  expect(root.command).not.toHaveBeenCalled();
  await close();
  expect(scoped.command.mock.calls.map(([name]) => name)).toEqual(["media.close", "media.close"]);
  expect(root.command).toHaveBeenCalledWith("canvas.project.releaseRun", { projectId: project.projectId, jobId: job.id });
});

it("shares successful openings and closes only the context after its last user leaves", async () => {
  const { client, root, scoped } = clients();
  const one = renderHook(() => useCanvasSession(client, project, false, true));
  const two = renderHook(() => useCanvasSession(client, project, false, true));
  await waitFor(() => expect(one.result.current.media).toBeDefined());
  await waitFor(() => expect(two.result.current.media).toBeDefined());
  expect(one.result.current.media).toBe(two.result.current.media);
  expect(root.command).toHaveBeenCalledTimes(1);
  one.unmount();
  await act(async () => {});
  expect(scoped.close).not.toHaveBeenCalled();
  two.unmount();
  await waitFor(() => expect(scoped.close).toHaveBeenCalledTimes(1));
});

it("waits for an accepted media start before disconnecting the last canvas view", async () => {
  const { client, root, scoped, delayStart } = clients();
  const hook = renderHook(() => useCanvasSession(client, project, false, true));
  await waitFor(() => expect(hook.result.current.media).toBeDefined());
  const finish = deferred();
  delayStart(finish.promise);
  const starting = hook.result.current.media!.start({ type: "image", prompt: "A landscape" }, false, { nodeId: "g", baseRevision: 1 });
  await waitFor(() => expect(root.command).toHaveBeenCalledWith("canvas.project.start", { projectId: project.projectId, nodeId: "g", baseRevision: 1, request: { type: "image", prompt: "A landscape" } }));
  hook.unmount();
  await act(async () => {});
  expect(scoped.close).not.toHaveBeenCalled();
  finish.resolve();
  expect(await starting).toEqual(runState(job));
  await waitFor(() => expect(scoped.close).toHaveBeenCalledTimes(1));
});

it.each(["contexts", "session"] as const)("translates a %s error on the mounted view without reopening the session", async (failure) => {
  const { client, root, scoped } = clients();
  if (failure === "contexts") root.supportsContexts = false;
  else scoped.bootstrap.mockResolvedValue({ snapshot: { sessionId: "another-session" } });
  let language: "zh" | "en" = "zh";
  const wrapper = ({ children }: { children: ReactNode }) => createElement(I18nProvider, { forcedLanguage: language, children });
  const hook = renderHook(() => useCanvasSession(client, project, false, true), { wrapper });
  const zh = failure === "contexts" ? "当前客户端不支持画布会话上下文" : "画布会话已不可用，请重新打开画布";
  const en = failure === "contexts" ? "Canvas session contexts are unavailable" : "The canvas session is unavailable; reopen the canvas";
  const message = () => hostErrorMessage(hook.result.current.error, "Missing session error");
  await waitFor(() => expect(message()).toBe(zh));
  const opens = root.openContext.mock.calls.length;
  const commands = root.command.mock.calls.length;
  language = "en";
  hook.rerender();
  expect(message()).toBe(en);
  language = "zh";
  hook.rerender();
  expect(message()).toBe(zh);
  expect(root.openContext).toHaveBeenCalledTimes(opens);
  expect(root.command).toHaveBeenCalledTimes(commands);
});

it.each([false, true])("shares an in-flight model catalog read and refreshes after settlement (fails: %s)", async (fails) => {
  const { client, scoped } = clients();
  const hook = renderHook(() => useCanvasSession(client, project, false, true));
  await waitFor(() => expect(hook.result.current.media).toBeDefined());
  const finish = deferred();
  const command = scoped.command.getMockImplementation()!;
  scoped.command.mockImplementationOnce(async (name, input) => {
    await finish.promise;
    if (fails) throw new Error("Catalog unavailable");
    return command(name, input);
  });
  const media = hook.result.current.media!;
  const reads = Promise.allSettled([media.models(), media.models()]);
  expect(scoped.command).toHaveBeenCalledTimes(1);
  finish.resolve();
  expect((await reads).map((r) => r.status)).toEqual(fails ? ["rejected", "rejected"] : ["fulfilled", "fulfilled"]);
  expect(await media.models()).toEqual([]);
  expect(scoped.command).toHaveBeenCalledTimes(2);
});
