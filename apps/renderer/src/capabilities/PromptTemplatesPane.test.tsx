import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import type { PromptTemplateRow } from "@omp-studio/studio-protocol";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { previewTemplateError } from "../preview/runtimeCatalogPreview";
import { PromptTemplatesPane, TemplateSource } from "./PromptTemplatesPane";

const originalUrl = window.location.href;
afterEach(() => { cleanup(); localStorage.clear(); window.history.replaceState(null, "", originalUrl); });

it("highlights Jinja expressions, filter pipes, statements, comments and shell arguments without altering the source", () => {
  const source = '{# Keep this comment #}\n{% if args %}\n{{ args[0] | trim | default("fallback") }}\n{% endif %}\n$ARGUMENTS $@[1:3] $@[2:] $@ $1';
  const { container } = render(<TemplateSource content={source} />);
  expect(container.querySelector("pre")?.textContent).toBe(source);
  expect([...container.querySelectorAll('mark[data-template-token="statement"]')].map(node => node.textContent)).toEqual(["{% if args %}", "{% endif %}"]);
  expect(container.querySelector('mark[data-template-token="comment"]')?.textContent).toBe("{# Keep this comment #}");
  expect([...container.querySelectorAll('[data-template-token="filter"]')].map(node => node.textContent)).toEqual(["| trim", "| default"]);
  expect([...container.querySelectorAll('mark[data-template-token="argument"]')].map(node => node.textContent)).toEqual(["$ARGUMENTS", "$@[1:3]", "$@[2:]", "$@", "$1"]);
});

it("keeps the native TemplateError line, original source and arguments across live language switches after a failed expansion", async () => {
  const row: PromptTemplateRow = { id: "legacy", name: "legacy", source: "(user)", description: "User-owned template", version: "v1" };
  const source = "# Review\n{{#if arguments}}\n$ARGUMENTS\n{{/if}}";
  const commands: Record<string, unknown> = {};
  let sequence = 0;
  const command = vi.fn(async (kind: string) => {
    const requestId = `template-${++sequence}`;
    const result = kind === "templates.list" ? { templates: [row] } : { template: row, content: source };
    commands[requestId] = kind === "templates.prepare"
      ? { status: "failed", error: { code: "INTERNAL_ERROR", message: `TemplateError: ${previewTemplateError().message}` } }
      : { status: "completed", result: { result } };
    return { requestId };
  });
  const client = { command, getState: () => ({ commands }) } as unknown as StudioClient;
  const insert = vi.fn();
  const surface = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled><PromptTemplatesPane client={client} sessionId="owner" available onInsert={insert} /></PreviewModeProvider></I18nProvider>;
  const mounted = render(surface("zh"));
  const args = await screen.findByLabelText("参数（可用引号包住含空格的参数）");
  await waitFor(() => expect(args).toHaveProperty("disabled", false));
  fireEvent.change(args, { target: { value: '"two words" {{not_a_template}}' } });
  fireEvent.click(screen.getByRole("button", { name: "预览展开结果" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("TemplateError");
  expect(alert.textContent).toContain("line 2:3");
  expect(mounted.container.querySelector(".runtime-template-source pre")?.textContent).toBe(source);
  expect(screen.queryByLabelText("展开的提示词")).toBeNull();
  expect(screen.getByRole("button", { name: "放入主对话输入框" })).toHaveProperty("disabled", true);
  mounted.rerender(surface("en"));
  expect(screen.getByRole("alert").textContent).toContain("Studio never rewrites template files automatically");
  expect(screen.getByLabelText("Arguments (quote values containing spaces)")).toHaveProperty("value", '"two words" {{not_a_template}}');
  expect(screen.getByRole("alert").textContent).toContain("line 2:3");
  mounted.rerender(surface("zh"));
  expect(screen.getByRole("alert").textContent).toContain("模板原文和参数已保留");
  expect(mounted.container.querySelector(".runtime-template-source pre")?.textContent).toBe(source);
  expect(command.mock.calls.map(([kind]) => kind)).toEqual(["templates.list", "templates.get", "templates.prepare"]);
  expect(insert).not.toHaveBeenCalled();
});

it("previews Jinja fixtures and a legacy fallback case without Host calls or marks, preserving the selected template on zh-en-zh", async () => {
  window.history.replaceState(null, "", "?preview=1&marks=off");
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const client = { command: vi.fn(), query: vi.fn() } as unknown as StudioClient;
  const surface = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled><PromptTemplatesPane client={client} available={false} onInsert={vi.fn()} /></PreviewModeProvider></I18nProvider>;
  const mounted = render(surface("zh"));
  fireEvent.click(await screen.findByRole("button", { name: /review-change/u }));
  const field = await screen.findByLabelText("参数（可用引号包住含空格的参数）");
  await waitFor(() => expect(field).toHaveProperty("disabled", false));
  fireEvent.change(field, { target: { value: "src/browser.ts {{opaque}}" } });
  fireEvent.click(screen.getByRole("button", { name: "预览展开结果" }));
  expect(await screen.findByLabelText("展开的提示词")).toHaveProperty("value", expect.stringContaining("src/browser.ts {{opaque}}"));
  expect(mounted.container.querySelector('[data-template-token="filter"]')).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /legacy-template/u }));
  await waitFor(() => expect(screen.getByRole("button", { name: "预览展开结果" })).toHaveProperty("disabled", false));
  fireEvent.click(screen.getByRole("button", { name: "预览展开结果" }));
  expect((await screen.findByRole("alert")).textContent).toContain("line 2:3");
  mounted.rerender(surface("en"));
  expect(screen.getByRole("alert").textContent).toContain("No insertable expansion was produced");
  expect(screen.getByRole("button", { name: /legacy-template/u }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByText(/Demo|演示/u)).toBeNull();
  mounted.rerender(surface("zh"));
  expect(screen.getByRole("alert").textContent).toContain("未生成可插入的展开结果");
  expect(client.command).not.toHaveBeenCalled();
  expect(client.query).not.toHaveBeenCalled();
});
