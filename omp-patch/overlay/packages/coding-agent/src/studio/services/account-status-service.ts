import { oauthAccountKey } from "@oh-my-pi/pi-ai";
import { providerAccessOff } from "@oh-my-pi/pi-catalog/compat/auth";
import { serviceTierOffersByAccount } from "@oh-my-pi/pi-ai/types";
import { computePolicyDiagnostics } from "../../cli/usage-cli";
import { cfgRetryUsageReservePct, resetWindowSettings } from "../../session/settings";
import { logoutCredential } from "../../slash-commands/helpers/logout";
import { createHash } from "node:crypto";
import type { OAuthAccountSummary, ResetCreditAccountStatus, UsageReport } from "@oh-my-pi/pi-ai";
import { resolveUsedFraction, usageSubscriptionPlan } from "@oh-my-pi/pi-ai/usage";
import type { AgentSession } from "../../session/agent-session";
import type {
	AccountQuotaWindow,
	AccountQuotaScope,
	AccountResetPolicy,
	AccountResetPolicyKey,
	AccountResetStatus,
	AccountStatusResult,
	StudioAccountStatus,
	SessionOAuthAccountsReadModel,
} from "../accounts-protocol";
import { runtimeText } from "../locale";
import { SessionControlError } from "./session-control-service";

const clean = (value: string) =>
	value
		.replace(/[\u0000-\u001f]/gu, " ")
		.trim()
		.slice(0, 512);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const accountId = (provider: string, identity: string) =>
	"account-" +
	createHash("sha256")
		.update(provider + ":" + identity)
		.digest("hex")
		.slice(0, 32);
export function accountMatchesReport(account: OAuthAccountSummary, report: UsageReport): boolean {
	const metadata = report.metadata ?? {};
	if (typeof metadata.credentialId === "number") return metadata.credentialId === account.credentialId;
	if (typeof metadata.orgId === "string" && metadata.orgId !== account.orgId) return false;
	if (typeof metadata.accountId === "string") return metadata.accountId === account.accountId;
	if (typeof metadata.email === "string") return metadata.email === account.email;
	return false;
}
/** List-price usage recorded on attributed replies in this session's active branch. */
function googlePlanCosts(session: AgentSession) {
	const totals = new Map<number, { total: number; byModel: Map<string, number> }>();
	for (const entry of session.sessionManager.getBranchView()) {
		if (entry.type !== "message" || entry.message.role !== "assistant") continue;
		const { provider, credentialId, usage, model } = entry.message;
		if (
			provider !== "google-ai-ultra" ||
			credentialId === undefined ||
			!finite(usage?.cost?.total) ||
			usage.cost.total === 0
		)
			continue;
		const cost = totals.get(credentialId) ?? { total: 0, byModel: new Map<string, number>() };
		cost.total += usage.cost.total;
		cost.byModel.set(model, (cost.byModel.get(model) ?? 0) + usage.cost.total);
		totals.set(credentialId, cost);
	}
	return totals;
}
export function projectQuota(report: UsageReport, details = false): AccountQuotaWindow[] {
	return report.limits.slice(0, 64).map(limit => {
		const fraction = resolveUsedFraction(limit);
		const scope: AccountQuotaScope = { provider: clean(limit.scope.provider) };
		for (const key of ["accountId", "projectId", "orgId", "modelId", "tier", "windowId", "sharedGroup"] as const) {
			const value = limit.scope[key];
			if (value && clean(value)) scope[key] = clean(value);
		}
		if (limit.scope.shared !== undefined) scope.shared = limit.scope.shared;
		const notes = limit.notes?.slice(0, 16).map(clean).filter(Boolean);
		return {
			id: clean(limit.id) || "quota",
			amount: {
				// The provider normalizes token_based_billing per quota window.
				unit: limit.amount.unit,
				...(finite(limit.amount.used) ? { used: limit.amount.used } : {}),
				...(finite(limit.amount.limit) ? { limit: limit.amount.limit } : {}),
				...(finite(limit.amount.remaining) ? { remaining: limit.amount.remaining } : {}),
			},
			...(details
				? {
						scope,
						...(notes?.length ? { notes } : {}),
						...(limit.window?.resetLabel && clean(limit.window.resetLabel)
							? { resetLabel: clean(limit.window.resetLabel) }
							: {}),
					}
				: {}),
			label: clean(limit.label) || "Quota",
			status: limit.status ?? (finite(fraction) ? (fraction >= 1 ? "exhausted" : "ok") : "unknown"),
			...(finite(fraction) ? { usedFraction: fraction } : {}),
			...(finite(limit.window?.resetsAt) ? { resetsAt: limit.window!.resetsAt! } : {}),
			...(limit.scope.modelId ? { model: clean(limit.scope.modelId) } : {}),
		};
	});
}
function resetStatus(status: ResetCreditAccountStatus | undefined, fetched: boolean): AccountResetStatus {
	if (!status || status.error) return { state: fetched ? "unavailable" : "unfetched", credits: [] };
	return {
		state: "available",
		availableCount: status.availableCount,
		...(status.redeemableCount === undefined ? {} : { redeemableCount: status.redeemableCount }),
		...(status.eligible === undefined ? {} : { eligible: status.eligible }),
		credits: status.credits.slice(0, 64).map(credit => ({
			title: clean(credit.title ?? credit.program ?? "Saved reset"),
			...(credit.status ? { status: clean(credit.status) } : {}),
			...(credit.expiresAt ? { expiresAt: clean(credit.expiresAt) } : {}),
			...(finite(credit.remainingCount) ? { remainingCount: credit.remainingCount } : {}),
			...(credit.usable === undefined ? {} : { usable: credit.usable }),
			...(credit.requiresLimit === undefined ? {} : { requiresLimit: credit.requiresLimit }),
			clears: (credit.clears ?? []).slice(0, 32).map(clean),
		})),
	};
}

/** Read-only quota/reset status. Does not call AgentSession's auto-redemption heartbeat. */
export class StudioAccountStatusService {
	#reports: UsageReport[] = [];
	#generation = 0;
	#resets: ResetCreditAccountStatus[] = [];
	#refreshedAt: number | undefined;
	#usageUnavailable = false;
	#refreshing: Promise<void> | undefined;
	#abort: AbortController | undefined;
	constructor(readonly session: AgentSession) {}

	/** Last fetched allowance for this exact stored grant; listing logins never polls providers. */
	googlePlanReport(credentialId: number): UsageReport | undefined {
		const accounts = this.session.modelRegistry.authStorage.oauth.accounts("google-ai-ultra");
		return this.#reports
			.filter(report => {
				if (report.provider !== "google-ai-ultra") return false;
				const owners = accounts.filter(account => accountMatchesReport(account, report));
				return owners.length === 1 && owners[0].credentialId === credentialId;
			})
			.sort((left, right) => right.fetchedAt - left.fetchedAt)[0];
	}

	async listOAuth(sessionId: string): Promise<SessionOAuthAccountsReadModel> {
		this.#requireSessionAccount(sessionId);
		const list = await this.session.listCurrentProviderOAuthAccounts();
		this.#requireSessionAccount(sessionId, list?.provider);
		const sticky = list
			? this.session.modelRegistry.authStorage.sessions.sticky?.(list.provider, sessionId)
			: undefined;
		return {
			sessionId,
			provider: list?.provider ?? null,
			streaming: this.session.isStreaming,
			accounts: (list?.accounts ?? []).map(account => ({
				credentialId: account.credentialId,
				label: clean(account.email ?? account.accountId ?? `#${account.credentialId}`),
				active: account.active,
				selection:
					sticky?.credentialId === account.credentialId ? (sticky.explicit ? "pinned" : "affinity") : "available",
			})),
		};
	}

	async pin(sessionId: string, provider: string, credentialId: number): Promise<SessionOAuthAccountsReadModel> {
		this.#requireSessionAccount(sessionId, provider, true);
		if (!this.session.pinCurrentProviderOAuthAccount(credentialId))
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText(
					"此 OAuth 账户已不可用，请刷新列表",
					"This OAuth account is no longer available; refresh the list",
				),
			);
		return this.listOAuth(sessionId);
	}

	async unpin(sessionId: string, provider: string): Promise<SessionOAuthAccountsReadModel> {
		this.#requireSessionAccount(sessionId, provider, true);
		// Native unpin deliberately leaves automatic cache affinity untouched.
		this.session.unpinCurrentProviderOAuthAccount();
		return this.listOAuth(sessionId);
	}

	#requireSessionAccount(sessionId: string, provider?: string, writing = false): void {
		if (sessionId !== this.session.sessionId || (provider !== undefined && provider !== this.session.model?.provider))
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("会话或当前服务商已改变", "The session or current provider changed"),
			);
		if (writing && this.session.isStreaming)
			throw new SessionControlError(
				"BUSY_STREAMING",
				runtimeText(
					"流式输出期间不能固定或取消固定 OAuth 账户",
					"Cannot pin or unpin an OAuth account while streaming",
				),
			);
	}

	#resetPolicies(provider: string): AccountResetPolicy[] {
		const windows = resetWindowSettings[provider as keyof typeof resetWindowSettings];
		if (!windows) return [];
		return Object.entries(windows).map(([window, setting]) => ({
			window: window as AccountResetPolicy["window"],
			key: setting.id as AccountResetPolicyKey,
			mode: setting.get(this.session.settings),
			source: setting.provenance(this.session.settings),
		}));
	}

	/** Only writes the native governing-window key. No credit listing, redemption or legacy consent expansion. */
	async setResetPolicy(
		sessionId: string,
		key: AccountResetPolicyKey,
		mode: AccountResetPolicy["mode"],
	): Promise<AccountResetPolicy> {
		if (sessionId !== this.session.sessionId)
			throw new SessionControlError("COMMAND_BLOCKED", "The account session changed");
		for (const [provider, windows] of Object.entries(resetWindowSettings)) {
			const entry = Object.entries(windows).find(([, setting]) => setting.id === key);
			if (!entry) continue;
			const [, setting] = entry;
			setting.assertWritable(mode);
			setting.set(this.session.settings, mode);
			await this.session.settings.flush();
			return this.#resetPolicies(provider).find(policy => policy.key === key)!;
		}
		throw new SessionControlError("INVALID_ARGUMENT", "Select a native saved-reset window policy");
	}

	dispose(): void {
		this.#generation++;
		this.#abort?.abort();
	}
	async logout(sessionId: string, id: string): Promise<{ loggedOut: true; signOutError?: string }> {
		if (sessionId !== this.session.sessionId)
			throw new SessionControlError("COMMAND_BLOCKED", "Account session changed");
		const auth = this.session.modelRegistry.authStorage;
		for (const provider of new Set(auth.credentials.list().map(row => row.provider))) {
			const account = auth.oauth
				.accounts(provider, sessionId)
				.find(row => accountId(provider, String(row.credentialId)) === id);
			if (!account) continue;
			const result = await logoutCredential(this.session, provider, account.credentialId);
			if (!result.removed)
				throw new SessionControlError(
					"COMMAND_BLOCKED",
					"This account has already changed; refresh the account list",
				);
			this.#generation++;
			this.#abort?.abort();
			this.#reports = this.#reports.filter(
				report => report.provider !== provider || !accountMatchesReport(account, report),
			);
			this.#resets = this.#resets.filter(
				row => row.provider !== provider || row.credentialId !== account.credentialId,
			);
			return { loggedOut: true, ...(result.signOutError ? { signOutError: result.signOutError } : {}) };
		}
		throw new SessionControlError("INVALID_ARGUMENT", "The selected OAuth account is no longer available");
	}
	async get(refresh = false, details = false): Promise<AccountStatusResult> {
		const auth = this.session.modelRegistry.authStorage;
		if (refresh) {
			this.#refreshing ??= (async () => {
				const generation = this.#generation;
				const controller = new AbortController();
				this.#abort = controller;
				const timer = setTimeout(() => controller.abort(), 30000);
				try {
					const reports = auth.usage
						.invalidate(undefined, controller.signal)
						.then(() => auth.usage.reports({ signal: controller.signal }));
					const resets = Promise.all(
						["anthropic", "openai-codex"].map(provider =>
							auth.oauth.accounts(provider).length
								? auth.resets
										.list({ provider, sessionId: this.session.sessionId, signal: controller.signal })
										.catch(() => [])
								: Promise.resolve([]),
						),
					);
					const [usage, credits] = await Promise.allSettled([reports, resets]);
					if (generation !== this.#generation) return;
					this.#reports = usage.status === "fulfilled" ? (usage.value ?? []) : [];
					this.#usageUnavailable = usage.status === "rejected" || usage.value === null;
					this.#resets = credits.status === "fulfilled" ? credits.value.flat() : [];
					this.#refreshedAt = Date.now();
				} finally {
					clearTimeout(timer);
					this.#abort = undefined;
				}
			})().finally(() => {
				this.#refreshing = undefined;
			});
			await this.#refreshing;
		}
		const available = this.session.modelRegistry.getAvailable("all");
		const providers = new Set([
			...auth.credentials.list().map(row => row.provider),
			...available.map(model => model.provider),
		]);
		const accounts: StudioAccountStatus[] = [];
		const assigned = new Set<UsageReport>();
		for (const provider of providers) {
			const native = auth.oauth.accounts(provider, this.session.sessionId);
			const model = this.session.model?.provider === provider ? this.session.model : undefined;
			const tier = model && this.session.effectiveServiceTier?.(model) === "ultrafast" ? "ultrafast" : "priority";
			const fastOffers = model ? serviceTierOffersByAccount(model, tier) : undefined;
			const sticky = auth.sessions?.sticky?.(provider, this.session.sessionId);
			const stickyId = sticky?.credentialId;
			const google = provider === "google-ai-ultra" && native.length > 0;
			const planCosts = google ? googlePlanCosts(this.session) : undefined;
			const groundingModels = google
				? new Set(
						available
							.filter(model => model.provider === provider && model.webSearch === "gemini")
							.map(model => model.id),
					)
				: undefined;
			const planCredentials = google ? auth.credentials.list(provider) : [];
			for (const account of native) {
				const matches = this.#reports.filter(
					report =>
						report.provider === provider &&
						accountMatchesReport(account, report) &&
						native.filter(candidate => accountMatchesReport(candidate, report)).length === 1,
				);
				const report = matches.sort((left, right) => right.fetchedAt - left.fetchedAt)[0];
				if (report) matches.forEach(item => assigned.add(item));
				const credential = planCredentials.find(row => row.id === account.credentialId)?.credential;
				const grounding =
					credential?.type === "oauth" &&
					!providerAccessOff(provider, credential.scope) &&
					!!groundingModels?.size;
				const cost = planCosts?.get(account.credentialId);
				const limits = report ? projectQuota(report, details || provider === "kiro") : [];
				accounts.push({
					...(cost === undefined ? {} : { equivalentListPriceUsd: cost.total }),
					...(google ? { googleSearchGrounding: grounding } : {}),
					policy: computePolicyDiagnostics(provider, account, report?.limits, {
						globalReservePct: cfgRetryUsageReservePct.get(this.session.settings),
						getAccountPolicy: (provider, identity) => auth.oauth.policy(provider, identity),
					}),
					id: accountId(provider, String(account.credentialId)),
					provider,
					label: clean(account.email ?? account.accountId ?? "Account " + (account.position + 1)),
					...(account.orgName ? { organization: clean(account.orgName) } : {}),
					source: "oauth",
					...(model
						? {
								fastEligibility: {
									model: model.provider + "/" + model.id,
									tier,
									state:
										fastOffers?.[oauthAccountKey(account) ?? ""] === true
											? ("eligible" as const)
											: fastOffers?.[oauthAccountKey(account) ?? ""] === false
												? ("unavailable" as const)
												: ("unknown" as const),
								},
							}
						: {}),
					active: account.active,
					activeCredential: account.active,
					selection: stickyId === account.credentialId ? (sticky?.explicit ? "pinned" : "affinity") : "available",
					credentialId: account.credentialId,
					subscriptionPlan: usageSubscriptionPlan(report),
					resetPolicies: this.#resetPolicies(provider),
					limits: google
						? limits.map(limit => {
								const modelCost = limit.model && cost?.byModel.get(limit.model);
								return {
									...limit,
									...(typeof modelCost === "number" ? { equivalentListPriceUsd: modelCost } : {}),
									...(grounding && limit.model && groundingModels?.has(limit.model)
										? { googleSearchGrounding: true }
										: {}),
								};
							})
						: limits,
					...(report ? { reportedAt: report.fetchedAt } : {}),
					resets: resetStatus(
						this.#resets.find(item => item.provider === provider && item.credentialId === account.credentialId),
						this.#refreshedAt !== undefined,
					),
				});
			}
			const source = auth.keys.source(provider);
			const keyReports = this.#reports.filter(report => report.provider === provider && !assigned.has(report));
			const keys = auth.credentials.list(provider).filter(row => row.credential.type === "api_key");
			for (const key of keys.length ? keys : !native.length && source ? [undefined] : []) {
				const credentialId = key?.id;
				const matches = keyReports.filter(report => report.metadata?.credentialId === credentialId);
				const report = matches.sort((left, right) => right.fetchedAt - left.fetchedAt)[0];
				if (report) matches.forEach(row => assigned.add(row));
				const active =
					credentialId === undefined ? this.session.model?.provider === provider : credentialId === stickyId;
				accounts.push({
					id: accountId(provider, credentialId === undefined ? "key" : String(credentialId)),
					provider,
					label: typeof report?.metadata?.email === "string" ? clean(report.metadata.email) : provider,
					source: key || source?.concrete ? "api-key" : "ambient",
					active,
					activeCredential: active,
					credentialId,
					subscriptionPlan: usageSubscriptionPlan(report),
					limits: report ? projectQuota(report, details || provider === "kiro") : [],
					...(report ? { reportedAt: report.fetchedAt } : {}),
					resets: { state: "unfetched", credits: [] },
				});
			}
		}
		const unassigned = this.#reports
			.filter(report => !assigned.has(report))
			.map(report => ({
				provider: report.provider,
				reportedAt: report.fetchedAt,
				limits: projectQuota(report, details),
			}));
		const result: AccountStatusResult = {
			accounts: accounts.slice(0, 200),
			unassigned: unassigned.slice(0, 200),
			...(this.#refreshedAt === undefined ? {} : { refreshedAt: this.#refreshedAt }),
			refreshing: this.#refreshing !== undefined,
			usageUnavailable: this.#usageUnavailable,
			truncated: accounts.length > 200 || unassigned.length > 200,
		};
		while (Buffer.byteLength(JSON.stringify(result)) > 800000) {
			result.truncated = true;
			if (result.unassigned.length) result.unassigned.pop();
			else result.accounts.pop();
		}
		return result;
	}
}
