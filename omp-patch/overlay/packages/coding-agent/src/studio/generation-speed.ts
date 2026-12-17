import type { SessionEntry } from "../session/session-entries";
import type { StudioAgentSessionEvent } from "../thread/session-publisher";
import type {
	GenerationSpeedRequest,
	GenerationSpeedSample,
	GenerationSpeedTelemetry,
	GenerationSpeedTool,
	GenerationSpeedTrace,
	GenerationSpeedTurn,
} from "./generated/contracts/telemetry";
import { isHarnessInjectedUserMessage, publicConversationRole } from "./generated/contracts/transcript-projection";

export const GENERATION_SPEED_ENTRY = "studio:generation-speed";
const BUCKET_MS = 500;
const MAX_TURNS = 64;
const MAX_DETAILS = 64;
const MAX_SAMPLES = 256;
const MAX_PENDING_CHARS = 32 * 1024;
// Leaves room for history summaries and the rest of the 64 KiB Host telemetry record.
const MAX_TRACE_BYTES = 28 * 1024;

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type Request = Mutable<GenerationSpeedRequest> & { samples?: GenerationSpeedSample[] };
type Trace = Omit<Mutable<GenerationSpeedTrace>, "requests" | "tools"> & {
	requests: Request[];
	tools: Mutable<GenerationSpeedTool>[];
};

interface SpeedMessage {
	role: string;
	timestamp?: number;
	completedAt?: number;
	duration?: number;
	ttft?: number;
	synthetic?: boolean;
	steering?: boolean;
	attribution?: unknown;
	stopReason?: string;
	usage?: { output?: number; input?: number; totalTokens?: number };
	content?: string | readonly { type: string; id?: string }[];
}

export interface StoredGenerationSpeed {
	readonly sessionId: string;
	readonly trace: GenerationSpeedTrace;
}

function nonNegative(value: number | undefined): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function fallbackId(message: SpeedMessage): string {
	return `${message.role}-${message.timestamp}`;
}

function startsUserTurn(message: SpeedMessage): boolean {
	return (
		publicConversationRole(message.role, message) === "user" &&
		!message.steering &&
		!isHarnessInjectedUserMessage(message)
	);
}

function newTrace(id: string, startedAt: number): Trace {
	return {
		id,
		startedAt,
		outputTokens: 0,
		inputTokens: 0,
		totalTokens: 0,
		requestCount: 0,
		toolCallCount: 0,
		requests: [],
		tools: [],
		phase: "idle",
	};
}

export function generationSpeedSummary(trace: GenerationSpeedTrace): GenerationSpeedTurn {
	const {
		requests: _requests,
		tools: _tools,
		phase: _phase,
		sampleSource: _source,
		samplesTruncated: _truncated,
		...turn
	} = trace;
	return turn;
}

/** Only the provider's measured duration and TTFT can establish generation time. */
function completedRequest(message: SpeedMessage, id: string, endedAt?: number): Request {
	const startedAt = message.timestamp!;
	const duration = nonNegative(message.duration);
	const ttftMs = nonNegative(message.ttft);
	const completedAt =
		nonNegative(message.completedAt) ?? endedAt ?? (duration === undefined ? undefined : startedAt + duration);
	const generationMs =
		duration !== undefined && ttftMs !== undefined && duration > ttftMs ? duration - ttftMs : undefined;
	return {
		id,
		startedAt,
		outputTokens:
			message.stopReason === "error" || message.stopReason === "aborted"
				? 0
				: (nonNegative(message.usage?.output) ?? 0),
		...(completedAt === undefined ? {} : { completedAt }),
		...(ttftMs === undefined ? {} : { ttftMs }),
		...(generationMs === undefined ? {} : { generationMs }),
	};
}

function accountRequest(trace: Trace, request: GenerationSpeedRequest, message: SpeedMessage): void {
	if (message.stopReason === "error" || message.stopReason === "aborted") return;
	const input = nonNegative(message.usage?.input);
	const total = nonNegative(message.usage?.totalTokens);
	trace.inputTokens = trace.inputTokens !== undefined && input !== undefined ? trace.inputTokens + input : undefined;
	trace.totalTokens = trace.totalTokens !== undefined && total !== undefined ? trace.totalTokens + total : undefined;
	if (request.outputTokens > 0) {
		const known = trace.outputTokens === 0 || trace.generationMs !== undefined;
		trace.generationMs =
			known && request.generationMs !== undefined ? (trace.generationMs ?? 0) + request.generationMs : undefined;
	}
	trace.outputTokens += request.outputTokens;
}

function boundDetails(trace: Trace): void {
	for (const rows of [trace.requests, trace.tools]) {
		if (rows.length <= MAX_DETAILS) continue;
		rows.splice(0, rows.length - MAX_DETAILS);
		trace.samplesTruncated = true;
	}
	let excess = trace.requests.reduce((sum, request) => sum + (request.samples?.length ?? 0), 0) - MAX_SAMPLES;
	for (const request of trace.requests) {
		if (excess <= 0) break;
		const removed = Math.min(excess, request.samples?.length ?? 0);
		request.samples?.splice(0, removed);
		excess -= removed;
		trace.samplesTruncated = true;
	}
}

function boundedTrace(source: GenerationSpeedTrace): GenerationSpeedTrace {
	const trace = structuredClone(source) as Trace;
	boundDetails(trace);
	// Unusually long tool names/ids cannot evict the entire Host snapshot.
	while (Buffer.byteLength(JSON.stringify(trace), "utf8") > MAX_TRACE_BYTES) {
		const sampled = trace.requests.find(request => request.samples?.length);
		if (sampled) sampled.samples = undefined;
		else if (trace.tools.length > 0) trace.tools.shift();
		else if (trace.requests.length > 0) trace.requests.shift();
		else break;
		trace.samplesTruncated = true;
	}
	return trace;
}

/** The same branch-based reconstruction serves live startup, reopen and the read-only archive probe. */
export function buildGenerationSpeedTelemetry(
	sessionId: string,
	messages: readonly unknown[] = [],
	branch?: readonly SessionEntry[],
): GenerationSpeedTelemetry {
	const turns: GenerationSpeedTurn[] = [];
	let latest: Trace | undefined;
	let historyTruncated = false;
	const finish = (): void => {
		if (!latest) return;
		turns.push(generationSpeedSummary(latest));
		if (turns.length > MAX_TURNS) {
			turns.shift();
			historyTruncated = true;
		}
	};
	const visit = (message: SpeedMessage, id: string): void => {
		if (nonNegative(message.timestamp) === undefined) return;
		if (startsUserTurn(message)) {
			finish();
			latest = newTrace(id, message.timestamp!);
		} else if (latest && message.role === "assistant") {
			const request = completedRequest(message, id);
			latest.requests.push(request);
			if (latest.requestCount === 0) latest.ttftMs = request.ttftMs;
			latest.requestCount++;
			if (Array.isArray(message.content))
				latest.toolCallCount += message.content.filter(block => block.type === "toolCall").length;
			accountRequest(latest, request, message);
			latest.completedAt = request.completedAt;
			boundDetails(latest);
		}
	};
	if (branch && branch.length > 0) {
		for (const entry of branch) {
			if (entry.type === "message") visit(entry.message as SpeedMessage, entry.id);
			else if (entry.type === "custom" && entry.customType === GENERATION_SPEED_ENTRY) {
				const stored = entry.data as StoredGenerationSpeed | undefined;
				// Session and user-entry identity fence off forks and navigated-away branches.
				if (stored?.sessionId === sessionId && latest?.id === stored.trace.id) {
					latest = structuredClone(stored.trace) as Trace;
				}
			}
		}
	} else {
		for (const message of messages as readonly SpeedMessage[]) visit(message, fallbackId(message));
	}
	finish();
	return {
		turns,
		...(latest ? { latestTurn: boundedTrace(latest) } : {}),
		...(historyTruncated ? { historyTruncated: true } : {}),
	};
}

interface OpenRequest {
	request: Request;
	first: boolean;
	bucket: number;
	lastAt: number;
	pending: string;
	tokens: number;
}

/** Event-driven, per-session collector. No timer, whole-response tokenization or billed-token backfill. */
export class StudioGenerationSpeedCollector {
	#turns: GenerationSpeedTurn[] = [];
	#trace: Trace | undefined;
	#historyTruncated = false;
	#open: OpenRequest | undefined;
	#active = false;

	constructor(
		initial: GenerationSpeedTelemetry,
		readonly countTokens: (text: string) => number,
		readonly persist: (trace: GenerationSpeedTrace) => void,
	) {
		this.#restore(initial);
	}

	#restore(history: GenerationSpeedTelemetry): void {
		this.#turns = [...history.turns];
		this.#trace = history.latestTurn ? (structuredClone(history.latestTurn) as Trace) : undefined;
		if (this.#trace) this.#turns.pop();
		this.#historyTruncated = history.historyTruncated === true;
	}

	/** Idle history may navigate to another branch; live events only adopt their durable entry ids. */
	reconcile(history: GenerationSpeedTelemetry): void {
		if (!this.#active) {
			this.#restore(history);
			return;
		}
		const trace = this.#trace;
		const recorded = history.latestTurn;
		if (!trace || !recorded || trace.startedAt !== recorded.startedAt) return;
		trace.id = recorded.id;
		for (const request of trace.requests) {
			const match = recorded.requests.find(candidate => candidate.startedAt === request.startedAt);
			if (match) request.id = match.id;
		}
	}

	/** Adopt persisted ids from this turn only, without rebuilding history or touching live samples. */
	reconcileEntryIds(branch: readonly SessionEntry[]): void {
		const trace = this.#trace;
		if (!trace) return;
		const requests = new Map(trace.requests.map(request => [request.startedAt, request]));
		for (let index = branch.length - 1; index >= 0; index--) {
			const entry = branch[index]!;
			if (entry.type !== "message") continue;
			const message = entry.message as SpeedMessage;
			if (startsUserTurn(message) && message.timestamp! <= trace.startedAt) {
				if (message.timestamp === trace.startedAt) trace.id = entry.id;
				break;
			}
			if (message.role === "assistant") {
				const request = requests.get(message.timestamp!);
				if (request) request.id = entry.id;
			}
		}
	}

	snapshot(): GenerationSpeedTelemetry {
		const latestTurn = this.#trace ? boundedTrace(this.#trace) : undefined;
		const turns = [...this.#turns, ...(latestTurn ? [generationSpeedSummary(latestTurn)] : [])];
		return {
			turns: turns.slice(-MAX_TURNS),
			...(latestTurn ? { latestTurn } : {}),
			...(this.#historyTruncated || turns.length > MAX_TURNS ? { historyTruncated: true } : {}),
		};
	}

	/** Returns whether a visible measurement or phase changed. The caller coalesces delta publications. */
	accept(event: StudioAgentSessionEvent, now = Date.now()): boolean {
		if (event.type === "message_start" && startsUserTurn(event.message)) {
			// A freshly attached observer may already have the persisted user entry.
			const seeded = this.#trace;
			if (seeded?.startedAt === event.message.timestamp && seeded.requestCount === 0) {
				if (event.studioEntryId) seeded.id = event.studioEntryId;
				seeded.phase = "waiting";
				this.#active = true;
				return true;
			}
			this.#finish(now);
			if (this.#trace) {
				this.#turns.push(generationSpeedSummary(this.#trace));
				if (this.#turns.length >= MAX_TURNS) {
					this.#turns.shift();
					this.#historyTruncated = true;
				}
			}
			this.#trace = newTrace(event.studioEntryId ?? fallbackId(event.message), event.message.timestamp);
			this.#trace.phase = "waiting";
			this.#active = true;
			return true;
		}
		const trace = this.#trace;
		if (!trace) return false;
		if (event.type === "message_start" && event.message.role === "assistant") {
			this.#active = true;
			trace.completedAt = undefined;
			const request: Request = {
				id: event.studioEntryId ?? fallbackId(event.message),
				startedAt: event.message.timestamp,
				outputTokens: 0,
			};
			this.#open = { request, first: trace.requestCount === 0, bucket: -1, lastAt: 0, pending: "", tokens: 0 };
			trace.requests.push(request);
			trace.requestCount++;
			trace.phase = "waiting";
			boundDetails(trace);
			return true;
		}
		if (event.type === "message_update") {
			const delta = event.assistantMessageEvent;
			if (
				!this.#open ||
				(delta.type !== "text_delta" && delta.type !== "thinking_delta" && delta.type !== "toolcall_delta") ||
				delta.delta.length === 0
			)
				return false;
			const open = this.#open;
			const atMs = Math.max(0, now - open.request.startedAt);
			const bucket = Math.floor(atMs / BUCKET_MS);
			if (bucket !== open.bucket) this.#flush();
			open.bucket = bucket;
			open.lastAt = atMs;
			// A large single tool-argument delta is tokenized in bounded chunks, never retained wholesale.
			for (let offset = 0; offset < delta.delta.length; offset += MAX_PENDING_CHARS) {
				open.pending += delta.delta.slice(offset, offset + MAX_PENDING_CHARS);
				if (open.pending.length >= MAX_PENDING_CHARS) {
					open.tokens += this.countTokens(open.pending);
					open.pending = "";
				}
			}
			trace.sampleSource = "local-tokenizer";
			trace.phase = "generating";
			return true;
		}
		if (event.type === "message_end" && event.message.role === "assistant" && this.#open) {
			this.#flush();
			const open = this.#open;
			Object.assign(open.request, completedRequest(event.message, event.studioEntryId ?? open.request.id, now));
			if (open.first) trace.ttftMs = open.request.ttftMs;
			accountRequest(trace, open.request, event.message);
			trace.toolCallCount += event.message.content.filter(block => block.type === "toolCall").length;
			this.#open = undefined;
			trace.phase = this.#phase();
			return true;
		}
		if (event.type === "tool_execution_start") {
			trace.tools.push({ id: event.toolCallId, tool: event.toolName, startedAt: now });
			trace.phase = this.#phase();
			boundDetails(trace);
			return true;
		}
		if (event.type === "tool_execution_end") {
			const tool = trace.tools.find(candidate => candidate.id === event.toolCallId);
			if (tool) tool.completedAt = now;
			trace.phase = this.#phase();
			return true;
		}
		if (event.type === "agent_end") {
			this.#finish(now);
			return true;
		}
		return false;
	}

	#phase(): GenerationSpeedTrace["phase"] {
		if (this.#open) return this.#open.bucket >= 0 ? "generating" : "waiting";
		return this.#trace?.tools.some(tool => tool.completedAt === undefined) ? "tool" : "waiting";
	}

	#flush(): void {
		const open = this.#open;
		if (!open || (!open.pending && open.tokens === 0)) return;
		const tokens = open.tokens + (open.pending ? this.countTokens(open.pending) : 0);
		// Each observation is the local visible-token count in a 0.5s bucket.
		// Timestamp the last observed delta, not a future boundary; TTFT and empty buckets get no point.
		(open.request.samples ??= []).push({
			atMs: open.lastAt,
			tps: Math.round(((tokens * 1000) / BUCKET_MS) * 10) / 10,
		});
		open.pending = "";
		open.tokens = 0;
		if (this.#trace) boundDetails(this.#trace);
	}

	#finish(now: number): void {
		if (!this.#trace || !this.#active) return;
		this.#flush();
		this.#open = undefined;
		this.#trace.completedAt = now;
		this.#trace.phase = "idle";
		this.#active = false;
		this.persist(boundedTrace(this.#trace));
	}
}
