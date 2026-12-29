import { checkProviderLimits, effectiveProviderLimits } from "./provider-limits";
import { orderedSettings } from "../../config/all-settings";
import type { AnySetting } from "../../config/registry";
import { acknowledgeDefaultIfTracked, pendingDefaultChanges } from "../../modes/default-changes";
import { cfgStartupSetupWizard } from "../../modes/settings";
import { defaultChangePromptsAllowed } from "../../modes/view-model/setup/wizard";
import type { AgentSession } from "../../session/agent-session";
import { cfgToolsTextToolCalls } from "../../session/context-settings";
import { runtimeText } from "../locale";
import { isStudioRegistrySetting, settingsRegistryScopePolicy } from "../settings-registry-protocol";
import type {
	SettingsRegistryItem,
	SettingsRegistryOperation,
	SettingsRegistryResultMap,
	SettingsRegistryValue,
} from "../generated/contracts/settings-registry";
import type { FeatureSettingKey, FeatureSettingValue } from "../feature-settings-protocol";
import type { AccountResetPolicyKey, AccountResetPolicy } from "../generated/contracts/accounts";
import { sessionAllowsBuiltin } from "./command-manifest-service";
import { StudioFeatureSettingsService } from "./feature-settings-service";
import type { StudioAccountStatusService } from "./account-status-service";
import { SessionControlError } from "./session-control-service";

const COMPUTER_SETTING_KEYS: Readonly<Record<string, true>> = {
	"computer.enabled": true,
	"computer.display": true,
	"computer.maxWidth": true,
	"computer.maxHeight": true,
	"computer.takeover": true,
};
function copyValue(value: unknown): SettingsRegistryValue {
	return (
		value !== null && typeof value === "object" ? structuredClone(value) : (value ?? null)
	) as SettingsRegistryValue;
}

function valueAt(layer: unknown, segments: readonly string[]): SettingsRegistryValue {
	let value = layer;
	for (const segment of segments) {
		if (!value || typeof value !== "object" || !Object.hasOwn(value, segment)) return null;
		value = (value as Record<string, unknown>)[segment];
	}
	return copyValue(value);
}
function inferredTab(id: string): string {
	if (id === "enabledExtensions" || id === "plugins.doctor.loadExtensions") return "permissions";
	if (/^(auth|toolInterceptor|bashInterceptor)\./u.test(id)) return "permissions";
	if (/^(gc|telemetry|spotlight)\./u.test(id)) return "maintenance";
	if (/^(stt|tts|speech|live)\./u.test(id)) return "voice";
	if (/^(compaction|branchSummary|hindsight|mnemopi|memories|memory|sharpshooter|autolearn|contextFiles)\./u.test(id))
		return "context";
	if (/^(task|async|launch|worktree|prewalk)\./u.test(id)) return "tasks";
	if (/^(shell|bash|eval|edit|lsp|find)/u.test(id)) return "files";
	return "models";
}
/** Projects the native registry without duplicating its schema, defaults or setting handles. */
export class StudioSettingsRegistryService {
	readonly #atLaunch = new Map<string, SettingsRegistryValue>();
	readonly #features: StudioFeatureSettingsService;
	readonly #deferred = new Set<string>();
	readonly #accounts: StudioAccountStatusService;
	constructor(
		readonly session: AgentSession,
		accounts: StudioAccountStatusService,
		features?: StudioFeatureSettingsService,
	) {
		this.#features = features ?? new StudioFeatureSettingsService(session);
		this.#accounts = accounts;
		for (const id of ["telemetry.otlpExportEnabled", "compaction.experimentalContextManagement"]) {
			const setting = orderedSettings().find(item => item.id === id);
			if (setting) this.#atLaunch.set(id, setting.get(session.settings) as SettingsRegistryValue);
		}
	}
	#item(
		setting: AnySetting,
		layers = {
			global: this.session.settings.getGlobalSettings(),
			session: this.session.settings.overlayLayers().overrides,
		},
	): SettingsRegistryItem {
		const { definition, ui, id } = setting;
		const textTools = id === cfgToolsTextToolCalls.id;
		const source = setting.provenance(this.session.settings);
		const settings = textTools ? this.session.settings.grantAuthority() : this.session.settings;
		const secret = setting.isCredential;
		const configured = secret
			? null
			: copyValue(
					this.#deferred.has(id)
						? (this.session.settings.underlyingValue(setting) ?? setting.default ?? null)
						: (setting.get(settings) ?? null),
				);
		const effective =
			id === "providers.maxInFlightRequests"
				? effectiveProviderLimits(configured as Record<string, number>)
				: (this.#atLaunch.get(id) ?? configured);
		const options = ui?.options;
		const warning =
			id === "providers.anthropic.dumpRefusals"
				? runtimeText(
						"本地日志可能包含私密请求和回复，分享前请检查内容。",
						"Local logs may contain private requests and replies. Review the contents before sharing.",
					)
				: ui?.warning;
		return {
			id,
			type: setting.type,
			tab: ui?.tab ?? inferredTab(id),
			...(ui?.group ? { group: ui.group } : {}),
			label: ui?.label ?? id,
			description: ui?.description ?? "",
			...(warning ? { warning } : {}),
			defaultValue: secret ? null : copyValue(setting.default),
			...(setting.enumValues ? { values: [...setting.enumValues] } : {}),
			...(Array.isArray(options) ? { options: options.map(option => ({ ...option })) } : {}),
			...(secret
				? {
						secret: true,
						credential: definition.credential === true,
						configured: Boolean(setting.get(this.session.settings)),
					}
				: {}),
			...(ui?.editor ? { editor: ui.editor } : {}),
			...(ui?.ordered ? { ordered: true } : {}),
			effectiveValue: secret ? null : effective,
			configuredValue: secret ? null : configured,
			source: textTools && source === "project" ? setting.provenance(settings) : source,
			scopePolicy: textTools && source === "project" ? "read_only" : settingsRegistryScopePolicy(setting),
			...(textTools && sessionAllowsBuiltin(this.session, "text-tools")
				? {
						textToolModel: this.session.model ? this.session.textToolCallConsent.state(this.session.model) : null,
					}
				: {}),
			...(this.#atLaunch.has(id) ? { restartRequired: effective !== configured } : {}),
			...(!secret
				? {
						editableLayers: {
							global: valueAt(layers.global, setting.segments),
							session: valueAt(layers.session, setting.segments),
						},
					}
				: {}),
		};
	}
	read(tab?: string): SettingsRegistryResultMap["settings.registry.read"] {
		const layers = {
			global: this.session.settings.getGlobalSettings(),
			session: this.session.settings.overlayLayers().overrides,
		};
		return {
			items: orderedSettings()
				.filter(isStudioRegistrySetting)
				.filter(setting => tab === undefined || (setting.ui?.tab ?? inferredTab(setting.id)) === tab)
				.map(setting => this.#item(setting, layers)),
			version: "1",
		};
	}
	async #pendingDefaults() {
		const { settings } = this.session;
		// Studio's interactive settings surface replaces the wizard's terminal, not its opt-outs.
		if (!defaultChangePromptsAllowed({ isTTY: true, setupWizardEnabled: cfgStartupSetupWizard.get(settings) }))
			return [];
		return pendingDefaultChanges(settings);
	}
	async execute(
		operation: SettingsRegistryOperation,
	): Promise<SettingsRegistryItem | SettingsRegistryResultMap["settings.registry.read"]> {
		if (operation.sessionId !== this.session.sessionId)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("设置所属会话已切换。", "The settings session changed."),
			);
		if (operation.kind === "settings.registry.read") {
			const result = this.read(operation.tab);
			for (const { setting, current, copy } of await this.#pendingDefaults()) {
				const item = result.items.find(row => row.id === setting.id);
				if (item && !item.secret && item.scopePolicy !== "read_only") {
					item.defaultChange = { current: copyValue(current), next: item.defaultValue, ...copy };
				}
			}
			return result;
		}
		const setting = orderedSettings().find(item => item.id === operation.id && isStudioRegistrySetting(item));
		if (!setting)
			throw new SessionControlError(
				"INVALID_ARGUMENT",
				runtimeText("此设置不可用。", "This setting is unavailable."),
			);
		const scope = operation.scope ?? "session";
		const policy = settingsRegistryScopePolicy(setting);
		if (policy === "read_only")
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("此设置仅供诊断，不能在 Studio 中修改。", "This diagnostic setting is read-only in Studio."),
			);
		if (policy === "global_only" && scope !== "global")
			throw new SessionControlError(
				"INVALID_ARGUMENT",
				runtimeText("此设置只能保存到用户配置。", "This setting can only be saved globally."),
			);
		if (setting.id === cfgToolsTextToolCalls.id && setting.provenance(this.session.settings) === "project")
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText(
					"项目不能授予文本工具调用权限，请先移除项目中的同名设置。",
					"Projects cannot authorize text tool calls. Remove this setting from the project first.",
				),
			);
		if (operation.review !== undefined) {
			const pending = (await this.#pendingDefaults()).find(change => change.setting === setting);
			if (
				!pending ||
				scope !== "global" ||
				this.session.sessionId !== operation.sessionId ||
				!Bun.deepEquals(pending.current, operation.review?.current) ||
				!Bun.deepEquals(copyValue(setting.default), operation.review?.next) ||
				(operation.kind === "settings.value.set" && !Bun.deepEquals(operation.value, pending.current))
			) {
				throw new SessionControlError(
					"COMMAND_BLOCKED",
					runtimeText("设置已变化，请刷新后重新选择。", "Settings changed. Refresh before choosing again."),
				);
			}
			// Keep means acknowledge only. Never rewrite a normalized value into the user's config.
			if (operation.kind === "settings.value.set") {
				await acknowledgeDefaultIfTracked(this.session.settings, setting);
				return this.#item(setting);
			}
		}
		if (operation.kind === "settings.value.set") {
			if (setting.isCredential && !setting.accepts(operation.value))
				throw new SessionControlError(
					"INVALID_ARGUMENT",
					runtimeText("凭据格式无效。", "Invalid credential format."),
				);
			try {
				setting.assertWritable(operation.value);
				if (setting.id === "providers.maxInFlightRequests")
					checkProviderLimits(operation.value as Record<string, number>);
			} catch (error) {
				throw new SessionControlError("INVALID_ARGUMENT", error instanceof Error ? error.message : String(error));
			}
		}
		if (operation.kind === "settings.value.set" && COMPUTER_SETTING_KEYS[setting.id]) {
			await this.#features.execute({
				kind: "preferences.features.set",
				sessionId: operation.sessionId,
				key: setting.id as FeatureSettingKey,
				value: operation.value as FeatureSettingValue,
				scope,
			});
		} else if (setting.id === "telemetry.otlpExportEnabled") {
			if (operation.kind === "settings.override.clear") {
				setting.unset(this.session.settings);
				await this.session.settings.flush();
			} else {
				if (scope !== "global")
					throw new SessionControlError(
						"COMMAND_BLOCKED",
						"OTLP changes must be saved and take effect on the next launch",
					);
				setting.set(this.session.settings, operation.value);
				await this.session.settings.flush();
			}
		} else if (setting.id === "compaction.experimentalContextManagement") {
			setting.override(this.session.settings, this.#atLaunch.get(setting.id));
			if (operation.kind === "settings.value.set") setting.set(this.session.settings, operation.value);
			else setting.unset(this.session.settings);
			await this.session.settings.flush();
			this.#deferred.add(setting.id);
		} else if (
			operation.kind === "settings.value.set" &&
			/^(claudeResets|codexResets)\.autoRedeem(?:5h|Weekly|Fable)$/u.test(setting.id)
		) {
			await this.#accounts.setResetPolicy(
				operation.sessionId,
				setting.id as AccountResetPolicyKey,
				operation.value as AccountResetPolicy["mode"],
			);
		} else if (operation.kind === "settings.override.clear") {
			if (scope === "global") {
				setting.unset(this.session.settings);
				await this.session.settings.flush();
			} else if (COMPUTER_SETTING_KEYS[setting.id])
				await this.#features.execute({
					kind: "preferences.features.clearOverride",
					sessionId: operation.sessionId,
					key: setting.id as FeatureSettingKey,
				});
			else setting.clearOverride(this.session.settings);
		} else {
			// Preserve authored path-scoped rules; the native writer resolves/validates them once.
			if (scope === "global") {
				setting.set(this.session.settings, operation.value);
				await this.session.settings.flush();
			} else setting.override(this.session.settings, operation.value);
		}
		if (scope === "global") await acknowledgeDefaultIfTracked(this.session.settings, setting);
		if (
			setting.id === cfgToolsTextToolCalls.id &&
			this.session.model &&
			this.session.agent.configuredDialect(this.session.model) !== undefined
		)
			await this.session.forceHeadFold();
		if (setting.id === "task.agentCompactionThresholdOverrides")
			await this.session.modelRegistry.reapplyModelPolicies();
		this.session.refreshIdleMaintenance?.();
		return this.#item(setting);
	}
}
