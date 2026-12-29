import type { AgentModelInspection } from "@omp-studio/studio-protocol";

const LEVELS = ["off", "auto", "low", "medium", "high", "xhigh"];

/** Selector and the level it works at, for the agents of the shared demo story. */
const STORY_THINKING: Record<string, readonly [configured: string, effective: string]> = {
  "agent-019fcb17": ["medium", "medium"],
  "agent-019fcb20": ["auto", "xhigh"],
  "advisor-019fab10": ["xhigh", "xhigh"],
};

export function previewAgentModel(agentId: string, model = "anthropic/claude-opus-4.1", saved = false): AgentModelInspection {
  const selector = model.includes("/") ? model : `openai/${model}`;
  const common = { agentId, selectedModel: selector, candidates: [selector, "openai/gpt-5"], candidatesTruncated: false };
  if (saved) return { ...common, source: "saved", configuredThinking: "high" };
  const [configuredThinking, effectiveThinking] = STORY_THINKING[agentId] ?? ["auto", "high"];
  return {
    ...common, source: "live", servingModel: selector, usingFallback: false, controllable: true, configuredThinking, effectiveThinking,
    models: [{ selector, name: selector.split("/").at(-1)! }, { selector: "openai/gpt-5", name: "GPT-5" }], thinkingLevels: LEVELS,
  };
}
