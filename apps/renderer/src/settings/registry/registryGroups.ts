import type { SettingsRegistryItem } from "@omp-studio/studio-protocol";

/**
 * Display names of the native settings groups (the `group` field of a registry
 * item). The registry ships English names only; these are the zh / en labels
 * the settings page shows above each group of rows. An unknown group keeps its
 * native name in both languages.
 */
const GROUP_LABELS: Readonly<Record<string, readonly [string, string]>> = {
  "Advisor": ["顾问模型", "Advisor"],
  "Agent": ["代理", "Agent"],
  "Approvals": ["审批", "Approvals"],
  "Auto-Learn": ["自动学习", "Auto-learn"],
  "Available Tools": ["可用工具", "Available tools"],
  "Bash": ["Bash", "Bash"],
  "Binary Ninja": ["Binary Ninja", "Binary Ninja"],
  "Collab": ["协作", "Collaboration"],
  "Commands & Skills": ["命令与技能", "Commands and skills"],
  "Compaction": ["上下文压缩", "Compaction"],
  "Computer": ["计算机操作", "Computer use"],
  "Developer": ["开发者", "Developer"],
  "Disassembler": ["反汇编", "Disassembler"],
  "Discovery & MCP": ["发现与 MCP", "Discovery and MCP"],
  "Display": ["显示", "Display"],
  "Editing": ["编辑", "Editing"],
  "Eval & Runtimes": ["Eval 与运行时", "Eval and runtimes"],
  "Execution": ["执行", "Execution"],
  "Experimental": ["实验功能", "Experimental"],
  "Extensions": ["扩展", "Extensions"],
  "Find": ["查找", "Find"],
  "Fireworks": ["Fireworks", "Fireworks"],
  "General": ["通用", "General"],
  "Ghidra": ["Ghidra", "Ghidra"],
  "Git": ["Git", "Git"],
  "GitHub": ["GitHub", "GitHub"],
  "Grep & Browser": ["搜索与浏览器", "Grep and browser"],
  "Hindsight": ["Hindsight 记忆", "Hindsight memory"],
  "IDA Pro": ["IDA Pro", "IDA Pro"],
  "Images": ["图片", "Images"],
  "Input": ["输入", "Input"],
  "Isolation": ["隔离", "Isolation"],
  "LSP": ["语言服务 (LSP)", "Language servers (LSP)"],
  "Magic Keywords": ["魔法关键词", "Magic keywords"],
  "Mnemopi": ["Mnemopi 记忆", "Mnemopi memory"],
  "Modes": ["模式", "Modes"],
  "Notifications": ["通知", "Notifications"],
  "Output Limits": ["输出上限", "Output limits"],
  "Power": ["电源", "Power"],
  "Prewalk": ["Prewalk 预演", "Prewalk"],
  "Privacy": ["隐私", "Privacy"],
  "Prompt": ["提示词", "Prompt"],
  "Protocol": ["协议", "Protocol"],
  "Read Summaries": ["读取摘要", "Read summaries"],
  "Reading": ["读取", "Reading"],
  "Retry & Fallback": ["重试与回退", "Retry and fallback"],
  "Rules (TTSR)": ["规则 (TTSR)", "Rules (TTSR)"],
  "Sampling": ["采样", "Sampling"],
  "Services": ["服务", "Services"],
  "Sharpshooter": ["Sharpshooter", "Sharpshooter"],
  "Skills": ["技能", "Skills"],
  "Speech": ["语音", "Speech"],
  "Startup & Updates": ["启动与更新", "Startup and updates"],
  "Stream": ["流式输出", "Streaming"],
  "Subagents": ["子代理", "Subagents"],
  "Thinking": ["思考", "Thinking"],
  "Timeouts": ["超时", "Timeouts"],
  "Tiny Model": ["小模型", "Tiny model"],
  "Todos": ["待办", "Todos"],
  "Vision": ["视觉", "Vision"],
};

export const OTHER_GROUP = "";

export function registryGroupLabel(group: string, zh: boolean): string {
  if (group === OTHER_GROUP) return zh ? "其他" : "Other";
  const label = GROUP_LABELS[group];
  return label ? label[zh ? 0 : 1] : group;
}

/**
 * Groups rows by their native group, in the order the groups first appear.
 * An item without a group joins the group its id's domain (`compaction.` …)
 * already belongs to, so a domain is never split between a heading and "Other".
 * One group, or none, returns a single unnamed group: a lone heading adds nothing.
 */
export function groupRegistryRows<T extends Pick<SettingsRegistryItem, "id" | "group">>(rows: readonly T[]): Array<{ group: string; rows: T[] }> {
  const byDomain = new Map<string, string>();
  for (const row of rows) {
    const domain = row.id.split(".", 1)[0]!;
    if (row.group && !byDomain.has(domain)) byDomain.set(domain, row.group);
  }
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = row.group || byDomain.get(row.id.split(".", 1)[0]!) || OTHER_GROUP;
    const list = groups.get(group);
    if (list) list.push(row); else groups.set(group, [row]);
  }
  const result = [...groups].map(([group, list]) => ({ group, rows: list }));
  // "Other" goes last; a lone group needs no heading.
  result.sort((a, b) => Number(a.group === OTHER_GROUP) - Number(b.group === OTHER_GROUP));
  return result.length <= 1 ? [{ group: OTHER_GROUP, rows: [...rows] }] : result;
}
