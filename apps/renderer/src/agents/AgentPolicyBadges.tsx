import type { StudioAgentSnapshot } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import "./agentPolicies.css";

export type AgentPolicies = Pick<StudioAgentSnapshot, "memoryDisabled" | "effectiveMaxEffort" | "peerMessagingEnabled">;

/** Missing policy metadata stays unknown rather than inventing an enabled default. */
export function AgentPolicyBadges({ agent }: { agent: AgentPolicies | undefined }) {
  const { t } = useI18n();
  if (!agent || (!agent.memoryDisabled && !agent.effectiveMaxEffort && agent.peerMessagingEnabled === undefined)) return null;
  return <div className="agent-policy-badges" role="group" aria-label={t("agentControl.policies")}>
    {agent.memoryDisabled ? <span className="chip gray xs" data-tip="memory: false">{t("agentControl.memoryDisabled")}</span> : null}
    {agent.effectiveMaxEffort ? <span className="chip gray xs" data-tip="task.maxEffortByModel">{t("agentControl.maxEffort", { effort: agent.effectiveMaxEffort })}</span> : null}
    {agent.peerMessagingEnabled !== undefined ? <span className="chip gray xs" data-tip="task.peerMessaging">{t(agent.peerMessagingEnabled ? "agentControl.messagingOn" : "agentControl.messagingOff")}</span> : null}
  </div>;
}
