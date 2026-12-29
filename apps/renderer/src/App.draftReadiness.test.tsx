import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ClientEvent, ModelConfigReadModel, StudioClient, TokenUsageReadModel, WorkspaceId } from "@omp-studio/client-contract";
import { contractFixtures } from "@omp-studio/testkit";
import { ComposerModelPicker } from "./ComposerModelPicker";
import { ConversationEmpty } from "./conversation/ConversationEmpty";
import { acquireProjectReads, bindConnectionReads, getCachedUsage, readCachedUsage, recentHistoryPage } from "./conversationWorkspace/projectReads";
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

const modelClient = (query: () => Promise<ModelConfigReadModel>) => ({ query: vi.fn(query), subscribe: () => () => {} }) as unknown as StudioClient;
const draftPicker = (client: StudioClient, workspaceId: string, snapshot?: typeof contractFixtures.bootstrap.snapshot, locale: "en" | "zh" = "en") =>
  <I18nProvider forcedLanguage={locale}><PreviewModeProvider><ComposerModelPicker client={client} workspaceId={workspaceId} preview={false}
    draftEditable={!snapshot} {...(snapshot && { snapshot })} can={() => false} busy={false} onRun={vi.fn()} /></PreviewModeProvider></I18nProvider>;

it("paints the previous configured draft catalog before its own read, never the resident's authorized rows", async () => {
  const base = configuredModels(), provider = base.providers[0]!;
  const configured = { ...provider.models[0]!, source: "custom" as const };
  const resident = { ...configured, id: "resident", selector: `${provider.id}/resident`, name: "Resident only", source: "discovery" as const };
  const judge = { ...resident, id: "evaluator", selector: `${provider.id}/evaluator`, kind: "judge" as const };
  const first = modelClient(async () => ({ ...base, roles: [{ ...base.roles[0]!, primary: configured.selector },
    { ...base.roles[0]!, id: "reviewer", alias: "@reviewer", primary: judge.selector }],
    providers: [{ ...provider, models: [configured, resident, { ...judge, kind: "chat" }] }],
    availableModels: [configured, resident, judge].map(row => ({ ...row, provider: provider.id, source: "registry" as const })),
    availability: { status: "verified", source: "runtime", sessionId: "resident" },
  }));
  let finish!: (data: ModelConfigReadModel) => void, superseded!: (data: ModelConfigReadModel) => void;
  const pending = new Promise<ModelConfigReadModel>(resolve => { finish = resolve; });
  const older = new Promise<ModelConfigReadModel>(resolve => { superseded = resolve; });
  const second = modelClient(vi.fn(() => pending).mockReturnValueOnce(older));
  bindConnectionReads(first, first); bindConnectionReads(second, first);
  const view = render(draftPicker(first, "project"));
  const pill = () => screen.getByRole("button", { name: "Select Model" });
  await waitFor(() => expect(pill().getAttribute("aria-description")).toBe("Configured chat"));
  view.rerender(draftPicker(second, "project"));
  expect(pill().getAttribute("aria-description")).toBe("Configured chat");
  expect(second.query).toHaveBeenCalledWith("models.get", {});
  fireEvent.click(pill());
  expect(screen.getByText(/Model availability is not verified yet/)).toBeTruthy();
  expect(screen.getByRole("menuitemradio", { name: /@default/ })).toBeTruthy();
  expect(screen.queryByRole("menuitemradio", { name: /@reviewer/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "More Models" }));
  expect(screen.getByRole("option", { name: /Configured chat/ })).toBeTruthy();
  expect(screen.queryByRole("option", { name: /Resident only/ })).toBeNull();
  await act(async () => { finish(base); });
  await act(async () => { superseded({ ...base, roles: [] }); });
  expect(pill().getAttribute("aria-description")).toBe("draft-default");
  const third = modelClient(async () => base);
  bindConnectionReads(third, first);
  view.rerender(draftPicker(third, "project"));
  expect(pill().getAttribute("aria-description")).toBe("draft-default");
  await act(async () => {});
});

it("reports a failed refresh alongside cached roles without staging the previous Runtime's effort", async () => {
  const base = configuredModels(), provider = base.providers[0]!;
  const model = { ...provider.models[0]!, source: "custom" as const, reasoning: true, thinkingConfig: { mode: "effort" as const, efforts: ["low"] as const } };
  const role = { ...base.roles[0]!, primary: model.selector, thinking: "high" };
  const first = modelClient(async () => ({ ...base, providers: [{ ...provider, models: [model] }], roles: [role],
    availableModels: [{ ...model, source: "registry", provider: provider.id }], availability: { status: "verified", source: "runtime", sessionId: "resident" } }));
  const next = modelClient(async () => { throw new Error("Current catalog refresh failed"); });
  bindConnectionReads(first, first); bindConnectionReads(next, first);
  const stage = vi.fn();
  const picker = (client: StudioClient) => <I18nProvider forcedLanguage="en"><PreviewModeProvider>
    <ComposerModelPicker client={client} workspaceId="project" preview={false} draftEditable busy={false} can={() => false} onRun={vi.fn()} onDraftPresetChange={stage} />
  </PreviewModeProvider></I18nProvider>;
  const view = render(picker(first));
  await act(async () => {});
  view.rerender(picker(next));
  fireEvent.click(screen.getByRole("button", { name: "Select Model" }));
  await screen.findByText("Current catalog refresh failed");
  fireEvent.click(screen.getByRole("menuitemradio", { name: /@default/ }));
  expect(stage).toHaveBeenCalledWith({ model: { selector: model.selector, roleId: role.id }, thinking: "high" });
});

it("retries a pending model read when another view resynchronizes the shared connection", async () => {
  const base = configuredModels(), old = Promise.withResolvers<ModelConfigReadModel>();
  const root = modelClient(vi.fn(async () => base).mockReturnValueOnce(old.promise));
  const shared = acquireProjectReads(root, "project" as WorkspaceId);
  try {
    render(draftPicker(root, "project"));
    await act(async () => {
      shared.reads.observe({ kind: "resync.required", authorityEpoch: 2 } as ClientEvent);
      old.resolve({ ...base, roles: [] });
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "Select Model" }).getAttribute("aria-description")).toBe("draft-default"));
  } finally { shared.release(); }
});

it("does not publish a cold read in the wrong language when the draft stays mounted", async () => {
  const base = configuredModels();
  let finish!: (data: ModelConfigReadModel) => void;
  const client = modelClient(vi.fn(async () => base).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })));
  const view = render(draftPicker(client, "project", undefined, "en"));
  view.rerender(draftPicker(client, "project", undefined, "zh"));
  await act(async () => { finish({ ...base, roles: [] }); });
  expect(client.query).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("button", { name: "选择模型" }).getAttribute("aria-description")).toBe("draft-default");
});

it("refreshes a settled Host error in the mounted draft's language", async () => {
  const base = configuredModels();
  const messages = { zh: "Host 未接入模型配置适配器。", en: "Host model configuration adapter is not wired up." };
  let locale: "en" | "zh" = "zh";
  const client = modelClient(async () => ({ ...base, roles: [], unavailableReason: messages[locale] }));
  const view = render(draftPicker(client, "project", undefined, locale));
  fireEvent.click(screen.getByRole("button", { name: "选择模型" }));
  await screen.findByText(messages.zh);
  for (locale of ["en", "zh"] as const) {
    view.rerender(draftPicker(client, "project", undefined, locale));
    await screen.findByText(messages[locale]);
  }
});

it("releases the root listener when a draft closes before its model query returns", async () => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<ModelConfigReadModel>(), unsubscribe = vi.fn();
  const root = { ...modelClient(() => pending.promise), subscribe: () => unsubscribe };
  bindConnectionReads(root, root);
  const view = render(draftPicker(root, "project"));
  view.unmount();
  try { await vi.advanceTimersByTimeAsync(31_000); expect(unsubscribe).toHaveBeenCalledOnce(); }
  finally { pending.resolve(configuredModels()); }
});

it("does not reuse a model catalog after the last authority observer has detached", async () => {
  vi.useFakeTimers();
  const config = configuredModels(), unsubscribe = vi.fn();
  const root = { ...modelClient(async () => config), subscribe: () => unsubscribe };
  const pending = Promise.withResolvers<ModelConfigReadModel>(), next = modelClient(() => pending.promise);
  bindConnectionReads(root, root); bindConnectionReads(next, root);
  const first = render(draftPicker(root, "project"));
  await act(async () => {});
  first.unmount();
  await vi.advanceTimersByTimeAsync(31_000);
  expect(unsubscribe).toHaveBeenCalled();
  const replacement = render(draftPicker(next, "project"));
  try { expect(screen.getByRole("button", { name: "Select Model" }).getAttribute("aria-description")).toBe("—"); }
  finally { replacement.unmount(); pending.resolve(config); }
});

it.each(["workspace", "target", "authority", "locale", "bound session"] as const)("keeps a warm draft catalog out of another %s", async boundary => {
  const config = configuredModels();
  let finish!: (value: ModelConfigReadModel) => void;
  const pending = new Promise<ModelConfigReadModel>(resolve => { finish = resolve; });
  const source = modelClient(async () => config), next = modelClient(() => pending);
  const shared = acquireProjectReads(source, "project" as WorkspaceId);
  try {
    shared.reads.observe({ kind: "runtime.changed", authorityEpoch: 1 } as ClientEvent);
    bindConnectionReads(source, source); bindConnectionReads(next, boundary === "target" ? next : source);
    const view = render(draftPicker(source, "project"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Select Model" }).getAttribute("aria-description")).toBe("draft-default"));
    if (boundary === "authority") shared.reads.observe({ kind: "runtime.changed", authorityEpoch: 2 } as ClientEvent);
    const snapshot = boundary === "bound session" ? { ...contractFixtures.bootstrap.snapshot!, model: { provider: "other", id: "own-model", selector: "other/own-model" } } : undefined;
    view.rerender(draftPicker(next, boundary === "workspace" ? "other" : "project", snapshot, boundary === "locale" ? "zh" : "en"));
    const pill = screen.getByRole("button", { name: boundary === "locale" ? "选择模型" : "Select Model" });
    expect(pill.getAttribute("aria-description")).toBe(snapshot ? "own-model" : "—");
    fireEvent.click(pill);
    expect(screen.queryByRole("menuitemradio", { name: /@default/ })).toBeNull();
    view.unmount();
  } finally { finish(config); shared.release(); }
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
  const picker = screen.getByRole("button", { name: "Select Model" });
  expect(picker.getAttribute("aria-description")).toBe("No model selected");
  expect(picker.textContent).not.toContain("draft-default");
});

function usageClient(usage: TokenUsageReadModel = EMPTY_USAGE) {
  const query = vi.fn(async (name: string) => name === "usage.get" ? usage : { entries: [], total: 0 });
  const client = { query, bootstrap: vi.fn(async () => contractFixtures.bootstrap), subscribe: () => () => {} } as unknown as StudioClient;
  return { client, query };
}

it("shares the shell's pending recent-history page with a new draft", async () => {
  const { client, query } = usageClient();
  bindConnectionReads(client, client);
  const workspaceId = "project" as WorkspaceId;
  const pending = recentHistoryPage(client, workspaceId, "en").refresh();
  render(<I18nProvider forcedLanguage="en"><ConversationEmpty client={client} workspaceId={workspaceId} onOpenHistory={() => {}} /></I18nProvider>);
  await act(async () => { await pending; });
  expect(query.mock.calls.filter(([name]) => name === "history.list")).toHaveLength(1);
});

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
