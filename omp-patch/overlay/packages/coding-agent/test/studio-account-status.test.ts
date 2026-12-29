import { describe, expect, it, mock } from "bun:test";
import { __saveDirsForTests, setAgentDir, TempDir } from "@oh-my-pi/pi-utils";
import type { ResetCreditAccountStatus, ResetCreditTarget } from "@oh-my-pi/pi-ai";
import { StudioModelAuthService } from "../src/studio/services/model-auth-service";
import { authPolicyFor } from "@oh-my-pi/pi-catalog/compat/auth";
import { Settings } from "../src/config/settings";
import type { AgentSession } from "../src/session/agent-session";
import { projectQuota, StudioAccountStatusService } from "../src/studio/services/account-status-service";
import { githubCopilotUsageProvider } from "../../ai/src/usage/github-copilot";
import { buildStudioSessionTelemetry, type StudioTelemetrySessionPort } from "../src/studio/session-telemetry";
import type { SessionEntry } from "../src/session/session-entries";

it.each([true, false])("preserves native Copilot token_based_billing=%s quota units", async tokenBasedBilling => {
	const report = await githubCopilotUsageProvider.fetchUsage(
		{
			provider: "github-copilot",
			credential: { type: "oauth", accessToken: "fixture" },
		},
		{
			fetch: async input =>
				String(input).endsWith("/copilot_internal/user")
					? Response.json({
							copilot_plan: "business",
							token_based_billing: tokenBasedBilling,
							quota_snapshots: {
								premium_interactions: {
									entitlement: 1500,
									remaining: 1000,
									percent_remaining: 66.7,
									unlimited: false,
								},
							},
						})
					: Response.json({ login: "fixture" }),
		},
	);
	expect(report).not.toBeNull();
	const quota = projectQuota(report!);
	expect(quota.find(row => row.id === "copilot:premium")?.amount).toMatchObject({
		unit: tokenBasedBilling ? "credits" : "requests",
		used: 500,
		limit: 1500,
	});
});

it("attributes reported Copilot credits to subagents and discarded retries without double counting", () => {
	const entries = [
		{
			id: "retry",
			type: "model_usage",
			purpose: "discarded-turn",
			usage: { aiu: { nano: 150_000_000 }, totalTokens: 20 },
		},
		{ id: "missing", type: "model_usage", purpose: "discarded-turn", usage: { aiuMissing: true, totalTokens: 10 } },
	] as unknown as SessionEntry[];
	const session: StudioTelemetrySessionPort = {
		messages: [],
		getContextBreakdown: () => undefined,
		getSessionStats: () => ({
			tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			cost: 0,
			aiu: { nano: 1_275_000_000, unknownCalls: 2 },
		}),
		sessionManager: {
			getEntriesView: () => entries,
			getUsageStatistics: () => ({ aiuNano: 650_000_000, aiuUnknownCalls: 1 }),
		},
	};
	const input = { sessionId: "credits", capturedAt: "2026-12-06T00:00:00Z", session };
	const credits = {
		unit: "credits" as const,
		reported: 1.275,
		unreportedCalls: 2,
		subagents: { reported: 0.625, unreportedCalls: 1 },
		retries: { reported: 0.15, unreportedCalls: 1 },
	};
	expect(buildStudioSessionTelemetry(input).copilotCredits).toEqual(credits);
	expect(buildStudioSessionTelemetry(input).copilotCredits).toEqual(credits);
});

describe("Studio read-only account status", () => {
	it("refreshes status without redemption or ambiguous cross-organization quota assignment", async () => {
		const reports = mock(async () => [
			{
				provider: "anthropic",
				fetchedAt: 10,
				metadata: { accountId: "shared" },
				raw: { token: "secret" },
				limits: [
					{
						id: "weekly",
						label: "Weekly",
						scope: { provider: "anthropic" },
						amount: { unit: "percent", used: 75 },
					},
				],
			},
		]);
		const listResets = mock(async () => [
			{
				provider: "anthropic",
				credentialId: 1,
				active: true,
				availableCount: 2,
				credits: [{ id: "private-credit-id", title: "Reset", remainingCount: 2, usable: true, clears: ["weekly"] }],
			},
		]);
		const redeem = mock(async () => {
			throw new Error("must never redeem");
		});
		const auth = {
			credentials: { list: () => [{ provider: "anthropic", credential: { type: "oauth", access: "private-key" } }] },
			keys: { source: () => ({ concrete: true }) },
			oauth: {
				policy: () => undefined,
				accounts: (provider: string) =>
					provider === "anthropic"
						? [
								{
									credentialId: 1,
									position: 0,
									accountId: "shared",
									orgId: "org-a",
									email: "user@example.com",
									active: true,
								},
								{
									credentialId: 2,
									position: 1,
									accountId: "shared",
									orgId: "org-b",
									email: "user@example.com",
									active: false,
								},
							]
						: [],
			},
			usage: { invalidate: async () => {}, reports },
			resets: { list: listResets, redeem },
		};
		const service = new StudioAccountStatusService({
			sessionId: "session",
			settings: Settings.isolated(),
			modelRegistry: { authStorage: auth, getAvailable: () => [] },
		} as unknown as AgentSession);
		const cold = await service.get(false);
		expect(reports).toHaveBeenCalledTimes(0);
		expect(cold.accounts[0]?.resets.state).toBe("unfetched");
		const [result] = await Promise.all([service.get(true), service.get(true)]);
		expect(reports).toHaveBeenCalledTimes(1);
		expect(listResets).toHaveBeenCalledTimes(1);
		expect(redeem).toHaveBeenCalledTimes(0);
		expect(result.accounts.every(account => account.limits.length === 0)).toBe(true);
		expect(result.unassigned[0]?.limits[0]?.usedFraction).toBe(0.75);
		expect(result.accounts[0]?.resets.availableCount).toBe(2);
		const wire = JSON.stringify(result);
		for (const secret of ["private-key", "private-credit-id", '"raw"', "secret"])
			expect(wire.includes(secret)).toBe(false);
		service.dispose();
	});
});

it.each(["reset", "ineligible", "lost"])(
	"spends only the confirmed grant once and reconciles %s by reading",
	async outcome => {
		using temp = TempDir.createSync("studio-reset-");
		const restore = __saveDirsForTests();
		setAgentDir(temp.path());
		try {
			const provider = "openai-codex";
			const identity = { provider, credentialId: 32, email: "fixture@example.test", orgId: "team", active: false };
			const row: ResetCreditAccountStatus = {
				...identity,
				availableCount: 2,
				credits: [
					{ id: "private-first", status: "available" },
					{ id: "private-second", status: "available" },
				],
			};
			const list = mock(async () => [structuredClone(row)]);
			const redeemResetCredit = mock(async (target: ResetCreditTarget) => {
				expect(target).toMatchObject({ provider, credentialId: 32, creditId: "private-second", orgId: "team" });
				if (outcome === "lost") throw new Error("transport lost after send");
				return { ok: outcome === "reset", code: outcome };
			});
			const auth = {
				keys: { source: () => ({ kind: "oauth" }) },
				credentials: { list: () => [{ provider, credential: { type: "oauth" } }], reload: async () => {} },
				oauth: { accounts: (id: string) => (id === provider ? [identity] : []), policy: () => undefined },
				usage: { invalidate: async () => {}, reports: async () => [] },
				resets: { list },
			};
			const service = new StudioAccountStatusService({
				sessionId: "s",
				settings: Settings.isolated(),
				redeemResetCredit,
				modelRegistry: { authStorage: auth, getAvailable: () => [] },
			} as unknown as AgentSession);
			const read = async () => (await service.get(true, true)).accounts[0]!.resets;
			const initial = await read();
			expect(JSON.stringify(initial)).not.toContain("private-second");
			const input = {
				kind: "accounts.reset.redeem",
				sessionId: "s",
				provider,
				credentialId: 32,
				creditId: initial.credits[1]!.creditId!,
				confirmed: true,
			} as const;
			expect(initial.credits[1]!.redeemable).toBe(true);
			expect((await service.redeem({ ...input, credentialId: 31 })).state).toBe("refused");
			expect((await service.redeem({ ...input, provider: "anthropic" })).state).toBe("refused");
			row.credits[1]!.id = "private-replacement";
			expect((await service.redeem(input)).code).toBe("offer_changed");
			row.credits[1]!.id = "private-second";
			const next = { ...input, creditId: (await read()).credits[1]!.creditId! };
			expect((await service.redeem(input)).state).toBe("refused");
			expect(redeemResetCredit).not.toHaveBeenCalled();
			const [result, duplicate] = await Promise.all([service.redeem(next), service.redeem(next)]);
			expect(result.state).toBe(outcome === "lost" ? "unknown" : outcome === "reset" ? "redeemed" : "refused");
			expect(duplicate.state).toBe("refused");
			const status = await read();
			expect(!!status.pending).toBe(outcome !== "ineligible");
			if (outcome === "lost") expect(status.credits.every(item => !item.redeemable)).toBe(true);
			row.credits.pop();
			row.availableCount--;
			expect((await read()).pending).toBeUndefined();
			expect((await service.redeem(next)).state).toBe("refused");
			expect(redeemResetCredit).toHaveBeenCalledTimes(1);
			service.dispose();
		} finally {
			restore();
		}
	},
);

it("retains the last reset balance during provider backoff without offering stale credit", async () => {
	const provider = "stencil";
	const account = { provider, credentialId: 7, active: false, accountId: "pass" };
	let held = false;
	const list = mock(async () => [
		{
			...account,
			availableCount: 1,
			redeemableCount: 1,
			credits: [{ id: "grant", usable: true }],
			...(held ? { error: "429", retryAfterMs: 30_000 } : {}),
		},
	]);
	const auth = {
		keys: { source: () => ({ kind: "oauth" }) },
		credentials: { list: () => [{ provider, credential: { type: "oauth" } }] },
		oauth: { accounts: (id: string) => (id === provider ? [account] : []), policy: () => undefined },
		usage: { invalidate: async () => {}, reports: async () => [] },
		resets: { list },
	};
	const service = new StudioAccountStatusService({
		sessionId: "s",
		settings: Settings.isolated(),
		modelRegistry: { authStorage: auth, getAvailable: () => [] },
	} as unknown as AgentSession);
	expect((await service.get(true, true)).accounts[0]?.resets.credits[0]?.redeemable).toBe(true);
	held = true;
	await service.get(true, true);
	const status = (await service.get(true, true)).accounts[0]!.resets;
	expect(status.retryAt).toBeGreaterThan(Date.now());
	expect(status.availableCount).toBe(1);
	expect(status.credits[0]!.redeemable).toBe(false);
	expect(list).toHaveBeenCalledTimes(2);
});

it("keeps signed balances, native overage and metering notes on the actual key source", async () => {
	const provider = "neuralwatt";
	const auth = {
		credentials: { list: () => [{ provider, id: 55, credential: { type: "api_key", key: "private-key" } }] },
		keys: { source: () => ({ kind: "env", concrete: true, envVar: "NEURALWATT_API_KEY" }) },
		oauth: { accounts: () => [] },
		sessions: { sticky: () => ({ credentialId: 55 }) },
		usage: {
			invalidate: async () => {},
			reports: async () => [
				{
					provider,
					fetchedAt: 100,
					notes: ["Metered this month: 1 kWh"],
					limits: [
						{
							id: "subscription",
							label: "Subscription",
							scope: { provider },
							status: "warning",
							amount: { unit: "kwh", used: 12, limit: 10, usedFraction: 1 },
						},
						{ id: "credits", label: "Credits", scope: { provider }, amount: { unit: "usd", remaining: -1.25 } },
					],
				},
			],
		},
	};
	const service = new StudioAccountStatusService({
		sessionId: "s",
		model: { provider },
		modelRegistry: { authStorage: auth, getAvailable: () => [] },
	} as unknown as AgentSession);
	const { accounts } = await service.get(true, true);
	expect(accounts[0]).toMatchObject({ origin: "api_key", credentialId: 55, activeCredential: false, limits: [] });
	expect(accounts[1]).toMatchObject({
		origin: "env",
		envVar: "NEURALWATT_API_KEY",
		activeCredential: true,
		notes: ["Metered this month: 1 kWh"],
		limits: [
			{ usedFraction: 1.2, status: "warning", amount: { unit: "kwh" } },
			{ amount: { unit: "usd", remaining: -1.25 } },
		],
	});
	expect(JSON.stringify(accounts)).not.toContain("private-key");
});

it.each([undefined, "Provider unavailable"])(
	"signs out the exact native credential and preserves revocation errors (%s)",
	async signOutError => {
		let accounts = [
			{ credentialId: 31, position: 0, email: "same@example.test", orgId: "one", active: true },
			{ credentialId: 47, position: 1, email: "same@example.test", orgId: "two", active: false },
		];
		const signOut = mock(async (provider: string, id: number) => {
			expect(provider).toBe("anthropic");
			const found = accounts.some(account => account.credentialId === id);
			accounts = accounts.filter(account => account.credentialId !== id);
			return { removed: found, ...(signOutError ? { signOutError } : {}) };
		});
		const refreshProvider = mock(async () => {}),
			refreshScopedModels = mock(async () => {});
		const auth = {
			credentials: {
				list: () => [{ provider: "anthropic", credential: { type: "oauth" } }],
				reload: async () => {},
			},
			oauth: { accounts: () => accounts, policy: () => undefined, signOut },
			keys: { source: () => undefined, describe: () => undefined },
		};
		const service = new StudioAccountStatusService({
			sessionId: "owner",
			settings: Settings.isolated(),
			refreshScopedModels,
			modelRegistry: { authStorage: auth, getAvailable: () => [], refreshProvider },
		} as unknown as AgentSession);
		const rows = (await service.get()).accounts;
		await expect(service.logout("other", rows[1]!.id)).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
		expect(signOut).not.toHaveBeenCalled();
		expect(await service.logout("owner", rows[1]!.id)).toEqual({
			loggedOut: true,
			...(signOutError ? { signOutError } : {}),
		});
		expect(signOut).toHaveBeenCalledWith("anthropic", 47);
		expect(refreshProvider).toHaveBeenCalledWith("anthropic", "online");
		expect(refreshScopedModels).toHaveBeenCalledTimes(1);
		expect((await service.get()).accounts.map(account => account.id)).toEqual([rows[0]!.id]);
		await expect(service.logout("owner", rows[1]!.id)).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
		expect(signOut).toHaveBeenCalledTimes(1);
		service.dispose();
	},
);

it("LiteLLM key and user USD budgets belong to one calling account and absent budgets remain unknown", async () => {
	const reports = mock(async () => [
		{
			provider: "litellm",
			fetchedAt: 100,
			metadata: { accountId: "user" },
			limits: [
				{
					id: "litellm:key:budget",
					label: "Key budget",
					scope: { provider: "litellm" },
					amount: { unit: "usd", used: 4, limit: 25, remaining: 21 },
				},
				{
					id: "litellm:user:budget",
					label: "User budget",
					scope: { provider: "litellm" },
					amount: { unit: "usd", used: 9 },
				},
			],
		},
	]);
	const redeem = mock(async () => {
		throw new Error("must not redeem");
	});
	const auth = {
		credentials: { list: () => [{ provider: "litellm", credential: { type: "oauth" } }] },
		keys: { source: (provider: string) => (provider === "litellm" ? { concrete: true } : undefined) },
		oauth: { accounts: () => [], policy: () => undefined },
		usage: { invalidate: async () => {}, reports },
		resets: { list: async () => [], redeem },
	};
	const service = new StudioAccountStatusService({
		sessionId: "owner",
		settings: Settings.isolated(),
		modelRegistry: { authStorage: auth, getAvailable: () => [] },
	} as unknown as AgentSession);
	const result = await service.get(true, true);
	expect(result.accounts).toHaveLength(1);
	expect(result.unassigned).toEqual([]);
	expect(result.accounts[0]?.limits[0]?.amount).toEqual({ unit: "usd", used: 4, limit: 25, remaining: 21 });
	expect(result.accounts[0]?.limits[1]?.amount).toEqual({ unit: "usd", used: 9 });
	expect(result.accounts[0]?.limits[1]?.usedFraction).toBeUndefined();
	expect(redeem).not.toHaveBeenCalled();
	service.dispose();
});

it("legacy reset consent is read through native migration without extending it to Fable", async () => {
	const settings = Settings.isolated({ "claudeResets.autoRedeem": "yes", "codexResets.autoRedeem": "no" });
	const reports = mock(async () => []),
		resets = mock(async () => []);
	const auth = {
		credentials: {
			list: () => [
				{ provider: "anthropic", credential: { type: "oauth" } },
				{ provider: "openai-codex", credential: { type: "oauth" } },
			],
		},
		keys: { source: () => undefined },
		oauth: {
			policy: () => undefined,
			accounts: (provider: string) => [
				{ credentialId: 1, position: 0, email: provider + "@example.test", active: false },
			],
		},
		usage: { reports },
		resets: { list: resets },
	};
	const service = new StudioAccountStatusService({
		sessionId: "owner",
		settings,
		modelRegistry: { authStorage: auth, getAvailable: () => [] },
	} as unknown as AgentSession);
	const result = await service.get(false);
	const claude = result.accounts.find(row => row.provider === "anthropic")!.resetPolicies!;
	expect(claude.map(row => [row.key, row.mode])).toEqual([
		["claudeResets.autoRedeem5h", "yes"],
		["claudeResets.autoRedeemWeekly", "yes"],
		["claudeResets.autoRedeemFable", "unset"],
	]);
	expect(result.accounts.find(row => row.provider === "openai-codex")?.resetPolicies?.map(row => row.mode)).toEqual([
		"no",
		"no",
	]);
	expect(reports).not.toHaveBeenCalled();
	expect(resets).not.toHaveBeenCalled();
	service.dispose();
});

it("saving a governing-window policy changes only its live native key and performs no quota or credit read", async () => {
	const settings = Settings.isolated();
	const reports = mock(async () => []),
		resets = mock(async () => []);
	const service = new StudioAccountStatusService({
		sessionId: "owner",
		settings,
		modelRegistry: { authStorage: { usage: { reports }, resets: { list: resets } } },
	} as unknown as AgentSession);
	const policy = await service.setResetPolicy("owner", "claudeResets.autoRedeem5h", "no");
	expect(policy).toMatchObject({ window: "5h", key: "claudeResets.autoRedeem5h", mode: "no", source: "global" });
	expect(settings.mirrorState().global.claudeResets).toEqual({ autoRedeem5h: "no" });
	expect(reports).not.toHaveBeenCalled();
	expect(resets).not.toHaveBeenCalled();
	service.dispose();
});

it("quota details opt in to new fields while the old status response remains readable", () => {
	const report = {
		provider: "test",
		fetchedAt: 123,
		limits: [
			{
				id: "weekly",
				label: "Weekly",
				scope: {
					provider: "test",
					projectId: "project",
					orgId: "organization",
					shared: true,
					sharedGroup: "group",
					tier: "low_priority",
				},
				amount: { unit: "percent" as const, usedFraction: 0.8 },
				notes: ["Lower priority allowance"],
				window: { id: "7d", label: "Weekly", resetsAt: 900, resetLabel: "regen" },
			},
		],
	};
	const legacy = projectQuota(report)[0]!;
	expect("scope" in legacy).toBe(false);
	expect("notes" in legacy).toBe(false);
	expect("resetLabel" in legacy).toBe(false);
	expect(projectQuota(report, true)[0]).toMatchObject({
		scope: report.limits[0]!.scope,
		notes: ["Lower priority allowance"],
		resetLabel: "regen",
		resetsAt: 900,
	});
});

it("attributes Google list-price costs and grounding to the right grant and reflects its shared monthly reset", async () => {
	const provider = "google-ai-ultra",
		model = "gemini-4-neon",
		resetAt = Date.now() + 86400000;
	const grants = [1, 2].map(id => ({
		id,
		provider,
		credential: { type: "oauth", scope: authPolicyFor(provider)!.requiredScope },
	}));
	const accounts = grants.map(({ id }) => ({
		credentialId: id,
		position: id - 1,
		accountId: String(id),
		active: id === 1,
	}));
	const entry = (credentialId: number | undefined, total: number) => ({
		type: "message",
		message: { role: "assistant", provider, model, credentialId, usage: { cost: { total } } },
	});
	const signOut = mock(async () => ({ removed: true }));
	const session = {
		sessionId: "owner",
		settings: Settings.isolated(),
		messages: [],
		sessionManager: { getBranchView: () => [entry(1, 1.5), entry(1, 0.5), entry(2, 0.75), entry(undefined, 10)] },
		modelRegistry: {
			getAvailable: () => [{ id: model, provider, webSearch: "gemini" }],
			refreshProvider: async () => {},
			authStorage: {
				credentials: {
					list: (id?: string) => (!id || id === provider ? grants : []),
					revalidate: async () => {},
					reload: async () => {},
				},
				oauth: { accounts: (id: string) => (id === provider ? accounts : []), signOut, policy: () => undefined },
				keys: {
					source: (id: string) => (id === provider ? { kind: "oauth" } : undefined),
					describe: () => undefined,
				},
				usage: {
					invalidate: async () => {},
					reports: async () => [
						{
							provider,
							fetchedAt: Date.now(),
							metadata: { credentialId: 1 },
							limits: [
								{
									id: "neon:tokens",
									label: "Neon",
									status: "exhausted",
									amount: { unit: "percent", used: 100 },
									scope: { provider, windowId: "allowance", modelId: model },
									window: { id: "allowance", resetsAt: resetAt },
								},
							],
						},
					],
				},
			},
		},
		refreshScopedModels: async () => {},
	} as unknown as AgentSession;
	const status = new StudioAccountStatusService(session);
	const auth = new StudioModelAuthService(session, status);
	try {
		const report = await status.get(true, true);
		expect(report.accounts[0]).toMatchObject({
			equivalentListPriceUsd: 2,
			googleSearchGrounding: true,
			limits: [{ equivalentListPriceUsd: 2, googleSearchGrounding: true, resetsAt: resetAt }],
		});
		expect(report.accounts[1]).toMatchObject({ equivalentListPriceUsd: 0.75, limits: [] });
		expect((await auth.list("owner")).providers[0]).toMatchObject({
			authStatus: "quota-exhausted",
			quotaExhausted: { resetAt: new Date(resetAt).toISOString() },
		});
		await status.logout("owner", report.accounts[0]!.id);
		expect(signOut).toHaveBeenCalledWith(provider, 1);
	} finally {
		status.dispose();
		auth.dispose();
	}
});
