import type { AssistantMessage, GooglePlanRefusal, StoredAuthCredential, UsageReport } from "@oh-my-pi/pi-ai";
import { resolveUsedFraction } from "@oh-my-pi/pi-ai/usage";
import { LoginCancelledError, OAuthError } from "@oh-my-pi/pi-ai/error";
import {
	getOAuthCredentialProvider,
	getOAuthProviders,
	loginRiskWarning,
	providerPauseReason,
} from "@oh-my-pi/pi-ai/oauth";
import { authPolicyFor, authProviders, providerAccessOff } from "@oh-my-pi/pi-catalog/compat/auth";
import { cfgAuthUnpausedProviders } from "../../config/model-settings";
import { sanitizeText } from "@oh-my-pi/pi-utils";
import type { AgentSession } from "../../session/agent-session";
import { applyUnpausedProviders } from "../../session/auth-broker-config";
import { logoutCredential, toLogoutAccounts } from "../../slash-commands/helpers/logout";
import { openPath } from "../../utils/open";
import {
	validateModelAuthAttemptId,
	validateModelAuthUnpauseOperation,
	type ModelAuthLoginResult,
	type ModelAuthProvidersResult,
	type ModelServicesOperation,
} from "../model-services-protocol";
import type {
	ModelAuthDeviceCode,
	ModelAuthDeviceCodeResult,
	ModelAuthProvider,
} from "../generated/contracts/model-services";
import { runtimeText } from "../locale";
import type { StudioAccountStatusService } from "./account-status-service";
import type { StudioInteractionGateway } from "./interaction-port";
import { SessionControlError } from "./session-control-service";

const GOOGLE_PLAN = "google-ai-ultra";

/** A more recent quota measurement or a successful request supersedes an earlier refusal. */
function googlePlanState(
	credential: StoredAuthCredential | undefined,
	last: AssistantMessage | undefined,
	report: UsageReport | undefined,
	paused: boolean,
): Pick<ModelAuthProvider, "authStatus" | "authStatusMessage" | "upgradeUrl" | "quotaExhausted"> {
	let refusal: GooglePlanRefusal | undefined = last?.googlePlanRefusal;
	if (refusal?.status === "quota-exhausted" && refusal.resetAt !== undefined && refusal.resetAt <= Date.now())
		refusal = undefined;
	if (report && report.fetchedAt >= (last?.timestamp ?? 0) && (!refusal || refusal.status === "quota-exhausted")) {
		const allowance = report.limits.filter(limit => (limit.scope.windowId ?? limit.window?.id) === "allowance");
		const spent = allowance.find(
			limit =>
				(limit.status === "exhausted" || (resolveUsedFraction(limit) ?? 0) >= 1) &&
				(limit.window?.resetsAt === undefined || limit.window.resetsAt > Date.now()),
		);
		if (spent) refusal = { status: "quota-exhausted", resetAt: spent.window?.resetsAt };
		else if (allowance.length > 0) refusal = undefined;
	}
	if (paused || refusal?.status === "login-disabled")
		return {
			authStatus: "login-disabled",
			authStatusMessage: runtimeText("Google 已暂停 OMP 登录。", "Google has disabled sign-in for OMP."),
		};
	if (!credential || credential.credential.type !== "oauth") return { authStatus: "unauthenticated" };
	if (providerAccessOff(GOOGLE_PLAN, credential.credential.scope) || refusal?.status === "plan-not-enabled")
		return {
			authStatus: "plan-not-enabled",
			authStatusMessage: runtimeText(
				"账户已连接。再次登录可授权使用 Google AI Ultra 计划。",
				"The account is connected. Sign in again to enable your Google AI Ultra plan.",
			),
		};
	if (refusal?.status === "ineligible")
		return {
			authStatus: "ineligible",
			authStatusMessage: runtimeText(
				"此账户需要有效的 Google AI Ultra 订阅。",
				"This account requires an active Google AI Ultra subscription.",
			),
			upgradeUrl: "https://ai.dev/ultra",
		};
	if (refusal?.status === "quota-exhausted")
		return {
			authStatus: "quota-exhausted",
			authStatusMessage: runtimeText(
				"所有计划模型共享的月度额度已用尽。可切换到 Gemini API Key 或 Antigravity。",
				"All plan models share the exhausted monthly allowance. Switch to a Gemini API key or Antigravity.",
			),
			quotaExhausted: {
				...(refusal.resetAt === undefined ? {} : { resetAt: new Date(refusal.resetAt).toISOString() }),
				fallbackHints: ["Gemini API Key", "Antigravity"],
			},
		};
	return { authStatus: "active" };
}

interface NativeModelLogin {
	abort: AbortController;
	commandId: string;
	attemptId: string | undefined;
	deviceCode?: ModelAuthDeviceCode;
}

/** Native AuthStorage login with transient device codes and interactive credential prompts. */
export class StudioModelAuthService {
	interaction?: StudioInteractionGateway;
	#inFlight = new Map<string, NativeModelLogin>();
	#lastGoogleSignIn = 0;
	#googleLoginDisabled = false;
	constructor(
		readonly session: AgentSession,
		private readonly accounts?: StudioAccountStatusService,
	) {}

	#googlePolicy(rows: StoredAuthCredential[], paused: boolean) {
		const sticky = this.session.modelRegistry.authStorage.sessions?.sticky?.(GOOGLE_PLAN, this.session.sessionId);
		const credential =
			rows.find(row => row.id === sticky?.credentialId) ?? rows.find(row => row.credential.type === "oauth");
		const messages =
			this.session.messages?.filter(
				(message): message is AssistantMessage =>
					message.role === "assistant" &&
					message.provider === GOOGLE_PLAN &&
					message.timestamp >= this.#lastGoogleSignIn,
			) ?? [];
		const succeeded = (message: AssistantMessage) =>
			message.stopReason !== "error" && message.stopReason !== "aborted";
		// A subsequent plan response, including an account-specific refusal, supersedes a client-wide disable.
		const client = messages.findLast(message => succeeded(message) || message.googlePlanRefusal !== undefined);
		const last = messages.findLast(
			message =>
				message.credentialId === credential?.id &&
				(succeeded(message) ||
					(message.googlePlanRefusal && message.googlePlanRefusal.status !== "login-disabled")),
		);
		const report = credential && this.accounts?.googlePlanReport(credential.id);
		return googlePlanState(
			credential,
			last,
			report,
			paused || this.#googleLoginDisabled || client?.googlePlanRefusal?.status === "login-disabled",
		);
	}

	/** A device/browser login can wait on the provider without a pending Deck input; its worker must stay resident. */
	isBusy(): boolean {
		return this.#inFlight.size > 0;
	}

	#check(sessionId: string): void {
		if (sessionId !== this.session.sessionId)
			throw new SessionControlError("COMMAND_BLOCKED", "The login session changed");
	}
	async list(sessionId: string): Promise<ModelAuthProvidersResult> {
		this.#check(sessionId);
		const auth = this.session.modelRegistry.authStorage;
		await auth.credentials.revalidate();
		// Native login hides paused providers. Keep a status-only row so retained
		// credentials are not mistaken for a removed provider; never unpause to inspect.
		const providers = getOAuthProviders();
		for (const policy of authProviders()) {
			if (providerPauseReason(policy.id) !== undefined && !providers.some(provider => provider.id === policy.id))
				providers.push({ id: policy.id, name: policy.name, available: false });
		}
		return {
			sessionId,
			providers: providers
				.map(provider => {
					const storageProvider = getOAuthCredentialProvider(provider.id);
					const policy = authPolicyFor(provider.id);
					const rows = auth.credentials.list(storageProvider);
					const credentialSource = auth.keys.source(storageProvider)?.kind;
					const warning = loginRiskWarning(provider.id);
					const pauseReason = providerPauseReason(provider.id);
					return {
						id: provider.id,
						credentialProvider: storageProvider,
						...(policy?.disabledFrom === undefined
							? {}
							: {
									deprecation: {
										status: Date.now() >= policy.disabledFrom ? ("sunset" as const) : ("sunsetting" as const),
										sunsetDate: new Date(policy.disabledFrom).toISOString(),
									},
								}),
						...(provider.id === GOOGLE_PLAN
							? {
									priority: 1,
									loginVariant: GOOGLE_PLAN,
									...(policy?.deviceBound ? { deviceBoundDays: 7 } : {}),
									revokeSupported: !!policy?.signOut,
									...this.#googlePolicy(rows, pauseReason !== undefined),
								}
							: {}),
						...(provider.id === "anthropic-long-lived"
							? { loginVariant: "anthropic-year" as const }
							: provider.id === "otari"
								? { loginVariant: "otari-region" as const }
								: {}),
						loginBehavior: storageProvider === "kiro" ? ("add-account" as const) : ("replace" as const),
						name: provider.name,
						available: provider.available && pauseReason === undefined,
						paused: pauseReason !== undefined,
						...(pauseReason === undefined ? {} : { pauseReason }),
						...(credentialSource && { credentialSource }),
						authenticated:
							credentialSource !== undefined ||
							(provider.id === GOOGLE_PLAN && rows.some(row => row.credential.type === "oauth")),
						kind: policy?.login?.kind === "api-key" ? ("api-key" as const) : ("oauth" as const),
						credentials: toLogoutAccounts(storageProvider, rows).map(row => ({
							id: row.credentialId,
							label: sanitizeText(row.label),
							type: row.type,
						})),
						...(warning ? { warning } : {}),
					};
				})
				.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0)),
		};
	}

	cancel(sessionId: string, providerId: string, attemptId?: string): { cancelled: boolean } {
		this.#check(sessionId);
		const pending = this.#inFlight.get(providerId);
		// A late close from another view must not cancel a newer sign-in. Legacy pairs omit both IDs.
		if (!pending || pending.attemptId !== attemptId) return { cancelled: false };
		pending.abort.abort("Login cancelled");
		this.interaction?.cancelCommand(pending.commandId, "Login cancelled");
		return { cancelled: true };
	}
	dispose(): void {
		for (const pending of this.#inFlight.values()) {
			pending.abort.abort("Session disposed");
			this.interaction?.cancelCommand(pending.commandId, "Session disposed");
		}
		this.#inFlight.clear();
	}

	async login(sessionId: string, providerId: string, attemptId?: string): Promise<ModelAuthLoginResult> {
		this.#check(sessionId);
		if (attemptId !== undefined) validateModelAuthAttemptId(attemptId);
		const paused = providerPauseReason(providerId);
		if (paused !== undefined) throw new SessionControlError("COMMAND_BLOCKED", paused);
		const provider = getOAuthProviders().find(row => row.id === providerId && row.available);
		if (!provider) throw new SessionControlError("INVALID_ARGUMENT", "This native login provider is unavailable");
		if (!this.interaction)
			throw new SessionControlError("CAPABILITY_UNAVAILABLE", "The native GUI challenge channel is unavailable");
		if (this.#inFlight.has(providerId))
			throw new SessionControlError("COMMAND_BLOCKED", "A login is already running for this provider");
		const interaction = this.interaction;
		const abort = new AbortController();
		const commandId = `model-login:${sessionId}:${crypto.randomUUID()}`;
		const pending: NativeModelLogin = { abort, commandId, attemptId };
		this.#inFlight.set(providerId, pending);
		try {
			await this.session.modelRegistry.authStorage.oauth.login(providerId, {
				signal: abort.signal,
				onAuth: info => {
					if (abort.signal.aborted) return;
					if (info.userCode && attemptId) {
						// The client opens this URL after copying to its own clipboard.
						pending.deviceCode = {
							url: info.url,
							userCode: info.userCode,
							...(info.instructions ? { instructions: info.instructions } : {}),
						};
						return;
					}
					delete pending.deviceCode;
					openPath(info.url);
					if (info.instructions) interaction.notify(info.instructions);
				},
				onProgress: message => {
					if (!abort.signal.aborted) interaction.notify(message);
				},
				onPrompt: async prompt => {
					this.#check(sessionId);
					abort.signal.throwIfAborted();
					delete pending.deviceCode;
					// Pass the actual native warning/key/code question through. Never synthesize an accepted "yes".
					const value = await interaction.input({
						commandId,
						title: prompt.message,
						...(prompt.placeholder ? { placeholder: prompt.placeholder } : {}),
						secret: prompt.secret === true,
						riskAcknowledgement: prompt.riskAcknowledgement,
					});
					if (value === undefined || (!prompt.allowEmpty && !value.trim())) throw new LoginCancelledError();
					return value;
				},
			});
			delete pending.deviceCode;
			this.#check(sessionId);
			abort.signal.throwIfAborted();
			if (providerId === GOOGLE_PLAN) {
				this.#lastGoogleSignIn = Date.now();
				this.#googleLoginDisabled = false;
			}
			await this.session.modelRegistry.refreshProvider(getOAuthCredentialProvider(providerId), "online");
			abort.signal.throwIfAborted();
			await this.session.refreshScopedModels();
			return {
				providerId,
				authenticated:
					this.session.modelRegistry.authStorage.keys.source(getOAuthCredentialProvider(providerId)) !== undefined,
				cancelled: false,
			};
		} catch (error) {
			if (error instanceof LoginCancelledError || abort.signal.aborted)
				return {
					providerId,
					authenticated:
						this.session.modelRegistry.authStorage.keys.source(getOAuthCredentialProvider(providerId)) !==
						undefined,
					cancelled: true,
				};
			if (
				providerId === GOOGLE_PLAN &&
				error instanceof OAuthError &&
				(error.code === "unauthorized_client" || error.code === "disabled_client")
			) {
				this.#googleLoginDisabled = true;
				throw new SessionControlError(
					"COMMAND_BLOCKED",
					runtimeText("Google 已停用 OMP 的登录客户端。", "Google has disabled OMP's sign-in client."),
				);
			}
			throw error;
		} finally {
			this.#inFlight.delete(providerId);
			interaction.cancelCommand(commandId, "Login completed");
		}
	}

	async execute(
		operation: Extract<ModelServicesOperation, { kind: `models.auth.${string}` }>,
	): Promise<ModelAuthProvidersResult | ModelAuthLoginResult | ModelAuthDeviceCodeResult | { cancelled: boolean }> {
		this.#check(operation.sessionId);
		if (operation.kind === "models.auth.providers.read") return this.list(operation.sessionId);
		if (operation.kind === "models.auth.deviceCode.read") {
			validateModelAuthAttemptId(operation.attemptId);
			const pending = this.#inFlight.get(operation.providerId);
			return pending?.attemptId === operation.attemptId && !pending.abort.signal.aborted && pending.deviceCode
				? { deviceCode: pending.deviceCode }
				: {};
		}
		if (operation.kind === "models.auth.login")
			return this.login(operation.sessionId, operation.providerId, operation.attemptId);
		if (operation.kind === "models.auth.cancel")
			return this.cancel(operation.sessionId, operation.providerId, operation.attemptId);
		if (operation.kind === "models.auth.unpause") {
			validateModelAuthUnpauseOperation(operation);
			if (authPolicyFor(operation.providerId)?.disabled === undefined)
				throw new SessionControlError("INVALID_ARGUMENT", "This provider has no native pause to accept");
			// Mutate only the operator's global membership; a repository-supplied
			// list must never be copied into the operator's risk acceptance.
			cfgAuthUnpausedProviders.setMember(this.session.settings, operation.providerId, { member: true });
			await this.session.settings.flush();
			applyUnpausedProviders(this.session.settings);
			await this.session.modelRegistry.refreshProvider(getOAuthCredentialProvider(operation.providerId), "offline");
			await this.session.refreshScopedModels();
			return this.list(operation.sessionId);
		}
		const policy = authPolicyFor(operation.providerId);
		if (providerPauseReason(operation.providerId) !== undefined || policy?.login?.kind !== "api-key")
			throw new SessionControlError("INVALID_ARGUMENT", "Select a native API-key provider");
		const provider = getOAuthCredentialProvider(operation.providerId);
		const auth = this.session.modelRegistry.authStorage;
		if (operation.kind === "models.auth.key.set") {
			const key = operation.apiKey.trim();
			if (!key) throw new SessionControlError("INVALID_ARGUMENT", "API key is required");
			await auth.credentials.upsert(provider, { type: "api_key", key, source: "login" });
			await this.session.modelRegistry.refreshProvider(provider, "online");
			await this.session.refreshScopedModels();
		} else {
			await auth.credentials.revalidate();
			if (
				!auth.credentials
					.list(provider)
					.some(row => row.id === operation.credentialId && row.credential.type === "api_key")
			)
				throw new SessionControlError("COMMAND_BLOCKED", "The selected API key changed; reload the list");
			await logoutCredential(this.session, provider, operation.credentialId);
		}
		return this.list(operation.sessionId);
	}
}
