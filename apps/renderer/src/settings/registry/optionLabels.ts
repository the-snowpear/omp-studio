const OPTION_LABELS: Readonly<Record<string, readonly [string, string]>> = {
  auto: ["自动", "Auto"], on: ["开启", "On"], off: ["关闭", "Off"], none: ["无", "None"], default: ["默认", "Default"],
  all: ["一次处理全部", "All at once"], "one-at-a-time": ["一次处理一条", "One at a time"], immediate: ["立即", "Immediately"], wait: ["当前工具完成后", "After the current tool"],
  detailed: ["详细", "Detailed"], concise: ["简洁", "Concise"], hidden: ["隐藏", "Hidden"], strict: ["严格", "Strict"],
  double: ["短时间内按两次", "Press twice"], confirm: ["显示确认对话框", "Ask for confirmation"], active: ["仅当前模型", "Active model only"],
  low: ["低", "Low"], med: ["中", "Medium"], medium: ["适中", "Balanced"], high: ["高", "High"], max: ["最高", "Maximum"],
  minimal: ["最低", "Minimal"], xhigh: ["极高", "Extra high"], priority: ["优先", "Priority"], friendly: ["友好", "Friendly"], pragmatic: ["务实", "Pragmatic"],
  local: ["本地", "Local"], global: ["全局", "Global"], "per-project": ["按项目", "Per project"], "per-project-tagged": ["按项目并共享召回", "Per project with shared recall"],
  prompt: ["询问", "Prompt"], compact: ["压缩", "Compact"], reset: ["新会话", "New session"], branch: ["分支合并", "Branch merge"], patch: ["补丁", "Patch"],
  ladder: ["阶梯等待", "Ladder"], "1m": ["1 分钟", "1 minute"], "5m": ["5 分钟", "5 minutes"], "15m": ["15 分钟", "15 minutes"], "30m": ["30 分钟", "30 minutes"], "1h": ["1 小时", "1 hour"],
  manual: ["手动", "Manual"], disabled: ["禁用", "Disabled"], enabled: ["启用", "Enabled"], inherit: ["继承", "Inherit"],
};
const SETTING_OPTION_LABELS: Readonly<Record<string, Readonly<Record<string, readonly [string, string]>>>> = {
  "loop.mode": { prompt: ["重复提示", "Repeat prompt"], compact: ["压缩后重复", "Compact and repeat"] },
  textVerbosity: { none: ["不指定", "None"], low: ["简洁", "Concise"], high: ["详细", "Detailed"] },
  "mnemopi.scoping": { local: ["本地摘要", "Local summaries"] },
};

export function registryOptionLabel(value: string, language: "zh" | "en", fallback = value, settingId?: string): string {
  const labels = settingId ? SETTING_OPTION_LABELS[settingId]?.[value] : undefined;
  return (labels ?? OPTION_LABELS[value])?.[language === "zh" ? 0 : 1] ?? fallback;
}
