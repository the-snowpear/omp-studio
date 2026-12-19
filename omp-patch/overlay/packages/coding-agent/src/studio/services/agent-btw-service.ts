import { isAgentViewSession } from "../../session/agent-session-handle";
import { randomUUID } from "node:crypto";
import { AgentRegistry, MAIN_AGENT_ID } from "../../registry/agent-registry";
type StudioChildBtwPort = Omit<StudioBtwSessionPort, "branchFromBtw">;
import { StudioBtwService, StudioBtwError, type StudioBtwSessionPort, type StudioBtwSnapshot } from "./btw-service";
import { type AgentBtwOperation, type AgentBtwState } from "../agent-btw-protocol";

interface Entry {
	binding: string;
	agentId: string;
	parentId: string;
	sessionId: string;
	session: StudioChildBtwPort;
	service: StudioBtwService;
	snapshot: StudioBtwSnapshot | null;
	valid: boolean;
	usedAt: number;
}

/** Services use the real child AgentSession; no additional session and no main-slot events. */
export class StudioAgentBtwService {
	#entries = new Map<string, Entry>();
	#timer: ReturnType<typeof setInterval> | undefined;
	#disposed = false;
	constructor(
		readonly parent: { readonly sessionId: string },
		private readonly resolveChild: (agentId: string) => StudioChildBtwPort | undefined = agentId => {
			const registry = AgentRegistry.global();
			const root = registry.get(MAIN_AGENT_ID);
			if (root?.session?.sessionManager.getSessionId() !== parent.sessionId || agentId === MAIN_AGENT_ID) return;
			const target = registry.get(agentId);
			let ancestor = target?.parentId;
			for (let hops = 0; ancestor && hops < 64; hops++) {
				if (ancestor === MAIN_AGENT_ID)
					return target?.session && isAgentViewSession(target.session) ? target.session : undefined;
				ancestor = registry.get(ancestor)?.parentId;
			}
		},
	) {}
	get running(): boolean {
		return [...this.#entries.values()].some(entry => entry.snapshot?.status === "running");
	}
	#matches(entry: Entry): boolean {
		return (
			!this.#disposed &&
			entry.valid &&
			this.parent.sessionId === entry.parentId &&
			this.resolveChild(entry.agentId) === entry.session &&
			entry.session.sessionManager.getSessionId() === entry.sessionId
		);
	}
	#assert(entry: Entry): void {
		if (!this.#matches(entry)) {
			entry.valid = false;
			entry.service.dispose();
			throw new StudioBtwError("INTERACTION_STALE", "The child agent changed or stopped; reopen its BTW panel");
		}
	}
	#entry(operation: AgentBtwOperation): Entry {
		if (this.#disposed || operation.sessionId !== this.parent.sessionId)
			throw new StudioBtwError("INTERACTION_STALE", "Parent session changed");
		const existing = this.#entries.get(operation.agentId);
		if (operation.binding) {
			if (!existing || existing.binding !== operation.binding)
				throw new StudioBtwError("INTERACTION_STALE", "Child BTW binding expired");
			this.#assert(existing);
			existing.usedAt = Date.now();
			return existing;
		}
		if (operation.kind !== "agent.btw.read")
			throw new StudioBtwError("INTERACTION_STALE", "Read the child BTW binding first");
		if (existing && this.#matches(existing)) return existing;
		existing?.service.dispose();
		this.#entries.delete(operation.agentId);
		const session = this.resolveChild(operation.agentId);
		if (!session) throw new StudioBtwError("INTERACTION_STALE", "No live child session is available for BTW");
		if (this.#entries.size >= 32) {
			const idle = [...this.#entries.values()]
				.filter(entry => entry.snapshot?.status !== "running")
				.sort((a, b) => a.usedAt - b.usedAt)[0];
			if (!idle) throw new StudioBtwError("COMMAND_BLOCKED", "Too many active child BTW targets");
			idle.service.dispose();
			this.#entries.delete(idle.agentId);
		}
		const sessionId = session.sessionManager.getSessionId();
		const artifacts = session.sessionManager.getArtifactsDir?.() ?? null;
		const service = new StudioBtwService(
			{
				get model() {
					return session.model;
				},
				get isStreaming() {
					return session.isStreaming;
				},
				sessionManager: {
					getSessionId: () => sessionId,
					ensureOnDisk: () => session.sessionManager.ensureOnDisk(),
					getArtifactsDir: () => artifacts,
					getLeafId: () => {
						this.#assert(entry);
						return session.sessionManager.getLeafId();
					},
				},
				runEphemeralTurn: args => {
					this.#assert(entry);
					return session.runEphemeralTurn(args);
				},
				branchFromBtw: async () => {
					throw new StudioBtwError("COMMAND_BLOCKED", "Branch from the child conversation explicitly");
				},
			},
			{ historyScope: sessionId },
		);
		const entry: Entry = {
			binding: randomUUID(),
			agentId: operation.agentId,
			parentId: operation.sessionId,
			sessionId,
			session,
			service,
			snapshot: null,
			valid: true,
			usedAt: Date.now(),
		};
		service.onChange(snapshot => {
			entry.snapshot = snapshot;
		});
		this.#entries.set(operation.agentId, entry);
		this.#timer ??= setInterval(() => {
			let hasValid = false;
			for (const item of this.#entries.values()) {
				if (!item.valid) continue;
				if (!this.#matches(item)) {
					item.valid = false;
					item.service.dispose();
				} else {
					hasValid = true;
				}
			}
			if (!hasValid && this.#timer !== undefined) {
				clearInterval(this.#timer);
				this.#timer = undefined;
			}
		}, 250);
		this.#timer.unref?.();
		return entry;
	}
	async execute(operation: AgentBtwOperation): Promise<AgentBtwState> {
		const entry = this.#entry(operation);
		if (operation.kind === "agent.btw.ask") {
			if (operation.topicId) await entry.service.followUp(operation.topicId, operation.question, operation.images);
			else entry.service.ask(operation.question, operation.images);
		} else if (operation.kind === "agent.btw.abort") entry.service.abort(operation.ephemeralId);
		const history = await entry.service.historyList();
		const topicId =
			operation.kind === "agent.btw.ask"
				? entry.snapshot?.topicId
				: operation.kind === "agent.btw.read"
					? operation.topicId
					: undefined;
		// A worker may still be materializing its history on the first ask. The
		// running snapshot is already authoritative; read turns once the topic exists.
		const topicReady = operation.kind !== "agent.btw.ask" || history.topics.some(topic => topic.topicId === topicId);
		const topic = topicId && topicReady ? await entry.service.historyRead(topicId) : undefined;
		this.#assert(entry);
		const snapshot = entry.snapshot;
		const result: AgentBtwState = {
			binding: entry.binding,
			agentId: entry.agentId,
			targetSessionId: entry.sessionId,
			topics: history.topics,
			turns: topic?.turns ?? [],
			...(topic?.conversation && { conversation: topic.conversation }),
			snapshot: snapshot
				? {
						ephemeralId: snapshot.ephemeralId,
						status: snapshot.status,
						text: snapshot.text,
						...(snapshot.topicId ? { topicId: snapshot.topicId } : {}),
						...(snapshot.question ? { question: snapshot.question } : {}),
						...(snapshot.turnIndex === undefined ? {} : { turnIndex: snapshot.turnIndex }),
						...(snapshot.title ? { title: snapshot.title } : {}),
						...(snapshot.error ? { error: snapshot.error } : {}),
					}
				: null,
		};
		return result;
	}
	async settle(): Promise<void> {
		await Promise.all([...this.#entries.values()].map(entry => entry.service.settle()));
	}
	dispose(): void {
		this.#disposed = true;
		clearInterval(this.#timer);
		this.#timer = undefined;
		for (const entry of this.#entries.values()) entry.service.dispose();
		this.#entries.clear();
	}
}
