import { useEffect, useRef, useState } from "react";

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
  const last = useRef(value);
  if (value !== null) last.current = value;
  const missing = value === null;
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (!missing) {
      setExpired(false);
      return;
    }
    const timer = window.setTimeout(() => setExpired(true), GAP_GRACE_MS);
    return () => window.clearTimeout(timer);
  }, [missing]);
  if (!missing) return { value, stale: false };
  if (expired || last.current === null) return { value: null, stale: false };
  return { value: last.current, stale: true };
}
