import { StudioDomainError } from "../domain-error";
/**
 * Presentation-neutral Studio TAN backend service (WP-042).
 *
 * Extracts the native business flow behind `TanCommandController` (fork the
 * persisted parent session, create an isolated background agent, adopt it into
 * the agent registry, register a `task` async job, dispatch the work) into a
 * service that only depends on narrow injected ports. There is no
 * `InteractiveModeContext` / TUI dependency: every side effect (fork,
 * agent creation, registry, jobs, delivery, cleanup) arrives through
 * {@link StudioTanPorts}.
 *
 * The outward API is opaque: `start` and the `get`/`list` views never expose
 * session file paths or provider-facing session ids. Terminal job state lives
 * in the injected async job manager; this service keeps only a path-free
 * started-index (see {@link StudioTanService.get}) and never fabricates
 * completions.
 */
import * as path from "node:path";
import type { AssistantMessage, ImageContent, Model } from "@oh-my-pi/pi-ai";
import type { AgentSessionHandle } from "../../session/agent-session-handle";
import type { TanSessionView } from "../generated/contracts/tan";
import type { StudioAgentUsage } from "../generated/contracts/agents-jobs";
import { prompt, Snowflake } from "@oh-my-pi/pi-utils";
import { runtimeText } from "../locale";
import type { ModelRegistry } from "../../config/model-registry";
import type { Settings } from "../../config/settings";
import type { CustomTool } from "../../extensibility/custom-tools/types";
import type { ToolDefinition } from "../../extensibility/extensions";
import type { LocalProtocolOptions } from "../../internal-urls";
import tanContextSwitchPrompt from "../../prompts/system/tan-context-switch.md" with { type: "text" };
import type { AgentRegistryApi } from "../../registry/agent-registry";
import type { AgentSession } from "../../session/agent-session";
import type { AuthStorage } from "../../session/auth-storage";
import type { SessionManager } from "../../session/session-manager";
import { createSubagentSettings } from "../../task/executor";
import type { ConfiguredThinkingLevel } from "../../utils/render-utils";

const TAN_LABEL_PREVIEW_LENGTH = 80;

/** Upper bound (characters) for the TAN work text. */
export const MAX_TAN_WORK_LENGTH = 80_000;

/**
 * Custom-entry type used to persist an empty todo list on the tan clone so
 * reloads agree with the cleared runtime state. Local mirror of
 * `USER_TODO_EDIT_CUSTOM_TYPE` (`src/tools/todo.ts`) so this
 * presentation-neutral service does not pull TUI modules into its graph.
 */
const TAN_TODO_CLEAR_CUSTOM_TYPE = "user_todo_edit";

function previewWork(work: string): string {
	const singleLine = work.trim().replace(/\s+/g, " ");
	if (singleLine.length <= TAN_LABEL_PREVIEW_LENGTH) return singleLine;
	return `${singleLine.slice(0, TAN_LABEL_PREVIEW_LENGTH - 1)}…`;
}

function extractAssistantText(message: AssistantMessage | undefined): string {
	if (!message) return "";
	return message.content
		.filter(content => content.type === "text")
		.map(content => content.text)
		.join("")
		.trim();
}

export type StudioTanErrorCode = "INVALID_ARGUMENT" | "COMMAND_BLOCKED" | "BUSY_STREAMING" | "INTERNAL_ERROR";

export class StudioTanError extends StudioDomainError {
	constructor(
		readonly code: StudioTanErrorCode,
		message: string,
	) {
		super(code, message);
		this.name = "StudioTanError";
	}
}

export type StudioTanJobStatus = "running" | "completed" | "failed" | "cancelled";

/** Path-free service-level view of a started TAN job. */
export interface StudioTanJobView {
	jobId: string;
	agentId: string;
	status: StudioTanJobStatus;
}

export interface StudioTanStartResult {
	jobId: string;
	agentId: string;
	status: "running";
	tan: TanSessionView;
}

interface TanRecord {
	owner: string;
	view: TanSessionView;
	ready: boolean;
	followUp?: AbortController;
}

function turnUsage(messages: readonly { role: string }[], elapsed: number): StudioAgentUsage | undefined {
	const replies = messages.filter(
		(message): message is AssistantMessage => message.role === "assistant" && "usage" in message,
	);
	if (!replies.length) return undefined;
	return {
		tokens: replies.reduce((n, message) => n + message.usage.totalTokens, 0),
		cost: replies.reduce((n, message) => n + message.usage.cost.total, 0),
		requests: replies.length,
		tools: replies.reduce((n, message) => n + message.content.filter(block => block.type === "toolCall").length, 0),
		durationMs: elapsed,
	};
}

/**
 * Snapshot of the parent session identity/model/settings captured at
 * construction time. `model` and `parentFile` are optional because `start`
 * rejects when the parent has no persisted session or active model.
 */
export interface StudioTanParentContext {
	/** Provider-facing id of the parent session (never leaked outward). */
	sessionId: string;
	/** Provider prompt-cache key the parent populated (falls back to sessionId). */
	promptCacheKey: string;
	/** Agent-registry id of the owning agent (falls back to `MAIN_AGENT_ID`). */
	ownerId: string;
	/** True while the parent session is streaming a response. */
	isStreaming: boolean;
	/** Active parent model; `start` rejects when absent. */
	model: Model | undefined;
	/** Model registry of the parent session (owns `authStorage`). */
	modelRegistry: ModelRegistry;
	/** Auth storage of the parent's model registry. */
	authStorage: AuthStorage;
	/** Snapshot of the parent's rendered system prompt. */
	systemPrompt: string[];
	/** Snapshot of the parent's active tool names. */
	toolNames: string[];
	/** Parent thinking level forwarded to the clone. */
	thinkingLevel: ConfiguredThinkingLevel;
	/** Parent settings used to derive subagent settings. */
	settings: Settings;
	/** LSP enabled flag (`settings.get("task.enableLsp") !== false`). */
	enableLsp: boolean;
	/** Optional MCP proxy custom tools snapshot. */
	customTools?: (CustomTool | ToolDefinition)[];
	/** Persisted parent session file; `start` rejects when absent. */
	parentFile: string | undefined;
	/** Working directory of the parent session. */
	cwd: string;
	/** Directory that hosts the nested clone session file (parent session dir). */
	sessionDir: string;
	/** Artifacts dir of the parent session (may be null). */
	artifactsDir: string | null;
	/** Session-manager id used for the `local://` root snapshot. */
	parentLocalSessionId: string;
}

export interface StudioTanForkInput {
	parentFile: string;
	cwd: string;
	sessionDir: string;
	cloneFile: string;
}

/**
 * Fork the persisted parent session into a new clone manager. The
 * implementation must ensure the parent file is flushed before forking.
 */
export type StudioTanForkPort = (input: StudioTanForkInput) => Promise<SessionManager>;

/** Options forwarded to the agent creator; mirrors `sdk.createAgentSession`. */
export interface StudioTanCreateAgentOptions {
	cwd: string;
	sessionManager: SessionManager;
	model: Model;
	thinkingLevel: ConfiguredThinkingLevel;
	systemPrompt: string[];
	toolNames: string[];
	providerSessionId: string;
	providerPromptCacheKey: string;
	modelRegistry: ModelRegistry;
	authStorage: AuthStorage;
	settings: Settings;
	hasUI: false;
	enableMCP: false;
	customTools?: (CustomTool | ToolDefinition)[];
	enableLsp: boolean;
	agentId: string;
	agentDisplayName: string;
	parentTaskPrefix: string;
	parentAgentId: string;
	/** The registry the created agent must be registered into exactly once. */
	agentRegistry: AgentRegistryApi;
	disableExtensionDiscovery: true;
	localProtocolOptions: LocalProtocolOptions;
}

export interface StudioTanCreatedAgent {
	session: AgentSession;
	sessionFile: string | null;
}

export type StudioTanCreateAgentPort = (options: StudioTanCreateAgentOptions) => Promise<StudioTanCreatedAgent>;

export interface StudioTanAdoptInput {
	agentId: string;
	displayName: string;
	parentId: string;
	session: AgentSession;
	sessionFile: string | null;
}

/**
 * Adopt the created agent into the registry exactly once. The wiring may
 * implement this as a registry register + attach; when the agent creator
 * already registered the ref, a re-attach must be idempotent. Returns false
 * when the adoption is refused.
 */
export type StudioTanAdoptPort = (input: StudioTanAdoptInput) => boolean;

export interface StudioTanJobRunContext {
	jobId: string;
	signal: AbortSignal;
	reportProgress: (text: string, details?: Record<string, unknown>) => Promise<void>;
	markRunning: () => void;
}

/** Narrow structural subset of `AsyncJobManager.register`. */
export interface StudioTanJobManagerPort {
	register(
		type: "task",
		label: string,
		run: (ctx: StudioTanJobRunContext) => Promise<string>,
		options: { ownerId: string; agentId: string; request: string },
	): string;
}

export interface StudioTanDeliverInput {
	jobId: string;
	work: string;
}

/**
 * Presentation-neutral dispatch notice. The wiring decides how to surface
 * it (breadcrumb, bridge event, ...). Receives no paths or provider ids.
 */
export type StudioTanDeliveryPort = (input: StudioTanDeliverInput) => string | void | Promise<string | void>;

/**
 * Best-effort reverse-order cleanup callbacks. Each callback must be
 * idempotent and must not throw (a failing step must not mask the original
 * error). Invoked in reverse creation order: job, agent, session, fork files.
 */
export interface StudioTanCleanupPorts {
	cancelJob(jobId: string): void | Promise<void>;
	unregisterAgent(agentId: string): void | Promise<void>;
	disposeSession(session: AgentSession): void | Promise<void>;
	removeCloneFiles(cloneFile: string): void | Promise<void>;
}

export interface StudioTanPorts {
	restore?: () => readonly TanSessionView[];
	save?: (view: TanSessionView) => void;
	canResume?: (agentId: string) => boolean;
	resume?: (agentId: string) => Promise<AgentSessionHandle>;
	park?: (agentId: string) => Promise<void>;
	nameFor?: (work: string) => Promise<string>;
	parent: StudioTanParentContext;
	fork: StudioTanForkPort;
	createAgent: StudioTanCreateAgentPort;
	adopt: StudioTanAdoptPort;
	jobManager: StudioTanJobManagerPort;
	/**
	 * The agent registry the created agent is registered into and whose
	 * lifecycle (park/abort/detach) the TAN run drives. The wiring passes the
	 * same instance the agent creator registers into, typically
	 * `AgentRegistry.global()`.
	 */
	registry: AgentRegistryApi;
	deliver: StudioTanDeliveryPort;
	cleanup: StudioTanCleanupPorts;
}

/**
 * Presentation-neutral Studio TAN backend service (WP-042).
 *
 * One instance is constructed per parent session with explicit ports. `start`
 * is fail-closed: it validates the work and the parent state, forks exactly
 * once, creates exactly one isolated background agent, adopts it exactly once,
 * registers exactly one `task` async job, and returns an opaque running
 * handle. Any seam failure rolls back the resources created so far in reverse
 * order through the injected cleanup callbacks.
 */
export class StudioTanService {
	readonly #ports: StudioTanPorts;
	readonly #started = new Map<string, StudioTanJobView>();
	readonly #records = new Map<string, TanRecord>();
	#loadedOwner?: string;
	readonly #listeners = new Set<(sessionId: string, tan: TanSessionView) => void>();
	#preparing = false;

	constructor(ports: StudioTanPorts) {
		this.#ports = ports;
	}

	/**
	 * Start a background TAN for `work`. Returns only the opaque running
	 * handle; the terminal outcome lives in the async job manager.
	 */
	async start(work: string, name?: string): Promise<StudioTanStartResult> {
		const trimmedWork = work.trim();
		if (!trimmedWork) {
			throw new StudioTanError("INVALID_ARGUMENT", "TAN work must not be empty");
		}
		if (trimmedWork.length > MAX_TAN_WORK_LENGTH) {
			throw new StudioTanError("INVALID_ARGUMENT", `TAN work exceeds the ${MAX_TAN_WORK_LENGTH} character limit`);
		}
		if (this.#preparing) {
			throw new StudioTanError("COMMAND_BLOCKED", "Another TAN start is already being prepared");
		}

		const parent = this.#ports.parent;
		const owner = parent.parentLocalSessionId;
		if (parent.isStreaming) {
			throw new StudioTanError("BUSY_STREAMING", "Cannot start a TAN while the parent session is streaming");
		}
		if (parent.parentFile === undefined) {
			throw new StudioTanError("COMMAND_BLOCKED", "TAN requires a persisted parent session");
		}
		if (parent.model === undefined) {
			throw new StudioTanError("COMMAND_BLOCKED", "No active model is available for TAN");
		}

		this.#preparing = true;
		const settings = createSubagentSettings(parent.settings);
		const cloneId = `Tan-${Snowflake.next()}`;
		const cloneFile = path.join(parent.sessionDir, `${cloneId}.jsonl`);
		const label = `/tan ${previewWork(trimmedWork)}`;
		const artifactsDir = parent.artifactsDir;
		const localProtocolOptions: LocalProtocolOptions = {
			getArtifactsDir: () => artifactsDir,
			getSessionId: () => owner,
		};

		let jobId: string | undefined;
		let created: StudioTanCreatedAgent | undefined;
		try {
			const displayName = name?.trim() || (await this.#ports.nameFor?.(trimmedWork)) || "tan";
			const cloneManager = await this.#ports.fork({
				parentFile: parent.parentFile,
				cwd: parent.cwd,
				sessionDir: parent.sessionDir,
				cloneFile,
			});
			created = await this.#ports.createAgent({
				cwd: parent.cwd,
				sessionManager: cloneManager,
				model: parent.model,
				thinkingLevel: parent.thinkingLevel,
				systemPrompt: parent.systemPrompt,
				toolNames: parent.toolNames,
				providerSessionId: `${parent.sessionId}:tan:${Snowflake.next()}`,
				providerPromptCacheKey: parent.promptCacheKey,
				modelRegistry: parent.modelRegistry,
				authStorage: parent.authStorage,
				settings,
				hasUI: false,
				enableMCP: false,
				customTools: parent.customTools,
				enableLsp: parent.enableLsp,
				agentId: cloneId,
				agentDisplayName: displayName,
				parentTaskPrefix: cloneId,
				parentAgentId: parent.ownerId,
				agentRegistry: this.#ports.registry,
				disableExtensionDiscovery: true,
				localProtocolOptions,
			});
			const session = created.session;
			const adopted = this.#ports.adopt({
				agentId: cloneId,
				displayName,
				parentId: parent.ownerId,
				session,
				sessionFile: created.sessionFile,
			});
			if (!adopted) {
				throw new Error("TAN agent adoption failed");
			}
			if (owner !== parent.parentLocalSessionId)
				throw new StudioTanError(
					"COMMAND_BLOCKED",
					runtimeText("旁路所属会话已切换。", "The tangent parent session changed."),
				);
			const record: TanRecord = {
				owner,
				ready: false,
				view: {
					tanId: cloneId,
					agentId: cloneId as TanSessionView["agentId"],
					name: displayName,
					work: trimmedWork,
					status: "running",
					startedAt: new Date().toISOString(),
					followUps: [],
					canFollowUp: false,
				},
			};
			this.#records.set(cloneId, record);
			jobId = this.#ports.jobManager.register(
				"task",
				label,
				ctx => this.#run(cloneId, session, cloneManager, trimmedWork, parent, ctx, record),
				{ ownerId: parent.ownerId, agentId: cloneId, request: trimmedWork },
			);
			this.#started.set(jobId, { jobId, agentId: cloneId, status: "running" });
			const parentMessageId = await this.#ports.deliver({ jobId, work: trimmedWork });
			record.ready = true;
			this.#update(record, {
				jobId: jobId as TanSessionView["jobId"],
				...(parentMessageId ? { parentMessageId } : {}),
			});
			return { jobId, agentId: cloneId, status: "running", tan: record.view };
		} catch (error) {
			this.#records.delete(cloneId);
			if (jobId !== undefined) this.#started.delete(jobId);
			await this.#rollback(jobId, created, cloneId, cloneFile);
			if (error instanceof StudioTanError) throw error;
			throw new StudioTanError("INTERNAL_ERROR", "TAN could not be started");
		} finally {
			this.#preparing = false;
		}
	}

	/** Path-free view of a started TAN job, or undefined when unknown. */
	get(jobId: string): StudioTanJobView | undefined {
		const view = this.#started.get(jobId);
		return view === undefined ? undefined : { ...view };
	}

	/** Path-free views of all TAN jobs started through this service. */
	list(): StudioTanJobView[] {
		return [...this.#started.values()].map(view => ({ ...view }));
	}

	onChange(listener: (sessionId: string, tan: TanSessionView) => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	views(sessionId: string): TanSessionView[] {
		this.#restore(sessionId);
		return [...this.#records.values()]
			.filter(record => record.ready && record.owner === sessionId)
			.map(record => this.#currentView(record));
	}

	view(sessionId: string, id: string): TanSessionView {
		return this.#currentView(this.#owned(sessionId, id));
	}

	#currentView(record: TanRecord): TanSessionView {
		const { view } = record;
		if (view.canFollowUp && (!this.#ports.resume || this.#ports.canResume?.(view.agentId) === false))
			return { ...view, canFollowUp: false };
		return view;
	}

	#owned(sessionId: string, id: string): TanRecord {
		this.#restore(sessionId);
		const record = this.#records.get(id);
		if (!record?.ready || record.owner !== sessionId)
			throw new StudioTanError(
				"INVALID_ARGUMENT",
				runtimeText("此旁路不属于当前会话。", "Tangent is not in this session."),
			);
		return record;
	}

	#restore(owner: string): void {
		if (owner !== this.#ports.parent.parentLocalSessionId)
			throw new StudioTanError("COMMAND_BLOCKED", runtimeText("父会话已切换。", "The parent session changed."));
		if (this.#loadedOwner === owner) return;
		this.#loadedOwner = owner;
		const latest = new Map(this.#ports.restore?.().map(view => [view.tanId, view]));
		for (const [id, saved] of latest) {
			if (this.#records.has(id)) continue;
			const interrupted = saved.status === "running" || saved.followUps.some(entry => entry.status === "running");
			const view: TanSessionView = interrupted
				? {
						...saved,
						status: saved.status === "running" ? "aborted" : saved.status,
						canFollowUp: saved.status === "parked",
						followUps: saved.followUps.map(entry =>
							entry.status === "running"
								? {
										...entry,
										status: "failed",
										completedAt: new Date().toISOString(),
										error: runtimeText("旁路追问已中断。", "Tangent follow-up interrupted."),
									}
								: entry,
						),
					}
				: saved.status === "completed" && this.#ports.canResume?.(id)
					? { ...saved, status: "parked", canFollowUp: true }
					: saved;
			this.#records.set(id, { owner, view, ready: true });
		}
	}

	#update(record: TanRecord, patch: Partial<TanSessionView>): void {
		record.view = { ...record.view, ...patch };
		if (record.ready && record.owner === this.#ports.parent.parentLocalSessionId) {
			if (!("activity" in patch) || patch.status) this.#ports.save?.(record.view);
			for (const listener of this.#listeners) listener(record.owner, record.view);
		}
	}

	followUp(
		sessionId: string,
		id: string,
		text: string,
		images?: readonly ImageContent[],
	): { tan: TanSessionView; followUpId: string } {
		const record = this.#owned(sessionId, id);
		if (!this.#currentView(record).canFollowUp || record.followUp || !this.#ports.resume)
			throw new StudioTanError(
				"COMMAND_BLOCKED",
				runtimeText("此旁路当前无法接受追问。", "This tangent cannot accept a follow-up now."),
			);
		const followUpId = String(Snowflake.next());
		const controller = new AbortController();
		const entry = { id: followUpId, prompt: text, startedAt: new Date().toISOString(), status: "running" as const };
		record.followUp = controller;
		this.#update(record, { canFollowUp: false, followUps: [...record.view.followUps, entry] });
		void this.#runFollowUp(record, followUpId, text, images, controller);
		return { tan: record.view, followUpId };
	}

	async #runFollowUp(
		record: TanRecord,
		id: string,
		text: string,
		images: readonly ImageContent[] | undefined,
		controller: AbortController,
	): Promise<void> {
		const started = Date.now();
		let reply: string | undefined;
		let usage: StudioAgentUsage | undefined;
		let error: string | undefined;
		let resumed = false;
		try {
			const child = await this.#ports.resume!(record.view.agentId);
			resumed = true;
			controller.signal.throwIfAborted();
			const before = child.messages.length;
			const abort = () => {
				void child.abort().catch(() => {});
			};
			controller.signal.addEventListener("abort", abort, { once: true });
			try {
				if (
					!(await child.prompt(text, {
						attribution: "user",
						throwOnDrop: true,
						...(images?.length ? { images: [...images] } : {}),
					}))
				)
					throw new Error(runtimeText("旁路未接受本次追问。", "The tangent did not accept the follow-up."));
				controller.signal.throwIfAborted();
				const messages = child.messages.slice(before);
				const assistant = messages.findLast((message): message is AssistantMessage => message.role === "assistant");
				if (!assistant || assistant.stopReason === "error" || assistant.stopReason === "aborted")
					throw new Error(
						assistant?.errorMessage ?? runtimeText("旁路没有返回答复。", "The tangent did not return a reply."),
					);
				reply = extractAssistantText(assistant);
				usage = turnUsage(messages, Date.now() - started);
			} finally {
				controller.signal.removeEventListener("abort", abort);
			}
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			try {
				if (resumed) await this.#ports.park?.(record.view.agentId);
			} catch (cause) {
				error ??= cause instanceof Error ? cause.message : String(cause);
			}
			if (controller.signal.aborted) error = runtimeText("旁路追问已取消。", "Tangent follow-up cancelled.");
			record.followUp = undefined;
			this.#update(record, {
				canFollowUp: record.view.status === "parked",
				followUps: record.view.followUps.map(entry =>
					entry.id === id
						? {
								...entry,
								status: error ? "failed" : "completed",
								reply,
								usage,
								error,
								completedAt: new Date().toISOString(),
							}
						: entry,
				),
			});
		}
	}

	async abort(sessionId: string, id: string): Promise<{ tan: TanSessionView }> {
		const record = this.#owned(sessionId, id);
		if (record.followUp) record.followUp.abort();
		else if (record.view.status === "running" && record.view.jobId)
			await this.#ports.cleanup.cancelJob(record.view.jobId);
		else
			throw new StudioTanError("COMMAND_BLOCKED", runtimeText("此旁路当前未运行。", "This tangent is not running."));
		this.#update(record, { status: "aborted", canFollowUp: false, completedAt: new Date().toISOString() });
		return { tan: record.view };
	}

	/**
	 * Body of the registered `task` job: run the isolated clone headlessly,
	 * then park the agent ref (or leave an aborted tombstone on cancel).
	 */
	async #run(
		agentId: string,
		clone: AgentSession,
		cloneManager: SessionManager,
		work: string,
		parent: StudioTanParentContext,
		ctx: StudioTanJobRunContext,
		record: TanRecord,
	): Promise<string> {
		const before = clone.messages?.length ?? 0;
		const started = Date.now();
		let interrupted = false;
		try {
			if (ctx.signal.aborted) throw new Error("Aborted before execution");
			clone.sessionManager?.appendSessionInit?.({
				systemPrompt: clone.systemPrompt ?? parent.systemPrompt,
				task: work,
				tools: clone.getActiveToolNames ? clone.getActiveToolNames() : parent.toolNames,
			});
			const abortClone = () => {
				void clone.abort();
			};
			ctx.signal.addEventListener("abort", abortClone, { once: true });
			// The fork inherits the parent's todo list via session entries; its
			// reminders would drag the tan back onto the parent's task. Clear
			// runtime state and persist an empty edit so reloads agree.
			clone.setTodoPhases([]);
			cloneManager.appendCustomEntry(TAN_TODO_CLEAR_CUSTOM_TYPE, { phases: [] });
			const injectContextSwitch = () => {
				clone.agent.appendMessage({
					role: "developer",
					content: prompt.render(tanContextSwitchPrompt, {
						name: record.view.name,
						todoTool: false,
						waitTool: parent.toolNames.includes("wait"),
					}),
					attribution: "agent",
					timestamp: Date.now(),
				});
			};
			// Compaction summarizes the fork notice away with the rest of the
			// history; re-inject after every successful compaction so the fork
			// boundary survives summarization.
			const unsubscribeCompaction = clone.subscribe(event => {
				if (event.type === "tool_execution_start") this.#update(record, { activity: event.toolName });
				if (event.type === "auto_compaction_end" && event.result && !event.aborted) {
					injectContextSwitch();
				}
			});
			try {
				if (ctx.signal.aborted) {
					abortClone();
					throw new Error("Aborted before execution");
				}
				injectContextSwitch();
				await clone.prompt(work, { attribution: "user" });
				await clone.waitForIdle();
				const assistant = clone.getLastAssistantMessage();
				interrupted = assistant?.stopReason === "aborted";
				if (!ctx.signal.aborted && (assistant?.stopReason === "error" || interrupted))
					throw new Error(assistant?.errorMessage ?? runtimeText("旁路未能完成。", "The tangent did not finish."));
				const text = extractAssistantText(assistant) || "(no output)";
				const view = this.#started.get(ctx.jobId);
				if (view) view.status = ctx.signal.aborted ? "cancelled" : "completed";
				const durationMs = Date.now() - started;
				this.#update(record, {
					status: ctx.signal.aborted ? "aborted" : "completed",
					report: text,
					durationMs,
					activity: undefined,
					completedAt: new Date().toISOString(),
					usage: turnUsage(clone.messages?.slice(before) ?? [], durationMs),
				});
				return text;
			} finally {
				unsubscribeCompaction();
				ctx.signal.removeEventListener("abort", abortClone);
			}
		} catch (error) {
			const view = this.#started.get(ctx.jobId);
			if (view) view.status = ctx.signal.aborted || interrupted ? "cancelled" : "failed";
			this.#update(record, {
				status: ctx.signal.aborted || interrupted ? "aborted" : "failed",
				error: String(error),
				activity: undefined,
				completedAt: new Date().toISOString(),
				durationMs: Date.now() - started,
			});
			throw error;
		} finally {
			if (ctx.signal.aborted || interrupted) {
				// An aborted tan is terminal — leave the tombstone, let the
				// job manager's dispose path unregister it.
				this.#ports.registry.setStatus(agentId, "aborted");
				await clone.dispose();
			} else {
				// Keep the finished tan in the Agent Hub: flip the ref to parked
				// BEFORE dispose so the sdk dispose wrapper skips its unregister,
				// then detach so the hub sees a transcript-only parked agent.
				this.#ports.registry.setStatus(agentId, "parked");
				await clone.dispose();
				this.#ports.registry.detachSession(agentId);
				if (record.view.status === "completed")
					this.#update(record, { status: "parked", canFollowUp: !!this.#ports.resume });
			}
		}
	}

	/** Best-effort reverse-order rollback of the resources created so far. */
	async #rollback(
		jobId: string | undefined,
		created: StudioTanCreatedAgent | undefined,
		agentId: string,
		cloneFile: string,
	): Promise<void> {
		const steps: Array<() => void | Promise<void>> = [];
		if (jobId !== undefined) steps.push(() => this.#ports.cleanup.cancelJob(jobId));
		if (created !== undefined) {
			const session = created.session;
			steps.push(() => this.#ports.cleanup.unregisterAgent(agentId));
			steps.push(() => this.#ports.cleanup.disposeSession(session));
		}
		steps.push(() => this.#ports.cleanup.removeCloneFiles(cloneFile));
		for (const step of steps) {
			try {
				await step();
			} catch {
				// Best-effort: a failed cleanup step must not mask the original error.
			}
		}
	}
}
