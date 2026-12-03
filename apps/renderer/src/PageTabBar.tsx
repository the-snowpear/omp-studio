import type { ReactNode } from "react";
import { SlidingTabs, type SlidingTabItem } from "./SlidingTabs";

export type PageTabBarItem<T extends string> = Pick<
  SlidingTabItem<T>,
  "id" | "icon" | "label" | "badge"
> & {
  /** Override the default `${id}-${item.id}` button id when a page preserves existing ARIA ids. */
  buttonId?: string;
  /** Override the default `${id}-${item.id}-panel` panel id when a page preserves existing ARIA ids. */
  panelId?: string;
};

/**
 * Shared top-level sticky tab bar for secondary pages (`ModelConfigPage`,
 * `DiagnosticsPage`, `HistoryPage`, `EvaluationWorkspace`, `MediaPage`,
 * `AgentHub`).
 *
 * Paired with `data-page-tabbar` on `.page-body` (in `SecondaryPage.tsx`) and
 * styled once in `styles/tabs.css` so every tabbed secondary page shares the
 * same hierarchy, sticky position, height, divider, and horizontal alignment.
 */
export function PageTabBar<T extends string>({
  id,
  ariaLabel,
  value,
  items,
  onChange,
  actions,
  className,
}: {
  id: string;
  ariaLabel: string;
  value: T;
  items: ReadonlyArray<PageTabBarItem<T>>;
  onChange: (value: T) => void;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={className ? `page-tabbar ${className}` : "page-tabbar"}>
      <SlidingTabs<T>
        id={id}
        className="page-tabbar-tabs"
        ariaLabel={ariaLabel}
        orientation="horizontal"
        value={value}
        onChange={onChange}
        syncKey={items.map((item) => item.label).join("|")}
        items={items.map((item) => ({
          ...item,
          buttonId: item.buttonId ?? `${id}-${item.id}`,
          panelId: item.panelId ?? `${id}-${item.id}-panel`,
        }))}
      />
      {actions ? <div className="page-tabbar-actions">{actions}</div> : null}
    </div>
  );
}
