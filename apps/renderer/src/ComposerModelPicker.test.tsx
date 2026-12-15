import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useState } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { StudioSpeed } from "@omp-studio/studio-protocol";
import { contractFixtures } from "@omp-studio/testkit";
import { ComposerModelMenu, ComposerModelPicker } from "./ComposerModelPicker";
import { ComposerSpeedControl } from "./composer/ComposerSpeedControl";
import { I18nProvider } from "./i18n";
import { PreviewModeProvider } from "./preview/PreviewContext";
import { createPreviewModelConfig } from "./preview/modelConfigFixtures";
import { PREVIEW_MODE_STORAGE_KEY } from "./preview/mode";
import { selectOption } from "./test/selectOption";

afterEach(() => { cleanup(); localStorage.removeItem(PREVIEW_MODE_STORAGE_KEY); });
it("excludes a Judge model from role shortcuts as well as the full chat model list", () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const data = createPreviewModelConfig(false);
  const choose = vi.fn();
  render(<I18nProvider forcedLanguage="en"><PreviewModeProvider switchEnabled><ComposerModelMenu data={data} loading={false} loadError={null} preview={false} isRoleSelected={() => false} isModelSelected={() => false} onChooseRole={choose} onChooseModel={() => {}} onClose={() => {}} /></PreviewModeProvider></I18nProvider>);
  expect(data.roles.some(role => role.id === "judge" && role.primary === "liquid/d1.1")).toBe(true);
  expect(screen.queryByRole("menuitemradio", { name: /@judge/ })).toBeNull();
  fireEvent.click(screen.getByRole("menuitemradio", { name: /@default/ }));
  expect(choose).toHaveBeenCalledWith(data.roles.find(role => role.id === "default"));
  fireEvent.click(screen.getByRole("button", { name: /More models/i }));
  expect(screen.queryByRole("option", { name: /d1\.1/ })).toBeNull();
});

it.each([
  { provider: "provider", id: "a-long-model-name-with-a-release-suffix" },
  { provider: "openrouter", id: "anthropic/claude-opus-4.8" },
])("searches the complete selector and nested model ID while preserving the open picker ($provider)", ({ provider, id }) => {
  const data = createPreviewModelConfig(false);
  const name = "a-long-model-name-with-a-release-suffix";
  const selector = `${provider}/${id}`;
  const models = { ...data, availableModels: [...data.availableModels, {
    provider, id, name, selector, reasoning: true,
    thinkingConfig: { mode: "effort" as const, requiresEffort: false, efforts: ["low", "high"] as const },
  }] };
  const menu = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}>
    <PreviewModeProvider>
      <ComposerModelMenu data={models} loading={false} loadError={null} preview={false}
        isRoleSelected={() => false} isModelSelected={() => false}
        onChooseRole={() => {}} onChooseModel={() => {}} onClose={() => {}} />
    </PreviewModeProvider>
  </I18nProvider>;
  const view = render(menu("en"));
  fireEvent.click(screen.getByRole("button", { name: /More models/i }));
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Search models" });
  fireEvent.change(input, { target: { value: id } });
  expect(screen.getByRole("option", { name: new RegExp(selector) })).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox", { name: "Search models" }), { target: { value: selector } });
  const option = screen.getByRole("option", { name: new RegExp(selector) });
  expect(screen.getByText(selector)).toBeTruthy();
  expect(option.textContent).toContain("Off · low · high");
  view.rerender(menu("zh"));
  expect(input.value).toBe(selector);
  expect(option.textContent).toContain("关闭 · low · high");
  view.rerender(menu("en"));
  expect(option.textContent).toContain("Off · low · high");
  expect(input.value).toBe(selector);
});

it("typed and pasted model selectors honor literal IDs before speed and thinking suffixes", () => {
  const source = createPreviewModelConfig(false);
  const data = { ...source, availableModels: [
    { provider: "test", id: "chat", name: "Chat", selector: "test/chat", reasoning: true },
    { provider: "test", id: "chat:fast", name: "Literal fast", selector: "test/chat:fast", reasoning: true },
  ], roles: [] };
  const choose = vi.fn();
  render(<I18nProvider forcedLanguage="en"><ComposerModelMenu data={data} loading={false} loadError={null} preview={false} isRoleSelected={() => false} isModelSelected={() => false} onChooseRole={() => {}} onChooseModel={choose} onClose={() => {}} /></I18nProvider>);
  fireEvent.click(screen.getByRole("button", { name: /More models/i }));
  const input = screen.getByRole("textbox", { name: "Search models" });
  for (const selector of ["test/chat:fast", "test/chat:ultrafast:high", "test/chat:high:slow", "test/chat:std"]) {
    fireEvent.change(input, { target: { value: selector } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(choose).toHaveBeenLastCalledWith(selector, undefined);
  }
  expect(choose).toHaveBeenCalledTimes(4);
});

it("shares the preview speed between model suffixes and the speed control", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const onRun = vi.fn(async () => true);
  const client = { command: vi.fn() } as unknown as StudioClient;
  function PreviewSession() {
    const [speed, setSpeed] = useState<StudioSpeed>("normal");
    return <>
      <ComposerModelPicker busy={false} preview previewSpeed={speed} onPreviewSpeedChange={setSpeed}
        client={client} can={() => true} onRun={onRun} />
      <ComposerSpeedControl client={client} previewSelected={speed} onPreviewChange={setSpeed} available={false} />
    </>;
  }
  render(<I18nProvider forcedLanguage="en"><PreviewModeProvider switchEnabled><PreviewSession /></PreviewModeProvider></I18nProvider>);
  const selectModel = (selector: string) => {
    fireEvent.click(screen.getByRole("button", { name: "Select Model" }));
    fireEvent.click(screen.getByRole("button", { name: /More models/i }));
    const input = screen.getByRole("textbox", { name: "Search models" });
    fireEvent.change(input, { target: { value: selector } });
    fireEvent.keyDown(input, { key: "Enter" });
  };
  const speed = screen.getByRole("combobox", { name: "Service speed" });
  const picker = await screen.findByRole("button", { name: "Select Model", busy: false });
  const expectNormal = () => {
    expect(picker.querySelector(".cmp-model-speed")).toBeNull();
    expect(picker.textContent).toBe(picker.getAttribute("aria-description"));
    expect(picker.textContent).not.toContain("normal");
  };
  expectNormal();
  selectModel("anthropic/claude-opus-4.8:fast");
  expect(speed.textContent).toBe("Fast");
  expect(picker.getAttribute("aria-description")).toContain("Current service speed: fast");
  selectModel("anthropic/claude-opus-4.8:std");
  expect(speed.textContent).toBe("Normal");
  expectNormal();
  const modelName = picker.textContent;
  for (const tier of ["Slow", "Fast", "Ultrafast"]) {
    selectOption(speed, tier);
    expect(picker.textContent).toBe(modelName);
    expect(picker.getAttribute("data-tip")).toContain(`Current service speed: ${tier.toLowerCase()}`);
    const icon = picker.querySelector(".cmp-model-speed");
    expect(icon?.nextSibling?.textContent).toBe(modelName);
    expect(icon?.querySelectorAll("svg")).toHaveLength(tier === "Ultrafast" ? 2 : 1);
  }
  selectModel("anthropic/claude-sonnet-4.5");
  expect(speed.textContent).toBe("Normal");
  expectNormal();
  expect(onRun).not.toHaveBeenCalled();
  expect(client.command).not.toHaveBeenCalled();
});

it.each(["switch", "close"])("keeps queued thinking changes bound to their conversation (%s)", async (action) => {
  const models = { ...createPreviewModelConfig(false), roles: [], availableModels: [{
    provider: "test", id: "reasoner", selector: "test/reasoner", name: "Reasoner", reasoning: true,
    thinkingConfig: { mode: "effort" as const, requiresEffort: true, efforts: ["low", "medium", "high"] as const },
  }] };
  const client = { query: vi.fn(async () => models) } as unknown as StudioClient;
  let finish!: (ok: boolean) => void;
  const run = vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve; }));
  const picker = (session: string) => <I18nProvider forcedLanguage="en"><PreviewModeProvider>
    <ComposerModelPicker busy={false} preview={false} client={client} refreshKey={session}
      snapshot={{ ...contractFixtures.bootstrap.snapshot!, model: {
        selector: "test/reasoner", provider: "test", id: "reasoner", thinking: "low",
      } }} can={() => true} onRun={run} />
  </PreviewModeProvider></I18nProvider>;
  const view = render(picker("first"));
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Reasoning Effort" }));
  fireEvent.keyDown(screen.getByRole("slider"), { key: "ArrowRight" });
  fireEvent.keyDown(screen.getByRole("slider"), { key: "End" });
  expect(run).toHaveBeenCalledWith("session.thinking.set", { level: "medium" });
  if (action === "switch") {
    view.rerender(picker("second"));
    expect(screen.getByRole("slider").getAttribute("aria-valuetext")).toBe("Low");
  } else {
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("slider")).toBeNull();
  }
  await act(async () => { finish(true); });
  expect(run).toHaveBeenCalledTimes(action === "switch" ? 1 : 2);
  if (action === "close") expect(run).toHaveBeenLastCalledWith("session.thinking.set", { level: "high" });
});

it("keeps a real model selection and search draft across zh → en → zh without extra catalog reads", async () => {
  const data = { ...createPreviewModelConfig(false), roles: [], availableModels: [{
    provider: "openrouter", id: "anthropic/claude-opus", selector: "openrouter/anthropic/claude-opus", name: "Selected reasoner", reasoning: false,
  }] };
  const query = vi.fn(async () => data);
  const client = { query } as unknown as StudioClient;
  const onRun = vi.fn(async () => true);
  const snapshot = { ...contractFixtures.bootstrap.snapshot!, model: {
    selector: "openrouter/anthropic/claude-opus", provider: "openrouter", id: "anthropic/claude-opus", speed: "slow" as const,
  } };
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewModeProvider>
    <ComposerModelPicker busy={false} preview={false} client={client} snapshot={snapshot} can={() => true} onRun={onRun} />
  </PreviewModeProvider></I18nProvider>;
  const view = render(page("zh"));
  await act(async () => {});
  const picker = screen.getByRole("button", { name: "选择模型" });
  expect(picker.getAttribute("aria-description")).toContain("当前服务档位: slow");
  fireEvent.click(picker);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "更多模型" }));
  const input = screen.getByRole<HTMLInputElement>("textbox");
  fireEvent.change(input, { target: { value: "anthropic/claude" } });
  const selected = screen.getByRole("option", { name: /openrouter\/anthropic\/claude-opus/ });
  expect(selected.getAttribute("aria-selected")).toBe("true");
  const reads = query.mock.calls.length;
  view.rerender(page("en"));
  await act(async () => {});
  expect(screen.getByRole("textbox", { name: "Search models" })).toBe(input);
  expect(input.value).toBe("anthropic/claude");
  expect(screen.getByRole("button", { name: "Select Model" }).textContent).toBe("Selected reasoner");
  expect(picker.getAttribute("aria-description")).toContain("Current service speed: slow");
  expect(selected.getAttribute("aria-selected")).toBe("true");
  view.rerender(page("zh"));
  await act(async () => {});
  expect(input.value).toBe("anthropic/claude");
  expect(screen.getByRole("button", { name: "选择模型" }).textContent).toBe("Selected reasoner");
  expect(picker.getAttribute("aria-description")).toContain("当前服务档位: slow");
  expect(query.mock.calls.length).toBe(reads);
  expect(onRun).not.toHaveBeenCalled();
});
