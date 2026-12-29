import { useMemo } from "react";
import { useOwnerRef, useOwnerState } from "../conversationWorkspace/SessionSurface";
import type { BtwAnchor } from "../btw/InlineBtwNote";
import type { BtwSessionApi } from "../btw/useBtwSession";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { sideQuestionInput } from "./serialize";
import type { ComposerSnapshot } from "./types";

export type RunningTarget = "steer" | "aside" | "queue";
type Routing = {
  active: boolean;
  steeringTarget: "steer" | "aside" | undefined;
  canSteer: boolean;
  asideVersion: number;
};

/** Missing target on a legacy snapshot means old Enter behavior, not permission to steer. */
export function runningTargets({ active, steeringTarget, canSteer, asideVersion }: Routing) {
  if (!active) return;
  const aside = asideVersion >= 2 || (asideVersion === 1 && steeringTarget === "aside");
  const steer = canSteer && (steeringTarget !== undefined || asideVersion >= 2);
  if (!steer && !aside) return;
  const preferred: RunningTarget = steeringTarget === "aside" && aside ? "aside"
    : steeringTarget === "steer" && steer ? "steer" : "queue";
  return { preferred, steer, aside, queue: true };
}

function labels(zh: boolean) {
  return zh ? { steer: "直接引导", aside: "旁问", queue: "排队" } : { steer: "Steer", aside: "Aside", queue: "Queue" };
}

function hint(target: RunningTarget, zh: boolean) {
  switch (target) {
    case "steer": return zh ? "交给正在工作的主任务" : "Guide the current task";
    case "aside": return zh ? "单独回答，只把行动请求转交主任务" : "Answer separately and forward only action requests";
    case "queue": return zh ? "等当前任务结束后再发送" : "Send when this task finishes";
  }
}

/** Only plain prompts enter this policy. Commands, addresses, literal text and interactions own their routes. */
export function useRunningSend(options: Routing & { owner: string; btw: BtwSessionApi }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const scope = useMemo(() => ({}), [options.owner, options.active]);
  const [override, setOverride] = useOwnerState<RunningTarget>(scope);
  const asking = useOwnerRef(scope, false);
  const choices = runningTargets(options);
  const target = override ?? choices?.preferred;
  const available = target && choices?.[target];
  const reset = () => setOverride(undefined);
  const unavailable = zh ? "当前发送方式已不可用，请重新选择。草稿已保留。" : "Choose an available destination. Your draft was kept.";
  async function ask(payload: ComposerSnapshot, anchorItemId: string, onTopic: (note: BtwAnchor) => void): Promise<true | string | undefined> {
    if (asking.current) return;
    const side = sideQuestionInput(payload.doc, zh);
    if ("error" in side) return side.error;
    if (!options.btw.askAside) return unavailable;
    asking.current = true;
    try {
      const ok = await options.btw.askAside(side.text, side.images, topicId => onTopic({
        topicId, working: true, question: side.text, anchorItemId, scope: options.owner,
      }));
      if (!ok) return zh ? "旁问未能开始，草稿已保留。" : "Aside could not start. Your draft was kept.";
      return true;
    } finally { asking.current = false; }
  }
  return {
    target, choices, ask, reset,
    select: (next: RunningTarget) => setOverride(next === choices?.preferred ? undefined : next),
    label: target && labels(zh)[target],
    hint: target && (available ? hint(target, zh) : unavailable),
    error: target && !available ? unavailable : undefined,
  };
}

export function RunningSendPicker({ route, focus }: { route: ReturnType<typeof useRunningSend>; focus(): void }) {
  const { t, resolvedLanguage } = useI18n();
  const { preview, marks } = usePreviewMode();
  const zh = resolvedLanguage === "zh";
  const { choices, target } = route;
  if (!target) return null;
  const names = labels(zh);
  return <div className="composer-mode-hint running-send" data-mode={target === "aside" ? "btw" : target}>
    <div className="running-send-choices" role="group" aria-label={zh ? "仅本条消息的发送方式" : "Destination for this message only"}>
      {(["steer", "aside", "queue"] as const).map(value => {
        const enabled = value === "queue" || choices?.[value];
        const tip = !enabled ? (zh ? "当前连接不支持此发送方式" : "Not available on this connection")
          : `${hint(value, zh)}${choices?.preferred === value ? (zh ? " · 默认" : " · Default") : (zh ? " · 仅本次" : " · Once")}`;
        return <button key={value} type="button" disabled={!enabled} aria-pressed={target === value} aria-description={tip}
          data-tip={tip} onMouseDown={event => event.preventDefault()} onClick={() => { route.select(value); focus(); }}>
          {names[value]}
        </button>;
      })}
    </div>
    <span className="composer-mode-text" role="status">{route.hint}</span>
    {preview && marks ? <span className="chip gray xs">{t("common.demo")}</span> : null}
    <span className="composer-mode-key">{target === choices?.preferred ? (zh ? "默认" : "Default") : (zh ? "仅本次" : "Once")}</span>
  </div>;
}
