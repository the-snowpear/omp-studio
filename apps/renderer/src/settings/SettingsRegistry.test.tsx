import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { GUI_SETTING_DEFINITIONS, type SettingsRegistryItem } from "@omp-studio/studio-protocol";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { selectOption } from "../test/selectOption";
import { buildSettingsCatalog } from "./catalog";
import type { ActiveSettingsGroup } from "./catalog";
import { SettingsRegistryPane, SettingsRegistryProvider } from "./registry/SettingsRegistryPane";
import { createSettingsRegistryPreview } from "./registry/settingsRegistryPreview";
import { settingsRegistryGroup } from "./registry/domainMapping";
import { localizeRegistryItem, type RegistryLocaleCopy } from "./registry/localeOverrides";
import { FEATURE_SETTINGS_BY_KEY } from "./registry/featureDefinitions";
import { FeatureSettingsPane } from "./FeatureSettingsPane";
import { RUNTIME_SETTING_LOCALES } from "./registry/runtimeSettingLocales";

const kinds = ["settings.registry.read", "settings.value.set", "settings.override.clear"];
const manifest = { profile: "limited" as const, hash: "registry", generatedAt: "2026-12-04", capabilities: kinds.map(id => ({ id, grade: "stable" as const, version: 1, evidence: "test" })) };
const context = { available: true, sessionId: "settings", capabilities: manifest };
const item = (id: string, patch: Partial<SettingsRegistryItem> = {}): SettingsRegistryItem => ({ id, type: "string", tab: "files", label: id, description: "", defaultValue: "", effectiveValue: "", configuredValue: "", source: "default", scopePolicy: "session_or_global", ...patch });
afterEach(() => { cleanup(); localStorage.removeItem(PREVIEW_MODE_STORAGE_KEY); window.history.replaceState(null, "", "/"); });

function clientFor(initial: SettingsRegistryItem[]) {
  let rows = structuredClone(initial), sequence = 0;
  const receipts: Record<string, unknown> = {};
  const command = vi.fn(async (kind: string, input: { id?: string; value?: unknown; scope?: string }) => {
    const requestId = `settings-${++sequence}`;
    if (kind !== "settings.registry.read") rows = rows.map(row => row.id !== input.id ? row : { ...row, effectiveValue: input.value as SettingsRegistryItem["effectiveValue"], configuredValue: input.value as SettingsRegistryItem["configuredValue"], source: input.scope === "session" ? "runtime" : "global" });
    const result = kind === "settings.registry.read" ? { items: rows, version: "1" } : rows.find(row => row.id === input.id);
    receipts[requestId] = { status: "completed", result: { result } };
    return { requestId };
  });
  const client = { command, getState: () => ({ commands: receipts }), subscribe: () => () => {} } as unknown as StudioClient;
  return { client, command };
}
function surface(client: StudioClient, group: ActiveSettingsGroup, language: "zh" | "en" = "en", target = context) {
  return <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled><SettingsRegistryProvider client={client} context={target}><SettingsRegistryPane group={group} fallback={<p>older-runtime</p>} /></SettingsRegistryProvider></PreviewModeProvider></I18nProvider>;
}

it("keeps Spotlight in its configured slot while editing the visible compaction order", async () => {
  const rows = createSettingsRegistryPreview().filter(row => ["compaction.methodOrder", "compaction.spotlightTargetTokens", "spotlight.experiment.enabled"].includes(row.id));
  const { client, command } = clientFor(rows);
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  render(surface(client, "context"));
  const editor = await screen.findByRole("textbox", { name: "Compaction method order" });
  expect(JSON.parse((editor as HTMLTextAreaElement).value)).toEqual(["remote", "handoff", "snapcompact", "shake", "smolscan", "soft"]);
  expect(screen.queryByText("Spotlight target tokens")).toBeNull();
  fireEvent.change(editor, { target: { value: '["handoff", "remote", "shake", "soft"]' } });
  fireEvent.click(within(editor.closest(".rs-editor")!).getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(command).toHaveBeenCalledWith("settings.value.set", {
    sessionId: "settings", id: "compaction.methodOrder", scope: "global", value: ["handoff", "remote", "shake", "spotlight", "soft"],
  }));
});

it("keeps usage details configured but hides the editor while reply usage is off", async () => {
  const { client } = clientFor([
    item("display.usage.enabled", { tab: "appearance", type: "boolean", effectiveValue: false, configuredValue: false }),
    item("display.usage.items", { tab: "appearance", type: "array", effectiveValue: ["turn.cost"], configuredValue: ["turn.cost"] }),
  ]);
  const view = render(surface(client, "appearance", "zh"));
  const toggle = await screen.findByRole("switch", { name: /显示回复用量/ });
  expect(screen.queryByText("用量明细")).toBeNull();
  fireEvent.click(toggle);
  await screen.findByText("用量明细");
  view.rerender(surface(client, "appearance", "en"));
  expect(await screen.findByText("Usage details")).toBeTruthy();
  view.rerender(surface(client, "appearance", "zh"));
  fireEvent.click(await screen.findByRole("switch", { name: /显示回复用量/ }));
  await waitFor(() => expect(screen.queryByText("用量明细")).toBeNull());
});

it.each([true, false])("reads settings through the negotiated channel (workbench views: %s)", async modern => {
  const rows = [item("eval.envPassthrough.names", { type: "array", effectiveValue: ["CI"], configuredValue: ["CI"] })];
  const { client, command } = clientFor(rows);
  const query = vi.fn(async () => ({ items: rows, version: "1" }));
  Object.assign(client, { query });
  const capabilities = modern ? [...manifest.capabilities, { ...manifest.capabilities[0]!, id: "runtime.views.workbenchRead" }] : manifest.capabilities;
  render(surface(client, "files", "en", { ...context, capabilities: { ...manifest, capabilities } }));
  expect(await screen.findByRole("textbox", { name: "Eval environment variable allowlist" })).toBeTruthy();
  expect(modern ? query : command).toHaveBeenCalledWith("settings.registry.read", { sessionId: "settings" });
  expect(modern ? command : query).not.toHaveBeenCalled();
});

it("shows the last registry immediately while refreshing and preserves a draft through localized reads", async () => {
  const target = { ...context, capabilities: { ...manifest, capabilities: [
    ...manifest.capabilities, { ...manifest.capabilities[0]!, id: "runtime.views.workbenchRead" },
  ] } };
  const result = (warning: string) => ({ items: [item("eval.envPassthrough.names", {
    type: "array", configuredValue: ["CI"], effectiveValue: ["CI"], warning,
  })], version: "1" });
  const { client } = clientFor([]);
  let complete!: (value: ReturnType<typeof result>) => void;
  const query = vi.fn().mockResolvedValueOnce(result("首次读取"))
    .mockReturnValueOnce(new Promise(resolve => { complete = resolve; }))
    .mockResolvedValueOnce(result("Updated warning")).mockResolvedValueOnce(result("最新提示"));
  Object.assign(client, { query });
  const page = (locale: "zh" | "en") => surface(client, "files", locale, target);
  const first = render(page("zh"));
  await screen.findByText(/首次读取/);
  first.unmount();
  const mounted = render(page("zh"));
  expect(screen.getByText(/首次读取/)).toBeTruthy();
  expect(screen.queryByRole("status")).toBeNull();
  const editor = screen.getByRole("textbox", { name: "Eval 环境变量白名单" });
  fireEvent.change(editor, { target: { value: '["DRAFT"]' } });
  complete(result("后台刷新"));
  await screen.findByText(/后台刷新/);
  mounted.rerender(page("en"));
  await screen.findByText(/Updated warning/);
  expect(screen.getByRole("textbox", { name: "Eval environment variable allowlist" })).toBe(editor);
  mounted.rerender(page("zh"));
  await screen.findByText(/最新提示/);
  expect(editor).toHaveProperty("value", '["DRAFT"]');
  expect(query).toHaveBeenCalledTimes(4);
});

it("uses native metadata for an enum and writes the selected global/session scope", async () => {
  const { client, command } = clientFor([item("secrets.enabled", { type: "enum", tab: "permissions", defaultValue: "auto", effectiveValue: "auto", configuredValue: "auto", values: ["auto", "on", "off"] })]);
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  render(surface(client, "permissions"));
  const control = await screen.findByRole("combobox", { name: "Hide secrets" });
  selectOption(control, "On");
  await waitFor(() => expect(command).toHaveBeenCalledWith("settings.value.set", { sessionId: "settings", id: "secrets.enabled", value: "on", scope: "global" }));
  selectOption(screen.getByRole("combobox", { name: "Runtime setting scope" }), "Current session");
  selectOption(control, "Off");
  await waitFor(() => expect(command).toHaveBeenCalledWith("settings.value.set", { sessionId: "settings", id: "secrets.enabled", value: "off", scope: "session" }));
});

it("shows the selected authored layer for ordinary settings without rereading the registry", async () => {
  const { client, command } = clientFor([item("providers.fetch", { type: "enum", values: ["auto", "local", "jina"], defaultValue: "auto", effectiveValue: "jina", configuredValue: "jina", editableLayers: { global: "local", session: "jina" } })]);
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  render(surface(client, "files"));
  const control = await screen.findByRole("combobox", { name: "Web page reader" });
  expect(control.textContent).toContain("Local reader");
  selectOption(screen.getByRole("combobox", { name: "Runtime setting scope" }), "Current session");
  expect(control.textContent).toContain("Jina");
  expect(command.mock.calls).toEqual([["settings.registry.read", { sessionId: "settings" }]]);
});

it("hot-switches zh → en → zh without losing a JSON draft or rereading settings", async () => {
  const { client, command } = clientFor([item("eval.envPassthrough.names", { type: "array", defaultValue: [], effectiveValue: ["CI"], configuredValue: ["CI"], editableLayers: { global: ["CI"], session: null } })]);
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const mounted = render(surface(client, "files", "zh"));
  const editor = await screen.findByRole("textbox", { name: "Eval 环境变量白名单" });
  await waitFor(() => expect(editor).toHaveProperty("disabled", false));
  fireEvent.change(editor, { target: { value: '["CI", "BUILD_DRAFT"]' } });
  mounted.rerender(surface(client, "files", "en"));
  expect(screen.getByRole("textbox", { name: "Eval environment variable allowlist" })).toBe(editor);
  expect(editor).toHaveProperty("value", '["CI", "BUILD_DRAFT"]');
  mounted.rerender(surface(client, "files", "zh"));
  expect(screen.getByRole("textbox", { name: "Eval 环境变量白名单" })).toBe(editor);
  expect(editor).toHaveProperty("value", '["CI", "BUILD_DRAFT"]');
  expect(command.mock.calls).toEqual([["settings.registry.read", { sessionId: "settings" }]]);
});

it.each([false, true])("hot-switches Runtime-only enum copy without losing its selection (preview: %s)", async preview => {
  const id = "speech.mode";
  const copy = RUNTIME_SETTING_LOCALES[id]!;
  const { client, command } = clientFor([item(id, {
    type: "enum", tab: "providers", values: ["all", "assistant", "yield"],
    defaultValue: "assistant", effectiveValue: "assistant", configuredValue: "assistant",
  })]);
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, preview ? "1" : "0");
  const mounted = render(surface(client, "voice", "zh"));
  const control = await screen.findByRole("combobox", { name: "语音朗读模式" });
  expect(screen.getByText(copy.descriptionZh)).toBeTruthy();
  selectOption(control, "仅最终消息");
  await waitFor(() => expect(control.textContent).toContain("仅最终消息"));
  fireEvent.click(control);

  mounted.rerender(surface(client, "voice", "en"));
  expect(screen.getByRole("combobox", { name: copy.en })).toBe(control);
  expect(screen.getByText(copy.descriptionEn)).toBeTruthy();
  expect(control.textContent).toContain("Final message only");
  expect(screen.getByRole("option", { name: "All (messages + thinking)" })).toBeTruthy();

  mounted.rerender(surface(client, "voice", "zh"));
  expect(screen.getByRole("combobox", { name: "语音朗读模式" })).toBe(control);
  expect(screen.getByText(copy.descriptionZh)).toBeTruthy();
  expect(control.textContent).toContain("仅最终消息");
  expect(screen.getByRole("option", { name: "全部（消息与思考）" })).toBeTruthy();
  expect(command.mock.calls).toEqual(preview ? [] : [
    ["settings.registry.read", { sessionId: "settings" }],
    ["settings.value.set", { sessionId: "settings", id, value: "yield", scope: "global" }],
  ]);
});

it.each([false, true])("keeps the native cursor style selected across language changes (preview: %s)", async preview => {
  const id = "tools.agentCursorStyle";
  const { client, command } = clientFor([item(id, {
    type: "enum", tab: "tools", group: "Computer", values: ["raster", "umbra"],
    defaultValue: "raster", effectiveValue: "raster", configuredValue: "raster",
  })]);
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, preview ? "1" : "0");
  const view = render(surface(client, "tasks", "zh"));
  const control = await screen.findByRole("combobox", { name: "代理指针样式" });
  selectOption(control, "Umbra（深色亮边）");
  await waitFor(() => expect(control.textContent).toContain("Umbra"));
  view.rerender(surface(client, "tasks", "en"));
  expect(screen.getByRole("combobox", { name: "Agent cursor style" })).toBe(control);
  expect(control.textContent).toContain("Umbra (dark, bright edge)");
  view.rerender(surface(client, "tasks", "zh"));
  expect(control.textContent).toContain("Umbra（深色亮边）");
  if (preview) expect(command).not.toHaveBeenCalled();
  else expect(command).toHaveBeenCalledWith("settings.value.set", { sessionId: "settings", id, value: "umbra", scope: "global" });
});

it("edits authored Bash layers without promoting effective project rules", async () => {
  const global = [{ match: "git status*", approval: "prompt" }, { path: "/workspace/a", patterns: [{ match: "scoped*", approval: "allow" }] }];
  const { client, command } = clientFor([item("bash.patterns", { type: "array", tab: "shell", effectiveValue: [{ match: "project-only*", approval: "allow" }], configuredValue: [], defaultValue: [], source: "project", editableLayers: { global, session: null } })]);
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  render(surface(client, "permissions"));
  const pattern = await screen.findByDisplayValue("git status*", {}, { timeout: 5000 });
  await waitFor(() => expect(pattern).toHaveProperty("disabled", false));
  expect(screen.queryByDisplayValue("project-only*")).toBeNull();
  fireEvent.click(within(screen.getByRole("radiogroup", { name: "Rule 1 approval" })).getByRole("radio", { name: "Allow" }));
  fireEvent.click(screen.getByRole("button", { name: "Save rules" }));
  await waitFor(() => expect(command).toHaveBeenCalledWith("settings.value.set", { sessionId: "settings", id: "bash.patterns", scope: "global", value: [{ match: "git status*", approval: "allow" }, global[1]] }));
});

it("shows secret presence only and leaves encryption diagnostics read-only", async () => {
  const { client } = clientFor([item("auth.broker.token", { secret: true, credential: true, configured: true, effectiveValue: null, configuredValue: null, defaultValue: null, tab: "permissions", source: "env", scopePolicy: "global_only" }), item("auth.encrypt", { type: "boolean", tab: "permissions", defaultValue: true, configuredValue: true, effectiveValue: true, scopePolicy: "read_only" })]);
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  render(surface(client, "permissions"));
  expect(await screen.findByText("Configured (value hidden)")).toBeTruthy();
  expect(screen.getByLabelText("Authentication broker token")).toHaveProperty("value", "");
  expect(screen.getByRole("switch", { name: "Credential storage encryption" })).toHaveProperty("disabled", true);
  selectOption(screen.getByRole("combobox", { name: "Runtime setting scope" }), "Current session");
  expect(screen.getByLabelText("Authentication broker token")).toHaveProperty("disabled", true);
  expect(screen.getByText("This setting can only be saved globally.")).toBeTruthy();
});

it("preview clear restores the inherited base, preserves global edits, and never invokes the Host", async () => {
  const { client, command } = clientFor([]);
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  render(surface(client, "interaction"));
  selectOption(screen.getByRole("combobox", { name: "Runtime setting scope" }), "Current session");
  const recap = await screen.findByRole("switch", { name: "Idle recap" });
  expect(recap.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(within(recap.closest(".set-row")!).getByRole("button", { name: "Clear session override" }));
  await waitFor(() => expect(recap.getAttribute("aria-checked")).toBe("true"));
  expect(command).not.toHaveBeenCalled();
});

it("hides every demo label with marks=off and preserves older-Runtime fallback without probing it", async () => {
  const { client, command } = clientFor([]);
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1"); window.history.replaceState(null, "", "/?marks=off");
  const mounted = render(surface(client, "files"));
  await screen.findByRole("combobox", { name: "Web page reader" });
  expect(screen.queryByText(/demo/i)).toBeNull();
  mounted.unmount(); localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  render(surface(client, "files", "en", { ...context, capabilities: { ...manifest, capabilities: [] } }));
  expect(screen.getByText("older-runtime")).toBeTruthy();
  expect(command).not.toHaveBeenCalled();
});

it("uses Studio's OTLP restart notice instead of generic GUI copy", () => {
  const telemetry = item("telemetry.otlpExportEnabled");
  expect(localizeRegistryItem(telemetry, "en")).toMatchObject({
    label: "OTLP export", description: "Export traces, logs, and metrics using OTEL_* endpoints. Changes require a Runtime restart.",
  });
  expect(localizeRegistryItem(telemetry, "zh")).toMatchObject({
    label: "OTLP 导出", description: "使用 OTEL_* 端点导出 traces、logs 和 metrics；修改后需重启 Runtime。",
  });
});

it("resolves overlapping copy in Studio → feature → GUI → Runtime order", () => {
  const telemetry = item("telemetry.otlpExportEnabled");
  const gui = item("retry.enabled");
  const runtimeOnly = item("speech.mode");
  const feature = FEATURE_SETTINGS_BY_KEY["bash.patterns"]!;
  const fallback = RUNTIME_SETTING_LOCALES[runtimeOnly.id]!;
  const features = FEATURE_SETTINGS_BY_KEY as Record<string, typeof feature>;
  const runtime = RUNTIME_SETTING_LOCALES as Record<string, RegistryLocaleCopy>;
  // Create collisions only for this test; the shipped fallback table is disjoint.
  features[telemetry.id] = feature;
  features[gui.id] = feature;
  runtime[gui.id] = fallback;
  try {
    expect(localizeRegistryItem(telemetry, "en").description).toContain("Runtime restart");
    expect(localizeRegistryItem(gui, "en").description).toBe(feature.hintEn);
    delete features[gui.id];
    expect(localizeRegistryItem(gui, "en").label).toBe(GUI_SETTING_DEFINITIONS["retry.enabled"].en);
    expect(localizeRegistryItem(runtimeOnly, "en")).toEqual({
      label: fallback.en, description: fallback.descriptionEn, options: fallback.options,
    });
  } finally {
    delete features[telemetry.id];
    delete features[gui.id];
    delete runtime[gui.id];
  }
});

it("keeps fallback Runtime translations from overwriting static search entries", () => {
  const id = "images.questionTimeoutMs";
  const fallback = RUNTIME_SETTING_LOCALES[id];
  expect(fallback).toBeDefined();
  const entry = buildSettingsCatalog([]).find(row => row.id === id);
  expect(entry).toMatchObject({ group: "models" });
  expect(entry?.zh).not.toBe(fallback?.zh);
  expect(entry?.en).not.toBe(fallback?.en);
  expect(buildSettingsCatalog([]).find(row => row.id === "lsp.projectConfig")).toMatchObject({ group: "files", en: "Read project LSP configuration" });
});

it("search catalogs and domain mapping cover every exposed descriptor including new Files settings", () => {
  const rows = createSettingsRegistryPreview(), catalog = buildSettingsCatalog(rows);
  for (const row of rows) {
    expect(settingsRegistryGroup(row)).not.toBe("unsupported");
    expect(catalog.some(entry => entry.id === row.id)).toBe(true);
  }
  expect(catalog.find(entry => entry.id === "lsp.projectConfig")).toMatchObject({ group: "files", zh: "读取项目 LSP 配置", en: "Read project LSP configuration" });
  expect(catalog.find(entry => entry.id === "toolInterceptor.rules")).toMatchObject({ group: "permissions" });
});

it("keeps FeatureSettingsPane fold editors collapsed on initial mount and after row data loads", () => {
  const client = { command: vi.fn(), query: vi.fn() } as unknown as StudioClient;
  const view = render(
    <I18nProvider forcedLanguage="zh">
      <PreviewModeProvider switchEnabled>
        <FeatureSettingsPane
          client={client}
          visible
          group="tasks"
          keys={["task.agentPrewalkAuto"]}
          external={{ rows: [], disabled: false, save: vi.fn(), clear: vi.fn() }}
        />
      </PreviewModeProvider>
    </I18nProvider>,
  );
  const toggle = () => view.container.querySelector<HTMLButtonElement>(".rs-fold-toggle")!;
  expect(toggle().getAttribute("aria-expanded")).toBe("false");

  view.rerender(
    <I18nProvider forcedLanguage="zh">
      <PreviewModeProvider switchEnabled>
        <FeatureSettingsPane
          client={client}
          visible
          group="tasks"
          keys={["task.agentPrewalkAuto"]}
          external={{
            rows: [{ key: "task.agentPrewalkAuto", value: { explore: true }, source: "global" }],
            disabled: false,
            save: vi.fn(),
            clear: vi.fn(),
          }}
        />
      </PreviewModeProvider>
    </I18nProvider>,
  );
  expect(toggle().getAttribute("aria-expanded")).toBe("false");
});
