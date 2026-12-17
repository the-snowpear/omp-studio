/**
 * Global Background Activity & Notification Center trigger + popover.
 *
 * Lives in the Titlebar right cluster (visible across every route and even when
 * the sidebar is collapsed). Supports both Real and Preview data (`usePreviewMode`
 * + `marks`) and live zh ↔ en hot-switching.
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "../icons";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { useAppSettings } from "../settings/appSettings";
import { cancelAppUpdate } from "../settings/appUpdate";
import { useSurfaceDocument } from "../dock/SurfaceContext";
import {
  activityHub,
  updateReadyTitle, projectUpdateActivity,
  type ActivityUpdateProgress,
  type ActivityBackgroundTaskEntry,
  type ActivityHubSnapshot,
  type ActivitySessionEntry,
  type DesktopNotificationKind,
  type NotificationInboxItem,
} from "./activityStore";
import { taskDuration, taskStatusLabel } from "../backgroundTasks/backgroundTasksModel";
import { createPreviewActivitySnapshot } from "./notificationPreview";
import { usePreviewUpdate, cancelPreviewUpdateDownload, markPreviewUpdateInboxRead, clearPreviewUpdateInbox } from "../preview/updatePreview";
import "./activityCenter.css";

type ActivityTab = "live" | "inbox";

function formatRelativeTime(iso: string, zh: boolean): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "";
  const sec = Math.max(0, Math.round((Date.now() - then) / 1000));
  if (sec < 45) return zh ? "刚刚" : "just now";
  if (sec < 3600) return zh ? `${Math.floor(sec / 60)} 分钟前` : `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return zh ? `${Math.floor(sec / 3600)} 小时前` : `${Math.floor(sec / 3600)}h ago`;
  return new Date(then).toLocaleDateString();
}

function formatElapsedShort(startedAt: number | undefined, now: number): string {
  if (startedAt === undefined) return "";
  const sec = Math.max(0, Math.floor((now - startedAt) / 1000));
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  if (min < 60) return min > 0 ? `${min}m ${rem}s` : `${rem}s`;
  return `${Math.floor(min / 60)}h ${min % 60}m`;
}

function waitKindLabel(kind: ActivitySessionEntry["waitKind"], zh: boolean): string {
  if (kind === "approval") return zh ? "待审批" : "Needs approval";
  if (kind === "plan") return zh ? "待评审计划" : "Plan review";
  if (kind === "pty") return zh ? "终端等待输入" : "Console waiting";
  return zh ? "待回答" : "Needs answer";
}

const KIND_META: Readonly<Record<DesktopNotificationKind, { icon: IconName; tone: "waiting" | "error" | "running" | "done" }>> = {
  confirm: { icon: "shield", tone: "waiting" },
  pty: { icon: "terminal", tone: "waiting" },
  error: { icon: "alert-c", tone: "error" },
  taskDone: { icon: "check", tone: "done" },
  longTask: { icon: "clock", tone: "running" },
  backgroundTask: { icon: "server", tone: "running" },
  download: { icon: "download", tone: "done" },
  system: { icon: "info", tone: "done" },
  update: { icon: "update", tone: "done" },
};

function SessionRow({
  session,
  now,
  zh,
  onSelect,
}: {
  session: ActivitySessionEntry;
  now: number;
  zh: boolean;
  onSelect: (session: ActivitySessionEntry) => void;
}) {
  const tone = session.phase === "waiting" ? "waiting" : session.phase === "error" ? "error" : "running";
  const icon: IconName = session.phase === "waiting"
    ? (session.waitKind === "pty" ? "terminal" : "shield")
    : session.phase === "error" ? "alert-c" : "pulse";

  return (
    <button type="button" className="ac-row" onClick={() => onSelect(session)}>
      <span className={`ac-row-icon ${tone}`}>
        <Icon name={icon} extra="sm" />
      </span>
      <span className="ac-row-main">
        <span className="ac-row-top">
          <span className="ac-row-title">{session.title}</span>
          {session.phase === "waiting" ? (
            <span className="chip amber xs">{waitKindLabel(session.waitKind, zh)}</span>
          ) : session.phase === "error" ? (
            <span className="chip red xs">{zh ? "出错" : "Error"}</span>
          ) : (
            <span className="ac-row-time">{formatElapsedShort(session.startedAt, now)}</span>
          )}
        </span>
        <span className="ac-row-meta">
          {session.phase === "compacting" ? <span>{zh ? "正在压缩上下文" : "Compacting"}</span>
            : session.phase === "running" ? <span>{zh ? "运行中" : "Running"}</span>
            : null}
          {session.workspaceName ? <span>{session.phase === "running" || session.phase === "compacting" ? `· ${session.workspaceName}` : session.workspaceName}</span> : null}
        </span>
      </span>
    </button>
  );
}

function UpdateCard({ entry, onOpen, onCancel }: { entry: ActivityUpdateProgress; onOpen(): void; onCancel(): void }) {
  const { t } = useI18n();
  const transferring = entry.phase === "downloading" || entry.phase === "verifying";
  const pct = entry.ratio === undefined ? undefined : Math.round(entry.ratio * 100);
  return <div className="ac-update-card" data-phase={entry.phase}>
    <button type="button" className="ac-update-card-main" onClick={onOpen}>
      <span className="ac-row-icon"><Icon name={entry.phase === "ready" ? "check" : entry.phase === "failed" ? "alert-c" : "update"} extra="sm" /></span>
      <span className="ac-row-main">
        <span className="ac-row-top"><span className="ac-row-title">{entry.label}</span>{transferring && pct !== undefined ? <span className="ac-row-time mono">{pct}%</span> : null}</span>
        {entry.detail ? <span className="ac-row-body">{entry.detail}</span> : null}
        {transferring ? <span aria-hidden="true" className={`ac-progress-bar${pct === undefined ? " is-indeterminate" : ""}`}><i style={pct === undefined ? undefined : { width: `${pct}%` }} /></span> : null}
      </span>
      {!entry.cancellable && <Icon name="arrow-r" extra="sm" />}
    </button>
    {transferring && entry.cancellable ? <button type="button" className="ac-update-cancel btn small outline" onClick={event => { event.stopPropagation(); onCancel(); }}>{t("common.cancel")}</button> : null}
  </div>;
}

function LiveActivityView({
  snapshot,
  liveTotal,
  now,
  zh,
  onSelectSession,
  onSelectTask,
  onDismissService,
  onOpenUpdate,
  onCancelUpdate,
}: {
  snapshot: ActivityHubSnapshot;
  liveTotal: number;
  now: number;
  zh: boolean;
  onSelectSession: (session: ActivitySessionEntry) => void;
  onSelectTask: (task: ActivityBackgroundTaskEntry) => void;
  onDismissService: (task: ActivityBackgroundTaskEntry) => void;
  onOpenUpdate: () => void;
  onCancelUpdate: () => void;
}) {
  if (liveTotal === 0) {
    return (
      <div className="ac-empty">
        <Icon name="check" extra="lg" />
        <span>{zh ? "当前没有进行中的后台任务" : "No active background tasks"}</span>
        <small>{zh ? "运行中的会话、待确认交互与后台服务会汇总显示在这里。" : "Running sessions, pending approvals, and background services appear here."}</small>
      </div>
    );
  }

  const groups: ReadonlyArray<{ label: string; rows: readonly ActivitySessionEntry[] }> = [
    { label: zh ? "等待处理" : "Needs attention", rows: snapshot.sessions.filter((s) => s.phase === "waiting") },
    { label: zh ? "执行出错" : "Errors", rows: snapshot.sessions.filter((s) => s.phase === "error") },
    { label: zh ? "运行中的会话" : "Running sessions", rows: snapshot.sessions.filter((s) => s.phase === "running" || s.phase === "compacting") },
  ];

  return (
    <>
      {snapshot.updateProgress && <UpdateCard entry={snapshot.updateProgress} onOpen={onOpenUpdate} onCancel={onCancelUpdate} />}

      {groups.map((group) => group.rows.length > 0 ? (
        <div key={group.label}>
          <div className="ac-section-label">{group.label}</div>
          {group.rows.map((session) => (
            <SessionRow key={session.key} session={session} now={now} zh={zh} onSelect={onSelectSession} />
          ))}
        </div>
      ) : null)}

      {snapshot.backgroundTasks.length > 0 ? (
        <div>
          <div className="ac-section-label">{zh ? "后台任务与服务" : "Background jobs & services"}</div>
          {snapshot.backgroundTasks.map((task) => (
            <div key={`${task.scopeKey}:${task.key}`} className="ac-task">
              <button type="button" className="ac-row" onClick={() => onSelectTask(task)}>
                <span className={`ac-row-icon ${task.failed ? "error" : "running"}`}>
                  <Icon name={task.kind === "service" ? "server" : "terminal"} extra="sm" />
                </span>
                <span className="ac-row-main">
                  <span className="ac-row-top">
                    <span className="ac-row-title">{task.label}</span>
                    <span className="ac-row-time">{taskDuration(task, now)}</span>
                  </span>
                  <span className="ac-row-meta">
                    <span>{taskStatusLabel(task, zh)}</span>
                    {task.previewUrl ? <span className="ac-task-url" data-tip={task.previewUrl}>· {task.previewUrl}</span> : null}
                  </span>
                </span>
              </button>
              {task.kind === "service" && task.failed && !task.active ? (
                <button type="button" className="ac-icon-btn"
                  aria-label={zh ? `忽略「${task.label}」的本次失败` : `Dismiss failure for ${task.label}`}
                  data-tip={zh ? "忽略本次失败，保留服务历史" : "Dismiss this failure and keep service history"}
                  onClick={() => onDismissService(task)}>
                  <Icon name="x" extra="sm" />
                </button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}

function InboxView({
  items,
  zh,
  onSelect,
}: {
  items: readonly NotificationInboxItem[];
  zh: boolean;
  onSelect: (item: NotificationInboxItem) => void;
}) {
  const { t } = useI18n();
  if (items.length === 0) {
    return (
      <div className="ac-empty">
        <Icon name="bell" extra="lg" />
        <span>{zh ? "暂无通知记录" : "No notifications yet"}</span>
        <small>{zh ? "任务完成、错误提醒、待确认审批与终端等待记录会保留在此处。" : "Completions, errors, approval requests, and console waits are kept here."}</small>
      </div>
    );
  }
  return (
    <>
      {items.map((item) => {
        const meta = KIND_META[item.kind];
        const title = item.kind === "update" ? updateReadyTitle(item.updateVersion, t) : item.title;
        const body = item.kind === "update" ? t("appUpdate.readyNotificationBody") : item.body;
        return (
          <button
            key={item.id}
            type="button"
            className={`ac-row${item.read ? "" : " is-unread"}`}
            onClick={() => onSelect(item)}
          >
            <span className={`ac-row-icon ${meta.tone}`}>
              <Icon name={meta.icon} extra="sm" />
            </span>
            <span className="ac-row-main">
              <span className="ac-row-top">
                <span className="ac-row-title">{title}</span>
                <span className="ac-row-time">{formatRelativeTime(item.occurredAt, zh)}</span>
              </span>
              {body ? <span className="ac-row-body">{body}</span> : null}
            </span>
            {!item.read ? <span className="ac-unread-dot" aria-hidden="true" /> : null}
          </button>
        );
      })}
    </>
  );
}

export function ActivityCenter() {
  const { t, resolvedLanguage } = useI18n();
  const previewUpdate = usePreviewUpdate();
  const zh = resolvedLanguage === "zh";
  const { preview, marks } = usePreviewMode();
  const { settings, update } = useAppSettings();
  const doc = useSurfaceDocument();

  const realSnapshot = useSyncExternalStore(
    activityHub.subscribe,
    activityHub.getSnapshot,
    activityHub.getSnapshot,
  );

  const previewBase = useMemo(() => createPreviewActivitySnapshot(zh), [zh]);
  const [previewReadIds, setPreviewReadIds] = useState<ReadonlySet<string>>(() => new Set());
  const [previewCleared, setPreviewCleared] = useState(false);
  const [previewDismissed, setPreviewDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const [previewDnd, setPreviewDnd] = useState(false);

  const snapshot = useMemo(() => {
    if (!preview) return realSnapshot;
    const fixtureInbox = previewCleared ? [] : previewBase.inbox.map(item => previewReadIds.has(item.id) ? { ...item, read: true } : item);
    const updates = previewUpdate.inboxItems.map((item): NotificationInboxItem => ({
      id: item.id, read: item.read, occurredAt: item.occurredAt, kind: "update",
      title: updateReadyTitle(undefined, t), body: t("appUpdate.readyNotificationBody"), target: { focusKind: "app-update", itemKey: item.targetKey },
    }));
    const inbox = [...updates, ...fixtureInbox];
    const backgroundTasks = previewBase.backgroundTasks.filter(task => !previewDismissed.has(task.key));
    const errorCount = previewBase.sessions.filter(session => session.phase === "error").length
      + backgroundTasks.filter(task => task.failed).length;
    return { ...previewBase, backgroundTasks, errorCount, updateProgress: projectUpdateActivity(previewUpdate.state, t), inbox, unreadCount: inbox.filter(item => !item.read).length };
  }, [preview, realSnapshot, previewBase, previewReadIds, previewCleared, previewDismissed, previewUpdate, t]);

  const dnd = preview ? previewDnd : settings.notifyDoNotDisturb;
  const waitingTotal = snapshot.waitingCount;
  const entry = snapshot.updateProgress;
  const updateActive = entry?.phase === "downloading" || entry?.phase === "verifying" || entry?.phase === "applying";
  const runningTotal = snapshot.runningCount + Number(updateActive);
  const errorTotal = snapshot.errorCount + Number(entry?.phase === "failed");
  const liveTotal = waitingTotal + errorTotal + runningTotal + snapshot.backgroundJobCount + Number(entry?.phase === "ready");

  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<ActivityTab>("live");
  const [now, setNow] = useState(Date.now);
  const [anchorPos, setAnchorPos] = useState<{ top: number; right: number }>({ top: 40, right: 12 });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const liveTabRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || (runningTotal === 0 && snapshot.backgroundJobCount === 0)) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [open, runningTotal, snapshot.backgroundJobCount]);

  useEffect(() => {
    if (!open) return;
    const updatePosition = () => {
      const box = triggerRef.current?.getBoundingClientRect();
      const view = doc.defaultView;
      if (!box || !view) return;
      setAnchorPos({
        top: Math.round(box.bottom + 6),
        right: Math.max(10, Math.round(view.innerWidth - box.right)),
      });
    };
    updatePosition();
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    doc.addEventListener("mousedown", onPointerDown);
    doc.addEventListener("keydown", onKeyDown);
    doc.defaultView?.addEventListener("resize", updatePosition);
    return () => {
      doc.removeEventListener("mousedown", onPointerDown);
      doc.removeEventListener("keydown", onKeyDown);
      doc.defaultView?.removeEventListener("resize", updatePosition);
    };
  }, [open, doc]);

  const toggleDnd = () => {
    if (preview) setPreviewDnd((prev) => !prev);
    else update({ notifyDoNotDisturb: !settings.notifyDoNotDisturb });
  };

  const onSessionClick = (session: ActivitySessionEntry) => {
    setOpen(false);
    if (preview) return;
    activityHub.navigate({
      workspaceId: session.workspaceId,
      sessionId: session.sessionId,
      ...(session.targetId === undefined ? {} : { targetId: session.targetId }),
      route: "workbench",
      ...(session.waitKind === "plan"
        ? { focusKind: "plan" as const }
        : session.waitKind === "pty"
          ? { panel: "terminal", focusKind: "pty" as const }
          : session.phase === "waiting"
            ? { focusKind: "interaction" as const }
            : {}),
    });
  };

  const onTaskClick = (task: ActivityBackgroundTaskEntry) => {
    setOpen(false);
    if (preview) return;
    activityHub.navigate({
      ...(task.targetId === undefined ? {} : { targetId: task.targetId }),
      ...(task.workspaceId ? { workspaceId: task.workspaceId } : {}),
      ...(task.sessionId ? { sessionId: task.sessionId } : {}),
      route: "workbench",
      panel: "jobs",
      focusKind: "background-task",
      itemKey: task.key,
    });
  };

  const onDismissService = (task: ActivityBackgroundTaskEntry) => {
    if (preview) setPreviewDismissed(prev => new Set([...prev, task.key]));
    else activityHub.dismissFailedService(task);
    liveTabRef.current?.focus({ preventScroll: true });
  };

  const onInboxItemClick = (item: NotificationInboxItem) => {
    if (preview) {
      if (item.target?.focusKind === "app-update") {
        markPreviewUpdateInboxRead(item.id);
        activityHub.navigate(item.target);
      } else setPreviewReadIds(prev => new Set([...prev, item.id]));
      setOpen(false);
      return;
    }
    if (!item.target?.sessionId || activityHub.isViewed(item.target.targetId, item.target.sessionId)) activityHub.markRead(item.id);
    setOpen(false);
    if (item.target) activityHub.navigate(item.target);
  };

  const triggerTone = waitingTotal > 0 ? "is-waiting" : errorTotal > 0 ? "is-error" : runningTotal > 0 ? "has-activity" : "";
  const tipParts: string[] = [];
  if (waitingTotal > 0) tipParts.push(zh ? `${waitingTotal} 项待处理` : `${waitingTotal} waiting`);
  if (errorTotal > 0) tipParts.push(zh ? `${errorTotal} 项出错` : `${errorTotal} error(s)`);
  if (entry) tipParts.push(entry.label + (updateActive && entry.ratio !== undefined ? ` ${Math.round(entry.ratio * 100)}%` : ""));
  if (runningTotal > 0) tipParts.push(zh ? `${runningTotal} 项运行中` : `${runningTotal} running`);
  if (snapshot.unreadCount > 0) tipParts.push(zh ? `${snapshot.unreadCount} 条未读通知` : `${snapshot.unreadCount} unread`);
  if (dnd) tipParts.push(zh ? "已开启免打扰" : "Do Not Disturb");
  const triggerTip = tipParts.length > 0
    ? `${zh ? "后台活动与通知" : "Activity & notifications"} · ${tipParts.join(" · ")}`
    : (zh ? "后台活动与通知" : "Activity & notifications");

  const activeBadge = waitingTotal > 0
    ? { tone: "waiting", count: waitingTotal }
    : errorTotal > 0
      ? { tone: "error", count: errorTotal }
      : runningTotal > 0
        ? { tone: "running", count: runningTotal }
        : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`ac-trigger${triggerTone ? ` ${triggerTone}` : ""}${dnd ? " is-dnd" : ""}`}
        aria-label={triggerTip}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-tip={triggerTip}
        onClick={() => {
          if (!open) setTab(liveTotal === 0 && snapshot.unreadCount > 0 ? "inbox" : "live");
          setOpen((prev) => !prev);
        }}
      >
        <Icon name={dnd ? "bell-off" : "bell"} extra="sm" />
        {activeBadge ? (
          <span className="ac-trigger-badges">
            <span className={`ac-pill-dot ${activeBadge.tone}`} aria-hidden="true" />
            <span>{activeBadge.count}</span>
          </span>
        ) : entry?.phase === "ready" || snapshot.unreadCount > 0 ? (
          <span className="ac-unread-pip" aria-hidden="true" />
        ) : null}
      </button>

      {open ? createPortal(
        <div
          ref={popoverRef}
          className="ac-popover"
          role="dialog"
          aria-label={zh ? "后台活动与通知中心" : "Background activity and notifications"}
          style={{ top: anchorPos.top, right: anchorPos.right }}
        >
          <div className="ac-head">
            <span className="ac-head-title">
              {zh ? "后台活动与通知" : "Activity & Notifications"}
              {preview && marks ? <span className="chip amber xs">{zh ? "演示" : "Demo"}</span> : null}
            </span>
            <div className="ac-head-actions">
              <button
                type="button"
                className={`ac-icon-btn${dnd ? " is-active" : ""}`}
                aria-label={dnd ? (zh ? "关闭免打扰" : "Disable Do Not Disturb") : (zh ? "开启免打扰" : "Enable Do Not Disturb")}
                aria-pressed={dnd}
                data-tip={dnd ? (zh ? "免打扰已开启（点击关闭）" : "Do Not Disturb on") : (zh ? "免打扰（暂停系统通知）" : "Do Not Disturb")}
                onClick={toggleDnd}
              >
                <Icon name={dnd ? "bell-off" : "bell"} extra="sm" />
              </button>
              <button
                type="button"
                className="ac-icon-btn"
                aria-label={zh ? "通知与任务栏设置" : "Notification and taskbar settings"}
                data-tip={zh ? "通知与任务栏设置" : "Notification settings"}
                onClick={() => { setOpen(false); activityHub.openSettings("general", "notifyTaskDone"); }}
              >
                <Icon name="settings" extra="sm" />
              </button>
            </div>
          </div>

          {dnd ? (
            <div className="ac-dnd-banner" role="status">
              <Icon name="bell-off" extra="sm" />
              <span>{zh ? "免打扰已开启，系统弹窗已暂停" : "Do Not Disturb is on; OS popups paused"}</span>
              <button type="button" onClick={toggleDnd}>{zh ? "恢复" : "Resume"}</button>
            </div>
          ) : null}

          <div className="ac-tabs" role="tablist">
            <button ref={liveTabRef} type="button" role="tab" className="ac-tab" aria-selected={tab === "live"} onClick={() => setTab("live")}>
              <span>{zh ? "后台活动" : "Live"}</span>
              {liveTotal > 0 ? <span className={`ac-tab-count${waitingTotal > 0 ? " is-alert" : ""}`}>{liveTotal}</span> : null}
            </button>
            <button type="button" role="tab" className="ac-tab" aria-selected={tab === "inbox"} onClick={() => setTab("inbox")}>
              <span>{zh ? "通知记录" : "Notifications"}</span>
              {snapshot.unreadCount > 0 ? <span className="ac-tab-count is-unread">{snapshot.unreadCount}</span> : null}
            </button>
            {tab === "inbox" ? (
              <div className="ac-inbox-tools">
                <button
                  type="button"
                  className="ac-text-btn"
                  disabled={snapshot.unreadCount === 0 && (preview || !snapshot.unreadSessions)}
                  onClick={() => { if (preview) { markPreviewUpdateInboxRead(); setPreviewReadIds(new Set(previewBase.inbox.map(i => i.id))); } else activityHub.markAllRead(); }}
                >
                  {zh ? "全部已读" : "Read all"}
                </button>
                <button
                  type="button"
                  className="ac-text-btn"
                  disabled={snapshot.inbox.length === 0 && (preview || !snapshot.unreadSessions)}
                  onClick={() => { if (preview) { clearPreviewUpdateInbox(); setPreviewCleared(true); } else activityHub.clearInbox(); }}
                >
                  {zh ? "清空" : "Clear"}
                </button>
              </div>
            ) : null}
          </div>

          <div className="ac-body">
            {tab === "live" ? (
              <LiveActivityView
                snapshot={snapshot}
                liveTotal={liveTotal}
                now={now}
                zh={zh}
                onSelectSession={onSessionClick}
                onSelectTask={onTaskClick}
                onDismissService={onDismissService}
                onOpenUpdate={() => { setOpen(false); activityHub.navigate({ focusKind: "app-update" }); }}
                onCancelUpdate={preview ? cancelPreviewUpdateDownload : () => void cancelAppUpdate()}
              />
            ) : (
              <InboxView items={snapshot.inbox} zh={zh} onSelect={onInboxItemClick} />
            )}
          </div>
        </div>,
        doc.body,
      ) : null}
    </>
  );
}
