import { selectOption } from "./test/selectOption";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi, type Mock } from "vitest";
import { I18nProvider } from "./i18n";
import { PreviewModeProvider, WorkbenchLanguage } from "./preview/PreviewContext";
import { BackgroundProvider } from "./background/BackgroundProvider";
import { PREVIEW_MODE_STORAGE_KEY } from "./preview/mode";
import { __resetAppSettingsForTests, getAppSettings, updateAppSettings } from "./settings/appSettings";
import { getPreviewSidebarSettings, updatePreviewSidebarSettings } from "./preview/sidebarSettingsPreview";
import { BACKGROUND_STORAGE_KEY } from "./background/backgroundSettings";
import { setSettingsIntent } from "./pageIntents";
import { SettingsPage, type RuntimeSettingsApi } from "./SettingsPage";
import { __resetUpdatesForTests, type UpdatePrefs } from "./settings/updates";
import type { ApprovalModeId } from "./settings/tabs";

beforeAll(() => {
  class ResizeObserverStub { observe(): void {} unobserve(): void {} disconnect(): void {} }
  (globalThis as Record<string, unknown>).ResizeObserver = ResizeObserverStub;
  window.matchMedia = (query: string) => ({ matches: query.includes("prefers-reduced-motion"), media: query, addEventListener: () => undefined, removeEventListener: () => undefined }) as unknown as MediaQueryList;
});

afterEach(() => {
  cleanup();
  window.localStorage.removeItem(PREVIEW_MODE_STORAGE_KEY);
  window.localStorage.removeItem("omp.appSettings");
  window.localStorage.removeItem(BACKGROUND_STORAGE_KEY);
  window.sessionStorage.removeItem("omp.settingsIntent");
  __resetAppSettingsForTests(null);
  updatePreviewSidebarSettings({ confirmBeforeArchive: true, completionRetention: "untilViewed" });
  __resetUpdatesForTests();
  vi.unstubAllGlobals();
});

function renderSettings(options: { preview?: boolean; language?: "zh" | "en"; approvalMode?: "write"; onSetApprovalMode?: Mock<(mode: ApprovalModeId) => void>; runtimeSettings?: RuntimeSettingsApi } = {}) {
  window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, options.preview ? "1" : "0");
  return render(<PreviewModeProvider switchEnabled><I18nProvider forcedLanguage={options.language ?? "zh"}><BackgroundProvider preview={!!options.preview} theme="light">
    <SettingsPage onSetApprovalMode={options.onSetApprovalMode ?? vi.fn<(mode: ApprovalModeId) => void>()} {...(options.approvalMode ? { approvalMode: options.approvalMode } : {})} {...(options.runtimeSettings ? { runtimeSettings: options.runtimeSettings } : {})} />
  </BackgroundProvider></I18nProvider></PreviewModeProvider>);
}
function openTab(name: string) { fireEvent.click(screen.getByRole("tab", { name })); }

describe("settings navigation and real preferences", () => {
  it.each([false, true])("changes the mounted workbench language without persisting a demo preference (preview=%s)", async preview => {
    updateAppSettings({ language: "zh" });
    localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, preview ? "1" : "0");
    const stored = localStorage.getItem("omp.appSettings");
    render(<PreviewModeProvider switchEnabled><WorkbenchLanguage><BackgroundProvider preview={preview} theme="light">
      <SettingsPage onSetApprovalMode={vi.fn()} />
    </BackgroundProvider></WorkbenchLanguage></PreviewModeProvider>);
    selectOption(await screen.findByRole("combobox", { name: "界面语言" }), "English");
    const english = await screen.findByRole("combobox", { name: "Interface Language" });
    expect(getAppSettings().language).toBe(preview ? "zh" : "en");
    if (preview) expect(localStorage.getItem("omp.appSettings")).toBe(stored);
    selectOption(english, /Simplified Chinese/);
    expect(await screen.findByRole("combobox", { name: "界面语言" })).toBeTruthy();
  });

  it("groups controls by purpose across all settings tabs", () => {
    renderSettings();
    expect(screen.getAllByRole("tab").map(tab => tab.textContent)).toEqual([
      "常规与通知", "外观与布局", "对话与输入", "语音", "上下文与记忆", "工具与终端",
      "任务与代理", "模型与服务", "权限与安全", "更新与维护", "待支持",
    ]);
  });

  it("searches by English and configuration key, then opens and highlights the actual control in preview", async () => {
    renderSettings({ preview: true });
    const search = await screen.findByRole("searchbox", { name: "搜索设置" }, { timeout: 5000 });
    fireEvent.change(search, { target: { value: "edit.fuzzyThreshold" } });
    fireEvent.click(await screen.findByRole("button", { name: /编辑匹配阈值.*工具与终端/ }, { timeout: 5000 }));
    expect(screen.getByRole("tab", { name: "工具与终端" }).getAttribute("aria-selected")).toBe("true");
    const input = await screen.findByRole("spinbutton", { name: "编辑匹配阈值" }, { timeout: 5000 });
    await waitFor(() => expect(input.closest(".set-row")?.classList.contains("settings-search-highlight")).toBe(true));
    expect(document.activeElement).toBe(input);
  });

  it.each([
    { preview: false, language: "zh", label: "光效", group: "外观与布局" },
    { preview: true, language: "zh", label: "光效", group: "外观与布局" },
    { preview: false, language: "en", label: "Lighting", group: "Appearance and layout" },
    { preview: true, language: "en", label: "Lighting", group: "Appearance and layout" },
  ] as const)("finds and opens lighting from search (language=$language, preview=$preview)", async ({ preview, language, label, group }) => {
    renderSettings({ preview, language });
    fireEvent.change(await screen.findByRole("searchbox", {}, { timeout: 5000 }), { target: { value: label } });
    fireEvent.click(screen.getByRole("button", { name: new RegExp(label) }));
    expect(screen.getByRole("tab", { name: group }).getAttribute("aria-selected")).toBe("true");
    const control = await screen.findByRole("combobox", { name: label });
    await waitFor(() => expect(control.closest(".set-row")?.classList.contains("settings-search-highlight")).toBe(true));
  });

  it("allows changing categories with the keyboard", () => {
    renderSettings();
    const first = screen.getByRole("tab", { name: "常规与通知" });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    const next = screen.getByRole("tab", { name: "外观与布局" });
    expect(next.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(next);
  });

  it("preserves legacy group intents and targeted intents", async () => {
    setSettingsIntent("background");
    const first = renderSettings();
    expect(screen.getByRole("tab", { name: "外观与布局" }).getAttribute("aria-selected")).toBe("true");
    first.unmount();
    setSettingsIntent("voice", "dictation");
    renderSettings();
    expect(screen.getByRole("tab", { name: "语音" }).getAttribute("aria-selected")).toBe("true");
    expect(await screen.findByRole("region", { name: "语音输入设置" }, { timeout: 5000 })).toBeTruthy();
  });

  it("saves local appearance and startup settings; reset affects only its own section", () => {
    updateAppSettings({ theme: "dark", density: "cozy", restoreLastProject: false });
    renderSettings();
    openTab("外观与布局");
    selectOption(screen.getByRole("combobox", { name: "主题" }), "Light");
    expect(getAppSettings().theme).toBe("light");
    fireEvent.click(screen.getByRole("button", { name: "恢复外观默认值" }));
    expect(getAppSettings().density).toBe("standard");
    expect(getAppSettings().restoreLastProject).toBe(false);
    expect(window.localStorage.getItem("omp.appSettings")).toContain('"theme":"light"');
  });

  it.each([false, true])("changes and resets terminal right-click behavior without leaking preview preferences (preview=%s)", async preview => {
    updateAppSettings({ theme: "dark", restoreLastProject: false });
    const stored = localStorage.getItem("omp.appSettings");
    renderSettings({ preview }); openTab("工具与终端");
    const control = await screen.findByRole("combobox", { name: "鼠标右键行为" }, { timeout: 5000 });
    expect(control.textContent).toBe("弹出上下文菜单");
    expect(control.closest(".set-section")?.querySelector("h4")?.textContent).toBe("集成终端");
    selectOption(control, "有选区即复制，无选区即粘贴");
    expect(control.textContent).toBe("有选区即复制，无选区即粘贴");
    expect(getAppSettings().terminalRightClickBehavior).toBe(preview ? "menu" : "copyPaste");
    if (preview) expect(localStorage.getItem("omp.appSettings")).toBe(stored);
    else expect(localStorage.getItem("omp.appSettings")).toContain('"terminalRightClickBehavior":"copyPaste"');
    openTab("常规与通知"); openTab("工具与终端");
    expect(screen.getByRole("combobox", { name: "鼠标右键行为" }).textContent).toBe("有选区即复制，无选区即粘贴");
    fireEvent.click(screen.getByRole("button", { name: "恢复终端默认值" }));
    expect(control.textContent).toBe("弹出上下文菜单");
    expect(getAppSettings().terminalRightClickBehavior).toBe("menu");
    expect(getAppSettings().theme).toBe("dark"); expect(getAppSettings().restoreLastProject).toBe(false);
    if (preview) expect(localStorage.getItem("omp.appSettings")).toBe(stored);
  });

  it.each([false, true])("finds terminal right-click behavior by configuration key and focuses the actual setting (preview=%s)", async preview => {
    renderSettings({ preview, language: "en" });
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "terminalRightClickBehavior" } });
    fireEvent.click(screen.getByRole("button", { name: /Right-click behavior.*Tools and terminal/ }));
    expect(screen.getByRole("tab", { name: "Tools and terminal" }).getAttribute("aria-selected")).toBe("true");
    const control = await screen.findByRole("combobox", { name: "Right-click behavior" });
    await waitFor(() => expect(control.closest(".set-row")?.classList.contains("settings-search-highlight")).toBe(true));
    expect(document.activeElement).toBe(control);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "right click" } });
    expect(screen.getByRole("button", { name: /Right-click behavior.*Tools and terminal/ })).toBeTruthy();
  });

  it.each([false, true])("preserves the terminal preference during zh → en → zh on the mounted settings page (preview=%s)", preview => {
    localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, preview ? "1" : "0");
    const surface = (language: "zh" | "en") => <PreviewModeProvider switchEnabled><I18nProvider forcedLanguage={language}><BackgroundProvider preview={preview} theme="light">
      <SettingsPage onSetApprovalMode={vi.fn()} />
    </BackgroundProvider></I18nProvider></PreviewModeProvider>;
    const view = render(surface("zh")); openTab("工具与终端");
    const control = screen.getByRole("combobox", { name: "鼠标右键行为" });
    selectOption(control, "有选区即复制，无选区即粘贴");
    view.rerender(surface("en"));
    expect(screen.getByRole("combobox", { name: "Right-click behavior" })).toBe(control);
    expect(control.textContent).toBe("Copy selection, or paste when nothing is selected");
    expect(screen.getByRole("heading", { name: "Integrated terminal" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reset terminal settings" })).toBeTruthy();
    view.rerender(surface("zh"));
    expect(screen.getByRole("combobox", { name: "鼠标右键行为" })).toBe(control);
    expect(control.textContent).toBe("有选区即复制，无选区即粘贴");
    expect(screen.getByRole("heading", { name: "集成终端" })).toBeTruthy();
    if (preview) expect(localStorage.getItem("omp.appSettings")).toBeNull();
  });

  it("restores persisted terminal behavior and defaults older preferences to the menu", () => {
    __resetAppSettingsForTests('{"theme":"dark"}');
    expect(getAppSettings().terminalRightClickBehavior).toBe("menu");
    const view = renderSettings(); openTab("工具与终端");
    selectOption(screen.getByRole("combobox", { name: "鼠标右键行为" }), "有选区即复制，无选区即粘贴");
    const stored = localStorage.getItem("omp.appSettings");
    view.unmount(); __resetAppSettingsForTests(stored);
    renderSettings(); openTab("工具与终端");
    expect(screen.getByRole("combobox", { name: "鼠标右键行为" }).textContent).toBe("有选区即复制，无选区即粘贴");
  });

  it.each([false, true])("defaults to until viewed and keeps the sidebar preference isolated (preview=%s)", async preview => {
    __resetAppSettingsForTests('{"notifyTaskDone":false}');
    localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, preview ? "1" : "0");
    const surface = (language: "zh" | "en") => <PreviewModeProvider switchEnabled><I18nProvider forcedLanguage={language}><BackgroundProvider preview={preview} theme="light">
      <SettingsPage onSetApprovalMode={vi.fn()} />
    </BackgroundProvider></I18nProvider></PreviewModeProvider>;
    const view = render(surface("zh"));
    fireEvent.change(await screen.findByRole("searchbox"), { target: { value: "未读" } });
    fireEvent.click(screen.getByRole("button", { name: /侧栏「已完成」标记保留时间.*对话与输入/ }));
    const control = await screen.findByRole("combobox", { name: "侧栏「已完成」标记保留时间" });
    expect(control.textContent).toBe("直到查看");
    selectOption(control, "10 分钟");
    view.rerender(surface("en"));
    expect(screen.getByRole("combobox", { name: "Keep completion markers in the sidebar" })).toBe(control);
    expect(control.textContent).toBe("10 minutes");
    view.rerender(surface("zh"));
    expect(control.textContent).toBe("10 分钟");
    view.unmount();
    __resetAppSettingsForTests(localStorage.getItem("omp.appSettings"));
    expect(getAppSettings().completionRetention).toBe(preview ? "untilViewed" : "10m");
    expect(getPreviewSidebarSettings().completionRetention).toBe(preview ? "10m" : "untilViewed");
    expect(getAppSettings().notifyTaskDone).toBe(false);
  });

  it.each([false, true])("saves and searches the archive confirmation preference (preview=%s)", async preview => {
    const mounted = renderSettings({ preview });
    openTab("对话与输入");
    const control = screen.getByRole("switch", { name: "归档会话前确认" });
    expect(control.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(control);
    expect(control.getAttribute("aria-checked")).toBe("false");
    expect(getAppSettings().confirmBeforeArchive).toBe(preview);
    if (preview) {
      expect(getPreviewSidebarSettings().confirmBeforeArchive).toBe(false);
      expect(localStorage.getItem("omp.appSettings")).toBeNull();
    } else {
      expect(localStorage.getItem("omp.appSettings")).toContain('"confirmBeforeArchive":false');
    }
    mounted.unmount();
    if (!preview) __resetAppSettingsForTests(localStorage.getItem("omp.appSettings"));
    renderSettings({ preview });
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "archive" } });
    fireEvent.click(screen.getByRole("button", { name: /归档会话前确认.*对话与输入/ }));
    const reopened = await screen.findByRole("switch", { name: "归档会话前确认" });
    await waitFor(() => expect(reopened.closest(".set-row")?.classList.contains("settings-search-highlight")).toBe(true));
    expect(reopened.getAttribute("aria-checked")).toBe("false");
  });

  it.each([false, true])("keeps the archive choice while switching zh → en → zh (preview=%s)", preview => {
    localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, preview ? "1" : "0");
    const surface = (language: "zh" | "en") => <PreviewModeProvider switchEnabled><I18nProvider forcedLanguage={language}><BackgroundProvider preview={preview} theme="light">
      <SettingsPage onSetApprovalMode={vi.fn()} />
    </BackgroundProvider></I18nProvider></PreviewModeProvider>;
    const mounted = render(surface("zh"));
    openTab("对话与输入");
    const control = screen.getByRole("switch", { name: "归档会话前确认" });
    fireEvent.click(control);
    mounted.rerender(surface("en"));
    expect(screen.getByRole("switch", { name: "Confirm before archiving sessions" })).toBe(control);
    expect(control.getAttribute("aria-checked")).toBe("false");
    mounted.rerender(surface("zh"));
    expect(screen.getByRole("switch", { name: "归档会话前确认" })).toBe(control);
    expect(control.getAttribute("aria-checked")).toBe("false");
  });

  it("describes unsupported features without fake controls", async () => {
    renderSettings();
    openTab("待支持");
    expect(await screen.findByText("大段粘贴处理", {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "大段粘贴处理" })).toBeNull();
  });

  it("exposes an accessible English navigation and the real approval action", async () => {
    const change = vi.fn();
    renderSettings({ language: "en", approvalMode: "write", onSetApprovalMode: change });
    openTab("Permissions and security");
    selectOption(await screen.findByRole("combobox", { name: "Approval Mode" }, { timeout: 5000 }), "Yolo");
    expect(change).toHaveBeenCalledWith("yolo");
    expect(screen.getByRole("searchbox", { name: "Search settings" })).toBeTruthy();
  });

  it("preserves update preferences across reopen", async () => {
    let prefs: UpdatePrefs = { mirrorPrefix: "", autoCheck: true, skippedAppVersion: "", runtimeChannel: "stable", preferHotUpdate: true, lastIndexSequence: 0 };
    const setUpdatePrefs = vi.fn(async (patch: Partial<UpdatePrefs>) => { prefs = { ...prefs, ...patch }; return prefs; });
    vi.stubGlobal("ompStudioChrome", { getUpdatePrefs: vi.fn(async () => prefs), setUpdatePrefs });
    const view = renderSettings();
    openTab("更新与维护");
    const toggle = await screen.findByRole("switch", { name: "自动下载更新" }, { timeout: 5000 });
    await waitFor(() => expect((toggle as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(toggle);
    await waitFor(() => expect(setUpdatePrefs).toHaveBeenCalledWith({ autoDownload: false }));
    view.unmount(); __resetUpdatesForTests();
    renderSettings(); openTab("更新与维护");
    await waitFor(() => expect(screen.getByRole("switch", { name: "自动下载更新" }).getAttribute("aria-checked")).toBe("false"));
  });
});

describe("Runtime settings and preview isolation", () => {
  it("keeps preview changes in the preview after moving between categories", async () => {
    const onSet = vi.fn();
    renderSettings({ preview: true, runtimeSettings: { onSet } });
    openTab("对话与输入");
    selectOption(await screen.findByRole("combobox", { name: "Steering 消息处理" }, { timeout: 5000 }), "一次处理全部");
    openTab("工具与终端"); openTab("对话与输入");
    expect(screen.getByRole("combobox", { name: "Steering 消息处理" }).textContent).toBe("一次处理全部");
    expect(onSet).not.toHaveBeenCalled();
    expect(window.localStorage.getItem("omp.appSettings")).toBeNull();
  });

  it("keeps feature-setting previews local when navigating away and back", async () => {
    renderSettings({ preview: true });
    openTab("上下文与记忆");
    const idle = await screen.findByRole("switch", { name: "空闲压缩" }, { timeout: 5000 });
    const next = idle.getAttribute("aria-checked") === "true" ? "false" : "true";
    fireEvent.click(idle);
    await waitFor(() => expect(idle.getAttribute("aria-checked")).toBe(next));
    openTab("常规与通知");
    openTab("上下文与记忆");
    expect(screen.getByRole("switch", { name: "空闲压缩" }).getAttribute("aria-checked")).toBe(next);
  });

  it("restores inherited idle recap in preview and remembers global changes behind the session override", async () => {
    window.history.replaceState(null, "", "?preview=1&marks=off");
    const surface = (language: "zh" | "en") => <PreviewModeProvider><I18nProvider forcedLanguage={language}>
      <BackgroundProvider preview theme="light"><SettingsPage onSetApprovalMode={vi.fn()} /></BackgroundProvider>
    </I18nProvider></PreviewModeProvider>;
    try {
      setSettingsIntent("interaction");
      const mounted = render(surface("zh"));
      const recap = await screen.findByRole("switch", { name: "空闲回顾" });
      const row = within(recap.closest(".set-row")!);
      expect(recap.getAttribute("aria-checked")).toBe("false");
      mounted.rerender(surface("en"));
      expect(screen.getByRole("switch", { name: "Idle recap" })).toBe(recap);
      expect(row.getByText("Runtime")).toBeTruthy();
      fireEvent.click(row.getByRole("button", { name: "Clear session override" }));
      expect(recap.getAttribute("aria-checked")).toBe("true");
      expect(row.getByText("Default")).toBeTruthy();
      expect(row.queryByRole("button", { name: "Clear session override" })).toBeNull();
      mounted.rerender(surface("zh"));
      expect(row.getByText("默认值")).toBeTruthy();
      expect(recap.getAttribute("aria-checked")).toBe("true");

      fireEvent.click(recap);
      expect(row.getByText("用户")).toBeTruthy();
      selectOption(screen.getByRole("combobox", { name: "运行设置保存范围" }), "仅当前会话");
      fireEvent.click(recap);
      expect(recap.getAttribute("aria-checked")).toBe("true");
      fireEvent.click(row.getByRole("button", { name: "清除会话覆盖" }));
      expect(recap.getAttribute("aria-checked")).toBe("false");
      expect(row.getByText("用户")).toBeTruthy();
      expect(screen.queryByText(/演示设置已更新/)).toBeNull();
    } finally { window.history.replaceState(null, "", "/"); }
  });

  it("does not announce demo saves when preview marks are off", async () => {
    window.history.replaceState(null, "", "?preview=1&marks=off");
    try {
      renderSettings({ preview: true });
      openTab("对话与输入");
      selectOption(await screen.findByRole("combobox", { name: "引擎" }), "关闭");
      await waitFor(() => expect(screen.queryByText("预测设置已保存。")).toBeNull());
      expect(screen.queryByText(/演示设置已更新/)).toBeNull();
    } finally { window.history.replaceState(null, "", "/"); }
  });

  it("exposes previously hidden session storage settings in preview", async () => {
    renderSettings({ preview: true });
    openTab("更新与维护");
    expect(await screen.findByRole("switch", { name: "后台自动压缩闲置会话" })).toBeTruthy();
    expect(screen.getByRole("spinbutton", { name: "闲置天数" })).toBeTruthy();
  });

  it("explains that OTLP can only be saved globally and requires a restart", async () => {
    renderSettings({ preview: true });
    openTab("更新与维护");
    selectOption(screen.getByRole("combobox", { name: "运行设置保存范围" }), "仅当前会话");
    const toggle = await screen.findByRole("switch", { name: "OTLP 导出" });
    expect((toggle as HTMLButtonElement).disabled).toBe(true);
    expect(within(toggle.closest(".set-row")!).getByText("此设置只能保存到用户配置。")).toBeTruthy();
    selectOption(screen.getByRole("combobox", { name: "运行设置保存范围" }), "用户配置");
    fireEvent.click(toggle);
    expect(await within(toggle.closest(".set-row")!).findByText("已保存，需重启 Runtime 后生效。")).toBeTruthy();
  });
});
