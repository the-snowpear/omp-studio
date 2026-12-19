import type { CoreOperation } from "./commands.js";
import type { UpgradeOperation, UpgradeResultMap } from "./runtime-upgrade.js";
import type { StudioRuntimeSettingsGetResult } from "./runtime-settings.js";
import type { WorkbenchOperation, WorkbenchResultMap } from "./workbench.js";
import type { TanSessionView } from "./tan.js";
import type { SessionBranchGraph, SessionBranchComparison, SessionRewindTargetOptions } from "./session-tree.js";
import type { LiveRequestDiagnostics, LiveRequestDiagnosticsInput } from "./process-diagnostics.js";
import type { ComposerMentionCategory, ComposerMentionResult } from "./composer-mentions.js";
import { type ChromeRelayHostOperation, type ChromeRelayHostStatus } from "./managed-browser.js";
import { ARCHIVE_QUERY_KINDS, type ArchiveQueryOperation, type ArchiveQueryResultMap } from "./archive.js";
import type { WebMcpListOptions, StudioWebMcpCatalog } from "./webmcp.js";
import { SELECTIVE_COMMIT_QUERY_KINDS, type SelectiveCommitOperation, type SelectiveCommitQueryInputMap, type SelectiveCommitQueryResultMap } from "./selective-commit.js";
import { PROMPT_HISTORY_QUERY_KINDS, type PromptHistoryQueryOperation, type PromptHistoryQueryResultMap } from "./prompt-history.js";
import type { LiveAudioState } from "./live-audio.js";
import type { ShellVizPreferences, ShellVizPresentation } from "./shell-view.js";
import type { InteractionSearchPage } from "./interactions.js";
import type { InteractionForm } from "./forms.js";
import type { AgentPeersResult } from "./agents-jobs.js";
import { MODEL_SERVICES_QUERY_KINDS, type ModelServicesOperation, type ModelServicesQueryInputMap, type ModelServicesQueryResultMap } from "./model-services.js";

export interface PromptCacheStatus {
  state: "warm" | "cold";
  reason?: { kind: "expired"; at: number } | { kind: "model" | "thinking"; from: string; to: string } | { kind: "refresh-missed" | "tools" | "system-prompt" | "retention" | "compaction" };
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

export interface SessionRewindFileChange {
  /** Workspace-relative path; resolution and write safety belong to the Runtime. */
  readonly path: string;
  readonly action: "restore" | "delete" | "recreate";
  readonly status: "clean" | "conflict" | "already_reverted" | "unrevertible";
  readonly added: number;
  readonly removed: number;
  readonly reason?: string;
  /** Legacy ChangeJournal records were matched by time instead of a turn id. */
  readonly approximate?: boolean;
}

export interface SessionRewindPreview extends SessionRewindTargetOptions {
  readonly targetId: string;
  readonly previousLeafId: string | null;
  readonly newLeafId: string | null;
  readonly droppedTurns: number;
  readonly droppedMessages: number;
  readonly droppedTurnIds: readonly string[];
  readonly files: readonly SessionRewindFileChange[];
  readonly hasUntrackedShellCommands: boolean;
  readonly approximate: boolean;
  readonly previewToken: string;
}

/** These reads can carry whole images. Keep them out of command history and replay caches. */
const BTW_VIEW_KINDS = ["btw.history.list", "btw.history.read", "btw.images.resolve", "agent.btw.read"] as const;

export function workbenchViewVersion(kind: WorkbenchViewKind): number {
  return (BTW_VIEW_KINDS as readonly string[]).includes(kind) ? 2 : 1;
}

/** Distinct wire kind keeps old command clients on their original receipt path. */
export const WORKBENCH_VIEW_KINDS = [
  ...BTW_VIEW_KINDS,
  "runtime.settings.get", "settings.registry.read", "accounts.status", "accounts.status.details",
  "session.speed.get", "session.warming.get", "models.presets.list", "search.credentials.list",
  "worktrees.session.create.status",
  "skillshare.status", "skillshare.home", "skillshare.search", "skillshare.package",
  "skillshare.installed", "skillshare.tokens", "skillshare.action",
  "templates.list", "templates.get", "mcp.runtime.status",
  "media.models", "media.list",
  "services.list", "services.logs", "services.leftovers.list",
  "runtime.models.list",
  "session.budget.get", "session.tier.get", "session.skills.list", "session.queue.get",
  "session.sampling.get", "session.accounts.oauth.list", "skills.managed.list",
  "advisors.config.get", "benchmarks.accounts.read", "live.audio.status", "preferences.features.get",
] as const;
export type WorkbenchViewKind = typeof WORKBENCH_VIEW_KINDS[number];
export type WorkbenchView = Extract<WorkbenchOperation | CoreOperation | UpgradeOperation, { kind: WorkbenchViewKind }>;
export type WorkbenchViewResults = Pick<WorkbenchResultMap & UpgradeResultMap, Exclude<WorkbenchViewKind, "runtime.settings.get">> & {
  "runtime.settings.get": StudioRuntimeSettingsGetResult;
};
export function isWorkbenchViewKind(kind: string): kind is WorkbenchViewKind {
  return (WORKBENCH_VIEW_KINDS as readonly string[]).includes(kind);
}

/** Upstream artwork is rendered from the shareable report inside the Runtime. */
export interface WrappedCardView {
  readonly id: string;
  readonly category: "intro" | "time" | "voice" | "models" | "agent" | "projects" | "outro";
  readonly title: string;
  readonly description: string;
  readonly svg: string;
}
export type WrappedDeck =
  | { readonly year: number; readonly available: false; readonly minimumPrompts: number; readonly minimumDays: number }
  | { readonly year: number; readonly available: true; readonly deckId: string; readonly durationMs: number; readonly cards: readonly WrappedCardView[] };

/** Offsets refer to the original GIF bytes. Each fragment is encoded independently. */
export type WrappedGifPart = { readonly pending: true } | { readonly pending: false; readonly data: string; readonly next?: number };

/** One ordered Base64 fragment. Offsets count encoded characters. */
export interface ComposerImageStage {
  kind: "composer.image.stage";
  sessionId: string;
  uploadId: string;
  offset: number;
  data: string;
  final: boolean;
  abort?: boolean;
}

/** Transient reads, reversible close checks and media negotiation: no payload is persisted in the command ledger. */
export type RuntimeViewOperation =
  | ComposerImageStage
  | { kind: "stats.wrapped.read"; sessionId: string; year?: string }
  | { kind: "stats.wrapped.gif"; sessionId: string; deckId: string; ids: readonly string[]; offset: number }
  | { kind: "runtime.views.workbenchRead"; sessionId: string; read: WorkbenchView }
 | Extract<ChromeRelayHostOperation, { kind: "browser.relayHost.status" }>
 | ArchiveQueryOperation
  | Extract<SelectiveCommitOperation, { kind: keyof SelectiveCommitQueryInputMap }>
  | PromptHistoryQueryOperation
  | Extract<ModelServicesOperation, { kind: keyof ModelServicesQueryInputMap }>
  | { kind: "composer.attachment.read"; sessionId: string; uri: string; offset: number }
  | { kind: "composer.attachment.import"; sessionId: string; name: string; data: string; uploadId?: string; final?: boolean; abort?: boolean }
  | { kind: "composer.mentions.read"; sessionId: string; query: string; scope?: ComposerMentionCategory }
  | { kind: "runtime.close.confirm"; sessionId: string }
  | { kind: "interaction.search.read"; sessionId: string; interactionId: string; leaseGeneration: number; query: string; more?: boolean }
  | { kind: "interaction.form.read"; sessionId: string; interactionId: string; leaseGeneration: number }
  | { kind: "agent.spawn.options.read"; sessionId: string; definition: string }
  | { kind: "agent.messages.list"; sessionId: string }
  | { kind: "agent.peers.list"; sessionId: string }
  | { kind: "session.lease.read"; sessionId: string; targetSessionIds: string[] }
  | { kind: "extensions.links.list"; sessionId: string; sourceSessionId?: string; agentId?: string }
  | { kind: "browser.webmcp.list"; sessionId: string; pageId: string; options?: WebMcpListOptions }
  | { kind: "session.cache.get"; sessionId: string }
  | ({ kind: "session.rewind.preview"; sessionId: string; targetId: string } & SessionRewindTargetOptions)
  | { kind: "session.tree.graph"; sessionId: string }
  | { kind: "session.tree.compare"; sessionId: string; forkPointId: string; branchLeafIds?: readonly string[] }
  | { kind: "tan.list"; sessionId: string }
  | { kind: "tan.get"; sessionId: string; tanId: string }
  | { kind: "loop.draftHold"; sessionId: string; holding: boolean }
  | ({ kind: "diagnostics.request.read" } & LiveRequestDiagnosticsInput)
  | { kind: "shell.view.read"; sessionId: string; sourceSessionId?: string; agentId?: string; itemId?: string; toolCallId: string; preferences?: ShellVizPreferences }
  | { kind: "shell.view.release"; sessionId: string; sourceSessionId?: string; agentId?: string; itemId?: string; toolCallId: string }
  | { kind: "live.webrtc.connect"; sessionId: string; audioId: string; sdpOffer: string; voice?: string }
  | { kind: "live.webrtc.status"; sessionId: string; audioId?: string }
  | { kind: "live.webrtc.mute"; sessionId: string; audioId: string; muted: boolean }
  | { kind: "live.webrtc.release"; sessionId: string; audioId: string };
export interface RuntimeViewResultMap extends ArchiveQueryResultMap, ModelServicesQueryResultMap, SelectiveCommitQueryResultMap, PromptHistoryQueryResultMap {
  "runtime.views.workbenchRead": WorkbenchViewResults[WorkbenchViewKind];
  "browser.relayHost.status": ChromeRelayHostStatus;
  "composer.attachment.read": { data: string; mimeType: string; next?: number };
  "composer.attachment.import": { uri: string; path: string; pending?: boolean };
  "composer.image.stage": { staged: boolean };
  "stats.wrapped.read": WrappedDeck;
  "stats.wrapped.gif": WrappedGifPart;
  "composer.mentions.read": ComposerMentionResult;
  "runtime.close.confirm": { allowed: boolean };
  "interaction.search.read": InteractionSearchPage;
  "interaction.form.read": { form: InteractionForm };
  "agent.spawn.options.read": { stepsAdvertised: boolean; autoParallel: "off" | "suggest" | "on"; effortSelection: boolean; modelSelection: boolean; maxEffort: string; models: Array<{ selector: string; name: string; thinkingLevels: readonly string[] }> };
  "agent.messages.list": StudioAgentMessages;
  "agent.peers.list": AgentPeersResult;
  "session.lease.read": { held: string[]; unknown: string[] };
  "extensions.links.list": { schemes: string[] };
  "browser.webmcp.list": StudioWebMcpCatalog;
  "session.cache.get": { cache: PromptCacheStatus | null };
  "session.rewind.preview": SessionRewindPreview;
  "session.tree.graph": SessionBranchGraph;
  "session.tree.compare": SessionBranchComparison;
  "tan.list": { items: readonly TanSessionView[] };
  "tan.get": { tan: TanSessionView };
  "loop.draftHold": { holding: boolean };
  "diagnostics.request.read": LiveRequestDiagnostics;
  "shell.view.read": { available: boolean; itemId?: string; unavailable?: "ambiguous" | "missing" | "disabled" | "unsupported"; presentation?: ShellVizPresentation; reason?: string };
  "shell.view.release": { released: true };
  "live.webrtc.connect": { audioId: string; sdpAnswer: string; state: LiveAudioState };
  "live.webrtc.status": LiveAudioState;
  "live.webrtc.mute": LiveAudioState;
  "live.webrtc.release": LiveAudioState;
}
export const RUNTIME_VIEW_KINDS = ["runtime.views.workbenchRead", "stats.wrapped.read", "stats.wrapped.gif", "session.tree.graph", "session.tree.compare", "tan.list", "tan.get", "loop.draftHold", "diagnostics.request.read", "browser.relayHost.status",...ARCHIVE_QUERY_KINDS,...SELECTIVE_COMMIT_QUERY_KINDS, ...PROMPT_HISTORY_QUERY_KINDS, ...MODEL_SERVICES_QUERY_KINDS, "composer.attachment.import", "composer.attachment.read", "composer.image.stage", "composer.mentions.read", "runtime.close.confirm", "interaction.search.read", "interaction.form.read", "agent.spawn.options.read", "agent.messages.list", "agent.peers.list", "session.lease.read", "extensions.links.list", "browser.webmcp.list", "session.cache.get", "session.rewind.preview", "shell.view.read", "shell.view.release", "live.webrtc.connect", "live.webrtc.status", "live.webrtc.mute", "live.webrtc.release"] as const;
export function isRuntimeViewKind(kind: string): kind is RuntimeViewOperation["kind"] {
  return (RUNTIME_VIEW_KINDS as readonly string[]).includes(kind);
}
