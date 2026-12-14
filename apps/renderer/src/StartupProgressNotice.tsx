import { useLayoutEffect, useRef, useSyncExternalStore, type ComponentProps } from "react";
import { useI18n } from "./i18n";
import { RuntimeLossBanner } from "./RuntimeLossBanner";
import { StatusNotice } from "./StatusNotice";
import { getStartupView, startupNoticeVisible, subscribeStartupView } from "./startupProgress";
import { describeStartup, updateStartupMeter } from "./startupPresentation";
import { useExecutionTarget } from "./workspaces/ExecutionTargets";

export function HeaderRuntimeNotice(props: ComponentProps<typeof RuntimeLossBanner>) {
  const active = useSyncExternalStore(subscribeStartupView, startupNoticeVisible);
  const local = useExecutionTarget().id === null;
  if (active && local && props.runtime?.status === "connecting") return null;
  return <RuntimeLossBanner {...props} />;
}

function StartupMeter({ label, stepLabel, step, percent }: {
  label: string; stepLabel: string; step: number | undefined; percent: number | undefined;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    updateStartupMeter(ref.current!, label, stepLabel, step, percent);
  }, [label, stepLabel, step, percent]);
  return <div ref={ref} className="startup-meter" role="progressbar" />;
}

export function StartupProgressNotice() {
  const view = useSyncExternalStore(subscribeStartupView, getStartupView);
  const zh = useI18n().resolvedLanguage === "zh";
  if (!startupNoticeVisible()) return null;
  const phase = describeStartup(view, zh);
  const label = [view.demo ? (zh ? "演示" : "Demo") : "", phase.value, phase.label].filter(Boolean).join(" · ");
  return <div className="startup-notice">
    <StatusNotice tone="busy" noticeKey="local-startup" zh={zh} label={label}
      title={phase.title || (zh ? "本机运行环境" : "Local runtime")}
      detail={<>{phase.label}{phase.value && ` · ${phase.value}`}
        {phase.elapsed && <><br />{phase.percent !== undefined && phase.stepLabel && `${phase.stepLabel} · `}{phase.elapsed}</>}</>}
      footer={<>
        <StartupMeter {...phase} />
        {phase.elapsed && <ol className="startup-steps">{phase.details().map((item, index, items) =>
          <li key={index} aria-current={index === items.length - 1 ? "step" : undefined}>{item}</li>)}</ol>}
      </>}
    />
  </div>;
}
