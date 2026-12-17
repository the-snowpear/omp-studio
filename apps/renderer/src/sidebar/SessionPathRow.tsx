import { memo, type CSSProperties } from "react";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { motionReduced } from "../motion";
import { FoldButton, MoreButton } from "./directory/RowControls";
import type { DirectoryPathRow } from "./directory/types";
import type { DirectoryEvents } from "./directory/view";
import { forkBadgeClearPx } from "./threadTrailing";

export const SessionPathRow = memo(function SessionPathRow({ row, events, expanded, menuOpen }: {
  row: DirectoryPathRow; events: DirectoryEvents; expanded: boolean; menuOpen: boolean;
}) {
  const { t, resolvedLanguage } = useI18n();
  const { branch } = row;
  const title = branch.firstPrompt.trim() || t("r195.histBranch.untitled", { number: row.number });
  const blocked = row.running && !branch.isActive;
  const cached = row.capabilities.connection === "offline-cached";
  const navigate = () => { if (!blocked || cached) events.invoke("switch", row); };
  const forkClear = row.folded && row.foldKey ? forkBadgeClearPx(row.forks) : 0;
  const rowStyle = forkClear > 0 ? ({ "--fork-clear": `${forkClear}px` } as CSSProperties) : undefined;
  return <>
    <div className="thread-row fork-path" style={rowStyle} data-trailing-hover="reveal" data-cached={cached || undefined}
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
    {expanded && <article className="fork-path-preview" data-active={branch.isActive || undefined}>
      <header className="path-preview-head">
        <span className="path-preview-label">
          <Icon name="history" extra="xs" />
          {t("sidebar.pathPreview")}
        </span>
        <time className="path-time" dateTime={branch.lastActiveAt}>
          {new Date(branch.lastActiveAt).toLocaleString(
            resolvedLanguage === "zh" ? "zh-CN" : "en-US", { dateStyle: "short", timeStyle: "short" })}
        </time>
      </header>
      <p>{title}</p>
      <footer className="path-preview-foot">
        <button type="button" className="btn small path-preview-action" disabled={blocked}
          data-tip={blocked ? t("conversationTree.busy") : undefined} onClick={navigate}>
          <span>{t(branch.isActive ? "sidebar.openPath" : "sidebar.switchPath")}</span>
          <Icon name="arrow-r" extra="xs" />
        </button>
      </footer>
    </article>}
  </>;
});
