/**
 * App 级设置持久化层（Phase 1 设置页 IA 重构）。
 *
 * 只覆盖渲染层 / 桌面壳自己消费的行为（主题、密度、布局记忆、启动行为、
 * 对话显示开关、通知偏好）。Runtime 级设置（审批、compact、memory、edit
 * mode 等）不在本层——它们等 settings contract 接入后走 Host 读模型。
 *
 * 存储介质是 localStorage（App 级偏好，无 Host 语义）；所有读写都容错，
 * 阻塞存储时静默退回默认值。多订阅者通过 useSyncExternalStore 保持同步。
 */

import { useCallback, useSyncExternalStore } from "react";
import { LIGHT_LEVELS, type LightLevel } from "../lux/lightLevel";
import { clearArchiveConfirmationSuppression } from "./archiveConfirmation";

export type AppLanguage = "system" | "zh" | "en";
export type AppTheme = "light" | "dark";
export type InfoDensity = "compact" | "standard" | "cozy";
export type AgentRosterDensity = "standard" | "minimal";
export type ToolActivityDetail = "full" | "concise" | "hidden";
export type CompletionRetention = "untilViewed" | "10m";
export type StartupPage = "home" | "workbench" | "last";
export type StreamingCadenceHz = 30 | 60 | 90 | 120;
export type ConversationWidthMode = "standard" | "wide" | "full" | "custom";
export type CloseWindowBehavior = "tray" | "quit";
export type NotifyPolicy = "smart" | "unfocused" | "always";
export type LongTaskThresholdMinutes = 3 | 5 | 10 | 15;
/** Explorer 文件图标着色：`cat` 按类型着色，`tri` 全灰阶只留敏感文件警示。 */
export type FileTypePalette = "cat" | "tri";
export type TerminalRightClickBehavior = "menu" | "copyPaste";
export type WebControlPosition = { readonly x: number; readonly y: number };

export const CONVERSATION_WIDTH_MODES: readonly ConversationWidthMode[] = ["standard", "wide", "full", "custom"];
export const CONVERSATION_WIDTH_LIMITS = { min: 640, max: 1440, step: 32 } as const;
export const CONVERSATION_WIDTH_KEYS = ["conversationWidthMode", "conversationCustomWidth"] as const;

export interface AppSettings {
  readonly language: AppLanguage;
  readonly theme: AppTheme;
  readonly density: InfoDensity;
  readonly agentRosterDensity: AgentRosterDensity;
  /** 文件图标着色；`tri` 走三通道灰阶，写 `data-palette="tri"`。 */
  readonly fileTypePalette: FileTypePalette;
  /** 光效档位；写 `data-light`（styles/light.css）。性能分级 L2 起仍会去掉光效。 */
  readonly light: LightLevel;
  readonly conversationWidthMode: ConversationWidthMode;
  /** 自定义阅读列最大宽度；切换预设时保留。 */
  readonly conversationCustomWidth: number;
  readonly uiFontFamily: string;
  readonly uiFontSize: number;
  readonly terminalFontFamily: string;
  readonly terminalFontSize: number;
  readonly terminalRightClickBehavior: TerminalRightClickBehavior;
  readonly terminalTmuxCloseAction: "ask" | "hide" | "kill";
  readonly outputFontFamily: string;
  readonly outputFontSize: number;
  /** 关闭后助手消息不带流式光标（显示层行为）。运行状态仍在对话底部。 */
  readonly streaming: boolean;
  /** 流式快照发布上限；实际频率仍受浏览器/显示器 RAF 限制。 */
  readonly streamingCadenceHz: StreamingCadenceHz;
  readonly toolActivity: ToolActivityDetail;
  readonly completionRetention: CompletionRetention;
  readonly confirmBeforeArchive: boolean;
  readonly restoreLastProject: boolean;
  readonly restoreLastSession: boolean;
  readonly startupPage: StartupPage;
  readonly rememberLayout: boolean;
  readonly perProjectLayout: boolean;
  readonly closeWindowBehavior: CloseWindowBehavior;
  readonly taskbarBadges: boolean;
  readonly taskbarProgress: boolean;
  readonly taskbarFlash: boolean;
  readonly trayShowSessions: boolean;
  readonly notifyDoNotDisturb: boolean;
  readonly notifyPolicy: NotifyPolicy;
  readonly notifySound: boolean;
  readonly notifyTaskDone: boolean;
  readonly notifyErrors: boolean;
  readonly notifyConfirmations: boolean;
  readonly notifyPtyWait: boolean;
  readonly notifyBackgroundTasks: boolean;
  readonly notifyDownloads: boolean;
  readonly notifyLongTasks: boolean;
  readonly notifyLongTaskMinutes: LongTaskThresholdMinutes;
  readonly webAccessVisible: boolean;
  /** null = 底部停靠；浮动位置是当前设备的视口坐标。 */
  readonly webAccessPosition: WebControlPosition | null;
  readonly dictationDeviceId: string;
  readonly dictationToggleShortcut: string;
  readonly showThinkingSummary: boolean;
  readonly showToolIntent: boolean;
}

export type ConversationWidthPreferences = Pick<AppSettings, typeof CONVERSATION_WIDTH_KEYS[number]>;

export const DEFAULT_APP_SETTINGS: AppSettings = {
  language: "system",
  theme: "light",
  density: "standard",
  agentRosterDensity: "standard",
  fileTypePalette: "cat",
  light: "standard",
  conversationWidthMode: "standard",
  conversationCustomWidth: 1024,
  uiFontFamily: "",
  uiFontSize: 14,
  terminalFontFamily: "",
  terminalFontSize: 12,
  terminalRightClickBehavior: "menu",
  terminalTmuxCloseAction: "ask",
  outputFontFamily: "",
  outputFontSize: 14,
  streaming: true,
  streamingCadenceHz: 60,
  toolActivity: "concise",
  completionRetention: "untilViewed",
  confirmBeforeArchive: true,
  restoreLastProject: true,
  restoreLastSession: true,
  startupPage: "workbench",
  rememberLayout: true,
  perProjectLayout: false,
  closeWindowBehavior: "tray",
  taskbarBadges: true,
  taskbarProgress: false,
  taskbarFlash: true,
  trayShowSessions: true,
  notifyDoNotDisturb: false,
  notifyPolicy: "smart",
  notifySound: true,
  notifyTaskDone: true,
  notifyErrors: true,
  notifyConfirmations: true,
  notifyPtyWait: true,
  notifyBackgroundTasks: true,
  notifyDownloads: true,
  notifyLongTasks: false,
  notifyLongTaskMinutes: 5,
  webAccessVisible: false,
  webAccessPosition: null,
  dictationDeviceId: "",
  dictationToggleShortcut: "",
  showThinkingSummary: true,
  showToolIntent: true,
};

const APP_SETTINGS_STORAGE_KEY = "omp.appSettings";

const LANGUAGES: ReadonlyArray<AppLanguage> = ["system", "zh", "en"];
const THEMES: ReadonlyArray<AppTheme> = ["light", "dark"];
const DENSITIES: ReadonlyArray<InfoDensity> = ["compact", "standard", "cozy"];
const FILE_TYPE_PALETTES: ReadonlyArray<FileTypePalette> = ["cat", "tri"];
const TOOL_ACTIVITY: ReadonlyArray<ToolActivityDetail> = ["full", "concise", "hidden"];
const STARTUP_PAGES: ReadonlyArray<StartupPage> = ["home", "workbench", "last"];
const STREAMING_CADENCE_HZ: ReadonlyArray<StreamingCadenceHz> = [30, 60, 90, 120];
const CLOSE_WINDOW_BEHAVIORS: ReadonlyArray<CloseWindowBehavior> = ["tray", "quit"];
const NOTIFY_POLICIES: ReadonlyArray<NotifyPolicy> = ["smart", "unfocused", "always"];
export const LONG_TASK_MINUTES: ReadonlyArray<LongTaskThresholdMinutes> = [3, 5, 10, 15];

function pick<T extends string>(value: unknown, allowed: ReadonlyArray<T>): T | undefined {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : undefined;
}

function pickBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function pickNumber<T extends number>(value: unknown, allowed: ReadonlyArray<T>): T | undefined {
  return typeof value === "number" && (allowed as readonly number[]).includes(value) ? value as T : undefined;
}

function fontSize(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

function webControlPosition(value: unknown): WebControlPosition | null {
  if (!value || typeof value !== "object") return null;
  const { x, y } = value as Partial<WebControlPosition>;
  return typeof x === "number" && Number.isFinite(x) && typeof y === "number" && Number.isFinite(y) ? { x, y } : null;
}

export function normalizeConversationCustomWidth(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_APP_SETTINGS.conversationCustomWidth;
  const { min, max, step } = CONVERSATION_WIDTH_LIMITS;
  const clamped = Math.min(max, Math.max(min, value));
  return min + Math.round((clamped - min) / step) * step;
}

function parseStoredSettings(raw: string | null): AppSettings {
  if (!raw) return DEFAULT_APP_SETTINGS;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    return {
      language: pick(value.language, LANGUAGES) ?? DEFAULT_APP_SETTINGS.language,
      theme: pick(value.theme, THEMES) ?? DEFAULT_APP_SETTINGS.theme,
      density: pick(value.density, DENSITIES) ?? DEFAULT_APP_SETTINGS.density,
      agentRosterDensity: pick(value.agentRosterDensity, ["standard", "minimal"] as const) ?? DEFAULT_APP_SETTINGS.agentRosterDensity,
      fileTypePalette: pick(value.fileTypePalette, FILE_TYPE_PALETTES) ?? DEFAULT_APP_SETTINGS.fileTypePalette,
      light: pick(value.light, LIGHT_LEVELS) ?? DEFAULT_APP_SETTINGS.light,
      conversationWidthMode: pick(value.conversationWidthMode, CONVERSATION_WIDTH_MODES) ?? DEFAULT_APP_SETTINGS.conversationWidthMode,
      conversationCustomWidth: normalizeConversationCustomWidth(value.conversationCustomWidth),
      uiFontFamily: typeof value.uiFontFamily === "string" ? value.uiFontFamily : "",
      uiFontSize: fontSize(value.uiFontSize, 12, 20, 14),
      terminalFontFamily: typeof value.terminalFontFamily === "string" ? value.terminalFontFamily : "",
      terminalFontSize: fontSize(value.terminalFontSize, 8, 32, 12),
      terminalRightClickBehavior: pick(value.terminalRightClickBehavior, ["menu", "copyPaste"] as const) ?? DEFAULT_APP_SETTINGS.terminalRightClickBehavior,
      terminalTmuxCloseAction: pick(value.terminalTmuxCloseAction, ["ask", "hide", "kill"] as const) ?? "ask",
      outputFontFamily: typeof value.outputFontFamily === "string" ? value.outputFontFamily : "",
      outputFontSize: fontSize(value.outputFontSize, 8, 32, 14),
      streaming: pickBoolean(value.streaming) ?? DEFAULT_APP_SETTINGS.streaming,
      streamingCadenceHz: pickNumber(value.streamingCadenceHz, STREAMING_CADENCE_HZ) ?? DEFAULT_APP_SETTINGS.streamingCadenceHz,
      toolActivity: pick(value.toolActivity, TOOL_ACTIVITY) ?? DEFAULT_APP_SETTINGS.toolActivity,
      completionRetention: pick(value.completionRetention, ["untilViewed", "10m"] as const) ?? DEFAULT_APP_SETTINGS.completionRetention,
      confirmBeforeArchive: pickBoolean(value.confirmBeforeArchive) ?? DEFAULT_APP_SETTINGS.confirmBeforeArchive,
      restoreLastProject: pickBoolean(value.restoreLastProject) ?? DEFAULT_APP_SETTINGS.restoreLastProject,
      restoreLastSession: pickBoolean(value.restoreLastSession) ?? DEFAULT_APP_SETTINGS.restoreLastSession,
      startupPage: pick(value.startupPage, STARTUP_PAGES) ?? DEFAULT_APP_SETTINGS.startupPage,
      rememberLayout: pickBoolean(value.rememberLayout) ?? DEFAULT_APP_SETTINGS.rememberLayout,
      perProjectLayout: pickBoolean(value.perProjectLayout) ?? DEFAULT_APP_SETTINGS.perProjectLayout,
      closeWindowBehavior: pick(value.closeWindowBehavior, CLOSE_WINDOW_BEHAVIORS) ?? DEFAULT_APP_SETTINGS.closeWindowBehavior,
      taskbarBadges: pickBoolean(value.taskbarBadges) ?? DEFAULT_APP_SETTINGS.taskbarBadges,
      taskbarProgress: pickBoolean(value.taskbarProgress) ?? DEFAULT_APP_SETTINGS.taskbarProgress,
      taskbarFlash: pickBoolean(value.taskbarFlash) ?? DEFAULT_APP_SETTINGS.taskbarFlash,
      trayShowSessions: pickBoolean(value.trayShowSessions) ?? DEFAULT_APP_SETTINGS.trayShowSessions,
      notifyDoNotDisturb: pickBoolean(value.notifyDoNotDisturb) ?? DEFAULT_APP_SETTINGS.notifyDoNotDisturb,
      notifyPolicy: pick(value.notifyPolicy, NOTIFY_POLICIES) ?? DEFAULT_APP_SETTINGS.notifyPolicy,
      notifySound: pickBoolean(value.notifySound) ?? DEFAULT_APP_SETTINGS.notifySound,
      notifyTaskDone: pickBoolean(value.notifyTaskDone) ?? DEFAULT_APP_SETTINGS.notifyTaskDone,
      notifyErrors: pickBoolean(value.notifyErrors) ?? DEFAULT_APP_SETTINGS.notifyErrors,
      notifyConfirmations: pickBoolean(value.notifyConfirmations) ?? DEFAULT_APP_SETTINGS.notifyConfirmations,
      notifyPtyWait: pickBoolean(value.notifyPtyWait) ?? DEFAULT_APP_SETTINGS.notifyPtyWait,
      notifyBackgroundTasks: pickBoolean(value.notifyBackgroundTasks) ?? DEFAULT_APP_SETTINGS.notifyBackgroundTasks,
      notifyDownloads: pickBoolean(value.notifyDownloads) ?? DEFAULT_APP_SETTINGS.notifyDownloads,
      notifyLongTasks: pickBoolean(value.notifyLongTasks) ?? DEFAULT_APP_SETTINGS.notifyLongTasks,
      notifyLongTaskMinutes: pickNumber(value.notifyLongTaskMinutes, LONG_TASK_MINUTES) ?? DEFAULT_APP_SETTINGS.notifyLongTaskMinutes,
      webAccessVisible: pickBoolean(value.webAccessVisible) ?? DEFAULT_APP_SETTINGS.webAccessVisible,
      webAccessPosition: webControlPosition(value.webAccessPosition),
      dictationDeviceId: typeof value.dictationDeviceId === "string" ? value.dictationDeviceId : "",
      dictationToggleShortcut: typeof value.dictationToggleShortcut === "string" ? value.dictationToggleShortcut : "",
      showThinkingSummary: pickBoolean(value.showThinkingSummary) ?? DEFAULT_APP_SETTINGS.showThinkingSummary,
      showToolIntent: pickBoolean(value.showToolIntent) ?? DEFAULT_APP_SETTINGS.showToolIntent,
    };
  } catch {
    return DEFAULT_APP_SETTINGS;
  }
}

function readStorage(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    /* 存储被阻塞时设置只活在本次会话内存里。 */
  }
}

let currentSettings: AppSettings = parseStoredSettings(readStorage(APP_SETTINGS_STORAGE_KEY));
let shellPrefsRevision = 0;
const listeners = new Set<() => void>();

export function getAppSettings(): AppSettings {
  return currentSettings;
}

export function getDesktopShellPrefsRevision(): number {
  return shellPrefsRevision;
}

const DESKTOP_SHELL_PREF_KEYS = [
  "closeWindowBehavior",
  "taskbarBadges",
  "taskbarProgress",
  "taskbarFlash",
  "trayShowSessions",
  "notifyDoNotDisturb",
  "notifyPolicy",
  "notifySound",
  "notifyPtyWait",
  "notifyDownloads",
] as const;

export function desktopShellPrefsFromSettings(settings: AppSettings) {
  return {
    closeWindowBehavior: settings.closeWindowBehavior,
    taskbarBadges: settings.taskbarBadges,
    taskbarProgress: settings.taskbarProgress,
    taskbarFlash: settings.taskbarFlash,
    trayShowSessions: settings.trayShowSessions,
    notifyDoNotDisturb: settings.notifyDoNotDisturb,
    notifyPolicy: settings.notifyPolicy,
    notifySound: settings.notifySound,
    notifyPtyWait: settings.notifyPtyWait,
    notifyDownloads: settings.notifyDownloads,
  };
}

export type DesktopShellPrefsSnapshot = ReturnType<typeof desktopShellPrefsFromSettings>;

export function syncDesktopShellPrefs(patch: Partial<DesktopShellPrefsSnapshot> = desktopShellPrefsFromSettings(currentSettings)): void {
  try {
    void globalThis.ompStudioChrome?.setShellPrefs?.(patch);
  } catch {
    /* Web / harness without desktop chrome ignores shell pref sync */
  }
}

export function updateAppSettings(
  patch: Partial<AppSettings>,
  options?: { readonly syncDesktop?: boolean },
): void {
  if (patch.confirmBeforeArchive !== undefined) clearArchiveConfirmationSuppression("real");
  currentSettings = { ...currentSettings, ...patch };
  writeStorage(APP_SETTINGS_STORAGE_KEY, JSON.stringify(currentSettings));
  const shellPatch: Record<string, unknown> = {};
  for (const key of DESKTOP_SHELL_PREF_KEYS) {
    if (patch[key] !== undefined) shellPatch[key] = currentSettings[key];
  }
  if (Object.keys(shellPatch).length > 0) {
    shellPrefsRevision += 1;
    if (options?.syncDesktop !== false) {
      syncDesktopShellPrefs(shellPatch as Partial<DesktopShellPrefsSnapshot>);
    }
  }
  for (const listener of listeners) listener();
}

/** 按键恢复默认；供各标签的「恢复默认值」按作用域粒度调用。 */
export function resetAppSettings(keys: readonly (keyof AppSettings)[]): void {
  const patch: Partial<AppSettings> = {};
  for (const key of keys) {
    (patch as Record<string, unknown>)[key] = DEFAULT_APP_SETTINGS[key];
  }
  updateAppSettings(patch);
}

export function subscribeAppSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 测试辅助：把存储与内存状态复位后重建。 */
export function __resetAppSettingsForTests(stored: string | null): void {
  clearArchiveConfirmationSuppression("real");
  shellPrefsRevision = 0;
  try {
    if (stored === null) globalThis.localStorage?.removeItem(APP_SETTINGS_STORAGE_KEY);
    else globalThis.localStorage?.setItem(APP_SETTINGS_STORAGE_KEY, stored);
  } catch {
    /* ignore */
  }
  currentSettings = parseStoredSettings(stored);
  for (const listener of listeners) listener();
}

export function useAppSettings(): {
  settings: AppSettings;
  update: (patch: Partial<AppSettings>) => void;
  reset: (keys: readonly (keyof AppSettings)[]) => void;
} {
  const settings = useSyncExternalStore(subscribeAppSettings, getAppSettings, getAppSettings);
  const update = useCallback((patch: Partial<AppSettings>) => updateAppSettings(patch), []);
  const reset = useCallback((keys: readonly (keyof AppSettings)[]) => resetAppSettings(keys), []);
  return { settings, update, reset };
}

/* ---------------------------------------------------------------
 * 布局记忆：侧栏 / 面板布局的本地持久化，与 AppSettings 同介质但
 * 独立键。scope 为 "global" 或 "project:<id>"（按项目保存布局时）。
 * --------------------------------------------------------------- */

export interface LayoutMemory {
  readonly collapsed: boolean;
  readonly sidebarWidth: number;
  readonly splitRatio: number;
  readonly sideOpen: boolean;
  readonly bottomOpen: boolean;
  /** Entire bottom tab strip on screen; independent of `bottomOpen` (tab body). */
  readonly bottomVisible: boolean;
  readonly sideTab: string;
  readonly bottomTab: string;
  readonly explorerOpen: boolean;
  readonly panelWidth: number;
  readonly bottomHeight: number;
  /** BTW 浮窗：placement、是否打开与几何。字段扁平，与本结构其他项一致。 */
  readonly btwOpen: boolean;
  readonly btwPlacement: string;
  readonly btwMinimized: boolean;
  readonly btwX: number;
  readonly btwY: number;
  readonly btwW: number;
  readonly btwH: number;
  readonly btwCapX: number;
  readonly btwCapY: number;
}

/* ---------------------------------------------------------------
 * 启动行为辅助：上次访问页面（startupPage = "last" 时读取）。
 * --------------------------------------------------------------- */

const LAST_ROUTE_STORAGE_KEY = "omp.lastRoute";

export function readLastRoute(): string | undefined {
  const value = readStorage(LAST_ROUTE_STORAGE_KEY);
  return typeof value === "string" && value.length > 0 && value.length <= 32 ? value : undefined;
}

export function writeLastRoute(route: string): void {
  writeStorage(LAST_ROUTE_STORAGE_KEY, route);
}
