import { expect, test } from "bun:test";
import type { Api, Model, ModelSpec } from "@oh-my-pi/pi-ai";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { TempDir } from "@oh-my-pi/pi-utils";
import { Settings } from "../src/config/settings";
import { pendingDefaultChanges, readSeenDefaults } from "../src/modes/default-changes";
import { cfgStartupSetupWizard, cfgSteeringTarget } from "../src/modes/settings";
import type { AgentSession } from "../src/session/agent-session";
import { cfgToolsTextToolCalls } from "../src/session/context-settings";
import { TextToolCallConsent, textToolCallsAllowed } from "../src/session/text-tool-call-consent";
import { StudioRuntimeCommandArbiter } from "../src/studio/command-arbiter";
import { StudioAccountStatusService } from "../src/studio/services/account-status-service";
import { StudioCommandManifestService } from "../src/studio/services/command-manifest-service";
import { StudioInteractionGateway, StudioRemoteInteractionPort } from "../src/studio/services/interaction-port";
import { StudioSettingsRegistryService } from "../src/studio/services/settings-registry-service";
import { bindTextToolConsent } from "../src/studio/services/text-tool-consent";

function model(id: string, provider = "proxy", baseUrl = "http://127.0.0.1:9/v1") {
	return buildModel({
		provider,
		id,
		name: id,
		api: "openai-completions",
		baseUrl,
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128_000,
		maxTokens: 1024,
	} as ModelSpec<Api>) as Model<Api>;
}

function fixture(settings = Settings.isolated(), current = model("one"), isChatMode = false) {
	const consent = new TextToolCallConsent({ settings, ui: () => undefined, notice() {} });
	const session = {
		sessionId: "session",
		isChatMode,
		settings,
		textToolCallConsent: consent,
		model: current,
		sessionManager: { getCwd: () => "." },
		agent: { configuredDialect: () => undefined },
	} as unknown as AgentSession;
	const registry = new StudioSettingsRegistryService(session, new StudioAccountStatusService(session));
	const read = async (id: string) => {
		const result = await registry.execute({ kind: "settings.registry.read", sessionId: session.sessionId });
		if ("items" in result) return result.items.find(item => item.id === id);
	};
	const commands = new StudioCommandManifestService(session);
	const arbiter = new StudioRuntimeCommandArbiter(
		() => ({ runtimeEpoch: 1, stateVersion: 0, isStreaming: false, isCompacting: false }),
		[],
	);
	const interaction = new StudioInteractionGateway();
	const port = new StudioRemoteInteractionPort(
		arbiter,
		() => {},
		() => {},
	);
	interaction.bind(port);
	const unbind = bindTextToolConsent(session, interaction);
	const answer = (value: unknown) => {
		const { commandId, interactionId } = port.pending()!.request;
		port.respond({ kind: "interaction.respond", commandId, interactionId, decision: "submit", value });
	};
	return { settings, consent, current, registry, read, commands, port, answer, unbind };
}

const call = { kind: "calls", calls: [{ tool: "read", written: '{"path":"one.txt"}', lacksIntent: true }] } as const;

test.each([true, "once", "session"])(
	"a refused text call needs explicit persistent consent, never %s",
	async generic => {
		const { consent, settings, current, port, answer } = fixture();
		const request = consent.ask(call, current);
		expect(port.pending()?.request).toMatchObject({
			kind: "approval",
			approvalType: "text-tool-calls",
			details: { model: "proxy/one", trigger: "calls", lacksIntent: true, preview: 'read: {"path":"one.txt"}' },
		});
		answer(generic);
		expect(await request).toBe(false);
		expect(await consent.ask(call, current)).toBe(false);
		expect(port.pending()).toBeUndefined();
		const other = model("two");
		const next = consent.ask({ kind: "dialect" }, other);
		answer("allow-for-model");
		expect(await next).toBe(true);
		expect(textToolCallsAllowed(settings, current)).toBe(false);
		expect(cfgToolsTextToolCalls.isConfigured(settings)).toBe(false);
	},
);

test("interrupt closes the matching card, retry can ask, and a concurrent refusal wins", async () => {
	const { consent, current, port, answer } = fixture();
	const abort = new AbortController();
	const first = consent.ask({ kind: "edit", written: "one.txt" }, current, abort.signal);
	abort.abort();
	expect(await first).toBe(false);
	expect(port.pending()).toBeUndefined();
	const second = consent.ask(call, current);
	consent.set(current, false);
	answer("allow-for-model");
	expect(await second).toBe(false);
});

test("native /text-tools handles model-bound grants, revocation, reset, stale targets and native-only hosts", async () => {
	const { settings, commands, read, current } = fixture();
	const invoke = (args?: unknown) => commands.invoke("builtin.text-tools", args);
	for (const action of ["on", "off", "reset"]) await expect(invoke(action)).rejects.toThrow();
	await invoke({ action: "on", model: "proxy/one" });
	expect((await read(cfgToolsTextToolCalls.id))?.textToolModel).toMatchObject({ enabled: true, override: true });
	await invoke({ action: "off", model: "proxy/one" });
	expect(textToolCallsAllowed(settings, current)).toBe(false);
	await expect(invoke({ action: "on", model: "proxy/two" })).rejects.toThrow();
	await invoke({ action: "reset", model: "proxy/one" });
	expect(await invoke()).toMatchObject({ result: { textToolModel: { enabled: false, override: null } } });
	const native = fixture(settings, model("deepseek-v4-pro", "deepseek", "https://api.deepseek.com/v1"));
	await expect(
		native.commands.invoke("builtin.text-tools", { action: "on", model: "deepseek/deepseek-v4-pro" }),
	).rejects.toThrow();
	expect(await native.consent.ask(call, native.current)).toBe(false);
	expect(native.port.pending()).toBeUndefined();
});

test("Chat keeps the global setting but neither offers nor executes per-model text tool changes", async () => {
	const { settings, current, consent, read, commands } = fixture(Settings.isolated(), model("one"), true);
	const item = await read(cfgToolsTextToolCalls.id);
	expect(item).toMatchObject({ scopePolicy: "global_only", effectiveValue: false });
	expect(item?.textToolModel).toBeUndefined();
	for (const action of ["status", "on", "off", "reset"]) {
		const args = action === "status" ? action : { action, model: "proxy/one" };
		await expect(commands.invoke("builtin.text-tools", args)).rejects.toMatchObject({ code: "COMMAND_UNKNOWN" });
		expect(consent.state(current).override).toBeNull();
	}
	expect(textToolCallsAllowed(settings, current)).toBe(false);
});

test("project text-tool settings cannot be promoted to a user grant", async () => {
	using dir = TempDir.createSync("@studio-text-tools-");
	await Bun.write(
		dir.join("repo/.omp/config.yml"),
		"tools:\n  textToolCalls: true\n  textToolCallModels:\n    proxy/one: true\n",
	);
	const settings = await Settings.loadIsolated({ agentDir: dir.join("agent"), cwd: dir.join("repo") });
	const { read, registry } = fixture(settings);
	expect(await read(cfgToolsTextToolCalls.id)).toMatchObject({
		scopePolicy: "read_only",
		effectiveValue: false,
		textToolModel: { enabled: false, override: null },
	});
	await expect(
		registry.execute({
			kind: "settings.value.set",
			sessionId: "session",
			id: cfgToolsTextToolCalls.id,
			scope: "global",
			value: true,
		}),
	).rejects.toThrow();
});

const steering = { sessionId: "session", id: cfgSteeringTarget.id, scope: "global" } as const;
const review = { current: "aside", next: "steer" };

test.each([true, false])(
	"explicit steering choice is acknowledged once without pinning a default (keep: %s)",
	async keep => {
		const { settings, registry, read } = fixture();
		expect((await read(steering.id))?.defaultChange).toBeUndefined();
		cfgSteeringTarget.set(settings, "aside");
		expect((await read(steering.id))?.defaultChange).toMatchObject(review);
		await registry.execute(
			keep
				? { ...steering, kind: "settings.value.set", review, value: "aside" }
				: { ...steering, kind: "settings.override.clear", review },
		);
		expect(settings.globalValue(cfgSteeringTarget)).toBe(keep ? "aside" : undefined);
		expect((await readSeenDefaults(settings))[steering.id]).toBe("steer");
		expect(await pendingDefaultChanges(settings)).toEqual([]);
	},
);

test("opt-out, shadowed and changed values are never silently reset; manual global edits count as reviewed", async () => {
	const { settings, registry, read } = fixture();
	cfgSteeringTarget.set(settings, "aside");
	cfgStartupSetupWizard.override(settings, false);
	expect((await read(steering.id))?.defaultChange).toBeUndefined();
	cfgStartupSetupWizard.clearOverride(settings);
	cfgSteeringTarget.override(settings, "steer");
	await expect(registry.execute({ ...steering, kind: "settings.override.clear", review })).rejects.toThrow();
	expect(settings.globalValue(cfgSteeringTarget)).toBe("aside");
	expect(await readSeenDefaults(settings)).toEqual({});
	cfgSteeringTarget.clearOverride(settings);
	await registry.execute({ ...steering, kind: "settings.value.set", value: "aside" });
	expect(await pendingDefaultChanges(settings)).toEqual([]);
});
