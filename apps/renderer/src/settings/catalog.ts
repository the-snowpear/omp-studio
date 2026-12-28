import { translate } from "../i18n";
import type { SettingsGroupId } from "../pageIntents";
import { SETTINGS_REGISTRY_LOCALES, localizeRegistryItem } from "./registry/localeOverrides";
import { FEATURE_SETTINGS_DEFINITIONS } from "./registry/featureDefinitions";
import { settingsRegistryGroup } from "./registry/domainMapping";
import { GUI_SETTING_DEFINITIONS, type SettingsRegistryItem } from "@omp-studio/studio-protocol";
import { UNSUPPORTED_SETTINGS } from "./UnsupportedSettings";
import { STATIC_SETTINGS_LABELS } from "./staticSearchLabels";

export type ActiveSettingsGroup = Exclude<SettingsGroupId, "background" | "advanced" | "native">;
export const SETTINGS_GROUPS = [
  ["general", "settings", "常规与通知", "General and notifications"],
  ["appearance", "image", "外观与布局", "Appearance and layout"],
  ["interaction", "message", "对话与输入", "Conversation and input"],
  ["voice", "message", "语音", "Voice"],
  ["context", "layers", "上下文与记忆", "Context and memory"],
  ["files", "terminal", "工具与终端", "Tools and terminal"],
  ["tasks", "play", "任务与代理", "Tasks and agents"],
  ["models", "settings", "模型与服务", "Models and services"],
  ["permissions", "shield", "权限与安全", "Permissions and security"],
  ["maintenance", "wrench", "更新与维护", "Updates and maintenance"],
  ["unsupported", "settings", "待支持", "Planned settings"],
] as const;

export function resolveSettingsGroup(group: SettingsGroupId): ActiveSettingsGroup {
  return group === "background" ? "appearance" : group === "advanced" ? "models" : group === "native" ? "tasks" : group;
}

export interface SettingSearchItem {
  id: string;
  group: ActiveSettingsGroup;
  zh: string;
  en: string;
  targetZh: string;
  targetEn: string;
  keywords?: string;
}

const item = (id: string, group: ActiveSettingsGroup, zhKey: string, enKey = zhKey, keywords = ""): SettingSearchItem => ({
  id, group, zh: translate("zh", zhKey), en: translate("en", enKey),
  targetZh: translate("zh", zhKey), targetEn: translate("en", enKey), keywords,
});
const localKeys: Array<[string, ActiveSettingsGroup, string, string?]> = [
  ["language", "general", "settings.general.language"], ["startup.project", "general", "settings.general.restoreLastProject"],
  ["startup.session", "general", "settings.general.restoreLastSession"], ["startup.page", "general", "settings.general.startupPage"],
  ...([
    "closeWindowBehavior",
    "taskbarBadges",
    "taskbarProgress",
    "taskbarFlash",
    "trayShowSessions",
    "notifyDoNotDisturb",
    "notifyPolicy",
    "notifySound",
    "notifyTaskDone",
    "notifyErrors",
    "notifyConfirmations",
    "notifyPtyWait",
    "notifyBackgroundTasks",
    "notifyDownloads",
    "notifyLongTasks",
    "notifyLongTaskMinutes",
  ] as const).map(key => [key, "general", "settings.general." + key, `${key} taskbar tray 任务栏 托盘 通知 免打扰 dnd notification`] as [string, ActiveSettingsGroup, string, string]),
  ["theme", "appearance", "settings.general.theme"], ["density", "appearance", "settings.general.density"], ["palette", "appearance", "settings.general.fileTypePalette"],
  ["light", "appearance", "settings.general.light"],
  ["conversation.width", "appearance", "settings.conversationWidth.title", "conversation reading width 阅读宽度"],
  ["background", "appearance", "settings.background.title", "wallpaper 背景 图片 video"], ["font", "appearance", "settings.fonts.title", "fonts 字体 字号"],
  ["completionRetention", "interaction", "settings.interaction.completionRetention", "侧栏 未读 绿点 直到查看 10 分钟 sidebar unread completed until viewed 10 minutes completionRetention"],
  ["confirmBeforeArchive", "interaction", "settings.interaction.confirmBeforeArchive", "归档 archive 确认 confirmation confirmBeforeArchive"],
  ["streaming", "interaction", "settings.general.streaming"], ["streaming.rate", "interaction", "settings.general.streamingCadence"],
  ["tool.activity", "interaction", "settings.general.toolActivity"], ["thinking", "interaction", "settings.interaction.showThinkingSummary"],
  ["tool.intent", "interaction", "settings.interaction.showToolIntent"], ["approval", "permissions", "settings.permissions.approvalMode"],
  ["forget.approval", "permissions", "settings.permissions.forgetApprovals"],
  ["context.extended", "context", "settings.runtime.extendedContext", "extendedContext"], ["context.async", "context", "settings.runtime.asyncCompaction", "compaction.asyncEnabled"],
  ["context.order", "context", "settings.runtime.methodOrder", "compaction.methodOrder"], ["context.notes", "context", "settings.runtime.notesContext", "compaction.experimentalContextManagement"],
  ["edit.repair", "files", "settings.runtime.autoRepair", "edit.autoRepair.enabled"], ["plan.autosave", "tasks", "settings.runtime.planAutosave", "plan.autosave"],
  ["terminal.rightClick", "files", "settings.terminal.rightClickBehavior", "terminalRightClickBehavior right click context menu copy paste terminal 右键 复制 粘贴 上下文菜单 集成终端"],
  ["plan.autosaveDir", "tasks", "settings.runtime.planAutosaveDir", "plan.autosaveDir"],
  ["modelRoles.judge", "models", "runtimeUpgrade.judgeModel", "modelRoles.judge"],
  ["images.questionTimeoutMs", "models", "runtimeUpgrade.timeout", "images.questionTimeoutMs"],
  ["task.agentServiceTierOverrides", "models", "runtimeUpgrade.tiers", "task.agentServiceTierOverrides"],
];

const extras: SettingSearchItem[] = [
  { id: "web-access", group: "general", zh: "设备与控制权", en: "Devices and control", targetZh: "设备与控制权", targetEn: "Devices and control", keywords: "Web access Web 访问 配对 pairing 局域网 接管 control" },
  { id: "web-control-bar", group: "general", zh: "显示 Web 控制条", en: "Show Web control bar", targetZh: "显示 Web 控制条", targetEn: "Show Web control bar", keywords: "webAccessVisible webAccessPosition 控制权 胶囊 显示 隐藏 拖动 浮动 停靠 位置 show hide drag floating dock position" },
  { id: "time-travel", group: "general", zh: "启用 Time Travel", en: "Enable Time Travel", targetZh: "启用 Time Travel", targetEn: "Enable Time Travel", keywords: "time travel 时间旅行 检查点 快照 恢复 备份 保留期限 排除规则" },
  { id: "file-viewer", group: "files", zh: "文件查看器", en: "File Viewer", targetZh: "文件查看器", targetEn: "File Viewer", keywords: "file viewer 文件窗口 归属 保存 文件编辑" },
  { id: "office-preview", group: "maintenance", zh: "Office 文档预览", en: "Office document preview", targetZh: "Office 文档预览", targetEn: "Office document preview", keywords: "可选组件 Word PPT LibreOffice 安装 卸载" },
  { id:"hindsight.token", group:"context", zh:"Hindsight 令牌", en:"Hindsight token", targetZh:"Hindsight 令牌", targetEn:"Hindsight token", keywords:"hindsight.apiToken credential secret 凭据 令牌" },
  { id:"dock", group:"appearance", zh:"工作台布局", en:"Workbench layout", targetZh:"工作台布局", targetEn:"Workbench layout", keywords:"dock layout 工作台布局 停靠 面板" },
  { id:"dictation", group:"voice", zh:"语音输入", en:"Voice input", targetZh:"语音输入", targetEn:"Voice input", keywords:"dictation microphone 听写 麦克风 快捷键" },
  { id:"prediction", group:"interaction", zh:"预测输入", en:"Predictive input", targetZh:"预测输入", targetEn:"Predictive input", keywords:"input prediction completion autocomplete 补全 引擎" },
  { id:"advisor.config", group:"tasks", zh:"WATCHDOG 审阅代理", en:"WATCHDOG advisors", targetZh:"WATCHDOG 审阅代理", targetEn:"WATCHDOG advisors", keywords:"advisor watchdog review agents" },
  { id:"storage.artifact", group:"maintenance", zh:translate("zh", "media.storage"), en:translate("en", "media.storage"), targetZh:translate("zh", "media.storage"), targetEn:translate("en", "media.storage"), keywords:"artifacts 产物存储 媒体 文件" },
  { id:"updates", group:"maintenance", zh:translate("zh", "updates.section"), en:translate("en", "updates.section"), targetZh:translate("zh", "updates.section"), targetEn:translate("en", "updates.section"), keywords:"update 软件更新 更新 channel 镜像" },
  { id:"dictation.shortcut", group:"voice", zh:"切换录音快捷键", en:"Toggle recording shortcut", targetZh:"切换录音快捷键", targetEn:"Toggle recording shortcut", keywords:"dictationToggleShortcut hotkey 听写 快捷键" },
  { id:"dictation.microphone", group:"voice", zh:"输入设备", en:"Input device", targetZh:"语音输入", targetEn:"Voice input", keywords:"dictationDeviceId microphone 麦克风 音频设备" },
  { id:"font.interface", group:"appearance", zh:"界面字体与字号", en:"Interface font and size", targetZh:translate("zh", "settings.fonts.title"), targetEn:translate("en", "settings.fonts.title"), keywords:"uiFontFamily uiFontSize" },
  { id:"font.terminal", group:"appearance", zh:"终端字体与字号", en:"Terminal font and size", targetZh:translate("zh", "settings.fonts.title"), targetEn:translate("en", "settings.fonts.title"), keywords:"terminalFontFamily terminalFontSize terminalTmuxCloseAction tmux 隐藏 关闭窗口" },
  { id:"font.output", group:"appearance", zh:"输出字体与字号", en:"Output font and size", targetZh:translate("zh", "settings.fonts.title"), targetEn:translate("en", "settings.fonts.title"), keywords:"outputFontFamily outputFontSize" },
  { id:"accounts.reset-policy", group:"models", zh:"账户窗口重置策略", en:"Account window reset policies", targetZh:"配额重置与启动", targetEn:"Quota resets and startup", keywords:"claudeResets.autoRedeem codexResets.autoRedeem5h codexResets.autoRedeemWeekly claudeResets.autoRedeem5h claudeResets.autoRedeemWeekly claudeResets.autoRedeemFable quota 5h weekly Fable 账户 窗口" },
  { id:"claudeResets.minBlockedMinutes", group:"models", zh:"最短配额阻塞（分钟）", en:"Minimum quota block (minutes)", targetZh:"最短配额阻塞（分钟）", targetEn:"Minimum quota block (minutes)", keywords:"claudeResets.minBlockedMinutes" },
  { id:"claudeResets.keepCredits", group:"models", zh:"保留券数", en:"Resets to keep", targetZh:"保留券数", targetEn:"Resets to keep", keywords:"claudeResets.keepCredits" },
  { id:"claudeResets.salvageHorizonHours", group:"models", zh:"到期前考虑使用（小时）", en:"Consider expiring resets within (hours)", targetZh:"到期前考虑使用（小时）", targetEn:"Consider expiring resets within (hours)", keywords:"claudeResets.salvageHorizonHours" },
  { id:"mcp.startupTimeoutMs", group:"models", zh:"MCP 启动等待（毫秒）", en:"MCP startup wait (ms)", targetZh:"MCP 启动等待（毫秒）", targetEn:"MCP startup wait (ms)", keywords:"mcp.startupTimeoutMs" },
  { id:"ttsr.judge", group:"models", zh:"规则判断", en:"Rule judgment", targetZh:"规则判断", targetEn:"Rule judgment", keywords:"ttsr.judge" },
  { id:"retry.waitForUsageReset", group:"models", zh:"等待模型额度恢复", en:"Wait for quota reset", targetZh:"等待模型额度恢复", targetEn:"Wait for quota reset", keywords:"retry.waitForUsageReset" },
];

const LOCAL_AND_LEGACY_CATALOG: readonly SettingSearchItem[] = [
  ...localKeys.map(([id, group, key, keywords]) => item(id, group, key, key, keywords)),
  ...STATIC_SETTINGS_LABELS.map(([group, key, config]) => item(`existing:${key}`, group as ActiveSettingsGroup, key, key, `${config} ${key} ${translate("zh", `${key}Desc`)} ${translate("en", `${key}Desc`)}`)),
  { id: "todo.backend", group: "files", zh: "Todo 后端", en: "Todo backend", targetZh: "同步到", targetEn: "Mirror to", keywords: "todo.backend external tracker sync 外部 后端 同步" },
  ...FEATURE_SETTINGS_DEFINITIONS.map(def => ({
    id:def.key,
    group:({ interaction:"interaction", context:def.key === "retry.fallbackOn" ? "models" : "context", tasks:def.key === "bash.gitGuard" ? "permissions" : "tasks", permissions:"permissions", voice:"voice", dictation:"voice", maintenance:"maintenance", models:"models", experimental:"maintenance", auxiliary:"models", shell:"permissions", files:"files" } as const)[def.group],
    zh:def.zh, en:def.en, targetZh:def.zh, targetEn:def.en, keywords:`${def.key} ${def.hint} ${def.hintEn}`,
  })),
  ...UNSUPPORTED_SETTINGS.map(row => ({
    id:row.key, group:"unsupported" as const, zh:translate("zh", row.label), en:translate("en", row.label),
    targetZh:translate("zh", row.label), targetEn:translate("en", row.label), keywords:row.key,
  })),
  ...Object.entries(GUI_SETTING_DEFINITIONS).map(([id, def]) => ({
    id, group: settingsRegistryGroup({ id, tab: "" }), zh: def.zh, en: def.en,
    targetZh: def.zh, targetEn: def.en, keywords: `${id} ${"note" in def ? def.note : ""} ${"noteEn" in def ? def.noteEn : ""}`,
  })),
  ...Object.entries(SETTINGS_REGISTRY_LOCALES).map(([id, copy]) => ({
    id, group: settingsRegistryGroup({ id, tab: "" }), zh: copy.zh, en: copy.en,
    targetZh: copy.zh, targetEn: copy.en, keywords: `${id} ${copy.descriptionZh} ${copy.descriptionEn}`,
  })),
  ...extras,
];

export function buildSettingsCatalog(items: readonly SettingsRegistryItem[]): readonly SettingSearchItem[] {
  const catalog = new Map(LOCAL_AND_LEGACY_CATALOG.map(item => [item.id, item]));
  for (const setting of items) {
    const zh = localizeRegistryItem(setting, "zh"), en = localizeRegistryItem(setting, "en");
    const previous = catalog.get(setting.id);
    catalog.set(setting.id, { id: setting.id, group: settingsRegistryGroup(setting), zh: zh.label, en: en.label,
      targetZh: zh.label, targetEn: en.label, keywords: [previous?.keywords, setting.id, zh.description, en.description, setting.label, setting.description].filter(Boolean).join(" ") });
  }
  return [...catalog.values()];
}
// Static descriptors make search useful before a worker connects; values are never read from this catalog.
export const SETTINGS_CATALOG = buildSettingsCatalog([]);
