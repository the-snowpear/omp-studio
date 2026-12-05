import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "./i18n";
import { ProcessMemoryPanel } from "./ProcessMemoryPanel";
import { MEMORY_WINDOW_MS, type ProcessMemorySample } from "./processMemory";

function sample(at = Date.now(), privateKb: number | undefined = 800 * 1024): ProcessMemorySample {
  return {
    capturedAt: new Date(at).toISOString(), platform: "win32",
    totalWorkingSetKb: 1800 * 1024,
    ...(privateKb === undefined ? {} : { totalPrivateWorkingSetKb: privateKb }),
    totalPrivateBytesKb: 1200 * 1024,
    rows: [{ kind: "Tab", ordinal: 1, workingSetKb: 1800 * 1024,
      ...(privateKb === undefined ? {} : { privateWorkingSetKb: privateKb }), privateBytesKb: 1200 * 1024,
      peakWorkingSetKb: 2000 * 1024 }],
  };
}
function bridge(read: () => Promise<ProcessMemorySample | null>) {
  window.ompStudioChrome = { sampleProcessMemory: vi.fn(read) } as unknown as NonNullable<typeof window.ompStudioChrome>;
}
function page(language: "zh" | "en" = "zh", preview = false) {
  return <I18nProvider forcedLanguage={language}><ProcessMemoryPanel enabled preview={preview} demo={preview} /></I18nProvider>;
}
async function flush() { await act(async () => { await Promise.resolve(); }); }
function total() { return document.querySelector(".dx-mem-stat.is-total b")?.textContent; }
function choose(name: string) {
  fireEvent.click(screen.getByRole("combobox"));
  fireEvent.click(screen.getByRole("option", { name }));
}

afterEach(() => {
  cleanup(); vi.useRealTimers(); window.ompStudioChrome = undefined;
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
});

describe("diagnostics memory metrics", () => {
  it("defaults to private resident memory, switches every view together and preserves the metric through language changes", async () => {
    bridge(async () => sample());
    const view = render(page());
    await flush();
    expect(total()).toBe("800.0 MiB");
    expect(screen.getByRole("combobox").textContent).toContain("专用工作集");
    expect(screen.queryByText(/进程生命周期峰值/)).toBeNull();
    choose("工作集（含共享）");
    expect(total()).toBe("1.76 GiB");
    expect(screen.getByText(/进程生命周期峰值/)).toBeTruthy();
    expect(screen.getByRole("img").getAttribute("aria-label")).toContain("1.76 GiB");
    const details = document.querySelector("details")!;
    fireEvent.click(within(details).getByText(/Electron 进程明细/));
    view.rerender(page("en"));
    expect(total()).toBe("1.76 GiB");
    expect(screen.getByRole("combobox").textContent).toContain("Working set (with shared pages)");
    expect(details.open).toBe(true);
    view.rerender(page("zh"));
    expect(screen.getByRole("combobox").textContent).toContain("工作集（含共享）");
    choose("专用提交量");
    expect(total()).toBe("1.17 GiB");
    expect(screen.queryByText(/进程生命周期峰值/)).toBeNull();
  });

  it("does not replace a missing private resident counter with commit or zero", async () => {
    const missing = sample();
    delete (missing as { totalPrivateWorkingSetKb?: number }).totalPrivateWorkingSetKb;
    bridge(async () => missing);
    render(page()); await flush();
    expect(total()).toBe("—");
    expect(screen.getByRole("status").textContent).toContain("合计暂不可用");
    choose("工作集（含共享）");
    expect(total()).toBe("1.76 GiB");
  });

  it("keeps a genuine zero available", async () => {
    bridge(async () => sample(Date.now(), 0));
    render(page()); await flush();
    expect(total()).toBe("0 KiB");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("expires the old peak after a long hidden interval and places new data at its actual time", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-05T00:00:00Z"));
    let privateKb = 1800 * 1024;
    bridge(async () => sample(Date.now(), privateKb));
    render(page()); await flush();
    expect(document.querySelectorAll(".dx-mem-stat b")[1]?.textContent).toBe("1.76 GiB");
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    fireEvent(document, new Event("visibilitychange"));
    await act(async () => { vi.advanceTimersByTime(MEMORY_WINDOW_MS + 60_000); });
    privateKb = 800 * 1024;
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    fireEvent(document, new Event("visibilitychange")); await flush();
    expect(total()).toBe("800.0 MiB");
    expect(document.querySelectorAll(".dx-mem-stat b")[1]?.textContent).toBe("800.0 MiB");
    expect(document.querySelector(".dx-mem-head")?.getAttribute("style")).toContain("left: 100%");
    expect(document.querySelectorAll(".dx-mem-area")).toHaveLength(0);
  });

  it("does not compress a slow sampling interval into a five-second slot", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-05T00:00:00Z"));
    let release: ((value: ProcessMemorySample) => void) | undefined;
    let reads = 0;
    bridge(async () => ++reads === 1 ? sample() : new Promise(resolve => { release = resolve; }));
    render(page()); await flush();
    await act(async () => { vi.advanceTimersByTime(5000); });
    await act(async () => { vi.advanceTimersByTime(10_000); });
    await act(async () => { release?.(sample()); });
    // The 15-second gap is not drawn as a continuous, densely sampled area.
    expect(document.querySelectorAll(".dx-mem-area")).toHaveLength(0);
  });

  it("recovers after a transient sampling failure without hiding the panel", async () => {
    vi.useFakeTimers();
    let failed = false;
    bridge(async () => { if (failed) throw new Error("probe failed"); return sample(); });
    render(page()); await flush();
    failed = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(screen.getByRole("status").textContent).toContain("采样失败");
    expect(total()).toBe("800.0 MiB");
    failed = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("uses fixtures only in preview and keeps the selected metric across live language switches", async () => {
    const read = vi.fn(async () => sample());
    bridge(read);
    const view = render(page("zh", true)); await flush();
    choose("专用提交量");
    const value = total();
    view.rerender(page("en", true));
    expect(screen.getByRole("combobox").textContent).toContain("Private commit");
    expect(total()).toBe(value);
    view.rerender(page("zh", true));
    expect(screen.getByRole("combobox").textContent).toContain("专用提交量");
    expect(read).not.toHaveBeenCalled();
  });
});
