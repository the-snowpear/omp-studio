import { oauthAccountKey } from "@oh-my-pi/pi-ai";
import { providerAccessOff } from "@oh-my-pi/pi-catalog/compat/auth";
import { serviceTierOffersByAccount } from "@oh-my-pi/pi-ai/types";
import { computePolicyDiagnostics } from "../../cli/usage-cli";
import { cfgRetryUsageReservePct, resetWindowSettings } from "../../session/settings";
import { logoutCredential } from "../../slash-commands/helpers/logout";
import { createHash } from "node:crypto";
import type { OAuthAccountSummary, ResetCreditAccountStatus, UsageReport } from "@oh-my-pi/pi-ai";
import {
	isSpendableResetCredit,
	resolveUsedFraction,
	usageSubscriptionPlan,
	type UsageResetCredit,
} from "@oh-my-pi/pi-ai/usage";
import { resetAccountLockKey } from "../../session/codex-auto-reset";
import { resetLockPath, withResetFence } from "../../session/reset-fence";
import type { AgentSession } from "../../session/agent-session";
import type {
	AccountResetOutcome,
	AccountResetRedemption,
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
		const { used, limit: allowance } = limit.amount;
		// Some providers cap the normalized meter at 1 even when they bill overage.
		const fraction =
			finite(used) && finite(allowance) && allowance > 0 && used > allowance
				? used / allowance
				: resolveUsedFraction(limit);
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
				...(Number.isFinite(limit.amount.remaining) ? { remaining: limit.amount.remaining } : {}),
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
function reportDetails(report?: UsageReport) {
	return {
		subscriptionPlan: usageSubscriptionPlan(report),
		...(report?.notes?.length ? { notes: report.notes.slice(0, 16).map(clean).filter(Boolean) } : {}),
	};
}

const resetProviders = ["anthropic", "openai-codex", "stencil"];
const creditRef = (revision: string, row: ResetCreditAccountStatus, id: string) =>
	"credit-" +
	createHash("sha256")
		.update(JSON.stringify([revision, row.provider, row.credentialId, id]))
		.digest("hex")
		.slice(0, 32);

function spendable(row: ResetCreditAccountStatus, credit: UsageResetCredit): boolean {
	if (
		row.error ||
		!resetAccountLockKey(row) ||
		!credit.id?.trim() ||
		row.availableCount < 1 ||
		row.eligible === false ||
		row.redeemableCount === 0 ||
		credit.usable === false ||
		(credit.status !== undefined && credit.status !== "available") ||
		!isSpendableResetCredit(credit) ||
		(row.cooldownUntil && Date.parse(row.cooldownUntil) > Date.now()) ||
		row.credits.filter(other => other.id === credit.id).length !== 1
	)
		return false;
	if (row.provider === "openai-codex") return true;
	if (!credit.usable || !(row.redeemableCount && row.redeemableCount > 0)) return false;
	return (
		row.provider === "stencil" ||
		(row.provider === "anthropic" && row.eligible === true && row.nextCreditId === credit.id)
	);
}

function resetStatus(
	status: ResetCreditAccountStatus | undefined,
	fetched: boolean,
	revision: string | undefined,
	pending: boolean,
	retryAt?: number,
): AccountResetStatus {
	const flags = { ...(pending ? { pending } : {}), ...(retryAt ? { retryAt } : {}) };
	if (!status || status.error) return { state: fetched ? "unavailable" : "unfetched", credits: [], ...flags };
	return {
		state: "available",
		...flags,
		...(status.reason ? { reason: clean(status.reason) } : {}),
		...(status.cooldownUntil ? { cooldownUntil: clean(status.cooldownUntil) } : {}),
		availableCount: status.availableCount,
		...(status.redeemableCount === undefined ? {} : { redeemableCount: status.redeemableCount }),
		...(status.eligible === undefined ? {} : { eligible: status.eligible }),
		credits: status.credits.slice(0, 64).map(credit => ({
			...(revision && credit.id
				? {
						creditId: creditRef(revision, status, credit.id),
						redeemable: !pending && !retryAt && spendable(status, credit),
						next: status.nextCreditId === credit.id,
					}
				: {}),
			...(credit.blocking?.length ? { blocking: credit.blocking.slice(0, 32).map(clean) } : {}),
			...(credit.grantedAt ? { grantedAt: clean(credit.grantedAt) } : {}),
			title: clean(credit.title ?? credit.program ?? ""),
			...(credit.status ? { status: clean(credit.status) } : {}),
			...(credit.expiresAt ? { expiresAt: clean(credit.expiresAt) } : {}),
			...(finite(credit.remainingCount) ? { remainingCount: credit.remainingCount } : {}),
			...(credit.usable === undefined ? {} : { usable: credit.usable }),
			...(credit.requiresLimit === undefined ? {} : { requiresLimit: credit.requiresLimit }),
			clears: (credit.clears ?? []).slice(0, 32).map(clean),
		})),
	};
}

/** Quota reads bypass AgentSession's auto-redemption heartbeat. Only redeem() can spend. */
export class StudioAccountStatusService {
	#reports: UsageReport[] = [];
	#revision = crypto.randomUUID();
	#redeeming = false;
	#pending = new Map<string, UsageResetCredit>();
	#retryAt = new Map<string, number>();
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

	async #listCredits(provider: string, signal: AbortSignal): Promise<ResetCreditAccountStatus[]> {
		const auth = this.session.modelRegistry.authStorage;
		if (!auth.oauth.accounts(provider).length) return [];
		// Discovery can be rate-limited independently of usage. Retain the last balance
		// during the hold, but never treat it as a current offer or settlement proof.
		const previous = this.#resets.filter(row => row.provider === provider);
		if ((this.#retryAt.get(provider) ?? 0) > Date.now()) return previous;
		this.#retryAt.delete(provider);
		const rows = await auth.resets.list({
			provider,
			sessionId: this.session.sessionId,
			signal,
			baseUrlResolver: candidate => this.session.modelRegistry.getProviderBaseUrl?.(candidate),
		});
		const delays = rows.flatMap(row => (finite(row.retryAfterMs) ? [row.retryAfterMs || 60_000] : []));
		if (delays.length) {
			this.#retryAt.set(provider, Date.now() + Math.max(...delays));
			return rows.map(row =>
				row.retryAfterMs === undefined
					? row
					: (previous.find(
							item =>
								item.credentialId === row.credentialId &&
								resetAccountLockKey(item) === resetAccountLockKey(row),
						) ?? row),
			);
		}
		return rows;
	}

	async redeem(input: AccountResetRedemption): Promise<AccountResetOutcome> {
		const { sessionId, provider, credentialId, creditId } = input;
		const refused = (code: string): AccountResetOutcome => ({ state: "refused", code });
		if (sessionId !== this.session.sessionId || !input.confirmed) return refused("offer_changed");
		if (this.#redeeming || this.#refreshing) return refused("reset_in_progress");
		const rows = this.#resets.filter(row => row.provider === provider && row.credentialId === credentialId);
		const row = rows.length === 1 ? rows[0] : undefined;
		const key = row && resetAccountLockKey(row);
		const credit = row?.credits.find(item => creditRef(this.#revision, row, item.id) === creditId);
		if (!row || !key || !credit || !spendable(row, credit) || this.#pending.has(key) || this.#retryAt.has(provider))
			return refused("offer_changed");

		// Retire every reference for this account before the first await, including on transport loss.
		this.#redeeming = true;
		this.#resets = this.#resets.filter(item => item !== row);
		const generation = this.#generation;
		let sent = false;
		try {
			return await withResetFence<AccountResetOutcome>(
				resetLockPath(key),
				async () => refused("fenced"),
				async mark => {
					const auth = this.session.modelRegistry.authStorage;
					await auth.credentials.reload();
					const live = (await this.#listCredits(provider, AbortSignal.timeout(10_000))).filter(
						item => item.provider === provider && item.credentialId === credentialId,
					);
					const current = live.length === 1 ? live[0] : undefined;
					if (!current || current.error || this.#retryAt.has(provider)) return refused("credit_list_failed");
					const grant = current.credits.find(item => item.id === credit.id);
					const account = auth.oauth
						.accounts(provider, sessionId)
						.find(item => item.credentialId === credentialId);
					if (
						!account ||
						resetAccountLockKey({ ...account, provider }) !== key ||
						resetAccountLockKey(current) !== key ||
						current.availableCount !== row.availableCount ||
						current.nextCreditId !== row.nextCreditId ||
						!grant ||
						!spendable(current, grant) ||
						grant.remainingCount !== credit.remainingCount ||
						grant.expiresAt !== credit.expiresAt ||
						grant.program !== credit.program ||
						JSON.stringify(grant.clears) !== JSON.stringify(credit.clears) ||
						generation !== this.#generation ||
						sessionId !== this.session.sessionId
					)
						return refused("offer_changed");
					const { outcome } = await mark(async () => {
						if (generation !== this.#generation || sessionId !== this.session.sessionId)
							return { ok: false, code: "offer_changed" };
						sent = true;
						this.#pending.set(key, credit);
						const { email, accountId, orgId } = current;
						return this.session.redeemResetCredit(
							{ provider, credentialId, creditId: grant.id, email, accountId, orgId },
							AbortSignal.timeout(15_000),
						);
					});
					if (outcome.ok)
						return { state: "redeemed", code: "reset", cleared: outcome.cleared?.slice(0, 32).map(clean) };
					if (
						[
							"no_credit",
							"ineligible",
							"nothing_to_reset",
							"cooldown",
							"offer_changed",
							"no_account",
							"credit_list_failed",
							"account_unavailable",
							"unsupported_provider",
							"credit_choice_required",
							"unavailable",
							"reset_in_progress",
							"already_redeemed",
						].includes(outcome.code) ||
						/^http_4\d\d$/u.test(outcome.code)
					) {
						this.#pending.delete(key);
						return refused(outcome.code);
					}
					return { state: "unknown", code: "reset_unconfirmed" };
				},
			);
		} catch {
			return sent ? { state: "unknown", code: "reset_unconfirmed" } : refused("credit_list_failed");
		} finally {
			this.#redeeming = false;
		}
	}

	dispose(): void {
		this.#generation++;
		this.#resets = [];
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
		if (refresh && !this.#redeeming) {
			this.#refreshing ??= (async () => {
				const generation = this.#generation;
				const controller = new AbortController();
				this.#abort = controller;
				const timer = setTimeout(() => controller.abort(), 30000);
				try {
					const reports = auth.usage.invalidate(undefined, controller.signal).then(() =>
						auth.usage.reports({
							signal: controller.signal,
							baseUrlResolver: provider => this.session.modelRegistry.getProviderBaseUrl?.(provider),
						}),
					);
					const resets = Promise.all(
						resetProviders.map(provider => this.#listCredits(provider, controller.signal).catch(() => [])),
					);
					const [usage, credits] = await Promise.allSettled([reports, resets]);
					if (generation !== this.#generation) return;
					this.#reports = usage.status === "fulfilled" ? (usage.value ?? []) : [];
					this.#usageUnavailable = usage.status === "rejected" || usage.value === null;
					this.#revision = crypto.randomUUID();
					this.#resets = credits.status === "fulfilled" ? credits.value.flat() : [];
					for (const row of this.#resets) {
						const key = resetAccountLockKey(row);
						if (!key || row.error || this.#retryAt.has(row.provider)) continue;
						const prior = this.#pending.get(key);
						if (!prior) continue;
						const next = row.credits.find(credit => credit.id === prior.id);
						if (
							!next ||
							!isSpendableResetCredit(next) ||
							(next.remainingCount !== undefined &&
								prior.remainingCount !== undefined &&
								next.remainingCount < prior.remainingCount)
						)
							this.#pending.delete(key);
					}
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
			const source = auth.keys.source(provider);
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
				const key = resetAccountLockKey({ ...account, provider });
				const resets = this.#resets.filter(
					item => item.provider === provider && item.credentialId === account.credentialId,
				);
				const reset = resets.length === 1 ? resets[0] : undefined;
				const sameOwner = !!key && !!reset && key === resetAccountLockKey(reset);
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
					origin: "oauth",
					active: account.active && source?.kind === "oauth",
					activeCredential: account.active && source?.kind === "oauth" && !!model,
					selection: stickyId === account.credentialId ? (sticky?.explicit ? "pinned" : "affinity") : "available",
					credentialId: account.credentialId,
					...reportDetails(report),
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
						reset && resetAccountLockKey(reset) && !sameOwner ? undefined : reset,
						this.#refreshedAt !== undefined,
						details && sameOwner ? this.#revision : undefined,
						!!key && this.#pending.has(key),
						this.#retryAt.get(provider),
					),
				});
			}
			const keyReports = this.#reports.filter(report => report.provider === provider && !assigned.has(report));
			const keys = auth.credentials.list(provider).filter(row => row.credential.type === "api_key");
			const override = source && (source.kind === "env" || source.kind === "config" || source.kind === "runtime");
			for (const key of override || (!keys.length && !native.length && source) ? [...keys, undefined] : keys) {
				const credentialId = key?.id;
				const matches = keyReports.filter(
					report =>
						report.metadata?.credentialId === credentialId && (credentialId !== undefined || !native.length),
				);
				const report = matches.sort((left, right) => right.fetchedAt - left.fetchedAt)[0];
				if (report) matches.forEach(row => assigned.add(row));
				const active =
					credentialId === undefined
						? !!model && !!override
						: source?.kind === "api_key" && credentialId === stickyId;
				accounts.push({
					id: accountId(provider, credentialId === undefined ? "key" : String(credentialId)),
					provider,
					label: typeof report?.metadata?.email === "string" ? clean(report.metadata.email) : provider,
					source: key || source?.concrete ? "api-key" : "ambient",
					origin: key
						? key.credential.type === "api_key" && key.credential.source === "login"
							? "login"
							: "api_key"
						: source?.kind,
					...(!key && source?.kind === "env" && source.envVar ? { envVar: clean(source.envVar) } : {}),
					active,
					activeCredential: active && !!model,
					credentialId,
					...reportDetails(report),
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
				...reportDetails(report),
				reportedAt: report.fetchedAt,
				limits: projectQuota(report, details),
			}));
		// The same informational description as native /status, not an account selection key.
		const provider = this.session.model?.provider;
		const description = details && provider ? auth.keys.describe?.(provider, this.session.sessionId) : undefined;
		const result: AccountStatusResult = {
			...(provider && description ? { currentSource: { provider, description: clean(description) } } : {}),
			accounts: accounts.slice(0, 200),
			unassigned: unassigned.slice(0, 200),
			...(this.#refreshedAt === undefined ? {} : { refreshedAt: this.#refreshedAt }),
			refreshing: this.#refreshing !== undefined || this.#redeeming,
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
