import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import type { McpRuntimeStatus } from "@omp-studio/studio-protocol";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { McpRuntimePane } from "./McpRuntimePane";

const originalUrl = location.href;
afterEach(() => { cleanup(); history.replaceState(null, "", originalUrl); });

const status: McpRuntimeStatus = {
  available: true, startupTimeoutMs: 250, ready: false, settled: true, total: 3,
  servers: [
    { name: "restricted", state: "disconnected", availability: "disallowed", scope: "configured", tools: 0 },
    { name: "offline-platform", state: "disconnected", availability: "platform_skipped", scope: "configured", tools: 0 },
    { name: "broken", state: "failed", availability: "error", scope: "configured", tools: 0 },
  ],
};

it("mounts, reconnects and unmounts a process-scoped server and localizes scope status", async () => {
  let servers = [...status.servers];
  const receipts: Record<string, unknown> = {};
  const command = vi.fn(async (operation: string, input: { name?: string }) => {
    if (operation === "mcp.runtime.mount") {
      servers.push({ name: input.name!, scope: "dynamic", state: "ready", availability: "connected", transport: "stdio", tools: 1 });
    }
    if (operation === "mcp.runtime.unmount") servers = servers.filter(row => row.name !== input.name);
    const requestId = String(Object.keys(receipts).length);
    receipts[requestId] = { status: "completed", result: { result: { ...status, servers: [...servers], total: servers.length } } };
    return { requestId };
  });
  const client = { command, getState: () => ({ commands: receipts }), subscribe: () => () => {} } as unknown as StudioClient;
  const view = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><McpRuntimePane client={client} sessionId="s" available dynamicAvailable restartAvailable /></I18nProvider>;
  const { rerender } = render(view("zh"));
  await screen.findByText(/不在.*mcp.allowedServers/);
  rerender(view("en"));
  expect(screen.getByText("Excluded by mcp.allowedServers")).toBeTruthy();
  expect(screen.getByText("Skipped on this platform")).toBeTruthy();
  expect(screen.getByText("Connection failed")).toBeTruthy();
  expect(command.mock.calls.filter(([operation]) => operation === "mcp.runtime.status")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Mount server" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByRole("textbox", { name: "Server name" }), { target: { value: "temporary" } });
  fireEvent.change(dialog.getByRole("textbox", { name: "Executable command" }), { target: { value: "node" } });
  fireEvent.change(dialog.getByRole("textbox", { name: "Arguments (one per line, no shell parsing)" }), { target: { value: "first\r\n\r\nsecond\n" } });
  fireEvent.click(dialog.getByRole("button", { name: "Mount" }));
  expect(await screen.findByText("Process-scoped dynamic mount")).toBeTruthy();
  expect(command).toHaveBeenCalledWith("mcp.runtime.mount", { sessionId: "s", name: "temporary", config: { type: "stdio", command: "node", args: ["first", "second"] } });
  fireEvent.click(await screen.findByRole("button", { name: "Reconnect temporary" }));
  await waitFor(() => expect(command).toHaveBeenCalledWith("mcp.runtime.restart", { sessionId: "s", name: "temporary" }));
  rerender(view("zh"));
  fireEvent.click(screen.getByRole("button", { name: "卸载 temporary" }));
  await waitFor(() => expect(screen.queryByText("temporary")).toBeNull());
  expect(command).toHaveBeenCalledWith("mcp.runtime.unmount", { sessionId: "s", name: "temporary" });
});

it("mounts and removes preview servers without Host commands or demo marks when marks are off", async () => {
  history.replaceState(null, "", "/?preview=1&marks=off");
  const command = vi.fn();
  render(<I18nProvider forcedLanguage="en"><PreviewModeProvider><McpRuntimePane client={{ command } as unknown as StudioClient} available={false} /></PreviewModeProvider></I18nProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Mount server" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByRole("textbox", { name: "Server name" }), { target: { value: "preview-only" } });
  fireEvent.change(dialog.getByRole("textbox", { name: "Executable command" }), { target: { value: "node" } });
  fireEvent.click(dialog.getByRole("button", { name: "Mount" }));
  fireEvent.click(await screen.findByRole("button", { name: "Reconnect preview-only" }));
  await waitFor(() => expect(within(screen.getByRole("article", { name: "preview-only" })).getByText("Tools ready")).toBeTruthy());
  fireEvent.click(await screen.findByRole("button", { name: "Unmount preview-only" }));
  await waitFor(() => expect(screen.queryByText("preview-only")).toBeNull());
  expect(screen.queryByText(/^Demo/)).toBeNull();
  expect(command).not.toHaveBeenCalled();
});
