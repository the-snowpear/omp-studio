import type { SessionHistoryEntry } from "@omp-studio/client-contract";
import type { IconName } from "./icons";
import { translate } from "./i18n";
import { SHORTCUTS, formatShortcut, shortcutSearchText } from "./keyboard/shortcuts";
import type { CapTab } from "./CapabilitiesPage";
import type { PageRoute } from "./HomePage";
import type { McTab } from "./ModelConfigPage";
import { getPreviewChatProject, getPreviewHistory, getPreviewProjects } from "./preview/fixtures";
import { previewProjectHostBadge } from "./preview/remoteProjects";
import type { SettingsGroupId } from "./SettingsPage";
import type { DrawerItem } from "./skillsPreview";
import type { RemoteHostBadgeInfo } from "./workspaces/remoteHostBadge";
import type { UnifiedProjectItem } from "./workspaces/unifiedProjects";

export type SideTab = "changes" | "git" | "preview" | "computer" | "agents" | "btw";
export type BottomTab = "terminal" | "problems" | "tests" | "output" | "logs" | "pvlogs";

export type PaletteAction =
  | { kind: "dock"; operation: "rail" | "undo" | "redo" | "lock" | "snap" | "reset" | "default" | "focus" | "debug" | "files" | "file-browser" }
  | { kind: "openContext" }
  | { kind: "route"; route: PageRoute }
  | { kind: "diagnostics"; intent?: "check-update" | "reconnect" | "restart" }
  | { kind: "newPureChat" }
  | { kind: "newChat"; noContextFiles?: boolean }
  | { kind: "pickProject" }
  | { kind: "selectThread"; entry: SessionHistoryEntry }
  | { kind: "previewThread"; threadId: string }
  | { kind: "selectProject"; project: UnifiedProjectItem }
  | { kind: "previewProject"; id: string }
  | { kind: "toggleSidebar" }
  | { kind: "toggleBottom" }
  | { kind: "toggleSide" }
  | { kind: "openSkills" }
  | { kind: "toggleTheme" }
  | { kind: "openBottom"; tab: BottomTab }
  | { kind: "openSide"; tab: SideTab }
  | { kind: "openSettings"; group: SettingsGroupId; setting?: string }
  | { kind: "openModelConfig"; tab: McTab }
  | { kind: "openCapabilities"; tab: CapTab; name?: string };

export type PaletteItem = {
  id: string;
  icon: IconName;
  label: string;
  literalLabel?: true;
  meta?: string;
  hostBadge?: RemoteHostBadgeInfo;
  hint?: string;
  keywords?: string;
  recentIndex?: number;
  disabled?: boolean;
  disabledReason?: string;
  action: PaletteAction;
};

export type PaletteGroup = {
  id: string;
  label: string;
  demo?: true;
  items: PaletteItem[];
};

export type PaletteCatalogInput = {
  chatAvailable?: boolean;
  preview: boolean;
  zh?: boolean;
  t?: (key: string) => string;
  untitledTitle: string;
  historyEntries: ReadonlyArray<SessionHistoryEntry>;
  unifiedProjects: readonly UnifiedProjectItem[];
  activeProjectName?: string;
  inventory: ReadonlyArray<DrawerItem>;
  query: string;
};

function findPreviewThreadByTitle(title: string, zh?: boolean): { projectId: string; threadId: string; projectName: string } | undefined {
  for (const project of [...getPreviewProjects(zh), getPreviewChatProject(!!zh)]) {
    const thread = project.threads.find((entry) => entry.title === title);
    if (thread) return { projectId: project.id, threadId: thread.id, projectName: project.name };
  }
  return undefined;
}

export function paletteItemLabel(item: PaletteItem, translateLabel: (key: string) => string): string {
  return item.literalLabel ? item.label : translateLabel(item.label);
}

function matches(item: PaletteItem, query: string, resolveLabel: (key: string) => string): boolean {
  if (!query) return true;
  const labelText = paletteItemLabel(item, resolveLabel);
  const haystack = [labelText, item.label, item.meta, item.keywords, item.hint, item.hostBadge?.name, item.hostBadge?.targetLabel].join(" ");
  return haystack.toLowerCase().includes(query);
}

function recents(input: PaletteCatalogInput): PaletteItem[] {
  if (input.preview) {
    return getPreviewHistory(input.zh).slice(0, 9).map((row, index) => {
      const hit = findPreviewThreadByTitle(row.title, input.zh);
      const recentIndex = index + 1;
      return {
        id: `recent-${row.id}`,
        icon: "message",
        label: row.title,
        meta: row.project,
        hint: formatShortcut({ key: String(recentIndex) }, "hint"),
        keywords: `${row.branch} ${row.model}`,
        recentIndex,
        action: hit
          ? { kind: "previewThread", threadId: hit.threadId }
          : { kind: "route", route: "workbench" },
      };
    });
  }
  return input.historyEntries.slice(0, 9).map((entry, index) => {
    const recentIndex = index + 1;
    return {
      id: `recent-${entry.historyId}`,
      icon: "message",
      label: entry.title ?? input.untitledTitle,
      ...(input.activeProjectName ? { meta: input.activeProjectName } : {}),
      hint: formatShortcut({ key: String(recentIndex) }, "hint"),
      keywords: entry.summary ?? "",
      recentIndex,
      action: { kind: "selectThread", entry },
    };
  });
}

function staticGroups(preview: boolean, chatAvailable?: boolean): PaletteGroup[] {
  return [
    {
      id: "recommended",
      label: "palette.groupRecommended",
      items: [
        {
          id: "new-chat",
          icon: "plus",
          label: "nav.newChat",
          hint: formatShortcut(SHORTCUTS.newChat, "hint"),
          keywords: `new chat thread 新建对话 ${shortcutSearchText(SHORTCUTS.newChat)}`,
          action: { kind: "newChat" },
        },
        ...(chatAvailable ? [{ id: "pure-chat", icon: "message" as const, label: "pureChat.start", keywords: "chat pure 纯对话", action: { kind: "newPureChat" as const } }] : []),
        { id: "new-without-context", icon: "plus", label: "palette.newWithoutContext", keywords: "new session no context files 不加载指令 AGENTS CLAUDE", action: { kind: "newChat", noContextFiles: true } },
        { id: "pick-folder", icon: "folder-open", label: "home.openLocalFolder", keywords: "open project workspace folder 打开本地文件夹", action: { kind: "pickProject" } },
        { id: "history", icon: "history", label: "nav.history", keywords: "time travel 会话历史", action: { kind: "route", route: "history" } },
      ],
    },
    {
      id: "pages",
      label: "palette.groupPages",
      items: [
        { id: "page-canvas", icon: "canvas", label: "canvas.open", keywords: "canvas 画布", action: { kind: "route", route: "canvas" } },
        { id: "page-workbench", icon: "workbench", label: "nav.workbench", keywords: "workbench 工作台", action: { kind: "route", route: "workbench" } },
        { id: "page-home", icon: "home", label: "nav.home", keywords: "home 首页 项目主页", action: { kind: "route", route: "home" } },
        { id: "page-hub", icon: "bot", label: "nav.agentHub", keywords: "agent hub 代理", action: { kind: "route", route: "agent-hub" } },
        { id: "page-cap", icon: "package", label: "nav.capabilities", keywords: "capabilities 能力中心", action: { kind: "route", route: "capabilities" } },
        { id: "page-mc", icon: "server", label: "nav.modelConfig", keywords: "model config 模型配置", action: { kind: "route", route: "model-config" } },
        { id: "page-set", icon: "settings", label: "nav.settings", keywords: "settings 设置", action: { kind: "route", route: "settings" } },
        { id: "page-diag", icon: "pulse", label: "nav.diagnostics", keywords: "diagnostics 诊断中心", action: { kind: "route", route: "diagnostics" } },
        { id: "runtime-reconnect", icon: "refresh", label: "shell.reconnectRuntime", keywords: "reconnect ensure 断开 重连 重新连接", action: { kind: "diagnostics", intent: "reconnect" } },
        { id: "runtime-restart", icon: "refresh", label: "shell.restartRuntime", keywords: "restart force 重启", action: { kind: "diagnostics", intent: "restart" } },
      ],
    },
    {
      id: "panels",
      label: "palette.groupPanels",
      items: [
        ...([
          ["rail", "palette.dockRail"],
          ["files", "palette.dockFiles"],
          ["undo", "palette.dockUndo"],
          ["redo", "palette.dockRedo"],
          ["lock", "palette.dockLock"],
          ["snap", "palette.dockSnap"],
          ["reset", "palette.dockReset"],
          ["default", "palette.dockDefault"],
          ["focus", "palette.dockFocus"],
          ["debug", "palette.dockDebug"],
        ] as const).map(([operation, label]): PaletteItem => ({ id: `dock-${operation}`, icon: "layout", label, keywords: "dock layout 停靠 布局", action: { kind: "dock" as const, operation } })),
        { id: "open-file-browser", icon: "drive", label: "fileBrowser.open", keywords: "open file browser 打开文件浏览器 磁盘 全机 文件夹", action: { kind: "dock", operation: "file-browser" } },
        { id: "toggle-sidebar", icon: "layout", label: "palette.toggleSidebar", hint: formatShortcut(SHORTCUTS.toggleSidebar, "hint"), keywords: `sidebar 侧栏 切换侧栏 ${shortcutSearchText(SHORTCUTS.toggleSidebar)}`, action: { kind: "toggleSidebar" } },
        { id: "toggle-bottom", icon: "rows", label: "palette.toggleBottom", hint: formatShortcut(SHORTCUTS.toggleBottomPanel, "hint"), keywords: `bottom panel 底部面板 切换底部面板 ${shortcutSearchText(SHORTCUTS.toggleBottomPanel)}`, action: { kind: "toggleBottom" } },
        { id: "toggle-side", icon: "panel", label: "palette.toggleSide", keywords: "right panel 右侧面板 切换右侧面板", action: { kind: "toggleSide" } },
        { id: "open-terminal", icon: "terminal", label: "palette.openTerminal", keywords: "terminal 终端 打开终端", action: { kind: "openBottom", tab: "terminal" } },
        { id: "open-problems", icon: "alert", label: "palette.openProblems", keywords: "problems 打开 Problems", action: { kind: "openBottom", tab: "problems" } },
        { id: "open-tests", icon: "test", label: "palette.openTests", keywords: "tests 打开 Tests", action: { kind: "openBottom", tab: "tests" } },
        { id: "open-output", icon: "console", label: "palette.openOutput", keywords: "output 打开 Output", action: { kind: "openBottom", tab: "output" } },
        { id: "open-logs", icon: "pulse", label: "palette.openLogs", keywords: "logs 日志 打开 OMP Logs", action: { kind: "openBottom", tab: "logs" } },
        { id: "open-pvlogs", icon: "globe", label: "palette.openPreviewLogs", keywords: "preview logs 打开 Preview Logs", action: { kind: "openBottom", tab: "pvlogs" } },
        { id: "open-changes", icon: "diff", label: "palette.openChanges", keywords: "changes 打开 Changes", action: { kind: "openSide", tab: "changes" } },
        { id: "open-git", icon: "branch", label: "palette.openGit", keywords: "git branch commit push pull stage 打开 Git", action: { kind: "openSide", tab: "git" } },
        { id: "open-preview", icon: "globe", label: "browser.title", keywords: "browser 浏览器 观察 接管 preview", action: { kind: "openSide", tab: "preview" } },
        { id: "open-computer", icon: "monitor", label: "computer.title", keywords: "computer 电脑 屏幕 窗口 观察 代理截图 停止 接手 历史画面", action: { kind: "openSide", tab: "computer" } },
        { id: "computer-settings", icon: "settings", label: "palette.computerSettings", keywords: "computer enabled display maxWidth maxHeight takeover fallback foreground 电脑 会话 全局 默认", action: { kind: "openSettings", group: "tasks", setting: "computer.enabled" } },
        { id: "open-agents", icon: "bot", label: "palette.openAgents", keywords: "agents 打开 Agents", action: { kind: "openSide", tab: "agents" } },
        { id: "open-context", icon: "layers", label: "palette.openContext", keywords: "context inspector 上下文 查看器 提示词 tokens 工具输出", action: { kind: "openContext" } },
        { id: "open-btw", icon: "sparkles", label: "palette.openBtw", keywords: "btw 旁路 side channel 提问 打开 BTW 面板", action: { kind: "openSide", tab: "btw" } },
        { id: "open-skills", icon: "layers", label: "menu.openSkills", hint: formatShortcut(SHORTCUTS.skills, "hint"), keywords: `skills plugins drawer 技能 插件 打开技能与插件 ${shortcutSearchText(SHORTCUTS.skills)}`, action: { kind: "openSkills" } },
      ],
    },
    {
      id: "config",
      label: "palette.groupConfig",
      items: [
        { id: "set-general", icon: "settings", label: "palette.settingsGeneral", keywords: "general 设置 常规 主题 密度 通知 启动 布局", action: { kind: "openSettings", group: "general" } },
        { id: "set-background", icon: "image", label: "palette.settingsBackground", keywords: "background wallpaper 背景 壁纸 图片 视频 动图 透明度 模糊 遮罩", action: { kind: "openSettings", group: "appearance", setting: "background" } },
        { id: "set-appearance", icon: "image", label: "palette.settingsAppearance", keywords: "appearance layout font theme 外观 布局 字体 主题 宽度", action: { kind: "openSettings", group: "appearance" } },
        { id: "set-voice", icon: "message", label: "palette.settingsVoice", keywords: "voice dictation speech 麦克风 听写 朗读 语音", action: { kind: "openSettings", group: "voice" } },
        { id: "set-interaction", icon: "message", label: "palette.settingsInteraction", keywords: "interaction steering 对话与交互 中断 粘贴 thinking 工具意图", action: { kind: "openSettings", group: "interaction" } },
        { id: "set-permissions", icon: "shield", label: "palette.settingsPermissions", keywords: "permissions 权限与安全 审批 always ask write yolo 工具级 forget approvals remembered 忘记 记住的审批", action: { kind: "openSettings", group: "permissions" } },
        { id: "set-context", icon: "layers", label: "palette.settingsContext", keywords: "context compact 上下文与记忆 压缩 记忆 memory hindsight mnemopi", action: { kind: "openSettings", group: "context" } },
        { id: "set-files", icon: "terminal", label: "palette.settingsFiles", keywords: "files edit mode hashline lsp shell 文件与终端 终端", action: { kind: "openSettings", group: "files" } },
        { id: "set-tasks", icon: "play", label: "palette.settingsTasks", keywords: "tasks plan goal loop 任务与执行 子任务 并发", action: { kind: "openSettings", group: "tasks" } },
        { id: "set-advanced", icon: "wrench", label: "palette.settingsAdvanced", keywords: "model service retry 模型 服务 重试 循环保护", action: { kind: "openSettings", group: "models" } },
        { id: "set-maintenance", icon: "wrench", label: "palette.settingsMaintenance", keywords: "update maintenance 更新 维护 存储", action: { kind: "openSettings", group: "maintenance" } },
        { id: "set-unsupported", icon: "settings", label: "palette.settingsUnsupported", keywords: "planned unsupported 待支持", action: { kind: "openSettings", group: "unsupported" } },
        { id: "mc-providers", icon: "server", label: "palette.modelProviders", keywords: "model config providers 模型配置 供应商", action: { kind: "openModelConfig", tab: "providers" } },
        { id: "mc-roles", icon: "steering", label: "palette.modelRoles", keywords: "model config roles 模型配置 角色", action: { kind: "openModelConfig", tab: "roles" } },
        { id: "mc-subagents", icon: "bot", label: "palette.modelSubagents", keywords: "model config subagents 模型配置 子代理", action: { kind: "openModelConfig", tab: "subagents" } },
        { id: "mc-websearch", icon: "globe", label: "palette.modelWebSearch", keywords: "model config web search 模型配置 网络搜索 搜索引擎 websearch", action: { kind: "openModelConfig", tab: "websearch" } },
        { id: "cap-skills", icon: "book", label: "palette.capSkills", keywords: "capabilities skills 能力中心 Skills 技能", action: { kind: "openCapabilities", tab: "skills" } },
        { id: "cap-plugins", icon: "package", label: "palette.capPlugins", keywords: "capabilities plugins 能力中心 Plugins 插件", action: { kind: "openCapabilities", tab: "plugins" } },
        { id: "cap-mcp", icon: "plug", label: "palette.capMcp", keywords: "capabilities mcp 能力中心 MCP", action: { kind: "openCapabilities", tab: "mcp" } },
        { id: "cap-slash", icon: "slash", label: "palette.capSlash", keywords: "capabilities slash commands 能力中心 Slash Commands 命令", action: { kind: "openCapabilities", tab: "slash" } },
        { id: "toggle-theme", icon: "light", label: "shell.toggleTheme", keywords: "dark light 切换主题 亮 暗", action: { kind: "toggleTheme" } },
      ],
    },
  ];
}

function projectItems(input: PaletteCatalogInput): PaletteItem[] {
  if (input.preview) {
    return getPreviewProjects(input.zh).map((project) => ({
      id: `proj-${project.id}`,
      icon: "folder",
      label: project.name,
      literalLabel: true,
      meta: project.branch,
      ...(project.remote ? { hostBadge: previewProjectHostBadge(project.remote, input.zh === true) } : {}),
      keywords: project.path,
      action: { kind: "previewProject", id: project.id },
    }));
  }
  return input.unifiedProjects.map((project) => ({
    id: `proj-${project.key}`,
    icon: "folder",
    label: project.name,
    literalLabel: true,
    ...(project.badge ? { hostBadge: project.badge } : {}),
    action: { kind: "selectProject", project },
  }));
}

function inventoryItems(input: PaletteCatalogInput): PaletteItem[] {
  return input.inventory.map((item) => ({
    id: `inv-${item.kind}-${item.name}`,
    icon: item.kind === "skill" ? "book" : "package",
    label: item.name,
    meta: item.kind === "skill" ? "Skill" : "Plugin",
    keywords: item.kind === "skill" ? item.desc : item.src,
    action: {
      kind: "openCapabilities",
      tab: item.kind === "skill" ? "skills" : "plugins",
      name: item.name,
    },
  }));
}

export function buildPaletteGroups(input: PaletteCatalogInput): PaletteGroup[] {
  const query = input.query.trim().toLowerCase();
  const locale = input.zh ? "zh" : "en";
  const resolveLabel = input.t ?? ((key: string) => translate(locale, key));
  const groups: PaletteGroup[] = [];
  const chat = recents(input).filter((item) => matches(item, query, resolveLabel));
  if (chat.length) groups.push({ id: "chat", label: "palette.groupChat", items: chat });
  for (const group of staticGroups(input.preview, input.chatAvailable)) {
    const items = group.items.filter((item) => matches(item, query, resolveLabel));
    if (items.length) groups.push({ ...group, items });
  }
  const projects = projectItems(input).filter((item) => matches(item, query, resolveLabel));
  if (projects.length) groups.push({ id: "projects", label: "palette.groupProjects", items: projects, ...(input.preview ? { demo: true } : {}) });
  if (query) {
    const inventory = inventoryItems(input).filter((item) => matches(item, query, resolveLabel));
    if (inventory.length) groups.push({ id: "inventory", label: "palette.groupInventory", items: inventory });
  }
  return groups;
}

export function flattenPaletteItems(groups: ReadonlyArray<PaletteGroup>): PaletteItem[] {
  return groups.flatMap((group) => group.items);
}
