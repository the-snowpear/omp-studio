import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dismissBootSplash, revealWorkbenchAfterPaint } from "./bootSplash";
import { MOTION_MS } from "./motion";

beforeEach(() => {
  vi.useFakeTimers();
  document.documentElement.dataset.bootSplash = "on";
  document.body.innerHTML = '<div id="root" inert></div><div id="omp-boot-splash"></div>';
});
afterEach(() => {
  document.body.replaceChildren();
  delete document.documentElement.dataset.bootSplash;
  delete document.documentElement.dataset.perfTier;
  vi.useRealTimers();
});

it("hands interaction to the workbench and finishes the original fade on repeated calls", () => {
  const splash = document.getElementById("omp-boot-splash")!;
  dismissBootSplash();
  expect(document.getElementById("root")!.inert).toBe(false);
  expect(splash.inert).toBe(true);
  expect(splash.getAttribute("aria-hidden")).toBe("true");
  expect(splash.classList.contains("is-leaving")).toBe(true);
  vi.advanceTimersByTime(MOTION_MS.hero - 1);
  dismissBootSplash();
  expect(splash.isConnected).toBe(true);
  vi.advanceTimersByTime(1);
  expect(splash.isConnected).toBe(false);
});

it("reveals immediately under reduced motion", () => {
  document.documentElement.dataset.perfTier = "L1";
  dismissBootSplash();
  expect(document.getElementById("omp-boot-splash")).toBeNull();
});

it("a document replaced before the next paint cannot dismiss the splash", () => {
  const cancel = revealWorkbenchAfterPaint()!;
  vi.advanceTimersToNextFrame();
  cancel();
  vi.runAllTimers();
  expect(document.getElementById("omp-boot-splash")).not.toBeNull();
});
