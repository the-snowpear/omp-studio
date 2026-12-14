// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { createElement, startTransition, Suspense } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useHeldThroughGap } from "./useHeldThroughGap";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function readout(initial: string | null) {
  return renderHook(({ value }) => useHeldThroughGap(value), { initialProps: { value: initial } });
}

describe("useHeldThroughGap", () => {
  it("does not schedule a refresh when there is nothing to hold", () => {
    vi.useFakeTimers();
    const { result } = readout(null);
    const initial = result.current;
    act(() => { vi.advanceTimersByTime(700); });
    expect(result.current).toBe(initial);
  });

  it("keeps the committed value if a suspended handoff is abandoned", () => {
    const pending = new Promise<void>(() => {});
    const { result, rerender } = renderHook(({ value }: { value: string | null }) => {
      const reading = useHeldThroughGap(value);
      if (value === "B") throw pending;
      return reading;
    }, {
      initialProps: { value: "A" as string | null },
      wrapper: ({ children }) => createElement(Suspense, { fallback: null }, children),
    });
    act(() => startTransition(() => rerender({ value: "B" })));
    expect(result.current.value).toBe("A");
    rerender({ value: null });
    expect(result.current).toEqual({ value: "A", stale: true });
  });

  it("keeps the last readout through a session handoff instead of flashing empty", () => {
    vi.useFakeTimers();
    const { result, rerender } = readout("528k");
    rerender({ value: null });
    expect(result.current).toEqual({ value: "528k", stale: true });
    act(() => { vi.advanceTimersByTime(300); });
    rerender({ value: "1.2M" });
    act(() => { vi.advanceTimersByTime(600); });
    expect(result.current).toEqual({ value: "1.2M", stale: false });
    rerender({ value: null });
    expect(result.current).toEqual({ value: "1.2M", stale: true });
  });

  it("shows a gap that outlasts the handoff", () => {
    vi.useFakeTimers();
    const { result, rerender } = readout("528k");
    rerender({ value: null });
    act(() => { vi.advanceTimersByTime(600); });
    expect(result.current).toEqual({ value: null, stale: false });
  });
});
