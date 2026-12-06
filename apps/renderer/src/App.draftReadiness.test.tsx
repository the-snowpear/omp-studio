import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ModelConfigReadModel, StudioClient, TokenUsageReadModel } from "@omp-studio/client-contract";
import { contractFixtures } from "@omp-studio/testkit";
import { ComposerModelPicker } from "./ComposerModelPicker";
import { ConversationEmpty } from "./conversation/ConversationEmpty";
import { getCachedUsage, readCachedUsage } from "./conversationWorkspace/projectReads";
import { I18nProvider } from "./i18n";
import { PreviewModeProvider } from "./preview/PreviewContext";
import { createPreviewModelConfig } from "./preview/modelConfigFixtures";
import { PREVIEW_MODE_STORAGE_KEY } from "./preview/mode";
import { EMPTY_USAGE } from "./usage/tokenUsage";

afterEach(() => {
  cleanup();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function configuredModels(): ModelConfigReadModel {
  const fixture = createPreviewModelConfig(false);
  const provider = fixture.providers[0]!;
  return {
    ...fixture,
    providers: [{
      ...provider, enabled: true,
      models: [{ ...provider.models[0]!, id: "configured", selector: `${provider.id}/configured`, name: "Configured chat", kind: "chat" }],
    }],
    roles: [{ ...fixture.roles.find(role => role.id === "default")!, primary: "test/draft-default" }],
    availableModels: [],
    availability: { status: "unverified", source: "none" },
  };
}

it("shows a draft's configured default, refreshes on opening, and keeps an in-flight response when closing", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const models = configuredModels();
  let finish!: (value: ModelConfigReadModel) => void;
  const query = vi.fn().mockResolvedValueOnce(models)
    .mockReturnValueOnce(new Promise<ModelConfigReadModel>(resolve => { finish = resolve; }));
  const client = { query } as unknown as StudioClient;
  render(<I18nProvider forcedLanguage="en"><PreviewModeProvider>
    <ComposerModelPicker client={client} preview={false} refreshKey="draft" can={() => false} canStartSession busy={false} onRun={vi.fn()} />
  </PreviewModeProvider></I18nProvider>);
  const pill = screen.getByRole("button", { name: "Select Model" });
  await waitFor(() => expect(pill.getAttribute("aria-description")).toBe("draft-default"));
  expect(query).toHaveBeenCalledTimes(1);
  fireEvent.click(pill);
  expect(query).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("menuitemradio", { name: /@default/ }).hasAttribute("disabled")).toBe(false);
  expect(screen.getByText(/Model availability is not verified yet/)).toBeTruthy();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(query).toHaveBeenCalledTimes(2);
  await act(async () => {
    finish({ ...models, roles: [{ ...models.roles[0]!, primary: "test/refreshed-default" }] });
  });
  expect(pill.getAttribute("aria-description")).toBe("refreshed-default");
  expect(query).toHaveBeenCalledTimes(2);
  expect(models.availableModels).toEqual([]);
});

it("offers configured chat models in the cold draft without changing Host availability", async () => {
  const models = configuredModels();
  const client = { query: vi.fn(async () => models) } as unknown as StudioClient;
  const stage = vi.fn();
  const run = vi.fn();
  render(<I18nProvider forcedLanguage="en"><PreviewModeProvider>
    <ComposerModelPicker client={client} preview={false} draftEditable onDraftPresetChange={stage}
      can={() => false} busy={false} onRun={run} />
  </PreviewModeProvider></I18nProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Select Model" }));
  fireEvent.click(await screen.findByRole("button", { name: "More Models" }));
  fireEvent.click(await screen.findByRole("option", { name: /Configured chat/ }));
  expect(stage).toHaveBeenCalledWith(expect.objectContaining({ model: {
    selector: models.providers[0]!.models[0]!.selector, roleId: null,
  } }));
  expect(run).not.toHaveBeenCalled();
  expect(models.availableModels).toEqual([]);
});

it("clears incompatible thinking when switching a cold draft from a reasoning role to a non-reasoning model", async () => {
  const base = configuredModels();
  const provider = base.providers[0]!;
  const models: ModelConfigReadModel = {
    ...base,
    providers: [{
      ...provider,
      models: [
        { ...provider.models[0]!, id: "plain", selector: `${provider.id}/plain`, name: "Plain chat", kind: "chat", reasoning: false },
      ],
    }],
    roles: [{ ...base.roles[0]!, thinking: "high" }],
  };
  const client = { query: vi.fn(async () => models) } as unknown as StudioClient;
  const stage = vi.fn();
  render(<I18nProvider forcedLanguage="en"><PreviewModeProvider>
    <ComposerModelPicker client={client} preview={false} draftEditable
      draftPreset={{ model: { selector: "test/draft-default", roleId: "default" }, thinking: "high" }}
      onDraftPresetChange={stage} can={() => false} busy={false} onRun={vi.fn()} />
  </PreviewModeProvider></I18nProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Select Model" }));
  fireEvent.click(await screen.findByRole("button", { name: "More Models" }));
  fireEvent.click(await screen.findByRole("option", { name: /Plain chat/ }));
  expect(stage).toHaveBeenCalledWith({
    model: { selector: `${provider.id}/plain`, roleId: null },
  });
});

it("switches unverified-model guidance zh → en → zh on the mounted menu", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const models = configuredModels();
  const query = vi.fn(async () => models);
  const client = { query } as unknown as StudioClient;
  const run = vi.fn(async () => true);
  const viewFor = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewModeProvider>
    <ComposerModelPicker client={client} preview={false} refreshKey="draft" can={() => false} canStartSession busy={false} onRun={run} />
  </PreviewModeProvider></I18nProvider>;
  const view = render(viewFor("zh"));
  await waitFor(() => expect(screen.getByRole("button", { name: "选择模型" }).getAttribute("aria-description")).toBe("draft-default"));
  fireEvent.click(screen.getByRole("button", { name: "选择模型" }));
  await screen.findByText("模型可用性尚未验证；所选模型会在发送首条消息时应用并初始化会话。");
  view.rerender(viewFor("en"));
  await screen.findByText(/Model availability is not verified yet/);
  expect(screen.queryByText("模型可用性尚未验证；所选模型会在发送首条消息时应用并初始化会话。")).toBeNull();
  view.rerender(viewFor("zh"));
  await screen.findByText("模型可用性尚未验证；所选模型会在发送首条消息时应用并初始化会话。");
  expect(screen.queryByText(/Model availability is not verified yet/)).toBeNull();
  fireEvent.click(screen.getByRole("menuitemradio", { name: /@default/ }));
  await waitFor(() => expect(run).toHaveBeenCalledWith("session.model.set", expect.objectContaining({ selector: "test/draft-default" })));
});

it("keeps the configured default separate from a bound conversation's Runtime snapshot", async () => {
  const models = configuredModels();
  const client = { query: vi.fn(async () => models) } as unknown as StudioClient;
  const { model: _model, ...snapshot } = contractFixtures.bootstrap.snapshot!;
  render(<I18nProvider forcedLanguage="en"><PreviewModeProvider>
    <ComposerModelPicker client={client} preview={false} refreshKey="bound" snapshot={snapshot} can={() => false} busy={false} onRun={vi.fn()} />
  </PreviewModeProvider></I18nProvider>);
  await act(async () => {});
  expect(screen.getByRole("button", { name: "Select Model" }).getAttribute("aria-description")).toBe("—");
});

function usageClient(usage: TokenUsageReadModel = EMPTY_USAGE) {
  const query = vi.fn(async (name: string) => name === "usage.get" ? usage : { entries: [], total: 0 });
  const client = { query, bootstrap: vi.fn(async () => contractFixtures.bootstrap), subscribe: () => () => {} } as unknown as StudioClient;
  return { client, query };
}

it("scopes welcome history to its workspace and starts usage only after a frame and a task", async () => {
  vi.useFakeTimers();
  let paint!: FrameRequestCallback;
  vi.stubGlobal("requestAnimationFrame", vi.fn((callback: FrameRequestCallback) => { paint = callback; return 7; }));
  const cancelFrame = vi.fn();
  vi.stubGlobal("cancelAnimationFrame", cancelFrame);
  const { client, query } = usageClient();
  const view = render(<I18nProvider forcedLanguage="en"><ConversationEmpty client={client} workspaceId={"project" as never} onOpenHistory={() => {}} /></I18nProvider>);
  expect(query).toHaveBeenCalledWith("history.list", { workspaceId: "project", limit: 20, status: "active" });
  expect(query).not.toHaveBeenCalledWith("usage.get", {});
  act(() => paint(0));
  expect(query).not.toHaveBeenCalledWith("usage.get", {});
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(query).toHaveBeenCalledWith("usage.get", {});
  expect(getCachedUsage(client, "en")).toBe(EMPTY_USAGE);
  view.unmount();
  expect(cancelFrame).toHaveBeenCalledWith(7);
  const calls = query.mock.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(30_001); });
  expect(query).toHaveBeenCalledTimes(calls);
});

it.each(["frame", "task"] as const)("cancels deferred usage if the welcome unmounts before its %s", async stage => {
  vi.useFakeTimers();
  let paint!: FrameRequestCallback;
  vi.stubGlobal("requestAnimationFrame", vi.fn((callback: FrameRequestCallback) => { paint = callback; return 1; }));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  const { client, query } = usageClient();
  const view = render(<I18nProvider forcedLanguage="en"><ConversationEmpty client={client} history={{ entries: [], total: 0 }} onOpenHistory={() => {}} /></I18nProvider>);
  if (stage === "task") act(() => paint(0));
  view.unmount();
  await act(async () => { await vi.runAllTimersAsync(); });
  expect(query).not.toHaveBeenCalled();
});

it("paints cached usage immediately while stale usage is revalidated in the background", async () => {
  vi.useFakeTimers();
  const usage = { ...EMPTY_USAGE, unavailableReason: "Cached usage marker" };
  const { client, query } = usageClient(usage);
  await readCachedUsage(client, "en");
  await vi.advanceTimersByTimeAsync(30_001);
  let finish!: (model: TokenUsageReadModel) => void;
  query.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const view = render(<I18nProvider forcedLanguage="en"><ConversationEmpty client={client} history={{ entries: [], total: 0 }} onOpenHistory={() => {}} /></I18nProvider>);
  expect(screen.getByText("Cached usage marker")).toBeTruthy();
  expect(query).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(20); });
  expect(query).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Cached usage marker")).toBeTruthy();
  await act(async () => { finish(EMPTY_USAGE); });
  expect(screen.queryByText("Cached usage marker")).toBeNull();
  view.unmount();
  await vi.runAllTimersAsync();
});

it.each(["", "&marks=off"])("keeps preview models and usage separate from live caches (%s)", async marks => {
  window.history.replaceState(null, "", `/?preview=1${marks}`);
  const { client, query } = usageClient();
  const view = render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider>
    <ComposerModelPicker client={client} preview refreshKey="preview" can={() => false} busy={false} onRun={vi.fn()} />
    <ConversationEmpty client={client} onOpenHistory={() => {}} />
  </PreviewModeProvider></I18nProvider>);
  await waitFor(() => expect(screen.getByRole("button", { name: "选择模型" }).getAttribute("aria-description")).not.toBe("—"));
  fireEvent.click(screen.getByRole("button", { name: "选择模型" }));
  expect(screen.queryByText("模型可用性尚未验证；所选模型会在发送首条消息时应用并初始化会话。")).toBeNull();
  expect(view.container.querySelectorAll(".ce-row").length).toBeGreaterThan(0);
  if (marks) expect(screen.queryByText("演示")).toBeNull();
  expect(query).not.toHaveBeenCalled();
  expect(getCachedUsage(client, "zh")).toBeUndefined();
});
