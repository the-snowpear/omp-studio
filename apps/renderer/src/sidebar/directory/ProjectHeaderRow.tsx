import { memo } from "react";
import { CHAT_WORKSPACE_ID } from "@omp-studio/client-contract";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";
import { RemoteTargetIcon } from "../../workspaces/RemoteHostLabel";
import { MoreButton } from "./RowControls";
import type { ProjectHeaderRow as Header } from "./types";
import type { DirectoryEvents } from "./view";

export const ProjectHeaderRow = memo(function ProjectHeaderRow({ row, events, running, waiting, menuOpen, pending }: {
  row: Header; events: DirectoryEvents; running: number; waiting: number; menuOpen: boolean; pending: boolean;
}) {
  const { t } = useI18n();
  const { project, expanded, demoLabel, capabilities } = row;
  const { badge } = project;
  const chat = row.workspaceId === CHAT_WORKSPACE_ID;
  const title = t(chat ? "pureChat.start" : "shell.newChatInProject");
  const offline = capabilities.connection !== "connected";
  const blocked = offline || project.unavailable;
  const reason = project.unavailable ? t("sidebar.projectUnavailable") : offline ? t("sidebar.requiresConnection") : undefined;
  const create = <button className="icon-btn" type="button" data-tip={reason ?? title} aria-label={title}
    disabled={blocked || pending} onClick={() => events.invoke("newChat", row)}><Icon name="plus" extra="sm" /></button>;
  const flags = <span className="project-flags">
    {pending || badge?.tone === "pulsing" ? <span className="spinner" aria-label={t("common.connecting")} /> : null}
    {project.unavailable || badge?.tone === "degraded" ? <Icon name="alert" extra="sm" /> : null}
    {!offline && waiting > 0 && <span className="chip amber xs" aria-label={t("sidebar.waitingCount", { count: waiting })}>{waiting}</span>}
    {!offline && running > 0 && <span className="chip green xs" aria-label={t("sidebar.runningCount", { count: running })}>{running}</span>}
  </span>;
  const demo = demoLabel && <span className="demo-mark">{demoLabel}</span>;
  if (chat) return <div className="sb-section-head" id="chatSectionTitle">
    <h2><button className="sb-chat-toggle" type="button" aria-expanded={expanded} onClick={() => events.toggle(row)}>
      <span>{t("pureChat.group")}</span><Icon name="chevron-r" extra="sm sb-chat-chev" />
    </button></h2>{demo}{flags}
    <div className="sb-head-actions">{create}</div>
  </div>;

  return <div className="project-head-row" data-menu-open={menuOpen || undefined}
    onContextMenu={event => events.menu(event, row)}>
    <button type="button" className="project-head" aria-expanded={expanded} aria-current={row.current ? "page" : undefined}
      aria-description={badge?.tooltip ?? t("sidebar.localProject")}
      data-tip={badge ? `${project.name} · ${badge.tooltip}` : project.root || project.name}
      data-remote-tone={badge?.tone} onClick={() => events.toggle(row)}>
      <span className="tw" aria-hidden="true">
        <span className="tw-folder">{badge ? <RemoteTargetIcon icon={badge.icon} size="sm" /> : <Icon name={expanded ? "folder-open" : "folder"} extra="sm" />}</span>
        <span className="tw-chev"><Icon name="chevron-r" extra="sm" /></span>
      </span>
      <span className="p-label">
        <span className="p-name ellipsis">{project.name}</span>
        {badge && <span className="p-host ellipsis">{badge.name}</span>}
      </span>
      {demo}{flags}
    </button>
    <span className="p-actions"><MoreButton row={row} events={events} open={menuOpen} />{create}</span>
  </div>;
});
