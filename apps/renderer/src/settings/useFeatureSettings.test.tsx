import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import type { FeatureSettingRow } from "@omp-studio/studio-protocol";
import { PreviewSurface } from "../preview/PreviewContext";
import "../preview/featureSettingsPreview";
import type { NativePreferencesContext } from "./nativeContext";
import { FeatureSettingsProvider, useFeatureSettings, type FeatureSettingsProps } from "./useFeatureSettings";

const capabilities: NativePreferencesContext["capabilities"] = {
  profile: "limited", hash: "settings", generatedAt: "2026-12-02",
  capabilities: ["preferences.features.get", "preferences.features.set", "preferences.features.clearOverride"]
    .map(id => ({ id, grade: "stable", version: 1, evidence: "test" })),
};
const row = (value: string): FeatureSettingRow => ({ key: "shellPath", value, source: "runtime" });
afterEach(cleanup);

function pendingClient() {
  const receipts: Record<string, unknown> = {};
  const pending: Array<{ kind: string; input: { sessionId: string }; complete(result: unknown): void }> = [];
  const command = vi.fn((kind: string, input: { sessionId: string }) => new Promise<{ requestId: string }>(resolve => {
    const requestId = `settings-${pending.length}`;
    pending.push({ kind, input, complete(result) {
      receipts[requestId] = { status: "completed", result: { result } };
      resolve({ requestId });
    } });
  }));
  return { client: { command, getState: () => ({ commands: receipts }) } as unknown as StudioClient, command, pending };
}

function SettingsView(props: FeatureSettingsProps) {
  const state = useFeatureSettings(props);
  return <>
    <output data-testid="value">{String(state.rows.find(item => item.key === "shellPath")?.value ?? "")}</output>
    <output data-testid="status">{state.loading ? "loading" : state.busy ? "busy" : "ready"}</output>
    <output data-testid="notice">{state.notice}</output>
    <button disabled={state.busy} onClick={() => void state.save("shellPath", "saved", "session")}>Save</button>
    <button disabled={state.busy} onClick={() => void state.clear("shellPath")}>Clear</button>
    <button onClick={() => void state.refresh()}>Refresh</button>
  </>;
}

it.each(["provider", "standalone"] as const)("keeps %s settings fenced across target, client and preview changes", async mode => {
  const first = pendingClient(), second = pendingClient();
  const surface = (client = first.client, sessionId = "first", preview = false, visible = true, available = true) => {
    const context = { sessionId, available, capabilities };
    const body = <SettingsView client={client} context={context} visible={visible} />;
    return <PreviewSurface preview={preview}>{mode === "provider"
      ? <FeatureSettingsProvider client={client} context={context} active={visible}>{body}</FeatureSettingsProvider>
      : body}</PreviewSurface>;
  };
  const value = () => screen.getByTestId("value").textContent;
  const status = () => screen.getByTestId("status").textContent;
  const view = render(surface());
  expect(first.command).toHaveBeenCalledOnce();
  view.rerender(surface(first.client, "first", false, false));
  view.rerender(surface());
  expect(first.command).toHaveBeenCalledOnce();
  await act(async () => first.pending[0]!.complete({ settings: [row("initial")] }));
  expect(value()).toBe("initial");
  view.rerender(surface(first.client, "first", false, false));
  view.rerender(surface());
  expect(value()).toBe("initial");
  expect(first.command).toHaveBeenCalledOnce();

  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  view.rerender(surface(first.client, "next"));
  expect(first.command).toHaveBeenLastCalledWith("preferences.features.get", { sessionId: "next" });
  await act(async () => first.pending[1]!.complete({ settings: [row("old refresh")] }));
  expect(value()).toBe("");
  expect(status()).toBe("loading");
  await act(async () => first.pending[2]!.complete({ settings: [row("next target")] }));
  expect(value()).toBe("next target");

  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  view.rerender(surface(second.client, "next"));
  await act(async () => second.pending[0]!.complete({ settings: [row("new client")] }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await act(async () => first.pending[3]!.complete(row("stale save")));
  expect(value()).toBe("new client");
  expect(status()).toBe("busy");
  expect(screen.getByTestId("notice").textContent).toBe("");
  await act(async () => second.pending[1]!.complete(row("saved")));
  expect(value()).toBe("saved");
  expect(status()).toBe("ready");

  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  view.rerender(surface(second.client, "next", true));
  expect(value()).toBe("");
  await act(async () => second.pending[2]!.complete({ settings: [row("late real settings")] }));
  expect(value()).toBe("");
  await waitFor(() => expect(status()).toBe("ready"));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(value()).toBe("saved");
  expect(second.command).toHaveBeenCalledTimes(3);

  view.rerender(surface(second.client, "next"));
  expect(value()).toBe("");
  expect(status()).toBe("loading");
  expect(screen.getByTestId("notice").textContent).toBe("");
  await act(async () => second.pending[3]!.complete({ settings: [row("real settings")] }));
  expect(value()).toBe("real settings");
  view.rerender(surface(second.client, "next", false, true, false));
  expect(value()).toBe("");
  expect(second.command).toHaveBeenCalledTimes(4);

  view.rerender(surface(second.client, "next"));
  view.unmount();
  render(surface(second.client, "next"));
  expect(second.command).toHaveBeenCalledTimes(5);
  await act(async () => second.pending[4]!.complete({ settings: [row("remounted settings")] }));
  expect(value()).toBe("remounted settings");
});

it.each(["provider", "standalone"] as const)("releases %s write lock and fences stale writes across disconnect, refresh, and visibility changes", async mode => {
  const host = pendingClient();
  const surface = (visible = true, available = true) => {
    const context = { sessionId: "s1", available, capabilities };
    const body = <SettingsView client={host.client} context={context} visible={visible} />;
    return <PreviewSurface preview={false}>{mode === "provider"
      ? <FeatureSettingsProvider client={host.client} context={context} active={visible}>{body}</FeatureSettingsProvider>
      : body}</PreviewSurface>;
  };
  const value = () => screen.getByTestId("value").textContent;
  const status = () => screen.getByTestId("status").textContent;

  const view = render(surface(true, true));
  expect(status()).toBe("loading");
  view.rerender(surface(false, true));
  expect(status()).toBe("ready");

  view.rerender(surface(true, true));
  expect(status()).toBe("loading");
  await act(async () => host.pending[0]!.complete({ settings: [row("initial")] }));
  expect(value()).toBe("initial");
  expect(status()).toBe("ready");

  // Save in flight while runtime becomes unavailable and reconnects: lock releases and stale write is dropped.
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(status()).toBe("busy");
  view.rerender(surface(true, false));
  expect(value()).toBe("");
  expect(status()).toBe("ready");

  view.rerender(surface(true, true));
  await act(async () => host.pending[2]!.complete({ settings: [row("reconnected")] }));
  expect(value()).toBe("reconnected");
  expect(status()).toBe("ready");

  await act(async () => host.pending[1]!.complete(row("stale pre-disconnect save")));
  expect(value()).toBe("reconnected");
  expect(screen.getByTestId("notice").textContent).toBe("");
  expect(status()).toBe("ready");

  // A concurrent refresh during an active save must not deadlock the write lock.
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(status()).toBe("busy");
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await act(async () => host.pending[4]!.complete({ settings: [row("refreshed")] }));
  expect(value()).toBe("refreshed");
  expect(status()).toBe("busy");
  await act(async () => host.pending[3]!.complete(row("after-refresh-save")));
  expect(value()).toBe("after-refresh-save");
  expect(status()).toBe("ready");

  // Real-mode clear works cleanly without relying on preview fixtures.
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  expect(status()).toBe("busy");
  await act(async () => host.pending[5]!.complete({ key: "shellPath", value: null, source: "default" }));
  expect(value()).toBe("");
  expect(status()).toBe("ready");
});

