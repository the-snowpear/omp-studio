import { useLayoutEffect, useReducer, useRef } from "react";

/**
 * How long a readout keeps its last value once the value goes missing. Switching
 * sessions (or a Worker handing a session over) empties the telemetry for a
 * moment; the next session's numbers normally arrive within this, so the
 * readout rolls straight from the old value to the new one instead of flashing
 * "—" in between. A gap that lasts longer is real, and shows.
 */
const GAP_GRACE_MS = 600;

/** The last non-null value through a short gap, flagged `stale` while it stands in. */
export function useHeldThroughGap<T>(value: T | null): { value: T | null; stale: boolean } {
  const last = useRef<T | null>(null);
  const [, refresh] = useReducer(n => n + 1, 0);
  useLayoutEffect(() => {
    // A suspended or abandoned render must never become the last shown value.
    if (value !== null) {
      last.current = value;
      return;
    }
    if (last.current === null) return;
    const timer = window.setTimeout(() => {
      last.current = null;
      refresh();
    }, GAP_GRACE_MS);
    return () => window.clearTimeout(timer);
  }, [value]);
  if (value !== null) return { value, stale: false };
  return { value: last.current, stale: last.current !== null };
}
