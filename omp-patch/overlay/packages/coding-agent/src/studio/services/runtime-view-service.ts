import { resolveSessionLeafId, type SessionEntry } from "../../session/session-entries";
import {
	indexToolHistory,
	nativeJobId,
	publicConversationToolCallId,
	type NativeToolOwner,
} from "../generated/contracts/transcript-projection";
import { projectWorkTape } from "../generated/contracts/work-tape";
import type { ChromeRelayHostOperation } from "../chrome-relay-host-protocol";
import { isArchiveQueryKind, type ArchiveQueryOperation } from "../archive-protocol";
import { readSessionBranchGraph, compareSessionBranches } from "./session-tree-view";
import { StudioArchiveService } from "./archive-service";
import { isRecord } from "@oh-my-pi/pi-utils";
import { isShellTrace, type ShellTrace } from "@oh-my-pi/pi-wire/shell-trace";
import {
	attachedShellVisualization,
	defaultShellVizPreferences,
	readShellPresentation,
	restoreShellVisualization,
} from "../../tools/shell-viz";
import type { AgentSession } from "../../session/agent-session";
import { SessionManager } from "../../session/session-manager";
import { probeSessionLeases } from "../../session/session-storage";
import { loadEntriesFromFile } from "../../session/session-loader";
import { isAgentViewSession } from "../../session/agent-session-handle";
import { cfgDisplayShellVisualization } from "../../modes/settings";
import type { RuntimeViewOperation } from "../runtime-views-protocol";
import type { AgentPeersResult } from "../agent-subcommands-protocol";
import {
	isSelectiveCommitKind,
	type SelectiveCommitOperation,
	type SelectiveCommitQueryInputMap,
} from "../commit-protocol";
import { isPromptHistoryKind, type PromptHistoryQueryOperation } from "../prompt-history-protocol";
import type { InteractionForm } from "../form-protocol";
import {
	isModelServicesQueryKind,
	type ModelServicesOperation,
	type ModelServicesQueryInputMap,
} from "../model-services-protocol";
import type { StudioLiveAudioService } from "./live-audio-service";
import { readRequestDiagnostics } from "./request-diagnostics-service";
import { ownedStudioAgent } from "./owned-sessions";
import { SessionControlError } from "./session-control-service";
import { studioLinkTarget } from "./extension-links-service";
import { managedBrowserFor } from "./managed-browser-service";
import { inspectStudioJob } from "./job-inspect";
import { readStudioPtyInputWaits } from "./job-inspect";
import type { JobInspection } from "../runtime-features-protocol";
import { readStudioTaskOptions } from "./task-options-service";
import { readStudioAgentMessages } from "./agent-messages-service";
import { StudioComposerMentions } from "./composer-mentions-service";
import { StudioComposerAttachments } from "./composer-attachment-service";
import { StudioWrappedService } from "./wrapped-service";
import { StagedPromptImages } from "./staged-prompt-images";

type ShellRead = Extract<RuntimeViewOperation, { kind: "shell.view.read" }>;
function shellKey(
	operation: Pick<ShellRead, "sessionId" | "sourceSessionId" | "agentId" | "itemId" | "toolCallId">,
): string {
	return JSON.stringify([
		operation.sessionId,
		operation.sourceSessionId,
		operation.agentId,
		operation.itemId,
		operation.toolCallId,
	]);
}

function recordedBranch(entries: readonly SessionEntry[]) {
	const byId = new Map(entries.map(entry => [entry.id, entry]));
	const ids = new Set<string>();
	let id = resolveSessionLeafId(entries);
	while (id && !ids.has(id)) {
		ids.add(id);
		id = byId.get(id)?.parentId ?? null;
	}
	return ids;
}

function shellInvocation(operation: ShellRead, entries: readonly SessionEntry[], branch: Set<string>) {
	const matches = (id: string) => publicConversationToolCallId(id, "").id === operation.toolCallId;
	const history = indexToolHistory(entries);
	const calls = [...history.owners.values()].filter(call => branch.has(call.itemId) && matches(call.rawId));
	// Older journals may contain a standalone tool result. The transcript uses the
	// result entry's own id for that row, so it is still individually addressable.
	for (const row of entries) {
		if (
			row.type !== "message" ||
			row.message.role !== "toolResult" ||
			!branch.has(row.id) ||
			history.byResult.has(row.id) ||
			!matches(row.message.toolCallId)
		)
			continue;
		calls.push({ itemId: row.id, rawId: row.message.toolCallId, call: {}, result: { ...row.message } });
	}
	const selected = operation.itemId ? calls.filter(call => call.itemId === operation.itemId) : calls;
	const owner = selected.length === 1 ? selected[0] : undefined;
	const ambiguous = !owner && calls.length > 0;
	const pendingJob = (call: NativeToolOwner) => (!call.final && call.result ? nativeJobId(call.result) : undefined);
	const job = owner && pendingJob(owner);
	const uniqueJob = (id: string) => {
		const pending = [...history.owners.values()].filter(call => pendingJob(call) === id);
		return pending.length === 0 || (pending.length === 1 && pending[0] === owner);
	};
	return { owner, ambiguous, matches, job, uniqueJob, unique: calls.length === 1 };
}

function shellTrace(details: unknown) {
	return isRecord(details) && isShellTrace(details.trace) ? details.trace : undefined;
}

/** Reads native state and negotiates media without recording transient payloads. */
export class StudioRuntimeViews {
	rewindReader?: (operation: Extract<RuntimeViewOperation, { kind: "session.rewind.preview" }>) => Promise<unknown>;
	agentPeersReader?: () => AgentPeersResult;
	relayHostReader?: (
		operation: Extract<ChromeRelayHostOperation, { kind: "browser.relayHost.status" }>,
	) => Promise<unknown>;
	commitReader?: (
		operation: Extract<SelectiveCommitOperation, { kind: keyof SelectiveCommitQueryInputMap }>,
	) => Promise<unknown>;
	promptHistoryReader?: (operation: PromptHistoryQueryOperation) => unknown;
	searchReader?: (operation: Extract<RuntimeViewOperation, { kind: "interaction.search.read" }>) => Promise<unknown>;
	formReader?: (interactionId: string, leaseGeneration: number) => { form: InteractionForm };
	tan?: import("./tan-service").StudioTanService;
	modelServicesReader?: (
		operation: Extract<ModelServicesOperation, { kind: keyof ModelServicesQueryInputMap }>,
	) => Promise<unknown>;
	#closeAttempt: AbortController | undefined;
	#mentions: StudioComposerMentions | undefined;
	#attachments: StudioComposerAttachments | undefined;
	readonly #wrapped = new StudioWrappedService();
	readonly promptImages = new StagedPromptImages();
	// One open recorded command shares its journal load and native visualization across replay steps.
	#recordedShell: { key: string; trace: Promise<ShellTrace | undefined> } | undefined;
	constructor(
		readonly session: AgentSession,
		readonly audio: StudioLiveAudioService,
	) {}
	dispose(): void {
		this.#mentions?.dispose();
		this.#attachments?.dispose();
		this.#wrapped.dispose();
		this.promptImages.clear();
		this.cancelClose();
		this.#recordedShell = undefined;
	}
	draftHold?: (holding: boolean) => { holding: boolean };
	cancelClose(): void {
		this.#closeAttempt?.abort();
		this.#closeAttempt = undefined;
	}
	async #confirmClose(): Promise<{ allowed: boolean }> {
		if (this.session.isDisposed) return { allowed: true };
		this.cancelClose();
		const attempt = new AbortController();
		this.#closeAttempt = attempt;
		try {
			// Native handler budgets pause while the operator answers a dialog.
			// Only an actual stop/dispose aborts this reversible close attempt.
			return { allowed: await this.session.confirmClose(attempt.signal) };
		} catch {
			return { allowed: true };
		} finally {
			if (this.#closeAttempt === attempt) this.#closeAttempt = undefined;
		}
	}
	async execute(operation: RuntimeViewOperation): Promise<unknown> {
		if (operation.kind === "tan.list" || operation.kind === "tan.get") {
			if (!this.tan) throw new SessionControlError("CAPABILITY_UNAVAILABLE", "Tangent service is unavailable");
			return operation.kind === "tan.list"
				? { items: this.tan.views(operation.sessionId) }
				: { tan: this.tan.view(operation.sessionId, operation.tanId) };
		}
		if (operation.kind === "diagnostics.request.read") {
			if (operation.sessionId !== this.session.sessionManager.getSessionId())
				throw new SessionControlError("COMMAND_BLOCKED", "The request diagnostics session changed");
			return readRequestDiagnostics(this.session, operation);
		}
		if (operation.sessionId !== this.session.sessionId)
			throw new SessionControlError("COMMAND_BLOCKED", "The Runtime view belongs to another session");
		if (isArchiveQueryKind(operation.kind))
			return new StudioArchiveService(this.session).execute(operation as ArchiveQueryOperation);
		if (isSelectiveCommitKind(operation.kind)) {
			if (!this.commitReader)
				throw new SessionControlError("CAPABILITY_UNAVAILABLE", "Selective commit is unavailable");
			return this.commitReader(
				operation as Extract<SelectiveCommitOperation, { kind: keyof SelectiveCommitQueryInputMap }>,
			);
		}
		if (isPromptHistoryKind(operation.kind)) {
			if (!this.promptHistoryReader)
				throw new SessionControlError("CAPABILITY_UNAVAILABLE", "Prompt history is unavailable");
			return this.promptHistoryReader(operation as PromptHistoryQueryOperation);
		}
		if (isModelServicesQueryKind(operation.kind)) {
			if (!this.modelServicesReader)
				throw new SessionControlError("CAPABILITY_UNAVAILABLE", "Native model services are unavailable");
			return this.modelServicesReader(
				operation as Extract<ModelServicesOperation, { kind: keyof ModelServicesQueryInputMap }>,
			);
		}
		switch (operation.kind) {
			case "stats.wrapped.read":
				return this.#wrapped.read(operation.year);
			case "stats.wrapped.gif":
				return this.#wrapped.gif(operation);
			case "composer.attachment.read":
				return (this.#attachments ??= new StudioComposerAttachments(this.session)).read(
					operation.uri,
					operation.offset,
				);
			case "composer.attachment.import":
				return (this.#attachments ??= new StudioComposerAttachments(this.session)).import(operation);
			case "composer.image.stage":
				return this.promptImages.stage(operation);
			case "composer.mentions.read":
				return (this.#mentions ??= new StudioComposerMentions(this.session)).read(operation.query, operation.scope);
			case "browser.relayHost.status":
				return this.relayHostReader!(operation);
			case "runtime.close.confirm":
				return this.#confirmClose();
			case "interaction.search.read":
				if (!this.searchReader) throw new SessionControlError("COMMAND_BLOCKED", "No search is pending");
				return this.searchReader(operation);
			case "interaction.form.read":
				if (!this.formReader) throw new SessionControlError("COMMAND_BLOCKED", "No form is pending");
				return this.formReader(operation.interactionId, operation.leaseGeneration);
			case "agent.spawn.options.read":
				return readStudioTaskOptions(this.session, operation.definition);
			case "agent.messages.list":
				return readStudioAgentMessages(this.session);
			case "agent.peers.list":
				if (!this.agentPeersReader)
					throw new SessionControlError("CAPABILITY_UNAVAILABLE", "Agent peers are unavailable");
				return this.agentPeersReader();
			case "session.lease.read":
				return probeSessionLeases(operation.targetSessionIds);
			case "extensions.links.list":
				return { schemes: studioLinkTarget(this.session, operation)?.getStudioLinkSchemes() ?? [] };
			case "browser.webmcp.list": {
				const browser = managedBrowserFor(operation.sessionId);
				if (!browser)
					return {
						pageId: operation.pageId,
						status: "unavailable",
						tools: [],
						truncated: false,
						untrusted: true,
						invocationAvailable: false,
						reason: "Connect this chat's managed desktop browser to inspect its page tools.",
					};
				return browser.webMcpList(operation.sessionId, operation.pageId, operation.options);
			}
			case "loop.draftHold":
				if (!this.draftHold) throw new SessionControlError("CAPABILITY_UNAVAILABLE", "Loop control is unavailable");
				return this.draftHold(operation.holding);
			case "session.cache.get":
				return { cache: this.session.getPromptCacheStatus() ?? null };
			case "session.tree.graph":
				return readSessionBranchGraph(this.session.sessionManager);
			case "session.tree.compare":
				return compareSessionBranches(this.session.sessionManager, operation.forkPointId, operation.branchLeafIds);
			case "session.rewind.preview":
				if (!this.rewindReader) throw new SessionControlError("CAPABILITY_UNAVAILABLE", "Rewind is unavailable");
				return this.rewindReader(operation);
			case "live.webrtc.connect":
				return this.audio.connectWebRtc(operation);
			case "live.webrtc.status":
				return this.audio.webRtcStatus(operation.sessionId, operation.audioId);
			case "live.webrtc.mute":
				return this.audio.execute({ ...operation, kind: "live.audio.mute" });
			case "live.webrtc.release":
				return this.audio.execute({ ...operation, kind: "live.audio.release" });
			case "shell.view.release":
				if (this.#recordedShell?.key === shellKey(operation)) this.#recordedShell = undefined;
				return { released: true };
			case "shell.view.read": {
				if (!cfgDisplayShellVisualization.get(this.session.settings))
					return { available: false, unavailable: "disabled" };
				const ref = operation.agentId ? ownedStudioAgent(this.session, operation.agentId) : undefined;
				const target = operation.agentId ? ref?.session : this.session;
				const useLive =
					!operation.sourceSessionId || operation.sourceSessionId === target?.sessionManager.getSessionId();
				const manager = useLive && target && isAgentViewSession(target) ? target.sessionManager : undefined;
				const branch = manager?.getBranch?.() ?? [];
				const invocation = shellInvocation(
					operation,
					manager?.getEntries?.() ?? branch,
					new Set(branch.map(row => row.id)),
				);
				const { owner, matches, unique, job, uniqueJob } = invocation;
				if (invocation.ambiguous) return { available: false, unavailable: "ambiguous" };
				const updates = useLive && target && isAgentViewSession(target) ? target.activeToolExecutionUpdates() : [];
				const candidates = updates.filter(event => {
					if (!matches(event.toolCallId) || owner?.final) return false;
					if (event.messageId) return event.messageId === (owner?.itemId ?? operation.itemId);
					if (event.executionId) return event.executionId === owner?.executionId;
					const id = nativeJobId(event.partialResult);
					if (id && job) return id === job && uniqueJob(id);
					return unique || (!owner && !operation.itemId);
				});
				const update = candidates.length === 1 ? candidates[0] : undefined;
				const fallback =
					!operation.itemId && !owner && useLive
						? target?.messages.filter(message => message.role === "toolResult" && matches(message.toolCallId))
						: undefined;
				if (fallback && fallback.length > 1) return { available: false, unavailable: "ambiguous" };
				const result = fallback?.[0];
				const details =
					update?.partialResult?.details ??
					owner?.final?.details ??
					owner?.result?.details ??
					(result?.role === "toolResult" ? result.details : undefined);
				const state = isRecord(details) && isRecord(details.async) ? details.async : undefined;
				const id = state?.jobId ?? job;
				const liveJobId =
					useLive &&
					!owner?.final &&
					typeof id === "string" &&
					uniqueJob(id) &&
					(!job || id === job) &&
					(state?.state === undefined || state.state === "running")
						? id
						: undefined;
				const liveJob = liveJobId && this.session.asyncJobManager?.getJob(liveJobId);
				const pty = liveJob && liveJob.latestDetails?.pty;
				const source = operation.sourceSessionId ?? target?.sessionManager.getSessionId();
				const active =
					liveJob && (!pty || (pty.sessionId === source && matches(pty.toolCallId))) ? liveJob : undefined;
				let outputInspection: JobInspection | undefined;
				if (active)
					outputInspection = await inspectStudioJob(this.session, active.id, operation.preferences?.streamId);
				const liveTrace =
					shellTrace(active?.latestDetails) ?? shellTrace(details) ?? shellTrace(owner?.result?.details);
				let trace: ShellTrace | undefined;
				if (isShellTrace(liveTrace)) {
					trace = liveTrace;
					this.#recordedShell = undefined;
				} else {
					const file = useLive ? (ref?.sessionFile ?? target?.sessionManager.getSessionFile()) : undefined;
					if (!useLive || file) trace = await this.#readRecordedShell(operation, file);
				}
				if (!trace) return { available: false, unavailable: "missing" };
				const visualization = attachedShellVisualization(trace) ?? (await restoreShellVisualization(trace));
				if (!visualization) return { available: false, unavailable: "unsupported" };
				const presentation = readShellPresentation(
					visualization,
					operation.preferences ?? defaultShellVizPreferences(),
					trace,
				);
				return {
					available: true,
					...(operation.itemId && { itemId: operation.itemId }),
					presentation: {
						...presentation,
						...projectWorkTape({ trace }, operation.preferences?.cursor),
						...(outputInspection?.streams ? { streams: outputInspection.streams } : {}),
						...(outputInspection?.selectedStreamId
							? {
									selectedStreamId: outputInspection.selectedStreamId,
									output: outputInspection.output ?? "",
									binary: outputInspection.binary,
								}
							: {}),
						waitingForInput: readStudioPtyInputWaits(this.session).some(
							wait => wait.jobId === active?.id && wait.sourceSessionId === source && matches(wait.toolCallId),
						),
					},
				};
			}
		}
	}

	async #readRecordedShell(operation: ShellRead, file?: string): Promise<ShellTrace | undefined> {
		const key = shellKey(operation);
		let cached = this.#recordedShell;
		if (cached?.key !== key) {
			cached = { key, trace: this.#loadRecordedShell(operation, file) };
			this.#recordedShell = cached;
		}
		try {
			const trace = await cached.trace;
			if (!trace && this.#recordedShell === cached) this.#recordedShell = undefined;
			return trace;
		} catch (error) {
			if (this.#recordedShell === cached) this.#recordedShell = undefined;
			throw error;
		}
	}

	async #loadRecordedShell(operation: ShellRead, file?: string): Promise<ShellTrace | undefined> {
		const source = file ?? (await SessionManager.listAll()).find(row => row.id === operation.sourceSessionId)?.path;
		if (!source) throw new SessionControlError("COMMAND_BLOCKED", "The recorded shell session is unavailable");
		const entries = (await loadEntriesFromFile(source)).filter(row => row.type !== "session");
		const { owner } = shellInvocation(operation, entries, recordedBranch(entries));
		return shellTrace(owner?.final?.details) ?? shellTrace(owner?.result?.details);
	}
}
