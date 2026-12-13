import { selectOption } from "./test/selectOption";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi, type Mock } from "vitest";
import type { RuntimeSettingsReadModel, StudioClient } from "@omp-studio/client-contract";
import { GUI_SETTING_KEYS } from "@omp-studio/studio-protocol";
import { I18nProvider } from "./i18n";
import { PreviewModeProvider } from "./preview/PreviewContext";
import { BackgroundProvider } from "./background/BackgroundProvider";
import { PREVIEW_MODE_STORAGE_KEY } from "./preview/mode";
import { __resetAppSettingsForTests, getAppSettings, updateAppSettings } from "./settings/appSettings";
import { getPreviewArchiveConfirmation, setPreviewArchiveConfirmation } from "./preview/archiveConfirmationPreview";
import { BACKGROUND_STORAGE_KEY } from "./background/backgroundSettings";
import { SETTINGS_GUI_COVERAGE } from "./settings/catalog";
import { setSettingsIntent, SettingsPage, type RuntimeSettingsApi } from "./SettingsPage";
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
  setPreviewArchiveConfirmation(true);
  __resetUpdatesForTests();
  vi.unstubAllGlobals();
});

const snapshot: RuntimeSettingsReadModel = {
  "edit.autoRepair.enabled": true, "features.unexpectedStopDetection": "smart", extendedContext: true,
  "compaction.asyncEnabled": true, "compaction.methodOrder": ["remote", "snapcompact", "handoff", "shake", "soft"],
  "providers.openai-codex.codeMode": "off", steeringMode: "one-at-a-time", followUpMode: "one-at-a-time",
  interruptMode: "immediate", "edit.fuzzyThreshold": 0.95, "compaction.enabled": true,
  "task.maxConcurrency": 32, "retry.enabled": true,
};
function renderSettings(options: { preview?: boolean; language?: "zh" | "en"; approvalMode?: "write"; onSetApprovalMode?: Mock<(mode: ApprovalModeId) => void>; runtimeSettings?: RuntimeSettingsApi } = {}) {
  window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, options.preview ? "1" : "0");
  return render(<PreviewModeProvider switchEnabled><I18nProvider forcedLanguage={options.language ?? "zh"}><BackgroundProvider preview={!!options.preview} theme="light">
    <SettingsPage onSetApprovalMode={options.onSetApprovalMode ?? vi.fn<(mode: ApprovalModeId) => void>()} {...(options.approvalMode ? { approvalMode: options.approvalMode } : {})} {...(options.runtimeSettings ? { runtimeSettings: options.runtimeSettings } : {})} />
  </BackgroundProvider></I18nProvider></PreviewModeProvider>);
}
function openTab(name: string) { fireEvent.click(screen.getByRole("tab", { name })); }

describe("settings navigation and real preferences", () => {
  it("groups controls by purpose and covers each existing Runtime GUI setting once", () => {
    renderSettings();
    expect(screen.getAllByRole("tab").map(tab => tab.textContent)).toEqual([
      "常规与通知", "外观与布局", "对话与输入", "语音", "上下文与记忆", "工具与终端",
      "任务与代理", "模型与服务", "权限与安全", "更新与维护", "待支持",
    ]);
    expect(new Set(SETTINGS_GUI_COVERAGE).size).toBe(GUI_SETTING_KEYS.length);
    expect([...SETTINGS_GUI_COVERAGE].sort()).toEqual([...GUI_SETTING_KEYS].sort());
  });

  it("searches by English and configuration key, then opens and highlights the actual control", async () => {
    renderSettings({ runtimeSettings: { snapshot, onSet: vi.fn() } });
    const search = screen.getByRole("searchbox", { name: "搜索设置" });
    fireEvent.change(search, { target: { value: "edit.fuzzyThreshold" } });
    fireEvent.click(screen.getByRole("button", { name: /编辑匹配阈值.*工具与终端/ }));
    expect(screen.getByRole("tab", { name: "工具与终端" }).getAttribute("aria-selected")).toBe("true");
    const input = await screen.findByRole("spinbutton", { name: "编辑匹配阈值" }, { timeout: 5000 });
    await waitFor(() => expect(input.closest(".set-row")?.classList.contains("settings-search-highlight")).toBe(true));
    expect(document.activeElement).toBe(input);
    fireEvent.change(search, { target: { value: "message delivery" } });
    expect(screen.getByRole("button", { name: /Steering 消息处理/ })).toBeTruthy();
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
    expect(await screen.findByRole("heading", { name: /语音输入/ })).toBeTruthy();
  });

  it.each(["direct link", "search"] as const)("loads analysis engine paths on the first Files visit via %s", async entry => {
    const settings = [{ key: "binja.installDir", value: "C:/Binary Ninja", source: "env" }];
    const command = vi.fn(async () => ({ requestId: "feature-settings" }));
    const client = {
      command,
      query: vi.fn(async () => { throw new Error("Time Travel unavailable"); }),
      getState: () => ({ commands: { "feature-settings": { status: "completed", result: { result: { settings } } } } }),
    } as unknown as StudioClient;
    const nativeContext = {
      available: true,
      sessionId: "s",
      capabilities: {
        profile: "limited" as const, hash: "settings", generatedAt: "2026-12-02",
        capabilities: ["preferences.features.get", "preferences.features.set"].map(id => ({ id, grade: "stable" as const, version: 1, evidence: "test" })),
      },
    };
    const surface = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}>
      <BackgroundProvider preview={false} theme="light"><SettingsPage client={client} nativeContext={nativeContext} onSetApprovalMode={vi.fn()} /></BackgroundProvider>
    </I18nProvider>;
    if (entry === "direct link") setSettingsIntent("files", "binja.installDir");
    const mounted = render(surface("zh"));
    if (entry === "search") {
      fireEvent.change(screen.getByRole("searchbox"), { target: { value: "binja.installDir" } });
      fireEvent.click(screen.getByRole("button", { name: /Binary Ninja 安装目录/ }));
    }
    const input = screen.getByRole("textbox", { name: "Binary Ninja 安装目录" });
    await waitFor(() => {
      expect(input).toHaveProperty("disabled", false);
      expect(input).toHaveProperty("value", "C:/Binary Ninja");
    });
    expect(within(input.closest(".set-row")!).getByText("环境变量")).toBeTruthy();
    fireEvent.change(input, { target: { value: "D:/Binary Ninja draft" } });
    mounted.rerender(surface("en"));
    expect(screen.getByRole("textbox", { name: "Binary Ninja install directory" })).toHaveProperty("value", "D:/Binary Ninja draft");
    expect(within(input.closest(".set-row")!).getByText("Environment")).toBeTruthy();
    mounted.rerender(surface("zh"));
    expect(screen.getByRole("textbox", { name: "Binary Ninja 安装目录" })).toBe(input);
    expect(within(input.closest(".set-row")!).getByText("环境变量")).toBeTruthy();
    expect(command.mock.calls).toEqual([["preferences.features.get", { sessionId: "s" }]]);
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
    const control = screen.getByRole("combobox", { name: "鼠标右键行为" });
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

  it.each([false, true])("saves and searches the archive confirmation preference (preview=%s)", async preview => {
    const mounted = renderSettings({ preview });
    openTab("对话与输入");
    const control = screen.getByRole("switch", { name: "归档会话前确认" });
    expect(control.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(control);
    expect(control.getAttribute("aria-checked")).toBe("false");
    expect(getAppSettings().confirmBeforeArchive).toBe(preview);
    if (preview) {
      expect(getPreviewArchiveConfirmation()).toBe(false);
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

  it("keeps old Runtime settings unavailable and describes unsupported features without fake controls", async () => {
    renderSettings();
    openTab("对话与输入");
    expect((await screen.findByRole("combobox", { name: "Steering 消息处理" }, { timeout: 5000 }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("combobox", { name: "大段粘贴处理" })).toBeNull();
    openTab("待支持");
    expect(await screen.findByText("大段粘贴处理", {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "大段粘贴处理" })).toBeNull();
  });

  it("shows a read-only Runtime value without presenting it as editable", async () => {
    renderSettings({ runtimeSettings: { snapshot } });
    openTab("对话与输入");
    const control = await screen.findByRole("combobox", { name: "Steering 消息处理" }, { timeout: 5000 });
    expect((control as HTMLButtonElement).disabled).toBe(true);
    expect(control.textContent).toBe("一次处理一条");
    expect(within(control.closest(".set-row") as HTMLElement).getByText("当前 Runtime 只提供读取")).toBeTruthy();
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
  it("writes the native value at the selected scope and accepts decimal thresholds", async () => {
    const onSet = vi.fn(async () => {});
    renderSettings({ runtimeSettings: { snapshot, onSet } });
    openTab("对话与输入");
    selectOption(screen.getByRole("combobox", { name: "Steering 消息处理" }), "一次处理全部");
    await waitFor(() => expect(onSet).toHaveBeenCalledWith("steeringMode", "all", true));
    selectOption(screen.getByRole("combobox", { name: "运行设置保存范围" }), "仅当前会话");
    selectOption(screen.getByRole("combobox", { name: "纠偏消息中断时机" }), "当前工具完成后");
    await waitFor(() => expect(onSet).toHaveBeenCalledWith("interruptMode", "wait", false));
    openTab("工具与终端");
    const row = screen.getByRole("spinbutton", { name: "编辑匹配阈值" }).closest(".set-row") as HTMLElement;
    fireEvent.change(within(row).getByRole("spinbutton"), { target: { value: "0.9" } });
    fireEvent.click(within(row).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(onSet).toHaveBeenCalledWith("edit.fuzzyThreshold", 0.9, false));
  });

  it.each([false, true])("keeps native enum values as the settings language changes (preview=%s)", async preview => {
    window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, preview ? "1" : "0");
    const onSet = vi.fn(async () => {});
    const values: RuntimeSettingsReadModel = { ...snapshot, "providers.fetch": "auto", "secrets.enabled": "on" };
    const surface = (language: "zh" | "en") => <PreviewModeProvider switchEnabled><I18nProvider forcedLanguage={language}>
      <BackgroundProvider preview={preview} theme="light"><SettingsPage onSetApprovalMode={vi.fn()} runtimeSettings={{ snapshot: values, onSet }} /></BackgroundProvider>
    </I18nProvider></PreviewModeProvider>;
    const mounted = render(surface("zh"));
    openTab("工具与终端");
    const provider = await screen.findByRole("combobox", { name: "网页读取服务" });
    selectOption(provider, "本地读取");
    if (!preview) {
      await waitFor(() => expect(onSet).toHaveBeenCalledWith("providers.fetch", "local", true));
      values["providers.fetch"] = "local";
    }
    mounted.rerender(surface("en"));
    expect(screen.getByRole("combobox", { name: "Web page reader" })).toBe(provider);
    expect(provider.textContent).toBe("Local reader");
    openTab("Permissions and security");
    const secrets = screen.getByRole("combobox", { name: "Hide secrets" });
    selectOption(secrets, "Off");
    if (preview) expect(onSet).not.toHaveBeenCalled();
    else {
      await waitFor(() => expect(onSet).toHaveBeenCalledWith("secrets.enabled", "off", true));
      values["secrets.enabled"] = "off";
    }
    mounted.rerender(surface("zh"));
    expect(screen.getByRole("combobox", { name: "隐藏密钥" })).toBe(secrets);
    expect(secrets.textContent).toBe("关闭");
  });

  it("keeps preview changes in the preview after moving between categories", async () => {
    const onSet = vi.fn();
    renderSettings({ preview: true, runtimeSettings: { snapshot, onSet } });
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
      selectOption(screen.getByRole("combobox", { name: "引擎" }), "关闭");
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

  it("does not report an old session's pending save after switching sessions", async () => {
    let complete!: () => void;
    const onSet = vi.fn(() => new Promise<void>(resolve => { complete = resolve; }));
    const element = (sessionId: string) => <PreviewModeProvider switchEnabled><I18nProvider forcedLanguage="zh"><BackgroundProvider preview={false} theme="light">
      <SettingsPage nativeContext={{ sessionId, available: false }} runtimeSettings={{ snapshot, onSet }} onSetApprovalMode={vi.fn()} />
    </BackgroundProvider></I18nProvider></PreviewModeProvider>;
    const view = render(element("first"));
    openTab("对话与输入");
    selectOption(screen.getByRole("combobox", { name: "Steering 消息处理" }), "一次处理全部");
    expect(onSet).toHaveBeenCalledTimes(1);
    view.rerender(element("second"));
    complete();
    await waitFor(() => expect(screen.queryByText("设置已保存。")).toBeNull());
    expect(screen.getByRole("combobox", { name: "Steering 消息处理" }).textContent).toBe("一次处理一条");
  });
});
