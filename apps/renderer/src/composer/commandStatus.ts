import type { GoalState, SessionSpeedState, StudioSpeed } from "@omp-studio/studio-protocol";

export const speedLabels: Record<StudioSpeed, string> = {
  normal: "Normal",
  fast: "Fast",
  ultrafast: "Ultrafast",
  slow: "Slow",
};

export function serviceSpeedStatus({ selected, preferred }: SessionSpeedState, zh: boolean): string {
  const active = speedLabels[selected];
  const current = zh ? `当前服务档位为 ${active}` : `Current service speed is ${active}`;
  if (!preferred || selected === preferred) return current;
  return zh ? `${current}，偏好为 ${speedLabels[preferred]}` : `${current} (preferred ${speedLabels[preferred]})`;
}

export function goalStatus(goal: GoalState | undefined, zh: boolean): string {
  if (!goal || goal.status === "off") return zh ? "当前会话没有目标" : "No goal set in this session";
  const labels = zh ? { active: "进行中", paused: "已暂停", complete: "已完成" }
    : { active: "Active", paused: "Paused", complete: "Complete" };
  const used = goal.tokensUsed ?? 0;
  const usage = goal.tokenBudget === undefined ? `${used} tokens` : `${used} / ${goal.tokenBudget} tokens`;
  return [labels[goal.status], usage, goal.objective].filter(Boolean).join(" · ");
}
