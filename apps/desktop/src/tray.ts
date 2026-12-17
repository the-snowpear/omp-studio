/**
 * 系统托盘（close-to-tray + 实时后台任务状态与快捷菜单，Main-only；preload 不得 import）。
 *
 * Electron-free：Main 注入 `Tray` / `Menu` / `nativeImage`（生产为真实
 * Electron，测试为假实现），因此本模块可被无头单测直接覆盖。
 *
 * 行为：
 * - Tooltip 随后台运行 / 等待确认 / 出错状态动态更新；
 * - 右键菜单展示当前运行与等待处理的会话摘要（最多 5 条，点击直达对应会话）、
 *   「打开」「新建对话」「免打扰」「退出」；
 * - macOS 菜单栏在有待处理项时用极简数字 `setTitle`，空闲时清空；
 * - 首次隐藏到托盘优先走统一系统通知回调 `onFirstHideNotify`（兼容旧 `displayBalloon` 回退），
 *   并沿用 `%APPDATA%\omp-studio\tray-hint-shown` 标记文件保证老用户不重复打扰。
 */

import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import {
  DEFAULT_DESKTOP_SHELL_PREFS,
  EMPTY_ATTENTION_SNAPSHOT,
  type DesktopAttentionSession,
  type DesktopAttentionSnapshot,
  reminderTone,
  type DesktopShellPrefs,
} from "./chrome-notify-shared.js";
import type { DesktopTray } from "./types.js";

export const TRAY_HINT_FILE_NAME = "tray-hint-shown";

export type TrayStatusTone = "idle" | "completed" | "waiting" | "error";

export interface TrayStrings {
  readonly tooltip: string;
  readonly open: string;
  readonly quit: string;
}

export interface QuitBusyStrings {
  readonly title: string;
  readonly message: string;
  readonly cancel: string;
  readonly quit: string;
}

export interface BalloonStrings {
  readonly title: string;
  readonly content: string;
}

/** Structural stand-in for Electron `NativeImage`. */
export interface NativeImageLike {
  isEmpty(): boolean;
}

/** Structural stand-in for Electron `Menu` (opaque handle). */
export type MenuLike = object;

/** One context-menu entry; mirrors the subset of Electron's MenuItem. */
export interface MenuItemTemplate {
  readonly label?: string;
  readonly type?: "normal" | "separator" | "checkbox";
  readonly enabled?: boolean;
  readonly checked?: boolean;
  readonly click?: () => void;
}

/** Structural stand-in for Electron `Tray`. */
export interface TrayLike {
  setToolTip(toolTip: string): void;
  setContextMenu(menu: MenuLike): void;
  setTitle?(title: string): void;
  setImage?(image: NativeImageLike): void;
  on(event: "click", listener: () => void): void;
  displayBalloon(options: { icon?: NativeImageLike; title: string; content: string }): void;
  isDestroyed(): boolean;
  destroy(): void;
}

/** The Electron surface Main injects; fakes substitute it in headless tests. */
export interface TrayElectronSurface {
  /** Wraps `nativeImage.createFromPath`. */
  createImageFromPath(iconPath: string): NativeImageLike;
  /** Wraps `Menu.buildFromTemplate` for the tray context menu. */
  buildMenu(template: readonly MenuItemTemplate[]): MenuLike;
  /** Wraps `new Tray(image)`. */
  createTrayFromImage(image: NativeImageLike): TrayLike;
}

const isZh = (locale: string): boolean => locale.toLowerCase().startsWith("zh");

/** macOS opens the menu on click instead of firing `click`, so the first item names the app. */
export function trayStrings(locale: string, platform: NodeJS.Platform = process.platform): TrayStrings {
  if (platform === "darwin") {
    return isZh(locale)
      ? { tooltip: "OMP Studio", open: "打开 OMP Studio", quit: "退出 OMP Studio" }
      : { tooltip: "OMP Studio", open: "Open OMP Studio", quit: "Quit OMP Studio" };
  }
  return isZh(locale)
    ? { tooltip: "OMP Studio", open: "打开页面", quit: "退出" }
    : { tooltip: "OMP Studio", open: "Open", quit: "Quit" };
}

export function trayStatusTone(attention: DesktopAttentionSnapshot): TrayStatusTone {
  return reminderTone(attention);
}

export function formatTrayTooltip(locale: string, attention: DesktopAttentionSnapshot): string {
  const zh = isZh(locale);
  const waiting = attention.waitingCount;
  const running = attention.runningCount;
  const parts: string[] = [];
  if (attention.unreadSessions) parts.push(zh ? `${attention.unreadSessions} 个对话有新提醒` : `Unread conversations: ${attention.unreadSessions}`);
  if (waiting > 0) parts.push(zh ? `${waiting} 项待处理` : `${waiting} waiting`);
  if (attention.errorCount > 0) parts.push(zh ? `${attention.errorCount} 项出错` : `${attention.errorCount} error`);
  if (running > 0) parts.push(zh ? `${running} 项运行中` : `${running} running`);
  return parts.length === 0 ? "OMP Studio" : `OMP Studio · ${parts.join(" · ")}`;
}

function sessionPhaseTag(session: DesktopAttentionSession, zh: boolean): string {
  if (session.phase === "waiting") {
    if (session.waitKind === "approval") return zh ? "[待审批]" : "[Approval]";
    if (session.waitKind === "plan") return zh ? "[待评审]" : "[Plan]";
    if (session.waitKind === "pty") return zh ? "[终端等待]" : "[Console]";
    return zh ? "[待回答]" : "[Ask]";
  }
  if (session.phase === "completed") return zh ? "[已完成]" : "[Completed]";
  if (session.phase === "error") return zh ? "[出错]" : "[Error]";
  if (session.phase === "compacting") return zh ? "[压缩中]" : "[Compacting]";
  return zh ? "[运行中]" : "[Running]";
}

function truncateLabel(value: string, maxLen: number): string {
  return value.length <= maxLen ? value : `${value.slice(0, maxLen - 1)}…`;
}

function formatTraySessionLabel(session: DesktopAttentionSession, zh: boolean): string {
  const tag = sessionPhaseTag(session, zh);
  const title = truncateLabel(session.title, 30);
  const project = session.workspaceName ? ` — ${truncateLabel(session.workspaceName, 18)}` : "";
  return `${tag} ${title}${project}`;
}

export function scheduledPromptsPauseWarning(locale: string, count: number): string {
  return isZh(locale)
    ? `仍有 ${count} 条定时提示词。关闭会暂停定时发送；恢复会话时，过期的提示词会立即发送。`
    : `${count} scheduled prompt(s) remain. Closing pauses scheduled delivery; overdue prompts send immediately when the session resumes.`;
}

export function quitBusyDialogStrings(locale: string, context = { busy: true, scheduledPromptsCount: 0 }): QuitBusyStrings {
  const warning = context.scheduledPromptsCount > 0 ? scheduledPromptsPauseWarning(locale, context.scheduledPromptsCount) : "";
  if (warning) return {
    title: isZh(locale) ? "退出 OMP Studio" : "Quit OMP Studio",
    message: [context.busy ? isZh(locale) ? "任务仍在运行，退出将中止输出并关闭 Host。" : "Tasks are still running. Quitting aborts output and shuts down the Host." : "", warning].filter(Boolean).join("\n\n"),
    cancel: isZh(locale) ? "取消" : "Cancel", quit: isZh(locale) ? "退出" : "Quit",
  };
  return isZh(locale)
    ? {
      title: "退出 OMP Studio",
      message: "当前会话正在流式输出，退出将中止输出并关闭 Host。确定要退出吗？",
      cancel: "取消",
      quit: "退出",
    }
    : {
      title: "Quit OMP Studio",
      message: "A session is still streaming. Quitting will abort the output and shut down the Host. Quit anyway?",
      cancel: "Cancel",
      quit: "Quit",
    };
}

export function firstHideBalloonStrings(locale: string): BalloonStrings {
  return isZh(locale)
    ? {
      title: "OMP Studio 仍在运行",
      content: "已最小化到系统托盘，后台任务将继续；点击托盘图标可重新打开窗口。",
    }
    : {
      title: "OMP Studio is still running",
      content: "Minimized to the tray; background tasks keep running. Click the tray icon to reopen the window.",
    };
}

/** 基础菜单模板构造，供单测与轻量场景复用。 */
export function trayMenuTemplate(
  strings: TrayStrings,
  actions: { open(): void; quit(): void },
): Array<{ label: string; click(): void } | { type: "separator" }> {
  return [
    { label: strings.open, click: actions.open },
    { type: "separator" as const },
    { label: strings.quit, click: actions.quit },
  ];
}

const MAX_TRAY_SESSIONS = 5;

function sessionPriority(session: DesktopAttentionSession): number {
  if (session.phase === "waiting") return 0;
  if (session.phase === "error") return 1;
  return session.phase === "completed" ? 2 : 3;
}

function topTraySessions(sessions: readonly DesktopAttentionSession[]): DesktopAttentionSession[] {
  return [...sessions]
    .sort((a, b) => sessionPriority(a) - sessionPriority(b))
    .slice(0, MAX_TRAY_SESSIONS);
}

/** 动态托盘菜单模板：按需附加实时后台会话摘要、新建对话与免打扰开关。 */
export function buildDynamicTrayMenuTemplate(options: {
  readonly locale: string;
  readonly platform: NodeJS.Platform;
  readonly attention: DesktopAttentionSnapshot;
  readonly prefs: DesktopShellPrefs;
  readonly enhanced: boolean;
  readonly open: () => void;
  readonly quit: () => void;
  readonly newChat?: () => void;
  readonly openSession?: (session: DesktopAttentionSession) => void;
  readonly toggleDnd?: (enabled: boolean) => void;
}): MenuItemTemplate[] {
  const strings = trayStrings(options.locale, options.platform);
  if (!options.enhanced) {
    return trayMenuTemplate(strings, { open: options.open, quit: options.quit });
  }

  const zh = isZh(options.locale);
  const { attention, prefs } = options;
  const items: MenuItemTemplate[] = [];

  const waiting = attention.waitingCount;
  const running = attention.runningCount;
  const summaryParts: string[] = [];
  if (attention.unreadSessions) summaryParts.push(zh ? `未读对话 ${attention.unreadSessions}` : `Unread chats ${attention.unreadSessions}`);
  if (waiting > 0) summaryParts.push(zh ? `待处理 ${waiting}` : `Waiting ${waiting}`);
  if (attention.errorCount > 0) summaryParts.push(zh ? `出错 ${attention.errorCount}` : `Errors ${attention.errorCount}`);
  if (running > 0) summaryParts.push(zh ? `运行中 ${running}` : `Running ${running}`);
  const summaryLabel = summaryParts.length > 0
    ? summaryParts.join(" · ")
    : zh ? "所有会话空闲" : "All sessions idle";

  items.push({ label: summaryLabel, enabled: false });

  if (prefs.trayShowSessions && attention.sessions.length > 0 && options.openSession) {
    for (const session of topTraySessions(attention.sessions)) {
      items.push({
        label: formatTraySessionLabel(session, zh),
        click: () => options.openSession?.(session),
      });
    }
  }

  items.push({ type: "separator" });
  items.push({ label: strings.open, click: options.open });
  if (options.newChat) {
    items.push({ label: zh ? "新建对话" : "New conversation", click: options.newChat });
  }
  if (options.toggleDnd) {
    items.push({
      label: zh ? "免打扰" : "Do Not Disturb",
      type: "checkbox",
      checked: prefs.notifyDoNotDisturb,
      click: () => options.toggleDnd?.(!prefs.notifyDoNotDisturb),
    });
  }
  items.push({ type: "separator" });
  items.push({ label: strings.quit, click: options.quit });
  return items;
}

/** 原生退出确认框的选项；取消为默认按钮，退出必须显式点击。 */
export function quitBusyMessageBoxOptions(strings: QuitBusyStrings): {
  type: "warning";
  title: string;
  message: string;
  buttons: [string, string];
  defaultId: 0;
  cancelId: 0;
  noLink: true;
} {
  return {
    type: "warning",
    title: strings.title,
    message: strings.message,
    buttons: [strings.cancel, strings.quit],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
}

/** 气泡提示是否已经展示过（标记文件存在即视为展示过）。 */
export function trayHintShown(persistRoot: string): boolean {
  return existsSync(path.join(persistRoot, TRAY_HINT_FILE_NAME));
}

/** 标记气泡已展示；失败静默（下个进程还有机会再提示一次）。 */
export async function markTrayHintShown(persistRoot: string): Promise<void> {
  await fs.mkdir(persistRoot, { recursive: true });
  await fs.writeFile(path.join(persistRoot, TRAY_HINT_FILE_NAME), new Date().toISOString(), "utf8");
}

/**
 * 创建托盘；图标不可用时返回 undefined，调用方保持「关窗即退出」的
 * 原行为，绝不留下无窗无托盘的僵尸进程。
 */
export function createAppTray(options: {
  readonly electron: TrayElectronSurface;
  /** `resolveAppIconPath` 的结果；win32 优先 .ico。 */
  readonly iconPath: string | undefined;
  /** 气泡标记所在目录（`%APPDATA%\omp-studio`）。 */
  readonly persistRoot: string;
  /** `app.getLocale()`；zh* 用中文文案，其余用英文。 */
  readonly locale: string;
  /** 默认 `process.platform`；仅影响气泡与 macOS 标题。 */
  readonly platform?: NodeJS.Platform;
  readonly initialPrefs?: DesktopShellPrefs;
  readonly onOpen: () => void;
  readonly onQuit: () => void;
  readonly onNewChat?: () => void;
  readonly onOpenSession?: (session: DesktopAttentionSession) => void;
  readonly onToggleDnd?: (enabled: boolean) => void;
  /** Optional modern OS notification handler replacing legacy `displayBalloon`. */
  readonly onFirstHideNotify?: (copy: BalloonStrings) => void;
  /** Optional status icon provider (e.g. composited status dot) for non-macOS trays. */
  readonly iconForTone?: (tone: TrayStatusTone, baseIcon: NativeImageLike) => NativeImageLike;
}): DesktopTray | undefined {
  if (options.iconPath === undefined) return undefined;
  const icon = options.electron.createImageFromPath(options.iconPath);
  if (icon.isEmpty()) return undefined;
  const platform = options.platform ?? process.platform;
  const enhanced = Boolean(options.onNewChat || options.onOpenSession || options.onToggleDnd);

  let activeLocale = options.locale;
  let activeAttention: DesktopAttentionSnapshot = EMPTY_ATTENTION_SNAPSHOT;
  let activePrefs: DesktopShellPrefs = options.initialPrefs ?? DEFAULT_DESKTOP_SHELL_PREFS;
  let lastRenderFingerprint = "";
  let lastTone: TrayStatusTone = "idle";

  const tray = options.electron.createTrayFromImage(icon);

  const render = (force = false): void => {
    if (tray.isDestroyed()) return;
    const tooltip = formatTrayTooltip(activeLocale, activeAttention);
    const tone = activePrefs.taskbarBadges ? trayStatusTone(activeAttention) : "idle";
    const count = activePrefs.taskbarBadges ? activeAttention.unreadSessions : 0;
    const macTitle = platform === "darwin" && count ? (count > 99 ? "99+" : String(count)) : "";
    const fingerprint = JSON.stringify({
      activeLocale,
      tooltip,
      tone,
      macTitle,
      dnd: activePrefs.notifyDoNotDisturb,
      showSessions: activePrefs.trayShowSessions,
      sessions: activePrefs.trayShowSessions
        ? topTraySessions(activeAttention.sessions).map((s) => `${s.targetId}:${s.sessionId}:${s.phase}:${s.waitKind ?? ""}:${s.title}:${s.workspaceName ?? ""}`)
        : [],
      counts: [activeAttention.runningCount, activeAttention.waitingCount, activeAttention.errorCount],
    });
    if (!force && fingerprint === lastRenderFingerprint) return;
    lastRenderFingerprint = fingerprint;

    tray.setToolTip(tooltip);
    if (platform === "darwin") {
      tray.setTitle?.(macTitle);
    } else if (options.iconForTone && tone !== lastTone) {
      const nextImage = options.iconForTone(tone, icon);
      if (!nextImage.isEmpty()) tray.setImage?.(nextImage);
    }
    lastTone = tone;

    tray.setContextMenu(options.electron.buildMenu(buildDynamicTrayMenuTemplate({
      locale: activeLocale,
      platform,
      attention: activeAttention,
      prefs: activePrefs,
      enhanced,
      open: options.onOpen,
      quit: options.onQuit,
      ...(options.onNewChat ? { newChat: options.onNewChat } : {}),
      ...(options.onOpenSession ? { openSession: options.onOpenSession } : {}),
      ...(options.onToggleDnd ? { toggleDnd: options.onToggleDnd } : {}),
    })));
  };

  render(true);
  tray.on("click", () => options.onOpen());

  // In-process latch: the marker write is async, so without it a second
  // hide within the same tick would notify twice. The file covers the
  // cross-run "only once ever" semantics.
  let hintPending = !trayHintShown(options.persistRoot);

  return {
    setLocale(nextLocale: string) {
      activeLocale = nextLocale;
      render();
    },
    setAttention(nextAttention: DesktopAttentionSnapshot) {
      activeAttention = nextAttention;
      render();
    },
    setPrefs(nextPrefs: DesktopShellPrefs) {
      activePrefs = nextPrefs;
      render();
    },
    notifyHiddenToTray() {
      if (!hintPending || tray.isDestroyed()) return;
      if (options.onFirstHideNotify) {
        if (platform === "darwin") return;
        hintPending = false;
        const copy = firstHideBalloonStrings(activeLocale);
        options.onFirstHideNotify(copy);
        void markTrayHintShown(options.persistRoot).catch(() => undefined);
        return;
      }
      // Legacy fallback: displayBalloon 仅 Windows 提供；其他平台静默跳过。
      if (platform !== "win32") return;
      hintPending = false;
      const balloon = firstHideBalloonStrings(activeLocale);
      tray.displayBalloon({ icon, title: balloon.title, content: balloon.content });
      void markTrayHintShown(options.persistRoot).catch(() => undefined);
    },
    dispose() {
      if (!tray.isDestroyed()) tray.destroy();
    },
  };
}
