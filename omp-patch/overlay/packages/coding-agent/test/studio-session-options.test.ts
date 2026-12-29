import {
	anthropicProviderSessionStateKey,
	resolveDirectAnthropicBaseUrl,
} from "@oh-my-pi/pi-ai/providers/anthropic-state";
import type { ProviderSessionState } from "@oh-my-pi/pi-ai";
import { expect, test } from "bun:test";
import { getBundledModel } from "@oh-my-pi/pi-catalog/models";
import { Settings } from "../src/config/settings";
import { cfgModelRoles } from "../src/config/model-settings";
import type { AgentSession } from "../src/session/agent-session";
import { cfgProvidersCacheWarming } from "../src/session/settings";
import { StudioSessionGuiService } from "../src/studio/services/session-gui-service";
import { StudioSessionOptionsService } from "../src/studio/services/session-options-service";
import { applyStudioDefaults } from "../src/studio/settings-defaults";
import { validateWorkbenchOperation } from "../src/studio/workbench-protocol";

test("speed changes reject stale model identities and an unadvertised Ultrafast tier before changing settings", async () => {
	const model = {
		...getBundledModel("openai", "gpt-4o-mini")!,
		provider: "openai-codex",
		api: "openai-codex-responses",
		serviceTiers: ["priority"],
	};
	let changes = 0;
	const session = {
		sessionId: "s",
		model,
		settings: Settings.isolated(),
		isSlowModeSupported: () => true,
		getSlowModeScope: () => "session",
		getUsageLimitState: () => undefined,
		isSlowModeEnabled: () => false,
		isFastModeSupported: () => true,
		isFastModeEnabled: () => false,
		isFastModeActive: () => false,
		isUltrafastModeEnabled: () => false,
		effectiveServiceTier: () => undefined,
		setFastMode: () => {
			changes++;
			return true;
		},
		setUltrafastMode: () => {
			changes++;
			return true;
		},
	} as unknown as AgentSession;
	const service = new StudioSessionOptionsService(session);
	const state = service.speed();
	expect(state.supported).toEqual(["normal", "fast", "slow"]);
	await expect(
		service.execute({ kind: "session.speed.set", sessionId: "s", expectedModel: "old/model", speed: "fast" }),
	).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
	await expect(
		service.execute({ kind: "session.speed.set", sessionId: "s", expectedModel: state.model!, speed: "ultrafast" }),
	).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
	expect(changes).toBe(0);
});

test("cache warming uses native soft defaults, runtime overrides and persisted writes with effective provenance", async () => {
	const settings = Settings.isolated();
	applyStudioDefaults(settings);
	const service = new StudioSessionOptionsService({ sessionId: "s", settings } as AgentSession);
	await service.execute({ kind: "session.warming.set", sessionId: "s", mode: "streaming", persist: false });
	expect(settings.getGlobalSettings()).not.toHaveProperty("providers.cacheWarming");
	await service.execute({ kind: "session.warming.set", sessionId: "s", mode: "idle", persist: true });
	expect(cfgProvidersCacheWarming.get(settings)).toBe("idle");
	expect(service.warming()).toMatchObject({ source: "global", mode: "idle", state: "unavailable" });
});

test("unavailable preset leaves roles and current model intact and preset writes preserve other entries", async () => {
	const model = getBundledModel("openai", "gpt-4o-mini")!;
	const settings = Settings.isolated({
		modelPresets: { missing: { modelRoles: { default: "gone/model" } } },
	});
	cfgModelRoles.setEntry(settings, "default", "openai/gpt-4o-mini");
	let changes = 0;
	const session = {
		sessionId: "s",
		settings,
		model,
		scopedModels: [],
		setModelPreset: settings.setSessionModelPreset.bind(settings),
		setThinkingLevel: () => {},
		getAvailableModels: () => [model],
		modelRegistry: { hasConfiguredAuth: () => true },
		setModel: async () => {
			changes++;
		},
	} as unknown as AgentSession;
	const service = new StudioSessionOptionsService(session);
	const result = await service.execute({ kind: "models.presets.apply", sessionId: "s", name: "missing" });
	expect(result).toMatchObject({ outcome: "unavailable" });
	expect(changes).toBe(0);
	expect(settings.getModelRole("default")).toBe("openai/gpt-4o-mini");
	await service.execute({ kind: "models.presets.save", sessionId: "s", name: "current" });
	expect(await service.execute({ kind: "models.presets.list", sessionId: "s" })).toMatchObject({
		presets: expect.arrayContaining([expect.objectContaining({ name: "current", active: true })]),
	});
	settings.setSessionModelPreset({
		preset: "current",
		roles: { judge: null, task: "openai/gpt-4o-mini" },
		defaultThinkingLevel: "auto",
	});
	expect(await service.execute({ kind: "models.presets.list", sessionId: "s" })).toMatchObject({
		unsavedPreset: { name: "current", roles: ["judge", "task"], thinking: "auto" },
		presets: expect.arrayContaining([expect.objectContaining({ name: "current", active: false })]),
	});
	expect(await service.execute({ kind: "models.presets.clear", sessionId: "s" })).toMatchObject({
		outcome: "switched",
		model: "openai/gpt-4o-mini",
	});
	expect(await service.execute({ kind: "models.presets.list", sessionId: "s" })).not.toHaveProperty("unsavedPreset");
	expect(await service.execute({ kind: "models.presets.list", sessionId: "s" })).toMatchObject({
		canClear: false,
		presets: expect.arrayContaining([expect.objectContaining({ name: "current", active: false })]),
	});
	expect(settings.getModelRole("default")).toBe("openai/gpt-4o-mini");
	await service.execute({ kind: "models.presets.delete", sessionId: "s", name: "current" });
	expect(await service.execute({ kind: "models.presets.list", sessionId: "s" })).toMatchObject({
		presets: [{ name: "missing" }],
	});
	validateWorkbenchOperation({ kind: "models.presets.apply", sessionId: "s", name: "missing" });
});

test("a priority-only model reports the same fallback in the picker and toolbar without losing the family preference", () => {
	const model = {
		...getBundledModel("openai", "gpt-4o-mini")!,
		provider: "openai-codex",
		api: "openai-codex-responses",
		id: "gpt-6.3-astra",
		serviceTiers: ["priority"],
	};
	const session = {
		model,
		serviceTierByFamily: { openai: "ultrafast" },
		isSlowModeSupported: () => true,
		isSlowModeEnabled: () => false,
		getSlowModeScope: () => "session",
		getUsageLimitState: () => undefined,
		getAnthropicSlowModeLabel: () => undefined,
		isFastModeSupported: () => true,
		isFastModeEnabled: () => true,
		isFastModeActive: () => true,
		isUltrafastModeEnabled: () => true,
		effectiveServiceTier: () => (model.serviceTiers.includes("ultrafast") ? "ultrafast" : "priority"),
	} as unknown as AgentSession;
	const settings = new StudioSessionOptionsService(session);
	const gui = new StudioSessionGuiService(session);
	expect(settings.speed()).toMatchObject({ selected: "fast", preferred: "ultrafast", effectiveTier: "priority" });
	expect(gui.tier()).toMatchObject({ configured: "ultrafast", effective: "priority" });
	model.serviceTiers.push("ultrafast");
	expect(settings.speed().selected).toBe("ultrafast");
	expect(gui.tier().effective).toBe("ultrafast");
});

test("an always-fast model reports Fast without advertising an ineffective override", async () => {
	const session = {
		sessionId: "s",
		model: getBundledModel("anthropic", "claude-opus-4-6")!,
		isSlowModeSupported: () => false,
		isSlowModeEnabled: () => false,
		getSlowModeScope: () => undefined,
		getUsageLimitState: () => undefined,
		isFastModeSupported: () => false,
		isFastModeEnabled: () => false,
		isFastModeActive: () => true,
		effectiveServiceTier: () => undefined,
	} as unknown as AgentSession;
	const service = new StudioSessionOptionsService(session);
	const speed = service.speed();
	expect(speed).toMatchObject({ selected: "fast", fastActive: true, fastStatus: "active" });
	expect(speed.supported).not.toContain("fast");
	await expect(
		service.execute({ kind: "session.speed.set", sessionId: "s", expectedModel: speed.model!, speed: "fast" }),
	).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
});

test("speed status distinguishes provider fallback from credential unavailability and updates on recovery", () => {
	const model = {
		...getBundledModel("anthropic", "claude-opus-4-6")!,
		provider: "anthropic",
		api: "anthropic-messages",
		id: "claude-opus-4-6",
	};
	let active = false;
	const providerSessionState = new Map<string, ProviderSessionState>();
	const session = {
		model,
		providerSessionState,
		isSlowModeSupported: () => false,
		isSlowModeEnabled: () => false,
		getSlowModeScope: () => "session",
		getUsageLimitState: () => undefined,
		isFastModeSupported: () => true,
		isFastModeEnabled: () => true,
		isFastModeActive: () => active,
		isUltrafastModeEnabled: () => false,
		effectiveServiceTier: () => "priority",
	} as unknown as AgentSession;
	const service = new StudioSessionOptionsService(session);
	expect(service.speed().fastStatus).toBe("credential-unavailable");
	const key = anthropicProviderSessionStateKey(resolveDirectAnthropicBaseUrl(session.model!), model.id);
	providerSessionState.set(key, { fastModeDisabled: true, close: () => {} } as ProviderSessionState);
	expect(service.speed().fastStatus).toBe("provider-fallback");
	providerSessionState.clear();
	active = true;
	expect(service.speed().fastStatus).toBe("active");
});
