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
import { localizeRegistryItem } from "./registry/localeOverrides";
import { FEATURE_SETTINGS_BY_KEY } from "./registry/featureDefinitions";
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
  fireEvent.change(editor, { target: { value: '["CI", "BUILD_DRAFT"]' } });
  mounted.rerender(surface(client, "files", "en"));
  expect(screen.getByRole("textbox", { name: "Eval environment variable allowlist" })).toBe(editor);
  expect(editor).toHaveProperty("value", '["CI", "BUILD_DRAFT"]');
  mounted.rerender(surface(client, "files", "zh"));
  expect(screen.getByRole("textbox", { name: "Eval 环境变量白名单" })).toBe(editor);
  expect(editor).toHaveProperty("value", '["CI", "BUILD_DRAFT"]');
  expect(command.mock.calls).toEqual([["settings.registry.read", { sessionId: "settings" }]]);
});

it("edits authored Bash layers without promoting effective project rules", async () => {
  const global = [{ match: "git status*", approval: "prompt" }, { path: "/workspace/a", patterns: [{ match: "scoped*", approval: "allow" }] }];
  const { client, command } = clientFor([item("bash.patterns", { type: "array", tab: "shell", effectiveValue: [{ match: "project-only*", approval: "allow" }], configuredValue: [], defaultValue: [], source: "project", editableLayers: { global, session: null } })]);
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  render(surface(client, "permissions"));
  const pattern = await screen.findByDisplayValue("git status*");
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

it("keeps Studio-authored copy ahead of Runtime fallback translations", () => {
  const feature = item("bash.patterns");
  expect(localizeRegistryItem(feature, "en")).toMatchObject({ label: FEATURE_SETTINGS_BY_KEY["bash.patterns"]!.en });
  expect(localizeRegistryItem(feature, "zh")).toMatchObject({ label: FEATURE_SETTINGS_BY_KEY["bash.patterns"]!.zh });
  const gui = item("retry.enabled");
  expect(localizeRegistryItem(gui, "en")).toMatchObject({ label: GUI_SETTING_DEFINITIONS["retry.enabled"]!.en });
  expect(localizeRegistryItem(gui, "zh")).toMatchObject({ label: GUI_SETTING_DEFINITIONS["retry.enabled"]!.zh });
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
