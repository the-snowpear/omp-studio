import { selectOption } from "./test/selectOption";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { RuntimeSettingsReadModel } from "@omp-studio/client-contract";
import { I18nProvider } from "./i18n";
import { PreviewModeProvider } from "./preview/PreviewContext";
import { BackgroundProvider } from "./background/BackgroundProvider";
import { PREVIEW_MODE_STORAGE_KEY } from "./preview/mode";
import { SettingsPage, type RuntimeSettingsApi } from "./SettingsPage";

afterEach(() => {
  cleanup();
  window.localStorage.removeItem(PREVIEW_MODE_STORAGE_KEY);
});

beforeAll(() => {
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  (globalThis as Record<string, unknown>).ResizeObserver = ResizeObserverStub;
  window.matchMedia = (query: string) =>
    ({ matches: query.includes("prefers-reduced-motion"), media: query, addEventListener: () => undefined, removeEventListener: () => undefined }) as unknown as MediaQueryList;
});

const snapshot: RuntimeSettingsReadModel = {
  "edit.autoRepair.enabled": true,
  "features.unexpectedStopDetection": "smart",
  "providers.unexpectedStopModel": "qwen3-1.7b",
  extendedContext: true,
  "compaction.asyncEnabled": false,
  "compaction.methodOrder": ["remote", "snapcompact", "handoff", "shake", "soft"],
  "providers.openai-codex.codeMode": "auto",
};

function renderSettings(options: { preview?: boolean; runtimeSettings?: RuntimeSettingsApi } = {}) {
  window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, options.preview === true ? "1" : "0");
  return render(
    <PreviewModeProvider switchEnabled>
      <I18nProvider forcedLanguage="zh">
        <BackgroundProvider preview={options.preview === true} theme="light">
          <SettingsPage
            onSetApprovalMode={vi.fn()}
            {...(options.runtimeSettings === undefined ? {} : { runtimeSettings: options.runtimeSettings })}
          />
        </BackgroundProvider>
      </I18nProvider>
    </PreviewModeProvider>,
  );
}

async function openTab(label: string) {
  fireEvent.click(await screen.findByRole("tab", { name: label }, { timeout: 5000 }));
}

describe("Runtime settings seam", () => {
  it("shows configured notes separately from effective state and never restarts a Runtime implicitly", async () => {
    const onSet = vi.fn();
    renderSettings({ runtimeSettings: {
      snapshot: { ...snapshot, "compaction.experimentalContextManagement": false },
      activation: { configured: { "compaction.experimentalContextManagement": true }, restartRequired: ["compaction.experimentalContextManagement"] },
      onSet,
    } });
    await openTab("上下文与记忆");
    const toggle = await screen.findByRole("switch", { name: "笔记式上下文（实验）" }, { timeout: 5000 });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText(/当前未启用/)).toBeTruthy();
    expect(screen.getByText(/已保存，需重启 Runtime/)).toBeTruthy();
    expect(onSet).not.toHaveBeenCalled();
    fireEvent.click(toggle);
    await waitFor(() => expect(onSet).toHaveBeenCalledWith("compaction.experimentalContextManagement", false, true));
  });

  it("keeps autosave and quota-wait preview controls local", async () => {
    const onSet = vi.fn();
    renderSettings({ preview: true, runtimeSettings: { snapshot, onSet } });
    await openTab("任务与代理");
    fireEvent.click(await screen.findByRole("switch", { name: "自动保存计划" }, { timeout: 5000 }));
    await openTab("模型与服务");
    fireEvent.click(await screen.findByRole("switch", { name: "等待用量重置" }));
    expect(onSet).not.toHaveBeenCalled();
  });
  it("keeps available settings disabled without a Runtime snapshot", async () => {
    renderSettings();

    await openTab("工具与终端");
    expect((await screen.findByRole("switch", { name: "自动修复编辑" }, { timeout: 5000 }) as HTMLButtonElement).disabled).toBe(true);

    await openTab("任务与代理");
    expect((await screen.findByRole("combobox", { name: "意外停止检测" }) as HTMLButtonElement).disabled).toBe(true);
    await openTab("模型与服务");
    expect((await screen.findByRole("textbox", { name: "判断模型" }) as HTMLInputElement).disabled).toBe(true);
    // Coupon policy is owned by Models > Accounts, not the legacy Runtime settings.
    expect(screen.queryByRole("combobox", { name: "Claude 重置券" })).toBeNull();

    await openTab("上下文与记忆");
    expect((await screen.findByRole("switch", { name: "扩展上下文" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("switch", { name: "异步压缩" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("combobox", { name: "压缩方法顺序" }) as HTMLButtonElement).disabled).toBe(true);

    await openTab("模型与服务");
    expect(screen.queryByRole("combobox", { name: "Codex code mode" })).toBeNull();
  });

  it("renders the snapshot and sends only the closed whitelist keys", async () => {
    const onSet = vi.fn();
    renderSettings({ runtimeSettings: { snapshot, compactionSpeculation: "running", onSet } });

    await openTab("工具与终端");
    fireEvent.click(await screen.findByRole("switch", { name: "自动修复编辑" }, { timeout: 5000 }));
    await waitFor(() => expect(onSet).toHaveBeenCalledTimes(1));

    await openTab("任务与代理");
    selectOption(await screen.findByRole("combobox", { name: "意外停止检测" }), "机械检测");
    await waitFor(() => expect(onSet).toHaveBeenCalledTimes(2));
    selectOption(screen.getByRole("combobox", { name: "意外停止模型" }), "在线模型");
    await waitFor(() => expect(onSet).toHaveBeenCalledTimes(3));

    await openTab("上下文与记忆");
    const extended = await screen.findByRole("switch", { name: "扩展上下文" });
    const asyncCompaction = screen.getByRole("switch", { name: "异步压缩" });
    expect((extended as HTMLButtonElement).disabled).toBe(false);
    expect((asyncCompaction as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(extended);
    await waitFor(() => expect(onSet).toHaveBeenCalledTimes(4));
    fireEvent.click(asyncCompaction);
    await waitFor(() => expect(onSet).toHaveBeenCalledTimes(5));
    selectOption(screen.getByRole("combobox", { name: "压缩方法顺序" }), "Snapcompact → Remote → Handoff → Shake → Soft");
    await waitFor(() => expect(onSet).toHaveBeenCalledTimes(6));
    expect(screen.getByText("运行中")).toBeTruthy();

    await openTab("模型与服务");
    expect(screen.queryByRole("combobox", { name: "Codex code mode" })).toBeNull();

    expect(onSet.mock.calls).toEqual([
      ["edit.autoRepair.enabled", false, true],
      ["features.unexpectedStopDetection", "mechanical", true],
      ["providers.unexpectedStopModel", "online", true],
      ["extendedContext", false, true],
      ["compaction.asyncEnabled", true, true],
      ["compaction.methodOrder", ["snapcompact", "remote", "handoff", "shake", "soft"], true],
    ]);
  }, 15000);

  it("keeps preview writes local and never calls the Host callback", async () => {
    const onSet = vi.fn();
    renderSettings({ preview: true, runtimeSettings: { snapshot, onSet } });
    await openTab("工具与终端");
    const control = await screen.findByRole("switch", { name: "自动修复解析回归" }, { timeout: 5000 });
    expect((control as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(control);
    expect(onSet).not.toHaveBeenCalled();
    expect((await screen.findAllByText("演示设置已更新。")).some(node => node.getAttribute("role") === "status")).toBe(true);
  });

  it("uses the Runtime schema defaults in preview mode", async () => {
    renderSettings({ preview: true });

    await openTab("工具与终端");
    expect((await screen.findByRole("switch", { name: "自动修复解析回归" }, { timeout: 5000 }) as HTMLButtonElement).getAttribute("aria-checked")).toBe("false");

    await openTab("对话与输入");
    expect((await screen.findByRole("combobox", { name: "意外停止检测" }) as HTMLButtonElement).textContent).toBe("机械检测");
    expect(screen.queryByRole("combobox", { name: "意外停止模型" })).toBeNull();
    await openTab("模型与服务");
    expect(screen.queryByRole("combobox", { name: "Claude 重置券" })).toBeNull();
    await openTab("权限与安全");
    expect((await screen.findByRole("spinbutton", { name: "MCP 启动等待时间" }) as HTMLInputElement).value).toBe("250");

    await openTab("上下文与记忆");
    expect((await screen.findByRole("switch", { name: "扩展上下文" }) as HTMLButtonElement).getAttribute("aria-checked")).toBe("false");
    expect((await screen.findByRole("switch", { name: "异步压缩" }) as HTMLButtonElement).getAttribute("aria-checked")).toBe("true");
    expect(JSON.parse((await screen.findByRole("textbox", { name: "压缩方法顺序" }) as HTMLTextAreaElement).value)).toEqual(["remote", "snapcompact", "handoff", "spotlight", "shake", "smolscan", "soft"]);

    await openTab("模型与服务");
    expect(screen.queryByRole("combobox", { name: "Codex code mode" })).toBeNull();
  });

  it("localizes every compaction speculation state", async () => {
    const labels = [
      ["idle", "空闲"],
      ["running", "运行中"],
      ["armed", "已准备"],
    ] as const;
    for (const [state, label] of labels) {
      const view = renderSettings({ runtimeSettings: { snapshot, compactionSpeculation: state } });
      await openTab("上下文与记忆");
      expect(await screen.findByText(label)).toBeTruthy();
      view.unmount();
    }
  });

  it("announces a pending Runtime update", async () => {
    renderSettings({ runtimeSettings: { snapshot, pendingKey: "extendedContext" } });
    await openTab("上下文与记忆");
    for (const pending of await screen.findAllByText(/正在更新 Runtime/)) {
      expect(pending.getAttribute("role")).toBe("status");
      expect(pending.getAttribute("aria-live")).toBe("polite");
    }
  });
});
