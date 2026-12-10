import type { AgentRegistryApi } from "../../registry/agent-registry";
import { cfgTaskAgentIdleTtlMs } from "../../task/settings";
import { EventBus } from "../../utils/event-bus";
import { logger } from "@oh-my-pi/pi-utils";
import type { ExtensionUIContext } from "../../extensibility/extensions";
import { AgentLifecycleManager } from "../../registry/agent-lifecycle";
import { registerPersistedSubagents } from "../../registry/persisted-agents";
import * as sdk from "../../sdk";
import type { AgentSession } from "../../session/agent-session";
import { SessionManager as NativeSessionManager } from "../../session/session-manager";
import { type ToolUiFactory } from "../../tools/context";
import { createPersistedSubagentReviverFactory } from "../../task/persisted-revive";
export interface StudioSessionSlot extends AgentSession {
	replace(next: AgentSession): void;
	current(): AgentSession;
	disposeCurrent(): Promise<void>;
}

export function createSessionSlot(initial: AgentSession): StudioSessionSlot {
	let current = initial;
	let beforeNextUserTurn: ((...args: never[]) => unknown) | undefined;
	let afterUserTurn: (() => Promise<void>) | undefined;
	let resetConsentHandler: Parameters<AgentSession["setResetConsentHandler"]>[0];
	const subscriptions = new Map<(...args: never[]) => unknown, () => void>();
	const sessionChangeCallbacks = new Map<(...args: never[]) => unknown, () => void>();
	const attach = (next: AgentSession): void => {
		for (const [listener, unsubscribe] of subscriptions) {
			unsubscribe();
			const nextUnsubscribe = next.subscribe?.(listener as never) ?? (() => {});
			subscriptions.set(listener, nextUnsubscribe);
		}
		for (const [listener, unsubscribe] of sessionChangeCallbacks) {
			unsubscribe();
			const nextUnsubscribe = next.registerSessionChangeCallback?.(listener as never) ?? (() => {});
			sessionChangeCallbacks.set(listener, nextUnsubscribe);
		}
		if (next.setBeforeNextUserTurn) next.setBeforeNextUserTurn(beforeNextUserTurn as never);
		next.setAfterUserTurn?.(afterUserTurn);
		next.setResetConsentHandler?.(resetConsentHandler);
	};
	const slot = new Proxy(initial as StudioSessionSlot, {
		get(_target, property) {
			if (property === "replace")
				return (next: AgentSession) => {
					// A replacement must not leave the retired scheduler's timers armed.
					current.scheduledPrompts?.stop();
					current = next;
					attach(next);
				};
			if (property === "current") return () => current;
			if (property === "disposeCurrent")
				return async () => {
					await current.dispose?.();
				};
			if (property === "subscribe") {
				return (listener: (...args: never[]) => unknown) => {
					const unsubscribe = current.subscribe?.(listener as never) ?? (() => {});
					subscriptions.set(listener, unsubscribe);
					return () => {
						subscriptions.get(listener)?.();
						subscriptions.delete(listener);
					};
				};
			}
			if (property === "registerSessionChangeCallback") {
				return (listener: (...args: never[]) => unknown) => {
					const unsubscribe = current.registerSessionChangeCallback?.(listener as never) ?? (() => {});
					sessionChangeCallbacks.set(listener, unsubscribe);
					return () => {
						sessionChangeCallbacks.get(listener)?.();
						sessionChangeCallbacks.delete(listener);
					};
				};
			}
			if (property === "setBeforeNextUserTurn") {
				return (callback: ((...args: never[]) => unknown) | undefined) => {
					beforeNextUserTurn = callback;
					current.setBeforeNextUserTurn?.(callback as never);
				};
			}
			if (property === "setAfterUserTurn") {
				return (callback: (() => Promise<void>) | undefined) => {
					afterUserTurn = callback;
					current.setAfterUserTurn?.(callback);
				};
			}
			if (property === "setResetConsentHandler") {
				return (callback: Parameters<AgentSession["setResetConsentHandler"]>[0]) => {
					resetConsentHandler = callback;
					current.setResetConsentHandler?.(callback);
				};
			}
			const value = Reflect.get(current, property, current);
			return typeof value === "function" ? value.bind(current) : value;
		},
	});
	return slot;
}

interface StudioSessionRecreatorOptions {
	createSession(options: sdk.CreateAgentSessionOptions): Promise<sdk.CreateAgentSessionResult>;
	sessionOptions: sdk.CreateAgentSessionOptions;
	setToolUIContext: sdk.CreateAgentSessionResult["setToolUIContext"];
	prepareModels(session: AgentSession): Promise<void>;
	onModelDiscovery(session: AgentSession): void;
}

/** Reopen a recycled worker's session with fresh event buses and bind the new tool UI. */
export function createStudioSessionRecreator(options: StudioSessionRecreatorOptions) {
	let setToolUIContext = options.setToolUIContext;
	return {
		setToolUIContext: (ui: ExtensionUIContext | ToolUiFactory | undefined, hasUI: boolean) =>
			setToolUIContext(ui, hasUI),
		async recreateSession(sessionFile: string): Promise<AgentSession> {
			const manager = await NativeSessionManager.open(sessionFile, undefined, undefined, {
				suppressBreadcrumb: true,
			});
			const eventBus = new EventBus();
			const subagentEventBus = new EventBus();
			const revived = await options.createSession({
				...options.sessionOptions,
				cwd: manager.getCwd(),
				sessionManager: manager,
				eventBus,
				subagentEventBus,
			});
			const { session } = revived;
			setToolUIContext = revived.setToolUIContext;
			await options.prepareModels(session);

			if (!session.isChatMode) {
				AgentLifecycleManager.global().setPersistedSubagentReviverFactory(
					createPersistedSubagentReviverFactory({
						session,
						authStorage: session.modelRegistry.authStorage,
						modelRegistry: session.modelRegistry,
						settings: session.settings,
						enableLsp: options.sessionOptions.enableLsp ?? true,
						eventBus,
						subagentEventBus,
					}),
					() => cfgTaskAgentIdleTtlMs.get(session.settings),
				);
				void session.loadDeferredExtensions();
				session.startHintCompression();
			}
			session.modelRegistry.refreshInBackground();
			options.onModelDiscovery(session);
			return session;
		},
	};
}

export function sessionFileOf(session: AgentSession): string | null {
	const manager = session.sessionManager;
	if (typeof manager.getSessionFile !== "function") return null;
	return manager.getSessionFile() ?? null;
}

export async function hydratePersistedStudioAgents(
	registry: AgentRegistryApi,
	sessionFile: string | null,
	shouldContinue?: () => boolean,
): Promise<void> {
	try {
		await registerPersistedSubagents(registry, sessionFile, shouldContinue === undefined ? {} : { shouldContinue });
	} catch (error) {
		logger.warn("Failed to register persisted subagents", { error });
	}
}
