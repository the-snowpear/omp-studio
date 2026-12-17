/** @vitest-environment jsdom */
import { useLayoutEffect } from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ClientBootstrap, StudioClient } from "@omp-studio/client-contract";
import type { RemoteApi, RemoteInventory } from "../../../../../desktop/src/remote/shared";
import { I18nProvider } from "../../../i18n";
import { PreviewModeProvider } from "../../../preview/PreviewContext";
import { ExecutionTargets, useExecutionTargets, type TargetRegistry } from "../../../workspaces/ExecutionTargets";
import { A, host, time } from "./fixture";

afterEach(() => {
  cleanup();
  globalThis.ompStudioRemote = undefined;
});

it("publishes synchronized background targets and committed catalogs through a retained registry without selecting them", async () => {
  const bootstrap = Promise.withResolvers<ClientBootstrap>();
  let inventory: RemoteInventory = {
    profiles: [{ id: "ssh", name: "Remote", host: "example" }],
    statuses: [{ id: "ssh", state: "connected", generation: 1 }],
  };
  let refresh = () => {};
  const select = vi.fn(), connect = vi.fn();
  const projects = { workspaces: [{ workspaceId: A, name: "A", active: true, lastOpenedAt: time(0) }] };
  const remote = {
    list: async () => inventory, onEvent: () => () => {}, select, connect,
    onChanged: (listener: () => void) => { refresh = listener; return () => {}; },
    bootstrap: vi.fn(async () => bootstrap.promise),
    query: vi.fn(async () => ({ ok: true, queryName: "projects.list", result: projects })),
  };
  globalThis.ompStudioRemote = remote as unknown as RemoteApi;
  const local = { query: vi.fn(async () => projects) } as unknown as StudioClient;
  let retained: TargetRegistry | undefined;
  function Probe() {
    const targets = useExecutionTargets();
    useLayoutEffect(() => { retained ??= targets; }, [targets]);
    return null;
  }
  render(<I18nProvider forcedLanguage="en"><PreviewModeProvider>
    <ExecutionTargets client={local}>{() => <Probe />}</ExecutionTargets>
  </PreviewModeProvider></I18nProvider>);
  await waitFor(() => expect(retained).toBeDefined());
  const registry = retained!;
  expect(registry.listConnectedTargets().map(target => target.targetId)).toEqual([null]);
  const listener = vi.fn();
  const off = registry.subscribeInventory(listener);
  await act(async () => bootstrap.resolve(host().boot));
  await waitFor(() => expect(registry.getInventorySnapshot().targetCatalogs.get("ssh")).toEqual(projects));
  expect(registry.getInventorySnapshot()).toBe(registry.getInventorySnapshot());
  expect(registry.listConnectedTargets()).toMatchObject([{ targetId: null }, { targetId: "ssh", generation: 1 }]);
  expect(registry.listConnectedTargets()[1]?.client).toBe(registry.existingClient("ssh"));
  expect(listener).toHaveBeenCalled();
  inventory = { ...inventory, statuses: [{ id: "ssh", state: "disconnected", generation: 1 }] };
  await act(async () => refresh());
  expect(registry.listConnectedTargets().map(target => target.targetId)).toEqual([null]);
  expect(registry.getInventorySnapshot().targetCatalogs.get("ssh")).toEqual(projects);
  off();
  listener.mockClear();
  inventory = { ...inventory, statuses: [{ id: "ssh", state: "connected", generation: 2 }] };
  await act(async () => refresh());
  await waitFor(() => expect(registry.listConnectedTargets()[1]?.generation).toBe(2));
  expect(listener).not.toHaveBeenCalled();
  expect(select).not.toHaveBeenCalled();
  expect(connect).not.toHaveBeenCalled();
});
