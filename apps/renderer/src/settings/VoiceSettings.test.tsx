import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ClientBootstrap, StudioClient } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { SettingsRegistryPane, SettingsRegistryProvider } from "./registry/SettingsRegistryPane";
import { createSettingsRegistryPreview } from "./registry/settingsRegistryPreview";
import { DictationSettingsPane } from "./DictationSettingsPane";
import { DictationDetails } from "../composer/DictationDetails";
import { getPreviewDictationConfiguration } from "../preview/dictationPreview";

afterEach(() => { cleanup(); localStorage.clear(); history.replaceState(null, "", "/"); });

it.each(["real", "preview-on", "preview-off"])("keeps speech.cloud independent of dictation with upload disclosure and zh/en/zh state in %s", async mode => {
  history.replaceState(null, "", mode === "real" ? "/" : `/?preview=1&marks=${mode === "preview-on" ? "on" : "off"}`);
  let items = createSettingsRegistryPreview();
  const commands: Record<string, unknown> = {};
  const client = { command: vi.fn(async (name: string, input: { id: string; value: boolean }) => {
    if (name === "settings.value.set") items = items.map(item => item.id === input.id ? { ...item, configuredValue: input.value, effectiveValue: input.value } : item);
    const requestId = String(Object.keys(commands).length);
    commands[requestId] = { status: "completed", result: { result: name === "settings.registry.read" ? { items } : items.find(item => item.id === input.id) } };
    return { requestId };
  }), getState: () => ({ commands }) } as unknown as StudioClient;
  const context = { available: true, sessionId: "s", capabilities: { capabilities: ["settings.registry.read", "settings.value.set"].map(id => ({ id, grade: "stable" })) } as ClientBootstrap["capabilityManifest"] };
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled><SettingsRegistryProvider client={client} context={context}><SettingsRegistryPane group="voice" /></SettingsRegistryProvider></PreviewModeProvider></I18nProvider>;
  const view = render(page("zh"));
  const toggle = await screen.findByRole("switch", { name: "云端朗读（TTS）" });
  expect(screen.getByText(/每段朗读文本都会上传到已配置的语音服务/)).toBeTruthy();
  expect(screen.queryByText("录音会发送到此转写服务，可能计费。")).toBeNull();
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
  view.rerender(page("en"));
  expect(screen.getByRole("switch", { name: "Cloud vocalization (TTS)" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByText(/Live and dictation control their own microphone uploads/)).toBeTruthy();
  view.rerender(page("zh"));
  expect(screen.getByRole("switch", { name: "云端朗读（TTS）" }).getAttribute("aria-checked")).toBe("true");
  if (mode === "real") expect(client.command).toHaveBeenCalledWith("settings.value.set", expect.objectContaining({ id: "speech.cloud", value: true }));
  else expect(client.command).not.toHaveBeenCalled();
  if (mode === "preview-off") expect(screen.queryByText(/演示|DEMO/)).toBeNull();
});

it("lists new local STT models and explains xAI /stt limits without translating model IDs", async () => {
  history.replaceState(null, "", "/?preview=1&marks=off");
  const client = { command: vi.fn() } as unknown as StudioClient;
  const configuration = { ...getPreviewDictationConfiguration(false), cloud: true, transcriptionApi: "xai-stt" as const };
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled><DictationSettingsPane client={client} visible /><DictationDetails configuration={configuration} /></PreviewModeProvider></I18nProvider>;
  const view = render(page("zh"));
  for (const model of ["Fluid Speech Pro", "Parakeet TDT 0.6B v2", "GigaAM Multilingual v2"]) expect(await screen.findByText(model)).toBeTruthy();
  expect(screen.getByText(/服务不支持提示词、温度或分段时间戳/)).toBeTruthy();
  view.rerender(page("en"));
  expect(screen.getByText(/does not accept prompts, temperature, or segment timestamps/)).toBeTruthy();
  expect(screen.getByText("fluid-speech-pro")).toBeTruthy();
  view.rerender(page("zh"));
  expect(screen.getByText("gigaam-multilingual-v2")).toBeTruthy();
  expect(client.command).not.toHaveBeenCalled();
});
