import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { M6MigrationHarness } from "./M6MigrationHarness";

afterEach(() => { cleanup(); localStorage.clear(); history.replaceState(null, "", "/"); });

it.each(["real", "preview-on", "preview-off"])("renders M6 %s and preserves provider and rule drafts through zh/en/zh", async mode => {
  history.replaceState(null, "", mode === "real" ? "/?surface=m6" : `/?surface=m6&preview=1&marks=${mode === "preview-on" ? "on" : "off"}`);
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled={mode !== "real"}><M6MigrationHarness /></PreviewModeProvider></I18nProvider>;
  const view = render(page("zh"));
  expect(screen.getByRole("heading", { name: "产品能力验收" })).toBeTruthy();
  expect(await screen.findByRole("switch", { name: "云端朗读（TTS）" })).toBeTruthy();
  expect(screen.getByRole("status", { name: "规则建议改用" })).toBeTruthy();
  expect(screen.getByText("已由用户拒绝")).toBeTruthy();
  const icon = screen.getByLabelText("Runtime 供应商图标");
  fireEvent.change(icon, { target: { value: "cpu" } });
  fireEvent.change(screen.getByLabelText("触发时显示的指引"), { target: { value: "Keep this draft" } });
  view.rerender(page("en"));
  expect(screen.getByDisplayValue("cpu")).toBeTruthy();
  expect(screen.getByDisplayValue("Keep this draft")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Product capability checks" })).toBeTruthy();
  expect(screen.getByRole("status", { name: "Redirected by tool rule" })).toBeTruthy();
  view.rerender(page("zh"));
  expect(screen.getByDisplayValue("Keep this draft")).toBeTruthy();
  if (mode === "preview-off") expect(screen.queryByText(/演示|DEMO/)).toBeNull();
});
