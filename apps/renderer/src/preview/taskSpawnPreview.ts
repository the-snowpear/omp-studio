import type { RuntimeViewResultMap } from "@omp-studio/studio-protocol";

export const PREVIEW_TASK_SPAWN_OPTIONS: RuntimeViewResultMap["agent.spawn.options.read"] = {
  stepsAdvertised: true,
  autoParallel: "off",
  effortSelection: true,
  modelSelection: true,
  maxEffort: "max",
  models: [
    { selector: "anthropic/claude-sonnet-4-5", name: "Claude Sonnet", thinkingLevels: ["low", "medium", "high"] },
    { selector: "openai-codex/gpt-6-astra", name: "GPT-6 Astra", thinkingLevels: ["low", "medium", "high", "xhigh"] },
  ],
};
