import { memo } from "react";
import { useI18n } from "../../i18n";
import { Icon } from "../../icons";
import type { ProjectHeaderRow } from "./types";

export const OfflineBannerRow = memo(function OfflineBannerRow({ header, pending, onConnect }: {
  header: ProjectHeaderRow; pending: boolean; onConnect: () => void;
}) {
  const { t } = useI18n();
  const { project, targetId, capabilities } = header;
  const host = project.badge?.name ?? targetId ?? project.name;
  const cached = capabilities.connection === "offline-cached";
  const connecting = pending || project.badge?.tone === "pulsing";
  const message = connecting ? t("sidebar.connectingForHistory", { host }) : t("sidebar.remoteHistoryOffline", { host });
  const preview = capabilities.source === "preview";
  const tip = preview ? t(header.demoLabel ? "common.unavailableInPreview" : "common.unavailable")
    : cached ? t("sidebar.cachedReadOnly") : message;
  return <button className="sb-remote-offline-row" data-cached={cached || undefined} data-tip={tip}
    type="button" disabled={connecting || preview} onClick={onConnect}
    aria-description={tip} aria-label={cached && !connecting ? t("sidebar.reconnectHost", { host }) : undefined}>
    {connecting ? <span className="spinner" aria-hidden="true" /> : <Icon name={cached ? "refresh" : project.targetKind === "wsl" ? "layers" : "server"} extra="sm" />}
    <span className="sb-remote-offline-copy">
      <span className="sb-remote-offline-status ellipsis" aria-live="polite">{cached && !connecting ? t("sidebar.disconnected") : message}</span>
      {!connecting && <span className="sb-remote-offline-action">{t(cached ? "sidebar.reconnect" : "sidebar.connectForHistory")}</span>}
    </span>
  </button>;
});
