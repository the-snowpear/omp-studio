import { serviceTierFamily } from "@oh-my-pi/pi-ai/types";
import { readSessionSpeed } from "./session-speed";
import {
	acquireModelRoleMutation,
	applyModelPreset,
	deleteModelPreset,
	editSessionModelRole,
	findActiveModelPreset,
	getModelPreset,
	getModelPresetNames,
	modelPresetShadowOwner,
	roleModelCandidates,
	saveSessionModelPreset,
	sessionModelPresetInEffect,
} from "../../config/model-presets";
import { cfgModelPreset, cfgModelRoleStorage, type SessionModelPreset } from "../../config/model-settings";
import { pickDefaultAvailableModel, resolveModelRoleValue } from "../../config/model-resolver";
import { ThinkingLevel } from "@oh-my-pi/pi-agent-core";
import { AUTO_THINKING, automaticThinkingLevel, parseConfiguredThinkingLevel } from "../../thinking/levels";
import { runtimeText } from "../locale";
import type { SessionModelRoleOperation, SessionModelRoleState } from "../session-options-protocol";
import { unsavedPresetEdits } from "./session-notices";
import type { AgentSession } from "../../session/agent-session";
import {
	cfgDefaultThinkingLevel,
	cfgProvidersCacheWarming,
	cfgSessionWarnCost,
	cfgSessionMaxCost,
} from "../../session/settings";
import type {
	ModelPresetResult,
	SessionBudgetState,
	ModelPresetRow,
	SessionOptionsOperation,
	SessionSpeedState,
	SessionWarmingState,
} from "../session-options-protocol";
import { SessionControlError } from "./session-control-service";

/** Thin adapters over native session controls and settings; no provider execution here. */
export class StudioSessionOptionsService {
	constructor(readonly session: AgentSession) {}

	speed(): SessionSpeedState {
		return readSessionSpeed(this.session);
	}

	warming(): SessionWarmingState {
		const status = this.session.cacheWarmingStatus;
		return {
			mode: cfgProvidersCacheWarming.get(this.session.settings),
			source: this.session.settings.getProvenance(cfgProvidersCacheWarming),
			state: status?.state ?? "unavailable",
			...(status?.reason ? { reason: status.reason } : {}),
			...(status?.nextWarmAt === undefined ? {} : { nextWarmAt: status.nextWarmAt }),
			...(status?.decision ? { decision: { ...status.decision } } : {}),
		};
	}

	budget(): SessionBudgetState {
		const settings = this.session.settings;
		return {
			treeSpent: this.session.costGate?.spent ?? this.session.getSessionStats().cost,
			warnCost: cfgSessionWarnCost.get(settings) ?? null,
			maxCost: cfgSessionMaxCost.get(settings) ?? null,
			limitReached: this.session.costGate?.check() !== undefined,
			warnSource: cfgSessionWarnCost.provenance(settings),
			maxSource: cfgSessionMaxCost.provenance(settings),
		};
	}

	modelRoles(): SessionModelRoleState {
		const { settings } = this.session;
		const current = sessionModelPresetInEffect(settings);
		const storage = cfgModelRoleStorage.get(settings);
		return {
			storage,
			storageSource: cfgModelRoleStorage.provenance(settings),
			target: current ? "session" : storage,
			...(current?.preset !== undefined && { preset: current.preset }),
			roles: settings.getModelRoles() as Record<string, string>,
			overrides: { ...current?.roles },
		};
	}

	async #changeModelRoles(operation: Exclude<SessionModelRoleOperation, { kind: "session.modelRoles.get" }>) {
		const release = await acquireModelRoleMutation();
		const session = this.session;
		const { settings } = session;
		try {
			// YAML role edits made by the Host must be visible underneath a new session override.
			await settings.reloadFromDisk({ includeParents: true });
			if (session.sessionId !== operation.sessionId || session.isStreaming || session.isCompacting)
				throw new SessionControlError(
					"COMMAND_BLOCKED",
					runtimeText("请在当前会话空闲时更改角色", "Change roles when the current session is idle"),
				);
			if (operation.kind === "session.modelRoleStorage.set") {
				cfgModelRoleStorage.set(settings, operation.storage);
				await settings.flush();
				return this.modelRoles();
			}
			const current = sessionModelPresetInEffect(settings);
			if (!current && cfgModelRoleStorage.get(settings) !== "session")
				throw new SessionControlError(
					"COMMAND_BLOCKED",
					runtimeText("角色作用域已更改，请刷新", "Role scope changed; refresh the page"),
				);

			// Removing an edit reveals the underlying preset or config. Null instead masks it.
			const roles = { ...current?.roles };
			if (operation.kind === "session.modelRoles.restore") {
				if (!Object.hasOwn(roles, operation.roleId)) return this.modelRoles();
				delete roles[operation.roleId];
			} else Object.assign(roles, operation.roles);
			const next: SessionModelPreset = { ...current };
			if (Object.keys(roles).length) next.roles = roles;
			else delete next.roles;
			const target = Object.keys(next).length ? next : undefined;
			const defaultChanged =
				operation.kind === "session.modelRoles.restore"
					? operation.roleId === "default"
					: Object.hasOwn(operation.roles, "default");
			if (defaultChanged) {
				const editedRoles = operation.kind === "session.modelRoles.set" ? Object.keys(operation.roles) : [];
				const preview = settings.previewSessionModelPreset(target, editedRoles);
				const selector = preview.getModelRole("default");
				const candidates = roleModelCandidates(session, preview);
				const resolved = resolveModelRoleValue(selector, candidates, { settings, roleLookup: preview });
				// An unassigned default returns to native automatic selection, not the previous live override.
				const model = selector
					? resolved.model
					: pickDefaultAvailableModel(
							candidates.filter(candidate => session.modelRegistry.hasConfiguredAuth(candidate)),
							provider => session.modelRegistry.hasConcreteAuth(provider),
						);
				if (!model)
					throw new SessionControlError(
						"COMMAND_BLOCKED",
						runtimeText("默认模型不可用", "Default model is unavailable"),
					);
				const effort = resolved.explicitThinkingLevel
					? resolved.thinkingLevel
					: automaticThinkingLevel(model, parseConfiguredThinkingLevel(cfgDefaultThinkingLevel.get(preview)));
				const { switched } = await session.setModel(model, "default", {
					persist: false,
					thinkingLevel: effort === AUTO_THINKING ? ThinkingLevel.Inherit : effort,
				});
				if (!switched || session.sessionId !== operation.sessionId)
					throw new SessionControlError(
						"COMMAND_BLOCKED",
						runtimeText("未切换默认模型", "Default model was not switched"),
					);
				if (effort && effort !== ThinkingLevel.Inherit) session.setThinkingLevel(effort, false);
			}
			if (operation.kind === "session.modelRoles.restore") session.setModelPreset(target);
			else {
				for (const [role, selector] of Object.entries(operation.roles))
					editSessionModelRole(settings, session, role, selector ?? undefined);
			}
			if (session.scopedModelsFromSettings) await session.refreshScopedModels();
			return this.modelRoles();
		} finally {
			release();
		}
	}

	async execute(operation: SessionOptionsOperation): Promise<unknown> {
		const session = this.session;
		const settings = session.settings;
		if (operation.sessionId !== session.sessionId)
			throw new SessionControlError("COMMAND_BLOCKED", "The active session changed; reload its controls");
		if (operation.kind === "session.modelRoles.get") return this.modelRoles();
		if (
			operation.kind === "session.modelRoles.set" ||
			operation.kind === "session.modelRoles.restore" ||
			operation.kind === "session.modelRoleStorage.set"
		)
			return this.#changeModelRoles(operation);
		if (operation.kind === "session.budget.get") return this.budget();
		if (operation.kind === "session.budget.clearOverride") {
			cfgSessionWarnCost.clearOverride(settings);
			cfgSessionMaxCost.clearOverride(settings);
			return this.budget();
		}
		if (operation.kind === "session.budget.set") {
			if (operation.scope !== "session" && operation.scope !== "global")
				throw new SessionControlError("INVALID_ARGUMENT", "Choose a session or user budget scope");
			for (const value of [operation.warnCost, operation.maxCost]) {
				if (value !== null && (typeof value !== "number" || !Number.isFinite(value) || value <= 0))
					throw new SessionControlError(
						"INVALID_ARGUMENT",
						"Cost thresholds must be positive USD amounts or unset",
					);
			}
			if (operation.scope === "global") {
				cfgSessionWarnCost.set(settings, operation.warnCost ?? undefined);
				cfgSessionMaxCost.set(settings, operation.maxCost ?? undefined);
				cfgSessionWarnCost.clearOverride(settings);
				cfgSessionMaxCost.clearOverride(settings);
				await settings.flush();
			} else {
				// null masks an inherited threshold for this session; undefined would merely clear the override.
				settings.writeValue(cfgSessionWarnCost, operation.warnCost, "override");
				settings.writeValue(cfgSessionMaxCost, operation.maxCost, "override");
			}
			return this.budget();
		}
		if (operation.kind === "session.speed.get") return this.speed();
		if (operation.kind === "session.warming.get") return this.warming();
		if (operation.kind === "session.speed.set") {
			const state = this.speed();
			if (operation.expectedModel !== state.model)
				throw new SessionControlError("COMMAND_BLOCKED", "The model changed; reload its speed options");
			if (!state.supported.includes(operation.speed))
				throw new SessionControlError("COMMAND_BLOCKED", "This model does not offer the selected speed");
			if (operation.speed === "slow") {
				if (state.supported.includes("fast")) session.setFastMode(false);
				session.setSlowMode(true);
			} else {
				if (state.slowEnabled) session.setSlowMode(false);
				if (operation.speed === "ultrafast") session.setUltrafastMode(true);
				else if (operation.speed === "fast") session.setFastMode(true);
				else {
					const family = session.model ? serviceTierFamily(session.model) : undefined;
					if (family) session.setServiceTierFamily(family, undefined);
				}
			}
			if (state.slowScope === "global" && (operation.speed === "slow" || state.slowEnabled)) await settings.flush();
			return this.speed();
		}
		if (operation.kind === "session.warming.set") {
			if (operation.persist) {
				cfgProvidersCacheWarming.clearOverride(settings);
				cfgProvidersCacheWarming.set(settings, operation.mode);
				await settings.flush();
			} else cfgProvidersCacheWarming.override(settings, operation.mode);
			return this.warming();
		}
		if (operation.kind === "models.presets.list") {
			const active = findActiveModelPreset(settings);
			const presets: ModelPresetRow[] = getModelPresetNames(settings)
				.slice(0, 200)
				.map(name => {
					const lookup = getModelPreset(settings, name);
					return {
						name,
						source: settings.getOwnedModelPreset(name)?.source ?? "default",
						active: name === active,
						roles: lookup.kind === "found" ? lookup.preset.modelRoles : {},
						...(lookup.kind === "found" && lookup.preset.defaultThinkingLevel
							? { thinking: lookup.preset.defaultThinkingLevel }
							: {}),
						...(lookup.kind === "invalid" ? { error: lookup.reason } : {}),
					};
				});
			const unsavedPreset = unsavedPresetEdits(settings.sessionModelPreset);
			return {
				presets,
				canClear:
					!!settings.sessionModelPreset ||
					(cfgModelRoleStorage.get(settings) !== "session" && !!cfgModelPreset.get(settings)),
				...(unsavedPreset && { unsavedPreset }),
			};
		}
		if (session.isStreaming || session.isCompacting)
			throw new SessionControlError("COMMAND_BLOCKED", "Wait for the current turn before changing model presets");
		if (operation.kind === "models.presets.save") {
			saveSessionModelPreset(settings, session, operation.name);
			await settings.flush();
			const shadowOwner = modelPresetShadowOwner(settings, operation.name);
			return { outcome: "saved", ...(shadowOwner ? { shadowOwner } : {}) } satisfies ModelPresetResult;
		}
		if (operation.kind === "models.presets.delete") {
			const outcome = deleteModelPreset(settings, operation.name);
			await settings.flush();
			return { outcome } satisfies ModelPresetResult;
		}
		const result = await applyModelPreset(
			settings,
			session,
			operation.kind === "models.presets.apply" ? operation.name : undefined,
		);
		await settings.flush();
		if (result.kind === "switched")
			return {
				outcome: result.kind,
				model: result.model.provider + "/" + result.model.id,
				...(result.thinkingLevel ? { thinking: result.thinkingLevel } : {}),
			} satisfies ModelPresetResult;
		return {
			outcome: result.kind,
			...("reason" in result ? { reason: result.reason } : {}),
		} satisfies ModelPresetResult;
	}
}
