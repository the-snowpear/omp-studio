import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useState } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { StudioSpeed } from "@omp-studio/studio-protocol";
import { contractFixtures } from "@omp-studio/testkit";
import { ComposerModelMenu, ComposerModelPicker } from "./ComposerModelPicker";
import { ComposerSpeedControl } from "./composer/ComposerSpeedControl";
import { useTurnSettings } from "./composer/turnSettings";
import { bindConnectionReads } from "./conversationWorkspace/projectReads";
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

it("keeps an empty session selectable and shows models as providers land without resetting its search", async () => {
  const data = { ...createPreviewModelConfig(false), roles: [], providers: [] };
  const row = { provider: "test", id: "nested/reasoner", selector: "test/nested/reasoner", name: "Reasoner", reasoning: true,
    thinkingConfig: { mode: "effort" as const, requiresEffort: true, efforts: ["minimal", "high"] as const } };
  let landed = false;
  const query = vi.fn(async () => ({ ...data, availableModels: landed ? [row] : [] }));
  const client = { query } as unknown as StudioClient;
  const onOpenModels = vi.fn();
  const { model: _model, ...snapshot } = contractFixtures.bootstrap.snapshot!;
  const page = (revision: number) => <I18nProvider forcedLanguage="en"><PreviewModeProvider>
    <ComposerModelPicker busy={false} preview={false} client={client} snapshot={{ ...snapshot, modelCatalogRevision: revision }}
      can={() => true} onRun={vi.fn()} onOpenModels={onOpenModels} />
  </PreviewModeProvider></I18nProvider>;
  const view = render(page(0));
  await act(async () => {});
  fireEvent.click(screen.getByText("No model selected"));
  expect(screen.getByText("Open Model Config")).toBeTruthy();
  expect(screen.getByText(/apply when you send your next message/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /More models/i }));
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Search models" });
  fireEvent.change(input, { target: { value: "nested/reasoner" } });
  landed = true;
  view.rerender(page(1));
  const option = await screen.findByRole("option", { name: /test\/nested\/reasoner/ });
  expect(input.value).toBe("nested/reasoner");
  expect(option.textContent).toContain("minimal · high");
  expect(option.textContent).not.toContain("Off");
  fireEvent.click(screen.getByText("Open Model Config"));
  expect(onOpenModels).toHaveBeenCalledOnce();
});

it.each(["session", "global"])("shows the effective %s Plan role and leaves automatic model and effort to Runtime", async target => {
  const source = createPreviewModelConfig(false);
  const model = (id: string) => ({ id, provider: "test", selector: `test/${id}`, name: id, reasoning: true });
  const plan = { ...source.roles[0]!, id: "plan", alias: "@plan", primary: "test/shared", thinking: "low" };
  const catalog = { ...source, roles: [plan], availableModels: [model("shared"), model("private"), model("current")] };
  const pending = Promise.withResolvers<unknown>();
  const query = vi.fn(async (name: string) => name === "session.modelRoles.get" ? pending.promise : catalog);
  const client = { query, subscribe: () => () => {} } as unknown as StudioClient;
  bindConnectionReads(client, client);
  const snapshot = { ...contractFixtures.bootstrap.snapshot!, model: model("current") };
  const submit = vi.fn();
  function Composer({ legacy = false }: { legacy?: boolean }) {
    const turn = useTurnSettings(null, snapshot.sessionId, "draft", undefined, "plan");
    return <>
      <ComposerModelPicker client={client} workspaceId="project" snapshot={snapshot} preview={false} busy={false}
        can={id => !legacy || id !== "session.modelRoles.get"} onRun={vi.fn()} planSelected={turn.planSelected}
        draftEditable draftPreset={turn.manual} onDraftPresetChange={turn.change} onPlanModel={turn.receivePlan} />
      <button onClick={() => submit(turn.freeze("plan"))}>Send</button>
    </>;
  }
  const page = (legacy = false) => <I18nProvider forcedLanguage="en"><Composer legacy={legacy} /></I18nProvider>;
  const view = render(page());
  const send = () => fireEvent.click(screen.getByRole("button", { name: "Send" }));
  const picker = screen.getByRole("button", { name: "Select Model" });
  await act(async () => {});
  expect(query).toHaveBeenCalledWith("session.modelRoles.get", { sessionId: snapshot.sessionId });
  expect(picker.textContent).toBe("current");
  send();
  expect(submit).toHaveBeenLastCalledWith({ mode: "plan", manual: false });
  const roles = target === "session" ? { plan: "test/private:high" } : { plan: "@planner", planner: "test/private:high" };
  await act(async () => { pending.resolve({ target, roles, overrides: {} }); });
  expect(picker.textContent).toBe("private");
  const effort = screen.getByRole("button", { name: "Reasoning Effort" });
  expect(effort.textContent).toBe("High");
  send();
  expect(submit).toHaveBeenLastCalledWith({ mode: "plan", manual: false });
  fireEvent.click(effort);
  fireEvent.keyDown(screen.getByRole("slider"), { key: "ArrowLeft" });
  fireEvent.keyDown(window, { key: "Escape" });
  send();
  expect(submit).toHaveBeenLastCalledWith({ mode: "plan", manual: false, thinking: "medium" });
  fireEvent.click(picker);
  fireEvent.click(await screen.findByRole("menuitemradio", { name: /@plan\b.*private/ }));
  send();
  expect(submit).toHaveBeenLastCalledWith({ mode: "plan", manual: true, model: "test/private", thinking: "high" });
  fireEvent.click(picker);
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Restore automatic selection" }));
  await act(async () => {});

  const cold = { query: () => new Promise(() => {}) } as unknown as StudioClient;
  bindConnectionReads(cold, client);
  const draft = render(<I18nProvider forcedLanguage="en"><ComposerModelPicker client={cold} workspaceId="project" preview={false}
    draftEditable planSelected busy={false} can={() => false} onRun={vi.fn()} /></I18nProvider>);
  expect(draft.container.textContent).toContain("shared");
  expect(draft.container.textContent).not.toContain("private");
  draft.unmount();
  query.mockClear();
  view.rerender(page(true));
  await act(async () => {});
  expect(query).not.toHaveBeenCalledWith("session.modelRoles.get", expect.anything());
  expect(picker.textContent).toBe("shared");
  send();
  expect(submit).toHaveBeenLastCalledWith({ mode: "plan", manual: false, model: "test/shared", thinking: "low" });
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
