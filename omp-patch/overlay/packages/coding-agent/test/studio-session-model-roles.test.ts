import { expect, test } from "bun:test";
import { getBundledModel } from "@oh-my-pi/pi-catalog/models";
import { cfgModelPreset, cfgModelRoles, cfgModelRoleStorage } from "../src/config/model-settings";
import { Settings } from "../src/config/settings";
import type { AgentSession } from "../src/session/agent-session";
import { StudioSessionOptionsService } from "../src/studio/services/session-options-service";

test("session edits mask and restore config without a named preset, and survive resuming the transcript", async () => {
	// Settings.isolated(input) supplies launch overrides, which intentionally outrank a resumed preset.
	const configured = () => {
		const settings = Settings.isolated();
		cfgModelRoles.setEntry(settings, "smol", "base/small");
		cfgModelPreset.set(settings, "startup");
		return settings;
	};
	const settings = configured();
	const recorded: Array<typeof settings.sessionModelPreset> = [];
	const service = new StudioSessionOptionsService({
		sessionId: "s",
		settings,
		setModelPreset(value: typeof settings.sessionModelPreset) {
			recorded.push(value);
			settings.setSessionModelPreset(value);
		},
	} as unknown as AgentSession);
	await service.execute({ kind: "session.modelRoleStorage.set", sessionId: "s", storage: "session" });
	expect(recorded).toHaveLength(0);
	await service.execute({
		kind: "session.modelRoles.set",
		sessionId: "s",
		roles: { smol: null, judge: "local/judge:high" },
	});
	expect(settings.getModelRole("smol")).toBeUndefined();
	expect(await service.execute({ kind: "models.presets.list", sessionId: "s" })).not.toHaveProperty("unsavedPreset");
	const resumed = configured();
	resumed.setSessionModelPreset(recorded.at(-1));
	expect(resumed.getModelRole("judge")).toBe("local/judge:high");
	expect(resumed.getModelRole("smol")).toBeUndefined();
	expect(
		await service.execute({ kind: "session.modelRoleStorage.set", sessionId: "s", storage: "global" }),
	).toMatchObject({ storage: "global", target: "session", overrides: { smol: null, judge: "local/judge:high" } });
	await service.execute({ kind: "session.modelRoles.restore", sessionId: "s", roleId: "smol" });
	expect(settings.getModelRole("smol")).toBe("base/small");
	expect(settings.getModelRole("judge")).toBe("local/judge:high");
	expect(await service.execute({ kind: "session.modelRoles.restore", sessionId: "s", roleId: "judge" })).toMatchObject(
		{ target: "global", overrides: {}, roles: { smol: "base/small" } },
	);
	expect(settings.sessionModelPreset).toBeUndefined();
	expect(settings.getGlobalSettings().modelRoles).toEqual({ smol: "base/small" });
	expect(settings.getGlobalSettings().modelPreset).toBe("startup");
});

test("a bound preset keeps edits local, switches the live default and restores only the edited role", async () => {
	const model = getBundledModel("openai", "gpt-4o-mini")!;
	const settings = Settings.isolated({
		modelPresets: { coding: { modelRoles: { default: "openai/gpt-4o-mini", smol: "preset/small" } } },
	});
	settings.setSessionModelPreset({ preset: "coding", defaultThinkingLevel: "auto" });
	const switched: boolean[] = [];
	const service = new StudioSessionOptionsService({
		sessionId: "s",
		settings,
		scopedModels: [],
		getAvailableModels: () => [model],
		setModelPreset: settings.setSessionModelPreset.bind(settings),
		setModel: async (_model: unknown, _role: string, options: { persist: boolean }) => {
			switched.push(options.persist);
			return { switched: true };
		},
		setThinkingLevel: () => {},
	} as unknown as AgentSession);
	expect(await service.execute({ kind: "session.modelRoles.get", sessionId: "s" })).toMatchObject({
		storage: "global",
		target: "session",
		preset: "coding",
	});
	await service.execute({
		kind: "session.modelRoles.set",
		sessionId: "s",
		roles: { default: "openai/gpt-4o-mini:auto", smol: null },
	});
	expect(switched).toEqual([false]);
	expect(await service.execute({ kind: "models.presets.list", sessionId: "s" })).toMatchObject({
		unsavedPreset: { name: "coding", roles: ["default", "smol"], thinking: "auto" },
	});
	await service.execute({ kind: "session.modelRoles.restore", sessionId: "s", roleId: "smol" });
	expect(settings.getModelRole("smol")).toBe("preset/small");
	expect(settings.sessionModelPreset).toEqual({
		preset: "coding",
		defaultThinkingLevel: "auto",
		roles: { default: "openai/gpt-4o-mini:auto" },
	});
	await expect(
		service.execute({ kind: "session.modelRoles.set", sessionId: "s", roles: { default: "absent/model" } }),
	).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
	expect(settings.getModelRole("default")).toBe("openai/gpt-4o-mini:auto");
	expect(settings.getGlobalSettings()).not.toHaveProperty("modelRoles");
});

test("default aliases see launch overrides until the referenced role is edited", async () => {
	const settings = Settings.isolated();
	cfgModelRoleStorage.set(settings, "session");
	cfgModelRoles.setEntry(settings, "default", "@smol");
	cfgModelRoles.setEntry(settings, "smol", "openai/gpt-4o-mini");
	settings.overrideModelRoles({ smol: "openai/gpt-4o" });
	const models = ["gpt-4o-mini", "gpt-4o", "gpt-4.1"].map(id => getBundledModel("openai", id)!);
	const switches: string[] = [];
	const service = new StudioSessionOptionsService({
		sessionId: "s",
		settings,
		scopedModels: [],
		getAvailableModels: () => models,
		setModelPreset: settings.setSessionModelPreset.bind(settings),
		setModel: async (model: (typeof models)[number]) => {
			switches.push(model.id);
			return { switched: true };
		},
		setThinkingLevel: () => {},
	} as unknown as AgentSession);
	await service.execute({ kind: "session.modelRoles.set", sessionId: "s", roles: { default: "openai/gpt-4.1" } });
	await service.execute({ kind: "session.modelRoles.restore", sessionId: "s", roleId: "default" });
	expect(switches).toEqual(["gpt-4.1", "gpt-4o"]);
	expect(settings.getModelRole("smol")).toBe("openai/gpt-4o");
	await service.execute({
		kind: "session.modelRoles.set",
		sessionId: "s",
		roles: { default: "@smol", smol: "openai/gpt-4o-mini" },
	});
	expect(switches.at(-1)).toBe("gpt-4o-mini");
	expect(settings.getModelRole("smol")).toBe("openai/gpt-4o-mini");
});

test("restoring an automatic default and switching or clearing presets leave the startup config untouched", async () => {
	const model = getBundledModel("openai", "gpt-4o-mini")!;
	const settings = Settings.isolated({
		modelPresets: { coding: { modelRoles: { default: "openai/gpt-4o-mini" } } },
	});
	cfgModelRoleStorage.set(settings, "session");
	cfgModelPreset.set(settings, "startup");
	const before = structuredClone(settings.getGlobalSettings());
	settings.setSessionModelPreset({ roles: { default: "old/model", judge: "local/only" } });
	const switches: string[] = [];
	const session = {
		sessionId: "one",
		settings,
		scopedModels: [],
		getAvailableModels: () => [model],
		modelRegistry: { hasConfiguredAuth: () => true, hasConcreteAuth: () => true },
		setModelPreset: settings.setSessionModelPreset.bind(settings),
		setModel: async (selected: typeof model, _role: string, options: { persist: boolean }) => {
			expect(options.persist).toBe(false);
			switches.push(selected.id);
			return { switched: true };
		},
		setThinkingLevel: () => {},
	};
	const service = new StudioSessionOptionsService(session as unknown as AgentSession);
	await service.execute({ kind: "session.modelRoles.restore", sessionId: "one", roleId: "default" });
	expect(switches).toEqual([model.id]);
	expect(settings.sessionModelPreset).toEqual({ roles: { judge: "local/only" } });
	await service.execute({ kind: "models.presets.apply", sessionId: "one", name: "coding" });
	expect(settings.sessionModelPreset).toEqual({ preset: "coding" });
	expect(settings.getGlobalSettings()).toEqual(before);
	await service.execute({ kind: "models.presets.clear", sessionId: "one" });
	expect(settings.sessionModelPreset).toBeUndefined();
	expect(switches).toEqual([model.id, model.id, model.id]);
	expect(settings.getGlobalSettings()).toEqual(before);
	session.sessionId = "two";
	await expect(
		service.execute({ kind: "session.modelRoles.set", sessionId: "one", roles: { judge: null } }),
	).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
	expect(settings.sessionModelPreset).toBeUndefined();
});
