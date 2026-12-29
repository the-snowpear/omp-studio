import { afterEach, beforeEach, describe, expect, test, spyOn, vi } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { AuthStorage, type AssistantMessage, type Model } from "@oh-my-pi/pi-ai";
import { streamGoogleInteractions } from "@oh-my-pi/pi-ai/providers/google-interactions";
import { getBundledModels } from "@oh-my-pi/pi-catalog/models";
import { loginRiskWarning, providerPauseReason, setUnpausedProviders } from "@oh-my-pi/pi-ai/oauth";
import * as catalogAuth from "@oh-my-pi/pi-catalog/compat/auth";
import { Settings } from "../src/config/settings";
import { cfgAuthUnpausedProviders } from "../src/config/model-settings";
import { applyUnpausedProviders } from "../src/session/auth-broker-config";
import type { AgentSession } from "../src/session/agent-session";
import { StudioRuntimeCommandArbiter } from "../src/studio/command-arbiter";
import type { ModelServicesOperation } from "../src/studio/model-services-protocol";
import { StudioInteractionGateway, StudioRemoteInteractionPort } from "../src/studio/services/interaction-port";
import { StudioModelAuthService } from "../src/studio/services/model-auth-service";
import * as browser from "../src/utils/open";
import { beginSettingsTest, restoreSettingsTestState, type SettingsTestState } from "./helpers/settings-test-state";

let settingsState: SettingsTestState | undefined;
beforeEach(() => {
	settingsState = beginSettingsTest();
});
afterEach(() => {
	vi.restoreAllMocks();
	restoreSettingsTestState(settingsState);
});

const pausedProvider = "antigravity-cli";

// v19.4.3 no longer ships a paused OAuth provider. Give the native login policy
// a pause in these fixtures to exercise the same credential and operator paths.
function pauseProvider(): void {
	const policyFor = catalogAuth.authPolicyFor;
	const disabledReason = catalogAuth.providerDisabledReason;
	const policy = policyFor(pausedProvider)!;
	const reason = "Paused until the operator confirms the account risk.";
	spyOn(catalogAuth, "authPolicyFor").mockImplementation(id =>
		id === pausedProvider ? { ...policy, disabled: reason } : policyFor(id),
	);
	spyOn(catalogAuth, "providerDisabledReason").mockImplementation(id =>
		id === pausedProvider ? reason : disabledReason(id),
	);
}

describe("Studio native model authentication", () => {
	test("paused credentials stay stored; only an explicit global restore reaches the native login risk challenge", async () => {
		pauseProvider();
		const provider = pausedProvider;
		const auth = await AuthStorage.create(":memory:");
		setUnpausedProviders([provider]);
		await auth.credentials.upsert(provider, {
			type: "oauth",
			access: "saved-access",
			refresh: "saved-refresh",
			expires: Date.now() + 3_600_000,
			email: "saved@example.test",
		});
		const credentialId = auth.credentials.list(provider)[0]!.id;
		setUnpausedProviders([]);
		const settings = Settings.isolated();
		const fetch = spyOn(globalThis, "fetch").mockRejectedValue(
			new Error("No provider request is authorized by this test"),
		);
		const refreshes: string[] = [];
		const titles: string[] = [];
		const service = new StudioModelAuthService({
			sessionId: "owner",
			settings,
			modelRegistry: {
				authStorage: auth,
				refreshProvider: async (_id: string, strategy: string) => {
					refreshes.push(strategy);
				},
			},
			refreshScopedModels: async () => {},
		} as unknown as AgentSession);
		service.interaction = {
			input: async (request: { title: string }) => {
				titles.push(request.title);
				return "no";
			},
			pending: () => undefined,
			notify: () => {},
			cancelCommand: () => {},
		} as unknown as StudioInteractionGateway;
		try {
			const paused = (await service.list("owner")).providers.find(row => row.id === provider)!;
			expect(paused).toMatchObject({ paused: true, available: false, pauseReason: providerPauseReason(provider) });
			expect(JSON.stringify(paused)).not.toContain("saved-access");
			await expect(service.login("owner", provider)).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
			expect(titles).toEqual([]);
			await expect(
				service.execute({
					kind: "models.auth.unpause",
					sessionId: "owner",
					providerId: provider,
					scope: "session",
					confirmed: true,
				} as unknown as Extract<ModelServicesOperation, { kind: "models.auth.unpause" }>),
			).rejects.toThrow();
			expect(cfgAuthUnpausedProviders.get(settings)).toEqual([]);
			await service.execute({
				kind: "models.auth.unpause",
				sessionId: "owner",
				providerId: provider,
				scope: "global",
				confirmed: true,
			});
			expect(settings.getGlobalSettings().auth).toMatchObject({ unpausedProviders: [provider] });
			expect(auth.credentials.list(provider)[0]?.id).toBe(credentialId);
			expect((await service.list("owner")).providers.find(row => row.id === provider)).toMatchObject({
				paused: false,
				available: true,
				authenticated: true,
				credentialSource: "oauth",
			});
			expect((await service.login("owner", provider)).cancelled).toBe(true);
			expect(titles).toHaveLength(1);
			expect(titles[0]).toContain(loginRiskWarning(provider)!);
			expect(refreshes).toEqual(["offline"]);
			expect(auth.credentials.list(provider)[0]?.id).toBe(credentialId);
			expect(fetch).not.toHaveBeenCalled();
		} finally {
			service.dispose();
			auth.close();
		}
	});

	test("a repository unpause list never grants a paused provider or changes the operator list", async () => {
		pauseProvider();
		const directory = await fs.mkdtemp(path.join(os.tmpdir(), "studio-auth-project-"));
		const agentDir = path.join(directory, "agent");
		await Bun.write(
			path.join(directory, ".omp", "config.yml"),
			"auth:\n  unpausedProviders: [antigravity-cli, project-only]\n",
		);
		await Bun.write(path.join(agentDir, "config.yml"), "auth:\n  unpausedProviders: [operator-only]\n");
		const auth = await AuthStorage.create(":memory:");
		let service: StudioModelAuthService | undefined;
		try {
			const settings = await Settings.loadReadOnly({ cwd: directory, agentDir });
			applyUnpausedProviders(settings);
			service = new StudioModelAuthService({
				sessionId: "owner",
				settings,
				modelRegistry: { authStorage: auth },
			} as unknown as AgentSession);
			expect(cfgAuthUnpausedProviders.get(settings)).toEqual(["antigravity-cli", "project-only"]);
			expect((await service.list("owner")).providers.find(row => row.id === "antigravity-cli")?.paused).toBe(true);
			await expect(service.login("owner", "antigravity-cli")).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
			expect(settings.getGlobalSettings().auth).toMatchObject({ unpausedProviders: ["operator-only"] });
		} finally {
			service?.dispose();
			auth.close();
			await fs.rm(directory, { recursive: true, force: true });
		}
	});

	test("cancellation wins over a late native login success without starting a roster refresh", async () => {
		const auth = await AuthStorage.create(":memory:");
		const cancelled = Promise.withResolvers<undefined>();
		let signal: AbortSignal | undefined;
		let refreshes = 0;
		spyOn(auth.oauth, "login").mockImplementation(async (_provider, control) => {
			signal = control.signal;
			control.signal?.addEventListener("abort", () => cancelled.resolve(undefined), { once: true });
			return cancelled.promise;
		});
		const service = new StudioModelAuthService({
			sessionId: "owner",
			modelRegistry: {
				authStorage: auth,
				refreshProvider: async () => {
					refreshes++;
				},
			},
			refreshScopedModels: async () => {},
		} as unknown as AgentSession);
		service.interaction = {
			pending: () => undefined,
			notify: () => {},
			cancelCommand: () => {},
		} as unknown as StudioInteractionGateway;
		try {
			const running = service.login("owner", "typesafe");
			expect(service.isBusy()).toBe(true);
			expect(signal?.aborted).toBe(false);
			expect(service.cancel("owner", "typesafe")).toEqual({ cancelled: true });
			expect((await running).cancelled).toBe(true);
			expect(signal?.aborted).toBe(true);
			expect(service.isBusy()).toBe(false);
			expect(refreshes).toBe(0);
		} finally {
			service.dispose();
			auth.close();
		}
	});

	test("a provider-waiting login keeps its worker busy even without a pending Deck input", async () => {
		const auth = await AuthStorage.create(":memory:");
		const deferred = Promise.withResolvers<undefined>();
		spyOn(auth.oauth, "login").mockImplementation(async () => deferred.promise);
		const service = new StudioModelAuthService({
			sessionId: "owner",
			modelRegistry: { authStorage: auth, refreshProvider: async () => {} },
			refreshScopedModels: async () => {},
		} as unknown as AgentSession);
		service.interaction = {
			pending: () => undefined,
			notify: () => {},
			cancelCommand: () => {},
		} as unknown as StudioInteractionGateway;
		try {
			expect(service.isBusy()).toBe(false);
			const running = service.login("owner", "typesafe");
			expect(service.isBusy()).toBe(true);
			expect(service.interaction.pending()).toBeUndefined();
			deferred.resolve(undefined);
			await running;
			expect(service.isBusy()).toBe(false);
		} finally {
			service.dispose();
			auth.close();
		}
	});

	test.each([
		{ providerId: "github-copilot", outcome: "authorize" },
		{ providerId: "openai-codex-device", outcome: "cancel" },
		{ providerId: "kiro", outcome: "profile prompt" },
		{ providerId: "mistral", outcome: "browser-only" },
		{ providerId: "github-copilot", outcome: "legacy client" },
	] as const)("$providerId browser sign-in supports $outcome", async ({ providerId, outcome }) => {
		const auth = await AuthStorage.create(":memory:");
		const polling = Promise.withResolvers<undefined>();
		const profilePromptOpened = Promise.withResolvers<void>();
		const url = "https://example.test/authorize";
		const userCode = "ABCD-1234";
		const instructions = outcome === "browser-only" ? "Approve sign-in in the browser" : `Enter code: ${userCode}`;
		const notify = vi.fn();
		const refreshProvider = vi.fn(async () => {});
		const arbiter = new StudioRuntimeCommandArbiter(
			() => ({ runtimeEpoch: 1, stateVersion: 0, isStreaming: false, isCompacting: false }),
			[],
		);
		const port = new StudioRemoteInteractionPort(
			arbiter,
			pending => {
				if (pending.request.kind === "input") profilePromptOpened.resolve();
			},
			() => {},
		);
		const gateway = new StudioInteractionGateway(notify);
		gateway.bind(port);
		const open = spyOn(browser, "openPath").mockImplementation(() => {});
		spyOn(auth.oauth, "login").mockImplementation(async (_provider, control) => {
			if (outcome === "browser-only") control.onAuth?.({ url, instructions });
			else if (outcome === "cancel") control.onAuth?.({ url, userCode });
			else control.onAuth?.({ url, userCode, instructions });
			control.signal?.addEventListener("abort", () => polling.resolve(undefined), { once: true });
			await polling.promise;
			if (outcome === "profile prompt") {
				expect(await control.onPrompt?.({ message: "Choose your Kiro profile" })).toBe("1");
			}
			return undefined;
		});
		const service = new StudioModelAuthService({
			sessionId: "owner",
			modelRegistry: { authStorage: auth, refreshProvider },
			refreshScopedModels: async () => {},
		} as unknown as AgentSession);
		service.interaction = gateway;
		try {
			const read = (attemptId = "current-login") =>
				service.execute({
					kind: "models.auth.deviceCode.read",
					sessionId: "owner",
					providerId,
					attemptId,
				});
			const running = service.login("owner", providerId, outcome === "legacy client" ? undefined : "current-login");
			expect(port.pending()).toBeUndefined();
			expect(await read("another-login")).toEqual({});
			if (outcome === "browser-only" || outcome === "legacy client") {
				expect(open).toHaveBeenCalledWith(url);
				expect(notify).toHaveBeenCalledWith(instructions, "info");
				expect(await read()).toEqual({});
			} else {
				expect(await read()).toMatchObject({ deviceCode: { userCode, url } });
				expect(open).not.toHaveBeenCalled();
				expect(notify).not.toHaveBeenCalled();
			}
			if (outcome === "cancel") {
				const cancel = (attemptId?: string) =>
					service.execute({ kind: "models.auth.cancel", sessionId: "owner", providerId, attemptId });
				expect(await cancel("previous-login")).toEqual({ cancelled: false });
				expect(await cancel()).toEqual({ cancelled: false });
				expect(await read()).toMatchObject({ deviceCode: { userCode, url } });
				expect(await cancel("current-login")).toEqual({ cancelled: true });
			} else {
				polling.resolve(undefined);
			}
			if (outcome === "profile prompt") {
				await profilePromptOpened.promise;
				expect(await read()).toEqual({});
				const profile = port.pending()!.request;
				expect(profile).toMatchObject({ kind: "input", title: "Choose your Kiro profile" });
				port.respond({
					kind: "interaction.respond",
					interactionId: profile.interactionId,
					commandId: profile.commandId,
					decision: "submit",
					value: "1",
				});
			}
			expect((await running).cancelled).toBe(outcome === "cancel");
			expect(await read()).toEqual({});
			expect(refreshProvider).toHaveBeenCalledTimes(outcome === "cancel" ? 0 : 1);
			expect(port.pending()).toBeUndefined();
		} finally {
			service.dispose();
			gateway.unbind(port);
			auth.close();
		}
	});

	test("native Judge API key updates refresh the roster without removing other credentials", async () => {
		const auth = await AuthStorage.create(":memory:");
		await auth.credentials.upsert("typesafe", { type: "api_key", key: "other-provider-key", source: "login" });
		const refreshes: string[] = [];
		let scoped = 0;
		const service = new StudioModelAuthService({
			sessionId: "owner",
			modelRegistry: {
				authStorage: auth,
				refreshProvider: async (id: string) => {
					refreshes.push(id);
				},
			},
			refreshScopedModels: async () => {
				scoped++;
			},
		} as unknown as AgentSession);
		try {
			const saved = await service.execute({
				kind: "models.auth.key.set",
				sessionId: "owner",
				providerId: "liquid",
				apiKey: "liquid-test-key",
			});
			expect(await auth.keys.get("liquid")).toBe("liquid-test-key");
			expect(JSON.stringify(saved)).not.toContain("liquid-test-key");
			const id = auth.credentials.list("liquid")[0]!.id;
			await service.execute({
				kind: "models.auth.key.remove",
				sessionId: "owner",
				providerId: "liquid",
				credentialId: id,
			});
			expect(auth.credentials.list("liquid")).toEqual([]);
			expect(await auth.keys.get("typesafe")).toBe("other-provider-key");
			expect(refreshes).toEqual(["liquid", "liquid"]);
			expect(scoped).toBe(2);
		} finally {
			service.dispose();
			auth.close();
		}
	});
});

test("Google's stored grant, live per-user-quota refusals and scheduled retirements reach the native login list", async () => {
	const provider = "google-ai-ultra";
	const model = getBundledModels(provider)[0] as Model<"google-interactions">;
	const auth = await AuthStorage.create(":memory:");
	const messages: AssistantMessage[] = [];
	const service = new StudioModelAuthService({
		sessionId: "owner",
		messages,
		modelRegistry: { authStorage: auth },
	} as unknown as AgentSession);
	const current = async () => (await service.list("owner")).providers[0]!;
	const credential = {
		type: "oauth" as const,
		accountId: "member",
		access: "fixture-access",
		refresh: "fixture-refresh",
		expires: Date.now() + 3600000,
	};
	try {
		const rows = (await service.list("owner")).providers;
		expect(rows[0]).toMatchObject({
			id: provider,
			loginVariant: provider,
			authStatus: "unauthenticated",
			deviceBoundDays: 7,
			revokeSupported: true,
		});
		expect(rows.find(row => row.id === "opencode-zen")?.name).toBe("OpenCode Console");
		expect(rows.find(row => row.id === "umans")?.name).toBe("Umans AI");
		for (const [id, sunsetDate] of [
			["yolo-auto", "2026-12-18T00:00:00.000Z"],
			["inception", "2026-12-29T00:00:00.000Z"],
		]) {
			expect(rows.find(row => row.id === id)?.deprecation).toEqual({
				sunsetDate,
				status: Date.now() >= Date.parse(sunsetDate) ? "sunset" : "sunsetting",
			});
		}
		await auth.credentials.upsert(provider, { ...credential, scope: "openid email" });
		expect(await current()).toMatchObject({ authenticated: true, authStatus: "plan-not-enabled" });
		await auth.credentials.upsert(provider, {
			...credential,
			access: "new-access",
			refresh: "new-grant",
			expires: credential.expires + 1000,
			scope: catalogAuth.authPolicyFor(provider)!.requiredScope,
		});
		const id = auth.credentials.list(provider)[0]!.id;
		expect(await current()).toMatchObject({ authStatus: "active" });
		for (const [status, detail, authStatus] of [
			[403, "The caller does not have permission", "ineligible"],
			[403, "The OAuth client is not authorized to use this API.", "login-disabled"],
			[429, "You've reached your monthly Google AI Ultra allowance in third-party apps.", "quota-exhausted"],
		] as const) {
			let requests = 0;
			const result = await streamGoogleInteractions(
				model,
				{ messages: [{ role: "user", content: "test", timestamp: Date.now() }] },
				{
					apiKey: "fixture",
					fetch: async () => {
						requests++;
						return Response.json(
							{ error: { code: status, message: detail } },
							{ status, headers: status === 429 ? { "retry-after": "259200" } : {} },
						);
					},
				},
			).result();
			expect(requests).toBe(1);
			messages.push({ ...result, credentialId: id });
			const projection = await current();
			expect(projection).toMatchObject({ authenticated: true, authStatus });
			if (authStatus === "ineligible") expect(projection.upgradeUrl).toBe("https://ai.dev/ultra");
			if (authStatus === "quota-exhausted") {
				expect(Date.parse(projection.quotaExhausted!.resetAt!)).toBeGreaterThan(Date.now() + 2 * 86400000);
				expect(projection.quotaExhausted?.fallbackHints).toEqual(["Gemini API Key", "Antigravity"]);
			}
			expect(JSON.stringify(projection)).not.toContain("fixture-access");
		}
	} finally {
		service.dispose();
		auth.close();
	}
});
