import { StudioDomainError } from "../domain-error";
import { isAgentViewSession } from "../../session/agent-session-handle";
import type { AgentRegistryApi } from "../../registry/agent-registry";
import { randomBytes } from "node:crypto";
import type { AgentRef } from "../../registry/agent-registry";
import { type FileEntry, resolveSessionLeafId, type SessionEntry } from "../../session/session-entries";
import { loadEntriesFromFile } from "../../session/session-loader";
import type { DeferredProjectionStore } from "./deferred-projection-store";
import type {
	ConversationTranscriptPage,
	SessionTranscriptReadBlockInput,
	TranscriptContentCursor,
} from "../conversation-protocol";
import {
	type StudioToolResultResolver,
	readConversationTranscriptPage,
	readConversationTranscriptBlock,
	type ConversationTranscriptSource,
	StudioSessionTranscriptError,
} from "./session-transcript-service";

export class StudioAgentConversationError extends StudioDomainError {
	constructor(
		readonly code: "AGENT_NOT_FOUND" | "TRANSCRIPT_UNAVAILABLE" | "CURSOR_STALE" | "INVALID_ARGUMENT",
		message: string,
	) {
		super(code === "CURSOR_STALE" || code === "INVALID_ARGUMENT" ? code : "COMMAND_BLOCKED", message, false, {
			reason: code,
		});
		this.name = "StudioAgentConversationError";
	}
}

export type StudioAgentConversationLoadEntries = (filePath: string) => Promise<FileEntry[]>;

export type ReconstructSessionBranch = {
	sessionId: string;
	branchLeafId: string;
	branch: SessionEntry[];
};

function isActiveLeafPointer(entry: FileEntry): entry is FileEntry & { targetId: string } {
	const record = entry as FileEntry & { targetId?: unknown };
	return (
		(entry as { type: string }).type === "active_leaf" &&
		typeof record.targetId === "string" &&
		record.targetId.length > 0
	);
}

export function reconstructSessionBranch(entries: readonly FileEntry[]): ReconstructSessionBranch | undefined {
	const header = entries.find(entry => entry.type === "session");
	if (header === undefined || typeof header.id !== "string" || header.id.length === 0) return undefined;
	let activeLeafId: string | undefined;
	for (let index = entries.length - 1; index >= 0; index--) {
		const entry = entries[index];
		if (entry !== undefined && isActiveLeafPointer(entry)) {
			activeLeafId = entry.targetId;
			break;
		}
	}
	const sessionEntries = entries.filter((entry): entry is SessionEntry => {
		if (entry.type === "session") return false;
		return (entry as { type: string }).type !== "active_leaf";
	});
	if (sessionEntries.length === 0) {
		return { sessionId: header.id, branchLeafId: "", branch: [] };
	}
	const byId = new Map<string, SessionEntry>();
	for (const entry of sessionEntries) {
		if (typeof entry.id === "string" && entry.id.length > 0) byId.set(entry.id, entry);
	}
	const resolvedLeafId = activeLeafId ?? resolveSessionLeafId(sessionEntries);
	const leaf = resolvedLeafId !== null ? byId.get(resolvedLeafId) : undefined;
	if (leaf === undefined || typeof leaf.id !== "string" || leaf.id.length === 0) {
		return { sessionId: header.id, branchLeafId: "", branch: [] };
	}
	const path: SessionEntry[] = [];
	const seen = new Set<string>();
	let current: SessionEntry | undefined = leaf;
	while (current !== undefined && !seen.has(current.id)) {
		seen.add(current.id);
		path.push(current);
		// Annotated to break the circular inference between `current` and the
		// parent lookup that reassigns it.
		const parentId: string | null | undefined = current.parentId;
		current = parentId === null || parentId === undefined || parentId.length === 0 ? undefined : byId.get(parentId);
	}
	path.reverse();
	return { sessionId: header.id, branchLeafId: leaf.id, branch: path };
}

export class StudioAgentConversationService {
	readonly #registry: AgentRegistryApi;
	readonly #runtimeEpoch: () => number;
	readonly #loadEntries: StudioAgentConversationLoadEntries;
	/**
	 * Per-agent cursor signing key. Dropped when the registry drops the agent: a
	 * cursor issued for a removed agent is already stale — `#assertUnchanged`
	 * rejects any read whose ref changed — so the key has nothing left to verify,
	 * and keeping one per agent id for the process lifetime is a slow leak.
	 */
	readonly #secrets = new Map<string, Buffer>();
	#unsubscribeRegistry: (() => void) | undefined;
	readonly #toolResult: ((sessionId: string) => StudioToolResultResolver) | undefined;

	readonly #projections?: DeferredProjectionStore;
	readonly #parentSessionId?: () => string;

	constructor(options: {
		projections?: DeferredProjectionStore;
		parentSessionId?: () => string;
		registry: AgentRegistryApi;
		runtimeEpoch: () => number;
		loadEntries?: StudioAgentConversationLoadEntries;
		toolResult?: (sessionId: string) => StudioToolResultResolver;
	}) {
		this.#registry = options.registry;
		this.#parentSessionId = options.parentSessionId;
		this.#projections = options.projections;
		this.#toolResult = options.toolResult;
		this.#runtimeEpoch = options.runtimeEpoch;
		this.#loadEntries = options.loadEntries ?? loadEntriesFromFile;
		this.#unsubscribeRegistry = this.#registry.onChange(event => {
			if (event.type === "removed") this.#secrets.delete(event.ref.id);
		});
	}

	dispose(): void {
		this.#unsubscribeRegistry?.();
		this.#unsubscribeRegistry = undefined;
		this.#secrets.clear();
	}

	async #source(args: { agentId: string }): Promise<ConversationTranscriptSource> {
		const parentSessionId = this.#parentSessionId?.();
		if (typeof args.agentId !== "string" || args.agentId.length === 0) {
			throw new StudioAgentConversationError("INVALID_ARGUMENT", "Agent id is invalid");
		}
		const captured = this.#capture(args.agentId);
		const runtimeEpoch = this.#runtimeEpoch();
		if (!Number.isSafeInteger(runtimeEpoch) || runtimeEpoch <= 0) {
			throw new StudioAgentConversationError("INVALID_ARGUMENT", "Invalid runtime epoch");
		}
		let source: { sessionId: string; branchLeafId: string; branch: readonly SessionEntry[] };
		try {
			source = captured.session
				? this.#fromLiveSession(captured.session)
				: await this.#fromSessionFile(captured.sessionFile as string);
		} catch (error) {
			if (error instanceof StudioAgentConversationError || error instanceof StudioSessionTranscriptError) {
				throw error;
			}
			throw new StudioAgentConversationError("TRANSCRIPT_UNAVAILABLE", "Agent conversation could not be read");
		}
		this.#assertUnchanged(args.agentId, captured);
		if (parentSessionId !== this.#parentSessionId?.())
			throw new StudioAgentConversationError("CURSOR_STALE", "Agent parent changed");
		return {
			...source,
			runtimeEpoch,
			agentId: args.agentId,
			parentSessionId,
			projections: this.#projections,
			...(captured.session && this.#toolResult ? { toolResult: this.#toolResult(source.sessionId) } : {}),
		};
	}

	async readBlock(input: SessionTranscriptReadBlockInput) {
		if (!input.agentId || input.sessionId !== this.#parentSessionId?.()) {
			throw new StudioAgentConversationError("INVALID_ARGUMENT", "Agent scope does not match the active parent");
		}
		const source = await this.#source({ agentId: input.agentId });
		return readConversationTranscriptBlock(source, input, this.#secretFor(input.agentId));
	}

	async read(args: {
		agentId: string;
		cursor?: string;
		limit?: number;
		contentCursor?: TranscriptContentCursor;
	}): Promise<ConversationTranscriptPage> {
		const source = await this.#source(args);
		try {
			return readConversationTranscriptPage(source, args, this.#secretFor(args.agentId));
		} catch (error) {
			if (error instanceof StudioSessionTranscriptError) {
				if (error.code === "CURSOR_STALE") {
					throw new StudioAgentConversationError("CURSOR_STALE", error.message);
				}
				if (error.code === "INVALID_ARGUMENT") {
					throw new StudioAgentConversationError("INVALID_ARGUMENT", error.message);
				}
				throw new StudioAgentConversationError("TRANSCRIPT_UNAVAILABLE", error.message);
			}
			throw error;
		}
	}

	#capture(agentId: string): { ref: AgentRef; session: AgentRef["session"]; sessionFile: string | null } {
		const ref = this.#registry.get(agentId);
		if (ref === undefined) {
			throw new StudioAgentConversationError("AGENT_NOT_FOUND", `Agent "${agentId}" was not found`);
		}
		if (ref.session === null && (ref.sessionFile === null || ref.sessionFile.length === 0)) {
			throw new StudioAgentConversationError("TRANSCRIPT_UNAVAILABLE", `Agent "${agentId}" has no transcript`);
		}
		return { ref, session: ref.session, sessionFile: ref.sessionFile };
	}

	#assertUnchanged(
		agentId: string,
		captured: { ref: AgentRef; session: AgentRef["session"]; sessionFile: string | null },
	): void {
		const current = this.#registry.get(agentId);
		if (
			current === undefined ||
			current !== captured.ref ||
			current.session !== captured.session ||
			current.sessionFile !== captured.sessionFile
		) {
			throw new StudioAgentConversationError("CURSOR_STALE", "Agent session changed during transcript read");
		}
	}

	#fromLiveSession(session: NonNullable<AgentRef["session"]>): {
		sessionId: string;
		branchLeafId: string;
		branch: readonly SessionEntry[];
	} {
		if (!isAgentViewSession(session))
			throw new StudioAgentConversationError("TRANSCRIPT_UNAVAILABLE", "Agent view is unavailable on this thread");
		const manager = session.sessionManager;
		const sessionId = manager.getSessionId();
		if (typeof sessionId !== "string" || sessionId.length === 0) {
			throw new StudioAgentConversationError("TRANSCRIPT_UNAVAILABLE", "Agent session has no identity");
		}
		return {
			sessionId,
			branchLeafId: manager.getLeafId() ?? "",
			branch: manager.getBranch(),
		};
	}

	async #fromSessionFile(sessionFile: string): Promise<{
		sessionId: string;
		branchLeafId: string;
		branch: readonly SessionEntry[];
	}> {
		let entries: FileEntry[];
		try {
			entries = await this.#loadEntries(sessionFile);
		} catch {
			throw new StudioAgentConversationError("TRANSCRIPT_UNAVAILABLE", "Agent conversation file could not be read");
		}
		const reconstructed = reconstructSessionBranch(entries);
		if (reconstructed === undefined) {
			throw new StudioAgentConversationError(
				"TRANSCRIPT_UNAVAILABLE",
				"Agent conversation file is empty or invalid",
			);
		}
		return reconstructed;
	}

	#secretFor(agentId: string): Buffer {
		const existing = this.#secrets.get(agentId);
		if (existing !== undefined) return existing;
		const secret = randomBytes(32);
		this.#secrets.set(agentId, secret);
		return secret;
	}
}
