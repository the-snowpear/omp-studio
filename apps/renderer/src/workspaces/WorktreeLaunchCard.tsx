import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { WorktreeBase, WorktreeCreateStatus } from "@omp-studio/studio-protocol";
import { formatElapsed } from "../conversation/activityStatus";
import { useSurfaceDocument } from "../dock/SurfaceContext";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { motionMs } from "../motion";
import { Callout } from "./StatusBits";
import "./worktreeLaunchCard.css";

export interface WorktreeLaunchState {
  phase: WorktreeCreateStatus["phase"] | "registering" | "opening-session" | "ready" | "cancelling" | "warning";
  startedAt: number;
  phases: readonly WorktreeLaunchState["phase"][];
  base?: WorktreeBase;
  sourceBranch?: string;
  project?: string;
  branch?: string;
  directory?: string;
  keepChanges?: boolean;
  completed?: number;
  total?: number;
  hook?: WorktreeCreateStatus["hook"];
  error?: string;
}

interface WorktreeLaunchCardProps {
  state: WorktreeLaunchState;
  onCancel?: () => void;
  onContinueHere?: () => void;
  onRetry?: () => void;
  onProceed?: () => void;
}

function phaseLabel(phase: WorktreeLaunchState["phase"], zh: boolean): string {
  switch (phase) {
    case "unknown": return zh ? "正在确认创建状态" : "Checking worktree status";
    case "preparing": return zh ? "准备工作区" : "Preparing workspace";
    case "checking-out": return zh ? "检出文件" : "Checking out files";
    case "running-hook": return zh ? "运行初始化钩子" : "Running setup hook";
    case "refreshing": return zh ? "刷新技能和命令" : "Refreshing skills and commands";
    case "created": return zh ? "工作树已创建" : "Worktree created";
    case "registering": return zh ? "登记工作区" : "Registering workspace";
    case "opening-session": return zh ? "打开会话" : "Opening session";
    case "ready": return zh ? "工作树已就绪" : "Worktree ready";
    case "cancelling": return zh ? "正在取消" : "Cancelling";
    case "cancelled": return zh ? "已取消工作树准备" : "Worktree setup cancelled";
    case "warning": return zh ? "工作树初始化有警告" : "Worktree setup warning";
    case "failed": return zh ? "工作树准备失败" : "Worktree setup failed";
  }
}

function measuredProgress({ completed, total }: WorktreeLaunchState) {
  if (completed === undefined || total === undefined || !Number.isFinite(total) || total <= 0
    || !Number.isFinite(completed) || completed < 0 || completed > total) return undefined;
  return { fraction: completed / total, percent: Math.floor(completed * 100 / total) };
}

function Elapsed({ startedAt, running }: { startedAt: number; running: boolean }) {
  const { resolvedLanguage } = useI18n();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running, startedAt]);
  return <span className="wt-launch-elapsed" role="timer" aria-label={resolvedLanguage === "zh" ? "耗时" : "Elapsed time"}>{formatElapsed(now - startedAt)}</span>;
}

function LaunchDetails({ state }: { state: WorktreeLaunchState }) {
  const { resolvedLanguage, t } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { base, branch, directory, keepChanges, hook } = state;
  const refreshed = hook?.refreshed;
  return <div className="wt-launch-details">
    <dl className="wt-launch-fields">
      {base && <>
        <dt>{zh ? "基准" : "Base"}</dt>
        <dd><code>{base.kind === "head" ? state.sourceBranch || "HEAD" : base.name}</code> · <code>{base.expectedOid.slice(0, 7)}</code></dd>
      </>}
      {branch && <><dt>{zh ? "新分支" : "New branch"}</dt><dd><code>{branch}</code></dd></>}
      {directory && <><dt>{zh ? "目录" : "Directory"}</dt><dd><code>{directory}</code></dd></>}
      {keepChanges !== undefined && <><dt>{zh ? "复制未提交的修改" : "Copy uncommitted changes"}</dt><dd>{t(keepChanges ? "common.yes" : "common.no")}</dd></>}
      {hook && <>
        <dt><code>post-checkout</code></dt>
        <dd>{t(hook.state === "succeeded" ? "common.completed" : hook.state === "failed" ? "common.failed" : "common.warning")} · {(hook.durationMs / 1000).toFixed(1)} s</dd>
        {refreshed && <><dt>{zh ? "刷新结果" : "Discovered"}</dt><dd>{zh ? `${refreshed.skillsCount} 个技能 · ${refreshed.commandsCount} 个命令` : `${refreshed.skillsCount} skills · ${refreshed.commandsCount} commands`}</dd></>}
      </>}
    </dl>
    {hook?.warnings.map((warning, index) => <Callout key={index} tone="warn" role="note">{warning}</Callout>)}
  </div>;
}

function ContinueHere({ project, source, onConfirm }: {
  project: string | undefined;
  source: string | undefined;
  onConfirm: () => void;
}) {
  const { resolvedLanguage, t } = useI18n();
  const zh = resolvedLanguage === "zh";
  const doc = useSurfaceDocument();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (!open) return;
    const element = dialog.current!;
    const opener = trigger.current;
    if (element.showModal) element.showModal();
    else element.open = true;
    element.querySelector("button")?.focus();
    return () => {
      element.close?.();
      if (opener?.isConnected) opener.focus();
    };
  }, [doc, open]);
  return <>
    <button ref={trigger} type="button" className="btn" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      {zh ? "不使用工作树" : "Continue without worktree"}
    </button>
    {open && createPortal(<dialog ref={dialog} className="wt-launch-confirm" aria-modal="true" aria-labelledby={id} aria-describedby={`${id}-summary`}
      onCancel={event => { event.preventDefault(); setOpen(false); }}
      onKeyDown={event => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        event.preventDefault();
        setOpen(false);
      }}>
      <h2 id={id}>{zh ? "不使用工作树？" : "Continue without a worktree?"}</h2>
      <div id={`${id}-summary`}>
        <p>{zh ? "对话将在原工作区继续，修改会直接应用到这里。已创建的工作树将保留。" : "The conversation will continue in the original workspace. Changes will apply there directly. Any worktree already created will be kept."}</p>
        <dl className="wt-launch-fields">
          <dt>{zh ? "源项目" : "Source project"}</dt><dd>{project || t("common.unavailable")}</dd>
          <dt>{zh ? "当前分支" : "Current branch"}</dt><dd><code>{source || t("common.unavailable")}</code></dd>
        </dl>
      </div>
      <footer className="wt-launch-actions">
        <button type="button" className="btn outline" onClick={() => setOpen(false)}>{t("common.back")}</button>
        <button type="button" className="btn primary" onClick={() => { setOpen(false); onConfirm(); }}>{zh ? "确认在原工作区继续" : "Confirm and continue here"}</button>
      </footer>
    </dialog>, doc.body)}
  </>;
}

export function WorktreeLaunchCard(props: WorktreeLaunchCardProps) {
  return <LaunchProgress key={props.state.startedAt} {...props} />;
}

function LaunchProgress({ state, onCancel, onContinueHere, onRetry, onProceed }: WorktreeLaunchCardProps) {
  const { resolvedLanguage, t } = useI18n();
  const zh = resolvedLanguage === "zh";
  const id = useId();
  const { phase, phases, branch, project } = state;
  const [expanded, setExpanded] = useState(false);
  const [enter] = useState(() => phase === "preparing" && Date.now() - state.startedAt < motionMs("base"));
  const label = phaseLabel(phase, zh);
  if (phase === "ready") {
    return <div className="wt-launch-ready" role="status"><Icon name="check" />{branch ? `${label} · ${branch}` : label}</div>;
  }

  const failed = phase === "failed", warning = phase === "warning", cancelled = phase === "cancelled";
  const running = !failed && !warning && !cancelled;
  const canAct = !cancelled && phase !== "cancelling";
  const title = running && phase !== "cancelling" ? (zh ? "正在创建工作树" : "Creating worktree") : label;
  const progress = running && canAct ? measuredProgress(state) : undefined;
  // A selected local or remote base is not necessarily the source checkout.
  const source = state.base?.kind === "head" && (!state.sourceBranch || state.sourceBranch === "HEAD")
    ? state.base.expectedOid.slice(0, 7) : state.sourceBranch;
  // The owner may publish the current phase before or together with its history entry.
  const steps = phases.at(-1) === phase ? phases : [...phases, phase];
  const first = expanded ? 0 : Math.max(0, steps.length - 2);
  const note = state.error || (warning && !state.hook ? (zh ? "初始化结果未知" : "Setup result unknown") : undefined);
  return <section className="worktree-launch-card" data-enter={enter || undefined} aria-labelledby={id}>
    <header className="wt-launch-head">
      <Icon name="branch" /><strong id={id}>{title}</strong>
      <Elapsed startedAt={state.startedAt} running={running} />
    </header>
    <span className="sr-only" role="status">{failed ? null : `${zh ? "工作树进度" : "Worktree progress"}: ${label}`}</span>
    <div id={`${id}-steps`} className="wt-launch-steps">
      {steps.map((step, index) => {
        if (index < first) return null;
        if (index === steps.length - 1) {
          return running && <div key={index} className="wt-launch-step" aria-current="step">
            <span className="spinner" aria-hidden="true" />{phase === "cancelling" ? (zh ? "等待当前操作结束" : "Waiting for the current operation to finish") : label}
            {progress && <span className="wt-launch-percent">{progress.percent}%</span>}
          </div>;
        }
        const next = steps[index + 1];
        const interrupted = next === "failed" || next === "cancelled" || next === "cancelling" || step === "unknown";
        const issue = step === "failed" || step === "warning" || (step === "running-hook" && state.hook && state.hook.state !== "succeeded");
        return <div key={index} className="wt-launch-step">
          <Icon name={issue ? "alert" : interrupted ? "info" : "check"} extra="sm" />
          {phaseLabel(step, zh)}
        </div>;
      })}
    </div>
    {running && <div className="wt-launch-track" role="progressbar" aria-label={label} aria-valuenow={progress?.percent}>
      <i style={progress && { transform: `scaleX(${progress.fraction})` }} />
    </div>}
    {failed ? <Callout role="alert" tone="error">{state.error || (onRetry ? (zh ? "无法打开已创建的工作树。" : "Could not open the existing worktree.") : (zh ? "请检查工作区后重试。" : "Check the workspace and try again."))}</Callout>
      : note && <Callout role="note" tone="warn">{note}</Callout>}
    {cancelled && state.directory && <Callout role="note">{zh ? "已保留创建的工作树，可在工作树管理中查看。" : "The worktree was kept. You can find it in the worktree manager."}</Callout>}
    <div hidden={!expanded} id={`${id}-details`}>{expanded && <LaunchDetails state={state} />}</div>
    <footer className="wt-launch-actions">
      <button type="button" className="btn wt-launch-toggle" aria-expanded={expanded} aria-controls={`${id}-steps ${id}-details`} onClick={() => setExpanded(!expanded)}>
        <Icon name="chevron-d" extra="sm" />
        {expanded ? (zh ? "收起详情" : "Hide details") : warning ? (zh ? "查看详情" : "View details") : (zh ? "更多详情" : "More details")}
      </button>
      {canAct && <div className="wt-launch-options">
        {onContinueHere && <ContinueHere key={JSON.stringify([project, source])} project={project} source={source} onConfirm={onContinueHere} />}
        {onCancel && <button type="button" className="btn outline" onClick={() => onCancel()}>{t("common.cancel")}</button>}
        {failed && onRetry && <button type="button" className="btn primary" onClick={() => onRetry()}>{zh ? "重试打开" : "Retry opening"}</button>}
        {warning && onProceed && <button type="button" className="btn primary" onClick={() => onProceed()}>{zh ? "继续对话" : "Continue conversation"}</button>}
      </div>}
    </footer>
  </section>;
}
