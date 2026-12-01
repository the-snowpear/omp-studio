/** @vitest-environment jsdom */
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ClientBootstrap, StudioClient } from "@omp-studio/client-contract";
import type { RemoteApi, RemoteConnectionStatus, RemoteInventory } from "../../../desktop/src/remote/shared";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider, usePreviewMode } from "../preview/PreviewContext";
import { ExecutionTargets, useExecutionTarget } from "./ExecutionTargets";
import { RemoteScopeNotice } from "./RemoteScopeNotice";

const restartMessage = "远端 Host 已更换实例；已重新读取状态，不能保证原任务仍在运行";
const local = { subscribe: () => () => {}, close: async () => {} } as unknown as StudioClient;
afterEach(() => { cleanup(); globalThis.ompStudioRemote = undefined; localStorage.clear(); });

function Surface() {
  const target = useExecutionTarget();
  const { preview, setPreview } = usePreviewMode();
  const [draft, setDraft] = useState("");
  const status = target.inventory.statuses.find(value => value.id === target.id);
  return <>
    <RemoteScopeNotice />
    <input aria-label="unsaved edit" value={draft} onChange={event => setDraft(event.target.value)} />
    <output data-testid="target">{target.id ?? "local"}</output>
    <output data-testid="connection-state">{status?.state}</output>
    <output data-testid="host-restarted">{String(status?.hostRestarted)}</output>
    <button onClick={() => void target.select("wsl")}>WSL target</button>
    <button onClick={() => void target.select("ssh")}>SSH target</button>
    <button onClick={() => setPreview(!preview)}>toggle preview</button>
  </>;
}

function setup() {
  let inventory: RemoteInventory = {
    activeId: "wsl",
    profiles: [
      { id: "wsl", kind: "wsl", name: "Ubuntu", host: "Ubuntu", distro: "Ubuntu", platform: "linux" },
      { id: "ssh", kind: "ssh", name: "Server", host: "example.invalid", platform: "linux" },
    ],
    statuses: ["wsl", "ssh"].map(id => ({ id, state: "connected" as const, generation: 7, hostRestarted: true, message: restartMessage })),
  };
  let changed = () => {};
  const remote = {
    list: vi.fn(async () => inventory),
    onChanged: (listener: () => void) => { changed = listener; return () => {}; },
    onEvent: () => () => {},
    bootstrap: vi.fn(async () => ({
      contractVersion: 2, authority: { authorityId: "authority", authorityEpoch: 1 },
      runtime: { status: "unavailable", classification: "unavailable" },
      surface: { terminalAttach: false, fileReveal: false, previewInput: false, openExternal: false },
      capabilityManifest: { profile: "full-parity-v1", generatedAt: "2026-11-30", hash: "test", capabilities: [] },
      commandManifestHash: "test", selected: { workspaceId: "ws" },
    }) as unknown as ClientBootstrap),
    connect: vi.fn(), disconnect: vi.fn(), select: vi.fn(async () => {}), command: vi.fn(),
  } as unknown as RemoteApi;
  globalThis.ompStudioRemote = remote;
  const tree = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}>
    <PreviewModeProvider switchEnabled><ExecutionTargets client={local}>{(_client, key) => <Surface key={key} />}</ExecutionTargets></PreviewModeProvider>
  </I18nProvider>;
  const ui = render(tree("zh"));
  return {
    remote,
    inventory: () => inventory,
    language: (language: "zh" | "en") => ui.rerender(tree(language)),
    status: (id: string, patch: Partial<RemoteConnectionStatus>) => {
      inventory = { ...inventory, statuses: inventory.statuses.map(value => value.id === id ? { ...value, ...patch } : value) };
      changed();
    },
  };
}

it("acknowledges a connected WSL Host change without changing diagnostics, connection, tasks or an edit", async () => {
  const f = setup();
  const acknowledge = await screen.findByRole("button", { name: "我知道了" });
  expect(screen.getByText(/WSL · Ubuntu · 已连接/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("unsaved edit"), { target: { value: "keep this edit" } });
  const reads = vi.mocked(f.remote.list).mock.calls.length;
  const bootstraps = vi.mocked(f.remote.bootstrap).mock.calls.length;
  fireEvent.click(acknowledge);
  expect(screen.queryByText(restartMessage)).toBeNull();
  expect(screen.getByText("WSL · Ubuntu")).toBeTruthy();
  expect(screen.getByTestId("connection-state").textContent).toBe("connected");
  expect(screen.getByTestId("host-restarted").textContent).toBe("true");
  expect(f.inventory().statuses[0]).toMatchObject({ hostRestarted: true, message: restartMessage, generation: 7 });
  expect((screen.getByLabelText("unsaved edit") as HTMLInputElement).value).toBe("keep this edit");
  expect(f.remote.list).toHaveBeenCalledTimes(reads);
  expect(f.remote.bootstrap).toHaveBeenCalledTimes(bootstraps);
  expect(f.remote.connect).not.toHaveBeenCalled();
  expect(f.remote.disconnect).not.toHaveBeenCalled();
  expect(f.remote.select).not.toHaveBeenCalled();
  expect(f.remote.command).not.toHaveBeenCalled();
});

it("scopes acknowledgement to the target and connection generation, including workspace remounts", async () => {
  const f = setup();
  fireEvent.click(await screen.findByRole("button", { name: "我知道了" }));
  await act(async () => f.status("wsl", { message: restartMessage }));
  expect(screen.queryByRole("button", { name: "我知道了" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "SSH target" }));
  await waitFor(() => expect(screen.getByTestId("target").textContent).toBe("ssh"));
  expect(screen.getByText(/SSH · Server · 已连接/)).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "我知道了" }));
  fireEvent.click(screen.getByRole("button", { name: "WSL target" }));
  await waitFor(() => expect(screen.getByTestId("target").textContent).toBe("wsl"));
  expect(screen.queryByRole("button", { name: "我知道了" })).toBeNull();

  await act(async () => f.status("wsl", { generation: 8 }));
  expect(await screen.findByRole("button", { name: "我知道了" })).toBeTruthy();
  expect(screen.getByText(restartMessage)).toBeTruthy();
});

it("updates bilingual acknowledgement copy live without resetting it or an edit, and respects preview suppression", async () => {
  const f = setup();
  await screen.findByRole("button", { name: "我知道了" });
  fireEvent.change(screen.getByLabelText("unsaved edit"), { target: { value: "keep across languages" } });
  f.language("en");
  expect(screen.getByRole("button", { name: "Got it" }).getAttribute("data-tip")).toBe("Dismiss this notice without changing the connection or task state");
  f.language("zh");
  expect(screen.getByRole("button", { name: "我知道了" }).getAttribute("data-tip")).toBe("仅关闭此提示，不会改变连接或任务状态");

  fireEvent.click(screen.getByRole("button", { name: "toggle preview" }));
  expect(screen.queryByText(restartMessage)).toBeNull();
  f.language("en");
  fireEvent.click(screen.getByRole("button", { name: "toggle preview" }));
  fireEvent.click(screen.getByRole("button", { name: "Got it" }));
  f.language("zh");
  f.language("en");
  f.language("zh");
  expect(screen.queryByText(restartMessage)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "toggle preview" }));
  fireEvent.click(screen.getByRole("button", { name: "toggle preview" }));
  expect(screen.queryByText(restartMessage)).toBeNull();
  expect((screen.getByLabelText("unsaved edit") as HTMLInputElement).value).toBe("keep across languages");
  expect(f.remote.connect).not.toHaveBeenCalled();
  expect(f.remote.disconnect).not.toHaveBeenCalled();
  expect(f.remote.command).not.toHaveBeenCalled();
});

it("does not dismiss subsequent recovery, failure or installation notices for the acknowledged generation", async () => {
  const f = setup();
  fireEvent.click(await screen.findByRole("button", { name: "我知道了" }));
  await act(async () => f.status("wsl", { state: "recovering", message: "connection lost" }));
  expect(screen.getByText("connection lost")).toBeTruthy();
  expect(screen.getByRole("button", { name: "取消恢复" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "我知道了" })).toBeNull();
  await act(async () => f.status("wsl", { state: "failed", message: "connection failed" }));
  expect(screen.getByText("connection failed")).toBeTruthy();
  expect(screen.getByRole("button", { name: "重新连接" })).toBeTruthy();
  await act(async () => f.status("wsl", { state: "connected", operation: "installing-runtime", message: "installing runtime" }));
  expect(screen.getByText("installing runtime")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "我知道了" })).toBeNull();
  expect(screen.getByTestId("host-restarted").textContent).toBe("true");
});
