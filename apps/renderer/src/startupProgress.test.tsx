import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { StartupSnapshot } from "../../desktop/src/startup-progress-shared";
import html from "../index.html?raw";
import { revealWorkbenchAfterPaint } from "./bootSplash";
import { I18nProvider } from "./i18n";
import { startupPreview } from "./preview/startupPreview";
import { describeStartup } from "./startupPresentation";
import { getStartupView, setStartupPreview, startStartupProgress } from "./startupProgress";
import { bindStartupSplash } from "./startupSplash";
import { HeaderRuntimeNotice, StartupProgressNotice } from "./StartupProgressNotice";

let stop: (() => void) | undefined;
let unbind: (() => void) | undefined;
let push: (s: StartupSnapshot) => void;
const unsubscribe = vi.fn();
const subscribe = vi.fn((receive: typeof push) => { push = receive; return unsubscribe; });
beforeEach(() => {
  vi.useFakeTimers();
  document.documentElement.dataset.bootSplash = "on";
  document.documentElement.lang = "zh";
  document.body.innerHTML = new DOMParser().parseFromString(html, "text/html").body.innerHTML;
  document.getElementById("root")!.inert = true;
});
afterEach(() => {
  cleanup();
  unbind?.(); stop?.();
  unbind = stop = undefined;
  document.body.replaceChildren();
  delete document.documentElement.dataset.bootSplash;
  document.documentElement.lang = "";
  window.history.replaceState(null, "", "/");
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("keeps fast starts quiet; without a bridge it never implies installation", () => {
  stop = startStartupProgress();
  unbind = bindStartupSplash();
  const panel = document.querySelector<HTMLElement>(".boot-progress")!;
  vi.advanceTimersByTime(499);
  expect(panel.hidden).toBe(true);
  vi.advanceTimersByTime(1);
  expect(panel.hidden).toBe(false);
  expect(panel.textContent).toContain("正在加载工作台");
  expect(screen.getByRole("progressbar").hasAttribute("aria-valuenow")).toBe(false);
  vi.advanceTimersByTime(9499);
  expect(document.querySelector("details")!.hidden).toBe(true);
  vi.advanceTimersByTime(1);
  expect(panel.textContent).toContain("已等待 10 秒");
  expect(document.querySelector("details")!.hidden).toBe(false);
});

function notices(language: "zh" | "en") {
  return <I18nProvider forcedLanguage={language}><StartupProgressNotice />
    <HeaderRuntimeNotice runtime={{ status: "connecting", classification: "unavailable" }} />
  </I18nProvider>;
}

it("keeps newer bytes, focus and locale across updates; hands off after paint without duplicating connecting", async () => {
  const snapshot = startupPreview();
  const { promise, resolve } = Promise.withResolvers<StartupSnapshot>();
  vi.stubGlobal("ompStudioStartup", { onChanged: subscribe, getSnapshot: () => promise });
  stop = startStartupProgress();
  unbind = bindStartupSplash();
  push({ ...snapshot, revision: 5 });
  resolve({ ...snapshot, revision: 4, stage: "copy" });
  await promise;
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("64");
  const details = document.querySelector("details")!;
  const summary = details.querySelector("summary")!;
  summary.focus(); summary.click();
  push({ ...snapshot, revision: 6, bytes: 65 * 1024 * 1024 });
  expect(details.open).toBe(true);
  expect(document.activeElement).toBe(summary);
  for (const lang of ["en", "zh"]) {
    document.documentElement.lang = lang;
    await Promise.resolve();
    expect(details.textContent).toContain(lang === "zh" ? "正在校验安装副本" : "Verifying the installed copy");
    expect(details.open).toBe(true);
  }
  const app = render(notices("zh"));
  revealWorkbenchAfterPaint();
  act(() => { vi.advanceTimersToNextFrame(); vi.advanceTimersToNextFrame(); });
  expect(document.getElementById("root")!.inert).toBe(false);
  expect(screen.queryByRole("button", { name: "Runtime 正在准备" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /65%/ }));
  for (const lang of ["en", "zh"] as const) {
    app.rerender(notices(lang));
    expect(screen.getByRole("button", { name: /65%/ }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("progressbar").getAttribute("aria-label")).toBe(lang === "zh" ? "正在校验安装副本" : "Verifying the installed copy");
  }
  const base = { startedAt: snapshot.startedAt, history: snapshot.history, mode: snapshot.mode };
  act(() => push({ ...base, revision: 7, stage: "selfCheck" }));
  expect(screen.getByRole("progressbar").getAttribute("aria-valuetext")).toBe("第 3 / 4 步");
  expect(screen.queryByRole("button", { name: /%/ })).toBeNull();
  act(() => push({ ...base, revision: 8, stage: "failed" }));
  expect(screen.getByRole("button", { name: "Runtime 正在准备" })).toBeTruthy();
  act(() => push({ ...base, revision: 9, stage: "restore", mode: "recovery" }));
  expect(screen.getByRole("button", { name: /正在核验上一版本/ })).toBeTruthy();
  act(() => push({ ...base, revision: 10, stage: "settled" }));
  expect(document.querySelector(".startup-notice")).toBeNull();
});

it.each([true, false])("keeps preview isolated and retires its notice after handoff (hidden marks: %s)", async hidden => {
  window.history.replaceState(null, "", `/?preview=1${hidden ? "&marks=off" : ""}`);
  vi.stubGlobal("ompStudioStartup", { onChanged: subscribe, getSnapshot: async () => null });
  stop = startStartupProgress();
  await vi.dynamicImportSettled();
  expect(subscribe).not.toHaveBeenCalled();
  revealWorkbenchAfterPaint();
  vi.advanceTimersToNextFrame(); vi.advanceTimersToNextFrame();
  const app = render(notices("zh"));
  fireEvent.click(screen.getByRole("button", { name: /64%/ }));
  for (const lang of ["zh", "en", "zh"] as const) {
    app.rerender(notices(lang));
    const label = screen.getByRole("button", { name: /64%/ }).getAttribute("aria-label")!;
    expect(label.includes(lang === "zh" ? "演示" : "Demo")).toBe(!hidden);
    expect(label).toContain(lang === "zh" ? "校验安装副本" : "Verifying the installed copy");
  }
  act(() => { vi.advanceTimersByTime(15_000); });
  expect(document.querySelector(".startup-notice")).toBeNull();
});

it("suppresses duplicate local connecting even at the initial host revision and clears it on completion", async () => {
  const initial: StartupSnapshot = { stage: "host", history: [], revision: 0, mode: "normal", startedAt: Date.now() };
  vi.stubGlobal("ompStudioStartup", { onChanged: subscribe, getSnapshot: async () => initial });
  stop = startStartupProgress();
  await Promise.resolve();
  revealWorkbenchAfterPaint();
  vi.advanceTimersByTime(500);
  render(notices("zh"));
  expect(screen.getByRole("button", { name: "正在初始化本地服务" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Runtime 正在准备" })).toBeNull();
  act(() => push({ ...initial, revision: 1, stage: "settled" }));
  expect(screen.getByRole("button", { name: "Runtime 正在准备" })).toBeTruthy();
});

it("does not replay an old failure on reload and still follows a new recovery", async () => {
  const failed: StartupSnapshot = {
    revision: 6, mode: "normal", stage: "failed", history: ["source", "selfCheck"], startedAt: Date.now() - 3_600_000,
  };
  vi.stubGlobal("ompStudioStartup", { onChanged: subscribe, getSnapshot: async () => failed });
  stop = startStartupProgress();
  unbind = bindStartupSplash();
  await Promise.resolve();
  push({ ...failed, revision: 5, stage: "selfCheck", mode: "install" });
  vi.advanceTimersByTime(500);
  const panel = document.querySelector(".boot-progress")!;
  expect(panel.textContent).toContain("正在加载工作台");
  expect(panel.textContent).not.toContain("3600");
  push({ ...failed, revision: 7, stage: "restore", mode: "recovery", startedAt: Date.now() });
  expect(panel.textContent).toContain("正在恢复上一版本");
});

it("drops messages from replaced sources; a failed installation never makes fallback look like step four", async () => {
  vi.stubGlobal("ompStudioStartup", { onChanged: subscribe, getSnapshot: async () => null });
  stop = startStartupProgress();
  push({ ...startupPreview(), stage: "resolve", history: ["source", "failed"] });
  expect(describeStartup(getStartupView(), false).step).toBeUndefined();
  setStartupPreview(true);
  await vi.dynamicImportSettled();
  push({ ...startupPreview(), revision: 99, stage: "failed" });
  expect(getStartupView().snapshot?.stage).toBe("staged");
  expect(unsubscribe).toHaveBeenCalledOnce();
  setStartupPreview(false);
  expect(getStartupView().snapshot).toBeNull();
});
