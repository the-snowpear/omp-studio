import { expect, test, spyOn } from "bun:test";
import { AuthStorage } from "@oh-my-pi/pi-ai";
import { createAuthStorageSettingsSync } from "../src/session/auth-broker-config";
import { orderedSettings } from "../src/config/all-settings";
import { lookup } from "../src/config/registry";
import { Settings } from "../src/config/settings";
import type { AgentSession } from "../src/session/agent-session";
import { StudioSettingsRegistryService } from "../src/studio/services/settings-registry-service";
import { StudioFeatureSettingsService } from "../src/studio/services/feature-settings-service";
import { StudioComputerWorkspaceService } from "../src/studio/services/computer-workspace-service";
import { validateWorkbenchOperation } from "../src/studio/workbench-protocol";
import type { SettingsRegistryOperation, SettingsRegistryItem } from "../src/studio/settings-registry-protocol";
import { StudioAccountStatusService } from "../src/studio/services/account-status-service";

function fixture(settings = Settings.isolated()) {
	const session = { sessionId: "registry", settings, refreshIdleMaintenance() {} } as AgentSession;
	const accounts = new StudioAccountStatusService(session);
	const service = new StudioSettingsRegistryService(session, accounts);
	const execute = async (operation: SettingsRegistryOperation) => {
		validateWorkbenchOperation(operation);
		return service.execute(operation);
	};
	return { settings, session, accounts, service, execute };
}
const write = (
	id: string,
	value: SettingsRegistryItem["effectiveValue"],
	scope: "session" | "global" = "session",
): SettingsRegistryOperation => ({ kind: "settings.value.set", sessionId: "registry", id, value, scope });
const clear = (id: string, scope: "session" | "global" = "session"): SettingsRegistryOperation => ({
	kind: "settings.override.clear",
	sessionId: "registry",
	id,
	scope,
});

test("Studio exposes nonterminal native metadata including config-only new product policies", () => {
	const { service } = fixture();
	const items = new Map(service.read().items.map(item => [item.id, item]));
	for (const id of [
		"autolearn.maxTurns",
		"enabledExtensions",
		"images.noAutoResize",
		"display.toolActivity",
		"secrets.enabled",
		"thinkingProgressUpdates",
		"providers.anthropic.cacheKeepalive",
		"tools.approvalKeys",
		"input.confirmClear",
		"input.confirmExit",
		"input.confirmInterrupt",
		"lsp.projectConfig",
		"lsp.localBinaries",
		"lsp.workspaceDiagnostics",
		"eval.envPassthrough.names",
		"eval.envPassthrough.prefixes",
		"compaction.handoffTimeoutSeconds",
		"compaction.summaryMaxTokens",
		"find.timeoutMs",
		"wait.idleTimeout",
		"git.childRepoDiscovery",
		"images.questionRouting",
		"codexResets.expirySalvage",
		"providers.openaiExternalWebAccess",
		"startup.modelScopeNotice",
		"launch.ownerNotifications",
		"prewalk.escalateTimeoutMs",
		"ssh.multiplexing",
		"hindsight.mentalModelMaxTokens",
		"tier.devin",
		"act.enabled",
		"task.maxEffortByModel",
		"task.peerMessaging",
		"live.sleepPrevention",
		"speech.cloud",
		"toolInterceptor.rules",
	]) {
		expect(items.has(id), id).toBe(true);
	}
	for (const id of [
		"tui.maxInlineImages",
		"statusLine.leftSegments",
		"theme.dark",
		"theme.light",
		"title.icons",
		"display.shimmer",
		"terminal.showImages",
		"setupVersion",
	])
		expect(items.has(id), id).toBe(false);
	const fileItem = items.get("lsp.projectConfig")!;
	expect(fileItem.tab).toBe("files");
	expect(items.get("secrets.enabled")!.values).toEqual(["auto", "on", "off"]);
	expect(service.read("files").items.every(item => item.tab === "files")).toBe(true);
});

test("native title, voice, agent, paste and Spotlight settings round-trip without legacy tunnel keys", async () => {
	const { service, execute } = fixture();
	const rows = new Map(service.read().items.map(row => [row.id, row]));
	expect(rows.has("providers.stencilDeltaTunnel")).toBe(false);
	for (const [id, value] of Object.entries({
		"spotlight.experiment.find": false,
		"task.agentSpotlightOverrides": { scout: true, review: false },
		"task.capEffortAtParent": false,
		"task.promptCacheFanout": true,
		"paste.autoFileThreshold": 0,
		"live.idleStopMinutes": 0,
		"live.model": "xai/grok-voice-3.0",
		"tools.agentCursorStyle": "umbra",
		"providers.deltaTunnel": false,
		thinkingTitles: true,
	})) {
		expect(await execute(write(id, value))).toMatchObject({
			effectiveValue: value,
			scopePolicy: "session_or_global",
		});
		expect(await execute(clear(id))).toMatchObject({ effectiveValue: rows.get(id)?.effectiveValue });
	}
	for (const id of ["auth.broker.extensions", "auth.gateway.extensions", "plugins.doctor.loadExtensions"]) {
		expect(rows.get(id)).toMatchObject({ defaultValue: false, scopePolicy: "global_only" });
		await expect(execute(write(id, true))).rejects.toThrow();
		expect(await execute(write(id, true, "global"))).toMatchObject({ effectiveValue: true });
	}
});

test("every native credential is masked, including credentials without ui.secret", async () => {
	const { settings, service, execute } = fixture();
	const credentials = orderedSettings().filter(setting => setting.isCredential);
	for (const setting of credentials) {
		if (setting.type === "string") setting.override(settings, "private-registry-token");
		else if (setting.type === "record") setting.override(settings, { source: "private-registry-token" });
	}
	const rows = service.read().items.filter(item => item.secret || item.credential);
	for (const row of rows) {
		expect(row).toMatchObject({ defaultValue: null, effectiveValue: null, configuredValue: null, configured: true });
		expect(row.editableLayers).toBeUndefined();
	}
	expect(JSON.stringify(service.read())).not.toContain("private-registry-token");
	const result = await execute(write("live.apiKey", "replacement-private-token", "global"));
	expect(JSON.stringify(result)).not.toContain("replacement-private-token");
	expect(result).toMatchObject({ effectiveValue: null, configuredValue: null, configured: true });
});

test("global writes preserve a session override and clearing both scopes restores inheritance", async () => {
	const { execute, settings } = fixture();
	const native = lookup("images.noAutoResize")!;
	const base = native.get(settings) as boolean;
	await execute(write(native.id, !base, "global"));
	await execute(write(native.id, base));
	await execute(write(native.id, !base, "global"));
	expect(await execute(clear(native.id))).toMatchObject({ effectiveValue: !base, source: "global" });
	expect(await execute(clear(native.id, "global"))).toMatchObject({ effectiveValue: base, source: "default" });
});

test("read-only diagnostics and global-only policies cannot change a session", async () => {
	const { execute, settings } = fixture();
	const encryption = lookup("auth.encrypt")!.get(settings);
	await expect(execute(write("auth.encrypt", false, "global"))).rejects.toThrow();
	await expect(execute(write("plan.defaultOnStartup", true))).rejects.toThrow();
	await expect(execute(clear("telemetry.otlpExportEnabled"))).rejects.toThrow();
	expect(lookup("auth.encrypt")!.get(settings)).toBe(encryption);
	await expect(execute(write("secrets.enabled", true))).rejects.toThrow();
	await expect(execute(write("secrets.enabled", "invalid"))).rejects.toThrow();
	await expect(execute(write("find.timeoutMs", "1000"))).rejects.toThrow();
});

test("authored rule layers are returned without copying merged project grants into global edits", async () => {
	const { settings, service, execute } = fixture();
	const global: SettingsRegistryItem["effectiveValue"] = [
		{ match: "git status*", approval: "allow" },
		{ path: "/work/one", patterns: [{ match: "test*", approval: "prompt" }] },
	];
	await execute(write("bash.patterns", global, "global"));
	await execute(write("bash.patterns", [{ match: "session-only*", approval: "deny" }]));
	const row = service.read().items.find(item => item.id === "bash.patterns")!;
	expect(row.editableLayers?.global).toEqual(global);
	expect(row.editableLayers?.session).toEqual([{ match: "session-only*", approval: "deny" }]);
	await execute(clear("bash.patterns"));
	expect((settings.getGlobalSettings().bash as { patterns: unknown }).patterns).toEqual(global);
});

test("restart-required settings keep their launch-time effective value and reject unsafe model-policy writes", async () => {
	const { service, execute } = fixture();
	const before = service.read().items.find(item => item.id === "telemetry.otlpExportEnabled")!.effectiveValue;
	const changed = await execute(write("telemetry.otlpExportEnabled", !before, "global"));
	expect(changed).toMatchObject({ effectiveValue: before, configuredValue: !before, restartRequired: true });
	await expect(execute(write("compaction.modelThresholds", { "model/*": "90%" }))).rejects.toThrow();
	await expect(execute(write("hindsight.apiToken", "not-for-config-yaml", "global"))).rejects.toThrow();
});

test("Computer session disable stops native work before applying the preference", async () => {
	const { session, settings, accounts } = fixture();
	const computer = new StudioComputerWorkspaceService(session);
	const stop = spyOn(computer, "stop").mockResolvedValue({
		status: "stopped",
		revision: 0,
		updatedAt: Date.now(),
		foreground: "none",
	});
	const features = new StudioFeatureSettingsService(session, computer);
	const service = new StudioSettingsRegistryService(session, accounts, features);
	try {
		lookup("computer.enabled")!.override(settings, true);
		const operation = write("computer.enabled", false);
		validateWorkbenchOperation(operation);
		await service.execute(operation);
		expect(stop).toHaveBeenCalledWith("disable");
		expect(lookup("computer.enabled")!.get(settings)).toBe(false);
	} finally {
		stop.mockRestore();
	}
});

test("provider usage, predictions, memory tags, relay browser and diagnostics round-trip through the settings registry", async () => {
	const { service, execute } = fixture();
	for (const [id, value] of Object.entries({
		"usage.refreshInterval": "off",
		"composer.predictionTimeoutMs": 30000,
		"hindsight.conversationTags": ["project"],
		"browser.relayBrowser": "chrome",
		"dev.perfSampling": true,
		"providers.anthropic.dumpRefusals": true,
	})) {
		const original = service.read().items.find(item => item.id === id)!;
		expect(original, id).toBeDefined();
		await execute(write(id, value));
		expect(service.read().items.find(item => item.id === id)?.effectiveValue).toEqual(value);
		await execute(clear(id));
		expect(service.read().items.find(item => item.id === id)?.effectiveValue).toEqual(original.effectiveValue);
	}
});

test("usage polling follows Studio scope changes on the running credential store", async () => {
	const { settings, execute } = fixture();
	const auth = await AuthStorage.create(":memory:");
	const interval = spyOn(auth.usage, "setRefreshInterval");
	const sync = createAuthStorageSettingsSync(settings, auth);
	try {
		expect(interval).toHaveBeenLastCalledWith(300000);
		await execute(write("usage.refreshInterval", "1m", "global"));
		expect(interval).toHaveBeenLastCalledWith(60000);
		await execute(write("usage.refreshInterval", "off"));
		expect(interval).toHaveBeenLastCalledWith(null);
		await execute(clear("usage.refreshInterval"));
		expect(interval).toHaveBeenLastCalledWith(60000);
	} finally {
		sync.stop();
		interval.mockRestore();
		auth.close();
	}
});
