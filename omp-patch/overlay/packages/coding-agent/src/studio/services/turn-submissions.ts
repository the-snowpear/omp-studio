import { createHash } from "node:crypto";
import type { UserMessageSubmission } from "@oh-my-pi/pi-ai";
import type { SessionEntry } from "../../session/session-entries";
import type { SessionManager } from "../../session/session-manager";
import type { StudioHostRuntime } from "../host/bootstrap";
import { StudioDomainError } from "../domain-error";
import { runtimeText } from "../locale";
import { SessionControlError } from "./session-control-service";

type Receipt = UserMessageSubmission & { itemId: string };
const active = new WeakMap<StudioHostRuntime["session"], Map<string, string>>();

function inFlight(session: StudioHostRuntime["session"]) {
	const existing = active.get(session);
	if (existing) return existing;
	const pending = new Map<string, string>();
	active.set(session, pending);
	// A steering row may be flushed long after the command has returned.
	// One subscription per native session releases those keys as they arrive.
	session.subscribe(event => {
		if (event.type !== "message_end" || event.message.role !== "user") return;
		const { submissionSessionId, clientSubmissionId } = event.message;
		if (clientSubmissionId) pending.delete(JSON.stringify([submissionSessionId, clientSubmissionId]));
	});
	return pending;
}

/** Destructive rewind already leaves a non-rendered marker. Retain only the
 * identity and digest there. A fork inherits text but never its parent's keys. */
export function submissionFields(entry: SessionEntry): UserMessageSubmission | undefined {
	const row =
		entry.type === "message" && entry.message.role === "user"
			? entry.message
			: entry.type === "custom" && entry.customType === "studio-rewound-turn"
				? (entry as Partial<UserMessageSubmission>)
				: undefined;
	if (!row?.clientSubmissionId || !row.submissionDigest || !row.submissionSessionId) return;
	return {
		clientSubmissionId: row.clientSubmissionId,
		submissionSessionId: row.submissionSessionId,
		submissionDigest: row.submissionDigest,
	};
}

function receipt(manager: SessionManager, id: string): Receipt | undefined {
	const entries = manager.getEntriesView();
	for (let i = entries.length - 1; i >= 0; --i) {
		const entry = entries[i]!;
		const fields = submissionFields(entry);
		if (fields?.clientSubmissionId !== id || fields.submissionSessionId !== manager.getSessionId()) continue;
		const itemId = entry.type === "custom" ? entry.data : entry.id;
		if (typeof itemId === "string") return { ...fields, itemId };
	}
	return;
}

/** Only a still-admitted steer can be withdrawn. Never supersede a written user row. */
export function releaseRemovedSubmission(
	session: StudioHostRuntime["session"],
	sessionId: string,
	id: string,
): boolean {
	const manager = session.sessionManager;
	if (manager.getSessionId() !== sessionId || receipt(manager, id)) return false;
	return active.get(session)?.delete(JSON.stringify([sessionId, id])) ?? false;
}

// Key order and transient upload ids are not prompt content. The dispatcher
// resolves staged images before hashing. Only the digest reaches the journal.
function digest(value: object): string {
	const json = JSON.stringify(value, (_, item) =>
		item && typeof item === "object" && !Array.isArray(item)
			? Object.fromEntries(
					Object.keys(item)
						.sort()
						.map(key => [key, item[key]]),
				)
			: item,
	);
	return createHash("sha256").update(json).digest("hex");
}

/** Runs inside the command arbiter, before mode/model changes. Only this
 * session's native writer may turn a pending id into a delivered receipt. */
export async function submitOnce(
	runtime: Pick<StudioHostRuntime, "session" | "sessionManager" | "sessionId">,
	clientSubmissionId: string,
	operation: { kind: string; sessionId?: string; mode?: string },
	execute: (submission: UserMessageSubmission) => Promise<unknown>,
) {
	const { sessionManager: manager, sessionId, session } = runtime;
	if ((operation.sessionId && operation.sessionId !== sessionId) || manager.getSessionId() !== sessionId)
		throw new SessionControlError(
			"COMMAND_BLOCKED",
			runtimeText("会话已切换，发送已暂停。", "Session changed. Sending paused."),
		);
	const submissionDigest = digest(operation);
	const prior = receipt(manager, clientSubmissionId);
	const pending = inFlight(session);
	const key = JSON.stringify([sessionId, clientSubmissionId]);
	const previous = prior?.submissionDigest ?? pending.get(key);
	if (previous && previous !== submissionDigest)
		throw new SessionControlError(
			"INVALID_ARGUMENT",
			runtimeText(
				"此提交标识已用于其他内容，请使用新的标识。",
				"This submission ID already belongs to different content.",
			),
		);
	const written = async (row: Receipt, duplicate = false) => {
		await manager.flush();
		if (manager.getSessionId() !== sessionId || !manager.isSessionConfirmedOnDisk())
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("尚未确认消息写入。", "Message persistence is unconfirmed."),
			);
		pending.delete(key);
		return { clientSubmissionId, delivery: "written" as const, itemId: row.itemId, ...(duplicate && { duplicate }) };
	};
	if (prior) return written(prior, true);
	if (previous) return { clientSubmissionId, delivery: "pending" };
	pending.set(key, submissionDigest);
	const steer = operation.kind === "core.steer" || operation.mode === "steer";
	let queued = false;
	try {
		// Native files are normally lazy until the first assistant reply.
		await manager.ensureOnDisk();
		if (runtime.session !== session || manager.getSessionId() !== sessionId || !manager.isSessionOnDisk())
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("无法保存到原会话。", "Cannot save to the original session."),
			);
		let failure: unknown;
		try {
			await execute({ clientSubmissionId, submissionDigest, submissionSessionId: sessionId });
			queued = steer;
		} catch (error) {
			failure = error;
		}
		await session.settleInFlightMessagePersistence();
		const row = receipt(manager, clientSubmissionId);
		if (row) return await written(row);
		// A steering acknowledgement only confirms queue admission. A late user
		// row, never the next unrelated row, provides its durable confirmation.
		if (queued || runtime.session !== session || manager.getSessionId() !== sessionId)
			return { clientSubmissionId, delivery: "pending" };
		if (failure instanceof StudioDomainError)
			return { clientSubmissionId, delivery: "not-written", error: failure.message };
		if (failure) throw failure;
		return { clientSubmissionId, delivery: "pending" };
	} finally {
		if (!queued) pending.delete(key);
	}
}
