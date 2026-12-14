import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n";
import { __resetAppSettingsForTests, updateAppSettings } from "../settings/appSettings";
import { WindowCaptionButtons } from "./WindowCaptionButtons";

interface ControlsState {
  readonly maximized: boolean;
  readonly focused: boolean;
  readonly snapLayoutActive: boolean;
  readonly snapButtonState: "idle" | "hover" | "active";
}

function installMockChrome(options: {
  readonly usesCustomWindowControls?: boolean;
  readonly initialState?: ControlsState;
} = {}) {
  let listener: ((state: ControlsState) => void) | undefined;
  const initialState: ControlsState = options.initialState ?? {
    maximized: false,
    focused: true,
    snapLayoutActive: true,
    snapButtonState: "idle",
  };
  const windowControl = vi.fn(async () => undefined);
  const getWindowControlsState = vi.fn(async () => initialState);
  const setWindowMaximizeRect = vi.fn(async () => undefined);
  const onWindowControlsState = vi.fn((cb: (state: ControlsState) => void) => {
    listener = cb;
    return () => {
      if (listener === cb) listener = undefined;
    };
  });

  (globalThis as { ompStudioChrome?: unknown }).ompStudioChrome = {
    platform: options.usesCustomWindowControls === false ? "darwin" : "win32",
    usesCustomWindowControls: options.usesCustomWindowControls ?? true,
    windowControl,
    getWindowControlsState,
    setWindowMaximizeRect,
    onWindowControlsState,
  };

  return {
    windowControl,
    getWindowControlsState,
    setWindowMaximizeRect,
    emitState: (state: ControlsState) => listener?.(state),
  };
}

const originalDpr = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");
const originalElementFromPoint = Object.getOwnPropertyDescriptor(document, "elementFromPoint");

beforeEach(() => {
  __resetAppSettingsForTests(JSON.stringify({ language: "zh", theme: "light" }));
});

afterEach(() => {
  cleanup();
  (globalThis as { ompStudioChrome?: unknown }).ompStudioChrome = undefined;
  if (originalDpr) Object.defineProperty(window, "devicePixelRatio", originalDpr);
  if (originalElementFromPoint) Object.defineProperty(document, "elementFromPoint", originalElementFromPoint);
  else Reflect.deleteProperty(document, "elementFromPoint");
  vi.restoreAllMocks();
});

describe("WindowCaptionButtons", () => {
  it("renders nothing when custom window controls are not enabled", () => {
    installMockChrome({ usesCustomWindowControls: false });
    const { container } = render(
      <I18nProvider>
        <WindowCaptionButtons />
      </I18nProvider>,
    );
    expect(container.querySelector(".win-caption-controls")).toBeNull();
  });

  it("renders Windows controls, updates labels across zh -> en -> zh, and invokes window actions", async () => {
    const chrome = installMockChrome();
    render(
      <I18nProvider>
        <WindowCaptionButtons />
      </I18nProvider>,
    );

    const minBtn = screen.getByRole("button", { name: "最小化" });
    const maxBtn = screen.getByRole("button", { name: "最大化" });
    const closeBtn = screen.getByRole("button", { name: "关闭" });

    fireEvent.click(minBtn);
    fireEvent.click(maxBtn);
    fireEvent.click(closeBtn);
    expect(chrome.windowControl).toHaveBeenNthCalledWith(1, "minimize");
    expect(chrome.windowControl).toHaveBeenNthCalledWith(2, "toggleMaximize");
    expect(chrome.windowControl).toHaveBeenNthCalledWith(3, "close");

    act(() => {
      chrome.emitState({ maximized: true, focused: false, snapLayoutActive: true, snapButtonState: "hover" });
    });
    expect(screen.getByRole("button", { name: "还原" }).getAttribute("data-nc-state")).toBe("hover");
    expect(screen.getByRole("group", { name: "窗口控制" }).getAttribute("data-window-focused")).toBe("false");

    act(() => { updateAppSettings({ language: "en" }); });
    expect(screen.getByRole("button", { name: "Minimize" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Restore" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Window controls" })).toBeTruthy();

    act(() => { updateAppSettings({ language: "zh" }); });
    expect(screen.getByRole("button", { name: "还原" })).toBeTruthy();
  });

  it("reports physical maximize button bounds for Win32 HTMAXBUTTON and clears when occluded or unmounted", async () => {
    const chrome = installMockChrome({
      initialState: { maximized: false, focused: true, snapLayoutActive: true, snapButtonState: "idle" },
    });
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1.5 });

    const { unmount } = render(
      <I18nProvider>
        <WindowCaptionButtons />
      </I18nProvider>,
    );

    const maxBtn = screen.getByRole("button", { name: "最大化" });
    vi.spyOn(maxBtn, "getBoundingClientRect").mockReturnValue(new DOMRect(800, 0, 46, 36));
    let occluded = false;
    const modal = document.createElement("div");
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: () => (occluded ? modal : maxBtn),
    });

    act(() => {
      chrome.emitState({ maximized: false, focused: true, snapLayoutActive: true, snapButtonState: "idle" });
    });

    await waitFor(() => {
      expect(chrome.setWindowMaximizeRect).toHaveBeenCalledWith({
        left: 1200,
        top: 0,
        right: 1269,
        bottom: 54,
      });
    });

    occluded = true;
    fireEvent(window, new Event("resize"));
    await waitFor(() => {
      expect(chrome.setWindowMaximizeRect).toHaveBeenLastCalledWith(null);
    });

    unmount();
    expect(chrome.setWindowMaximizeRect).toHaveBeenLastCalledWith(null);
  });
});
