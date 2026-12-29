import { createPreviewFetchedModels } from "./preview/modelConfigFixtures";
import { previewModelAdaptation } from "./preview/modelAdaptationPreview";
import { dragList } from "./test/drag-list";
import { selectOption } from "./test/selectOption";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type {
  ClientBootstrap,
  ClientEvent,
  CommandReceipt,
  CommandRequestId,
  ModelConfigReadModel,
  ModelDiscoveryResult,
  ModelProviderRecord,
  StudioClient,
} from "@omp-studio/client-contract";
import type { ModelAuthProvider, ModelAuthProvidersResult, ModelProviderRoster } from "@omp-studio/studio-protocol";

import { ModelConfigPage } from "./ModelConfigPage";
import { bindConnectionReads } from "./conversationWorkspace/projectReads";
import { I18nProvider } from "./i18n";
import { PreviewModeProvider } from "./preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "./preview/mode";

beforeAll(() => {
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  (globalThis as Record<string, unknown>).ResizeObserver = ResizeObserverStub;
  // The role model picker scrolls its active option into view; jsdom has no layout.
  Element.prototype.scrollIntoView = () => undefined;
  window.matchMedia = (query: string) =>
    ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }) as unknown as MediaQueryList;
});

afterEach(() => {
  cleanup();
  window.localStorage.removeItem(PREVIEW_MODE_STORAGE_KEY);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const T0 = "2026-08-20T00:00:00.000Z";

// Editor interactions load CodeMirror on demand.
vi.setConfig({ testTimeout: 30_000 });

function gateway(): ModelProviderRecord {
  return {
    id: "gateway",
    name: "Company Gateway",
    source: "custom",
    status: "available",
    statusDetail: "已从 models.yml 读取",
    api: "openai-completions",
    endpointUrl: "https://gw.example.com/v1",
    local: false,
    enabled: true,
    auth: { type: "api-key", hasSecret: true, apiKey: "sk-live" },
    headers: { "X-Org-Id": "org-1" },
    models: [
      {
        id: "kept",
        name: "Kept",
        selector: "gateway/kept",
        image: false,
        reasoning: false,
        tools: true,
        status: "available",
        source: "custom",
      },
    ],
  };
}

function readModel(): ModelConfigReadModel {
  return {
    providers: [gateway()],
    presets: [],
    roles: [],
    cycleOrder: ["smol", "default", "slow"],
    availableModels: [
      { provider: "other", id: "glm-5", selector: "other/glm-5", name: "GLM-5", reasoning: true, contextWindow: 131_072 },
    ],
    loginProviders: [],
    generatedModelsYml: "providers:\n  gateway:\n    name: Company Gateway\n    api: openai-completions\n    baseUrl: https://gw.example.com/v1\n",
    generatedConfigYml: "modelRoles: {}\n",
    runtimeEffectHint: "新会话生效",
    loginAvailable: false,
    ompAvailable: true,
    modelRoleStorage: "global",
    projectScopeAvailable: false,
    modelProviderOrder: [],
    fallbackChains: {},
    fallbackRevertPolicy: "cooldown-expiry",
    webSearch: {
      enabled: true,
      order: [],
      exclude: [],
      timeoutSeconds: 60,
      geminiModel: "",
      providers: [],
      advanced: { searxng: { endpoint: "", tokenSet: false, basicUsername: "", passwordSet: false }, exa: { enabled: true, searchDelayMs: 1000 } },
    },
  };
}

it("keeps the engine and icon drafts on a mounted provider editor across zh → en → zh", async () => {
  const provider = gateway();
  const client = fakeClient(PROBE_OK, { ...readModel(), providers: [{
    ...provider,
    engine: { type: "vllm", source: "probe-cache" },
    discovery: { type: "openai-models-list" },
    models: provider.models.map(model => ({
      ...model, reasoning: true, thinkingConfig: { mode: "effort", efforts: ["low"], dialectUnverified: true },
    })),
  }] });
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}>
    <ModelConfigPage client={client} />
  </I18nProvider>;
  const { rerender } = render(page("zh"));
  expect(await screen.findByText(/GET 自动探测缓存/)).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "编辑供应商" }));
  const icon = await screen.findByLabelText<HTMLInputElement>("Runtime 供应商图标");
  fireEvent.change(icon, { target: { value: "cpu" } });
  await selectOption(screen.getByLabelText("服务引擎／网关"), "sglang");
  rerender(page("en"));
  expect(screen.getByLabelText<HTMLInputElement>("Runtime provider icon").value).toBe("cpu");
  expect(screen.getByText(/45-second budget/)).toBeTruthy();
  expect(screen.getByText(/Explicit configuration/).textContent).toContain("sglang");
  rerender(page("zh"));
  expect(screen.getByLabelText<HTMLInputElement>("Runtime 供应商图标").value).toBe("cpu");
  expect(screen.getAllByText(/显式配置/).some(item => item.textContent?.includes("sglang"))).toBe(true);
});

it.each([
  { previewMode: "0", providerName: "Company Gateway", count: 1 },
  { previewMode: "1", providerName: "Anthropic", count: 3 },
])("toggles models from the provider card header ($providerName)", async ({ previewMode, providerName, count }) => {
  window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, previewMode);
  const client = fakeClient();
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}>
    <PreviewModeProvider switchEnabled><ModelConfigPage client={client} /></PreviewModeProvider>
  </I18nProvider>;
  const { rerender } = render(page("zh"));
  const expand = await screen.findByRole("button", { name: `${providerName} · ${count} 个模型`, expanded: false });
  const header = expand.closest<HTMLElement>(".pv-head")!;
  const models = header.parentElement!.querySelector(".pv-models-shell")!;

  expect(models.querySelector(".pm-row")).toBeNull();
  fireEvent.click(header.querySelector(".pv-title")!);
  expect(models.querySelectorAll(".pm-row")).toHaveLength(count);
  expect(expand.getAttribute("aria-expanded")).toBe("true");
  expect(models.getAttribute("aria-hidden")).toBe("false");

  rerender(page("en"));
  expect(within(header).getByRole("button", { name: `${providerName} · ${count} models`, expanded: true })).toBe(expand);
  rerender(page("zh"));
  expect(within(header).getByRole("button", { name: `${providerName} · ${count} 个模型`, expanded: true })).toBe(expand);

  const providerSwitch = within(header).getByRole("switch");
  fireEvent.click(providerSwitch);
  await waitFor(() => expect(providerSwitch.getAttribute("aria-checked")).toBe("false"));
  expect(expand.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(within(header).getByRole("button", { name: /^拖动调整/ }));
  expect(expand.getAttribute("aria-expanded")).toBe("true");

  fireEvent.click(header);
  expect(models.getAttribute("aria-hidden")).toBe("true");
  fireEvent.click(expand.firstElementChild!);
  expect(expand.getAttribute("aria-expanded")).toBe("true");
  expect(models.getAttribute("aria-hidden")).toBe("false");
});

it("reorders filtered provider cards while preserving hidden providers and keeping the order local", async () => {
  window.localStorage.removeItem("omp.providerDisplayOrder");
  window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const model = { ...readModel(), providers: [
    { ...gateway(), id: "first", name: "Visible first" },
    { ...gateway(), id: "hidden", name: "Hidden" },
    { ...gateway(), id: "last", name: "Visible last" },
  ] };
  const client = fakeClient(PROBE_OK, model);
  const { container } = render(<PreviewModeProvider switchEnabled><ModelConfigPage client={client} /></PreviewModeProvider>);
  try {
    await screen.findAllByRole("button", { name: "编辑供应商" });
    fireEvent.change(container.querySelector(".mr-toolbar input")!, { target: { value: "Visible" } });
    const rows = [...container.querySelectorAll<HTMLElement>(".pv-card")];
    expect(rows.map(row => row.dataset.id)).toEqual(["first", "last"]);
    dragList(rows, 0, 1, 8, ".pv-drag");
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem("omp.providerDisplayOrder")!)).toEqual(["last", "hidden", "first"]));
    expect([...container.querySelectorAll<HTMLElement>(".pv-card")].map(row => row.dataset.id)).toEqual(["last", "first"]);
    expect(client.command).not.toHaveBeenCalled();
  } finally {
    window.localStorage.removeItem("omp.providerDisplayOrder");
  }
});

const PROBE_OK: ModelDiscoveryResult = {
  ok: true,
  found: 3,
  usable: 3,
  models: [
    { id: "fresh", name: "Fresh One", contextWindow: 200_000 },
    { id: "glm-5", name: "GLM-5" },
    { id: "kept", name: "Kept" },
  ],
  latencyMs: 42,
  detail: "探测成功 · 发现 3 个模型 · HTTP 200",
};

function fakeClient(probe: ModelDiscoveryResult | Error = PROBE_OK, modelConfig?: ModelConfigReadModel): StudioClient & {
  readonly query: ReturnType<typeof vi.fn>;
  readonly command: ReturnType<typeof vi.fn>;
} {
  const query = vi.fn(async (name: string, input: import("@omp-studio/client-contract").ModelAdaptationInput) => {
    if (name === "models.adaptation.resolve") {
      const result = previewModelAdaptation(input);
      if (input.modelId !== "glm-5") return result;
      return { ...result, values: { ...result.values, contextWindow: 131072 }, sources: { ...result.sources, contextWindow: { source: "catalog", catalogVersion: "demo-v1" } } };
    }
    if (name === "models.get") return modelConfig ?? readModel();
    if (name === "agents.definitions.get") {
      return {
        agents: [],
        warnings: [],
        builtinToolNames: [],
        roleAliases: [],
        projectScopeAvailable: false,
        generatedAt: T0,
      };
    }
    throw new Error(`unexpected query ${name}`);
  });
  const command = vi.fn(async (commandName: string) => ({
    commandName,
    requestId: `req-${commandName}` as CommandRequestId,
    status: "accepted" as const,
    acceptedAt: T0,
  }));
  const subscribe = vi.fn((filter: { readonly requestId?: string }, cb: (event: { kind: string; receipt: CommandReceipt }) => void) => {
    const requestId = (filter.requestId ?? "req") as CommandRequestId;
    queueMicrotask(() => {
      cb({
        kind: "command.receipt",
        receipt: {
          requestId,
          commandName: "models.provider.probe",
          status: probe instanceof Error ? "failed" : "completed",
          ...(probe instanceof Error
            ? { error: { code: "UNAVAILABLE", message: probe.message } }
            : { result: probe }),
          observedAt: T0,
        } as unknown as CommandReceipt,
      });
    });
    return () => undefined;
  });
  return { query, command, bootstrap: vi.fn(), subscribe, close: vi.fn() } as unknown as StudioClient & {
    readonly query: ReturnType<typeof vi.fn>;
    readonly command: ReturnType<typeof vi.fn>;
  };
}

it("shows cached providers during revalidation, then applies the new authoritative roster", async () => {
  const client = fakeClient();
  const model = { ...readModel(), availability: { status: "verified", source: "runtime" } } as const;
  const next = Promise.withResolvers<ModelConfigReadModel>();
  const models = vi.fn().mockResolvedValueOnce(model).mockReturnValue(next.promise);
  client.query.mockImplementation(async name => name === "models.get" ? models() : { agents: [] });
  bindConnectionReads(client, { subscribe: () => () => {} } as unknown as StudioClient);
  const page = <ModelConfigPage client={client} sessionId="same" workspaceId="project" runtimeAvailable />;
  const first = render(page);
  await screen.findByText("Company Gateway");
  first.unmount();
  const second = render(page);
  expect(screen.getByText("Company Gateway")).toBeTruthy();
  expect(second.container.querySelector(".pv-list.is-pending")).toBeNull();
  expect(models).toHaveBeenCalledTimes(2);
  next.resolve({ ...model, contentHash: "updated", providers: [{ ...gateway(), name: "Updated Gateway" }] });
  await screen.findByText("Updated Gateway");
  expect(client.command).not.toHaveBeenCalled();
  expect(client.query.mock.calls.filter(([name]) => name === "agents.definitions.get")).toHaveLength(2);
});

it("keeps unverified providers neutral and re-reads the attached Runtime after a draft refresh", async () => {
  const offline = { ...gateway(), status: "offline" as const, models: [] };
  const cold: ModelConfigReadModel = { ...readModel(), providers: [offline], availableModels: [], availability: { status: "unverified", source: "none" } };
  const client = fakeClient(PROBE_OK, cold);
  bindConnectionReads(client, { subscribe: () => () => {} } as unknown as StudioClient);
  const receipt = Promise.withResolvers<void>();
  client.command.mockImplementation(async () => {
    await receipt.promise;
    return { requestId: "refresh" };
  });
  const page = (language: "en" | "zh", connected = false) => <I18nProvider forcedLanguage={language}>
    <ModelConfigPage client={client} workspaceId="project" sessionId={connected ? "attached" : undefined} runtimeAvailable={connected} />
  </I18nProvider>;
  const view = render(page("zh"));
  expect(await screen.findByText("未验证")).toBeTruthy();
  expect(screen.queryByText(/0 个可用|离线/)).toBeNull();
  expect(view.container.querySelector(".pv-card.is-error")).toBeNull();
  view.rerender(page("en"));
  expect(screen.getByText("Unverified")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Refresh model status" })).toBeTruthy();
  view.rerender(page("zh"));
  fireEvent.click(screen.getByRole("button", { name: "刷新模型状态" }));
  expect(client.command).toHaveBeenCalledWith("models.discovery.refresh", {});
  const verified = { status: "verified", source: "runtime", sessionId: "attached" } as const;
  const pending = Promise.withResolvers<ModelConfigReadModel>();
  const read = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue({ ...readModel(), availability: { ...verified, total: 1 } });
  client.query.mockImplementation(async name => name === "models.get" ? read() : { agents: [] });
  view.rerender(page("zh", true));
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  receipt.resolve();
  expect(await screen.findByText(/1 个可用/)).toBeTruthy();
  pending.resolve(cold);
  await waitFor(() => expect(screen.queryByText("未验证")).toBeNull());
  expect(screen.getByRole("button", { name: "刷新授权目录" })).toBeTruthy();
});

it("distinguishes verified empty results from connection failures and disabled providers", async () => {
  const providers = (["offline", "connection-failed", "disabled"] as const).map((status, index) => ({
    ...gateway(), id: `gateway${index}`, status, enabled: status !== "disabled", models: [],
  }));
  const client = fakeClient(PROBE_OK, { ...readModel(), providers, availableModels: [], availability: { status: "verified", source: "runtime", total: 0 } });
  render(<I18nProvider forcedLanguage="en"><ModelConfigPage client={client} /></I18nProvider>);
  expect(await screen.findByText("No available models")).toBeTruthy();
  expect(screen.getByText("Connection failed")).toBeTruthy();
  expect(screen.getByText(/3 providers · 0 available/)).toBeTruthy();
  expect(screen.queryByText("Offline")).toBeNull();
});

it("allows a disabled native provider to be enabled again on its own card", async () => {
  const provider: ModelProviderRecord = {
    id: "local", name: "Local", source: "runtime", status: "disabled", statusDetail: "Disabled",
    api: "", enabled: false, local: true, auth: { type: "none", hasSecret: false }, models: [],
  };
  const client = fakeClient(PROBE_OK, { ...readModel(), providers: [provider], availableModels: [] });
  render(<I18nProvider forcedLanguage="en"><ModelConfigPage client={client} /></I18nProvider>);
  const toggle = await screen.findByRole("switch", { name: "Enable Local" });
  const card = within(toggle.closest(".pv-card") as HTMLElement);
  expect(card.getByText("Disabled")).toBeTruthy();
  fireEvent.click(toggle);
  await waitFor(() => expect(client.command).toHaveBeenCalledWith("models.provider.setEnabled", { id: "local", enabled: true }));
  expect(card.queryByText("Disabled")).toBeNull();
  expect(card.getByText("Unverified")).toBeTruthy();
  expect(card.getByRole("switch", { name: "Disable Local" })).toBe(toggle);
});

it("refreshes a connected provider through its own session and reports a failed refresh without losing the roster", async () => {
  const client = fakeClient(new Error("Catalog temporarily unavailable"), {
    ...readModel(), availability: { status: "verified", source: "runtime", sessionId: "live", total: 1 },
  });
  const capabilities = { capabilities: [{ id: "models.available.refresh", grade: "stable" }] } as ClientBootstrap["capabilityManifest"];
  render(<I18nProvider forcedLanguage="en"><ModelConfigPage client={client} sessionId="live" runtimeAvailable capabilities={capabilities} /></I18nProvider>);
  await screen.findByText("Company Gateway");
  fireEvent.click(screen.getByRole("button", { name: "Refresh authorized models" }));
  expect(await screen.findByText("Catalog temporarily unavailable")).toBeTruthy();
  expect(client.command).toHaveBeenCalledWith("models.available.refresh", { sessionId: "live" });
  expect(screen.getByText("Company Gateway")).toBeTruthy();
  expect(screen.queryByText("Offline")).toBeNull();
});

it("uses one legacy model read for an unverified connected roster across tab changes", async () => {
  const client = fakeClient(PROBE_OK, { ...readModel(), availability: { status: "unverified", source: "none" } });
  Object.assign(client, { getState: () => ({ commands: {
    "req-runtime.models.list": { status: "completed", result: { result: { models: [], total: 0 } } },
  } }) });
  render(<ModelConfigPage client={client} sessionId="old" runtimeAvailable />);
  await waitFor(() => expect(client.command).toHaveBeenCalledWith("runtime.models.list", { limit: 200 }));
  fireEvent.click(document.getElementById("mcTabRoles")!);
  await screen.findByRole("tabpanel", { name: /角色/ });
  fireEvent.click(document.getElementById("mcTabProviders")!);
  await screen.findByText("Company Gateway");
  expect(client.command.mock.calls.filter(([name]) => name === "runtime.models.list")).toHaveLength(1);
});

it("saves only the edited global provider limit from the main form while a session override is active", async () => {
  const key = "providers.maxInFlightRequests";
  const client = fakeClient();
  const capabilities = { capabilities: ["runtime.settings.get", "runtime.settings.set"].map(id => ({ id, grade: "stable" })) } as ClientBootstrap["capabilityManifest"];
  Object.assign(client, { getState: () => ({ commands: {
    "req-runtime.settings.get": { status: "completed", result: { values: { [key]: { gateway: 1 } }, activation: { configured: { [key]: { gateway: 4, other: 2 } }, providerPlanLimits: { gateway: 8 } } } },
    "req-runtime.settings.set": { status: "completed", result: { value: { gateway: 7, other: 2 }, effectiveValue: { gateway: 1 } } },
  } }) });
  render(<ModelConfigPage client={client} sessionId="owner" runtimeAvailable capabilities={capabilities} />);
  const edit = () => screen.findByRole("button", { name: "编辑供应商" });
  fireEvent.click(await edit());
  const input = await screen.findByLabelText<HTMLInputElement>("全局并发上限");
  expect(input.placeholder).toBe("套餐上限 8");
  expect(screen.getByText(/清空后仍使用套餐上限/)).toBeTruthy();
  await waitFor(() => expect(input.value).toBe("4"));
  fireEvent.change(input, { target: { value: "7" } });
  fireEvent.click(screen.getByRole("button", { name: /保存修改/ }));
  await waitFor(() => expect(screen.queryByLabelText("全局并发上限")).toBeNull());
  expect(client.command).toHaveBeenCalledWith("runtime.settings.set", { key, providerId: "gateway", value: { gateway: 7 }, persist: true });
  expect(client.command.mock.calls.some(([name]) => name === "models.yml.write" || name === "models.provider.upsert")).toBe(false);
  fireEvent.click(await edit());
  expect((await screen.findByLabelText<HTMLInputElement>("全局并发上限")).value).toBe("7");
});

it.each([true, false])("ends editor sign-in when leaving before the code arrives=%s", async leaveEarly => {
  const code = Promise.withResolvers<void>();
  const providerId = "github-copilot";
  const name = "GitHub Copilot";
  const userCode = "ABCD-1234";
  const url = "https://github.com/login/device";
  const configuredProvider = { ...gateway(), id: providerId, name, auth: { type: "oauth" as const, hasSecret: false }, models: [] };
  const client = fakeClient(PROBE_OK, { ...readModel(), providers: [configuredProvider] });
  const provider: ModelAuthProvider = { id: providerId, name, kind: "oauth", available: true, authenticated: false, credentials: [] };
  const read = client.query.getMockImplementation() as (name: string, input: unknown) => Promise<unknown>;
  client.query.mockImplementation(async (name, input) => {
    if (name === "models.auth.providers.read") return { sessionId: "owner", providers: [provider] };
    if (name === "models.auth.deviceCode.read") {
      await code.promise;
      return { deviceCode: { userCode, url } };
    }
    return read(name, input);
  });
  const capabilities = { capabilities: ["models.auth.providers.read", "models.auth.login", "models.auth.deviceCode.read"]
    .map(id => ({ id, grade: "stable" })) } as ClientBootstrap["capabilityManifest"];
  let onLoginReceipt: ((event: ClientEvent) => void) | undefined;
  const subscribe = client.subscribe;
  vi.spyOn(client, "subscribe").mockImplementation((filter, listener) => {
    if (filter.scope === "command" && filter.requestId === "req-models.auth.login") {
      onLoginReceipt = listener;
      return () => {};
    }
    return subscribe(filter, listener);
  });
  vi.stubGlobal("ompStudioChrome", { openUrl: vi.fn(async () => {}) });
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}>
    <ModelConfigPage client={client} sessionId="owner" runtimeAvailable capabilities={capabilities} />
  </I18nProvider>;
  const { rerender } = render(page("zh"));
  fireEvent.click(await screen.findByRole("button", { name: "编辑供应商" }));
  const signIn = await screen.findByRole("button", { name: "登录" });
  await waitFor(() => expect((signIn as HTMLButtonElement).disabled).toBe(false));
  const box = signIn.closest(".auth-box") as HTMLElement;
  fireEvent.click(signIn);

  await waitFor(() => expect(client.query).toHaveBeenCalledWith("models.auth.deviceCode.read", expect.anything()));
  if (leaveEarly) {
    fireEvent.click(screen.getByRole("button", { name: "返回" }));
    const login = client.command.mock.calls.find(([name]) => name === "models.auth.login")![1];
    expect(login).toEqual({ sessionId: "owner", providerId, attemptId: expect.any(String) });
    await waitFor(() => expect(client.command).toHaveBeenCalledWith("models.auth.cancel", login));
    await act(async () => code.resolve());
    expect(screen.queryByText(userCode)).toBeNull();
  } else {
    await act(async () => code.resolve());
    expect(await within(box).findByText(userCode)).toBeTruthy();
    expect(within(box).getByText(/剩余 \d+:\d+/)).toBeTruthy();
    rerender(page("en"));
    expect(within(box).getByRole("link", { name: "Open without copying" }).getAttribute("href")).toBe(url);
    rerender(page("zh"));
    expect(within(box).getByRole("button", { name: "取消登录" })).toBeTruthy();
  }
  await act(async () => onLoginReceipt?.({
    kind: "command.receipt",
    receipt: { requestId: "req-models.auth.login", status: "completed", result: { providerId, authenticated: false, cancelled: true } },
  } as ClientEvent));
  expect(within(box).queryByText(userCode)).toBeNull();
});

it("configures OpenCode Go from the provider editor and keeps a saved key when the catalog needs a retry", async () => {
  const providerId = "opencode-go";
  const configuredProvider = { ...gateway(), id: providerId, name: "OpenCode Go", auth: { type: "oauth" as const, hasSecret: false }, models: [] };
  const client = fakeClient(PROBE_OK, { ...readModel(), providers: [configuredProvider] });
  const provider: ModelAuthProvider = { id: providerId, name: "OpenCode Go", kind: "api-key", available: true, authenticated: false, credentials: [] };
  const read = client.query.getMockImplementation() as (name: string, input: unknown) => Promise<unknown>;
  client.query.mockImplementation(async (name, input) => name === "models.auth.providers.read"
    ? { sessionId: "owner", providers: [provider] }
    : read(name, input));
  const capabilities = { capabilities: ["models.auth.providers.read", "models.auth.login", "models.auth.key.set", "models.provider.roster.refresh"]
    .map(id => ({ id, grade: "stable" })) } as ClientBootstrap["capabilityManifest"];
  const commands: Record<string, CommandReceipt> = {};
  let catalogAttempts = 0;
  Object.assign(client, { getState: () => ({ commands }) });
  client.command.mockImplementation(async (commandName: "models.auth.key.set" | "models.provider.roster.refresh" | "runtime.models.list") => {
    if (commandName === "runtime.models.list") throw new Error("Runtime models are unavailable in this workspace");
    const requestId = `open-code-${Object.keys(commands).length}` as CommandRequestId;
    let result: ModelAuthProvidersResult | ModelProviderRoster;
    if (commandName === "models.auth.key.set") {
      result = { sessionId: "owner", providers: [{ ...provider, authenticated: true }] };
    } else {
      const failed = ++catalogAttempts === 1;
      result = { providerId, models: [], authenticated: true, authoritative: true, status: failed ? "error" : "ready", ...(failed ? { error: "Gateway timed out" } : {}) };
    }
    commands[requestId] = { requestId, commandName, status: "completed", result, observedAt: T0 };
    return { requestId };
  });
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}>
    <ModelConfigPage client={client} sessionId="owner" runtimeAvailable capabilities={capabilities} />
  </I18nProvider>;
  const { rerender } = render(page("zh"));
  fireEvent.click(await screen.findByRole("button", { name: "编辑供应商" }));
  fireEvent.click(await screen.findByRole("button", { name: "配置 API Key" }));
  const input = await screen.findByLabelText<HTMLInputElement>("API Key");
  expect(input.type).toBe("password");
  expect(screen.getByRole("link", { name: "打开 OpenCode 控制台" }).getAttribute("href")).toBe("https://opencode.ai/auth");
  fireEvent.change(input, { target: { value: "test-go-key" } });
  fireEvent.click(screen.getByRole("button", { name: "保存 API Key" }));
  expect(await screen.findByText("API Key 已保存。")).toBeTruthy();
  expect(await screen.findByText("Gateway timed out")).toBeTruthy();
  expect(input.value).toBe("");

  rerender(page("en"));
  expect(screen.getByText("API key saved.")).toBeTruthy();
  expect(screen.getByText("Could not refresh the model catalog.")).toBeTruthy();
  expect(screen.getByText("Gateway timed out")).toBeTruthy();
  rerender(page("zh"));

  fireEvent.click(screen.getByRole("button", { name: "检查模型目录" }));
  expect(await screen.findByText("目录未返回可用模型。")).toBeTruthy();
  expect(screen.getByText("API Key 已保存。")).toBeTruthy();
  expect(client.command.mock.calls.filter(([name]) => name !== "runtime.models.list")).toEqual([
    ["models.auth.key.set", { sessionId: "owner", providerId, apiKey: "test-go-key" }],
    ["models.provider.roster.refresh", { sessionId: "owner", providerId }],
    ["models.provider.roster.refresh", { sessionId: "owner", providerId }],
  ]);
});

it("keeps the OpenCode Zen key draft through a live language switch in preview", async () => {
  const client = fakeClient();
  window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}>
    <PreviewModeProvider switchEnabled><ModelConfigPage client={client} /></PreviewModeProvider>
  </I18nProvider>;
  const { rerender } = render(page("zh"));
  // The providers tab folds the native roster by default.
  fireEvent.click(await screen.findByRole("heading", { name: /原生供应商目录/ }));
  selectOption(await screen.findByRole("combobox", { name: "原生供应商" }), /OpenCode Zen/);
  const input = screen.getByLabelText<HTMLInputElement>("API Key");
  fireEvent.change(input, { target: { value: "test-zen-key" } });
  rerender(page("en"));
  expect(screen.getByRole("heading", { name: "Configure API Key" })).toBeTruthy();
  expect(input.value).toBe("test-zen-key");
  rerender(page("zh"));
  expect(screen.getByRole("heading", { name: "配置 API Key" })).toBeTruthy();
  expect(input.value).toBe("test-zen-key");
  fireEvent.click(screen.getByRole("button", { name: "保存 API Key" }));
  expect(await screen.findByText("可用模型 1 个")).toBeTruthy();
  expect(input.value).toBe("");
  expect(client.command).not.toHaveBeenCalled();
});

it("keeps an assigned model neutral until the Runtime returns a complete catalog", async () => {
  const cold: ModelConfigReadModel = {
    ...readModel(), availableModels: [], availability: { status: "unverified", source: "none" },
    roles: [{ id: "default", alias: "@default", name: "Default", desc: "", builtin: true, primary: "local/demo", scope: "global" }],
  };
  const client = fakeClient(PROBE_OK, cold);
  const page = (language: "zh" | "en", sessionId?: string) => <I18nProvider forcedLanguage={language}>
    <ModelConfigPage client={client} sessionId={sessionId} />
  </I18nProvider>;
  const view = render(page("zh"));
  fireEvent.click(document.getElementById("mcTabRoles")!);
  const picker = await screen.findByRole("button", { name: "主模型" });
  expect(picker.textContent).toContain("未验证");
  expect(picker.textContent).toContain("local/demo");
  fireEvent.click(picker);
  expect(await screen.findByRole("option", { name: /local\/demo.*未验证/ })).toBeTruthy();
  view.rerender(page("en"));
  expect(picker.textContent).toContain("Unverified");
  expect(screen.getByRole("option", { name: /local\/demo.*Unverified/ })).toBeTruthy();
  view.rerender(page("zh"));
  fireEvent.keyDown(picker, { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "编辑 Default" }));
  const editor = await screen.findByRole("button", { name: "主模型" });
  expect(editor.textContent).toContain("未验证");
  client.query.mockImplementation(async name => name === "models.get"
    ? { ...cold, availability: { status: "verified", source: "runtime", total: 0 } } : { agents: [] });
  view.rerender(page("zh", "attached"));
  await waitFor(() => expect(screen.getByRole("button", { name: "主模型" }).textContent).toContain("不可用"));
  expect(client.command).not.toHaveBeenCalled();
});

it("keeps an unavailable role model editable and saves its replacement through the native role command", async () => {
  window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const config: ModelConfigReadModel = {
    ...readModel(),
    roles: [{ id: "default", alias: "@default", name: "Default", desc: "", builtin: true, primary: "stopped/old", scope: "global", issue: { kind: "provider-down", detail: "本地服务未运行" } }],
    availableModels: [{ provider: "gateway", id: "kept", selector: "gateway/kept", name: "Kept", reasoning: false }],
  };
  const client = fakeClient(PROBE_OK, config);
  render(<PreviewModeProvider switchEnabled><ModelConfigPage client={client} /></PreviewModeProvider>);
  fireEvent.click(document.getElementById("mcTabRoles")!);
  const row = (await screen.findByRole("button", { name: "编辑 Default" })).closest(".role-row") as HTMLElement;
  expect(within(row).getByText("不可用")).toBeTruthy();
  const picker = within(row).getByRole("button", { name: "主模型" });
  expect(picker.hasAttribute("disabled")).toBe(false);
  fireEvent.click(picker);
  expect(await screen.findByRole("option", { name: /stopped\/old/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("option", { name: /Kept/ }));
  await waitFor(() => expect(client.command).toHaveBeenCalledWith("models.roles.set", { roleId: "default", selector: "gateway/kept" }));
});

it.each([false, true])("edits and restores transcript roles across language changes without writing YAML (preview: %s)", async preview => {
  window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, preview ? "1" : "0");
  const config: ModelConfigReadModel = {
    ...readModel(),
    roles: [{ id: "default", alias: "@default", name: "Default", desc: "", builtin: true, primary: "gateway/kept", scope: "global" }],
    availableModels: [{ provider: "gateway", id: "kept", selector: "gateway/kept", name: "Kept", reasoning: false }],
  };
  const client = fakeClient(PROBE_OK, config);
  const capabilities = { capabilities: ["runtime.views.workbenchRead", "session.modelRoles.get", "session.modelRoles.set", "session.modelRoles.restore", "session.modelRoleStorage.set"].map(id => ({ id, grade: "stable" })) } as ClientBootstrap["capabilityManifest"];
  const inherited = { storage: "global", storageSource: "global", target: "session", preset: "coding", roles: { default: "gateway/kept" }, overrides: {} };
  client.query.mockImplementation(async name => name === "models.get" ? config : name === "session.modelRoles.get" ? inherited : { agents: [] });
  vi.mocked(client.subscribe).mockImplementation((scope, listener) => {
    if (scope.scope === "command") {
      const result = scope.requestId.endsWith(".restore") ? inherited : { ...inherited, roles: {}, overrides: { default: null } };
      queueMicrotask(() => listener({ kind: "command.receipt", receipt: { requestId: scope.requestId, status: "completed", result: { result } } } as unknown as ClientEvent));
    }
    return () => {};
  });
  const page = (lang: "zh" | "en") => <I18nProvider forcedLanguage={lang}><PreviewModeProvider switchEnabled>
    <ModelConfigPage client={client} sessionId="one" runtimeAvailable capabilities={capabilities} />
  </PreviewModeProvider></I18nProvider>;
  const view = render(page("zh"));
  fireEvent.click(await screen.findByRole("tab", { name: /角色/ }));
  if (preview) fireEvent.click(await screen.findByRole("button", { name: "仅此会话" }));
  else {
    expect(await screen.findByText(/使用预设 coding/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "全局", pressed: true })).toBeTruthy();
  }
  const row = (await screen.findByRole("button", { name: "编辑 Default" })).closest(".role-row") as HTMLElement;
  fireEvent.click(within(row).getByRole("button", { name: "主模型" }));
  fireEvent.click(await screen.findByRole("option", { name: /自动选择/ }));
  await screen.findByRole("button", { name: "恢复 Default 的继承值" });
  view.rerender(page("en"));
  expect(screen.getByRole("button", { name: "Restore inherited Default assignment" })).toBeTruthy();
  view.rerender(page("zh"));
  fireEvent.click(screen.getByRole("button", { name: "恢复 Default 的继承值" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "恢复 Default 的继承值" })).toBeNull());
  if (preview) {
    expect(client.query).not.toHaveBeenCalled();
    expect(client.command).not.toHaveBeenCalled();
  } else {
    expect(client.command.mock.calls).toEqual([
      ["session.modelRoles.set", { sessionId: "one", roles: { default: null } }],
      ["session.modelRoles.restore", { sessionId: "one", roleId: "default" }],
    ]);
    expect(config.roles[0]?.primary).toBe("gateway/kept");
  }
});

it("does not reuse a previous transcript's roles on a legacy Runtime or write session values to global YAML", async () => {
  const config = { ...readModel(), modelRoleStorage: "session" as const,
    roles: [{ id: "default", alias: "@default", name: "Default", desc: "", builtin: true, primary: "", scope: "global" as const }] };
  const client = fakeClient(PROBE_OK, config);
  const capabilities = { capabilities: ["runtime.views.workbenchRead", "session.modelRoles.get", "session.modelRoles.set"].map(id => ({ id, grade: "stable" })) } as ClientBootstrap["capabilityManifest"];
  const old = Promise.withResolvers<unknown>();
  client.query.mockImplementation(async name => name === "models.get" ? config : name === "session.modelRoles.get" ? old.promise : { agents: [] });
  const view = render(<ModelConfigPage client={client} sessionId="one" runtimeAvailable capabilities={capabilities} />);
  fireEvent.click(document.getElementById("mcTabRoles")!);
  await waitFor(() => expect(client.query).toHaveBeenCalledWith("session.modelRoles.get", { sessionId: "one" }));
  view.rerender(<ModelConfigPage client={client} sessionId="two" runtimeAvailable />);
  await act(async () => { old.resolve({ storage: "session", target: "session", overrides: { default: "private/one" }, roles: { default: "private/one" } }); });
  expect((await screen.findByRole("button", { name: "主模型" })).hasAttribute("disabled")).toBe(true);
  expect(screen.queryByText(/private\/one/)).toBeNull();
  expect(client.query.mock.calls.filter(([name]) => name === "session.modelRoles.get")).toHaveLength(1);
  expect(client.command).not.toHaveBeenCalled();
});

it("clears an explicit role assignment to native auto-selection", async () => {
  window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const config: ModelConfigReadModel = {
    ...readModel(),
    roles: [{ id: "default", alias: "@default", name: "Default", desc: "", builtin: true, primary: "gateway/kept", scope: "global" }],
    availableModels: [{ provider: "gateway", id: "kept", selector: "gateway/kept", name: "Kept", reasoning: false }],
  };
  const client = fakeClient(PROBE_OK, config);
  render(<PreviewModeProvider switchEnabled><ModelConfigPage client={client} /></PreviewModeProvider>);
  fireEvent.click(document.getElementById("mcTabRoles")!);
  const row = (await screen.findByRole("button", { name: "编辑 Default" })).closest(".role-row") as HTMLElement;
  fireEvent.click(within(row).getByRole("button", { name: "主模型" }));
  fireEvent.click(await screen.findByRole("option", { name: /自动选择/ }));
  await waitFor(() => expect(client.command).toHaveBeenCalledWith("models.roles.set", { roleId: "default", selector: "" }));
});

it("searches and replaces an unavailable preview model with the keyboard without writing to Host", async () => {
  window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const client = fakeClient();
  const { container } = render(<PreviewModeProvider switchEnabled><ModelConfigPage client={client} /></PreviewModeProvider>);
  fireEvent.click(document.getElementById("mcTabRoles")!);
  const rolePanel = await screen.findByRole("tabpanel", { name: /角色/ });
  await waitFor(() => expect(rolePanel.hidden).toBe(false), { container: rolePanel });
  const roleControls = within(rolePanel);
  const row = roleControls.getByRole("button", { name: "编辑 Designer" }).closest(".role-row") as HTMLElement;
  fireEvent.click(within(row).getByRole("button", { name: "主模型" }));
  const defaultRow = roleControls.getByRole("button", { name: "编辑 Default" }).closest(".role-row") as HTMLElement;
  const defaultPicker = within(defaultRow).getByRole("button", { name: "主模型" });
  fireEvent.mouseDown(defaultPicker);
  fireEvent.click(defaultPicker);
  expect(screen.getAllByRole("listbox")).toHaveLength(1);
  const designerPicker = within(row).getByRole("button", { name: "主模型" });
  fireEvent.mouseDown(designerPicker);
  fireEvent.click(designerPicker);
  const search = await screen.findByRole("combobox", { name: "搜索模型或供应商…" });
  fireEvent.change(search, { target: { value: "openai gpt-5.2" } });
  expect(screen.getAllByRole("option")).toHaveLength(2);
  fireEvent.keyDown(search, { key: "Enter" });
  await waitFor(() => expect(within(row).queryByText("不可用")).toBeNull());
  expect(within(row).getByRole("button", { name: "主模型" }).textContent).toContain("GPT-5.2");
  expect(client.command).not.toHaveBeenCalled();
  fireEvent.click(roleControls.getByRole("button", { name: "编辑 Designer" }));
  await waitFor(async () => expect(plainText(await yamlCardText(container, "designer"))).toContain("openai/gpt-5.2"));
});

it("updates the catalog from the model navigation without a duplicate evaluation tab", async () => {
  window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const client = fakeClient(PROBE_OK, {
    ...readModel(),
    catalog: { version: "old-version", upstreamCommit: "old", source: "builtin" },
  });
  vi.mocked(client.subscribe).mockImplementation((scope, listener) => {
    if (scope.scope === "command") {
      queueMicrotask(() => listener({
        kind: "command.receipt",
        receipt: {
          requestId: scope.requestId,
          commandName: "models.catalog.refresh",
          status: "completed",
          result: { updated: true, catalog: { version: "new-version", upstreamCommit: "new", source: "updated" }, message: "模型目录已更新" },
          observedAt: T0,
        },
      } as unknown as ClientEvent));
    }
    return () => undefined;
  });
  render(<PreviewModeProvider switchEnabled><ModelConfigPage client={client} /></PreviewModeProvider>);

  expect(await screen.findByText("old-version")).toBeTruthy();
  expect(screen.queryByRole("tab", { name: "基准测试" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "检查并更新目录" }));
  expect(await screen.findByText("new-version")).toBeTruthy();
  expect(client.command).toHaveBeenCalledWith("models.catalog.refresh", {});
});

it("keeps catalog updates local in unmarked preview mode", async () => {
  const url = window.location.href;
  window.history.replaceState({}, "", "?marks=off");
  window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const client = fakeClient();
  try {
    render(<PreviewModeProvider switchEnabled><ModelConfigPage client={client} /></PreviewModeProvider>);
    expect(await screen.findByText("2026.10")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "检查并更新目录" }));
    expect(client.command).not.toHaveBeenCalled();
    expect(screen.queryByText("演示模式：已模拟目录更新，当前草稿和真实配置保持不变。")).toBeNull();
  } finally {
    window.history.replaceState({}, "", url);
  }
});

it("manages search credentials only in the provider library and keeps preview local", async () => {
  window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const client = fakeClient();
  render(<PreviewModeProvider switchEnabled><ModelConfigPage client={client} /></PreviewModeProvider>);
  fireEvent.click(await screen.findByRole("tab", { name: /网络搜索/ }));
  // Wait for the tab's lazy chunk before starting the DOM query's timeout.
  await act(async () => { await import("./models/WebSearchPanel"); });
  const providerName = await screen.findByText("Exa", { selector: ".wsx-pool-row .wsx-provider-name" });
  expect(screen.queryByText("搜索凭据")).toBeNull();
  const row = providerName.closest(".wsx-pool-row") as HTMLElement;
  expect(within(row).getByText("免凭证")).toBeTruthy();
  fireEvent.click(await within(row).findByRole("button", { name: "配置凭证" }));
  const modal = screen.getByRole("dialog", { name: "配置 Exa 凭证" });
  const input = within(modal).getByLabelText("API 密钥") as HTMLInputElement;
  expect(input.type).toBe("password");
  expect(within(modal).queryByRole("button", { name: "登录" })).toBeNull();
  fireEvent.change(input, { target: { value: "preview-key" } });
  fireEvent.click(within(modal).getByRole("button", { name: "保存密钥" }));
  await waitFor(() => expect(within(modal).getByText("已就绪")).toBeTruthy());
  expect(input.value).toBe("");
  expect(within(row).getByText("已就绪")).toBeTruthy();
  fireEvent.click(within(modal).getByRole("button", { name: "删除凭据 API key" }));
  await waitFor(() => expect(within(row).getByText("免凭证")).toBeTruthy());
  expect(client.command).not.toHaveBeenCalled();
});

async function openEditor(options: { preview?: boolean; client?: StudioClient; modelConfig?: ModelConfigReadModel } = {}) {
  window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, options.preview ? "1" : "0");
  const client = options.client ?? fakeClient(PROBE_OK, options.modelConfig);
  const view = render(
    <PreviewModeProvider switchEnabled>
      <ModelConfigPage client={client} />
    </PreviewModeProvider>,
  );
  const edit = await screen.findAllByRole("button", { name: "编辑供应商" });
  fireEvent.click(edit[0] as HTMLElement);
  await screen.findByRole("button", { name: /自动获取模型/ }, { timeout: 3000 });
  return {
    client: client as ReturnType<typeof fakeClient>,
    container: view.container,
  };
}

/**
 * The card renders CodeMirror into a portal, so read the visible document from
 * the in-flow holder (the editor host inside it carries the aria-label) instead
 * of from the React tree.
 */
async function yamlCard(container: HTMLElement, title: string): Promise<HTMLElement> {
  return await waitFor(() => {
    const holder = Array.from(container.querySelectorAll<HTMLElement>(".st-holder"))
      .find((node) => node.querySelector(`.st-editor[aria-label="${title}"]`));
    const card = holder?.querySelector<HTMLElement>(".yml-card");
    if (!card) throw new Error(`YAML card ${title} is not mounted yet`);
    return card;
  });
}

async function yamlCardText(container: HTMLElement, title: string): Promise<string> {
  const card = await yamlCard(container, title);
  return card.querySelector(".cm-content")?.textContent ?? "";
}

function plainText(value: string): string {
  return value.replace(/\s+/g, " ");
}

describe("ModelConfigPage 自动获取模型", () => {
  it("probes an unsaved Auth Gateway transport without persisting the provider", async () => {
    const { client, container } = await openEditor();
    const advanced = container.querySelector<HTMLDetailsElement>("details.mp-advanced")!;
    advanced.open = true;
    const transport = Array.from(advanced.querySelectorAll(".field")).find(field => field.textContent?.includes("Transport"))!;
    selectOption(within(transport as HTMLElement).getByRole("combobox"), "pi-native");
    fireEvent.click(screen.getByRole("button", { name: /自动获取模型/ }));
    await waitFor(() => expect(client.command).toHaveBeenCalledWith("models.provider.probe", expect.objectContaining({ providerId: "gateway", transport: "pi-native" })));
    expect(client.command.mock.calls.some(([kind]) => kind === "models.yml.write")).toBe(false);
  });

  it("applies gray recommendations to the model draft and the provider YAML save, including provenance", async () => {
    const { client, container } = await openEditor();
    fireEvent.click(screen.getByRole("button", { name: "添加模型" }));
    fireEvent.change(await screen.findByPlaceholderText("如 gpt-example", {}, { timeout: 5000 }), { target: { value: "glm-5" } });
    const context = await screen.findByRole("spinbutton", { name: "上下文窗口" }) as HTMLInputElement;
    await waitFor(() => expect(context.placeholder).toBe("131072"));
    expect(context.value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "保存模型" }));
    await waitFor(async () => expect(plainText(await yamlCardText(container, "gateway"))).toContain("contextWindow: 131072"));
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(client.command).toHaveBeenCalledWith("models.yml.write", expect.objectContaining({
      overlay: expect.objectContaining({ models: expect.arrayContaining([expect.objectContaining({
        id: "glm-5", contextWindow: 131072,
        thinkingConfig: expect.objectContaining({ mode: "effort", defaultLevel: "high" }),
        parameterSources: expect.objectContaining({ contextWindow: expect.objectContaining({ source: "catalog" }) }),
      })]) }),
    })));
  });

  it("re-reads the model catalog when the session or Runtime readiness arrives after mount", async () => {
    // Cold start: the page can mount before the session selection or the
    // Runtime snapshot exist; the Host then answers models.get with the
    // unverified read (empty model list) and the page must re-read on its
    // own instead of staying empty until it is reopened.
    window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
    // No endpointUrl: the card shows statusDetail only when there is no URL to display.
    const gatewayNoUrl = (): ModelProviderRecord => {
      const provider = gateway();
      const { endpointUrl: _ignored, ...rest } = provider;
      void _ignored;
      return rest;
    };
    const cold: ModelConfigReadModel = {
      ...readModel(),
      availableModels: [],
      providers: [{ ...gatewayNoUrl(), statusDetail: "已读取配置；当前 Runtime 可用性未验证", models: [] }],
    };
    const hot: ModelConfigReadModel = {
      ...readModel(),
      providers: [{ ...gatewayNoUrl(), statusDetail: "已从 models.yml 读取" }],
    };
    let current: ModelConfigReadModel = cold;
    const client = fakeClient(PROBE_OK, undefined);
    const delegate = client.query.getMockImplementation() as (name: string, input: unknown) => Promise<unknown>;
    const modelsGetCalls = () => client.query.mock.calls.filter(call => call[0] === "models.get").length;
    client.query.mockImplementation(async (name, input) => name === "models.get" ? current : delegate(name, input));
    const page = (props: { ready: boolean; sessionId?: string }) => (
      <PreviewModeProvider switchEnabled>
        <ModelConfigPage client={client} runtimeAvailable={props.ready} sessionId={props.sessionId} />
      </PreviewModeProvider>
    );
    const view = render(page({ ready: false }));
    try {
      await screen.findAllByRole("button", { name: "编辑供应商" });
      expect(screen.getByText("已读取配置；当前 Runtime 可用性未验证")).toBeTruthy();
      expect(modelsGetCalls()).toBe(1);
      current = hot;
      view.rerender(page({ ready: true, sessionId: "owner" }));
      await waitFor(() => expect(modelsGetCalls()).toBe(2));
      await screen.findByText("已从 models.yml 读取");
      expect(screen.queryByText("已读取配置；当前 Runtime 可用性未验证")).toBeNull();
    } finally {
      window.localStorage.removeItem(PREVIEW_MODE_STORAGE_KEY);
    }
  });

  it("probes the wire API without a discovery type and imports picked models into the draft", async () => {
    const { client } = await openEditor();

    fireEvent.click(screen.getByRole("button", { name: /自动获取模型/ }));

    await waitFor(() => expect(client.command).toHaveBeenCalled());
    const [name, input] = client.command.mock.calls[0] as [string, Record<string, unknown>];
    expect(name).toBe("models.provider.probe");
    expect(input).toEqual({
      providerId: "gateway",
      endpointUrl: "https://gw.example.com/v1",
      api: "openai-completions",
      transport: "direct",
      apiKey: "sk-live",
      headers: { "X-Org-Id": "org-1" },
      advertisedReasoning: true,
    });
    expect(input.discoveryType).toBeUndefined();

    // "kept" is already on the draft, so it is listed but unpicked: 2 of 3.
    const importButton = await screen.findByRole("button", { name: /导入 2 个模型/ });
    expect(screen.getByText("gateway/fresh")).toBeTruthy();
    expect(screen.getAllByText("已存在")).toHaveLength(1);
    // The typed adaptation query supplies the missing catalog parameters.
    expect(screen.getAllByText("目录").length).toBeGreaterThan(0);
    expect(screen.getByText("131k ctx")).toBeTruthy();

    fireEvent.click(importButton);

    expect(await screen.findByText("已加入 2 个模型，保存后写入 models.yml")).toBeTruthy();
    // Import only touches the draft; models.yml is written by the form's submit.
    expect(client.command).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: /导入/ })).toBeNull();
    // The card is derived from the draft, so an imported model shows up twice:
    // once in the model list and once inside the models.yml slice.
    expect(screen.getAllByText("Fresh One").length).toBeGreaterThan(0);
    expect(screen.getAllByText("GLM-5").length).toBeGreaterThan(0);
  });

  it("select-all can include models that already exist", async () => {
    await openEditor();
    fireEvent.click(screen.getByRole("button", { name: /自动获取模型/ }));
    await screen.findByRole("button", { name: /导入 2 个模型/ });
    fireEvent.click(screen.getByRole("button", { name: "全选" }));
    expect(await screen.findByRole("button", { name: /导入 3 个模型/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "全不选" }));
    expect(await screen.findByRole("button", { name: /导入 0 个模型/ })).toBeTruthy();
  });

  it("surfaces a Host failure without opening the checklist", async () => {
    const { client } = await openEditor({ client: fakeClient(new Error("连接失败：连接被拒绝")) });
    fireEvent.click(screen.getByRole("button", { name: /自动获取模型/ }));
    expect(await screen.findByText("获取失败")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /导入/ })).toBeNull();
    expect(client.command).toHaveBeenCalledTimes(1);
  });

  it("keeps the button disabled until the provider has an id and a base url", async () => {
    window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
    const client = fakeClient();
    render(
      <PreviewModeProvider switchEnabled>
        <ModelConfigPage client={client} />
      </PreviewModeProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "添加供应商" }));
    const fetchButton = await screen.findByRole<HTMLButtonElement>("button", { name: /自动获取模型/ });
    expect(fetchButton.disabled).toBe(true);
    expect(fetchButton.getAttribute("data-tip")).toBe("先填 Provider ID");

    fireEvent.change(screen.getByLabelText("Provider ID"), { target: { value: "acme" } });
    expect(screen.getByRole("button", { name: /自动获取模型/ }).getAttribute("data-tip")).toBe("先填 Base URL");

    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "https://acme.test/v1" } });
    expect(screen.getByRole<HTMLButtonElement>("button", { name: /自动获取模型/ }).disabled).toBe(false);
    expect(client.command).not.toHaveBeenCalled();
  });

  it("uses fixtures and never calls the Host in preview mode", async () => {
    const { client } = await openEditor({ preview: true });
    fireEvent.click(screen.getByRole("button", { name: /自动获取模型/ }));
    expect(await screen.findByText("演示：自动获取模型未调用 Host")).toBeTruthy();
    expect(screen.getByText("GLM-5")).toBeTruthy();
    expect(screen.getByText("GPT-6.3 Astra")).toBeTruthy();
    expect(await screen.findByRole("button", { name: new RegExp(`导入 ${createPreviewFetchedModels().length} 个模型`) })).toBeTruthy();
    expect(client.command).not.toHaveBeenCalled();
  });

  it("lets the user disambiguate catalog matches, switch choices, and filter discovered models", async () => {
    const ambiguousProbe: ModelDiscoveryResult = {
      ok: true,
      found: 2,
      usable: 2,
      models: [
        { id: "glm-5-gateway", name: "GLM-5 Gateway" },
        { id: "fresh", name: "Fresh One", contextWindow: 200_000 },
      ],
      latencyMs: 18,
      detail: "探测成功",
    };
    await openEditor({ client: fakeClient(ambiguousProbe) });
    fireEvent.click(screen.getByRole("button", { name: /自动获取模型/ }));

    const matcher = await screen.findByRole("combobox", { name: "选择目录模型 · glm-5-gateway" });
    expect(screen.getByText("选择匹配")).toBeTruthy();
    selectOption(matcher, /openrouter \/ z-ai\/glm-5/);
    expect(await screen.findByText("131k ctx")).toBeTruthy();
    // Picker remains available so an accidental pick can be switched without re-probing.
    selectOption(screen.getByRole("combobox", { name: "选择目录模型 · glm-5-gateway" }), /zhipu \/ glm-5/);
    expect(await screen.findByText("203k ctx")).toBeTruthy();

    // Search + batch clear only touches the filtered subset.
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索模型名称或 ID…" }), { target: { value: "Fresh" } });
    fireEvent.click(screen.getByRole("button", { name: "全不选" }));
    expect(await screen.findByRole("button", { name: /导入 1 个模型/ })).toBeTruthy();
  });
});

describe("ModelConfigPage YAML 卡片随表单实时更新", () => {
  it("表单改动不保存就出现在 models.yml 切片里，且卡片转为只读", async () => {
    const { container } = await openEditor();
    const clean = await yamlCard(container, "gateway");
    expect(plainText(await yamlCardText(container, "gateway"))).toContain("https://gw.example.com/v1");
    // Clean form: the card mirrors the file, so it stays editable.
    expect(clean.querySelector(".st-editor.is-disabled")).toBeNull();
    expect(clean.textContent).not.toContain("只读");

    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "https://edited.test/v1" } });
    fireEvent.change(screen.getByLabelText("供应商名称"), { target: { value: "Edited Gateway" } });

    await waitFor(async () => {
      const text = plainText(await yamlCardText(container, "gateway"));
      expect(text).toContain("https://edited.test/v1");
      expect(text).toContain("Edited Gateway");
    });
    // The form owns the slice now, so the card reports read-only.
    const card = await yamlCard(container, "gateway");
    expect(card.querySelector(".st-editor.is-disabled")).toBeTruthy();
    expect(card.textContent).toContain("只读");
    // Editing the form alone never talks to the Host.
    expect(screen.queryByText("已写入 models.yml")).toBeNull();
  });

  it("表单改动后保存会带上完整切片，而不是空文档", async () => {
    const { client } = await openEditor();
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "https://edited.test/v1" } });

    fireEvent.click(screen.getByRole("button", { name: /保存修改/ }));
    await waitFor(() => expect(client.command).toHaveBeenCalled());
    const [name, input] = client.command.mock.calls[0] as [string, Record<string, unknown>];
    expect(name).toBe("models.yml.write");
    expect(String(input.text)).toContain("https://edited.test/v1");
    expect(String(input.text)).toContain("providers:");
    expect(input.overlay).toMatchObject({ id: "gateway", endpointUrl: "https://edited.test/v1" });
  });

  it("角色编辑器换主模型时 config.yml 卡片同步变化", async () => {
    const config = {
      ...readModel(),
      roles: [{ id: "smol", alias: "@smol", name: "Fast", desc: "", builtin: true, primary: "gateway/kept", scope: "global" as const }],
      availableModels: [
        { provider: "gateway", id: "kept", selector: "gateway/kept", name: "Kept", reasoning: true },
        { provider: "gateway", id: "fresh", selector: "gateway/fresh", name: "Fresh One", reasoning: true },
      ],
      generatedConfigYml: "modelRoles:\n  smol: gateway/kept\n",
    };
    const { container } = await openEditor({ modelConfig: config });

    fireEvent.click(document.getElementById("mcTabRoles") as HTMLElement);
    fireEvent.click(await screen.findByRole("button", { name: "编辑 Fast" }));
    await waitFor(async () => expect(plainText(await yamlCardText(container, "smol"))).toContain("gateway/kept"));

    fireEvent.click(screen.getByRole("button", { name: "主模型" }));
    fireEvent.click(await screen.findByRole("option", { name: /Fresh One/ }));

    await waitFor(async () => expect(plainText(await yamlCardText(container, "smol"))).toContain("gateway/fresh"));
    const card = await yamlCard(container, "smol");
    expect(card.querySelector(".st-editor.is-disabled")).toBeTruthy();
    expect(card.textContent).toContain("只读");

    fireEvent.click(screen.getByRole("button", { name: "主模型" }));
    fireEvent.click(await screen.findByRole("option", { name: /自动选择/ }));
    await waitFor(async () => expect(plainText(await yamlCardText(container, "smol"))).not.toContain("gateway/fresh"));
  });

  it("清空 Base URL 后切片与保存都不再携带 baseUrl", async () => {
    const { client, container } = await openEditor();
    expect(plainText(await yamlCardText(container, "gateway"))).toContain("https://gw.example.com/v1");

    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "" } });

    await waitFor(async () => {
      expect(plainText(await yamlCardText(container, "gateway"))).not.toContain("baseUrl");
    });
    fireEvent.click(screen.getByRole("button", { name: /保存修改/ }));
    await waitFor(() => expect(client.command).toHaveBeenCalled());
    const [name, input] = client.command.mock.calls[0] as [string, Record<string, unknown>];
    expect(name).toBe("models.yml.write");
    // The cleared field reaches the wire as an explicit empty string so the
    // Host deletes the key — the same shape the card already showed.
    expect(String(input.text)).not.toContain("baseUrl");
    expect(input.overlay).toMatchObject({ id: "gateway", endpointUrl: "" });
  });
});

it.each([["9", 9], ["off", "off"], ["", null]])("writes image fallback %s with the expected file hash", async (text, value) => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const client = fakeClient(PROBE_OK, {
    ...readModel(), contentHash: "saved-hash", fallbackImageCountBudget: 5,
    providers: [{ ...gateway(), deprecation: { status: "sunset", sunsetDate: "2026-01-01", message: "Use gateway B" } }],
  });
  render(<PreviewModeProvider switchEnabled><I18nProvider forcedLanguage="en"><ModelConfigPage client={client} /></I18nProvider></PreviewModeProvider>);
  expect(await screen.findByText("Retired")).toBeTruthy();
  expect(screen.getByText("January 1, 2026")).toBeTruthy();
  expect(screen.getByText("Use gateway B")).toBeTruthy();
  const field = screen.getByLabelText("Default image limit per request") as HTMLInputElement;
  expect(field.value).toBe("5");
  fireEvent.change(field, { target: { value: "0" } });
  const save = within(field.form!).getByRole<HTMLButtonElement>("button", { name: "Save" });
  expect(save.disabled).toBe(true);
  fireEvent.change(field, { target: { value: text } });
  fireEvent.click(save);
  await waitFor(() => expect(client.command).toHaveBeenCalledWith("models.yml.write", { expectedHash: "saved-hash", fallbackImageCountBudget: value }));
});

it("keeps preview image limits local and localizes provider notices in place", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const client = fakeClient();
  const page = (language: "zh" | "en") => <PreviewModeProvider switchEnabled><I18nProvider forcedLanguage={language}>
    <ModelConfigPage client={client} />
  </I18nProvider></PreviewModeProvider>;
  const view = render(page("zh"));
  const field = await screen.findByLabelText("每次请求的默认图片上限") as HTMLInputElement;
  fireEvent.change(field, { target: { value: "off" } });
  fireEvent.click(within(field.form!).getByRole("button", { name: "保存" }));
  expect(screen.getByText("2026年12月29日")).toBeTruthy();
  view.rerender(page("en"));
  expect(screen.getByText("December 29, 2026")).toBeTruthy();
  expect(screen.getByText("Retiring soon")).toBeTruthy();
  expect(field.value).toBe("off");
  view.rerender(page("zh"));
  expect(screen.getByText("即将停服")).toBeTruthy();
  fireEvent.click(screen.getByRole("heading", { name: /原生供应商目录/ }));
  selectOption(await screen.findByRole("combobox", { name: "原生供应商" }), /Inception/);
  expect(screen.getAllByText("2026年12月29日")).toHaveLength(2);
  view.rerender(page("en"));
  expect(screen.getAllByText("Retiring soon")).toHaveLength(2);
  view.rerender(page("zh"));
  expect(screen.getAllByText("即将停服")).toHaveLength(2);
  expect(field.value).toBe("off");
  expect(client.command).not.toHaveBeenCalled();
});
