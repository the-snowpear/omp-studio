import type { SettingsRegistryItem } from "@omp-studio/studio-protocol";
import type { ActiveSettingsGroup } from "../catalog";
import { FEATURE_SETTINGS_BY_KEY } from "./featureDefinitions";

const TAB_GROUPS: Readonly<Record<string, ActiveSettingsGroup>> = {
  appearance: "appearance", interaction: "interaction", context: "context", memory: "context",
  files: "files", shell: "files", tools: "files", tasks: "tasks", model: "models", providers: "models",
  voice: "voice", permissions: "permissions", maintenance: "maintenance", general: "general", models: "models",
};
const KEY_GROUPS: Readonly<Record<string, ActiveSettingsGroup>> = {
  "todo.backend": "files", "computer.enabled": "tasks", "computer.display": "tasks", "computer.maxWidth": "tasks", "computer.maxHeight": "tasks", "computer.takeover": "tasks",
  "secrets.enabled": "permissions", "tools.approvalKeys": "permissions", "auth.encrypt": "permissions", "providers.fetch": "files",
  "auth.broker.url": "permissions", "auth.broker.token": "permissions", "auth.accountPolicies": "permissions",
  "toolInterceptor.rules": "permissions", "bashInterceptor.patterns": "permissions", "task.peerMessaging": "tasks",
  "launch.ownerNotifications": "general", "startup.modelScopeNotice": "general", "images.noAutoResize": "interaction",
  "images.questionRouting": "models", "thinkingProgressUpdates": "interaction", "thinkingTitles": "interaction", "speech.cloud": "voice",
  "live.sleepPrevention": "voice", "providers.anthropic.cacheKeepalive": "models", "providers.openaiExternalWebAccess": "models",
  "git.childRepoDiscovery": "files", "ssh.multiplexing": "files", "compaction.modelThresholds": "context",
  "compaction.handoffTimeoutSeconds": "context", "compaction.summaryMaxTokens": "context",
  "telemetry.otlpExportEnabled": "maintenance",
};
const PREFIX_GROUPS: ReadonlyArray<readonly [string, ActiveSettingsGroup]> = [
  ["hindsight.", "context"], ["mnemopi.", "context"], ["memories.", "context"], ["compaction.", "context"],
  ["branchSummary.", "context"], ["contextFiles.", "context"], ["eval.", "files"], ["bash.", "permissions"],
  ["bashInterceptor.", "permissions"], ["toolInterceptor.", "permissions"], ["auth.", "permissions"],
  ["lsp.", "files"], ["edit.", "files"], ["find.", "files"], ["read.", "files"], ["shell", "files"],
  ["task.", "tasks"], ["async.", "tasks"], ["prewalk.", "tasks"], ["worktree.", "tasks"], ["launch.", "tasks"],
  ["speech.", "voice"], ["stt.", "voice"], ["tts.", "voice"], ["live.", "voice"],
  ["gc.", "maintenance"], ["telemetry.", "maintenance"], ["spotlight.", "maintenance"],
  ["providers.", "models"], ["retry.", "models"], ["model", "models"], ["tier.", "models"], ["codexResets.", "models"],
];
const LEGACY_GROUPS: Readonly<Record<string, ActiveSettingsGroup>> = { experimental: "maintenance", auxiliary: "models", shell: "permissions", dictation: "voice" };
const NATIVE_GROUPS: Readonly<Record<string, ActiveSettingsGroup>> = { Approvals: "permissions", Notifications: "general", Power: "general", "Startup & Updates": "general", Computer: "tasks", Speech: "voice", Advisor: "tasks", "Discovery & MCP": "permissions" };
export function settingsRegistryGroup(item: Pick<SettingsRegistryItem, "id" | "tab" | "group">): ActiveSettingsGroup {
  const explicit = KEY_GROUPS[item.id];
  if (explicit) return explicit;
  const legacy = FEATURE_SETTINGS_BY_KEY[item.id];
  if (legacy) return legacy.key === "retry.fallbackOn" ? "models" : legacy.key === "bash.gitGuard" ? "permissions" : LEGACY_GROUPS[legacy.group] ?? TAB_GROUPS[legacy.group] ?? "maintenance";
  const prefix = PREFIX_GROUPS.find(([name]) => item.id.startsWith(name));
  return prefix?.[1] ?? NATIVE_GROUPS[item.group ?? ""] ?? TAB_GROUPS[item.tab] ?? "maintenance";
}

export const registryCustomSettingIds: ReadonlySet<string> = new Set([
  "task.steps", "task.autoParallel", "computer.enabled", "computer.display", "computer.maxWidth", "computer.maxHeight", "computer.takeover",
  "stt.enabled", "stt.language", "stt.submitTrigger", "todo.backend", "spelling.autocomplete",
  // Studio GUI owns unified desktop notification controls in LocalSettings; avoid rendering duplicate CLI-only toggles.
  "completion.notify", "error.notify", "ask.notify",
]);
