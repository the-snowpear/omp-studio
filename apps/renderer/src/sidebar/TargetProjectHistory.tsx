import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { SessionHistoryBranchSummary, SessionHistoryEntry, StudioClient } from "@omp-studio/client-contract";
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
import { isArchiving, type SessionArchiveCoordinator } from "./sessionArchiveCoordinator";
import { ArchivingThreadRow, ThreadTrailingSlot } from "./ThreadTrailingSlot";
import { relativeThreadTime, resolveThreadTrailingState } from "./threadTrailing";
import { PROJECT_HISTORY_QUERY_MAX, type ProjectHistoryStore } from "./useProjectHistories";
import { forkTreeMemory, layoutForks } from "./forkTree";
import { ForkFoldButton, ForkMenuItems, forkArrival, forkBranch, renderForkForest } from "./ForkTreeRow";
import { SessionPathRow, type PathMenu } from "./SessionPathRow";
import { useOffPageSessions } from "./useSidebarActivity";
import { ThreadRowMenu } from "../workbench/menus";
import type { PathAction } from "../workbench/types";

export interface SidebarHistoryTargets {
  archive(targetId: string | null): SessionArchiveCoordinator;
  store(targetId: string | null): ProjectHistoryStore;
  readyClient(targetId: string | null): Promise<StudioClient>;
  toggle(item: UnifiedProjectItem): void;
  showMore(item: UnifiedProjectItem): void;
  open(item: UnifiedProjectItem, entry: SessionHistoryEntry, branch?: SessionHistoryBranchSummary, action?: PathAction): Promise<void>;
}

export function TargetProjectHistory({ item, status, limit, targets, menu }: {
  menu: PathMenu;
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
  const archive = targets.archive(targetId);
  const { archivingIds, leavingIds } = useSyncExternalStore(archive.subscribe, archive.getSnapshot);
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

  const memory = forkTreeMemory(false);
  const tree = useSyncExternalStore(memory.subscribe, memory.snapshot);
  // A reconnect invalidates in-flight ancestor reads even when the session ids repeat.
  const source = useCallback(() => readyClient(targetId), [readyClient, targetId, generation]);
  const extra = useOffPageSessions(source, connected && history ? { [workspaceId]: history } : undefined, new Set([workspaceId]));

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

  const entries = [...(history?.model?.entries ?? []), ...extra.map(row => row.entry)];
  const forks = layoutForks(entries, {
    sessionIdOf: entry => entry.sessionId,
    listedSourceOf: entry => entry.parentSessionId ?? entry.forkedFromSessionId,
    pathsOf: entry => entry.branches,
    originOf: entry => entry.originLeafId,
    rankOf: () => 0,
    isActive: () => false,
  }, tree, limit, targetId, workspaceId);
  const remaining = (history?.model?.total ?? 0) - forks.shown - forks.hidden;
  const titleOf = (entry: SessionHistoryEntry) => sidebarThreadTitle(entry, undefined, t("conversation.untitledSession"));
  const open = async (entry: SessionHistoryEntry, branch?: SessionHistoryBranchSummary, action?: PathAction) => {
    if (opening) return;
    setOpenFailed(false);
    setOpening(true);
    try { await targets.open(item, entry, branch, action); }
    catch { setOpenFailed(true); }
    finally { setOpening(false); }
  };
  const retry = () => { void store.load(workspaceId, () => readyClient(targetId), limit, { generation }); };
  return <>
    {renderForkForest(forks.rows, node => {
      const { item: entry, branch } = node;
      if (isArchiving(archivingIds, entry)) return branch ? null : (
        <ArchivingThreadRow key={entry.historyId} title={titleOf(entry)} leaving={isArchiving(leavingIds, entry)} />
      );
      if (branch) return <SessionPathRow key={node.key} row={node} branch={branch} memory={memory}
        active={false} running={false} menu={menu} onAction={action => void open(entry, branch.summary, action)} />;
      const title = titleOf(entry);
      const id = "target-thread:" + node.key;
      const hasMenu = !!node.source || node.forks > 0;
      const trailing = resolveThreadTrailingState({ timeLabel: relativeThreadTime(entry.lastActiveAt, resolvedLanguage === "zh") });
      return <div className="thread-row" key={entry.historyId} {...forkArrival(node, tree.arrived)}
        data-trailing-hover={hasMenu ? "reveal" : undefined}
        onContextMenu={hasMenu ? event => menu.open(event, id) : undefined}>
        <ForkFoldButton row={node} memory={memory} />
        <button type="button" className="thread" disabled={opening}
          aria-description={node.source ? t("sidebar.forkedFrom", { title: titleOf(node.source.item) }) : undefined}
          data-window-drag={mdi ? "" : undefined}
          onPointerDown={event => {
            if (mdi) dragConversation(event, mdi.store, { ref: { targetId, workspaceId, sessionId: entry.sessionId, threadId: entry.threadId, historyId: entry.historyId }, title }, resolvedLanguage === "zh");
          }}
          onClick={() => void open(entry)}>
          <ThreadSpin running={false} branch={forkBranch(node)} />
          <span className="t-title">
            {entry.pinned ? <span className="t-pin" role="img" aria-label={t("history.pinned")}><Icon name="pin" extra="sm" /></span> : null}
            <span className="t-scroll">{title}</span>
          </span>
          <ThreadTrailingSlot state={trailing} />
        </button>
        {hasMenu ? <span className="t-actions">
          <ThreadRowMenu id={id} openId={menu.openId} onToggle={menu.toggle} contextPoint={menu.openId === id ? menu.point : null}
            menu={<ForkMenuItems row={node} titleOf={titleOf} memory={memory} standalone
              run={action => { menu.toggle(null); action(); }} />} />
        </span> : null}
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
