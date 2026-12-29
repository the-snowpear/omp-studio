import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CHAT_WORKSPACE_ID, type ClientInteraction, type InteractionId, type SessionId, type StudioClient } from "@omp-studio/client-contract";
import type { SettingsRegistryItem, TextToolModelAction } from "@omp-studio/studio-protocol";
import { InteractionPrompt } from "../InteractionDeck";
import { composerSlashExecute } from "../composer/commands";
import { executeSlashCommand, type SlashExecution } from "../composer/executeSlash";
import { snapshotFromText } from "../composer/serialize";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { SettingsRegistryPane, SettingsRegistryProvider } from "./registry/SettingsRegistryPane";
import { createSettingsRegistryPreview } from "./registry/settingsRegistryPreview";

const kinds = ["settings.registry.read", "settings.value.set", "settings.override.clear", "operator.invoke"];
const context = { available: true, sessionId: "settings", capabilities: {
  profile: "limited" as const, hash: "registry", generatedAt: "2026-12-04",
  capabilities: kinds.map(id => ({ id, grade: "stable" as const, version: 1, evidence: "test" })),
} };
afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.removeItem(PREVIEW_MODE_STORAGE_KEY); });

function fixture(preview: boolean, chat = false) {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, preview ? "1" : "0");
  const items = createSettingsRegistryPreview().filter(row => row.id === "tools.textToolCalls" || row.id === "steeringTarget");
  const tools = items.find(row => row.textToolModel)!;
  tools.textToolModel!.key = "proxy/one";
  const receipts: Record<string, unknown> = {};
  const command = vi.fn(async (kind: string, input: { id?: string; arguments?: TextToolModelAction | string }) => {
    const requestId = String(Object.keys(receipts).length);
    let result: unknown;
    if (kind === "settings.registry.read") result = { items, version: "1" };
    else if (kind === "operator.invoke") {
      const action = typeof input.arguments === "object" ? input.arguments.action : "status";
      const model = tools.textToolModel!;
      if (action !== "status") tools.textToolModel = { ...model, override: action === "reset" ? null : action === "on", enabled: action === "on" };
      result = { textToolModel: tools.textToolModel };
    } else {
      const row: SettingsRegistryItem = items.find(item => item.id === input.id)!;
      const value = kind === "settings.override.clear" ? row.defaultValue : row.configuredValue;
      result = { ...row, configuredValue: value, effectiveValue: value, editableLayers: { global: value, session: null }, defaultChange: undefined };
    }
    receipts[requestId] = { status: "completed", result: { result: structuredClone(result) } };
    return { requestId };
  });
  const client = { command, getState: () => ({ commands: receipts }), subscribe: () => () => {} } as unknown as StudioClient;
  const owner = chat && !preview ? { ...context, sessionKind: "chat" as const } : context;
  const view = (language: "zh" | "en", group: "context" | "interaction" = "context") =>
    <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled>
      <SettingsRegistryProvider workspaceId={chat && preview ? CHAT_WORKSPACE_ID : undefined} client={client} context={owner}>
        <SettingsRegistryPane group={group} />
      </SettingsRegistryProvider>
    </PreviewModeProvider></I18nProvider>;
  return { client, command, view, tools };
}

it.each([false, true])("confirms a model grant, preserves it across language changes and revokes it (preview=%s)", async preview => {
  const { view, command } = fixture(preview);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const mounted = render(view("zh"));
  const allow = await screen.findByRole("button", { name: "为此模型长期允许" });
  fireEvent.click(allow);
  const modelDialog = screen.getByRole("alertdialog", { name: "高风险权限确认" });
  expect(modelDialog.textContent).toContain(preview ? "local/qwen3" : "proxy/one");
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  fireEvent.click(screen.getByRole("switch", { name: "从文本恢复工具调用" }));
  expect(screen.getByRole("alertdialog", { name: "高风险权限确认" }).textContent).toContain("所有未单独设置的模型");
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(confirm).not.toHaveBeenCalled();
  expect(command).toHaveBeenCalledTimes(preview ? 0 : 1);
  fireEvent.click(allow);
  fireEvent.click(screen.getByRole("button", { name: "确认长期允许" }));
  await screen.findByRole("button", { name: "撤销此模型的授权" });
  mounted.rerender(view("en"));
  expect(screen.getByText("Allowed (high risk) · Model override")).toBeTruthy();
  mounted.rerender(view("zh"));
  fireEvent.click(screen.getByRole("button", { name: "撤销此模型的授权" }));
  await screen.findByText("已关闭 · 此模型的设置");
  fireEvent.click(screen.getByRole("button", { name: "恢复继承" }));
  fireEvent.click(screen.getByRole("button", { name: "确认恢复继承" }));
  await screen.findByText("已关闭 · 默认拒绝");
  expect(confirm).not.toHaveBeenCalled();
  if (preview) expect(command).not.toHaveBeenCalled();
  else expect(command.mock.calls.slice(1)).toEqual(["on", "off", "reset"].map(action => ["operator.invoke", {
    commandId: "builtin.text-tools", arguments: { action, model: "proxy/one" },
  }]));
});

it.each([false, true])("Chat blocks all model actions even with a model and operator.invoke (preview=%s)", async preview => {
  const { view, command } = fixture(preview, true);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  const mounted = render(view("zh"));
  await screen.findByText(/纯对话不支持按模型更改文本工具权限/);
  mounted.rerender(view("en"));
  expect(screen.getByText(/Per-model text tool permissions are unavailable in Chat/)).toBeTruthy();
  for (const name of ["Always block", "Reset to inherited", "Always allow for this model"]) {
    const button = screen.getByRole("button", { name });
    expect(button.hasAttribute("disabled")).toBe(true);
    fireEvent.click(button);
  }
  mounted.rerender(view("zh"));
  expect(screen.getByText(/纯对话不支持按模型更改文本工具权限/)).toBeTruthy();
  expect(screen.getByRole("switch", { name: "从文本恢复工具调用" }).hasAttribute("disabled")).toBe(false);
  expect(confirm).not.toHaveBeenCalled();
  expect(command).toHaveBeenCalledTimes(preview ? 0 : 1);
});

it("explains the Chat restriction when the registry omits per-model permissions", async () => {
  const { view, tools } = fixture(false, true);
  delete tools.textToolModel;
  render(view("en"));
  await screen.findByText(/Per-model text tool permissions are unavailable in Chat/);
  expect(screen.queryByRole("button", { name: "Always allow for this model" })).toBeNull();
});

it.each([false, true])("compares defaults live and only acknowledges the selected choice (preview=%s)", async preview => {
  const { view, command } = fixture(preview);
  const mounted = render(view("zh", "interaction"));
  await screen.findByText("当前设置 · 旁路问答");
  mounted.rerender(view("en", "interaction"));
  expect(screen.getByText("New default · Steer")).toBeTruthy();
  mounted.rerender(view("zh", "interaction"));
  fireEvent.click(screen.getByRole("button", { name: "采用新默认值" }));
  await waitFor(() => expect(screen.queryByText("默认值已变更")).toBeNull());
  expect(screen.getByRole("combobox", { name: "运行中发送消息" }).textContent).toContain("直接引导");
  if (preview) expect(command).not.toHaveBeenCalled();
  else expect(command).toHaveBeenLastCalledWith("settings.override.clear", { sessionId: "settings", id: "steeringTarget", scope: "global", review: { current: "aside", next: "steer" } });
});

it("keeps the current value with its review snapshot", async () => {
  const { view, command } = fixture(false);
  render(view("en", "interaction"));
  fireEvent.click(await screen.findByRole("button", { name: "Keep current setting" }));
  await waitFor(() => expect(screen.queryByText("Default changed")).toBeNull());
  expect(command).toHaveBeenLastCalledWith("settings.value.set", { sessionId: "settings", id: "steeringTarget", scope: "global", value: "aside", review: { current: "aside", next: "steer" } });
});

it.each([false, true])("/text-tools binds changes to the displayed model and never submits a prompt (preview=%s)", async preview => {
  const { client, command } = fixture(preview);
  const onStatus = vi.fn();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const run = (args = "") => {
    const plan = composerSlashExecute(snapshotFromText(`/text-tools ${args}`), undefined, false)!;
    return executeSlashCommand(plan.command, plan.args, { client, preview, zh: false, onStatus, onInvokeError: vi.fn() } as unknown as SlashExecution);
  };
  expect(await run("on")).toBe(false);
  confirm.mockReturnValue(true);
  expect(await run("on")).toBe(true);
  expect(await run()).toBe(true);
  expect(onStatus).toHaveBeenLastCalledWith(expect.stringContaining("Allowed (high risk)"));
  if (preview) expect(command).not.toHaveBeenCalled();
  else expect(command.mock.calls.map(([, input]) => input.arguments)).toEqual(["status", "status", { action: "on", model: "proxy/one" }, "status"]);
});

it("a generic approval shortcut never gives persistent permission", () => {
  const onRespond = vi.fn();
  const interaction: ClientInteraction = {
    kind: "approval", interactionId: "text" as InteractionId, sessionId: "session" as SessionId, leaseGeneration: 1,
    title: "", approvalType: "text-tool-calls", detail: { model: "proxy/one", trigger: "calls", count: 1, preview: "read: file" },
  };
  const prompt = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}>
    <InteractionPrompt interaction={interaction} onRespond={onRespond} />
  </I18nProvider>;
  const mounted = render(prompt("zh"));
  expect(screen.queryByRole("button", { name: "允许一次" })).toBeNull();
  mounted.rerender(prompt("en"));
  fireEvent.keyDown(screen.getByRole("button", { name: "Always allow for this model" }), { key: "Enter", ctrlKey: true });
  expect(onRespond).not.toHaveBeenCalled();
  mounted.rerender(prompt("zh"));
  fireEvent.click(screen.getByRole("button", { name: "为此模型长期允许" }));
  expect(onRespond).toHaveBeenCalledWith("submit", "allow-for-model");
});

it("never offers a project-sourced grant", async () => {
  const { view, tools, command } = fixture(false);
  tools.scopePolicy = "read_only";
  render(view("en"));
  fireEvent.click(await screen.findByRole("button", { name: "Always allow for this model" }));
  fireEvent.click(screen.getByRole("switch", { name: "Recover tool calls from text" }));
  expect(command).toHaveBeenCalledTimes(1);
});
