import { currentSessionSpeed, preferredSessionSpeed } from "./session-speed";
import { StudioDomainError } from "../domain-error";
import { cfgTaskAgentModelOverrides } from "../../task/settings";
import { resolveConfiguredModelPatterns, splitCliModelSpeed } from "../../config/model-resolver";
import { MAX_THINKING_SUFFIX_OPTIONS, splitThinkingSuffix } from "../../config/model-selector";
import type { ModelSpeed } from "../../config/service-tier";
import { runtimeText } from "../locale";
import { ThinkingLevel } from "@oh-my-pi/pi-agent-core";
import type { Model } from "@oh-my-pi/pi-ai";
import type { AgentSession } from "../../session/agent-session";
import { errorMessage } from "@oh-my-pi/pi-utils/type-guards";
import { parseConfiguredThinkingLevel, resolveConfiguredThinkingLevel } from "../../thinking/levels";
import type { ConfiguredThinkingLevel } from "../../utils/render-utils";

export class StudioModelControlError extends StudioDomainError {
	constructor(
		readonly code: "INVALID_ARGUMENT" | "BUSY_STREAMING" | "BUSY_COMPACTING" | "COMMAND_BLOCKED",
		message: string,
	) {
		super(code, message);
		this.name = "StudioModelControlError";
	}
}

/** Active model of the shared session, projected without provider credentials. */
export interface StudioModelState {
	/** Canonical `provider/id` selector. */
	selector: string;
	provider: string;
	id: string;
	/** Effective level applied to the next request; absent when reasoning is disabled. */
	thinking?: string;
	/** What the operator selected: a concrete level or `auto`. */
	configuredThinking?: string;
	speed?: "normal" | "fast" | "ultrafast" | "slow";
	preferredSpeed?: "ultrafast" | "fast";
}

type PendingSessionPreference = {
	model?: Model;
	thinking?: ConfiguredThinkingLevel;
	speed?: ModelSpeed;
};

/**
 * Runtime-owned session model/thinking control shared by Bridge and the
 * `studio-host` TUI. It changes only the live session — same semantics as
 * `/model` — and never writes `modelRoles` back to disk, so the GUI model pill
 * cannot silently rewrite the operator's configuration.
 *
 * A switch during streaming, compacting, or 503 auto-retry is accepted and
 * projected immediately, but `session.setModel` waits for the next user turn
 * so the in-flight request and its retries keep the previous model.
 */
export class StudioModelControlService {
	#pending: PendingSessionPreference | undefined;
	#changeListeners = new Set<() => void>();

	constructor(private readonly session: AgentSession) {}

	/** Bridge/TUI task-model switches call this so snapshots stay fresh. */
	onChange(listener: () => void): () => void {
		this.#changeListeners.add(listener);
		return () => {
			this.#changeListeners.delete(listener);
		};
	}

	#notifyChanged(): void {
		for (const listener of [...this.#changeListeners]) {
			try {
				listener();
			} catch {
				// A throwing listener must not break the switch itself.
			}
		}
	}

	state(): StudioModelState | undefined {
		const model = this.#pending?.model ?? this.session.model;
		if (model === undefined) return undefined;
		if (this.#pending?.thinking !== undefined) {
			return this.#project(model, this.#pending.thinking);
		}
		if (this.#pending?.model !== undefined) {
			const level = this.session.configuredThinkingLevel() ?? model.thinking?.defaultLevel;
			return level === undefined ? this.#identity(model) : this.#project(model, level);
		}
		return this.#projectLive(model);
	}

	/** Resolve before mutating the session. A Plan role is temporary, a manual choice belongs to this session. */
	async applyForTurn(selector: string | undefined, thinking: string | undefined, temporary: boolean) {
		const selection = selector ? await this.#resolve(selector, temporary) : undefined;
		const level = thinking === undefined ? selection?.thinking : this.#parseLevel(thinking);
		if (this.session.isStreaming || this.session.isCompacting)
			throw new StudioModelControlError("COMMAND_BLOCKED", "The session is busy");
		if (!selection && !level) return this.applyPending();
		const model = selection?.model;
		const current = this.session.model;
		if (model && (current?.provider !== model.provider || current.id !== model.id)) {
			if (temporary)
				await this.session.setModelTemporary(model, level, {
					ephemeral: true,
					...(selection?.speed && { speed: selection.speed }),
				});
			else await this.#commit({ ...selection, ...(level && { thinking: level }) });
		} else {
			if (level !== undefined && level !== this.session.configuredThinkingLevel())
				this.session.setThinkingLevel(level);
			if (selection?.speed && !this.session.setModelSpeed(selection.speed)) {
				throw new StudioModelControlError(
					"COMMAND_BLOCKED",
					runtimeText("当前模型不支持所选服务档位", "The current model does not support this speed"),
				);
			}
		}
		this.#pending = undefined;
		this.#notifyChanged();
	}

	/** Switch the live session model, optionally pinning a thinking level with it. */
	async setModel(selector: string, thinking?: string): Promise<StudioModelState> {
		const selection = await this.#resolve(selector);
		const level = thinking === undefined ? selection.thinking : this.#parseLevel(thinking);
		const pending = { ...selection, ...(level === undefined ? {} : { thinking: level }) };
		if (this.#shouldDefer()) {
			this.#pending = pending;
		} else {
			await this.#commit(pending);
		}
		this.#notifyChanged();
		return this.#requireState();
	}

	/** Set the session thinking level without touching the active model. */
	setThinking(level: string): StudioModelState {
		const parsed = this.#parseLevel(level);
		if ((this.#pending?.model ?? this.session.model) === undefined) {
			throw new StudioModelControlError(
				"COMMAND_BLOCKED",
				runtimeText("请先为会话选择模型", "Select a model for this session first"),
			);
		}
		if (this.#shouldDefer()) {
			this.#pending =
				this.#pending?.model === undefined ? { thinking: parsed } : { ...this.#pending, thinking: parsed };
			return this.#requireState();
		}
		this.session.setThinkingLevel(parsed);
		return this.#requireState();
	}

	/**
	 * Apply a deferred switch to the live session. Safe to call when idle;
	 * no-ops when nothing is queued. Used at the start of the next user turn.
	 */
	async applyPending(): Promise<void> {
		const pending = this.#pending;
		if (pending === undefined) return;
		this.#pending = undefined;
		try {
			await this.#commit(pending);
		} catch (error) {
			this.#pending = pending;
			throw error;
		}
	}

	/**
	 * Effective Task subagent model for this session: the `task` entry of the
	 * merged `task.agentModelOverrides` layer (runtime override first, then the
	 * persisted configuration). `undefined` means the subagent inherits the
	 * session model — including when the entry is a pattern or no longer
	 * resolves, because the resolver falls back the same way.
	 */
	taskState(): StudioModelState | undefined {
		const selector = this.#taskSelector();
		if (selector === undefined) return undefined;
		const model = this.session
			.getAvailableModels()
			.find(candidate => `${candidate.provider}/${candidate.id}` === selector || candidate.id === selector);
		return model === undefined ? undefined : this.#identity(model);
	}

	/**
	 * Pin or clear the session-scoped Task subagent model. Mirrors the TUI
	 * picker's alt+p Task mode: a runtime-only settings override that never
	 * touches disk, takes effect at the next subagent spawn, and keeps every
	 * other agent's override intact. `null` returns the subagent to whatever
	 * the persisted configuration (or inheritance) resolves to.
	 */
	async setTaskModel(selector: string | null): Promise<StudioModelState | undefined> {
		const current = cfgTaskAgentModelOverrides.get(this.session.settings);
		if (selector === null) {
			const { task: _cleared, ...rest } = current;
			cfgTaskAgentModelOverrides.override(this.session.settings, rest);
			this.#notifyChanged();
			return this.taskState();
		}
		const { model } = await this.#resolve(selector);
		const canonical = `${model.provider}/${model.id}`;
		cfgTaskAgentModelOverrides.override(this.session.settings, { ...current, task: canonical });
		this.#notifyChanged();
		return this.taskState();
	}

	/** Merged `task` override entry; a pattern array projects its first member, like the TUI. */
	#taskSelector(): string | undefined {
		const entry = cfgTaskAgentModelOverrides.get(this.session.settings).task;
		if (entry === undefined || entry === null) return undefined;
		const value = Array.isArray(entry) ? entry[0] : entry;
		return typeof value === "string" && value.length > 0 ? value : undefined;
	}

	#shouldDefer(): boolean {
		return this.session.isStreaming || this.session.isCompacting || this.#pending !== undefined;
	}

	async #commit(pending: PendingSessionPreference): Promise<void> {
		if (pending.model !== undefined) {
			try {
				await this.session.setModel(pending.model);
			} catch (error) {
				throw new StudioModelControlError("COMMAND_BLOCKED", errorMessage(error));
			}
			if (pending.thinking !== undefined) this.session.setThinkingLevel(pending.thinking);
			if (pending.speed !== undefined && !this.session.setModelSpeed(pending.speed)) {
				throw new StudioModelControlError(
					"COMMAND_BLOCKED",
					runtimeText(
						"模型已切换，但不支持所选服务档位",
						"The model switched, but does not support the selected speed",
					),
				);
			}
			return;
		}
		if (pending.thinking !== undefined) this.session.setThinkingLevel(pending.thinking);
	}

	#identity(model: Model): StudioModelState {
		const speed = this.#pending?.speed;
		const preferred = speed ? undefined : preferredSessionSpeed(this.session);
		return {
			selector: `${model.provider}/${model.id}`,
			provider: model.provider,
			id: model.id,
			...(preferred && { preferredSpeed: preferred }),
			...(speed
				? { speed: speed === "std" ? ("normal" as const) : speed }
				: typeof this.session.isFastModeActive === "function"
					? { speed: currentSessionSpeed(this.session) }
					: {}),
		};
	}

	#projectLive(model: Model): StudioModelState {
		const thinking = this.session.thinkingLevel;
		const configured = this.session.configuredThinkingLevel();
		return {
			...this.#identity(model),
			...(thinking === undefined ? {} : { thinking }),
			...(configured === undefined ? {} : { configuredThinking: configured }),
		};
	}

	#project(model: Model, level: ConfiguredThinkingLevel): StudioModelState {
		const effective = resolveConfiguredThinkingLevel(model, level);
		return {
			...this.#identity(model),
			configuredThinking: level,
			...(effective && effective !== ThinkingLevel.Off ? { thinking: effective } : {}),
		};
	}

	/** Accept the canonical `provider/id` selector plus a bare model id, like `/model`. */
	async #resolve(selector: string, fromRole = false): Promise<PendingSessionPreference & { model: Model }> {
		const wanted = selector.trim();
		if (wanted.length === 0) throw new StudioModelControlError("INVALID_ARGUMENT", "Model selector is empty");
		const resolve = (available: readonly Model[]): (PendingSessionPreference & { model: Model }) | undefined => {
			const find = (value: string) =>
				available.find(
					model =>
						`${model.provider}/${model.id}`.toLowerCase() === value.toLowerCase() ||
						model.id.toLowerCase() === value.toLowerCase(),
				);
			const patterns = fromRole ? resolveConfiguredModelPatterns(wanted, this.session.settings) : [wanted];
			for (const pattern of patterns) {
				const literal = find(pattern);
				if (literal) return { model: literal };
				const speed = splitCliModelSpeed(pattern, available);
				const base = find(speed.base);
				const thinking = base ? undefined : splitThinkingSuffix(speed.base, -1, MAX_THINKING_SUFFIX_OPTIONS);
				const model = base ?? find(thinking?.base ?? speed.base);
				if (model) {
					return {
						model,
						...(speed.speed ? { speed: speed.speed } : {}),
						...(thinking?.level ? { thinking: thinking.level } : {}),
					};
				}
			}
			return undefined;
		};
		let match = resolve(this.session.getAvailableModels());
		if (match === undefined && this.session.modelRegistry !== undefined) {
			// models.yml is written by the desktop Host in another process, so the
			// Runtime registry can still hold the pre-write snapshot. Reload local
			// configuration without starting network discovery: the model was just
			// persisted as a static `models:` entry (or is already in models.db for
			// discovery-backed providers), and `offline` still refreshes both.
			try {
				await this.session.modelRegistry.refresh("offline");
			} catch {
				// A refresh can fail after the static reload already happened; the
				// retry below still sees that partial progress.
			}
			match = resolve(this.session.getAvailableModels());
		}
		if (match === undefined) {
			throw new StudioModelControlError("INVALID_ARGUMENT", `Model is not available: ${wanted}`);
		}
		return match;
	}

	#parseLevel(value: string): ConfiguredThinkingLevel {
		const parsed = parseConfiguredThinkingLevel(value);
		// `inherit` resolves back to the provider default, which is never what a
		// session-level selection means.
		if (parsed === undefined || parsed === ThinkingLevel.Inherit) {
			throw new StudioModelControlError("INVALID_ARGUMENT", `Unsupported thinking level: ${value}`);
		}
		return parsed;
	}

	#requireState(): StudioModelState {
		const state = this.state();
		if (state === undefined) {
			throw new StudioModelControlError("COMMAND_BLOCKED", "Session has no active model after the switch");
		}
		return state;
	}
}
