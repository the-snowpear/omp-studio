import type { ModelPresetEdits } from "@omp-studio/studio-protocol";

const THINKING_LABEL: Record<string, [zh: string, en: string]> = {
  off: ["关闭", "Off"], auto: ["自动", "Auto"], inherit: ["继承", "Inherit"],
  minimal: ["极简", "Minimal"], low: ["低", "Low"], medium: ["中", "Medium"],
  high: ["高", "High"], xhigh: ["超高", "Extra high"], max: ["最高", "Max"], persistent: ["持续执行", "Persistent"],
};

export const thinkingLabel = (level: string, zh: boolean) => (THINKING_LABEL[level] ?? [level, level])[zh ? 0 : 1];

export function describePresetEdits(edits: ModelPresetEdits, zh: boolean): string {
  const items: string[] = [];
  if (edits.roles.length) items.push(zh ? `角色 ${edits.roles.join("、")}` : `Roles ${edits.roles.join(", ")}`);
  if (edits.thinking !== undefined) {
    const label = thinkingLabel(edits.thinking, zh);
    items.push(zh ? `默认推理档位 ${label}` : `Default thinking ${label}`);
  }
  return items.join(" · ");
}
