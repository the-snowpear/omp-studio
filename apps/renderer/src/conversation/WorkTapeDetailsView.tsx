import { useState } from "react";
import type { ShellProgramStep, WorkTapeDetails } from "@omp-studio/studio-protocol";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { formatElapsed } from "../client/Runtime195Context";
import "../client/runtime195.css";
import "./workTape.css";

const STATUS_TONE: Record<ShellProgramStep["status"], string> = { queued: "", running: "blue", completed: "green", failed: "red", aborted: "amber" };

/**
 * Work Tape for a shell or eval call: the program chain collapses to one title
 * (`git status → rg → sed`) and opens to one row per step, with the active
 * step marked live. Eval helper calls, the waiting phase and the count of
 * changes left out sit underneath.
 */
export function WorkTapeDetailsView({ tape, defaultOpen = false }: { tape: WorkTapeDetails; defaultOpen?: boolean }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(defaultOpen);
  const chain = tape.programChain ?? [];
  const active = tape.activeStep;
  const title = chain.length ? summarizeChain(chain) : undefined;
  const failed = chain.filter(step => step.status === "failed").length;
  if (!chain.length && !tape.evalHelpers?.length && !tape.waitingPhase && !tape.changesOmitted) return null;
  return <div className="wt">
    {chain.length ? <>
      <button type="button" className="wt-title" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        <Icon name="chevron-r" extra={`xs wt-chevron${open ? " open" : ""}`} />
        <span className="wt-chain mono">{title}</span>
        <span className="wt-count">{t("r195.tape.steps", { count: chain.length })}</span>
        {failed ? <span className="r195-pill red">{t("r195.tape.failed", { count: failed })}</span> : null}
        {active?.status === "running" ? <span className="wt-live"><span className="wt-dot" />{active.program}</span> : null}
      </button>
      {open ? <ol className="wt-steps">
        {chain.map(step => {
          const isActive = active !== undefined && step.index === active.index;
          return <li key={step.index} className={`wt-step${isActive ? " active" : ""} ${step.status}`}>
            <span className={`wt-step-dot ${STATUS_TONE[step.status]}`} aria-hidden />
            <span className="wt-step-program">{step.program}</span>
            <code className="wt-step-command" title={step.command}>{step.command}</code>
            <span className="wt-step-meta">
              {step.exitCode !== undefined && step.exitCode !== 0 ? <span className="wt-exit">{t("r195.tape.exit", { code: step.exitCode })}</span> : null}
              {step.durationMs !== undefined ? formatElapsed(step.durationMs) : step.status === "running" ? t("r195.tape.running") : step.status === "queued" ? t("r195.tape.queued") : null}
            </span>
          </li>;
        })}
      </ol> : null}
    </> : null}
    {tape.evalHelpers?.length ? <details className="wt-helpers">
      <summary>{t("r195.tape.helpers", { count: tape.evalHelpers.length })}</summary>
      <ul>{tape.evalHelpers.map((helper, index) => <li key={`${helper.cell}:${index}`} className={helper.error ? "error" : ""}>
        <span className="wt-cell">#{helper.cell}</span><span className="mono">{helper.op}{helper.target ? `(${helper.target})` : ""}</span>
        {helper.error ? <span className="wt-helper-error">{helper.error}</span> : helper.result ? <span className="muted">{helper.result}</span> : null}
      </li>)}</ul>
    </details> : null}
    {tape.waitingPhase ? <p className="wt-waiting"><span className="wt-dot amber" />{t("r195.tape.waiting", { phase: tape.waitingPhase })}{tape.waitingAgentIds?.length ? ` · ${t("r195.tape.waitingAgents", { count: tape.waitingAgentIds.length })}` : ""}</p> : null}
    {tape.changesOmitted ? <p className="wt-omitted">{t("r195.tape.omitted", { count: tape.changesOmitted, total: tape.changedFilesCount ?? tape.changesOmitted })}</p> : null}
  </div>;
}

/** `git status → rg → sed ×3`: repeated adjacent programs collapse with a count. */
export function summarizeChain(chain: readonly ShellProgramStep[], limit = 5): string {
  const runs: Array<{ program: string; count: number }> = [];
  for (const step of chain) {
    const last = runs[runs.length - 1];
    if (last && last.program === step.program) last.count++;
    else runs.push({ program: step.program, count: 1 });
  }
  const shown = runs.slice(0, limit).map(run => run.count > 1 ? `${run.program} ×${run.count}` : run.program);
  if (runs.length > limit) shown.push(`+${runs.length - limit}`);
  return shown.join(" → ");
}
