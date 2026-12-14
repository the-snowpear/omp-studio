import type { ReactNode } from "react";
import { useRegionPresence } from "../pageTransition";

/** Keep the grid for the fold transition, then release the closed subtree. */
export function SidebarFold({ open, tree, children }: { open: boolean; tree?: boolean; children: () => ReactNode }) {
  const phase = useRegionPresence(open);
  const base = tree ? "tree-children" : "project-body";
  return (
    <div className={base} data-open={open} role={tree ? "group" : undefined} aria-hidden={!open} inert={!open || undefined}>
      <div className={base + "-inner"}>{open || phase === "leave" ? children() : null}</div>
    </div>
  );
}
