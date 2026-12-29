import type { AgentSessionEvent } from "../../session/agent-session-events";
import type { SessionManager } from "../../session/session-manager";
import { isHarnessInjectedUserMessage, publicConversationRole } from "../generated/contracts/transcript-projection";

import { getCompactionPresentation } from "../../session/compaction/presentation";
import {
	registerSessionEntryIdentityFactory,
	type StudioAgentSessionEvent as SessionEvent,
} from "../../thread/session-publisher";

// Native presentation lives on a non-enumerable symbol. Carry just those facts across the session worker.
export type StudioAgentSessionEvent = SessionEvent & {
	studioCompaction?: ReturnType<typeof getCompactionPresentation>;
};

/** Reserves display identities before the home thread can persist the corresponding entry. */
export class StudioConversationEntryIdentity {
	#compactionId: string | undefined;
	#messages: Array<{ role: string; timestamp: number | undefined; id: string }> = [];

	constructor(readonly manager: SessionManager) {}

	prepare(event: AgentSessionEvent): StudioAgentSessionEvent {
		if (event.type === "agent_end") {
			this.#messages.length = 0;
			return event;
		}
		if (event.type === "auto_compaction_end" || event.type === "manual_compaction_end") {
			const id = this.#compactionId;
			this.#compactionId = undefined;
			if (id && (event.aborted || event.skipped || !event.result)) this.manager.releaseCompactionId(id);
			const studioCompaction =
				getCompactionPresentation(event) ?? (event.result && getCompactionPresentation(event.result));
			return { ...event, ...(id && { studioEntryId: id }), ...(studioCompaction && { studioCompaction }) };
		}
		if (event.type === "auto_compaction_start" || event.type === "manual_compaction_start") {
			if (this.#compactionId) this.manager.releaseCompactionId(this.#compactionId);
			this.#compactionId = this.manager.reserveCompactionId();
			const studioCompaction = getCompactionPresentation(event);
			return { ...event, studioEntryId: this.#compactionId, ...(studioCompaction && { studioCompaction }) };
		}
		if (
			(event.type !== "message_start" && event.type !== "message_end") ||
			isHarnessInjectedUserMessage(event.message)
		)
			return event;
		const message = event.message;
		const role = publicConversationRole(message.role, message);
		if (!role) return event;
		if (event.type === "message_end") {
			const index = this.#messages.findIndex(row => row.role === role && row.timestamp === message.timestamp);
			if (index < 0) return event;
			const [entry] = this.#messages.splice(index, 1);
			return { ...event, studioEntryId: entry.id };
		}
		let id: string;
		if (message.role === "custom" || message.role === "hookMessage") {
			id = this.manager.reserveCustomMessageId(message.customType, message.timestamp);
		} else if (role === "user" || role === "assistant" || role === "system") {
			id = this.manager.reserveMessageId(role);
		} else return event;
		this.#messages.push({ role, timestamp: message.timestamp, id });
		return { ...event, studioEntryId: id };
	}
}

export const createStudioSessionEntryIdentity = (manager: SessionManager): StudioConversationEntryIdentity =>
	new StudioConversationEntryIdentity(manager);
registerSessionEntryIdentityFactory(createStudioSessionEntryIdentity);
