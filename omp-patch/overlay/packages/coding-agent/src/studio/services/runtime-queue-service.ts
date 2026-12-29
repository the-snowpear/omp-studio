import { publicRichText } from "./session-transcript-service";
import { StudioHandoffService } from "./handoff-service";
import type { StudioQueuedCompactionService } from "./queued-compaction-service";
import type { RuntimeQueueEntry } from "../runtime-queue-protocol";
import type { AgentSession } from "../../session/agent-session";
import type { RuntimeQueueOperation, RuntimeQueueResult } from "../runtime-queue-protocol";
import { SessionControlError } from "./session-control-service";
import { releaseRemovedSubmission } from "./turn-submissions";
import { pendingCompaction } from "./session-notices";

export class StudioRuntimeQueueService {
	constructor(
		readonly session: AgentSession,
		readonly compaction?: StudioQueuedCompactionService,
	) {}
	get(): RuntimeQueueResult {
		const messages = this.session.getQueuedMessageEntries();
		const maintenance = this.compaction?.entry();
		const native: RuntimeQueueEntry[] = [
			...messages.filter(row => row.heldFor !== "compaction"),
			...(maintenance ? [maintenance] : []),
			...messages.filter(row => row.heldFor === "compaction"),
		];
		const entries = [];
		let size = 0;
		for (const entry of native.slice(0, 100)) {
			const draft = entry.state === "queued" ? this.session.getStudioQueueDraft?.(entry.id) : undefined;
			const row = {
				...entry,
				...(draft?.richText ? { richText: publicRichText(draft.richText), sessionId: this.session.sessionId } : {}),
				text: entry.text.slice(0, 32768),
				editable: entry.editable && entry.text.length <= 32768,
			};
			size += Buffer.byteLength(JSON.stringify(row));
			if (size > 512000) break;
			entries.push(row);
		}
		return {
			entries,
			compactionMode: StudioHandoffService.running(this.session) ? "handoff" : maintenance ? "normal" : undefined,
			total: native.length,
			truncated: entries.length !== native.length,
			...(this.compaction?.error ? { compactionError: this.compaction.error } : {}),
		};
	}
	execute(operation: RuntimeQueueOperation): RuntimeQueueResult {
		if (operation.sessionId !== this.session.sessionId)
			throw new SessionControlError("COMMAND_BLOCKED", "The queue belongs to another session");
		if (operation.kind === "session.queue.get" || operation.kind === "session.compaction.status") return this.get();
		if (operation.kind === "session.compaction.enqueue") {
			if (!this.compaction) throw new SessionControlError("COMMAND_BLOCKED", "Queued compaction is unavailable");
			this.compaction.enqueue(operation.instructions);
			return this.get();
		}
		if (
			operation.kind === "session.compaction.cancel" ||
			(operation.kind === "session.queue.entry.remove" && operation.id === this.compaction?.entry()?.id)
		) {
			if (operation.id !== undefined && operation.id !== this.compaction?.entry()?.id) {
				if (
					operation.kind !== "session.compaction.cancel" ||
					operation.id !== pendingCompaction(this.session)?.id ||
					!this.session.cancelPendingColdCompaction()
				) {
					throw new SessionControlError("COMMAND_BLOCKED", "The queued compaction changed");
				}
				return this.get();
			}
			if (StudioHandoffService.running(this.session)) this.session.abortCompaction();
			else this.compaction?.cancel();
			return this.get();
		}
		if (this.session.isCompacting) throw new SessionControlError("BUSY_COMPACTING", "Wait for compaction to finish");
		const entry = this.session
			.getQueuedMessageEntries()
			.find(entry => entry.id === operation.id && entry.queue === operation.queue);
		if (!entry || entry.state === "inFlight")
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				"This message is already being delivered or is no longer queued. Refresh its state.",
			);
		const changed =
			operation.kind === "session.queue.restore"
				? entry.state === "held" && this.session.restoreQueuedMessage(entry.id)
				: operation.kind === "session.queue.edit"
					? this.session.editQueuedMessage(entry.id, entry.queue, operation.expectedText, operation.text)
					: operation.kind === "session.queue.entry.remove"
						? this.session.takeQueuedMessage({ id: entry.id }, entry.queue)
						: entry.queue === "followUp" && this.session.promoteQueuedMessage({ id: entry.id });
		if (!changed)
			throw new SessionControlError("COMMAND_BLOCKED", "The queued message changed; refresh before editing it.");
		const removedClientSubmissionId = typeof changed === "object" ? changed.removedClientSubmissionId : undefined;
		if (
			removedClientSubmissionId &&
			releaseRemovedSubmission(this.session, operation.sessionId, removedClientSubmissionId)
		)
			return { ...this.get(), removedClientSubmissionId };
		return this.get();
	}
}
