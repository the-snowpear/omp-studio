import type { GoalState, SessionSpeedState, StudioSpeed, TextToolModelState } from "@omp-studio/studio-protocol";

export function textToolStatus(state: TextToolModelState, zh: boolean): string {
  if (state.nativeOnly) return zh ? "服务支持原生工具调用，不能开启文本调用。" : "This host supports native tools. Text calls cannot be enabled.";
  const value = state.enabled ? zh ? "已允许（高风险）" : "Allowed (high risk)" : zh ? "已关闭" : "Off";
  const reason = state.override !== null ? zh ? "此模型的设置" : "Model override"
    : state.configured ? zh ? "继承用户设置" : "Inherited user setting"
    : state.madeNativeCall ? zh ? "已使用过原生工具" : "Has used native tools"
    : zh ? "默认拒绝" : "Blocked by default";
  return `${value} · ${reason}`;
}

export const speedLabels: Record<StudioSpeed, string> = {
  normal: "Normal",
  fast: "Fast",
  ultrafast: "Ultrafast",
  slow: "Slow",
};

/** A provider-managed fast tier is effective but not a selectable session override. */
export function speedChoices(speed: SessionSpeedState | undefined) {
  const managed = !!speed?.fastActive && !speed.supported.includes(speed.selected);
  const options: readonly StudioSpeed[] = managed ? [speed.selected] : speed?.supported ?? ["normal"];
  return { managed, options, disabled: !speed?.model || options.length < 2 };
}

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
