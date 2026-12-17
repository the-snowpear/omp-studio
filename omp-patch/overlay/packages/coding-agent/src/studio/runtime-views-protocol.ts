import {
	isWorkbenchViewKind,
	type WorkbenchView,
	type WorkbenchViewKind,
	type WorkbenchViewResults,
} from "./generated/contracts/runtime-views";
import type { ComposerMentionCategory, ComposerMentionResult } from "./generated/contracts/composer-mentions";
import type {
	SessionBranchGraph,
	SessionBranchComparison,
	SessionRewindTargetOptions,
} from "./generated/contracts/session-tree";
import type { LiveRequestDiagnostics, LiveRequestDiagnosticsInput } from "./generated/contracts/process-diagnostics";
import type { ComposerImageStage, SessionRewindPreview } from "./generated/contracts/runtime-views";
import { type ChromeRelayHostOperation, type ChromeRelayHostStatus } from "./chrome-relay-host-protocol";
import { ARCHIVE_QUERY_KINDS, type ArchiveQueryOperation, type ArchiveQueryResultMap } from "./archive-protocol";
import type { WebMcpListOptions, StudioWebMcpCatalog } from "./webmcp-protocol";
import {
	SELECTIVE_COMMIT_QUERY_KINDS,
	type SelectiveCommitOperation,
	type SelectiveCommitQueryInputMap,
	type SelectiveCommitQueryResultMap,
} from "./commit-protocol";
import {
	PROMPT_HISTORY_QUERY_KINDS,
	type PromptHistoryQueryOperation,
	type PromptHistoryQueryResultMap,
} from "./prompt-history-protocol";
import type { LiveAudioState } from "./live-audio-protocol";
import type { ShellVizPreferences, ShellVizPresentation } from "./shell-view-protocol";
import type { InteractionForm } from "./form-protocol";
import type { AgentPeersResult } from "./agent-subcommands-protocol";
import {
	MODEL_SERVICES_QUERY_KINDS,
	type ModelServicesOperation,
	type ModelServicesQueryInputMap,
	type ModelServicesQueryResultMap,
} from "./model-services-protocol";

export interface PromptCacheStatus {
	state: "warm" | "cold";
	reason?:
		| { kind: "expired"; at: number }
		| { kind: "model" | "thinking"; from: string; to: string }
		| { kind: "refresh-missed" | "tools" | "system-prompt" | "retention" | "compaction" };
	inferred: boolean;
	tier: "short" | "long";
	touchedAt: number;
	ttlMs?: number;
	keepaliveActive?: boolean;
	cachedTokens: number;
	nextTokens: number;
	warming?: { state: "scheduled" | "refreshing" | "inactive"; nextWarmAt?: number; stopsAt?: number; reason?: string };
}

/** One agent-to-agent message, as the recipient's session recorded it. */
export interface StudioAgentMessage {
	peer?: boolean;
	peerInstance?: string;
	id: string;
	from: string;
	to: string;
	body: string;
	/** Epoch milliseconds. */
	at: number;
	/** Id of the message this one answers. */
	replyTo?: string;
	/** One leg of the main agent's message to everyone. */
	broadcast?: boolean;
	/** An interim note on something the recipient asked. */
	progress?: boolean;
	/** A woken agent's turn output, relayed back to the agent that woke it. */
	relay?: boolean;
}

export interface StudioAgentMessages {
	/** Oldest first; the newest 500. */
	messages: StudioAgentMessage[];
	truncated: boolean;
}

/** Transient reads, reversible close checks and media negotiation: no payload is persisted in the command ledger. */
export type RuntimeViewOperation =
	| ComposerImageStage
	| { kind: "runtime.views.workbenchRead"; sessionId: string; read: WorkbenchView }
	| ({ kind: "diagnostics.request.read" } & LiveRequestDiagnosticsInput)
	| { kind: "tan.list"; sessionId: string }
	| { kind: "tan.get"; sessionId: string; tanId: string }
	| Extract<ChromeRelayHostOperation, { kind: "browser.relayHost.status" }>
	| ArchiveQueryOperation
	| Extract<SelectiveCommitOperation, { kind: keyof SelectiveCommitQueryInputMap }>
	| PromptHistoryQueryOperation
	| Extract<ModelServicesOperation, { kind: keyof ModelServicesQueryInputMap }>
	| {
			kind: "composer.attachment.import";
			sessionId: string;
			name: string;
			data: string;
			uploadId?: string;
			final?: boolean;
			abort?: boolean;
	  }
	| { kind: "composer.mentions.read"; sessionId: string; query: string; scope?: ComposerMentionCategory }
	| { kind: "runtime.close.confirm"; sessionId: string }
	| { kind: "interaction.form.read"; sessionId: string; interactionId: string; leaseGeneration: number }
	| { kind: "agent.spawn.options.read"; sessionId: string; definition: string }
	| { kind: "agent.messages.list"; sessionId: string }
	| { kind: "agent.peers.list"; sessionId: string }
	| { kind: "session.lease.read"; sessionId: string; targetSessionIds: string[] }
	| { kind: "extensions.links.list"; sessionId: string; sourceSessionId?: string; agentId?: string }
	| { kind: "browser.webmcp.list"; sessionId: string; pageId: string; options?: WebMcpListOptions }
	| { kind: "loop.draftHold"; sessionId: string; holding: boolean }
	| { kind: "session.cache.get"; sessionId: string }
	| ({ kind: "session.rewind.preview"; sessionId: string; targetId: string } & SessionRewindTargetOptions)
	| { kind: "session.tree.graph"; sessionId: string }
	| { kind: "session.tree.compare"; sessionId: string; forkPointId: string; branchLeafIds?: readonly string[] }
	| {
			kind: "shell.view.read";
			sessionId: string;
			sourceSessionId?: string;
			agentId?: string;
			itemId?: string;
			toolCallId: string;
			preferences?: ShellVizPreferences;
	  }
	| {
			kind: "shell.view.release";
			sessionId: string;
			sourceSessionId?: string;
			agentId?: string;
			itemId?: string;
			toolCallId: string;
	  }
	| { kind: "live.webrtc.connect"; sessionId: string; audioId: string; sdpOffer: string; voice?: string }
	| { kind: "live.webrtc.status"; sessionId: string; audioId?: string }
	| { kind: "live.webrtc.mute"; sessionId: string; audioId: string; muted: boolean }
	| { kind: "live.webrtc.release"; sessionId: string; audioId: string };
export interface RuntimeViewResultMap
	extends
		ArchiveQueryResultMap,
		ModelServicesQueryResultMap,
		SelectiveCommitQueryResultMap,
		PromptHistoryQueryResultMap {
	"runtime.views.workbenchRead": WorkbenchViewResults[WorkbenchViewKind];
	"browser.relayHost.status": ChromeRelayHostStatus;
	"composer.attachment.import": { uri: string; path: string; pending?: boolean };
	"composer.image.stage": { staged: boolean };
	"composer.mentions.read": ComposerMentionResult;
	"runtime.close.confirm": { allowed: boolean };
	"interaction.form.read": { form: InteractionForm };
	"agent.spawn.options.read": {
		stepsAdvertised: boolean;
		autoParallel: "off" | "suggest" | "on";
		effortSelection: boolean;
		modelSelection: boolean;
		maxEffort: string;
		models: Array<{ selector: string; name: string; thinkingLevels: readonly string[] }>;
	};
	"agent.messages.list": StudioAgentMessages;
	"agent.peers.list": AgentPeersResult;
	"session.lease.read": { held: string[]; unknown: string[] };
	"extensions.links.list": { schemes: string[] };
	"browser.webmcp.list": StudioWebMcpCatalog;
	"loop.draftHold": { holding: boolean };
	"tan.list": { items: import("./generated/contracts/tan").TanSessionView[] };
	"tan.get": { tan: import("./generated/contracts/tan").TanSessionView };
	"diagnostics.request.read": LiveRequestDiagnostics;
	"session.cache.get": { cache: PromptCacheStatus | null };
	"session.rewind.preview": SessionRewindPreview;
	"session.tree.graph": SessionBranchGraph;
	"session.tree.compare": SessionBranchComparison;
	"shell.view.read": {
		available: boolean;
		itemId?: string;
		unavailable?: "ambiguous" | "missing" | "disabled" | "unsupported";
		presentation?: ShellVizPresentation;
		reason?: string;
	};
	"shell.view.release": { released: true };
	"live.webrtc.connect": { audioId: string; sdpAnswer: string; state: LiveAudioState };
	"live.webrtc.status": LiveAudioState;
	"live.webrtc.mute": LiveAudioState;
	"live.webrtc.release": LiveAudioState;
}
export const RUNTIME_VIEW_KINDS = [
	"runtime.views.workbenchRead",
	"diagnostics.request.read",
	"tan.list",
	"tan.get",
	"browser.relayHost.status",
	...ARCHIVE_QUERY_KINDS,
	...SELECTIVE_COMMIT_QUERY_KINDS,
	...PROMPT_HISTORY_QUERY_KINDS,
	...MODEL_SERVICES_QUERY_KINDS,
	"composer.attachment.import",
	"composer.image.stage",
	"composer.mentions.read",
	"runtime.close.confirm",
	"interaction.form.read",
	"agent.spawn.options.read",
	"agent.messages.list",
	"agent.peers.list",
	"session.lease.read",
	"extensions.links.list",
	"browser.webmcp.list",
	"loop.draftHold",
	"session.cache.get",
	"session.rewind.preview",
	"session.tree.graph",
	"session.tree.compare",
	"shell.view.read",
	"shell.view.release",
	"live.webrtc.connect",
	"live.webrtc.status",
	"live.webrtc.mute",
	"live.webrtc.release",
] as const;
export function isRuntimeViewKind(kind: string): kind is RuntimeViewOperation["kind"] {
	return (RUNTIME_VIEW_KINDS as readonly string[]).includes(kind);
}

const COMPOSER_MENTION_CATEGORIES = new Set<string>(["files", "models", "chat", "vcs", "int", "mcp", "ssh", "secrets"]);
/** Single Bridge control frame is capped at 1 MiB; keep chunk payloads well beneath it. */
const MAX_ATTACHMENT_CHUNK_BASE64 = 768 * 1024;

export function checkRewindOptions(operation: Record<string, unknown>): void {
	if (
		operation.granularity !== undefined &&
		!["turn", "message", "thinking", "assistantText", "toolCall"].includes(String(operation.granularity))
	)
		throw Error("Invalid rewind granularity");
	if (
		operation.blockIndex !== undefined &&
		(!Number.isSafeInteger(operation.blockIndex) || Number(operation.blockIndex) < 0)
	)
		throw Error("Invalid rewind block");
	if (operation.toolCallId !== undefined && (typeof operation.toolCallId !== "string" || !operation.toolCallId))
		throw Error("Invalid rewind tool");
	if (operation.summaryInstructions !== undefined && typeof operation.summaryInstructions !== "string")
		throw Error("Invalid rewind instructions");
	for (const key of ["stopInFlight", "summarizeBranch", "reopenAsk"])
		if (operation[key] !== undefined && typeof operation[key] !== "boolean") throw Error("Invalid rewind option");
}

export function validateRuntimeViewOperation(operation: Record<string, unknown>): void {
	if (operation.kind === "shell.view.read" || operation.kind === "shell.view.release") {
		if (
			typeof operation.sessionId !== "string" ||
			!operation.sessionId ||
			typeof operation.toolCallId !== "string" ||
			!operation.toolCallId ||
			(operation.itemId !== undefined && (typeof operation.itemId !== "string" || !operation.itemId))
		)
			throw Error("Invalid shell invocation");
		return;
	}
	if (operation.kind === "runtime.views.workbenchRead") {
		const read = operation.read as Record<string, unknown> | undefined;
		if (
			typeof operation.sessionId !== "string" ||
			!operation.sessionId ||
			!read ||
			typeof read.kind !== "string" ||
			!isWorkbenchViewKind(read.kind) ||
			(read.sessionId !== undefined && read.sessionId !== operation.sessionId)
		)
			throw new Error("Invalid workbench read");
		return;
	}
	if (operation.kind === "diagnostics.request.read") {
		if (
			typeof operation.sessionId !== "string" ||
			!operation.sessionId ||
			(operation.agentId !== undefined && (typeof operation.agentId !== "string" || !operation.agentId)) ||
			(operation.mode !== undefined && !["request", "logs", "raw-sse"].includes(String(operation.mode))) ||
			(operation.cursor !== undefined && (!Number.isSafeInteger(operation.cursor) || Number(operation.cursor) < 0))
		)
			throw Error("Invalid request diagnostics source or cursor");
		return;
	}
	if (operation.kind === "tan.list" || operation.kind === "tan.get") {
		if (
			typeof operation.sessionId !== "string" ||
			!operation.sessionId ||
			(operation.kind === "tan.get" && (typeof operation.tanId !== "string" || !operation.tanId))
		)
			throw new Error("Invalid tangent lookup");
		return;
	}
	if (operation.kind === "loop.draftHold") {
		if (typeof operation.holding !== "boolean" || typeof operation.sessionId !== "string" || !operation.sessionId)
			throw new Error("Invalid loop draft hold");
		return;
	}
	if (operation.kind === "session.tree.graph" || operation.kind === "session.tree.compare") {
		if (typeof operation.sessionId !== "string" || !operation.sessionId) throw Error("Missing tree session");
		if (
			operation.kind === "session.tree.compare" &&
			(typeof operation.forkPointId !== "string" ||
				!operation.forkPointId ||
				(operation.branchLeafIds !== undefined &&
					(!Array.isArray(operation.branchLeafIds) ||
						!operation.branchLeafIds.every(id => typeof id === "string"))))
		)
			throw Error("Invalid comparison target");
		return;
	}
	if (operation.kind === "session.rewind.preview") {
		checkRewindOptions(operation);
		if (
			typeof operation.sessionId !== "string" ||
			!operation.sessionId ||
			typeof operation.targetId !== "string" ||
			!operation.targetId
		)
			throw new Error("Invalid rewind preview target");
		return;
	}
	if (operation.kind === "composer.mentions.read") {
		if (typeof operation.sessionId !== "string" || !operation.sessionId || operation.sessionId.length > 128) {
			throw new Error("Invalid mention session");
		}
		if (typeof operation.query !== "string" || operation.query.length > 4096 || operation.query.includes("\0")) {
			throw new Error("Invalid mention query");
		}
		if (
			operation.scope !== undefined &&
			(typeof operation.scope !== "string" || !COMPOSER_MENTION_CATEGORIES.has(operation.scope))
		) {
			throw new Error("Invalid mention scope");
		}
		return;
	}
	if (operation.kind === "composer.attachment.import" || operation.kind === "composer.image.stage") {
		if (typeof operation.sessionId !== "string" || !operation.sessionId || operation.sessionId.length > 128) {
			throw new Error("Invalid attachment session");
		}
		if (
			operation.uploadId !== undefined &&
			(typeof operation.uploadId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/u.test(operation.uploadId))
		) {
			throw new Error("Invalid attachment upload id");
		}
		if (operation.final !== undefined && typeof operation.final !== "boolean") {
			throw new Error("Invalid attachment final flag");
		}
		if (operation.abort !== undefined && typeof operation.abort !== "boolean") {
			throw new Error("Invalid attachment abort flag");
		}
		if (operation.abort === true) {
			if (typeof operation.uploadId !== "string") throw new Error("Aborting an upload requires an upload id");
			return;
		}
		if (operation.kind === "composer.image.stage") {
			if (
				typeof operation.uploadId !== "string" ||
				typeof operation.final !== "boolean" ||
				!Number.isSafeInteger(operation.offset) ||
				typeof operation.data !== "string" ||
				!operation.data ||
				(!operation.final && operation.data.endsWith("="))
			)
				throw new Error("Invalid image fragment");
		} else {
			if (
				typeof operation.name !== "string" ||
				!operation.name ||
				operation.name.length > 255 ||
				operation.name.includes("\0")
			) {
				throw new Error("Invalid attachment name");
			}
			const dot = operation.name.lastIndexOf(".");
			const extension = dot > 0 ? operation.name.slice(dot) : "";
			if (!/^\.[a-z0-9]{1,10}$/iu.test(extension)) {
				throw new Error("Attachment needs a file extension");
			}
		}
		if (
			typeof operation.data !== "string" ||
			operation.data.length > MAX_ATTACHMENT_CHUNK_BASE64 ||
			operation.data.length % 4 !== 0 ||
			!/^[A-Za-z0-9+/]*={0,2}$/u.test(operation.data)
		) {
			throw new Error("Invalid attachment payload");
		}
	}
}
