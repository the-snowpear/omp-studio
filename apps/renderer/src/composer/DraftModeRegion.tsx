import { useLayoutEffect, useRef, type ReactElement } from "react";
import { MOTION_MS } from "../motion";
import { useRegionPresence } from "../pageTransition";

/** Fold a still of the outgoing Agent row, not a live control bound to Chat's
 * session. An expanded schedule keeps its painted height through the exit. */
export function DraftModeRegion({ agent, part, children }: {
  agent: boolean;
  part: "schedule" | "context";
  children: ReactElement | null;
}) {
  const row = useRef<HTMLDivElement>(null);
  const still = useRef<Node | null>(null);
  const phase = useRegionPresence(agent, MOTION_MS.slower, entering => {
    still.current = entering ? null : row.current?.firstElementChild?.cloneNode(true) ?? null;
  });
  useLayoutEffect(() => {
    const copy = still.current;
    if (phase !== "leave" || !copy) { still.current = null; return; }
    row.current?.appendChild(copy);
    return () => { copy.parentNode?.removeChild(copy); };
  }, [phase]);
  if (!children && !(phase === "leave" && still.current)) return null;
  return <div className={`draft-mode-region draft-${part}`} data-motion={phase} inert={!agent} aria-hidden={!agent || undefined}>
    <div className="draft-mode-row" ref={row}>{children}</div>
  </div>;
}
