/**
 * 桌面与全局通知分发（App 级，非 Host 能力）。
 *
 * - 偏好开关与免打扰读 `appSettings`；
 * - 每条通知同步记录进 `activityHub` 通知收件箱（即使窗口处于前台也不会漏看）；
 * - 系统弹窗统一经 `ompStudioChrome.notify` 交由 Main `DesktopNotificationService`
 *   执行跨窗口焦点策略（含独立 Pin 浮窗）、防风暴合并与点击唤窗深链跳转；
 * - 有界 `Map` 按 key 去重（修复旧版单值 `lastAskNoticeKey` 在多会话并发时的漏检），
 *   不再依赖模块级 `isZh()`。
 */

import { isZh } from "../i18n";
import { getAppSettings, type AppSettings } from "./appSettings";
import {
  activityHub,
  type DesktopNotificationKind,
  type DesktopNotificationTarget,
} from "../notifications/activityStore";

export type DesktopNoticeKind = "task" | "error" | "ask" | "longTask" | "backgroundTask" | "update" | "system";

const PREF_BY_KIND: Readonly<Record<Exclude<DesktopNoticeKind, "system" | "update">, keyof AppSettings>> = {
  task: "notifyTaskDone",
  error: "notifyErrors",
  ask: "notifyConfirmations",
  longTask: "notifyLongTasks",
  backgroundTask: "notifyBackgroundTasks",
};

const WIRE_KIND: Readonly<Record<DesktopNoticeKind, DesktopNotificationKind>> = {
  task: "taskDone",
  error: "error",
  ask: "confirm",
  longTask: "longTask",
  backgroundTask: "backgroundTask",
  update: "update",
  system: "system",
};

export interface DesktopNoticeOptions {
  readonly dedupeKey?: string | undefined;
  /** Short local sliding-window dedupe key (not sent as Main's 60s dedupeKey; Main has its own 3s cooldown). */
  readonly cooldownKey?: string | undefined;
  readonly target?: DesktopNotificationTarget | undefined;
  readonly workspaceName?: string | undefined;
  readonly sessionTitle?: string | undefined;
  readonly activeSession?: boolean | undefined;
  readonly force?: boolean | undefined;
  readonly urgency?: "normal" | "critical" | "low" | undefined;
  /** Skip recording into the in-app inbox (e.g. test notification if desired). */
  readonly skipInbox?: boolean | undefined;
}

const DEDUPE_TTL_MS = 60_000;
const COOLDOWN_TTL_MS = 3_000;
const DEDUPE_MAX = 128;
const activeDedupeKeys = new Map<string, number>();
const activeCooldownKeys = new Map<string, number>();

function rememberWithinWindow(map: Map<string, number>, key: string, ttlMs: number, now = Date.now()): boolean {
  for (const [k, ts] of map) {
    if (now - ts >= ttlMs) map.delete(k);
  }
  const previous = map.get(key);
  if (previous !== undefined && now - previous < ttlMs) return false;
  map.delete(key);
  map.set(key, now);
  while (map.size > DEDUPE_MAX) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  return true;
}

function askNoticeKey(interactionId: string, leaseGeneration: number, sessionId?: string): string {
  return `ask:${sessionId ?? ""}:${interactionId}:${leaseGeneration}`;
}

export function desktopNotice(
  kind: DesktopNoticeKind,
  title: string,
  body?: string,
  options: DesktopNoticeOptions = {},
): void {
  const settings = getAppSettings();
  if (!options.force && kind !== "system" && kind !== "update" && settings[PREF_BY_KIND[kind]] !== true) return;

  if (options.dedupeKey && !options.force && !rememberWithinWindow(activeDedupeKeys, options.dedupeKey, DEDUPE_TTL_MS)) return;
  if (options.cooldownKey && !options.force && !rememberWithinWindow(activeCooldownKeys, options.cooldownKey, COOLDOWN_TTL_MS)) return;

  const wireKind = WIRE_KIND[kind];
  const focusedSessionId = activityHub.getSnapshot().focusedSessionId;
  const activeSession = options.activeSession ?? (
    options.target?.sessionId !== undefined
    && focusedSessionId !== undefined
    && options.target.sessionId === focusedSessionId
  );

  if (!options.skipInbox) {
    activityHub.pushNotification({
      kind: wireKind,
      title,
      ...(body === undefined ? {} : { body }),
      ...(options.workspaceName === undefined ? {} : { workspaceName: options.workspaceName }),
      ...(options.sessionTitle === undefined ? {} : { sessionTitle: options.sessionTitle }),
      ...(options.target === undefined ? {} : { target: options.target }),
      read: activeSession && typeof document !== "undefined" && document.hasFocus(),
    });
  }

  if (!options.force && settings.notifyDoNotDisturb && kind !== "system") return;

  // Fallback focus check when running without Main's policy engine (e.g. older preload).
  const hasRichChrome = typeof globalThis.ompStudioChrome?.syncAttention === "function";
  if (!hasRichChrome && !options.force && (kind === "task" || kind === "longTask" || kind === "backgroundTask")) {
    if (typeof document !== "undefined" && document.hasFocus()) return;
  }

  try {
    void globalThis.ompStudioChrome?.notify?.({
      title,
      ...(body === undefined ? {} : { body }),
      kind: wireKind,
      ...(options.dedupeKey === undefined ? {} : { dedupeKey: options.dedupeKey }),
      silent: !settings.notifySound,
      ...(options.urgency === undefined ? {} : { urgency: options.urgency }),
      activeSession,
      ...(options.force ? { force: true } : {}),
      ...(options.target === undefined ? {} : { target: options.target }),
    });
  } catch {
    /* 通道异常时静默；通知是尽力而为的附加提示。 */
  }
}

export function notifyUpdateReady(input: { targetKey: string; version?: string | undefined; title: string; body: string; background: boolean }): void {
  const { targetKey, title, body } = input;
  const target = { focusKind: "app-update" as const, itemKey: targetKey };
  activityHub.pushNotification({ kind: "update", title, body, target, updateVersion: input.version });
  if (input.background) desktopNotice("update", title, body, { target, dedupeKey: `app-update:${targetKey}`, activeSession: false, skipInbox: true });
}

export interface NoticeSessionContext {
  readonly zh: boolean;
  readonly targetId?: string | null | undefined;
  readonly workspaceId?: string | undefined;
  readonly workspaceName?: string | undefined;
  readonly sessionId?: string | undefined;
  readonly sessionTitle?: string | undefined;
  readonly activeSession?: boolean | undefined;
}

function titleWithProject(base: string, workspaceName?: string): string {
  return workspaceName ? `${base} · ${workspaceName}` : base;
}

function formatDurationShort(ms: number, zh: boolean): string {
  const sec = Math.max(1, Math.round(ms / 1000));
  if (sec < 60) return zh ? `${sec} 秒` : `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  if (min < 60) return rem > 0 ? (zh ? `${min} 分 ${rem} 秒` : `${min}m ${rem}s`) : (zh ? `${min} 分钟` : `${min}m`);
  const hr = Math.floor(min / 60);
  const m = min % 60;
  return zh ? `${hr} 小时 ${m} 分` : `${hr}h ${m}m`;
}

/** 等待确认：同一会话的同一 lease 只打扰一次，支持多会话并发互不覆盖。 */
export function notifyAskConfirmation(
  interactionId: string,
  leaseGeneration: number,
  promptTitle: string,
  context: Partial<NoticeSessionContext> = {},
): void {
  const zh = context.zh ?? isZh();
  const key = askNoticeKey(interactionId, leaseGeneration, context.sessionId);
  const head = titleWithProject(zh ? "等待确认" : "Confirmation required", context.workspaceName);
  const body = context.sessionTitle
    ? (zh ? `「${context.sessionTitle}」：${promptTitle}` : `“${context.sessionTitle}”: ${promptTitle}`)
    : promptTitle;
  desktopNotice("ask", head, body, {
    dedupeKey: key,
    urgency: "critical",
    ...(context.workspaceName ? { workspaceName: context.workspaceName } : {}),
    ...(context.sessionTitle ? { sessionTitle: context.sessionTitle } : {}),
    ...(context.activeSession === undefined ? {} : { activeSession: context.activeSession }),
    target: {
      ...(context.targetId === undefined ? {} : { targetId: context.targetId }),
      ...(context.workspaceId ? { workspaceId: context.workspaceId } : {}),
      ...(context.sessionId ? { sessionId: context.sessionId } : {}),
      route: "workbench",
      focusKind: "interaction",
      itemKey: interactionId,
    },
  });
}

export function clearAskConfirmationNotice(interactionId: string, leaseGeneration: number, sessionId?: string): void {
  activeDedupeKeys.delete(askNoticeKey(interactionId, leaseGeneration, sessionId));
  if (sessionId !== undefined) activeDedupeKeys.delete(askNoticeKey(interactionId, leaseGeneration));
}

export function notifyPlanReview(context: NoticeSessionContext, planKey: string): void {
  const { zh, workspaceName, sessionTitle, workspaceId, sessionId, targetId, activeSession } = context;
  const head = titleWithProject(zh ? "待评审计划" : "Plan ready for review", workspaceName);
  const body = sessionTitle
    ? (zh ? `「${sessionTitle}」已生成计划，等待评审确认` : `“${sessionTitle}” has a plan waiting for your review`)
    : (zh ? "会话已生成计划，等待评审确认" : "A plan is ready for your review");
  desktopNotice("ask", head, body, {
    dedupeKey: `plan:${sessionId ?? ""}:${planKey}`,
    urgency: "critical",
    ...(workspaceName ? { workspaceName } : {}),
    ...(sessionTitle ? { sessionTitle } : {}),
    ...(activeSession === undefined ? {} : { activeSession }),
    target: {
      ...(targetId === undefined ? {} : { targetId }),
      ...(workspaceId ? { workspaceId } : {}),
      ...(sessionId ? { sessionId } : {}),
      route: "workbench",
      focusKind: "plan",
    },
  });
}

export function notifyTaskCompleted(context: NoticeSessionContext, durationMs?: number): void {
  const { zh, workspaceName, sessionTitle, workspaceId, sessionId, targetId, activeSession } = context;
  const head = titleWithProject(zh ? "任务已完成" : "Task completed", workspaceName);
  const dur = durationMs !== undefined && durationMs >= 5_000
    ? (zh ? `（耗时 ${formatDurationShort(durationMs, true)}）` : ` (${formatDurationShort(durationMs, false)})`)
    : "";
  const body = sessionTitle
    ? (zh ? `「${sessionTitle}」已完成当前回合${dur}` : `“${sessionTitle}” finished its turn${dur}`)
    : (zh ? `会话任务已完成${dur}` : `Session task finished${dur}`);
  desktopNotice("task", head, body, {
    cooldownKey: sessionId ? `done:${sessionId}` : undefined,
    ...(workspaceName ? { workspaceName } : {}),
    ...(sessionTitle ? { sessionTitle } : {}),
    ...(activeSession === undefined ? {} : { activeSession }),
    target: {
      ...(targetId === undefined ? {} : { targetId }),
      ...(workspaceId ? { workspaceId } : {}),
      ...(sessionId ? { sessionId } : {}),
      route: "workbench",
    },
  });
}

export function notifyTurnError(context: NoticeSessionContext, reason?: string): void {
  const { zh, workspaceName, sessionTitle, workspaceId, sessionId, targetId, activeSession } = context;
  const head = titleWithProject(zh ? "执行出错" : "Execution failed", workspaceName);
  const body = sessionTitle
    ? reason
      ? (zh ? `「${sessionTitle}」：${reason}` : `“${sessionTitle}”: ${reason}`)
      : (zh ? `「${sessionTitle}」在当前回合异常终止` : `“${sessionTitle}” stopped with an error`)
    : reason || (zh ? "会话在当前回合异常终止" : "A session stopped with an error");
  desktopNotice("error", head, body, {
    cooldownKey: sessionId ? `err:${sessionId}` : undefined,
    urgency: "critical",
    ...(workspaceName ? { workspaceName } : {}),
    ...(sessionTitle ? { sessionTitle } : {}),
    ...(activeSession === undefined ? {} : { activeSession }),
    target: {
      ...(targetId === undefined ? {} : { targetId }),
      ...(workspaceId ? { workspaceId } : {}),
      ...(sessionId ? { sessionId } : {}),
      route: "workbench",
    },
  });
}

export function notifyLongRunningTask(context: NoticeSessionContext, minutes: number): void {
  const { zh, workspaceName, sessionTitle, workspaceId, sessionId, targetId, activeSession } = context;
  const head = titleWithProject(zh ? "任务仍在运行" : "Task still running", workspaceName);
  const body = sessionTitle
    ? (zh ? `「${sessionTitle}」已连续运行超过 ${minutes} 分钟` : `“${sessionTitle}” has been running for over ${minutes} minutes`)
    : (zh ? `当前任务已连续运行超过 ${minutes} 分钟` : `The current task has been running for over ${minutes} minutes`);
  desktopNotice("longTask", head, body, {
    ...(workspaceName ? { workspaceName } : {}),
    ...(sessionTitle ? { sessionTitle } : {}),
    ...(activeSession === undefined ? {} : { activeSession }),
    target: {
      ...(targetId === undefined ? {} : { targetId }),
      ...(workspaceId ? { workspaceId } : {}),
      ...(sessionId ? { sessionId } : {}),
      route: "workbench",
    },
  });
}

export function notifyBackgroundTaskEvent(
  context: NoticeSessionContext,
  task: { readonly key: string; readonly label: string; readonly kind: "job" | "service"; readonly failed: boolean; readonly exitCode?: number },
): void {
  const { zh, workspaceName, sessionTitle, workspaceId, sessionId, targetId, activeSession } = context;
  const isService = task.kind === "service";
  if (isService && task.failed && activityHub.isServiceDismissed(context, task.key)) return;
  const head = titleWithProject(
    task.failed
      ? (isService ? (zh ? "后台服务异常" : "Background service failed") : (zh ? "后台任务失败" : "Background job failed"))
      : (zh ? "后台任务已完成" : "Background task completed"),
    workspaceName,
  );
  const exitNote = task.failed && task.exitCode !== undefined
    ? (zh ? `（退出码 ${task.exitCode}）` : ` (exit code ${task.exitCode})`)
    : "";
  const body = task.failed
    ? (isService
        ? (zh ? `服务 ${task.label} 异常退出${exitNote}` : `Service ${task.label} exited unexpectedly${exitNote}`)
        : (zh ? `任务 ${task.label} 执行失败${exitNote}` : `Job ${task.label} failed${exitNote}`))
    : (zh ? `任务 ${task.label} 已完成` : `Task ${task.label} completed`);
  desktopNotice("backgroundTask", head, body, {
    dedupeKey: `bgtask:${sessionId ?? ""}:${task.key}:${task.failed ? "fail" : "done"}`,
    ...(task.failed ? { urgency: "critical" as const } : {}),
    ...(workspaceName ? { workspaceName } : {}),
    ...(sessionTitle ? { sessionTitle } : {}),
    ...(activeSession === undefined ? {} : { activeSession }),
    target: {
      ...(targetId === undefined ? {} : { targetId }),
      ...(workspaceId ? { workspaceId } : {}),
      ...(sessionId ? { sessionId } : {}),
      route: "workbench",
      panel: "jobs",
      focusKind: "background-task",
      itemKey: task.key,
    },
  });
}

/** Explicit test trigger from Settings so users can verify OS notification permissions & Focus Assist. */
export async function sendTestDesktopNotification(zh: boolean): Promise<boolean> {
  const title = zh ? "OMP Studio 测试通知" : "OMP Studio Test Notification";
  const body = zh
    ? "系统通知与任务栏提示链路工作正常。点击通知可唤起并聚焦主窗口。"
    : "System notifications and taskbar alerts are working. Clicking a notification brings OMP Studio to the front.";
  activityHub.pushNotification({
    kind: "system",
    title,
    body,
    read: true,
  });
  try {
    const result = await globalThis.ompStudioChrome?.notify?.({
      title,
      body,
      kind: "system",
      silent: !getAppSettings().notifySound,
      force: true,
    });
    return result !== false;
  } catch {
    return false;
  }
}

export function __resetAskConfirmationNoticeForTests(): void {
  activeDedupeKeys.clear();
  activeCooldownKeys.clear();
}
