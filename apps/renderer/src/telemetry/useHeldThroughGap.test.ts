// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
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
  it("keeps the last readout through a session handoff instead of flashing empty", () => {
    vi.useFakeTimers();
    const { result, rerender } = readout("528k");
    rerender({ value: null });
    expect(result.current).toEqual({ value: "528k", stale: true });
    act(() => { vi.advanceTimersByTime(300); });
    rerender({ value: "1.2M" });
    expect(result.current).toEqual({ value: "1.2M", stale: false });
  });

  it("shows a gap that outlasts the handoff", () => {
    vi.useFakeTimers();
    const { result, rerender } = readout("528k");
    rerender({ value: null });
    act(() => { vi.advanceTimersByTime(600); });
    expect(result.current).toEqual({ value: null, stale: false });
  });
});
