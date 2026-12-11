import { getLogPath, logger } from "@oh-my-pi/pi-utils";
import { isAgentViewSession, type AgentViewSession } from "../../session/agent-session-handle";
import type { AgentSession } from "../../session/agent-session";
import type { RequestMonitor, RequestTrace, RequestTraceState } from "../../session/request-trace";
import type {
	LiveRequestDiagnostics,
	LiveRequestDiagnosticsInput,
	LiveRequestRetryRecord,
} from "../generated/contracts/process-diagnostics";
import type { RequestStallState, RequestStallTimelineEntry } from "../generated/contracts/state";
import { runtimeText } from "../locale";
import { ownedStudioAgent } from "./owned-sessions";
import { SessionControlError } from "./session-control-service";

const STALL_MS = 20_000;

function retriesOf(trace: RequestTraceState): LiveRequestRetryRecord[] {
	// Provider reasons can contain an entire response. Only carry a recognized diagnostic category.
	return trace.retries.slice(-64).map(({ at, attempt, maxAttempts, status, delayMs, reason }) => ({
		at,
		attempt,
		maxAttempts,
		status,
		delayMs,
		message: reason?.match(/\b(overloaded|rate limit(?:ed)?|timeout|connection reset)\b/iu)?.[1]?.toLowerCase(),
	}));
}

function timelineOf(trace: RequestTraceState): RequestStallTimelineEntry[] {
	const rows: RequestStallTimelineEntry[] = [{ at: trace.startedAt, kind: "started" }];
	for (const retry of trace.retries.slice(-64))
		rows.push({ at: retry.at, kind: "retry", detail: String(retry.attempt) });
	if (trace.response) rows.push({ at: trace.response.at, kind: "response", detail: String(trace.response.status) });
	if (trace.firstFrameAt !== undefined) rows.push({ at: trace.firstFrameAt, kind: "first-event" });
	if (trace.lastFrameAt !== undefined && trace.firstFrameAt !== trace.lastFrameAt)
		rows.push({ at: trace.lastFrameAt, kind: "last-event" });
	if (trace.lastPingAt !== undefined) rows.push({ at: trace.lastPingAt, kind: "keepalive" });
	if (trace.endedAt !== undefined) rows.push({ at: trace.endedAt, kind: "ended" });
	return rows.sort((a, b) => a.at - b.at);
}

function eventsPerSecond(trace: RequestTraceState, now: number): number {
	const seconds = Math.min(30, Math.max(1, Math.ceil(((trace.endedAt ?? now) - trace.startedAt) / 1000)));
	return trace.rate.slice(-seconds).reduce((sum, frames) => sum + frames, 0) / seconds;
}

export function requestStall(
	trace: RequestTrace | undefined,
	agentId?: string,
	now = Date.now(),
): RequestStallState | undefined {
	if (!trace || trace.endedAt !== undefined) return undefined;
	const stalledSince = trace.lastFrameAt ?? trace.startedAt;
	const silentMs = now - stalledSince;
	if (silentMs < STALL_MS) return undefined;
	const state = trace.capture();
	const retry = retriesOf(state).at(-1);
	const nextRetryAt = retry && retry.at + (retry.delayMs ?? 0);
	const retrying = nextRetryAt !== undefined && nextRetryAt > now;
	return {
		agentId,
		requestId: state.response?.requestId,
		stalledSince,
		silentMs,
		phase:
			retrying || state.restarting
				? "retrying"
				: state.lastFrameAt !== undefined
					? "silent"
					: state.response
						? "waiting-first-event"
						: "waiting-response",
		keepaliveCount: state.pings,
		eventCount: state.frames,
		eventsPerSecond: eventsPerSecond(state, now),
		timeline: timelineOf(state),
		...(retrying && retry
			? {
					retry: {
						attempt: retry.attempt,
						maxAttempts: retry.maxAttempts,
						status: retry.status,
						message: retry.message,
						nextRetryAt,
					},
				}
			: {}),
	};
}

/** Wake at the first silent deadline, then once per second only while the operator can see a stall. */
export function watchRequestStall(monitor: RequestMonitor | undefined, changed: () => void): () => void {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let unbind: (() => void) | undefined;
	let visible = false;
	const follow = (trace: RequestTrace) => {
		unbind?.();
		const tick = () => {
			clearTimeout(timer);
			const remaining = (trace.lastFrameAt ?? trace.startedAt) + STALL_MS - Date.now();
			const stalled = trace.endedAt === undefined && remaining <= 0;
			if (visible || stalled) changed();
			visible = stalled;
			if (trace.endedAt === undefined) {
				timer = setTimeout(tick, stalled ? 1000 : Math.max(1, remaining));
				timer.unref?.();
			}
		};
		unbind = trace.subscribe(tick);
		tick();
	};
	if (monitor?.live) follow(monitor.live);
	const unsubscribe = monitor?.subscribe(follow);
	return () => {
		clearTimeout(timer);
		unbind?.();
		unsubscribe?.();
	};
}

function requestOwner(session: AgentSession, id?: string): { target: AgentViewSession; slug?: string } {
	const main = session.getAgentId() ?? "Main";
	if (!id || id === main) return { target: session };
	const ref = ownedStudioAgent(session, id);
	if (ref?.session && isAgentViewSession(ref.session)) return { target: ref.session };
	// Native advisors have an independent Agent loop inside their owner's thread. Their Hub ref is a transcript only.
	const match = /^(.*)\/advisor(?::([^/]+))?$/u.exec(id);
	if (match && (!ref || ref.kind === "advisor")) {
		const owner = match[1] === main ? session : ownedStudioAgent(session, match[1]!)?.session;
		if (owner && (owner === session || isAgentViewSession(owner)))
			return { target: owner as AgentViewSession, slug: match[2] ?? "" };
	}
	throw noSource();
}

function noSource(): SessionControlError {
	return new SessionControlError(
		"CAPABILITY_UNAVAILABLE",
		runtimeText("该代理没有可用的实时诊断源。", "This agent has no live diagnostics source."),
	);
}

export async function abortAndRetryRequest(session: AgentSession, id?: string): Promise<{ retried: true }> {
	const { target, slug } = requestOwner(session, id);
	if (!(await target.restartObservedRequest(slug)))
		throw new SessionControlError(
			"COMMAND_BLOCKED",
			runtimeText("请求已结束或已在重试。", "The request ended or is already restarting."),
		);
	return { retried: true };
}

function phaseOf(trace: RequestTraceState, now: number): LiveRequestDiagnostics["phase"] {
	if (trace.endedAt !== undefined) {
		if (!trace.reply || trace.reply.stopReason === "error") return "failed";
		return trace.reply.stopReason === "aborted" ? "aborted" : "completed";
	}
	const retry = trace.retries.at(-1);
	if (trace.restarting || (retry && retry.at + retry.delayMs > now)) return "retrying";
	return trace.lastFrameAt !== undefined ? "streaming" : trace.response ? "waiting-first-event" : "connecting";
}

function publicHeaders(source: Readonly<Record<string, string>>): Record<string, string> {
	const headers: Record<string, string> = {};
	if (/^\d{1,16}$/u.test(source["content-length"] ?? "")) headers["content-length"] = source["content-length"]!;
	if (/^(application\/json|text\/event-stream)(?:;\s*charset=utf-8)?$/iu.test(source["content-type"] ?? ""))
		headers["content-type"] = source["content-type"]!;
	return headers;
}

// Log messages and structured context can contain prompts, tool arguments, paths and credentials. Only report
// a fixed diagnostic category and observed numeric/enum fields from records with the selected session's identity.
function publicLogLine(bytes: Buffer, owner: string, requestId?: string): string | undefined {
	let row;
	try {
		row = JSON.parse(bytes.toString("utf8"));
	} catch {
		return undefined;
	}
	if (row?.sessionId !== owner || (requestId && row.requestId && row.requestId !== requestId)) return undefined;
	const level = ["trace", "debug", "info", "warn", "error", "fatal"].includes(row.level) ? row.level : "log";
	const time = Date.parse(row.timestamp);
	const category =
		typeof row.message === "string"
			? row.message
					.match(
						/\b(retry|timeout|request|provider|response|stream|tool|session|compaction|reconnect|abort(?:ed)?)\b/iu,
					)?.[1]
					?.toLowerCase()
			: undefined;
	const status = Number.isInteger(row.status) && row.status >= 100 && row.status <= 599 ? " HTTP " + row.status : "";
	return (
		(Number.isFinite(time) ? new Date(time).toISOString() + " " : "") +
		"[" +
		level +
		"] " +
		(category ?? "log") +
		status
	);
}

async function readLogPage(owner: string | undefined, requestId: string | undefined, cursor: number) {
	const logLines: string[] = [];
	if (!owner) return { logLines, nextCursor: cursor, truncated: false };
	logger.flush();
	const file = Bun.file(getLogPath());
	const size = file.size;
	if (!size) return { logLines, nextCursor: 0, truncated: false };
	const start = Math.max(cursor > size ? 0 : cursor, size - 512 * 1024);
	const bytes = Buffer.from(await file.slice(start, size).arrayBuffer());
	let begin = 0;
	let truncated = start > cursor || cursor > size;
	if (start > 0 && start !== cursor) {
		const boundary = bytes.indexOf(10);
		begin = boundary < 0 ? bytes.length : boundary + 1;
	}
	while (begin < bytes.length) {
		const end = bytes.indexOf(10, begin);
		if (end < 0) break; // A concurrent writer has not completed this record yet.
		const line = publicLogLine(bytes.subarray(begin, end), owner, requestId);
		if (line && logLines.length === 100) {
			truncated = true;
			break;
		}
		if (line) logLines.push(line);
		begin = end + 1;
	}
	return { logLines, nextCursor: start + begin, truncated };
}

export async function readRequestDiagnostics(
	session: AgentSession,
	input: LiveRequestDiagnosticsInput,
): Promise<LiveRequestDiagnostics> {
	const { target, slug } = requestOwner(session, input.agentId);
	const observation = await target.observeRequest(slug, input.mode === "raw-sse" ? (input.cursor ?? 0) : undefined);
	if (!observation) throw noSource();
	const { trace, raw } = observation;
	const now = Date.now();
	const requestId = trace?.response?.requestId ?? trace?.reply?.requestId;
	return {
		sessionId: input.sessionId,
		agentId: input.agentId,
		requestId,
		provider: trace?.provider,
		model: trace?.model,
		phase: trace ? phaseOf(trace, now) : "idle",
		startedAt: trace?.startedAt,
		elapsedMs: trace ? (trace.endedAt ?? now) - trace.startedAt : undefined,
		ttftMs: trace?.reply?.ttft,
		keepaliveCount: trace?.pings ?? 0,
		eventCount: trace?.frames ?? 0,
		eventsPerSecond: trace ? eventsPerSecond(trace, now) : undefined,
		retries: trace ? retriesOf(trace) : [],
		timeline: trace ? timelineOf(trace) : [],
		...(trace?.response ? { responseHeaders: publicHeaders(trace.response.headers) } : {}),
		...(raw ? { rawSseLines: raw.lines, nextCursor: raw.nextCursor, truncated: raw.truncated } : {}),
		...(input.mode === "logs" ? await readLogPage(observation.logSessionId, requestId, input.cursor ?? 0) : {}),
	};
}
