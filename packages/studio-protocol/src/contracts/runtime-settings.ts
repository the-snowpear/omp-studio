import { GUI_SETTING_KEYS, type GuiSettingsSnapshot } from "./gui-settings.js";
import type { InputPreferences } from "./input-preferences.js";
import type { SessionId } from "./ids.js";

/** Runtime settings intentionally exposed to the Studio Bridge. */
export const STUDIO_RUNTIME_SETTING_KEYS = [
  ...GUI_SETTING_KEYS,
  "modelRoles.judge",
  "claudeResets.autoRedeem5h",
  "claudeResets.autoRedeemWeekly",
  "claudeResets.autoRedeemFable",
  "claudeResets.minBlockedMinutes",
  "claudeResets.keepCredits",
  "claudeResets.salvageHorizonHours",
  "mcp.startupTimeoutMs",
  "ttsr.judge",
  "edit.autoRepair.enabled",
  "features.unexpectedStopDetection",
  "providers.unexpectedStopModel",
  "extendedContext",
  "compaction.asyncEnabled",
  "compaction.methodOrder",
  "providers.openai-codex.codeMode",
  "plan.autosave",
  "plan.autosaveDir",
  "retry.waitForUsageReset",
  "compaction.experimentalContextManagement",
  "task.enableEffort",
  "task.maxEffort",
  "task.agentServiceTierOverrides",
  "providers.autoThinkingMaxEffort",
  "providers.judgmentProvider",
  "images.describeForTextModels",
  "images.questionTimeoutMs",
  "providers.fetch",
  "secrets.enabled",
  "tools.approvalKeys",
  "input.confirmClear",
  "input.confirmExit",
  "input.confirmInterrupt",
  "input.continueShortcuts",
  "paste.largeMenuThreshold",
  "paste.autoFileThreshold",
] as const;

export type StudioRuntimeSettingKey = (typeof STUDIO_RUNTIME_SETTING_KEYS)[number];

export const STUDIO_RUNTIME_UNEXPECTED_STOP_MODES = ["none", "mechanical", "smart"] as const;
export type StudioRuntimeUnexpectedStopMode = (typeof STUDIO_RUNTIME_UNEXPECTED_STOP_MODES)[number];

export const STUDIO_RUNTIME_UNEXPECTED_STOP_MODELS = [
  "online",
  "qwen3-1.7b",
  "llama3.2:3b",
  "gemma-3-1b",
  "qwen2.5-1.5b",
  "lfm2-1.2b",
] as const;
export type StudioRuntimeUnexpectedStopModel = (typeof STUDIO_RUNTIME_UNEXPECTED_STOP_MODELS)[number];

export const STUDIO_RUNTIME_COMPACTION_METHODS = [
  "remote",
  "snapcompact",
  "handoff",
  "soft",
  "shake",
  "spotlight",
  "smolscan",
] as const;
export type StudioRuntimeCompactionMethod = (typeof STUDIO_RUNTIME_COMPACTION_METHODS)[number];

export const STUDIO_RUNTIME_CODE_MODES = ["off", "on", "auto"] as const;
export type StudioRuntimeCodeMode = (typeof STUDIO_RUNTIME_CODE_MODES)[number];

/** Exact schema-backed public values; no arbitrary key/value escapes. */
export interface StudioRuntimeSettingsSnapshot extends GuiSettingsSnapshot, Partial<InputPreferences> {
  "modelRoles.judge"?: string;
  /** Legacy Runtime read-only compatibility; new consent is per governing window. */
  "claudeResets.autoRedeem"?: "unset" | "yes" | "no";
  "codexResets.autoRedeem"?: "unset" | "yes" | "no";
  "claudeResets.autoRedeem5h"?: "unset" | "yes" | "no";
  "claudeResets.autoRedeemWeekly"?: "unset" | "yes" | "no";
  "claudeResets.autoRedeemFable"?: "unset" | "yes" | "no";
  "claudeResets.minBlockedMinutes"?: number;
  "claudeResets.keepCredits"?: number;
  "claudeResets.salvageHorizonHours"?: number;
  "mcp.startupTimeoutMs"?: number;
  "ttsr.judge"?: "auto" | "on" | "off";
  "edit.autoRepair.enabled": boolean;
  "features.unexpectedStopDetection": StudioRuntimeUnexpectedStopMode;
  /** Legacy Runtime snapshot compatibility; new Runtime uses modelRoles.judge. */
  "providers.unexpectedStopModel"?: StudioRuntimeUnexpectedStopModel;
  extendedContext: boolean;
  "compaction.asyncEnabled": boolean;
  "compaction.methodOrder": StudioRuntimeCompactionMethod[];
  "providers.openai-codex.codeMode": StudioRuntimeCodeMode;
  "plan.autosave"?: boolean;
  "plan.autosaveDir"?: string;
  "retry.waitForUsageReset"?: boolean;
  "compaction.experimentalContextManagement"?: boolean;
  "task.enableEffort"?: boolean;
  "task.maxEffort"?: "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
  "task.agentServiceTierOverrides"?: Record<string, "inherit" | "none" | "auto" | "default" | "flex" | "scale" | "priority" | "ultrafast">;
  "providers.autoThinkingMaxEffort"?: "xhigh" | "max";
  "providers.judgmentProvider"?: "auto" | "typesafe" | "llm";
  "images.describeForTextModels"?: boolean;
  "images.questionTimeoutMs"?: number;
  "providers.fetch"?: "auto" | "local" | "parallel" | "firecrawl" | "jina";
  "secrets.enabled"?: "auto" | "on" | "off";
}

export type StudioRuntimeSettingValue = Exclude<StudioRuntimeSettingsSnapshot[StudioRuntimeSettingKey], undefined>;

export interface StudioRuntimeSettingsActivation {
  providerPlanLimits?: Record<string, number>;
  sources?: Partial<Record<StudioRuntimeSettingKey, "env" | "runtime" | "overlay" | "project" | "global" | "default">>;
  configured: Partial<StudioRuntimeSettingsSnapshot>;
  restartRequired: StudioRuntimeSettingKey[];
  hindsightCredential?: { configured: boolean; source: "env" | "runtime" | "overlay" | "project" | "global" | "default" };
  resolvedEditMode?: NonNullable<GuiSettingsSnapshot["edit.mode"]>;
}

type StudioRuntimeSettingSetInputFor<K extends StudioRuntimeSettingKey> = {
  key: K;
  providerId?: K extends "providers.maxInFlightRequests" ? string : never;
  value: Exclude<StudioRuntimeSettingsSnapshot[K], undefined>;
  persist: boolean;
};

/** Correlated client input without the Runtime operation discriminant. */
export type StudioRuntimeSettingSetInput = {
  [K in StudioRuntimeSettingKey]: StudioRuntimeSettingSetInputFor<K>;
}[StudioRuntimeSettingKey];

/** Correlated key/value operation used by `runtime.settings.set`. */
export type StudioRuntimeSettingSetOperation = {
  [K in StudioRuntimeSettingKey]: StudioRuntimeSettingSetInputFor<K> & {
    kind: "runtime.settings.set";
  };
}[StudioRuntimeSettingKey];

export interface StudioRuntimeSettingsGetResult {
  values: Partial<StudioRuntimeSettingsSnapshot>;
  activation?: StudioRuntimeSettingsActivation;
  hindsightStatus?: "ready" | "authentication-failed" | "not-found" | "unavailable" | "inactive";
}

export interface StudioRuntimeSettingsSetResult {
  key: StudioRuntimeSettingKey;
  value: StudioRuntimeSettingValue;
  persisted: boolean;
  effectiveValue?: StudioRuntimeSettingValue;
  restartRequired?: boolean;
}

export interface StudioPlanSaveAndQuitResult {
  saved: true;
  path: string;
  exitedPlan: true;
  /** `failed` means save + Plan exit committed, but new-session creation threw. */
  newSession: "started" | "cancelled" | "failed";
  sessionId?: SessionId;
}

/** Runtime's optional snapshot-only speculation state. */
export type StudioCompactionSpeculation = "idle" | "running" | "armed";
