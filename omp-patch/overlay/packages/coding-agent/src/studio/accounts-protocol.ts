import { runtimeText } from "./locale";

export interface AccountQuotaScope {
	provider: string;
	accountId?: string;
	projectId?: string;
	orgId?: string;
	modelId?: string;
	tier?: string;
	windowId?: string;
	shared?: boolean;
	sharedGroup?: string;
}
export type AccountUsageUnit = "percent" | "tokens" | "requests" | "credits" | "usd" | "minutes" | "bytes" | "unknown";
export interface AccountUsageAmount {
	unit: AccountUsageUnit;
	used?: number;
	limit?: number;
	remaining?: number;
}
export type AccountResetPolicyKey =
	| "codexResets.autoRedeem5h"
	| "codexResets.autoRedeemWeekly"
	| "claudeResets.autoRedeem5h"
	| "claudeResets.autoRedeemWeekly"
	| "claudeResets.autoRedeemFable";
export interface AccountResetPolicy {
	window: "5h" | "weekly" | "fable";
	key: AccountResetPolicyKey;
	mode: "unset" | "yes" | "no";
	source: "env" | "runtime" | "overlay" | "project" | "global" | "default";
}
export interface AccountQuotaWindow {
	equivalentListPriceUsd?: number;
	googleSearchGrounding?: boolean;
	amount?: AccountUsageAmount;
	resetWindow?: AccountResetPolicy["window"];
	id: string;
	label: string;
	status: "ok" | "warning" | "exhausted" | "unknown";
	usedFraction?: number;
	resetsAt?: number;
	model?: string;
	scope?: AccountQuotaScope;
	notes?: string[];
	resetLabel?: string;
}
export interface AccountResetCredit {
	title: string;
	status?: string;
	expiresAt?: string;
	remainingCount?: number;
	usable?: boolean;
	requiresLimit?: boolean;
	clears: string[];
}
export interface AccountResetStatus {
	state: "unfetched" | "available" | "unavailable";
	availableCount?: number;
	redeemableCount?: number;
	eligible?: boolean;
	credits: AccountResetCredit[];
}
export interface AccountRoutingPolicy {
	priority: number;
	reservePct: number;
	reserveSource: "global" | "override";
	state: "eligible" | "inside-reserve" | "exhausted" | "unknown";
	remainingPct?: number;
	reclaimAbovePct?: number;
}
export interface StudioAccountStatus {
	equivalentListPriceUsd?: number;
	googleSearchGrounding?: boolean;
	policy?: AccountRoutingPolicy;
	subscriptionPlan?: string;
	fastEligibility?: { model: string; tier: "priority" | "ultrafast"; state: "eligible" | "unavailable" | "unknown" };
	credentialId?: number;
	activeCredential?: boolean;
	/** Explicit /session pin is different from automatic provider cache affinity. */
	selection?: "pinned" | "affinity" | "available";
	resetPolicies?: AccountResetPolicy[];
	id: string;
	provider: string;
	label: string;
	organization?: string;
	source: "oauth" | "api-key" | "ambient";
	active: boolean;
	limits: AccountQuotaWindow[];
	reportedAt?: number;
	resets: AccountResetStatus;
}
export interface AccountStatusResult {
	accounts: StudioAccountStatus[];
	unassigned: Array<{ provider: string; reportedAt: number; limits: AccountQuotaWindow[] }>;
	refreshedAt?: number;
	refreshing: boolean;
	usageUnavailable: boolean;
	truncated: boolean;
}

export interface SessionOAuthAccountsReadModel {
	sessionId: string;
	provider: string | null;
	streaming: boolean;
	accounts: Array<{
		credentialId: number;
		label: string;
		active: boolean;
		selection: "pinned" | "affinity" | "available";
	}>;
}
export type SessionAccountsOperation =
	| { kind: "session.accounts.oauth.list"; sessionId: string }
	| { kind: "session.accounts.pin"; sessionId: string; provider: string; credentialId: number }
	| { kind: "session.accounts.unpin"; sessionId: string; provider: string };
export const SESSION_ACCOUNTS_KINDS = [
	"session.accounts.oauth.list",
	"session.accounts.pin",
	"session.accounts.unpin",
] as const;
export type SessionAccountsResultMap = { [K in SessionAccountsOperation["kind"]]: SessionOAuthAccountsReadModel };
export function isSessionAccountsKind(kind: string): kind is SessionAccountsOperation["kind"] {
	return (SESSION_ACCOUNTS_KINDS as readonly string[]).includes(kind);
}
export function validateSessionAccountsOperation(value: unknown): void {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new Error(runtimeText("账户操作无效", "Invalid account operation"));
	const input = value as Record<string, unknown>;
	if (typeof input.kind !== "string" || !isSessionAccountsKind(input.kind))
		throw new Error(runtimeText("未知账户操作", "Unknown account operation"));
	if (typeof input.sessionId !== "string" || !input.sessionId || input.sessionId.length > 512)
		throw new Error(runtimeText("需要会话标识", "Session identity required"));
	if (input.kind === "session.accounts.oauth.list") return;
	if (typeof input.provider !== "string" || !input.provider || input.provider.length > 512)
		throw new Error(runtimeText("需要服务商标识", "Provider identity required"));
	if (
		input.kind === "session.accounts.pin" &&
		(!Number.isSafeInteger(input.credentialId) || (input.credentialId as number) < 1)
	)
		throw new Error(runtimeText("需要 OAuth 凭据标识", "OAuth credential identity required"));
}
