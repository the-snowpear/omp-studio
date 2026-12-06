import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { SettingsRegistryValue } from "@omp-studio/studio-protocol";
import { I18nProvider } from "../i18n";
import { ToolInterceptorRulesEditor } from "./ToolInterceptorRulesEditor";

afterEach(cleanup);

it("saves separate target patterns when expanding a string-valued tool rule", () => {
  const save = vi.fn();
  render(
    <I18nProvider forcedLanguage="en">
      <ToolInterceptorRulesEditor
        value={[{ tools: "eval", message: "Use a direct tool." }]}
        label="Tool interception rules" disabled={false} save={save}
      />
    </I18nProvider>,
  );
  const tools = screen.getByLabelText("Tool names or globs");
  fireEvent.change(tools, { target: { value: "bash" } });
  fireEvent.click(screen.getByRole("button", { name: "Save rules" }));
  expect(save).toHaveBeenLastCalledWith([{ tools: "bash", message: "Use a direct tool." }]);
  fireEvent.change(tools, { target: { value: "eval, bash" } });
  fireEvent.click(screen.getByRole("button", { name: "Save rules" }));
  expect(save).toHaveBeenLastCalledWith([{ tools: ["eval", "bash"], message: "Use a direct tool." }]);
});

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

it("creates path-scoped rules and leaves regex validation to Runtime", () => {
  const save = vi.fn();
  render(<I18nProvider forcedLanguage="en"><ToolInterceptorRulesEditor value={[]} label="Tool interception rules" disabled={false} save={save} /></I18nProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Add path group" }));
  fireEvent.change(screen.getByLabelText("pathPrefix"), { target: { value: "/repo" } });
  fireEvent.click(screen.getAllByRole("button", { name: "Add rule" })[0]!);
  fireEvent.change(screen.getByLabelText("Guidance when matched"), { target: { value: "Use a direct tool." } });
  fireEvent.change(screen.getByLabelText("Regex prefilter"), { target: { value: "[" } });
  fireEvent.click(screen.getByRole("button", { name: "Save rules" }));
  expect(save).toHaveBeenCalledWith([{ pathPrefix: "/repo", rules: [{ message: "Use a direct tool.", pattern: "[" }] }]);
  expect(screen.queryByRole("alert")).toBeNull();
});

function typeContinuously(input: HTMLInputElement, value: string) {
  let expected = input.value;
  for (const character of value) {
    expected += character;
    fireEvent.change(input, { target: { value: input.value + character } });
    expect(input.value).toBe(expected);
  }
}

it("keeps commas and spaces during continuous typing and parses lists only for saved values", () => {
  const save = vi.fn();
  const initial: SettingsRegistryValue[] = [{
    paths: [], pathPrefixes: [], rules: [{ tools: [], message: "Use a direct tool." }],
  }];
  const view = render(
    <I18nProvider forcedLanguage="en">
      <ToolInterceptorRulesEditor value={initial} label="Tool interception rules" disabled={false} save={save} />
    </I18nProvider>,
  );
  typeContinuously(screen.getByLabelText("Tool names or globs") as HTMLInputElement, "bash, edit");
  typeContinuously(screen.getByLabelText("paths") as HTMLInputElement, "src/, docs/");
  typeContinuously(screen.getByLabelText("pathPrefixes") as HTMLInputElement, "src/, docs/");
  expect(save).not.toHaveBeenCalled();
  view.rerender(
    <I18nProvider forcedLanguage="zh">
      <ToolInterceptorRulesEditor value={initial} label="Tool interception rules" disabled={false} save={save} />
    </I18nProvider>,
  );
  expect((screen.getByLabelText("工具名或 glob") as HTMLInputElement).value).toBe("bash, edit");
  expect((screen.getByLabelText("paths") as HTMLInputElement).value).toBe("src/, docs/");
  fireEvent.click(screen.getByRole("button", { name: "保存规则" }));
  expect(save).toHaveBeenCalledWith([{
    paths: ["src/", "docs/"], pathPrefixes: ["src/", "docs/"],
    rules: [{ tools: ["bash", "edit"], message: "Use a direct tool." }],
  }]);
});

it.each(["rules", "values", "items"])("preserves unknown nested %s entries verbatim while editing recognized rules", rulesKey => {
  const unknown = { paths: ["vendor/"], rules: [{ match: "future*", options: { enabled: false, count: 3 } }] };
  const opaque: SettingsRegistryValue[] = [unknown, ["future", { mode: "custom" }], null, "future rule"];
  const initial: SettingsRegistryValue[] = [{
    pathPrefix: "src/", metadata: { version: 2 },
    [rulesKey]: [{ tools: ["bash"], message: "Before", extra: { untouched: true } }, ...opaque],
  }];
  const save = vi.fn();
  render(
    <I18nProvider forcedLanguage="en">
      <ToolInterceptorRulesEditor value={initial} label="Tool interception rules" disabled={false} save={save} />
    </I18nProvider>,
  );
  expect(screen.getAllByLabelText("Guidance when matched")).toHaveLength(1);
  fireEvent.change(screen.getByLabelText("Guidance when matched"), { target: { value: "After" } });
  fireEvent.click(screen.getByRole("button", { name: "Save rules" }));
  expect(save).toHaveBeenCalledWith([{
    pathPrefix: "src/", metadata: { version: 2 },
    [rulesKey]: [{ tools: ["bash"], message: "After", extra: { untouched: true } }, ...opaque],
  }]);
  expect(save.mock.calls[0]![0][0][rulesKey][1]).toBe(unknown);
});

it("retains unfinished threshold drafts and forwards nonfinite literals without serializing them as null", () => {
  const save = vi.fn();
  render(
    <I18nProvider forcedLanguage="en">
      <ToolInterceptorRulesEditor value={[{ message: "Use a direct tool." }]} label="Tool interception rules" disabled={false} save={save} />
    </I18nProvider>,
  );
  const threshold = screen.getByLabelText("Minimum probability (0–1)") as HTMLInputElement;
  typeContinuously(threshold, "0.");
  typeContinuously(threshold, "9");
  fireEvent.click(screen.getByRole("button", { name: "Save rules" }));
  expect(save).toHaveBeenLastCalledWith([{ message: "Use a direct tool.", threshold: 0.9 }]);
  fireEvent.change(threshold, { target: { value: "1e309" } });
  fireEvent.click(screen.getByRole("button", { name: "Save rules" }));
  expect(save).toHaveBeenLastCalledWith([{ message: "Use a direct tool.", threshold: "1e309" }]);
  expect(JSON.stringify(save.mock.calls.at(-1)![0])).toContain('"threshold":"1e309"');
});

it("hides the add-path-key selector once every path key is present", () => {
  render(
    <I18nProvider forcedLanguage="en">
      <ToolInterceptorRulesEditor
        value={[{ path: "src/a.ts", paths: ["src/"], pathPrefix: "src/", pathPrefixes: ["src/"], rules: [] }]}
        label="Tool interception rules" disabled={false} save={vi.fn()}
      />
    </I18nProvider>,
  );
  expect(screen.queryByRole("combobox")).toBeNull();
});
