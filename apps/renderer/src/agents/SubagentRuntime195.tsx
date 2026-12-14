import type { StudioAgentSnapshot } from "@omp-studio/studio-protocol";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { formatElapsed } from "../client/Runtime195Context";
import { useNow } from "../client/useNow";
import "../client/runtime195.css";
import "../conversation/workTape.css";
import "./subagentRuntime195.css";

const CAPABILITY_KEYS = ["canSteer", "canFollowUp", "canKill", "canRevive"] as const;

/** Header badges for a v19.5.0 subagent: extension source and an automatic retry in flight. */
export function SubagentSourceBadges({ agent }: { agent: StudioAgentSnapshot | undefined }) {
  const { t } = useI18n();
  if (!agent) return null;
  return <>
    {agent.source === "extension" ? <span className="r195-pill amber" data-tip={t("r195.sub.extensionTip", { name: agent.extensionName ?? agent.extensionId ?? "" })}>
      <Icon name="puzzle" extra="xs" />{agent.extensionName ?? t("r195.sub.extension")}
    </span> : null}
    {agent.retry ? <SubagentRetryBadge retry={agent.retry} /> : null}
  </>;
}

function SubagentRetryBadge({ retry }: { retry: NonNullable<StudioAgentSnapshot["retry"]> }) {
  const { t } = useI18n();
  const now = useNow(true, 1000);
  const wait = Math.max(0, retry.nextRetryAt - now);
  return <span className="r195-pill amber sub-retry" role="status" data-tip={retry.errorSummary}>
    <span className="wt-dot amber" aria-hidden />
    {wait > 0 ? t("r195.sub.retryIn", { attempt: retry.attempt, max: retry.maxAttempts, wait: formatElapsed(wait) }) : t("r195.sub.retrying", { attempt: retry.attempt, max: retry.maxAttempts })}
  </span>;
}

/** Details column sections: completion, shared task context and why actions are off. */
export function SubagentRuntimeSections({ agent }: { agent: StudioAgentSnapshot | undefined }) {
  const { t } = useI18n();
  if (!agent) return null;
  const reasons = agent.capabilities?.disabledReasons ?? {};
  const disabled = CAPABILITY_KEYS.filter(key => agent.capabilities?.[key] === false || reasons[key] !== undefined);
  const extra = Object.keys(reasons).filter(key => !(CAPABILITY_KEYS as readonly string[]).includes(key));
  return <>
    {typeof agent.completionPercent === "number" ? <section className="agent-detail-section sub-progress">
      <h3>{t("r195.sub.progress")}</h3>
      <div className="sub-progress-row">
        <div className="sub-progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(agent.completionPercent)} aria-label={t("r195.sub.progress")}>
          <span style={{ width: `${Math.max(0, Math.min(100, agent.completionPercent))}%` }} />
        </div>
        <strong>{Math.round(agent.completionPercent)}%</strong>
      </div>
      {agent.stage ? <p className="muted small">{agent.stage}</p> : null}
    </section> : null}
    {agent.retry?.errorSummary ? <section className="agent-detail-section"><h3>{t("r195.sub.retryTitle")}</h3><p className="sub-retry-error">{agent.retry.errorSummary}</p></section> : null}
    {agent.sharedContext ? <details className="agent-detail-section sub-shared">
      <summary><h3>{t("r195.sub.shared")}</h3><span className="muted small">{t("r195.sub.sharedHint", { chars: agent.sharedContext.length.toLocaleString() })}</span></summary>
      <pre className="sub-shared-body">{agent.sharedContext}</pre>
    </details> : null}
    {disabled.length || extra.length ? <section className="agent-detail-section">
      <h3>{t("r195.sub.limits")}</h3>
      <ul className="sub-limits">
        {disabled.map(key => <li key={key}><Icon name="lock" extra="xs" /><span className="sub-limit-name">{t(`r195.sub.cap.${key}`)}</span><span className="muted">{reasons[key] ?? t("r195.sub.unsupported")}</span></li>)}
        {extra.map(key => <li key={key}><Icon name="lock" extra="xs" /><span className="sub-limit-name mono">{key}</span><span className="muted">{reasons[key]}</span></li>)}
      </ul>
    </section> : null}
  </>;
}

/** Compact marks beside a roster name: extension source and a pending retry. */
export function SubagentRosterMarks({ agent }: { agent: StudioAgentSnapshot }) {
  const { t } = useI18n();
  if (agent.source !== "extension" && !agent.retry) return null;
  return <span className="sub-roster-marks">
    {agent.source === "extension" ? <span className="sub-roster-mark" role="img" aria-label={t("r195.sub.extensionTip", { name: agent.extensionName ?? agent.extensionId ?? "" })} data-tip={t("r195.sub.extensionTip", { name: agent.extensionName ?? agent.extensionId ?? "" })}><Icon name="puzzle" extra="xs" /></span> : null}
    {agent.retry ? <span className="sub-roster-mark is-retry" role="img" aria-label={t("r195.sub.retrying", { attempt: agent.retry.attempt, max: agent.retry.maxAttempts })} data-tip={t("r195.sub.retrying", { attempt: agent.retry.attempt, max: agent.retry.maxAttempts })}><span className="wt-dot amber" /></span> : null}
  </span>;
}
