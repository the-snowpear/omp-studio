import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { SettingsRegistryValue } from "@omp-studio/studio-protocol";
import { I18nProvider } from "../i18n";
import { ToolInterceptorRulesEditor } from "./ToolInterceptorRulesEditor";

afterEach(cleanup);

it("edits every rule field inside an authored path group and retains all path keys and its nested key", () => {
  const initial: SettingsRegistryValue[] = [{
    path: "/repo", pathPrefixes: ["/repo/packages", "C:/repo/packages"],
    values: [{ tools: ["eval"], suggestedTool: "bash", whenPolicy: "prompt", pattern: "exec\\s*\\(", flags: "i", question: "Use direct tools?", threshold: 0.7, message: "Prefer a direct shell command." }],
  }];
  const save = vi.fn();
  const view = render(<I18nProvider forcedLanguage="zh"><ToolInterceptorRulesEditor value={initial} label="Tool interception rules" disabled={false} save={save} /></I18nProvider>);
  expect(view.getByText(/judge 模型角色/u)).toBeTruthy();
  expect(view.getByText(/fail-open/u)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("工具名或 glob"), { target: { value: "eval, mcp__*" } });
  fireEvent.change(screen.getByLabelText("建议替代工具"), { target: { value: "read" } });
  fireEvent.click(screen.getByRole("combobox", { name: "审批策略匹配" }));
  fireEvent.click(screen.getByRole("option", { name: "allow" }));
  fireEvent.change(screen.getByLabelText("正则预筛选模式"), { target: { value: "readFile\\(" } });
  fireEvent.change(screen.getByLabelText("正则 flags"), { target: { value: "im" } });
  fireEvent.change(screen.getByLabelText("最低概率阈值（0–1）"), { target: { value: "0.9" } });
  fireEvent.change(screen.getByLabelText("交给 judge 的是非问题"), { target: { value: "Can read be used directly?" } });
  fireEvent.change(screen.getByLabelText("触发时显示的指引"), { target: { value: "Use read directly." } });
  fireEvent.change(screen.getByLabelText("path"), { target: { value: "/repo/app" } });
  fireEvent.change(screen.getByLabelText("pathPrefixes"), { target: { value: "/repo/packages, /repo/tests" } });
  fireEvent.click(screen.getByRole("button", { name: "保存规则" }));

  expect(save).toHaveBeenCalledWith([{
    path: "/repo/app", pathPrefixes: ["/repo/packages", "/repo/tests"],
    values: [{ tools: ["eval", "mcp__*"], suggestedTool: "read", whenPolicy: "allow", pattern: "readFile\\(", flags: "im", question: "Can read be used directly?", threshold: 0.9, message: "Use read directly." }],
  }]);
  view.rerender(<I18nProvider forcedLanguage="en"><ToolInterceptorRulesEditor value={initial} label="Tool interception rules" disabled={false} save={save} /></I18nProvider>);
  expect(view.getByText(/configured judge model role/u)).toBeTruthy();
  expect(view.getByText(/fail open/u)).toBeTruthy();
  view.rerender(<I18nProvider forcedLanguage="zh"><ToolInterceptorRulesEditor value={initial} label="Tool interception rules" disabled={false} save={save} /></I18nProvider>);
  expect(view.getByText(/judge 模型角色/u)).toBeTruthy();
});

it("validates regex input before saving and creates path-scoped rule entries", () => {
  const save = vi.fn();
  render(<I18nProvider forcedLanguage="en"><ToolInterceptorRulesEditor value={[]} label="Tool interception rules" disabled={false} save={save} /></I18nProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Add path group" }));
  fireEvent.change(screen.getByLabelText("pathPrefix"), { target: { value: "/repo" } });
  fireEvent.click(screen.getAllByRole("button", { name: "Add rule" })[0]!);
  fireEvent.change(screen.getByLabelText("Guidance when matched"), { target: { value: "Use a direct tool." } });
  fireEvent.change(screen.getByLabelText("Regex prefilter"), { target: { value: "[" } });
  fireEvent.click(screen.getByRole("button", { name: "Save rules" }));
  expect(screen.getByRole("alert").textContent).toBe("The regex pattern or flags are invalid.");
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Regex prefilter"), { target: { value: "read\\(" } });
  fireEvent.click(screen.getByRole("button", { name: "Save rules" }));
  expect(save).toHaveBeenCalledWith([{ pathPrefix: "/repo", rules: [{ message: "Use a direct tool.", pattern: "read\\(" }] }]);
});
