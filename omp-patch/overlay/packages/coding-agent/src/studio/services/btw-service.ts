import type { AsideQuestion } from "./btw-injection";
import { runtimeText } from "../locale";
import { StudioDomainError } from "../domain-error";
import type { BtwInjection, BtwStatus, BtwSnapshot } from "../btw-protocol";
import { randomUUID } from "node:crypto";
import { BtwHistoryStore, type BtwHistoryRecord, type BtwHistoryTurn, getBtwTurns } from "../../session/btw-history";
import {
	formatBtwConversation,
	formatBtwInjectText,
	getBtwLatestTurn,
	getBtwTurnKey,
} from "../../session/btw-history-model";
import { splitBtwInject } from "../../session/btw-inject";
import { beginBtwTurn, btwPromptMessage, renderBtwSteerPrompt, runBtwTurn } from "../../session/btw-turn";
import type { AgentSession } from "../../session/agent-session";
import type { BtwConversation } from "../generated/contracts/runtime-upgrade";
import { btwQuestionText } from "../../ui/overlays/panels/btw-question";
import type { BtwTopicSummary } from "../runtime-upgrade-protocol";
import type { AssistantMessage, ImageContent, Message } from "@oh-my-pi/pi-ai";
import { CONVERSATION_LIVE_COALESCE_INTERVAL_MS } from "./conversation-live-projector";

export type StudioBtwStatus = BtwStatus;
export type StudioBtwSnapshot = BtwSnapshot;

export interface StudioBtwSessionPort {
	readonly model: AgentSession["model"];
	readonly isStreaming: boolean;
	readonly sessionManager: {
		getSessionId(): string;
		getLeafId(): string | null;
		ensureOnDisk(): Promise<void>;
		getArtifactsDir?(): string | null;
	};
	runEphemeralTurn: AgentSession["runEphemeralTurn"];
	branchFromBtw(
		question: string,
		assistantMessage: AssistantMessage,
		leafId: string,
		sessionId: string,
		images?: ImageContent[],
	): Promise<{ cancelled: boolean }>;
}

export class StudioBtwError extends StudioDomainError {
	constructor(
		readonly code: "INVALID_ARGUMENT" | "COMMAND_BLOCKED" | "INTERACTION_STALE" | "BUSY_STREAMING",
		message: string,
	) {
		super(code, message);
		this.name = "StudioBtwError";
	}
}

interface WorkingSpan {
	sessionId: string;
	topicId: string;
	queue: AsideQuestion[];
	handBack?: BtwSnapshot["handBack"];
	replay: Message[];
	prior?: BtwHistoryRecord;
	active?: StudioBtwRecord;
}

interface StudioBtwRecord {
	span?: WorkingSpan;
	delivery?: Promise<boolean>;
	injectEnabled: boolean;
	topicId: string;
	prior?: BtwHistoryRecord;
	history?: readonly BtwHistoryTurn[];
	createdAt: number;
	conversationKey: string;
	ephemeralId: string;
	branchToken: string;
	branchConsumed: boolean;
	question: string;
	images?: ImageContent[];
	title?: string;
	status: StudioBtwStatus;
	text: string;
	textBytes: number;
	error?: StudioBtwSnapshot["error"];
	abortController: AbortController;
	originalSessionId: string;
	originalLeafId: string | null;
	assistantMessage?: AssistantMessage;
}

export interface StudioBtwServiceOptions {
	injectEnabled?: () => boolean;
	sendInjection?: (text: string, sessionId: string, images?: ImageContent[], signal?: AbortSignal) => Promise<void>;
	asideEnabled?: () => boolean;
	returnQuestions?: (sessionId: string, pending: AsideQuestion[], stopped: boolean) => Promise<"sent" | "held" | void>;
	historyScope?: string;
	idGenerator?: () => string;
	tokenGenerator?: () => string;
	maxTextBytes?: number;
	/** Streaming-emit coalesce window; tests shorten it. */
	coalesceIntervalMs?: number;
}

/**
 * Presentation-neutral one-slot BTW side-channel service.
 *
 * The snapshot carries the whole answer so far, and every hop downstream
 * (projector envelope, per-listener copy, Bridge frame) copies it again. Emitting
 * one snapshot per text delta therefore costs O(answer²) per answer, so streaming
 * emits are coalesced onto the same frame budget the conversation stream uses.
 * Coalescing is lossless — the accumulated answer lives on the record — and only
 * ever delays a `running` snapshot: every terminal transition emits immediately
 * and cancels the pending frame.
 */
export class StudioBtwService {
	readonly #steers = new Map<string, "sent" | Promise<void>>();
	readonly #asideTopics = new Set<string>();
	readonly #injections = new Map<
		string,
		{
			ephemeralId: string;
			sessionId: string;
			topicId: string;
			turn: number;
			value: BtwInjection;
			pending?: Promise<{ sent: true }>;
		}
	>();
	readonly #injectionOptions: StudioBtwServiceOptions;
	readonly #listeners = new Set<(snapshot: StudioBtwSnapshot) => void>();
	readonly #idGenerator: () => string;
	readonly #tokenGenerator: () => string;
	readonly #maxTextBytes: number;
	readonly #coalesceIntervalMs: number;
	#emitTimer: Timer | undefined;
	#current: StudioBtwRecord | undefined;
	#span: WorkingSpan | undefined;
	#store: BtwHistoryStore | undefined;
	#storeSession: string | undefined;
	#storeArtifacts: string | undefined;
	#storePromise: Promise<BtwHistoryStore> | undefined;
	#writes: Promise<void> = Promise.resolve();
	#saveError: Error | undefined;
	#lastSaved: BtwHistoryRecord | undefined;
	#runs = new Set<Promise<void>>();
	readonly #historyScope: string | undefined;

	constructor(
		private readonly session: StudioBtwSessionPort,
		options: StudioBtwServiceOptions = {},
	) {
		this.#injectionOptions = options;
		this.#idGenerator = options.idGenerator ?? randomUUID;
		this.#tokenGenerator = options.tokenGenerator ?? randomUUID;
		this.#maxTextBytes = options.maxTextBytes ?? Number.POSITIVE_INFINITY;
		this.#historyScope = options.historyScope;
		this.#coalesceIntervalMs = options.coalesceIntervalMs ?? CONVERSATION_LIVE_COALESCE_INTERVAL_MS;
		if (
			this.#maxTextBytes !== Number.POSITIVE_INFINITY &&
			(!Number.isSafeInteger(this.#maxTextBytes) || this.#maxTextBytes < 1)
		) {
			throw new RangeError("BTW text limit must be a positive integer");
		}
		if (!Number.isSafeInteger(this.#coalesceIntervalMs) || this.#coalesceIntervalMs < 0) {
			throw new RangeError("BTW coalesce interval must be a non-negative integer");
		}
	}

	#assertSession(sessionId: string): void {
		if (this.session.sessionManager.getSessionId() !== sessionId)
			throw new StudioBtwError(
				"INTERACTION_STALE",
				runtimeText("会话已切换，请重新打开话题。", "The session changed. Reopen the BTW topic."),
			);
	}

	async #historyStore(fresh = false): Promise<BtwHistoryStore> {
		const sessionId = this.session.sessionManager.getSessionId();
		const artifacts = this.session.sessionManager.getArtifactsDir?.() ?? undefined;
		await this.flush();
		this.#assertSession(sessionId);
		if (this.#storeSession === sessionId && this.#storeArtifacts === artifacts) {
			if (this.#storePromise) return this.#storePromise;
			if (this.#store && (!fresh || this.#isRunning() || artifacts === undefined)) return this.#store;
		}
		this.#storeSession = sessionId;
		this.#storeArtifacts = artifacts;
		const pending = BtwHistoryStore.open(artifacts, this.#historyScope);
		this.#storePromise = pending;
		try {
			const store = await pending;
			if (this.#storePromise === pending) this.#store = store;
			return store;
		} catch (error) {
			if (this.#storePromise === pending) {
				this.#store = undefined;
				this.#saveError = error instanceof Error ? error : new Error("History storage unavailable");
			}
			throw error;
		} finally {
			if (this.#storePromise === pending) this.#storePromise = undefined;
		}
	}

	async historyList(): Promise<{ sessionId: string; topics: BtwTopicSummary[] }> {
		const sessionId = this.session.sessionManager.getSessionId();
		const store = await this.#historyStore(true);
		await this.flush();
		this.#assertSession(sessionId);
		return {
			sessionId,
			topics: [...store.getRecords()]
				.sort((a, b) => b.updatedAt - a.updatedAt)
				.map(record => {
					const turns = getBtwTurns(record);
					return {
						topicId: record.id,
						question: record.question,
						...(record.title ? { title: record.title } : {}),
						updatedAt: record.updatedAt,
						status: turns[turns.length - 1]?.status ?? record.status,
						turnCount: turns.length,
					};
				}),
		};
	}

	async #readTopic(topicId: string) {
		const sessionId = this.session.sessionManager.getSessionId();
		const store = await this.#historyStore(true);
		await this.flush();
		this.#assertSession(sessionId);
		const record = store.getRecords().find(record => record.id === topicId);
		if (!record)
			throw new StudioBtwError(
				"INTERACTION_STALE",
				runtimeText("该旁路话题已不可用。", "This BTW topic is no longer available."),
			);
		return { sessionId, record };
	}

	#conversation(record: BtwHistoryRecord, sessionId: string): BtwConversation | undefined {
		if (getBtwLatestTurn(record).status === "running") return undefined;
		const text = formatBtwConversation(record, (turn, index) =>
			index === 0 && record.title ? record.title : btwQuestionText(turn),
		);
		if (!text) return undefined;
		const revision = Bun.hash(JSON.stringify([sessionId, getBtwTurnKey(record), text])).toString(36);
		const current = this.#steers.get(revision);
		if (!this.#injectionOptions.sendInjection || this.#asideTopics.has(record.id)) return { text, revision };
		return { text, revision, transfer: current === "sent" ? "sent" : current ? "sending" : "ready" };
	}

	/** Re-read the exact text the user confirmed. A follow-up invalidates the previous confirmation. */
	async steer(sessionId: string, topicId: string, revision: string): Promise<{ sent: true }> {
		const topic = await this.#readTopic(topicId);
		const conversation = this.#conversation(topic.record, topic.sessionId);
		const send = this.#injectionOptions.sendInjection;
		if (topic.sessionId !== sessionId || !conversation?.transfer || conversation.revision !== revision || !send)
			throw new StudioBtwError(
				"INTERACTION_STALE",
				runtimeText(
					"话题已变化，请重新打开后确认。",
					"The topic changed. Reopen it to confirm the new conversation.",
				),
			);
		const existing = this.#steers.get(revision);
		if (existing) {
			if (existing !== "sent") await existing;
			return { sent: true };
		}
		if (this.#isRunning())
			throw new StudioBtwError(
				"COMMAND_BLOCKED",
				runtimeText("请等旁路回答完成。", "Wait for the BTW answer to finish."),
			);
		const pending = send(renderBtwSteerPrompt(conversation.text), sessionId);
		this.#steers.set(revision, pending);
		try {
			await pending;
			this.#steers.set(revision, "sent");
			return { sent: true };
		} catch (error) {
			this.#steers.delete(revision);
			throw error;
		}
	}

	async historyRead(topicId: string) {
		const { sessionId, record } = await this.#readTopic(topicId);
		const conversation = this.#conversation(record, sessionId);
		return {
			sessionId,
			topicId,
			...(conversation && { conversation }),
			turns: getBtwTurns(record).map((turn, index, turns) => ({
				...(this.#injections.get(`${topicId}:${index}`) &&
				(index === turns.length - 1 || this.#injections.get(`${topicId}:${index}`)?.value.state === "sent")
					? { injection: { ...this.#injections.get(`${topicId}:${index}`)!.value } }
					: {}),
				question: turn.question,
				...(turn.images?.length ? { images: turn.images } : {}),
				answer: turn.answer,
				status: turn.status,
				createdAt: turn.createdAt,
				updatedAt: turn.updatedAt,
				...(turn.error ? { error: turn.error } : {}),
			})),
		};
	}

	async followUp(topicId: string, question: string, images?: ImageContent[]) {
		if (this.#isRunning()) throw new StudioBtwError("BUSY_STREAMING", "A BTW answer is running");
		if (!question.trim()) throw new StudioBtwError("INVALID_ARGUMENT", "Invalid BTW question");
		const { sessionId, record: prior } = await this.#readTopic(topicId);
		this.#assertSession(sessionId);
		if (this.#isRunning() || getBtwLatestTurn(prior).status === "running")
			throw new StudioBtwError("BUSY_STREAMING", "This BTW topic is still running");
		const { ephemeralId, status } = this.#start({ question: question.trim(), images }, prior);
		return { ephemeralId, status };
	}

	#save(record: StudioBtwRecord, suppliedStore?: BtwHistoryStore): Promise<void> {
		const store = suppliedStore ?? this.#store;
		if (!store || this.#storeSession !== record.originalSessionId) return Promise.resolve();
		const turn = {
			question: record.question,
			...(record.images?.length ? { images: record.images } : {}),
			answer: record.text,
			status:
				record.status === "completed"
					? ("complete" as const)
					: record.status === "aborted"
						? ("cancelled" as const)
						: record.status === "failed"
							? ("error" as const)
							: ("running" as const),
			createdAt: record.createdAt,
			updatedAt: Date.now(),
			...(record.error ? { error: record.error.message } : {}),
		};
		const data: BtwHistoryRecord = record.prior
			? { ...record.prior, updatedAt: turn.updatedAt, followUps: [...(record.prior.followUps ?? []), turn] }
			: {
					...turn,
					id: record.topicId,
					leafId: record.originalLeafId,
					...(record.title ? { title: record.title } : {}),
				};
		if (record.span) record.span.prior = data;
		this.#lastSaved = data;
		this.#writes = this.#writes
			.catch(() => {})
			.then(async () => {
				try {
					await store.upsert(data);
					this.#saveError = undefined;
				} catch (error) {
					this.#saveError = error instanceof Error ? error : new Error("BTW history save failed");
				}
			});
		return this.#writes.then(() => {
			if (this.#saveError)
				throw new StudioBtwError(
					"COMMAND_BLOCKED",
					"BTW history could not be saved; keep this session open and retry",
				);
		});
	}

	async flush(): Promise<void> {
		const timeout = Promise.withResolvers<void>();
		const timer = setTimeout(
			() => timeout.reject(new StudioBtwError("COMMAND_BLOCKED", "BTW history save timed out")),
			10000,
		);
		const drain = async () => {
			let pending: Promise<void>;
			do {
				pending = this.#writes;
				await pending;
			} while (pending !== this.#writes);
			if (this.#saveError) {
				try {
					if (!this.#store) {
						this.#store = await BtwHistoryStore.open(
							this.session.sessionManager.getArtifactsDir?.() ?? undefined,
							this.#historyScope,
						);
						this.#storePromise = undefined;
						this.#storeSession = this.session.sessionManager.getSessionId();
						if (this.#current) await this.#save(this.#current, this.#store);
					} else if (this.#lastSaved) await this.#store.retry(this.#lastSaved);
					this.#saveError = undefined;
				} catch {
					throw new StudioBtwError("COMMAND_BLOCKED", "BTW history could not be saved; copy the answer and retry");
				}
			}
		};
		try {
			await Promise.race([drain(), timeout.promise]);
		} finally {
			clearTimeout(timer);
		}
	}

	async settle(): Promise<void> {
		this.endWorkingSpan(true);
		if (this.#isRunning()) this.abort(this.#current!.ephemeralId);
		const timeout = Promise.withResolvers<void>();
		const timer = setTimeout(
			() => timeout.reject(new StudioBtwError("COMMAND_BLOCKED", "BTW cancellation did not settle")),
			10000,
		);
		try {
			await Promise.race([Promise.all(this.#runs), timeout.promise]);
			await this.flush();
		} finally {
			clearTimeout(timer);
		}
	}

	#isRunning(): boolean {
		return this.#current?.status === "running";
	}
	onChange(listener: (snapshot: StudioBtwSnapshot) => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	ask(
		question: string,
		images?: ImageContent[],
		title?: string,
	): { ephemeralId: string; branchToken: string; status: "running" } {
		if (this.#saveError)
			throw new StudioBtwError(
				"COMMAND_BLOCKED",
				"An unsaved BTW answer must be saved before starting another topic",
			);
		const trimmed = question.trim();
		if (trimmed.length === 0) throw new StudioBtwError("INVALID_ARGUMENT", "BTW question must not be empty");
		if (this.#isRunning()) {
			throw new StudioBtwError("BUSY_STREAMING", "A BTW request is already running");
		}
		return this.#start({ question: trimmed, images }, undefined, title);
	}

	/** One side topic per main run. A second question waits for the first answer and replays its reads. */
	askWhileWorking(question: string, images?: ImageContent[]) {
		const sessionId = this.session.sessionManager.getSessionId();
		if (!this.#injectionOptions.asideEnabled?.() || this.#saveError)
			throw new StudioBtwError(
				"COMMAND_BLOCKED",
				runtimeText(
					"当前任务已结束或旁路问答不可用，消息已保留。",
					"This run ended or Aside is unavailable. Your message was kept.",
				),
			);
		if (this.#isRunning() && !this.#current?.span)
			throw new StudioBtwError(
				"BUSY_STREAMING",
				runtimeText("正在回答另一条 BTW 提问。", "Another BTW answer is running."),
			);
		if (this.#span && this.#span.sessionId !== sessionId) this.endWorkingSpan(true);
		const span = (this.#span ??= { sessionId, topicId: this.#idGenerator(), queue: [], replay: [] });
		if (span.active) {
			span.queue.push({ question, images });
			this.#emit(span.active);
			return {
				topicId: span.topicId,
				ephemeralId: span.active.ephemeralId,
				queued: true,
				branchToken: "",
				status: "running" as const,
			};
		}
		return { topicId: span.topicId, ...this.#start({ question, images }, span.prior, undefined, span) };
	}

	endWorkingSpan(stopped: boolean): void {
		const span = this.#span;
		if (!span) return;
		this.#span = undefined;
		const pending = span.queue.splice(0);
		const active = span.active?.status === "running" || span.active?.status === "failed" ? span.active : undefined;
		if (active?.status === "running" && this.#current === active) this.abort(active.ephemeralId);
		// A complete block may still be waiting for admission. Never lose or duplicate its original question.
		const handBack = async () => {
			if (active && !(await active.delivery)) {
				pending.unshift({ question: active.question, images: active.images });
				// Once the original is handed back, its failed action must not be offered for a second send.
				this.#injections.delete(`${active.topicId}:${active.history?.length ?? 0}`);
			}
			if (!pending.length || !this.#injectionOptions.returnQuestions) return;
			const publish = (state: "sending" | "sent" | "held") => {
				span.handBack = { state, count: pending.length };
				if (this.#current?.span === span) this.#emit(this.#current);
			};
			if (!stopped) publish("sending");
			const outcome = await this.#injectionOptions.returnQuestions(span.sessionId, pending, stopped);
			if (outcome) publish(outcome);
		};
		this.#track(handBack());
	}

	#start(input: AsideQuestion, prior?: BtwHistoryRecord, title?: string, span?: WorkingSpan) {
		const { question, images } = input;
		const id = span && !prior ? span.topicId : this.#idGenerator();
		const originalLeafId = prior ? prior.leafId : this.session.sessionManager.getLeafId();
		const topicId = prior?.id ?? id;
		const { history, conversationKey } = beginBtwTurn(question, originalLeafId, prior, images);
		const record: StudioBtwRecord = {
			span,
			injectEnabled: !!span || (this.#injectionOptions.injectEnabled?.() ?? false),
			topicId,
			prior,
			history,
			createdAt: Date.now(),
			conversationKey: span || !prior ? `btw:${topicId}:0` : conversationKey,
			ephemeralId: id,
			branchToken: span || prior ? "" : this.#tokenGenerator(),
			branchConsumed: !!span || !!prior,
			question,
			...(images?.length ? { images: [...images] } : {}),
			title: prior?.title ?? title?.slice(0, 512),
			status: "running",
			text: "",
			textBytes: 0,
			abortController: new AbortController(),
			originalSessionId: this.session.sessionManager.getSessionId(),
			originalLeafId,
		};
		this.#current = record;
		if (span) {
			this.#asideTopics.add(topicId);
			span.active = record;
		}
		this.#emit(record);
		this.#track(this.#run(record));
		return { ephemeralId: record.ephemeralId, branchToken: record.branchToken, status: "running" as const };
	}

	#track(run: Promise<void>) {
		this.#runs.add(run);
		void run.finally(() => this.#runs.delete(run));
	}

	get(ephemeralId: string): StudioBtwSnapshot {
		return this.#snapshot(this.#require(ephemeralId));
	}

	abort(ephemeralId: string): { aborted: true } {
		const record = this.#require(ephemeralId);
		if (record.status !== "running") throw new StudioBtwError("INTERACTION_STALE", "BTW request is not running");
		record.status = "aborted";
		record.abortController.abort();
		void this.#save(record).catch(() => {});
		this.#emit(record);
		return { aborted: true };
	}

	async branch(
		ephemeralId: string,
		branchToken: string,
	): Promise<
		{ branched: true; newSessionId: string; newLeafId: string | null } | { branched: false; reason: "cancelled" }
	> {
		const record = this.#require(ephemeralId);
		if (branchToken.length === 0) throw new StudioBtwError("INVALID_ARGUMENT", "A branch token is required");
		if (record.branchConsumed) throw new StudioBtwError("INTERACTION_STALE", "BTW branch authorization is stale");
		if (record.branchToken !== branchToken)
			throw new StudioBtwError("INVALID_ARGUMENT", "Invalid branch authorization");
		if (record.status === "running" || this.session.isStreaming) {
			throw new StudioBtwError("BUSY_STREAMING", "The session or BTW answer is still streaming");
		}
		if (record.history?.length)
			throw new StudioBtwError("COMMAND_BLOCKED", "Multi-turn topics remain in BTW history");
		await this.flush();
		if (record.status !== "completed" || record.assistantMessage === undefined) {
			throw new StudioBtwError("COMMAND_BLOCKED", "Only a completed BTW answer can be branched");
		}
		if (
			record.originalLeafId === null ||
			record.originalSessionId !== this.session.sessionManager.getSessionId() ||
			record.originalLeafId !== this.session.sessionManager.getLeafId()
		) {
			throw new StudioBtwError("INTERACTION_STALE", "The session changed since BTW started");
		}
		record.branchConsumed = true;
		try {
			const result = await this.session.branchFromBtw(
				record.question,
				record.assistantMessage,
				record.originalLeafId,
				record.originalSessionId,
				record.images,
			);
			if (result.cancelled) {
				record.branchConsumed = false;
				return { branched: false, reason: "cancelled" };
			}
			return {
				branched: true,
				newSessionId: this.session.sessionManager.getSessionId(),
				newLeafId: this.session.sessionManager.getLeafId(),
			};
		} catch {
			record.branchConsumed = false;
			throw new StudioBtwError("COMMAND_BLOCKED", "BTW branch could not be completed");
		}
	}

	branchCurrent(
		branchToken: string,
	): Promise<
		{ branched: true; newSessionId: string; newLeafId: string | null } | { branched: false; reason: "cancelled" }
	> {
		if (this.#current === undefined) {
			return Promise.reject(new StudioBtwError("INTERACTION_STALE", "BTW request is stale"));
		}
		return this.branch(this.#current.ephemeralId, branchToken);
	}

	async inject(id: string, signal?: AbortSignal): Promise<{ sent: true }> {
		const entry = this.#injections.get(id),
			send = this.#injectionOptions.sendInjection;
		if (!entry || !send || entry.sessionId !== this.session.sessionManager.getSessionId())
			throw new StudioBtwError("INTERACTION_STALE", "This BTW answer cannot be injected in the current session");
		if (entry.value.state === "sent") return { sent: true };
		if (entry.pending) return entry.pending;
		const change = (state: BtwInjection["state"]) => {
			entry.value = { ...entry.value, state };
			if (this.#current?.ephemeralId === entry.ephemeralId) this.#emit(this.#current);
		};
		change("sending");
		entry.pending = (async () => {
			const { record: saved } = await this.#readTopic(entry.topicId);
			this.#assertSession(entry.sessionId);
			if (getBtwTurns(saved).length - 1 !== entry.turn)
				throw new StudioBtwError("INTERACTION_STALE", "A newer follow-up replaced this injection");
			const images = getBtwLatestTurn(saved).images;
			signal?.throwIfAborted();
			await send(entry.value.text, entry.sessionId, images?.slice(), signal);
			change("sent");
			return { sent: true as const };
		})()
			.catch(error => {
				change("ready");
				throw error;
			})
			.finally(() => {
				entry.pending = undefined;
			});
		return entry.pending;
	}

	dispose(): void {
		this.endWorkingSpan(true);
		if (this.#isRunning()) this.abort(this.#current!.ephemeralId);
		this.#clearEmitTimer();
		this.#listeners.clear();
		this.#injections.clear();
		this.#steers.clear();
		this.#asideTopics.clear();
	}

	async #run(record: StudioBtwRecord): Promise<void> {
		try {
			await this.session.sessionManager.ensureOnDisk();
			this.#assertSession(record.originalSessionId);
			const store = await this.#historyStore();
			await this.#save(record, store);
			if (record.abortController.signal.aborted || record.status !== "running") {
				await this.#save(record, store);
				return;
			}
			this.#assertSession(record.originalSessionId);
			const result = await runBtwTurn(this.session, {
				inject: record.injectEnabled,
				working: record.span !== undefined,
				replay: record.span?.replay,
				...(record.history ? { history: record.history } : {}),
				conversationKey: record.conversationKey,
				question: record.question,
				...(record.images?.length ? { images: record.images } : {}),
				signal: record.abortController.signal,
				onTextDelta: delta => this.#append(record, delta),
			});
			if (this.#current !== record || record.status !== "running") return;
			if (Buffer.byteLength(result.replyText, "utf8") > this.#maxTextBytes) {
				this.#failLimit(record);
				return;
			}
			record.span?.replay.push(
				btwPromptMessage(record.question, record.images, { inject: true, working: true }, record.createdAt),
				...result.messages,
			);
			record.text = result.replyText;
			record.textBytes = Buffer.byteLength(result.replyText, "utf8");
			record.assistantMessage = assistantMessageWithReplyText(result.assistantMessage, result.replyText);
			this.#offerInjection(record);
			await record.delivery;
			if (this.#current !== record || record.abortController.signal.aborted) return;
			record.status = "completed";
			this.#emit(record);
		} catch (error) {
			if (this.#current !== record || record.status === "aborted" || record.error?.code === "OUTPUT_LIMIT") return;
			record.status = "failed";
			record.error = { code: "INTERNAL_ERROR", message: error instanceof Error ? error.message : String(error) };
			this.#emit(record);
		} finally {
			if (this.#current === record && record.status !== "running") await this.#save(record).catch(() => {});
			const span = record.span;
			if (span && this.#span === span && span.active === record) {
				if (record.status !== "completed" || this.#saveError) {
					this.endWorkingSpan(true);
				} else {
					span.active = undefined;
					const next = span.queue.shift();
					if (next) this.#start(next, span.prior, undefined, span);
				}
			}
		}
	}

	#offerInjection(record: StudioBtwRecord) {
		const parts = record.injectEnabled ? splitBtwInject(record.text) : undefined;
		const text = parts?.closed ? formatBtwInjectText(parts.inject) : "";
		if (parts?.closed && text) {
			const id = `${record.topicId}:${record.history?.length ?? 0}`;
			const offered = this.#injections.get(id);
			if (offered) {
				offered.value = { ...offered.value, after: parts.after };
				return;
			}
			this.#injections.set(id, {
				ephemeralId: record.ephemeralId,
				sessionId: record.originalSessionId,
				topicId: record.topicId,
				turn: record.history?.length ?? 0,
				value: { id, text, before: parts.before, after: parts.after, state: "ready" },
			});
			if (record.span && record.span === this.#span) {
				// Manual retries stay available after a refusal. Automatic steering belongs only to this run.
				record.delivery = this.inject(id, record.abortController.signal).then(
					() => true,
					() => false,
				);
			}
			if (this.#injections.size > 64) {
				for (const [candidateId, candidate] of this.#injections) {
					if (candidateId === id || candidate.pending !== undefined) continue;
					this.#injections.delete(candidateId);
					if (this.#injections.size <= 64) break;
				}
			}
		}
	}

	#append(record: StudioBtwRecord, delta: string): void {
		if (this.#current !== record || record.status !== "running") return;
		const bytes = Buffer.byteLength(delta, "utf8");
		if (record.textBytes + bytes > this.#maxTextBytes) {
			this.#failLimit(record);
			return;
		}
		const tail = record.text.length;
		record.text += delta;
		if (record.span && !record.delivery && record.text.includes("</inject>", Math.max(0, tail - 8)))
			this.#offerInjection(record);
		record.textBytes += bytes;
		this.#scheduleEmit(record);
	}

	#failLimit(record: StudioBtwRecord): void {
		if (record.status !== "running") return;
		record.status = "failed";
		record.error = { code: "OUTPUT_LIMIT", message: "BTW answer exceeded the output limit" };
		record.abortController.abort();
		this.#emit(record);
	}

	#require(ephemeralId: string): StudioBtwRecord {
		if (this.#current === undefined || this.#current.ephemeralId !== ephemeralId) {
			throw new StudioBtwError("INTERACTION_STALE", "BTW request is stale");
		}
		return this.#current;
	}

	#snapshot(record: StudioBtwRecord): StudioBtwSnapshot {
		const injection = this.#injections.get(`${record.topicId}:${record.history?.length ?? 0}`)?.value;
		const streaming = record.injectEnabled && record.status === "running" ? splitBtwInject(record.text) : undefined;
		const text = streaming && !injection ? streaming.before : record.text;
		const copy = injection ? [injection.before, injection.text, injection.after].filter(Boolean).join("\n") : text;
		return {
			...(injection && { injection: { ...injection, after: streaming?.after ?? injection.after } }),
			...(record.span && { working: true as const, queued: record.span.queue.length }),
			...(record.span?.handBack && { handBack: record.span.handBack }),
			sessionId: record.originalSessionId,
			topicId: record.topicId,
			...(record.title ? { title: record.title } : {}),
			question: record.question,
			turnIndex: record.history?.length ?? 0,
			ephemeralId: record.ephemeralId,
			status: record.status,
			text,
			...(copy.trim() ? { copy } : {}),
			// A shallow error copy is enough to keep the record unreachable through
			// a snapshot: the payload is a flat code/message pair and `text` is a
			// string. Deep-cloning here duplicated the whole answer a second time.
			...(record.error === undefined ? {} : { error: { ...record.error } }),
		};
	}

	/** Terminal and lifecycle transitions: emit now, dropping any pending frame. */
	#emit(record: StudioBtwRecord): void {
		this.#clearEmitTimer();
		this.#deliver(record);
	}

	/** Streaming transitions: at most one snapshot per coalesce window. */
	#scheduleEmit(record: StudioBtwRecord): void {
		if (this.#emitTimer !== undefined) return;
		this.#emitTimer = setTimeout(() => {
			this.#emitTimer = undefined;
			// A terminal transition that landed inside the window already emitted a
			// newer snapshot; re-emitting the running one would move status backwards.
			if (this.#current !== record || record.status !== "running") return;
			this.#deliver(record);
		}, this.#coalesceIntervalMs);
	}

	#clearEmitTimer(): void {
		if (this.#emitTimer === undefined) return;
		clearTimeout(this.#emitTimer);
		this.#emitTimer = undefined;
	}

	#deliver(record: StudioBtwRecord): void {
		if (this.#listeners.size === 0) return;
		const snapshot = this.#snapshot(record);
		const listeners = [...this.#listeners];
		for (let index = 0; index < listeners.length; index += 1) {
			listeners[index]!(index + 1 < listeners.length ? structuredClone(snapshot) : snapshot);
		}
	}
}

function assistantMessageWithReplyText(assistantMessage: AssistantMessage, replyText: string): AssistantMessage {
	const content: AssistantMessage["content"] = [];
	let replacedText = false;
	for (const part of assistantMessage.content) {
		if (part.type === "thinking") {
			content.push({ type: "thinking", thinking: part.thinking });
			continue;
		}
		if (part.type === "redactedThinking") continue;
		if (part.type !== "text") {
			content.push(part);
			continue;
		}
		if (replacedText) continue;
		content.push({ type: "text", text: replyText });
		replacedText = true;
	}
	if (!replacedText) content.push({ type: "text", text: replyText });
	return { ...assistantMessage, content, providerPayload: undefined };
}
