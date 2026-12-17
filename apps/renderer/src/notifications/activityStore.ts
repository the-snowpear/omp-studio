/**
 * App-wide Background Activity & Notification Hub (Renderer root store).
 *
 * Aggregates live state across ALL mounted conversation documents, execution
 * targets (local / SSH), background tasks/services, PTY waits, and updates,
 * so multi-window (MDI) mode never drops background alerts.
 *
 * Also drives:
 * 1. `ompStudioChrome.syncAttention(...)` → Electron Main taskbar & tray
 * 2. In-app Notification Inbox (recent 50 records, read/unread state)
 * 3. Deep-link navigation when clicking an OS notification, tray item, or inbox row
 */

import { openAppUpdateDialog } from "../settings/updateDialogState";
import { componentPhaseLabel, displayUpdateMessage, type AppUpdateState } from "../settings/appUpdate";
import type { I18nContextValue } from "../i18n";
import { ServiceDismissals, type ServiceLocation } from "./serviceDismissals";
import type {
  DesktopAttentionSession,
  DesktopAttentionSnapshot,
  DesktopAttentionWaitKind,
  DesktopNotificationKind,
  DesktopNotificationRecordPayload,
  DesktopNotificationTarget,
  DesktopShellAction,
} from "../../../desktop/src/chrome-notify-shared";

export type {
  DesktopAttentionSession,
  DesktopAttentionSnapshot,
  DesktopAttentionWaitKind,
  DesktopNotificationKind,
  DesktopNotificationTarget,
  DesktopShellAction,
};

export interface NotificationInboxItem {
  readonly id: string;
  readonly kind: DesktopNotificationKind;
  readonly updateVersion?: string | undefined;
  readonly title: string;
  readonly body?: string;
  readonly workspaceName?: string;
  readonly sessionTitle?: string;
  readonly occurredAt: string;
  readonly read: boolean;
  readonly target?: DesktopNotificationTarget;
}

export interface ActivitySessionEntry extends DesktopAttentionSession {
  readonly key: string;
  readonly phase: "running" | "compacting" | "waiting" | "error";
}

export interface ActivityBackgroundTaskEntry {
  readonly scopeKey: string;
  readonly key: string;
  readonly targetId?: string | null | undefined;
  readonly sessionId?: string;
  readonly workspaceId?: string;
  readonly label: string;
  readonly kind: "job" | "service";
  readonly state: string;
  readonly active: boolean;
  readonly failed: boolean;
  readonly previewUrl?: string;
  readonly startedAt?: number;
  readonly endedAt?: number;
}

export interface ActivityUpdateProgress {
  readonly phase: "downloading" | "verifying" | "applying" | "ready" | "failed";
  readonly label: string;
  readonly detail?: string | undefined;
  readonly ratio?: number | undefined;
  readonly cancellable?: boolean;
  readonly version?: string | undefined;
}

type Translate = I18nContextValue["t"];
export const updateReadyTitle = (version: string | undefined, t: Translate) => version
  ? t("appUpdate.readyNotificationTitle", { version: `v${version}` }) : t("appUpdate.readyNotificationTitleGeneric");

/** Card lifetime is independent of the native progress bar. Preview uses the same projection. */
export function projectUpdateActivity(state: AppUpdateState, t: Translate): ActivityUpdateProgress | null {
  if (!state.hasAvailableUpdate || state.rollbackReady || state.preparingRollback) return null;
  const version = state.hasDualComponents ? undefined : state.updateInfo?.version;
  const detail = state.hasDualComponents && state.components ? Object.values(state.components).map(part =>
    `${t(part.component === "app" ? "appUpdate.componentApp" : "appUpdate.componentRuntime")} · ${componentPhaseLabel(part, t)}${part.phase === "failed" && part.message ? `: ${part.message}` : ""}`,
  ).join(" · ") : undefined;
  if (state.applying) return { phase: "applying", label: t(state.updateInfo?.requiresSystemAuthorization ? "appUpdate.waitingAuthorization" : "appUpdate.restarting"), detail, version };
  if (state.downloading) {
    const verifying = state.activeComponent && state.components?.[state.activeComponent].phase === "verifying";
    return { phase: verifying ? "verifying" : "downloading", label: t(verifying ? "appUpdate.phaseVerifying" : "appUpdate.downloadingInBackground"),
      ratio: state.progressRatio, detail, cancellable: true, version };
  }
  if (state.downloadError || state.applyError || (state.components && Object.values(state.components).some(p => p.phase === "failed"))) {
    const reason = displayUpdateMessage(state.downloadError ?? state.applyError, t);
    const explanation = reason && detail && !detail.includes(reason) ? `${detail} · ${reason}` : detail ?? reason;
    return { phase: "failed", label: t(state.applyError && !state.downloadError ? "appUpdate.applyFailed" : "appUpdate.prepareFailedShort"),
      detail: explanation ?? t("appUpdate.prepareFailedHint"), version };
  }
  return state.allTargetsReady ? { phase: "ready", label: updateReadyTitle(version, t), detail: detail ?? t("appUpdate.readyClickToReview"), version } : null;
}

export type ActivityFocusRequest =
  | {
      readonly id: number;
      readonly kind: "background-task";
      readonly itemKey: string;
      readonly targetId?: string | null | undefined;
      readonly sessionId?: string | undefined;
      readonly workspaceId?: string | undefined;
    }
  | {
      readonly id: number;
      readonly kind: "panel";
      readonly panel: string;
      readonly documentId?: string | undefined;
      readonly targetId?: string | null | undefined;
      readonly sessionId?: string | undefined;
    };

export type ActivityFocusInput =
  | Omit<Extract<ActivityFocusRequest, { kind: "background-task" }>, "id">
  | Omit<Extract<ActivityFocusRequest, { kind: "panel" }>, "id">;

export interface ActivityHubSnapshot {
  readonly sessions: readonly ActivitySessionEntry[];
  readonly backgroundTasks: readonly ActivityBackgroundTaskEntry[];
  readonly inbox: readonly NotificationInboxItem[];
  readonly unreadCount: number;
  readonly unreadSessions: number;
  readonly runningCount: number;
  readonly waitingCount: number;
  readonly errorCount: number;
  readonly backgroundJobCount: number;
  readonly ptyWaitCount: number;
  readonly updateProgress: ActivityUpdateProgress | null;
  readonly focusedSessionId: string | undefined;
  readonly focusedTargetId: string | null | undefined;
}

export type ShellNavigator = {
  readonly targetId?: string | null | undefined;
  navigate(target: DesktopNotificationTarget): void;
  newChat?(): void;
  openSettings?(group?: string, setting?: string): void;
};

interface PendingShellAction {
  readonly action: DesktopShellAction;
  /** When set, only drain once a navigator for this execution target registers. */
  readonly awaitTargetId?: string | null;
}

const MAX_INBOX_ITEMS = 50;

type Reminder = DesktopAttentionSession & { readonly phase: "waiting" | "error" | "completed"; readonly eventId: string };
const sessionKey = (targetId: string | null | undefined, sessionId: string) => JSON.stringify([targetId ?? null, sessionId]);

class ActivityHubStore {
  readonly #unread = new Map<string, Reminder>();
  // Viewing a conversation must not re-arm an outstanding request on the next publication.
  readonly #waitIds = new Map<string, { targetId: string | null; sessionId: string; id: string }>();
  #reminderSeq = 0;
  #surface: Document | undefined;
  #mainVisible = true;

  readonly #sessionScopes = new Map<string, readonly ActivitySessionEntry[]>();
  readonly #sessionScopeOwners = new Map<string, string>();
  readonly #taskScopes = new Map<string, readonly ActivityBackgroundTaskEntry[]>();
  #dismissedServices = new ServiceDismissals();
  readonly #ptyWaitScopes = new Map<string, number>();
  readonly #listeners = new Set<() => void>();
  #inbox: NotificationInboxItem[] = [];
  #updateProgress: ActivityUpdateProgress | null = null;
  #focusedSessionId: string | undefined;
  #focusedTargetId: string | null | undefined;
  #focusRequest: ActivityFocusRequest | null = null;
  #navigator: ShellNavigator | null = null;
  #pendingActions: PendingShellAction[] = [];
  #seq = 0;
  #lastAttentionKey = "";
  #snapshot: ActivityHubSnapshot = this.#buildSnapshot();

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  getSnapshot = (): ActivityHubSnapshot => this.#snapshot;

  getFocusRequest = (): ActivityFocusRequest | null => this.#focusRequest;

  requestFocus(request: ActivityFocusInput): void {
    this.#focusRequest = { ...request, id: ++this.#seq };
    for (const listener of this.#listeners) listener();
  }

  consumeFocusRequest(id: number): void {
    if (this.#focusRequest?.id !== id) return;
    this.#focusRequest = null;
    for (const listener of this.#listeners) listener();
  }

  setFocusedSession(sessionId: string | undefined, targetId?: string | null, surface?: Document): void {
    const nextTargetId = sessionId === undefined ? undefined : targetId;
    this.#surface = surface;
    if (this.#focusedSessionId === sessionId && this.#focusedTargetId === nextTargetId) return;
    this.#focusedSessionId = sessionId;
    this.#focusedTargetId = nextTargetId;
    this.#commit();
  }

  isViewed(targetId: string | null | undefined, sessionId: string): boolean {
    const surface = this.#surface;
    return this.#focusedSessionId === sessionId && this.#focusedTargetId === (targetId ?? null)
      && !!surface && (surface !== globalThis.document || this.#mainVisible) && !surface.hidden && surface.hasFocus();
  }

  remind(reminder: Reminder): boolean {
    const { targetId, sessionId, eventId } = reminder;
    const key = sessionKey(targetId, sessionId);
    if (reminder.phase === "waiting") {
      if (this.#waitIds.get(key)?.id === eventId) return false;
      this.#waitIds.set(key, { targetId: targetId ?? null, sessionId, id: eventId });
    }
    if (this.isViewed(targetId, sessionId)) {
      this.markSessionRead(sessionId, targetId);
    } else {
      this.#unread.set(key, reminder);
      this.#reminderSeq++;
      this.#commit();
    }
    return true;
  }

  /** A different owner may receive the first roster after a reconnect. */
  reconcileWaits(targetId: string | null, sessions: ReadonlyMap<string, unknown>): void {
    for (const wait of this.#waitIds.values()) {
      if (wait.targetId === targetId && !sessions.has(wait.sessionId)) this.resolveWait(targetId, wait.sessionId);
    }
  }

  resolveWait(targetId: string | null, sessionId: string): void {
    const key = sessionKey(targetId, sessionId);
    this.#waitIds.delete(key);
    if (this.#unread.get(key)?.phase === "waiting") {
      this.#unread.delete(key);
      this.#commit();
    }
  }

  setSessionScope(
    scopeId: string,
    sessions: readonly ActivitySessionEntry[],
    ptyWaitCount = 0,
    ownerId?: string,
  ): void {
    if (ownerId !== undefined) this.#sessionScopeOwners.set(scopeId, ownerId);
    const prev = this.#sessionScopes.get(scopeId);
    const prevPty = this.#ptyWaitScopes.get(scopeId) ?? 0;
    if (prev !== undefined && prevPty === ptyWaitCount && sameSessionList(prev, sessions)) return;
    if (sessions.length === 0) this.#sessionScopes.delete(scopeId);
    else this.#sessionScopes.set(scopeId, sessions);
    if (ptyWaitCount <= 0) this.#ptyWaitScopes.delete(scopeId);
    else this.#ptyWaitScopes.set(scopeId, ptyWaitCount);
    this.#commit();
  }

  clearSessionScope(scopeId: string, ownerId?: string): void {
    if (ownerId !== undefined) {
      const currentOwner = this.#sessionScopeOwners.get(scopeId);
      if (currentOwner !== undefined && currentOwner !== ownerId) return;
    }
    this.#sessionScopeOwners.delete(scopeId);
    const hadA = this.#sessionScopes.delete(scopeId);
    const hadB = this.#ptyWaitScopes.delete(scopeId);
    if (hadA || hadB) this.#commit();
  }

  setBackgroundTaskScope(scopeKey: string, tasks: readonly ActivityBackgroundTaskEntry[]): void {
    const activeOrFailed = tasks.filter((row) => row.active || row.failed);
    const prev = this.#taskScopes.get(scopeKey);
    if (prev !== undefined && sameTaskList(prev, activeOrFailed)) return;
    if (activeOrFailed.length === 0) this.#taskScopes.delete(scopeKey);
    else this.#taskScopes.set(scopeKey, activeOrFailed);
    this.#commit();
  }

  clearBackgroundTaskScope(scopeKey: string): void {
    if (this.#taskScopes.delete(scopeKey)) this.#commit();
  }

  isServiceDismissed(location: ServiceLocation, taskKey: string): boolean {
    return this.#dismissedServices.has(location, taskKey);
  }

  dismissFailedService(task: ActivityBackgroundTaskEntry): void {
    if (task.kind !== "service" || task.active || !task.failed) return;
    this.#dismissedServices.dismiss(task, task.key);
    this.#applyDismissals();
  }

  syncServiceDismissals = (event?: StorageEvent): void => {
    if (this.#dismissedServices.refresh(event?.key ?? null)) this.#applyDismissals();
  };

  #applyDismissals(): void {
    this.#inbox = this.#inbox.map(item => {
      const target = item.target;
      if (!item.read && item.kind === "backgroundTask" && target?.focusKind === "background-task"
        && target.itemKey?.startsWith("service:") && this.isServiceDismissed(target, target.itemKey)) return { ...item, read: true };
      return item;
    });
    this.#commit();
  }

  setUpdateProgress(progress: ActivityUpdateProgress | null): void {
    const prev = this.#updateProgress;
    if (
      prev?.label === progress?.label
      && prev?.ratio === progress?.ratio
      && prev?.phase === progress?.phase
      && prev?.detail === progress?.detail
      && prev?.version === progress?.version
      && prev?.cancellable === progress?.cancellable
    ) {
      return;
    }
    this.#updateProgress = progress;
    this.#commit();
  }

  pushNotification(input: Omit<NotificationInboxItem, "id" | "occurredAt" | "read"> & { occurredAt?: string; read?: boolean }): NotificationInboxItem {
    const item: NotificationInboxItem = {
      ...input,
      id: `notif:${++this.#seq}:${Date.now()}`,
      occurredAt: input.occurredAt ?? new Date().toISOString(),
      read: input.read === true,
    };
    this.#inbox = [item, ...this.#inbox].slice(0, MAX_INBOX_ITEMS);
    this.#commit();
    return item;
  }

  recordFromMain(record: DesktopNotificationRecordPayload): void {
    this.pushNotification({
      kind: record.kind,
      title: record.title,
      ...(record.body === undefined ? {} : { body: record.body }),
      occurredAt: record.occurredAt,
      ...(record.target === undefined ? {} : { target: record.target }),
    });
  }

  markRead(id: string): void {
    let changed = false;
    const next = this.#inbox.map((item) => {
      if (item.id === id && !item.read) {
        changed = true;
        return { ...item, read: true };
      }
      return item;
    });
    if (changed) {
      this.#inbox = next;
      this.#commit();
    }
  }

  markSessionRead(sessionId: string, targetId?: string | null): void {
    let changed = this.#unread.delete(sessionKey(targetId, sessionId));
    const next = this.#inbox.map((item) => {
      if (!item.read && item.target?.sessionId === sessionId && (item.target.targetId ?? null) === (targetId ?? null)) {
        changed = true;
        return { ...item, read: true };
      }
      return item;
    });
    if (changed) {
      this.#inbox = next;
      this.#commit();
    }
  }

  markAllRead(): void {
    if (!this.#unread.size && !this.#inbox.some((item) => !item.read)) return;
    this.#unread.clear();
    this.#inbox = this.#inbox.map((item) => (item.read ? item : { ...item, read: true }));
    this.#commit();
  }

  clearInbox(): void {
    if (!this.#unread.size && this.#inbox.length === 0) return;
    this.#unread.clear();
    this.#inbox = [];
    this.#commit();
  }

  registerNavigator(navigator: ShellNavigator): () => void {
    this.#navigator = navigator;
    if (this.#pendingActions.length > 0) {
      const ready: DesktopShellAction[] = [];
      const remaining: PendingShellAction[] = [];
      for (const entry of this.#pendingActions) {
        if (entry.awaitTargetId === undefined || navigator.targetId === entry.awaitTargetId) {
          ready.push(entry.action);
        } else {
          remaining.push(entry);
        }
      }
      this.#pendingActions = remaining;
      for (const action of ready) this.#applyAction(action, navigator);
    }
    return () => {
      if (this.#navigator === navigator) this.#navigator = null;
    };
  }

  navigate(target: DesktopNotificationTarget): void {
    if (target.focusKind === "app-update") { openAppUpdateDialog(); return; }
    const action: DesktopShellAction = { kind: "navigate", target };
    if (this.#navigator) this.#applyAction(action, this.#navigator);
    else this.#pendingActions = [...this.#pendingActions.slice(-4), { action }];
  }

  /**
   * Queue a navigation to run only when a navigator for `awaitTargetId` mounts
   * (avoids microtask re-entry into the outgoing navigator during target switch).
   */
  deferNavigate(target: DesktopNotificationTarget, awaitTargetId?: string | null): () => void {
    const entry: PendingShellAction = {
      action: { kind: "navigate", target },
      ...(awaitTargetId === undefined ? {} : { awaitTargetId }),
    };
    this.#pendingActions = [...this.#pendingActions.slice(-4), entry];
    return () => {
      const idx = this.#pendingActions.indexOf(entry);
      if (idx >= 0) this.#pendingActions.splice(idx, 1);
    };
  }

  openSettings(group = "general", setting?: string): void {
    if (this.#navigator?.openSettings) {
      this.#navigator.openSettings(group, setting);
      return;
    }
    this.navigate({ route: "settings", focusKind: "settings", ...(setting ? { itemKey: setting } : {}) });
  }

  handleDesktopAction(action: DesktopShellAction): void {
    if (action.kind === "window-visibility") {
      // Electron keeps document.visibilityState visible with background throttling off.
      this.#mainVisible = action.visible;
      if (action.visible && this.#surface === globalThis.document) {
        const id = this.#focusedSessionId;
        const targetId = this.#focusedTargetId;
        if (id) window.requestAnimationFrame(() => {
          if (this.isViewed(targetId, id)) this.markSessionRead(id, targetId);
        });
      }
      return;
    }
    if (action.kind === "notification-record") {
      this.recordFromMain(action.record);
      return;
    }
    if (action.kind === "navigate") { this.navigate(action.target); return; }
    if (this.#navigator) {
      this.#applyAction(action, this.#navigator);
    } else if (action.kind === "new-chat") {
      this.#pendingActions = [...this.#pendingActions.slice(-4), { action }];
    }
  }

  toDesktopAttentionSnapshot(): DesktopAttentionSnapshot {
    const snap = this.#snapshot;
    const reminders = [...this.#unread.values()];
    const sessions: DesktopAttentionSession[] = [
      ...reminders.map(({ eventId, ...row }) => row),
      ...snap.sessions.filter(row => !this.#unread.has(sessionKey(row.targetId, row.sessionId))).map(({ key, ...row }) => row),
    ].slice(0, 12);
    const update = snap.updateProgress;
    const ratio = update && (update.phase === "downloading" || update.phase === "verifying" || update.phase === "applying") ? update.ratio : undefined;
    return {
      unreadSessions: reminders.length,
      unreadWaiting: reminders.filter(row => row.phase === "waiting").length,
      unreadErrors: reminders.filter(row => row.phase === "error").length,
      unreadCompleted: reminders.filter(row => row.phase === "completed").length,
      reminderSeq: this.#reminderSeq,
      runningCount: snap.runningCount,
      waitingCount: snap.waitingCount,
      errorCount: snap.errorCount,
      unreadCount: snap.unreadCount,
      backgroundJobCount: snap.backgroundJobCount,
      ptyWaitCount: snap.ptyWaitCount,
      ...(ratio === undefined ? {} : { progressRatio: ratio }),
      ...(snap.focusedSessionId === undefined ? {} : { focusedSessionId: snap.focusedSessionId }),
      sessions,
    };
  }

  resetForTests(): void {
    this.#unread.clear();
    this.#waitIds.clear();
    this.#surface = undefined;
    this.#mainVisible = true;
    this.#reminderSeq = 0;
    this.#dismissedServices = new ServiceDismissals();
    this.#sessionScopes.clear();
    this.#sessionScopeOwners.clear();
    this.#taskScopes.clear();
    this.#ptyWaitScopes.clear();
    this.#inbox = [];
    this.#updateProgress = null;
    this.#focusedSessionId = undefined;
    this.#focusedTargetId = undefined;
    this.#focusRequest = null;
    this.#navigator = null;
    this.#pendingActions = [];
    this.#lastAttentionKey = "";
    this.#snapshot = this.#buildSnapshot();
    for (const listener of this.#listeners) listener();
  }

  #applyAction(action: DesktopShellAction, navigator: ShellNavigator): void {
    if (action.kind === "navigate") {
      navigator.navigate(action.target);
    } else if (action.kind === "new-chat") {
      navigator.newChat?.();
    }
  }

  #buildSnapshot(): ActivityHubSnapshot {
    // Merge sessions by sessionId (preferring waiting > error > running).
    const mergedSessions = new Map<string, ActivitySessionEntry>();
    for (const rows of this.#sessionScopes.values()) {
      for (const row of rows) {
        const existing = mergedSessions.get(row.key);
        if (!existing || phaseRank(row.phase) < phaseRank(existing.phase)) {
          mergedSessions.set(row.key, row);
        }
      }
    }
    const sessions = [...mergedSessions.values()].sort(
      (a, b) => phaseRank(a.phase) - phaseRank(b.phase) || (a.startedAt ?? 0) - (b.startedAt ?? 0),
    );

    const backgroundTasks: ActivityBackgroundTaskEntry[] = [];
    for (const rows of this.#taskScopes.values()) {
      for (const task of rows) {
        if (task.kind === "service" && !task.active && task.failed && this.isServiceDismissed(task, task.key)) continue;
        backgroundTasks.push(task);
      }
    }

    let runningCount = 0;
    let waitingCount = 0;
    let errorCount = 0;
    for (const session of sessions) {
      if (session.phase === "waiting") waitingCount += 1;
      else if (session.phase === "error") errorCount += 1;
      else runningCount += 1;
    }

    let backgroundJobCount = 0;
    for (const task of backgroundTasks) {
      if (task.active) backgroundJobCount += 1;
      else if (task.failed) errorCount += 1;
    }

    let ptyWaitCount = 0;
    for (const count of this.#ptyWaitScopes.values()) ptyWaitCount += count;

    const unreadCount = this.#inbox.reduce((sum, item) => sum + (item.read ? 0 : 1), 0);

    return {
      sessions,
      backgroundTasks,
      inbox: this.#inbox,
      unreadCount,
      unreadSessions: this.#unread.size,
      runningCount,
      waitingCount,
      errorCount,
      backgroundJobCount,
      ptyWaitCount,
      updateProgress: this.#updateProgress,
      focusedSessionId: this.#focusedSessionId,
      focusedTargetId: this.#focusedTargetId,
    };
  }

  #commit(): void {
    this.#snapshot = this.#buildSnapshot();
    const attention = this.toDesktopAttentionSnapshot();
    const attentionKey = JSON.stringify(attention);
    if (attentionKey !== this.#lastAttentionKey) {
      this.#lastAttentionKey = attentionKey;
      try {
        void globalThis.ompStudioChrome?.syncAttention?.(attention);
      } catch {
        /* best-effort desktop sync */
      }
    }
    for (const listener of this.#listeners) listener();
  }
}

function phaseRank(phase: ActivitySessionEntry["phase"]): number {
  if (phase === "waiting") return 0;
  if (phase === "error") return 1;
  return 2;
}

function sameSessionList(a: readonly ActivitySessionEntry[], b: readonly ActivitySessionEntry[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!;
    const right = b[i]!;
    if (
      left.key !== right.key
      || left.phase !== right.phase
      || left.waitKind !== right.waitKind
      || left.title !== right.title
      || left.workspaceName !== right.workspaceName
    ) {
      return false;
    }
  }
  return true;
}

function sameTaskList(a: readonly ActivityBackgroundTaskEntry[], b: readonly ActivityBackgroundTaskEntry[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!;
    const right = b[i]!;
    if (
      left.key !== right.key
      || left.state !== right.state
      || left.targetId !== right.targetId
      || left.workspaceId !== right.workspaceId
      || left.previewUrl !== right.previewUrl
      || left.active !== right.active
      || left.failed !== right.failed
      || left.startedAt !== right.startedAt
      || left.endedAt !== right.endedAt
      || left.label !== right.label
    ) {
      return false;
    }
  }
  return true;
}

export const activityHub = new ActivityHubStore();
