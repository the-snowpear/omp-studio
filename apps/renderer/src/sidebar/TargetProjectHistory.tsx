import { useEffect, useState, useSyncExternalStore } from "react";
import type { SessionHistoryEntry, StudioClient } from "@omp-studio/client-contract";
import type { RemoteConnectionStatus } from "../../../desktop/src/remote/shared";
import { useConversationView } from "../conversationWorkspace/Context";
import { dragConversation } from "../conversationWorkspace/drag";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { useExecutionTarget } from "../workspaces/ExecutionTargets";
import { remoteConnectionPending } from "../workspaces/remoteStatus";
import type { UnifiedProjectItem } from "../workspaces/unifiedProjects";
import { sidebarThreadTitle } from "./provisionalThread";
import { ThreadSpin } from "./ThreadSpin";
import { ThreadTrailingSlot } from "./ThreadTrailingSlot";
import { relativeThreadTime, resolveThreadTrailingState } from "./threadTrailing";
import { PROJECT_HISTORY_QUERY_MAX, type ProjectHistoryStore } from "./useProjectHistories";

export interface SidebarHistoryTargets {
  store(targetId: string | null): ProjectHistoryStore;
  readyClient(targetId: string | null): Promise<StudioClient>;
  toggle(item: UnifiedProjectItem): void;
  showMore(item: UnifiedProjectItem): void;
  open(item: UnifiedProjectItem, entry: SessionHistoryEntry): Promise<void>;
}

export function TargetProjectHistory({ item, status, limit, targets }: {
  item: UnifiedProjectItem;
  status: RemoteConnectionStatus | undefined;
  limit: number;
  targets: SidebarHistoryTargets;
}) {
  const { t, resolvedLanguage } = useI18n();
  const { connect } = useExecutionTarget();
  const mdi = useConversationView();
  const { targetId, workspaceId } = item;
  const connected = targetId === null || status?.state === "connected";
  const generation = targetId === null ? undefined : status?.generation ?? 0;
  const store = targets.store(targetId);
  const cached = useSyncExternalStore(store.subscribe, () => store.getProject(workspaceId));
  const history = cached?.generation === generation ? cached : undefined;
  const [connecting, setConnecting] = useState(false);
  const [connectFailed, setConnectFailed] = useState(false);
  const [opening, setOpening] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);

  const { readyClient } = targets;
  useEffect(() => {
    if (connected) void store.load(workspaceId, () => readyClient(targetId), limit, { generation });
  }, [connected, generation, limit, readyClient, store, targetId, workspaceId]);

  if (!connected && targetId !== null) {
    const host = item.badge?.name ?? targetId;
    const pending = connecting || remoteConnectionPending(status);
    const message = pending ? t("sidebar.connectingForHistory", { host }) : t("sidebar.remoteHistoryOffline", { host });
    const reconnect = async () => {
      setConnectFailed(false);
      setConnecting(true);
      try { await connect(targetId); }
      catch { setConnectFailed(true); }
      finally { setConnecting(false); }
    };
    return <>
      <button type="button" className="sb-remote-offline-row" data-tip={message} disabled={pending} onClick={() => void reconnect()}>
        {pending ? <span className="spinner" aria-hidden="true" /> : <Icon name={item.targetKind === "wsl" ? "layers" : "server"} extra="sm" />}
        <span className="sb-remote-offline-copy">
          <span className="sb-remote-offline-status" aria-live="polite">{message}</span>
          {pending ? null : <span className="sb-remote-offline-action">{t("sidebar.connectForHistory")}</span>}
        </span>
      </button>
      {(connectFailed || status?.state === "failed") && !pending ? <p className="sb-history-feedback" role="alert">{t("sidebar.remoteHistoryConnectFailed", { host })}</p> : null}
    </>;
  }

  const entries = history?.model?.entries.slice(0, limit) ?? [];
  const remaining = (history?.model?.total ?? 0) - entries.length;
  const open = async (entry: SessionHistoryEntry) => {
    setOpenFailed(false);
    setOpening(true);
    try { await targets.open(item, entry); }
    catch { setOpenFailed(true); }
    finally { setOpening(false); }
  };
  const retry = () => { void store.load(workspaceId, () => readyClient(targetId), limit, { generation }); };
  return <>
    {entries.map((entry) => {
      const title = sidebarThreadTitle(entry, undefined, t("conversation.untitledSession"));
      const trailing = resolveThreadTrailingState({ timeLabel: relativeThreadTime(entry.lastActiveAt, resolvedLanguage === "zh") });
      return <div className="thread-row" key={entry.historyId}>
        <button type="button" className="thread" disabled={opening}
          data-window-drag={mdi ? "" : undefined}
          onPointerDown={event => {
            if (mdi) dragConversation(event, mdi.store, { ref: { targetId, workspaceId, sessionId: entry.sessionId, threadId: entry.threadId, historyId: entry.historyId }, title }, resolvedLanguage === "zh");
          }}
          onClick={() => void open(entry)}>
          <ThreadSpin running={false} />
          <span className="t-title">
            {entry.pinned ? <span className="t-pin" role="img" aria-label={t("history.pinned")}><Icon name="pin" extra="sm" /></span> : null}
            <span className="t-scroll">{title}</span>
          </span>
          <ThreadTrailingSlot state={trailing} />
        </button>
      </div>;
    })}
    {remaining > 0 && limit < PROJECT_HISTORY_QUERY_MAX && history?.status !== "error" ? (
      <button type="button" className="load-more" disabled={history?.status === "loading"} onClick={() => targets.showMore(item)}>
        <Icon name="chevron-d" extra="sm" /><span>{t("common.expand")}</span><span className="lm-count">{`+${remaining}`}</span>
      </button>
    ) : null}
    {history?.status === "error" ? <div className="sb-history-feedback" role="alert">
      {t("history.catalogUnavailable")}
      <button type="button" className="btn small outline" onClick={retry}>{t("common.retry")}</button>
    </div> : null}
    {openFailed ? <p className="sb-history-feedback" role="alert">{t("sidebar.openTargetHistoryFailed")}</p> : null}
    {entries.length === 0 && history?.status !== "error" ? <p className="sb-history-feedback" role="status">
      {history?.status === "ready" ? t("home.noRecentSessions") : t("common.loading")}
    </p> : null}
  </>;
}
