import { useState, type MouseEvent } from "react";
import type { SessionHistoryBranchSummary } from "@omp-studio/client-contract";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { MenuItem } from "../menus";
import { ThreadRowMenu } from "../workbench/menus";
import type { PathAction } from "../workbench/types";
import { ForkBadge, ForkFoldButton } from "./ForkTreeRow";
import type { ForkRow, ForkTreeMemory } from "./forkTree";

export function SessionPathRow({ row, branch, memory, active, running, onAction, menu }: {
  row: ForkRow<unknown>;
  branch: { summary: SessionHistoryBranchSummary; number: number };
  memory: ForkTreeMemory;
  active: boolean;
  running: boolean;
  onAction: (action: PathAction) => void;
  menu: {
    openId: string | null;
    point: { x: number; y: number } | null;
    toggle: (id: string | null) => void;
    open: (event: MouseEvent, id: string) => void;
  };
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
        <ForkBadge row={row} />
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
