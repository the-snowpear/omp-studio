import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { PreviewSurface } from "../preview/PreviewContext";
import { WindowPinButton } from "./DockMenus";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it.each([false, true])("shows a saved topmost window as independent on Wayland (preview=%s)", preview => {
  vi.stubGlobal("ompStudioChrome", { prepareFloatWindow: vi.fn(), supportsFloatTopmost: false });
  const change = vi.fn();
  const view = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewSurface preview={preview}>
    <WindowPinButton mode="topmost" workspaceAvailable onChange={change} />
  </PreviewSurface></I18nProvider>;
  const { rerender } = render(view("zh"));
  fireEvent.click(screen.getByRole("button", { name: "固定浮窗" }));
  for (const language of ["zh", "en", "zh"] as const) {
    rerender(view(language));
    const zh = language === "zh";
    const top = screen.getByRole("menuitemradio", { name: zh ? "独立窗口并置顶" : "Always-on-top window" });
    expect(top.hasAttribute("disabled")).toBe(true);
    expect(top.getAttribute("aria-description")).toBe(zh ? "Wayland 下不支持窗口置顶" : "Always on top is unavailable on Wayland");
    expect(screen.getByRole("menuitemradio", { name: zh ? "独立窗口" : "Independent window", checked: true }).hasAttribute("disabled")).toBe(false);
    fireEvent.click(top);
  }
  expect(change).not.toHaveBeenCalled();
});
