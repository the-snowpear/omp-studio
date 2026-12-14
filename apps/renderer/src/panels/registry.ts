import type { PanelDefinition } from "../dock/types";

const PANEL_ZH_LABELS: Record<string, { title?: string; menuTitle?: string }> = {
  "file-browser": { title: "文件浏览器", menuTitle: "文件浏览器 · File Browser" },
  "git-quick": { menuTitle: "Git 快捷卡" },
  commit: { title: "提交", menuTitle: "选择性提交" },
  disassembler: { title: "反汇编器", menuTitle: "反汇编器" },
  "disassembler-quick": { title: "反汇编", menuTitle: "反汇编快捷卡" },
  computer: { menuTitle: "电脑 · Computer" },
  jobs: { menuTitle: "后台任务 · Background tasks" },
  "agent-detail": { title: "子 Agent" },
  "context-viewer": { title: "上下文查看器" },
  annotations: { title: "标注" },
  "local-files": { title: "会话本地文件" },
  "spill-output": { title: "完整输出" },
  "token-counter": { title: "Token 计数", menuTitle: "离线 Token 计数" },
  "request-debug": { title: "请求调试", menuTitle: "请求调试 · Request debug" },
  "idea-git-diff": { title: "差异" },
  "clone-into": { title: "克隆 Git 仓库" },
};

export function localizePanelDefinition(definition: PanelDefinition, zh: boolean): PanelDefinition {
  if (!zh) return definition;
  const labels = PANEL_ZH_LABELS[definition.id];
  return labels ? { ...definition, ...labels } : definition;
}

export const WORKBENCH_PANELS: readonly PanelDefinition[] = [
  { id: "disassembler", title: "Disassembler", icon: "cpu", minHeight: 200, initialHeight: 360 },
  { id: "disassembler-quick", title: "Disassembler", menuTitle: "Disassembler Quick Card", icon: "cpu", minHeight: 78, initialHeight: 220 },
  { id: "files", title: "Explorer", icon: "file-tree" },
  { id: "file-browser", chatCompatible: true, title: "File Browser", icon: "drive", minHeight: 260, initialHeight: 420 },
  { id: "changes", title: "Changes", icon: "diff", meter: true },
  { id: "git", title: "Git", icon: "branch", meter: true },
  { id: "git-quick", title: "Git", menuTitle: "Git Quick Card", icon: "branch", initialHeight: 320, meter: true },
  { id: "commit", title: "Commit", menuTitle: "Selective Commit", icon: "commit", minHeight: 280, initialHeight: 520 },
  { id: "browser", chatCompatible: true, title: "Browser", icon: "globe", initialHeight: 320 },
  { id: "computer", title: "Computer", icon: "monitor", minHeight: 180, initialHeight: 440 },
  { id: "jobs", title: "Background tasks", icon: "terminal", meter: true, initialHeight: 256 },
  { id: "agents", title: "Agents", icon: "bot", meter: true },
  { id: "agent-detail", title: "Subagent", icon: "message", initialHeight: 480 },
  { id: "environment", title: "Environment", icon: "cpu" },
  { id: "context", chatCompatible: true, title: "Context", icon: "layers", meter: true, initialHeight: 320 },
  { id: "context-viewer", chatCompatible: true, title: "Context Inspector", icon: "layers", minHeight: 260, initialHeight: 500 },
  { id: "annotations", chatCompatible: true, title: "Annotations", icon: "pencil", minHeight: 380, initialHeight: 500 },
  { id: "local-files", title: "Session-local files", icon: "folder-open", minHeight: 260, initialHeight: 500 },
  { id: "spill-output", title: "Full output", icon: "console", minHeight: 200, initialHeight: 460 },
  { id: "token-counter", chatCompatible: true, title: "Token Counter", menuTitle: "Offline Token Counter", icon: "code", minHeight: 260, initialHeight: 420 },
  { id: "terminal", title: "Terminal", icon: "terminal", minHeight: 240, initialHeight: 280 },
  { id: "problems", title: "Problems", icon: "alert-c" },
  { id: "tests", title: "Tests", icon: "test" },
  { id: "output", title: "Output", icon: "console" },
  { id: "logs", title: "OMP Logs", icon: "book" },
  { id: "pvlogs", title: "Preview Logs", icon: "globe" },
  { id: "btw", chatCompatible: true, title: "BTW", icon: "sparkles", initialHeight: 360 },
  { id: "request-debug", title: "Request debug", icon: "console", minHeight: 240, initialHeight: 480 },
  { id: "idea-git", title: "IdeaGit", icon: "branch", minHeight: 320, initialHeight: 480 }, // [fork-seam] IdeaGit 停靠面板，见 doc/fork-seams.md
  { id: "idea-git-diff", internal: true, title: "Diff", menuTitle: "Diff", icon: "diff", minHeight: 280, initialHeight: 640 }, // [fork-seam] IdeaGit 的差异窗口，只由面板打开
  { id: "clone-into", internal: true, title: "Clone Git repository", menuTitle: "Clone Git repository", icon: "branch", minHeight: 320, initialHeight: 720 }, // [fork-seam] 克隆到此处窗口，只由 Explorer 打开
];
