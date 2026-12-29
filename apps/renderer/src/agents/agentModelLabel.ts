import type { RosterAgent } from "../conversation/persistedSessionAgents";

type ModelSource = Pick<RosterAgent, "hasLiveSession" | "modelFromHistory">;

export function agentModelLabel(agent: ModelSource | undefined, zh: boolean): string {
  if (!agent?.hasLiveSession || agent.modelFromHistory) return zh ? "最近记录模型" : "Last recorded model";
  return zh ? "实际模型" : "Actual model";
}

export function agentModelTitle(agent: ModelSource | undefined, model: string | undefined, zh: boolean): string {
  return model?.trim() ? `${agentModelLabel(agent, zh)}: ${model}` : (zh ? "模型未知" : "Unknown model");
}
