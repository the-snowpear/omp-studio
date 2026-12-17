/**
 * Desktop-chrome 系统通知、任务栏状态与托盘交互 IPC 契约。
 *
 * Shared by Main and the sandboxed preload（无 Electron Main API，preload
 * 可 import）。这不是 Host / Studio Bridge 面：载荷只包含已组装的文案、
 * 聚合计数与不透明会话标识，不含任何文件系统路径 / secret / Runtime 内部态。
 */

export const CHROME_NOTIFY_CHANNEL = "omp-studio:desktop:chrome-notify" as const;
export const CHROME_ATTENTION_SYNC_CHANNEL = "omp-studio:desktop:attention-sync" as const;
export const CHROME_SHELL_PREFS_CHANNEL = "omp-studio:desktop:shell-prefs" as const;
export const CHROME_SHELL_PREFS_GET_CHANNEL = "omp-studio:desktop:shell-prefs-get" as const;
export const CHROME_SHELL_ACTION_CHANNEL = "omp-studio:desktop:shell-action" as const;

export type DesktopNotificationKind =
  | "taskDone"
  | "error"
  | "confirm"
  | "pty"
  | "longTask"
  | "backgroundTask"
  | "download"
  | "update"
  | "system";

export type DesktopNotificationFocusKind =
  | "interaction"
  | "plan"
  | "pty"
  | "background-task"
  | "download"
  | "diagnostics"
  | "settings"
  | "app-update";

export interface DesktopNotificationTarget {
  readonly targetId?: string | null;
  readonly workspaceId?: string;
  readonly sessionId?: string;
  readonly route?: string;
  readonly panel?: string;
  readonly focusKind?: DesktopNotificationFocusKind;
  readonly itemKey?: string;
}

export interface ChromeNotifyInput {
  readonly title: string;
  readonly body?: string;
  readonly kind?: DesktopNotificationKind;
  readonly dedupeKey?: string;
  readonly silent?: boolean;
  readonly urgency?: "normal" | "critical" | "low";
  /** True when the event targets the session the user is actively viewing in the focused window. */
  readonly activeSession?: boolean;
  /** Bypass focus & DND suppression (e.g. explicit "Send test notification" button). */
  readonly force?: boolean;
  readonly target?: DesktopNotificationTarget;
}

export type DesktopAttentionPhase = "completed" | "running" | "compacting" | "waiting" | "error";
export type DesktopAttentionWaitKind = "approval" | "ask" | "plan" | "pty";

export interface DesktopAttentionSession {
  readonly sessionId: string;
  readonly workspaceId: string;
  readonly targetId?: string | null | undefined;
  readonly title: string;
  readonly workspaceName?: string | undefined;
  readonly phase: DesktopAttentionPhase;
  readonly waitKind?: DesktopAttentionWaitKind | undefined;
  readonly startedAt?: number | undefined;
}

export interface DesktopAttentionSnapshot {
  readonly unreadSessions: number;
  readonly unreadWaiting: number;
  readonly unreadErrors: number;
  readonly unreadCompleted: number;
  readonly reminderSeq: number;
  readonly runningCount: number;
  readonly waitingCount: number;
  readonly errorCount: number;
  readonly unreadCount: number;
  readonly backgroundJobCount: number;
  readonly ptyWaitCount: number;
  readonly progressRatio?: number;
  readonly focusedSessionId?: string;
  readonly sessions: readonly DesktopAttentionSession[];
}

export const EMPTY_ATTENTION_SNAPSHOT: DesktopAttentionSnapshot = Object.freeze({
  unreadSessions: 0,
  unreadWaiting: 0,
  unreadErrors: 0,
  unreadCompleted: 0,
  reminderSeq: 0,
  runningCount: 0,
  waitingCount: 0,
  errorCount: 0,
  unreadCount: 0,
  backgroundJobCount: 0,
  ptyWaitCount: 0,
  sessions: Object.freeze([]),
});

export function reminderTone(snapshot: DesktopAttentionSnapshot) {
  if (!snapshot.unreadSessions) return "idle";
  if (snapshot.unreadWaiting) return "waiting";
  return snapshot.unreadErrors ? "error" : "completed";
}

export type CloseWindowBehavior = "tray" | "quit";
export type NotifyPolicy = "smart" | "unfocused" | "always";

export interface DesktopShellPrefs {
  readonly closeWindowBehavior: CloseWindowBehavior;
  readonly taskbarBadges: boolean;
  readonly taskbarProgress: boolean;
  readonly taskbarFlash: boolean;
  readonly trayShowSessions: boolean;
  readonly notifyDoNotDisturb: boolean;
  readonly notifyPolicy: NotifyPolicy;
  readonly notifySound: boolean;
  readonly notifyPtyWait: boolean;
  readonly notifyDownloads: boolean;
}

export const DEFAULT_DESKTOP_SHELL_PREFS: DesktopShellPrefs = Object.freeze({
  closeWindowBehavior: "tray",
  taskbarBadges: true,
  taskbarProgress: false,
  taskbarFlash: true,
  trayShowSessions: true,
  notifyDoNotDisturb: false,
  notifyPolicy: "smart",
  notifySound: true,
  notifyPtyWait: true,
  notifyDownloads: true,
});

export interface DesktopNotificationRecordPayload {
  readonly kind: DesktopNotificationKind;
  readonly title: string;
  readonly body?: string;
  readonly target?: DesktopNotificationTarget;
  readonly occurredAt: string;
}

export type DesktopShellAction =
  | { readonly kind: "window-visibility"; readonly visible: boolean }
  | { readonly kind: "navigate"; readonly target: DesktopNotificationTarget }
  | { readonly kind: "new-chat" }
  | { readonly kind: "toggle-dnd"; readonly enabled: boolean }
  | { readonly kind: "open-activity" }
  | { readonly kind: "notification-record"; readonly record: DesktopNotificationRecordPayload };

const MAX_TITLE = 140;
const MAX_BODY = 400;
const MAX_ID = 160;
const MAX_SESSIONS = 12;

const NOTIFICATION_KINDS = new Set<DesktopNotificationKind>([
  "taskDone",
  "error",
  "confirm",
  "pty",
  "longTask",
  "backgroundTask",
  "download",
  "update",
  "system",
]);

const FOCUS_KINDS = new Set<DesktopNotificationFocusKind>([
  "interaction",
  "plan",
  "pty",
  "background-task",
  "download",
  "diagnostics",
  "settings",
  "app-update",
]);

const ATTENTION_PHASES = new Set<DesktopAttentionPhase>(["completed", "running", "compacting", "waiting", "error"]);
const WAIT_KINDS = new Set<DesktopAttentionWaitKind>(["approval", "ask", "plan", "pty"]);
const CLOSE_BEHAVIORS = new Set<CloseWindowBehavior>(["tray", "quit"]);
const NOTIFY_POLICIES = new Set<NotifyPolicy>(["smart", "unfocused", "always"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function pickEnum<T extends string>(value: unknown, allowed: ReadonlySet<T>): T | undefined {
  return typeof value === "string" && allowed.has(value as T) ? (value as T) : undefined;
}

function boundedString(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function nonNegativeInt(value: unknown, max = 999): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return 0;
  return Math.min(max, Math.floor(value));
}

export function parseNotificationTarget(value: unknown): DesktopNotificationTarget | undefined {
  if (!isRecord(value)) return undefined;
  const targetId = value.targetId === null ? null : boundedString(value.targetId, MAX_ID);
  const workspaceId = boundedString(value.workspaceId, MAX_ID);
  const sessionId = boundedString(value.sessionId, MAX_ID);
  const route = boundedString(value.route, 48);
  const panel = boundedString(value.panel, 64);
  const focusKind = pickEnum(value.focusKind, FOCUS_KINDS);
  const itemKey = boundedString(value.itemKey, MAX_ID);
  if (
    targetId === undefined
    && workspaceId === undefined
    && sessionId === undefined
    && route === undefined
    && panel === undefined
    && focusKind === undefined
    && itemKey === undefined
  ) {
    return undefined;
  }
  return {
    ...(targetId === undefined ? {} : { targetId }),
    ...(workspaceId === undefined ? {} : { workspaceId }),
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(route === undefined ? {} : { route }),
    ...(panel === undefined ? {} : { panel }),
    ...(focusKind === undefined ? {} : { focusKind }),
    ...(itemKey === undefined ? {} : { itemKey }),
  };
}

export function parseChromeNotifyInput(value: unknown): ChromeNotifyInput | undefined {
  if (!isRecord(value) || typeof value.title !== "string") return undefined;
  const title = value.title.trim();
  if (title.length === 0 || title.length > MAX_TITLE) return undefined;

  let body: string | undefined;
  if (value.body !== undefined) {
    if (typeof value.body !== "string") return undefined;
    body = boundedString(value.body, MAX_BODY);
  }

  const kind = pickEnum(value.kind, NOTIFICATION_KINDS);
  const dedupeKey = boundedString(value.dedupeKey, 1024);
  const silent = typeof value.silent === "boolean" ? value.silent : undefined;
  const urgency = value.urgency === "normal" || value.urgency === "critical" || value.urgency === "low"
    ? value.urgency
    : undefined;
  const activeSession = typeof value.activeSession === "boolean" ? value.activeSession : undefined;
  const force = typeof value.force === "boolean" ? value.force : undefined;
  const target = parseNotificationTarget(value.target);

  return {
    title,
    ...(body === undefined ? {} : { body }),
    ...(kind === undefined ? {} : { kind }),
    ...(dedupeKey === undefined ? {} : { dedupeKey }),
    ...(silent === undefined ? {} : { silent }),
    ...(urgency === undefined ? {} : { urgency }),
    ...(activeSession === undefined ? {} : { activeSession }),
    ...(force === undefined ? {} : { force }),
    ...(target === undefined ? {} : { target }),
  };
}

export function parseAttentionSnapshot(value: unknown): DesktopAttentionSnapshot | undefined {
  if (!isRecord(value)) return undefined;
  const rawSessions = Array.isArray(value.sessions) ? value.sessions.slice(0, MAX_SESSIONS) : [];
  const sessions: DesktopAttentionSession[] = [];
  for (const row of rawSessions) {
    if (!isRecord(row)) continue;
    const sessionId = boundedString(row.sessionId, MAX_ID);
    const workspaceId = boundedString(row.workspaceId, MAX_ID);
    const title = boundedString(row.title, MAX_TITLE);
    const phase = pickEnum(row.phase, ATTENTION_PHASES);
    if (!sessionId || !workspaceId || !title || !phase) continue;
    const targetId = row.targetId === null ? null : boundedString(row.targetId, MAX_ID);
    const workspaceName = boundedString(row.workspaceName, 80);
    const waitKind = pickEnum(row.waitKind, WAIT_KINDS);
    const startedAt = typeof row.startedAt === "number" && Number.isFinite(row.startedAt) && row.startedAt > 0
      ? Math.floor(row.startedAt)
      : undefined;
    sessions.push({
      sessionId,
      workspaceId,
      ...(targetId === undefined ? {} : { targetId }),
      title,
      ...(workspaceName === undefined ? {} : { workspaceName }),
      phase,
      ...(waitKind === undefined ? {} : { waitKind }),
      ...(startedAt === undefined ? {} : { startedAt }),
    });
  }
  const progressRatio = typeof value.progressRatio === "number" && Number.isFinite(value.progressRatio)
    ? Math.max(0, Math.min(1, value.progressRatio))
    : undefined;
  const focusedSessionId = boundedString(value.focusedSessionId, MAX_ID);
  return {
    unreadSessions: nonNegativeInt(value.unreadSessions),
    unreadWaiting: nonNegativeInt(value.unreadWaiting),
    unreadErrors: nonNegativeInt(value.unreadErrors),
    unreadCompleted: nonNegativeInt(value.unreadCompleted),
    reminderSeq: nonNegativeInt(value.reminderSeq, Number.MAX_SAFE_INTEGER),
    runningCount: nonNegativeInt(value.runningCount),
    waitingCount: nonNegativeInt(value.waitingCount),
    errorCount: nonNegativeInt(value.errorCount),
    unreadCount: nonNegativeInt(value.unreadCount),
    backgroundJobCount: nonNegativeInt(value.backgroundJobCount),
    ptyWaitCount: nonNegativeInt(value.ptyWaitCount),
    ...(progressRatio === undefined ? {} : { progressRatio }),
    ...(focusedSessionId === undefined ? {} : { focusedSessionId }),
    sessions,
  };
}

const BOOL_PREF_KEYS = [
  "taskbarBadges",
  "taskbarProgress",
  "taskbarFlash",
  "trayShowSessions",
  "notifyDoNotDisturb",
  "notifySound",
  "notifyPtyWait",
  "notifyDownloads",
] as const;

export function parseDesktopShellPrefsPatch(value: unknown): Partial<DesktopShellPrefs> | undefined {
  if (!isRecord(value)) return undefined;
  const patch: Record<string, unknown> = {};
  const closeBehavior = pickEnum(value.closeWindowBehavior, CLOSE_BEHAVIORS);
  if (closeBehavior !== undefined) patch.closeWindowBehavior = closeBehavior;
  const notifyPolicy = pickEnum(value.notifyPolicy, NOTIFY_POLICIES);
  if (notifyPolicy !== undefined) patch.notifyPolicy = notifyPolicy;
  for (const key of BOOL_PREF_KEYS) {
    if (typeof value[key] === "boolean") patch[key] = value[key];
  }
  return Object.keys(patch).length > 0 ? (patch as Partial<DesktopShellPrefs>) : undefined;
}

export function isDesktopShellAction(value: unknown): value is DesktopShellAction {
  if (!isRecord(value)) return false;
  if (value.kind === "new-chat" || value.kind === "open-activity") return true;
  if (value.kind === "window-visibility") return typeof value.visible === "boolean";
  if (value.kind === "toggle-dnd") return typeof value.enabled === "boolean";
  if (value.kind === "navigate") return parseNotificationTarget(value.target) !== undefined;
  if (value.kind === "notification-record") {
    const rec = value.record;
    return isRecord(rec)
      && typeof rec.title === "string"
      && typeof rec.occurredAt === "string"
      && pickEnum(rec.kind, NOTIFICATION_KINDS) !== undefined;
  }
  return false;
}
