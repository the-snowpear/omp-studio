import { memo, useState, type MouseEvent } from "react";
import type { SessionHistoryBranchSummary } from "@omp-studio/client-contract";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { motionReduced } from "../motion";
import { MenuItem } from "../menus";
import { ThreadRowMenu } from "../workbench/menus";
import type { PathAction } from "../workbench/types";
import { ForkFoldButton } from "./ForkTreeRow";
import type { ForkRow, ForkTreeMemory } from "./forkTree";
import { FoldButton, MoreButton } from "./directory/RowControls";
import type { DirectoryPathRow } from "./directory/types";
import type { DirectoryEvents } from "./directory/view";

export const DirectorySessionPathRow = memo(function DirectorySessionPathRow({ row, events, expanded, menuOpen }: {
  row: DirectoryPathRow; events: DirectoryEvents; expanded: boolean; menuOpen: boolean;
}) {
  const { t, resolvedLanguage } = useI18n();
  const { branch } = row;
  const title = branch.firstPrompt.trim() || t("r195.histBranch.untitled", { number: row.number });
  const blocked = row.running && !branch.isActive;
  const cached = row.capabilities.connection === "offline-cached";
  const navigate = () => { if (!blocked || cached) events.invoke("switch", row); };
  return <>
    <div className="thread-row fork-path" data-trailing-hover="reveal" data-cached={cached || undefined}
      data-read-motion={!motionReduced() || undefined}
      data-menu-open={menuOpen || undefined} onContextMenu={event => events.menu(event, row)}>
      <FoldButton row={row} events={events} />
      <button type="button" className={row.active ? "t-path active" : "t-path"} aria-label={t("sidebar.previewPath", { title })}
        aria-current={row.active ? "step" : undefined} data-tip={cached ? t("sidebar.cachedReadOnly") : title}
        aria-expanded={expanded} onClick={() => cached ? navigate() : events.previewPath(expanded ? undefined : row.rowKey)}
        onDoubleClick={navigate} onKeyDown={event => { if (event.key === "Escape") events.previewPath(undefined); }}>
        <span className="t-gutter" aria-hidden="true"><Icon name="history" extra="sm" /></span>
        <span className="t-title"><span className="t-scroll">{title}</span></span>
        {branch.isActive && <span className="t-meta t-path-current">{t("r195.histBranch.active")}</span>}
      </button>
      {!cached && <span className="t-actions"><MoreButton row={row} events={events} open={menuOpen} /></span>}
    </div>
    {expanded && <div className="fork-path-preview">
      <div className="path-time">{t("sidebar.pathPreview")} · {new Date(branch.lastActiveAt).toLocaleString(
        resolvedLanguage === "zh" ? "zh-CN" : "en-US", { dateStyle: "short", timeStyle: "short" })}</div>
      <p>{title}</p>
      <button type="button" className="btn small" disabled={blocked} data-tip={blocked ? t("conversationTree.busy") : undefined}
        onClick={navigate}>{t(branch.isActive ? "sidebar.openPath" : "sidebar.switchPath")}</button>
    </div>}
  </>;
});

/** Compatibility surface for TargetProjectHistory until it is retired. */

export interface PathMenu {
  openId: string | null;
  point: { x: number; y: number } | null;
  toggle: (id: string | null) => void;
  open: (event: MouseEvent, id: string) => void;
}

export function SessionPathRow({ row, branch, memory, active, running, onAction, menu }: {
  row: ForkRow<unknown>;
  branch: { summary: SessionHistoryBranchSummary; number: number };
  memory: ForkTreeMemory;
  active: boolean;
  running: boolean;
  onAction: (action: PathAction) => void;
  menu: PathMenu;
}) {
  const { t, resolvedLanguage } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const { summary } = branch;
  const title = summary.firstPrompt.trim() || t("r195.histBranch.untitled", { number: branch.number });
  const id = "path:" + row.key;
  const blocked = running && !summary.isActive;
  const run = (action: PathAction) => {
    menu.toggle(null);
    setExpanded(false);
    onAction(action);
  };
  const switchLabel = t(summary.isActive ? "sidebar.openPath" : "sidebar.switchPath");
  const reason = blocked ? t("conversationTree.busy") : undefined;
  return <>
    <div className="thread-row fork-path" data-trailing-hover="reveal"
      onContextMenu={event => menu.open(event, id)}>
      <ForkFoldButton row={row} memory={memory} />
      <button type="button" className={active && summary.isActive ? "t-path active" : "t-path"}
        aria-label={t("sidebar.previewPath", { title })} aria-current={active && summary.isActive ? "step" : undefined} data-tip={title} aria-expanded={expanded}
        onClick={() => setExpanded(open => !open)} onDoubleClick={() => { if (!blocked) run("switch"); }}
        onKeyDown={event => { if (event.key === "Escape") setExpanded(false); }}>
        <span className="t-gutter" aria-hidden="true"><Icon name="history" extra="sm" /></span>
        <span className="t-title"><span className="t-scroll">{title}</span></span>
        {summary.isActive ? <span className="t-meta t-path-current">{t("r195.histBranch.active")}</span> : null}
      </button>
      <span className="t-actions">
        <ThreadRowMenu id={id} openId={menu.openId} onToggle={menu.toggle} contextPoint={menu.openId === id ? menu.point : null}
          menu={<>
            <MenuItem icon="history" disabled={blocked} title={reason} onClick={() => run("switch")}>{switchLabel}</MenuItem>
            <MenuItem icon="columns" onClick={() => run("compare")}>{t("r195.branch.compare")}</MenuItem>
            <MenuItem icon="rewind" disabled={summary.isActive} title={summary.isActive ? t("r195.branch.isLeaf") : undefined} onClick={() => run("rewind")}>{t("r195.branch.rewindHere")}</MenuItem>
            <MenuItem icon="fork" onClick={() => run("fork")}>{t("sidebar.forkPath")}</MenuItem>
          </>} />
      </span>
    </div>
    {expanded ? <div className="fork-path-preview">
      <div className="path-time">{t("sidebar.pathPreview")} · {new Date(summary.lastActiveAt).toLocaleString(resolvedLanguage === "zh" ? "zh-CN" : "en-US", { dateStyle: "short", timeStyle: "short" })}</div>
      <p>{title}</p>
      <button type="button" className="btn small" disabled={blocked} data-tip={reason} onClick={() => run("switch")}>{switchLabel}</button>
    </div> : null}
  </>;
}
