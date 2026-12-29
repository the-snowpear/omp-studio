import { runtimeText } from "./locale";
import { isSettingsRegistryKind } from "./generated/contracts/settings-registry";
import type { SettingsRegistryOperation, SettingsRegistryScopePolicy } from "./generated/contracts/settings-registry";
export * from "./generated/contracts/settings-registry";

const TERMINAL_ONLY = new Set([
	"theme.dark",
	"theme.light",
	"symbolPreset",
	"colorBlindMode",
	"terminal.showImages",
	"terminal.showProgress",
	"terminal.programStatus",
	"showHardwareCursor",
	"composer.shape",
	"composer.tokenRate",
	"composer.providerIcon",
	"display.shimmer",
	"display.smoothStreaming",
	"display.pinnedAgents",
	"display.subagentLivePreview",
	"display.showTokenUsage",
	"display.showTurnTime",
	"display.cacheMissMarker",
	"display.collapseCompacted",
	"title.icons",
	"task.showResolvedModelBadge",
]);
// These commands run outside the active session and only read persisted settings.
const COMMAND_EXTENSION_SETTINGS = new Set([
	"auth.broker.extensions",
	"auth.gateway.extensions",
	"plugins.doctor.loadExtensions",
]);
// Config-file-only product policies intentionally offered by Studio, not a blanket !ui fallback.
const STUDIO_CONFIG_ONLY = new Set([
	...COMMAND_EXTENSION_SETTINGS,
	"auth.encrypt",
	"auth.broker.url",
	"auth.broker.token",
	"auth.accountPolicies",
	"judgment.attemptTimeoutMs",
	"retry.enabled",
	"retry.baseDelayMs",
	"providers.anthropic.slowMode",
	"providers.antigravity-cli.conversationSweep",
	"session.warnCost",
	"session.maxCost",
	"compaction.modelThresholds",
	"compaction.modelThresholdsEnabled",
	"compaction.reserveTokens",
	"compaction.summaryMaxTokens",
	"compaction.keepRecentTokens",
	"compaction.autoContinue",
	"compaction.remoteEndpoint",
	"compaction.v2RetainedMessageBudget",
	"branchSummary.reserveTokens",
	"sharpshooter.minPromptLength",
	"sharpshooter.intervalMinutes",
	"sharpshooter.injectionTokenLimit",
	"autolearn.minToolCalls",
	"autolearn.maxTurns",
	"enabledExtensions",
	"mnemopi.retainEveryNTurns",
	"mnemopi.recallLimit",
	"mnemopi.recallContextTurns",
	"mnemopi.recallMaxQueryChars",
	"mnemopi.denseMinCosine",
	"mnemopi.injectionTokenLimit",
	"mnemopi.debug",
	"hindsight.bankIdPrefix",
	"hindsight.bankMission",
	"hindsight.retainMission",
	"hindsight.retainEveryNTurns",
	"hindsight.retainOverlapTurns",
	"hindsight.retainContext",
	"hindsight.conversationTags",
	"hindsight.recallBudget",
	"hindsight.recallMaxTokens",
	"hindsight.recallContextTurns",
	"hindsight.recallMaxQueryChars",
	"hindsight.recallTypes",
	"hindsight.debug",
	"hindsight.requestTimeoutMs",
	"hindsight.reflectTimeoutMs",
	"hindsight.recallTimeoutMs",
	"hindsight.retainTimeoutMs",
	"hindsight.mentalModelMaxTokens",
	"hindsight.mentalModelMaxRenderChars",
	"edit.modelVariants",
	"toolInterceptor.rules",
	"find.hitThreshold",
	"launch.persist",
	"launch.ownerNotifications",
	"async.maxJobs",
	"shellPath",
	"shellCommandPrefix",
	"bashInterceptor.patterns",
	"shellMinimizer.settingsPath",
	"shellMinimizer.only",
	"shellMinimizer.except",
	"shellMinimizer.maxCaptureBytes",
	"shellMinimizer.legacyFilters",
	"eval.envPassthrough.names",
	"eval.envPassthrough.prefixes",
	"task.agentSoftRequestBudget",
	"task.maxEffortByModel",
	"task.disabledAgents",
	"task.agentModelOverrides",
	"task.agentMcp",
	"task.agentCacheRetentionOverrides",
	"task.agentSpotlightOverrides",
	"task.agentServiceTierOverrides",
	"task.agentCompactionThresholdOverrides",
	"task.agentAccountPools",
	"task.agentPrewalk",
	"task.agentPrewalkAuto",
	"task.agentAdvisor",
	"skills.manualSkills",
	"mcp.allowedServers",
	"mcp.acpServers",
	"images.urls.options",
	"images.urls.credentials",
	"stt.language",
	"gc.compress",
	"gc.compressAfterDays",
	"gc.autoCompress",
	"spotlight.experiment.find",
	"spotlight.experiment.holdout",
	"spotlight.experiment.scoreFree",
	"spotlight.experiment.tools",
	"spotlight.url",
	"spotlight.model",
	"spotlight.thinking",
	"spotlight.timeoutMs",
	"models.noJudge",
	"models.noSpotlight",
	"models.offline",
]);
export function isStudioRegistrySetting(setting: { readonly id: string; readonly ui?: unknown }): boolean {
	return (
		!setting.id.startsWith("tui.") &&
		!setting.id.startsWith("statusLine.") &&
		!TERMINAL_ONLY.has(setting.id) &&
		(setting.ui !== undefined || STUDIO_CONFIG_ONLY.has(setting.id))
	);
}
export function settingsRegistryScopePolicy(setting: {
	readonly id: string;
	readonly isCredential?: boolean;
}): SettingsRegistryScopePolicy {
	if (
		setting.id === "auth.encrypt" ||
		setting.id === "enabledExtensions" ||
		setting.id === "hindsight.apiToken" ||
		setting.id === "compaction.modelThresholds"
	)
		return "read_only";
	if (
		setting.isCredential ||
		COMMAND_EXTENSION_SETTINGS.has(setting.id) ||
		setting.id === "display.requestStatusDelaySeconds" ||
		setting.id === "tools.textToolCalls" ||
		setting.id === "plan.defaultOnStartup" ||
		setting.id === "telemetry.otlpExportEnabled" ||
		setting.id === "compaction.experimentalContextManagement" ||
		/^(claudeResets|codexResets)\./u.test(setting.id)
	)
		return "global_only";
	return "session_or_global";
}
function invalid(zh: string, en: string): never {
	throw new Error(runtimeText(zh, en));
}
/** Overlay-pure structural boundary; native handle lookup and domain validation run in settings-registry-service. */
export function validateSettingsRegistryOperation(input: unknown): asserts input is SettingsRegistryOperation {
	if (!input || typeof input !== "object" || Array.isArray(input))
		invalid("设置操作必须是对象。", "Expected a settings operation.");
	const row = input as Record<string, unknown>;
	if (typeof row.kind !== "string" || !isSettingsRegistryKind(row.kind))
		invalid("未知设置操作。", "Unknown settings operation.");
	if (typeof row.sessionId !== "string" || !row.sessionId.trim())
		invalid("需要当前会话。", "A current session is required.");
	if (row.kind === "settings.registry.read") {
		if (row.tab !== undefined && typeof row.tab !== "string")
			invalid("设置页签必须是字符串。", "The settings tab must be a string.");
		return;
	}
	if (typeof row.id !== "string" || !row.id.trim()) invalid("此设置不可用。", "This setting is unavailable.");
	const scope = row.scope ?? (row.kind === "settings.override.clear" ? "session" : undefined);
	if (scope !== "session" && scope !== "global")
		invalid("请选择用户配置或当前会话。", "Choose global or session scope.");
	const policy = settingsRegistryScopePolicy({ id: row.id });
	if (policy === "read_only")
		invalid("此设置仅供诊断，不能在 Studio 中修改。", "This diagnostic setting is read-only in Studio.");
	if (policy === "global_only" && scope !== "global")
		invalid("此设置只能保存到用户配置。", "This setting can only be saved globally.");
	if (row.kind === "settings.value.set" && !("value" in row)) invalid("缺少设置值。", "A setting value is required.");
}
