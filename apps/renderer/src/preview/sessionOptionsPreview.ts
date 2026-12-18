import type { ModelPresetEdits, PendingCompaction, ModelPresetRow, SamplingReadModel, SessionSpeedState, SessionWarmingState } from "@omp-studio/studio-protocol";
export const PREVIEW_SAMPLING: SamplingReadModel = {
  sessionId: "preview-sampling",
  temperature: { authored: 0.8, effective: 0.8, inherited: 0.4 },
  topP: { authored: null, effective: 0.95, inherited: 0.95 },
  topK: { authored: null, effective: null, inherited: null },
};
export const PREVIEW_PRESET_OVERRIDES = { roles: { task: "anthropic/claude-opus-4.1" }, thinking: "high" };
export const PREVIEW_PRESET_EDITS: ModelPresetEdits = {
  name: "everyday", roles: Object.keys(PREVIEW_PRESET_OVERRIDES.roles), thinking: PREVIEW_PRESET_OVERRIDES.thinking,
};
export const PREVIEW_PENDING_COMPACTION: PendingCompaction = {
  id: "preview-cold", method: "shake", reason: "model-switch", targetTokens: 8192, contextTokens: 38600, thresholdTokens: 32000,
};
export const PREVIEW_MODEL_PRESETS: ModelPresetRow[] = [
  { name: "everyday", source: "global", active: true, roles: { default: "anthropic/claude-haiku-4.5", smol: "anthropic/claude-haiku-4.5", task: "anthropic/claude-haiku-4.5", commit: "anthropic/claude-haiku-4.5", judge: "anthropic/claude-opus-4.1" }, thinking: "medium" },
  { name: "frugal", source: "global", active: false, roles: { default: "openai/gpt-5-mini", smol: "openai/gpt-5-nano", task: "openai/gpt-5-mini" }, thinking: "low" },
  { name: "review", source: "project", active: false, roles: { default: "anthropic/claude-opus-4.1", plan: "anthropic/claude-opus-4.1:xhigh", task: "anthropic/claude-haiku-4.5", judge: "anthropic/claude-opus-4.1" }, thinking: "high" },
];
export const PREVIEW_SPEED: SessionSpeedState = { model: "anthropic/claude-opus-4.1", selected: "normal", supported: ["normal", "fast", "ultrafast", "slow"], fastActive: false, fastStatus: "off", fastAccounts: { eligible: 1, total: 2 }, slowEnabled: false, slowScope: "session" };
export const PREVIEW_WARMING: SessionWarmingState = { mode: "off", source: "runtime", state: "inactive" };
