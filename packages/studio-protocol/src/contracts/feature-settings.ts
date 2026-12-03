import type { SessionCompactionState } from "./session-compaction.js";
/** Additive settings surface for Runtime 18.10; the published settings payload stays unchanged. */
export const FEATURE_SETTING_KEYS = [
	"providers.webKeyless",
	"disassembler.backend",
	"disassembler.maxOpen",
	"disassembler.idleCloseSec",
	"mcp.builtinTransforms",
	"mcp.evalNamespaces",
	"task.crossInstance",
	"task.agentPrewalkAuto",
	"task.enableLsp",
	"providers.cacheWarming",
	"providers.cacheWarmingStrategy",
	"providers.cacheWarmingCompactPercent",
	"providers.cacheWarmingCompactTokens",
	"mnemopi.recallRelevance",
	"mnemopi.embeddingQueryPrefix",
	"mnemopi.embeddingInputType",
	"tools.intentTracing",
	"live.endpoint",
	"live.apiKey",
	"live.voice",
  "models.noJudge", "models.noSpotlight", "models.offline",
  "find.verifyModel", "find.hitThreshold", "encourageEdits", "commit.enabled", "todo.midRunNudges",
  "shellPath", "bash.allowedEnvVars", "bash.patterns", "ttsr.repeatMode",
  "magicKeywords.enabled", "magicKeywords.chillax",
  "out.enabled",
  "btw.inject",
  "composer.predictionAlternatives",
  "display.shellVisualization",
  "title.refreshAfterPrompts",
  "display.advisorCollapsedLines",
  "task.steps",
  "task.autoParallel",
  "task.perCallModel",
  "task.perCallModelAllow",
  "task.workerThreads",
  "ovnfs.path",
  "prewalk.from",
  "prewalk.into",
  "retry.rateLimitWalksChain",
  "providers.openaiResponsesWebsockets",
  "providers.openai-codex.daybreak",
  "judgment.attemptTimeoutMs",
  "skills.manualSkills",
  "hindsight.globalScope",
  "tools.commands",
  "tools.commandDocs",
  "tools.commandInline",
  "tools.commandNotices",
  "spotlight.experiment.enabled",
  "spotlight.url",
  "spotlight.model",
  "spotlight.thinking",
  "spotlight.timeoutMs",
  "spotlight.experiment.holdout",
  "spotlight.experiment.scoreFree",
  "spotlight.experiment.tools",

  "task.agentAccountPools", "compaction.modelThresholds", "retry.fallbackOn",
  "contextFiles.extra", "task.structured", "bash.gitGuard", "worktree.onStart",
  "worktree.onExit", "composer.predictions", "speech.speed", "tts.localSpeed",
  "gc.compress", "gc.compressAfterDays", "prewalk.auto", "prewalk.autoTarget",
  "async.widgets", "computer.enabled", "computer.display", "computer.maxWidth", "computer.maxHeight",
  "tools.restrictedFolders",
  "computer.takeover", "eval.tools.enabled", "mcp.shared", "mcp.idleStopMinutes",
  "bash.reapBackground", "pty.notify", "todo.backend", "binja.installDir", "binja.python",
  "extensionHandlers.modeControl", "recap.enabled", "recap.idleSeconds",
  "compaction.idleEnabled", "compaction.idleThresholdTokens", "compaction.idleTimeoutSeconds",
  "gc.autoCompress", "session.worktreeScope", "stt.enabled", "stt.language", "stt.submitTrigger",
  "generate_image.enabled", "speechgen.enabled",
] as const;
export type FeatureSettingKey = (typeof FEATURE_SETTING_KEYS)[number];
export type FeatureSettingValue = null | boolean | number | string | FeatureSettingValue[] | { [key: string]: FeatureSettingValue };
export interface FeatureSettingRow {
  key: FeatureSettingKey;
  value: FeatureSettingValue;
  source: "env" | "runtime" | "overlay" | "project" | "global" | "default";
  /** Unmerged authored values for editors of layered rule lists; null means no session override. */
  editableValues?: { global: FeatureSettingValue; session: FeatureSettingValue };
}
export interface PoolAccountOption { provider: string; identityKey: string; label: string }
export type ProviderAccountPools = Record<string, string[]>;
export type AgentAccountPools = Record<string, ProviderAccountPools | null>;
export interface AgentAccountPoolState {
  global: AgentAccountPools;
  effective: AgentAccountPools;
}
export interface CompactionPreview {
  valid: boolean;
  summary?: string;
  window?: number;
  trigger?: number;
  extended: boolean;
}
export type FeatureSettingsOperation =
  | { kind: "session.compaction.get"; sessionId: string }
  | { kind: "session.compaction.set"; sessionId: string; input: string }
  | { kind: "preferences.features.get"; sessionId: string }
  | { kind: "preferences.features.set"; sessionId: string; key: FeatureSettingKey; value: FeatureSettingValue; scope: "session" | "global" }
  | { kind: "preferences.features.clearOverride"; sessionId: string; key: FeatureSettingKey }
  | { kind: "accounts.pool.options"; sessionId: string }
  | { kind: "accounts.pool.get"; sessionId: string }
  | { kind: "accounts.pool.set"; sessionId: string; agent: string; pools: ProviderAccountPools | null }
  | { kind: "models.compaction.preview"; sessionId: string; selector: string; input: string }
  | { kind: "models.compaction.set"; sessionId: string; selector: string; input: string; confirmed?: boolean };
export interface FeatureSettingsResultMap {
  "session.compaction.get": SessionCompactionState;
  "session.compaction.set": SessionCompactionState;
  "preferences.features.get": { settings: FeatureSettingRow[] };
  "preferences.features.set": FeatureSettingRow;
  "preferences.features.clearOverride": FeatureSettingRow;
  "accounts.pool.options": { accounts: PoolAccountOption[]; truncated: boolean };
  "accounts.pool.get": AgentAccountPoolState;
  "accounts.pool.set": AgentAccountPoolState;
  "models.compaction.preview": CompactionPreview;
  "models.compaction.set": { saved: boolean; confirmationRequired: boolean; summary: string };
}
export const FEATURE_SETTINGS_KINDS = ["session.compaction.get", "session.compaction.set", "preferences.features.get", "preferences.features.set", "preferences.features.clearOverride", "accounts.pool.options", "accounts.pool.get", "accounts.pool.set", "models.compaction.preview", "models.compaction.set"] as const;
export const FEATURE_SETTINGS_READ_KINDS = ["session.compaction.get", "preferences.features.get", "accounts.pool.options", "accounts.pool.get", "models.compaction.preview"] as const;
export function isFeatureSettingsKind(kind: string): kind is FeatureSettingsOperation["kind"] {
  return (FEATURE_SETTINGS_KINDS as readonly string[]).includes(kind);
}
