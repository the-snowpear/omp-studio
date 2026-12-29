/**
 * Deterministic, safe contract fixtures (P0).
 *
 * Every fixture value is fixed at module load: opaque branded identities,
 * epochs, versions and pre-redacted display text only. Nothing here is or
 * resembles a Bridge token, private endpoint, session/workspace path, PID,
 * process handle or secret. All timestamps and ids are literal constants so
 * the same suite produces bit-identical expectations on every run.
 *
 * The fake host keeps its own per-instance copy of this data (so a
 * deliberately mutating test can never poison later tests) and hands out
 * the same instance reference on every call — the suite's mutation-after-
 * call assertions therefore prove the adapter defensively clones results
 * before returning them and requests before forwarding them.
 */

import { CLIENT_CONTRACT_VERSION, eventMatchesScope } from "@omp-studio/client-contract";
import type {
  AuthorityEpoch,
  AuthorityId,
  ClientBootstrap,
  ClientCommandAccepted,
  ClientCommandRequest,
  ClientEvent,
  ClientQueryRequest,
  ClientQueryResponse,
  CommandName,
  CommandRequestId,
  DiagnosticEntryId,
  EnvironmentId,
  EventCursor,
  HistoryEntryId,
  IdempotencyKey,
  GitRepositoryId,
  GitWorktreeId,
  QueryInput,
  QueryName,
  ConversationTranscriptReadPage,
  RuntimeEpoch,
  RuntimeId,
  SessionId,
  StateVersion,
  SubscriptionScope,
  ThreadId,
  Unsubscribe,
  WorkspaceId,
} from "@omp-studio/client-contract";
import type {
  DiagnosticReadModel,
  EnvironmentReadModel,
  HomeReadModel,
  PublicAuthorityIdentity,
  ResidentsReadModel,
  RuntimeConnection,
  RuntimeInstallState,
  SessionHistoryReadModel,
  SurfaceCapabilities,
} from "@omp-studio/client-contract";
import type {
  AgentId,
  AgentTranscriptPage,
  CapabilityManifest,
  Generation,
  OpaqueCursor,
  OperatorCommandManifest,
  OperatorStateSnapshot,
} from "@omp-studio/studio-protocol";

import { conversationChangedEvent, conversationLiveSequence, conversationPages } from "./conversation-fixtures.js";
import type { ContractFixtureApi, FixtureCalls, FixtureSubscription } from "./types.js";

/** Public opaque authority/runtime identities (never secrets). */
const AUTHORITY_ID = "auth-0001" as AuthorityId;
const AUTHORITY_EPOCH = 7 as AuthorityEpoch;
const RUNTIME_ID = "rt-0001" as RuntimeId;
const RUNTIME_EPOCH = 3 as RuntimeEpoch;
const STATE_VERSION = 41 as StateVersion;
const ENVIRONMENT_ID = "env-0001" as EnvironmentId;
const THREAD_ID = "thr-0001" as ThreadId;
const SESSION_ID = "sess-0001" as SessionId;
const WORKSPACE_ID = "ws-0001" as WorkspaceId;
const WORKSPACE_FILE = { workspaceId: WORKSPACE_ID, path: "src/index.ts", id: "file-fixture", name: "index.ts", mime: "text/typescript", size: 5, version: "file-v1", writable: true };
const AGENT_ID = "agent-0001" as AgentId;
const GIT_REPOSITORY_ID = "repo-0001" as GitRepositoryId;
const GIT_WORKTREE_ID = "worktree-0001" as GitWorktreeId;
const HISTORY_ID = "hist-0001" as HistoryEntryId;
const DIAGNOSTIC_ID = "diag-0001" as DiagnosticEntryId;
const COMMAND_REQUEST_ID = "cmd-req-0001" as CommandRequestId;
const COMMAND_REQUEST_ID_2 = "cmd-req-0002" as CommandRequestId;
const IDEM_KEY_1 = "idem-0001" as IdempotencyKey;
const IDEM_KEY_2 = "idem-0002" as IdempotencyKey;
const T0 = "2026-08-12T00:00:00.000Z";
const T_ACCEPTED = "2026-08-12T00:00:05.000Z";
const UPSTREAM_COMMIT = "0123456789abcdef0123456789abcdef01234567";

/** Minimal valid operator state snapshot for the fixture runtime. */
const SNAPSHOT: OperatorStateSnapshot = {
  runtimeId: RUNTIME_ID,
  runtimeEpoch: RUNTIME_EPOCH,
  stateVersion: STATE_VERSION,
  sessionId: SESSION_ID,
  isStreaming: false,
  isCompacting: false,
  activeMode: "normal", approvalMode: "yolo",
  plan: { status: "off" },
  goal: { status: "off" },
  pause: { paused: false },
  pendingMessages: 0,
  activeCommandIds: [],
  agentsRevision: 0,
  jobsRevision: 0,
  agents: [],
  jobs: [],
};

/** Minimal valid capability manifest built from the protocol shape. */
const CAPABILITY_MANIFEST: CapabilityManifest = {
  profile: "full-parity-v1",
  generatedAt: T0,
  hash: "cap-fixture-0001",
  capabilities: [
    { id: "core.prompt", grade: "stable", version: 1, evidence: "testkit-fixture" },
    { id: "session.state", grade: "stable", version: 1, evidence: "testkit-fixture" },
    {
      id: "interaction.respond",
      grade: "experimental",
      version: 2,
      evidence: "testkit-fixture",
      limitations: ["fixture-only"],
    },
  ],
};

/** Minimal valid operator command manifest (returned by the manifest query). */
const OPERATOR_COMMAND_MANIFEST: OperatorCommandManifest = {
  generatedAt: T0,
  upstreamCommit: UPSTREAM_COMMIT,
  hash: "op-cmd-fixture-0001",
  commands: [
    {
      id: "operator.invoke",
      name: "invoke",
      aliases: [],
      description: "Invoke an operator command.",
      source: "builtin",
      implementation: "shared-service",
      interactionKinds: [],
      presentation: "native",
      availability: "available",
      risk: "normal",
      effect: "session",
      contractTestId: "testkit-operator-invoke",
    },
  ],
  unclassifiedBuiltins: [],
};

const AUTHORITY: PublicAuthorityIdentity = {
  authorityId: AUTHORITY_ID,
  authorityEpoch: AUTHORITY_EPOCH,
};

const RUNTIME_CONNECTION: RuntimeConnection = {
  status: "connected",
  classification: "managed",
  runtimeId: RUNTIME_ID,
  runtimeEpoch: RUNTIME_EPOCH,
  backend: "studio-host",
  runtimeVersion: "0.1.0",
  upstreamVersion: "0.1.0",
  upstreamCommit: UPSTREAM_COMMIT,
};

const SURFACE: SurfaceCapabilities = {
  terminalAttach: false,
  fileReveal: false,
  previewInput: false,
  openExternal: true,
};

const INSTALLER: RuntimeInstallState = {
  status: "installed",
  version: "0.1.0",
  signature: "verified",
};

const ENVIRONMENT: EnvironmentReadModel = {
  platform: "win32",
  arch: "x64",
  authority: AUTHORITY,
  runtime: RUNTIME_CONNECTION,
  installer: INSTALLER,
};

const DIAGNOSTICS: DiagnosticReadModel = {
  generatedAt: T0,
  authority: AUTHORITY,
  redacted: true,
  entries: [
    {
      entryId: DIAGNOSTIC_ID,
      scope: "host",
      level: "info",
      message: "Fixture diagnostic entry.",
      occurredAt: T0,
    },
  ],
};

const HISTORY: SessionHistoryReadModel = {
  total: 1,
  entries: [
    {
      historyId: HISTORY_ID,
      threadId: THREAD_ID,
      environmentId: ENVIRONMENT_ID,
      sessionId: SESSION_ID,
      title: "Fixture session",
      summary: "Deterministic testkit fixture session.",
      startedAt: T0,
      lastActiveAt: T0,
      messageCount: 3,
      status: "active",
    },
  ],
};

const RESIDENTS: ResidentsReadModel = {
  generatedAt: T0,
  activeSessionId: SESSION_ID,
  residents: [
    {
      sessionId: SESSION_ID,
      workspaceId: WORKSPACE_ID,
      phase: "running",
      pendingMessages: 1,
      lastActivityAt: T0,
    },
  ],
};

const HOME: HomeReadModel = {
  authority: AUTHORITY,
  runtime: RUNTIME_CONNECTION,
  snapshot: SNAPSHOT,
  recentThreads: [{ threadId: THREAD_ID, title: "Fixture thread", lastActiveAt: T0 }],
};

const BOOTSTRAP: ClientBootstrap = {
  contractVersion: CLIENT_CONTRACT_VERSION,
  authority: AUTHORITY,
  runtime: RUNTIME_CONNECTION,
  surface: SURFACE,
  capabilityManifest: CAPABILITY_MANIFEST,
  commandManifestHash: OPERATOR_COMMAND_MANIFEST.hash,
  selected: {
    environmentId: ENVIRONMENT_ID,
    threadId: THREAD_ID,
    sessionId: SESSION_ID,
  },
  snapshot: SNAPSHOT,
  stateVersion: STATE_VERSION,
  cursor: "c-41" as EventCursor,
  residents: RESIDENTS,
};

const TAN = {
  tanId: "tan-fixture", agentId: AGENT_ID, name: "Queue review", work: "Inspect the failing queue test.",
  startedAt: T0, status: "completed", completedAt: T_ACCEPTED, report: "The queue test passed on retry.",
  followUps: [], canFollowUp: true,
} as const;
const BRANCH_LEAVES = [
  { id: "leaf-a", label: "Retry", prompt: "Retry the queue test." },
  { id: "leaf-b", label: "Inspect", prompt: "Inspect the queue implementation." },
];

const QUERY_INPUTS = {
  "btw.history.list": {},
  "btw.history.read": { topicId: "side-a" },
  "btw.images.resolve": { text: "sample.png" },
  "agent.btw.read": { sessionId: SESSION_ID, agentId: "child-a" },
  "worktrees.session.create.status": { sessionId: SESSION_ID, operationId: "00000000-0000-4000-8000-000000000001" },
  "extensions.layers.get": { sessionId: SESSION_ID },
  "secrets.session.list": { sessionId: SESSION_ID },
  "session.handoff.local.prepare": { sessionId: SESSION_ID },
  "loop.draftHold": { sessionId: SESSION_ID, holding: true },
  "tan.list": { sessionId: SESSION_ID },
  "tan.get": { sessionId: SESSION_ID, tanId: TAN.tanId },
  "session.tree.graph": { sessionId: SESSION_ID },
  "session.tree.compare": { sessionId: SESSION_ID, forkPointId: "fork-root", branchLeafIds: ["leaf-a", "leaf-b"] },
  "diagnostics.request.read": { sessionId: SESSION_ID, mode: "request" },
  "diagnostics.perf.read": { sessionId: SESSION_ID, days: 1 },
  "composer.attachment.read": { sessionId: SESSION_ID, uri: "local://attachment-8ceee84a-e8c0-4254-836b-36dfccce1e8a.wav", offset: 0 },
  "composer.attachment.import": { sessionId: "s", name: "paste.md", data: "" },
  "composer.image.stage": { sessionId: "s", uploadId: "img", offset: 0, data: "AQID", final: true },
  "composer.mentions.read": { sessionId: "s", query: "" },
  "composer.preferences.get": {},
 "archive.search": { sessionId: SESSION_ID, scope: "workspace", query: "queue" },
 "archive.transcript.read": { sessionId: SESSION_ID, targetSessionId: SESSION_ID },
 "archive.calls.list": { sessionId: SESSION_ID, scope: "workspace" },
 "archive.messages.grep": { sessionId: SESSION_ID, scope: "workspace", pattern: "queue" },
 "archive.stats.read": { sessionId: SESSION_ID, scope: "workspace", by: "tool" },
 "browser.relayHost.status": { sessionId: SESSION_ID },

  "commit.draft.prepare": { sessionId: SESSION_ID },
  "commit.draft.read": { sessionId: SESSION_ID, draftId: "draft-fixture", revision: 1 },
  "commit.draft.preview": { sessionId: SESSION_ID, draftId: "draft-fixture", revision: 1 },
  "commit.draft.release": { sessionId: SESSION_ID, draftId: "draft-fixture" },
  "history.prompts.list": { sessionId: SESSION_ID },
  "history.prompts.read": { sessionId: SESSION_ID, scope: "workspace", id: 1, revision: "0".repeat(64) },
  "runtime.settings.get": {},
  "settings.registry.read": { sessionId: SESSION_ID },
  "session.speed.get": { sessionId: SESSION_ID },
  "session.warming.get": { sessionId: SESSION_ID },
  "session.modelRoles.get": { sessionId: SESSION_ID },
  "models.presets.list": { sessionId: SESSION_ID },
  "search.credentials.list": { sessionId: SESSION_ID, providers: ["test"] },
  "accounts.status": {},
  "accounts.status.details": {},
  "skillshare.status": { sessionId: SESSION_ID },
  "skillshare.home": { sessionId: SESSION_ID },
  "skillshare.search": { sessionId: SESSION_ID, query: "test" },
  "skillshare.package": { sessionId: SESSION_ID, package: "example" },
  "skillshare.installed": { sessionId: SESSION_ID },
  "skillshare.tokens": { sessionId: SESSION_ID },
  "skillshare.action": { sessionId: SESSION_ID, id: "action-fixture" },
  "templates.list": { sessionId: SESSION_ID },
  "templates.get": { sessionId: SESSION_ID, id: "tpl-fixture", version: "1" },
  "mcp.runtime.status": { sessionId: SESSION_ID },
  "media.models": { sessionId: SESSION_ID },
  "media.list": { sessionId: SESSION_ID },
  "services.list": {},
  "services.logs": { name: "web", instanceId: "web:1" },
  "services.leftovers.list": {},
  "runtime.models.list": {},
  "session.budget.get": { sessionId: SESSION_ID },
  "session.tier.get": { sessionId: SESSION_ID },
  "session.skills.list": { sessionId: SESSION_ID },
  "session.queue.get": { sessionId: SESSION_ID },
  "session.sampling.get": { sessionId: SESSION_ID },
  "session.accounts.oauth.list": { sessionId: SESSION_ID },
  "skills.managed.list": { sessionId: SESSION_ID },
  "advisors.config.get": { sessionId: SESSION_ID, scope: "project" },
  "benchmarks.accounts.read": { sessionId: SESSION_ID, providerId: "openai" },
  "live.audio.status": { sessionId: SESSION_ID },
  "preferences.features.get": { sessionId: SESSION_ID },
  "models.available.read": { sessionId: SESSION_ID },
  "models.available.release": { sessionId: SESSION_ID, snapshotId: "models-fixture" },
  "models.antigravity.readiness": { sessionId: SESSION_ID },
  "canvas.projects.list": {},
  "canvas.project.read": { projectId: "canvas-fixture" },
  "canvas.project.runs": { projectId: "canvas-fixture" },
  "timeTravel.settings.get": {},
  "timeTravel.storage.get": {},
  "timeTravel.timeline.read": { sessionId: SESSION_ID },
  "timeTravel.restore.preview": { sessionId: SESSION_ID, snapshotId: "snapshot-fixture" },
  "models.doses.get": { sessionId: SESSION_ID },
  "models.instructions.list": { sessionId: SESSION_ID },
  "models.instructions.read": { sessionId: SESSION_ID, scope: "user", name: "example.md" },
  "models.systemTemplates.list": { sessionId: SESSION_ID },
  "models.systemTemplates.inspect": { sessionId: SESSION_ID, selector: "example/model" },
  "models.systemTemplates.file.read": { sessionId: SESSION_ID, pattern: "example/" },
  "models.auth.providers.read": { sessionId: SESSION_ID },
  "models.auth.deviceCode.read": { sessionId: SESSION_ID, providerId: "github-copilot", attemptId: "login-fixture" },
  "runtime.close.confirm": { sessionId: SESSION_ID },
  "interaction.search.read": { sessionId: SESSION_ID, interactionId: "search-fixture", leaseGeneration: 1, query: "" },
  "interaction.form.read": { sessionId: SESSION_ID, interactionId: "form-fixture", leaseGeneration: 1 },
  "agent.spawn.options.read": { sessionId: SESSION_ID, definition: "reviewer" },
  "agent.messages.list": { sessionId: SESSION_ID },
  "agent.peers.list": { sessionId: SESSION_ID },
  "session.lease.read": { sessionId: SESSION_ID, targetSessionIds: [SESSION_ID] },
  "extensions.links.list": { sessionId: SESSION_ID },
  "browser.webmcp.list": { sessionId: SESSION_ID, pageId: "page-fixture" },
  "session.cache.get": { sessionId: SESSION_ID },
  "session.rewind.preview": { sessionId: SESSION_ID, targetId: "rewind-user" },
  "shell.view.read": { sessionId: SESSION_ID, toolCallId: "shell-fixture" },
  "shell.view.release": { sessionId: SESSION_ID, toolCallId: "shell-fixture" },
  "live.webrtc.connect": { sessionId: SESSION_ID, audioId: "rtc-fixture", sdpOffer: "v=0\r\n" },
  "live.webrtc.status": { sessionId: SESSION_ID },
  "live.webrtc.mute": { sessionId: SESSION_ID, audioId: "rtc-fixture", muted: true },
  "live.webrtc.release": { sessionId: SESSION_ID, audioId: "rtc-fixture" },
 "evaluations.exportChunk": { artifactId: "00000000-0000-4000-8000-000000000001" },
 "evaluations.patch": { id: "00000000-0000-4000-8000-000000000001" },
 "evaluations.retrySpec": { id: "00000000-0000-4000-8000-000000000001" },
 "evaluations.context": { workspaceId: "workspace-eval" },
 "conversation.outbox.get": {},
 "conversation.image.stage": { uploadId: "fixture", offset: 0, data: "", final: false, abort: true },
 "evaluations.list": {},
 "evaluations.read": { id: "00000000-0000-4000-8000-000000000001" },
 "evaluations.rows": { id: "00000000-0000-4000-8000-000000000001" },
  "context.view.open": { sessionId: SESSION_ID },
  "context.view.list": { sessionId: SESSION_ID, snapshotId: "context-fixture", category: "system-prompt" },
  "context.view.entry": { sessionId: SESSION_ID, snapshotId: "context-fixture", entryId: "entry-fixture" },
  "context.view.release": { sessionId: SESSION_ID, snapshotId: "context-fixture" },
  "artifacts.text.read": { artifactId: "11111111-1111-4111-8111-111111111111" },
  "artifacts.list": {},
  "artifacts.storage.get": {},
  "environment.get": {},
  "capabilities.get": {},
  "commands.getManifest": {},
  "diagnostics.get": {},
  "history.locate": { sessionId: SESSION_ID },
  "history.list": { limit: 5, workspaceId: WORKSPACE_ID },
  "residents.list": {},
  "session.state": {},
  "home.get": {},
  "models.get": {},
  "models.provider.iconPreview": { value: "cpu" },
  "models.adaptation.resolve": { providerId: "gateway", api: "openai-completions", modelId: "example" },
  "skills.get": {},
  "mcp.get": {},
  "mcp.logs.get": { name: "filesystem" },
  "agents.definitions.get": {},
  "projects.list": {},
  "workspace.fileTree": { workspaceId: WORKSPACE_ID },
  "workspace.file.inspect": { workspaceId: WORKSPACE_ID, path: "src/index.ts" },
  "workspace.file.readText": { workspaceId: WORKSPACE_ID, path: "src/index.ts" },
  "workspace.file.readChunk": { workspaceId: WORKSPACE_ID, path: "src/index.ts", version: "file-v1", offset: 0, length: 5 },
  "workspace.paths.resolve": { workspaceId: WORKSPACE_ID, paths: ["src/index.ts", "src", "gone.ts"] },
  "fs.places": {},
  "fs.list": { path: "/tmp" },
  "fs.file.inspect": { path: "/tmp/example.txt" },
  "fs.file.readText": { path: "/tmp/example.txt" },
  "fs.file.readChunk": { path: "/tmp/example.txt", version: "file-v1", offset: 0, length: 5 },
  "usage.get": {},
  "stats.dashboard": {},
  "conversation.open": { target: { kind: "session", sessionId: SESSION_ID }, limit: 50 },
  "session.transcript.read": { limit: 50 },
  "agent.transcript.read": { agentId: AGENT_ID, limit: 50 },
  "agent.conversation.read": { agentId: AGENT_ID, limit: 50 },
  "session.transcript.readPage": { sessionId: SESSION_ID, limit: 50 },
  "session.transcript.readBlock": { sessionId: SESSION_ID, relocate: { itemId: "m-1", blockIndex: 0, part: "text" } },
  "session.transcript.prefetch": { sessionId: SESSION_ID },
  "session.agents.list": { sessionId: SESSION_ID },
  "session.telemetry.read": { sessionId: SESSION_ID },
  "session.compaction.read": { sessionId: SESSION_ID },
  "git.toolchain.get": {},
  "git.repository.get": { workspaceId: WORKSPACE_ID },
  "git.repository.head": { workspaceId: WORKSPACE_ID },
  "git.repository.changesSummary": { workspaceId: WORKSPACE_ID },
  "git.repository.summary": { workspaceId: WORKSPACE_ID },
  "git.diff.get": { workspaceId: WORKSPACE_ID, path: "src/index.ts", target: "working" },
  "git.branches.list": { workspaceId: WORKSPACE_ID },
  "git.worktrees.list": { workspaceId: WORKSPACE_ID },
  "git.remotes.list": { workspaceId: WORKSPACE_ID },
  "git.log.list": { workspaceId: WORKSPACE_ID, limit: 80 },
  "git.commit.changes": { workspaceId: WORKSPACE_ID, oid: UPSTREAM_COMMIT },
  "git.commit.diff": { workspaceId: WORKSPACE_ID, oid: UPSTREAM_COMMIT, path: "src/index.ts" },
  "github.repositories.list": { workspaceId: WORKSPACE_ID },
  "github.items.list": { workspaceId: WORKSPACE_ID, kind: "issue" },
  "github.items.get": { workspaceId: WORKSPACE_ID, kind: "issue", number: 1 },
  "github.discussion.list": { workspaceId: WORKSPACE_ID, kind: "issue", number: 1 },
  "github.pr.files": { workspaceId: WORKSPACE_ID, number: 1, headOid: "abc" },
  "github.pr.diff": { workspaceId: WORKSPACE_ID, number: 1, headOid: "abc", path: "src/index.ts" },
  "github.auth.get": { workspaceId: WORKSPACE_ID },
  "github.pr.list": { workspaceId: WORKSPACE_ID, state: "open" },
  "github.pr.get": { workspaceId: WORKSPACE_ID, number: 1 },
  "github.pr.checks": { workspaceId: WORKSPACE_ID, number: 1 },
  "gitlab.repositories.list": { workspaceId: WORKSPACE_ID },
  "gitlab.auth.get": { workspaceId: WORKSPACE_ID },
  "gitlab.items.list": { workspaceId: WORKSPACE_ID, kind: "pr" },
  "gitlab.items.get": { workspaceId: WORKSPACE_ID, kind: "pr", number: 1 },
  "gitlab.discussion.list": { workspaceId: WORKSPACE_ID, kind: "pr", number: 1 },
  "gitlab.mr.files": { workspaceId: WORKSPACE_ID, number: 1, headOid: "abc" },
  "gitlab.mr.diff": { workspaceId: WORKSPACE_ID, number: 1, headOid: "abc", path: "src/index.ts" },
  "gitlab.pipelines.list": { workspaceId: WORKSPACE_ID },
  "gitlab.pipeline.get": { workspaceId: WORKSPACE_ID, id: 1 },
  "computer.workspace.get": { sessionId: SESSION_ID },
  "computer.activity.list": { sessionId: SESSION_ID, limit: 50 },
  "computer.frame.get": { sessionId: SESSION_ID, frameId: "11111111-1111-4111-8111-111111111111" },
  "computer.structure.get": { sessionId: SESSION_ID, leaseId: "fixture-lease", targetId: "display:fixture" },
  "secrets.detectPaste": { sessionId: SESSION_ID, text: "fixture plain text" },
  "secrets.register": { sessionId: SESSION_ID, name: "fixture-secret", value: "" },
  "secrets.listMeta": { sessionId: SESSION_ID },
  "secrets.remove": { sessionId: SESSION_ID, id: "fixture-secret" },
  "secrets.activate": { sessionId: SESSION_ID, id: "fixture-secret" },
  "history.directoryIndex": { workspaceId: WORKSPACE_ID, status: "active" },
  "history.directoryDetails": { workspaceId: WORKSPACE_ID, sessionIds: [SESSION_ID] },
} satisfies { readonly [K in QueryName]: QueryInput<K> };

const QUERY_RESPONSES = {
  "btw.history.list": { ok: true, queryName: "btw.history.list", result: { sessionId: SESSION_ID, topics: [] } },
  "btw.history.read": { ok: true, queryName: "btw.history.read", result: { sessionId: SESSION_ID, topicId: "side-a", turns: [] } },
  "btw.images.resolve": { ok: true, queryName: "btw.images.resolve", result: { images: [] } },
  "agent.btw.read": { ok: true, queryName: "agent.btw.read", result: { agentId: "child-a", targetSessionId: "child-session", binding: "child-binding", topics: [], turns: [], snapshot: null } },
  "worktrees.session.create.status": { ok: true, queryName: "worktrees.session.create.status", result: { operationId: "00000000-0000-4000-8000-000000000001", phase: "checking-out" } },
  "extensions.layers.get": { ok: true, queryName: "extensions.layers.get", result: {
    activeScope: "project", projectAvailable: true,
    items: [{ id: "fixture-extension", name: "Example extension", source: "project", enabled: true, locked: false, globalState: "default", projectState: "enabled" }],
  } },
  "secrets.session.list": { ok: true, queryName: "secrets.session.list", result: { items: [{ ref: "#1", n: 1 }] } },
  "session.handoff.local.prepare": { ok: true, queryName: "session.handoff.local.prepare", result: { sessionId: SESSION_ID, source: "local", brief: "Review the failing queue test in src/index.ts." } },
  "loop.draftHold": { ok: true, queryName: "loop.draftHold", result: { holding: true } },
  "tan.list": { ok: true, queryName: "tan.list", result: { items: [TAN] } },
  "tan.get": { ok: true, queryName: "tan.get", result: { tan: TAN } },
  "session.tree.graph": { ok: true, queryName: "session.tree.graph", result: {
    sessionId: SESSION_ID, activeLeafId: "leaf-a", emptyBranchesFiltered: 0, supportsFineGrainedRewind: true,
    nodes: [
      { id: "fork-root", messageId: "fork-root", parentId: null, kind: "user", label: "Queue test", preview: "Investigate the failed queue test.", createdAt: T0, onActivePath: true, lane: 0, branchCount: 2 },
      ...BRANCH_LEAVES.map((leaf, lane) => ({ id: leaf.id, messageId: leaf.id, parentId: "fork-root", kind: "user" as const, label: leaf.label, preview: leaf.prompt, createdAt: T_ACCEPTED, onActivePath: lane === 0, lane, branchCount: 0 })),
    ],
  } },
  "session.tree.compare": { ok: true, queryName: "session.tree.compare", result: {
    forkPointId: "fork-root",
    branches: BRANCH_LEAVES.map(leaf => ({
      branchLeafId: leaf.id, label: leaf.label, firstPrompt: leaf.prompt, createdAt: T_ACCEPTED,
      entries: [{ id: leaf.id, role: "user", kind: "message", preview: leaf.prompt }],
    })),
  } },
  "diagnostics.request.read": { ok: true, queryName: "diagnostics.request.read", result: {
    sessionId: SESSION_ID, phase: "streaming", requestId: "request-fixture", keepaliveCount: 0, eventCount: 1,
    retries: [], timeline: [{ at: Date.parse(T_ACCEPTED), kind: "first-event" }],
  } },
  "diagnostics.perf.read": { ok: true, queryName: "diagnostics.perf.read", result: {
    enabled: true, days: 1, sampleCount: 1, summary: { totalStalls: 1, maxLagMs: 24, avgLagMs: 24 },
    cpuHotspots: [{ name: "readQueue", selfMs: 4, totalMs: 8, share: 0.5 }],
    eventLoopStalls: [{ bucketAt: T0, maxLagMs: 24, p95LagMs: 24, stallCount: 1 }],
  } },
  "composer.attachment.read": { ok: false, queryName: "composer.attachment.read", error: { code: "CAPABILITY_UNAVAILABLE", message: "No attachment in this fixture" } },
  "composer.attachment.import": { ok: true, queryName: "composer.attachment.import", result: { uri: "local://paste.md", path: "/workspace/paste.md" } },
  "composer.image.stage": { ok: true, queryName: "composer.image.stage", result: { staged: true } },
  "composer.mentions.read": { ok: true, queryName: "composer.mentions.read", result: { items: [] } },
  "composer.preferences.get": { ok: true, queryName: "composer.preferences.get", result: { "paste.largeMenuThreshold": 100, "tools.approvalKeys": "default", "input.confirmClear": "off", "input.confirmExit": "off", "input.confirmInterrupt": false } },
 "archive.search": { ok: false, queryName: "archive.search", error: { code: "CAPABILITY_UNAVAILABLE", message: "No Runtime for this contract fixture" } },
 "archive.transcript.read": { ok: false, queryName: "archive.transcript.read", error: { code: "CAPABILITY_UNAVAILABLE", message: "No Runtime for this contract fixture" } },
 "archive.calls.list": { ok: false, queryName: "archive.calls.list", error: { code: "CAPABILITY_UNAVAILABLE", message: "No Runtime for this contract fixture" } },
 "archive.messages.grep": { ok: false, queryName: "archive.messages.grep", error: { code: "CAPABILITY_UNAVAILABLE", message: "No Runtime for this contract fixture" } },
 "archive.stats.read": { ok: false, queryName: "archive.stats.read", error: { code: "CAPABILITY_UNAVAILABLE", message: "No Runtime for this contract fixture" } },
 "browser.relayHost.status": { ok: false, queryName: "browser.relayHost.status", error: { code: "CAPABILITY_UNAVAILABLE", message: "No Runtime for this contract fixture" } },

  "commit.draft.prepare": { ok: false, queryName: "commit.draft.prepare", error: { code: "CAPABILITY_UNAVAILABLE", message: "No native commit journal in this contract fixture" } },
  "commit.draft.read": { ok: false, queryName: "commit.draft.read", error: { code: "CAPABILITY_UNAVAILABLE", message: "No prepared commit draft in this contract fixture" } },
  "commit.draft.preview": { ok: false, queryName: "commit.draft.preview", error: { code: "CAPABILITY_UNAVAILABLE", message: "No prepared commit draft in this contract fixture" } },
  "commit.draft.release": { ok: true, queryName: "commit.draft.release", result: { released: false } },
  "history.prompts.list": { ok: true, queryName: "history.prompts.list", result: { sessionId: SESSION_ID, scope: "workspace", items: [], truncated: false } },
  "history.prompts.read": { ok: false, queryName: "history.prompts.read", error: { code: "CAPABILITY_UNAVAILABLE", message: "No prompt history row in this contract fixture" } },
  "runtime.settings.get": { ok: true, queryName: "runtime.settings.get", result: { values: {} } },
  "settings.registry.read": { ok: true, queryName: "settings.registry.read", result: { items: [], version: "1" } },
  "session.speed.get": { ok: true, queryName: "session.speed.get", result: { model: null, selected: "normal", supported: [], fastActive: false, slowEnabled: false } },
  "session.warming.get": { ok: true, queryName: "session.warming.get", result: { mode: "off", state: "inactive", source: "default" } },
  "session.modelRoles.get": { ok: true, queryName: "session.modelRoles.get", result: { storage: "global", storageSource: "default", target: "global", roles: {}, overrides: {} } },
  "models.presets.list": { ok: true, queryName: "models.presets.list", result: { presets: [] } },
  "search.credentials.list": { ok: true, queryName: "search.credentials.list", result: { providers: [] } },
  "accounts.status": { ok: true, queryName: "accounts.status", result: { accounts: [], unassigned: [], refreshing: false, usageUnavailable: true, truncated: false } },
  "accounts.status.details": { ok: true, queryName: "accounts.status.details", result: { accounts: [], unassigned: [], refreshing: false, usageUnavailable: true, truncated: false } },
  "skillshare.status": { ok: true, queryName: "skillshare.status", result: { registry: "https://skillshare.example", accountAuthenticated: false, publishAuthenticated: false, privateTokenChannel: false, actions: [] } },
  "skillshare.home": { ok: true, queryName: "skillshare.home", result: { stats: { packages: 0, versions: 0, publishers: 0, weeklyDownloads: 0 }, recent: [], popular: [], trending: [] } },
  "skillshare.search": { ok: true, queryName: "skillshare.search", result: { hits: [], total: 0, page: 1, perPage: 20 } },
  "skillshare.package": { ok: false, queryName: "skillshare.package", error: { code: "UNAVAILABLE", message: "No skillshare package in this contract fixture" } },
  "skillshare.installed": { ok: true, queryName: "skillshare.installed", result: { skills: [], total: 0 } },
  "skillshare.tokens": { ok: true, queryName: "skillshare.tokens", result: { tokens: [] } },
  "skillshare.action": { ok: false, queryName: "skillshare.action", error: { code: "UNAVAILABLE", message: "No skillshare action in this contract fixture" } },
  "templates.list": { ok: true, queryName: "templates.list", result: { templates: [] } },
  "templates.get": { ok: false, queryName: "templates.get", error: { code: "UNAVAILABLE", message: "No prompt template in this contract fixture" } },
  "mcp.runtime.status": { ok: true, queryName: "mcp.runtime.status", result: { available: false, startupTimeoutMs: 30000, ready: false, settled: true, servers: [], total: 0 } },
  "media.models": { ok: true, queryName: "media.models", result: { available: false, models: [] } },
  "media.list": { ok: true, queryName: "media.list", result: { available: false, jobs: [] } },
  "services.list": { ok: true, queryName: "services.list", result: { enabled: false, services: [] } },
  "services.logs": { ok: true, queryName: "services.logs", result: { instanceId: "web:1", text: "", cursor: 0, state: "exited" } },
  "services.leftovers.list": { ok: true, queryName: "services.leftovers.list", result: { enabled: false, leftovers: [] } },
  "runtime.models.list": { ok: true, queryName: "runtime.models.list", result: { models: [], total: 0 } },
  "session.budget.get": { ok: true, queryName: "session.budget.get", result: { treeSpent: 0, warnCost: null, maxCost: null, limitReached: false, warnSource: "default", maxSource: "default" } },
  "session.tier.get": { ok: true, queryName: "session.tier.get", result: { selector: "example/model", configured: "standard", effective: "standard", choices: [] } },
  "session.skills.list": { ok: true, queryName: "session.skills.list", result: { skills: [], warnings: [] } },
  "session.queue.get": { ok: true, queryName: "session.queue.get", result: { entries: [], total: 0, truncated: false } },
  "session.sampling.get": { ok: true, queryName: "session.sampling.get", result: { sessionId: SESSION_ID, temperature: { authored: null, effective: null, inherited: null }, topP: { authored: null, effective: null, inherited: null }, topK: { authored: null, effective: null, inherited: null } } },
  "session.accounts.oauth.list": { ok: true, queryName: "session.accounts.oauth.list", result: { sessionId: SESSION_ID, provider: null, streaming: false, accounts: [] } },
  "skills.managed.list": { ok: true, queryName: "skills.managed.list", result: { skills: [] } },
  "advisors.config.get": { ok: true, queryName: "advisors.config.get", result: { scope: "project", version: "1", document: { advisors: [] }, warnings: [], active: 0 } },
  "benchmarks.accounts.read": { ok: true, queryName: "benchmarks.accounts.read", result: { providerId: "openai", accounts: [] } },
  "live.audio.status": { ok: true, queryName: "live.audio.status", result: { available: false, attached: false, voice: "sol", phase: "off", muted: false, inputLevel: 0, outputLevel: 0, transcripts: [] } },
  "preferences.features.get": { ok: true, queryName: "preferences.features.get", result: { settings: [] } },
  "models.available.read": { ok: true, queryName: "models.available.read", result: { sessionId: SESSION_ID, snapshotId: "models-fixture", version: "models-v1", expiresAt: 0, cursor: "models-page-1", total: 0, truncated: false, models: [] } },
  "models.available.release": { ok: true, queryName: "models.available.release", result: { released: true } },
  "models.antigravity.readiness": { ok: true, queryName: "models.antigravity.readiness", result: { providerId: "antigravity-cli", installed: false, authenticated: false, bridgeReady: false, status: "not-installed" } },
  "canvas.projects.list": { ok: true, queryName: "canvas.projects.list", result: { projects: [] } },
  "canvas.project.read": { ok: false, queryName: "canvas.project.read", error: { code: "UNAVAILABLE", message: "No canvas project" } },
  "canvas.project.runs": { ok: true, queryName: "canvas.project.runs", result: { runs: [] } },
  "timeTravel.settings.get": { ok: true, queryName: "timeTravel.settings.get", result: { enabled: false, retentionDays: null, exclusions: [] } },
  "timeTravel.storage.get": { ok: true, queryName: "timeTravel.storage.get", result: { snapshots: 0, bytes: 0 } },
  "timeTravel.timeline.read": { ok: true, queryName: "timeTravel.timeline.read", result: { sessionId: SESSION_ID, activeLeafId: null, selectedLeafId: null, branches: [], events: [], points: [] } },
  "timeTravel.restore.preview": { ok: true, queryName: "timeTravel.restore.preview", result: { snapshotId: "snapshot-fixture", revision: "fixture", changes: [] } },
  "models.doses.get": { ok: true, queryName: "models.doses.get", result: { sessionId: SESSION_ID, selector: null, supportsDoses: false, presets: {} } },
  "models.instructions.list": { ok: true, queryName: "models.instructions.list", result: { selector: null, directories: { user: "~/.omp/agent/model-instructions", project: ".omp/model-instructions" }, files: [] } },
  "models.instructions.read": { ok: false, queryName: "models.instructions.read", error: { code: "CAPABILITY_UNAVAILABLE", message: "No model instruction in this contract fixture" } },
  "models.systemTemplates.list": { ok: true, queryName: "models.systemTemplates.list", result: { sessionId: SESSION_ID, version: "templates-fixture", bindings: [] } },
  "models.systemTemplates.inspect": { ok: false, queryName: "models.systemTemplates.inspect", error: { code: "CAPABILITY_UNAVAILABLE", message: "No native prompt preview in this contract fixture" } },
  "models.systemTemplates.file.read": { ok: false, queryName: "models.systemTemplates.file.read", error: { code: "CAPABILITY_UNAVAILABLE", message: "No template file in this contract fixture" } },
  "models.auth.providers.read": { ok: true, queryName: "models.auth.providers.read", result: { sessionId: SESSION_ID, providers: [] } },
  "models.auth.deviceCode.read": { ok: true, queryName: "models.auth.deviceCode.read", result: {} },
  "runtime.close.confirm": { ok: true, queryName: "runtime.close.confirm", result: { allowed: true } },
  "interaction.search.read": { ok: true, queryName: "interaction.search.read", result: { options: [], more: false } },
  "interaction.form.read": { ok: false, queryName: "interaction.form.read", error: { code: "CAPABILITY_UNAVAILABLE", message: "No pending form in this contract fixture" } },
  "agent.spawn.options.read": { ok: true, queryName: "agent.spawn.options.read", result: { stepsAdvertised: false, autoParallel: "off", effortSelection: false, modelSelection: false, maxEffort: "max", models: [] } },
  "agent.messages.list": { ok: true, queryName: "agent.messages.list", result: { messages: [], truncated: false } },
  "agent.peers.list": { ok: true, queryName: "agent.peers.list", result: { peers: [], peerMessagingEnabled: false } },
  "session.lease.read": { ok: true, queryName: "session.lease.read", result: { held: [SESSION_ID], unknown: [] } },
  "extensions.links.list": { ok: true, queryName: "extensions.links.list", result: { schemes: [] } },
  "browser.webmcp.list": { ok: true, queryName: "browser.webmcp.list", result: { pageId: "page-fixture", status: "unavailable", tools: [], truncated: false, untrusted: true, invocationAvailable: false, reason: "No connected browser" } },
  "workspace.file.inspect": { ok: true, queryName: "workspace.file.inspect", result: WORKSPACE_FILE },
  "workspace.file.readText": { ok: true, queryName: "workspace.file.readText", result: { file: WORKSPACE_FILE, text: "hello", encoding: "utf8", bom: false, lineEnding: "lf" } },
  "workspace.file.readChunk": { ok: true, queryName: "workspace.file.readChunk", result: { data: "aGVsbG8=", bytes: 5 } },
  "workspace.paths.resolve": { ok: true, queryName: "workspace.paths.resolve", result: { resolutions: [{ path: "src/index.ts", kind: "file" }, { path: "src", kind: "directory" }, { path: "gone.ts", kind: "missing" }] } },
  "fs.places": { ok: false, queryName: "fs.places", error: { code: "CAPABILITY_UNAVAILABLE", message: "No system files in this contract fixture" } },
  "fs.list": { ok: false, queryName: "fs.list", error: { code: "CAPABILITY_UNAVAILABLE", message: "No system files in this contract fixture" } },
  "fs.file.inspect": { ok: false, queryName: "fs.file.inspect", error: { code: "CAPABILITY_UNAVAILABLE", message: "No system files in this contract fixture" } },
  "fs.file.readText": { ok: false, queryName: "fs.file.readText", error: { code: "CAPABILITY_UNAVAILABLE", message: "No system files in this contract fixture" } },
  "fs.file.readChunk": { ok: false, queryName: "fs.file.readChunk", error: { code: "CAPABILITY_UNAVAILABLE", message: "No system files in this contract fixture" } },
  "session.cache.get": { ok: true, queryName: "session.cache.get", result: { cache: null } },
  "session.rewind.preview": { ok: true, queryName: "session.rewind.preview", result: {
    targetId: "rewind-user", previousLeafId: "rewind-assistant", newLeafId: null,
    droppedTurns: 1, droppedMessages: 2, droppedTurnIds: ["rewind-user"],
    files: [], hasUntrackedShellCommands: false, approximate: false, previewToken: "rewind-preview-fixture",
  } },
  "shell.view.read": { ok: true, queryName: "shell.view.read", result: { available: false, reason: "No recorded trace" } },
  "shell.view.release": { ok: true, queryName: "shell.view.release", result: { released: true } },
  "live.webrtc.connect": { ok: false, queryName: "live.webrtc.connect", error: { code: "UNAVAILABLE", message: "No Live account" } },
  "live.webrtc.status": { ok: true, queryName: "live.webrtc.status", result: { available: false, attached: false, voice: "sol", phase: "off", muted: false, inputLevel: 0, outputLevel: 0, transcripts: [] } },
  "live.webrtc.mute": { ok: true, queryName: "live.webrtc.mute", result: { available: false, attached: false, voice: "sol", phase: "off", muted: false, inputLevel: 0, outputLevel: 0, transcripts: [] } },
  "live.webrtc.release": { ok: true, queryName: "live.webrtc.release", result: { available: false, attached: false, voice: "sol", phase: "off", muted: false, inputLevel: 0, outputLevel: 0, transcripts: [] } },

  "computer.workspace.get": { ok: true, queryName: "computer.workspace.get", result: {
    version: 1, sessionId: SESSION_ID, revision: 0, updatedAt: 0, enabled: false, preludeAvailable: false, backend: "unavailable",
    capabilities: { capture: false, input: false, accessibility: false, globalEscape: false, observationOnly: false },
    permissions: { capture: "unknown", input: "unknown", accessibility: "unknown" }, screen: { locked: false, asleep: false },
    control: { status: "allowed", revision: 0, updatedAt: 0, foreground: "none" }, targets: [], active: [], frames: [], reason: "Computer Use is disabled",
  } },
  "computer.activity.list": { ok: true, queryName: "computer.activity.list", result: { items: [], frames: [], revision: 0 } },
  "computer.frame.get": { ok: true, queryName: "computer.frame.get", result: null },
  "computer.structure.get": { ok: true, queryName: "computer.structure.get", result: { snapshotId: "fixture-structure", sessionId: SESSION_ID, targetId: "display:fixture", capturedAt: 0, nodes: [], truncated: false, coordinateSpace: "unavailable", reason: "Structure observation is unavailable" } },
  "session.compaction.read": { ok: true, queryName: "session.compaction.read", result: { sessionId: SESSION_ID, threshold: null } },
 "evaluations.exportChunk": { ok: true, queryName: "evaluations.exportChunk", result: { data: "", nextOffset: 0, total: 0, mimeType: "text/plain", name: "report.txt" } },
 "evaluations.patch": { ok: true, queryName: "evaluations.patch", result: { text: "", nextOffset: 0, total: 0 } },
 "evaluations.retrySpec": { ok: false, queryName: "evaluations.retrySpec", error: { code: "UNAVAILABLE", message: "No failed evaluation" } },
 "evaluations.context": { ok: true, queryName: "evaluations.context", result: { available: false, models: [] } },
 "conversation.outbox.get": { ok: true, queryName: "conversation.outbox.get", result: [] },
 "conversation.image.stage": { ok: true, queryName: "conversation.image.stage", result: { staged: false } },
 "evaluations.list": { ok: true, queryName: "evaluations.list", result: { records: [], total: 0 } },
 "evaluations.read": { ok: false, queryName: "evaluations.read", error: { code: "UNAVAILABLE", message: "No evaluation" } },
 "evaluations.rows": { ok: true, queryName: "evaluations.rows", result: { rows: [], offset: 0, nextOffset: 0, total: 0 } },
  "context.view.open": { ok: true, queryName: "context.view.open", result: { sessionId: SESSION_ID, snapshotId: "context-fixture", capturedAt: T0, contextWindow: 200000, usedTokens: 10, freeTokens: 199990, bufferTokens: 0, thresholdTokens: null, savedTokens: 0, truncated: false, categories: [] } },
  "context.view.list": { ok: true, queryName: "context.view.list", result: { entries: [], total: 0 } },
  "context.view.entry": { ok: true, queryName: "context.view.entry", result: { entryId: "entry-fixture", text: "", totalChars: 0, truncated: false } },
  "context.view.release": { ok: true, queryName: "context.view.release", result: { released: true } },
  "stats.dashboard": {ok:true,queryName:"stats.dashboard",result:{available:true,url:"http://127.0.0.1:3847/#/overview?range=all"}},
  "artifacts.text.read": { ok: true, queryName: "artifacts.text.read", result: { artifact: { artifactId: "11111111-1111-4111-8111-111111111111", kind: "annotation", name: "notes.json", mimeType: "application/json", bytes: 2, createdAt: "2026-09-25T00:00:00.000Z", sha256: "0".repeat(64) }, text: "{}" } },
  "artifacts.list": { ok: true, queryName: "artifacts.list", result: { artifacts: [], total: 0, totalBytes: 0 } },
  "artifacts.storage.get": { ok: true, queryName: "artifacts.storage.get", result: { locationName: "content", writable: true, total: 0, totalBytes: 0 } },
  "environment.get": { ok: true, queryName: "environment.get", result: ENVIRONMENT },
  "capabilities.get": { ok: true, queryName: "capabilities.get", result: CAPABILITY_MANIFEST },
  "commands.getManifest": {
    ok: true,
    queryName: "commands.getManifest",
    result: OPERATOR_COMMAND_MANIFEST,
  },
  "diagnostics.get": { ok: true, queryName: "diagnostics.get", result: DIAGNOSTICS },
  "history.locate": {
    ok: true, queryName: "history.locate",
    result: [{ workspaceId: WORKSPACE_ID, workspaceName: "Fixture workspace", entry: HISTORY.entries[0]! }],
  },
  "history.list": { ok: true, queryName: "history.list", result: HISTORY },
  "residents.list": { ok: true, queryName: "residents.list", result: RESIDENTS },
  "session.state": { ok: true, queryName: "session.state", result: SNAPSHOT },
  "home.get": { ok: true, queryName: "home.get", result: HOME },
  "models.provider.iconPreview": { ok: true, queryName: "models.provider.iconPreview", result: {} },
  "models.get": {
    ok: true,
    queryName: "models.get",
    result: {
      providers: [],
      presets: [],
      roles: [],
      cycleOrder: [],
      availableModels: [],
      loginProviders: [],
      generatedModelsYml: "providers: {}\n",
      generatedConfigYml: "modelRoles: {}\n",
      runtimeEffectHint: "test",
      loginAvailable: false,
      ompAvailable: false,
      modelRoleStorage: "global",
      projectScopeAvailable: false,
      modelProviderOrder: [],
      fallbackChains: {},
      fallbackRevertPolicy: "cooldown-expiry",
      webSearch: {
        enabled: true,
        order: [],
        exclude: [],
        timeoutSeconds: 60,
        geminiModel: "",
        providers: [],
        advanced: { searxng: { endpoint: "", tokenSet: false, basicUsername: "", passwordSet: false }, exa: { enabled: true, searchDelayMs: 1000 } },
      },
    },
  },
  "models.adaptation.resolve": { ok: true, queryName: "models.adaptation.resolve", result: { catalogVersion: "fixture-v1", status: "none", candidates: [], values: {}, sources: {} } },
  "skills.get": {
    ok: true,
    queryName: "skills.get",
    result: {
      skills: [],
      plugins: [],
      warnings: [],
      generatedAt: T0,
    },
  },
  "mcp.get": {
    ok: true,
    queryName: "mcp.get",
    result: {
      servers: [],
      warnings: [],
      generatedAt: T0,
    },
  },
  "mcp.logs.get": {
    ok: true,
    queryName: "mcp.logs.get",
    result: {
      name: "filesystem",
      lines: [],
      generatedAt: T0,
      emptyReason: "尚无日志，请先测试连接",
    },
  },
  "agents.definitions.get": {
    ok: true,
    queryName: "agents.definitions.get",
    result: {
      agents: [],
      warnings: [],
      builtinToolNames: [],
      roleAliases: [],
      projectScopeAvailable: false,
      generatedAt: T0,
    },
  },
  "projects.list": {
    ok: true,
    queryName: "projects.list",
    result: { workspaces: [] },
  },
  "workspace.fileTree": {
    ok: true,
    queryName: "workspace.fileTree",
    result: { workspaceId: WORKSPACE_ID, nodes: [] },
  },
  "usage.get": {
    ok: true,
    queryName: "usage.get",
    result: {
      generatedAt: T0,
      days: [],
      models: [],
      byModel: [],
      hours: [],
    },
  },
  "conversation.open": {
    ok: true,
    queryName: "conversation.open",
    result: {
      target: { kind: "session", sessionId: SESSION_ID, conversationSessionId: SESSION_ID },
      page: conversationPages.userAssistant,
      live: { status: "complete", watermark: 0, events: [] },
    },
  },
  "session.transcript.read": {
    ok: true,
    queryName: "session.transcript.read",
    result: conversationPages.userAssistant,
  },
  "agent.transcript.read": {
    ok: true,
    queryName: "agent.transcript.read",
    result: {
      agentId: AGENT_ID,
      generation: 1 as Generation,
      cursor: "agent-cursor-0" as OpaqueCursor,
      messages: [
        { id: "agent-m-1", role: "user", ts: 1_754_000_000_000, text: "audit the lockfile" },
        { id: "agent-m-2", role: "assistant", ts: 1_754_000_060_000, text: "scanned 312 dependencies" },
      ],
      eof: true,
    } satisfies AgentTranscriptPage,
  },
  "agent.conversation.read": {
    ok: true,
    queryName: "agent.conversation.read",
    result: conversationPages.userAssistant,
  },
  "session.telemetry.read": {
    ok: true,
    queryName: "session.telemetry.read",
    result: { sessionId: SESSION_ID, source: "live", semantics: "current-live", telemetry: { sessionId: SESSION_ID, capturedAt: "2026-08-16T00:00:00.000Z", tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 }, context: null } },
  },
  "session.transcript.prefetch": { ok: true, queryName: "session.transcript.prefetch", result: { status: "skipped" } },
  "session.transcript.readBlock": {
    ok: true, queryName: "session.transcript.readBlock",
    result: { source: "archive", ref: "archive.fixture", version: "1", text: "hello", part: "text", offset: 0, truncated: false, totalBytes: 5 },
  },
  "session.transcript.readPage": {
    ok: true,
    queryName: "session.transcript.readPage",
    result: {
      sessionId: SESSION_ID,
      transcriptRevision: "fixture-revision-1",
      branchLeafId: conversationPages.userAssistant.branchLeafId,
      items: conversationPages.userAssistant.items,
      headCursor: conversationPages.userAssistant.headCursor,
      hasMoreBefore: false,
    } satisfies ConversationTranscriptReadPage,
  },
  "session.agents.list": {
    ok: true,
    queryName: "session.agents.list",
    result: {
      sessionId: SESSION_ID,
      agents: [
        {
          agentId: AGENT_ID,
          generation: 1 as Generation,
          kind: "sub",
          displayName: "WorkerEcho",
          status: "parked",
          updatedAt: "2026-08-19T00:00:00.000Z",
          hasLiveSession: false,
          hasTranscript: true,
          unreadCount: 0,
          activeJobIds: [],
        },
      ],
    },
  },
  "git.toolchain.get": {
    ok: true,
    queryName: "git.toolchain.get",
    result: { git: { available: true, version: "git version fixture" }, githubCli: { available: true, version: "gh version fixture" } },
  },
  "git.repository.head": { ok: true, queryName: "git.repository.head", result: { workspaceId: WORKSPACE_ID, isRepository: true, detached: false, branch: "main" } },
  "git.repository.changesSummary": { ok: true, queryName: "git.repository.changesSummary", result: { workspaceId: WORKSPACE_ID, insertions: 0, deletions: 0 } },
  "git.repository.summary": { ok: true, queryName: "git.repository.summary", result: { workspaceId: WORKSPACE_ID, isRepository: true, branch: "main", detached: false, ahead: 0, behind: 0, changedFiles: 0, sampledAt: "2026-11-10T00:00:00.000Z" } },
  "git.repository.get": {
    ok: true,
    queryName: "git.repository.get",
    result: {
      workspaceId: WORKSPACE_ID,
      isRepository: true,
      repositoryId: GIT_REPOSITORY_ID,
      worktreeId: GIT_WORKTREE_ID,
      branch: "main",
      headOid: UPSTREAM_COMMIT,
      detached: false,
      unborn: false,
      upstream: "origin/main",
      ahead: 0,
      behind: 0,
      stashCount: 0,
      changes: [],
      insertions: 0,
      deletions: 0,
      revision: "git-revision-1",
    },
  },
  "git.diff.get": {
    ok: true,
    queryName: "git.diff.get",
    result: { workspaceId: WORKSPACE_ID, path: "src/index.ts", target: "working", patch: "", binary: false, truncated: false, revision: "diff-revision-1" },
  },
  "git.branches.list": {
    ok: true,
    queryName: "git.branches.list",
    result: { workspaceId: WORKSPACE_ID, branches: [{ name: "main", remote: false, current: true, headOid: UPSTREAM_COMMIT, upstream: "origin/main", ahead: 0, behind: 0, checkedOutWorktreeId: GIT_WORKTREE_ID }] },
  },
  "git.worktrees.list": {
    ok: true,
    queryName: "git.worktrees.list",
    result: { workspaceId: WORKSPACE_ID, rootConfigured: false, worktrees: [{ worktreeId: GIT_WORKTREE_ID, name: "fixture", branch: "main", headOid: UPSTREAM_COMMIT, current: true, detached: false, bare: false, locked: false, prunable: false, workspaceId: WORKSPACE_ID }] },
  },
  "git.remotes.list": {
    ok: true,
    queryName: "git.remotes.list",
    result: { workspaceId: WORKSPACE_ID, remotes: [{ name: "origin", fetchUrl: "https://github.com/example/fixture.git", pushUrl: "https://github.com/example/fixture.git", host: "github.com", repository: "example/fixture" }] },
  },
  "git.log.list": {
    ok: true,
    queryName: "git.log.list",
    result: {
      workspaceId: WORKSPACE_ID,
      commits: [{
        oid: UPSTREAM_COMMIT,
        parents: [],
        subject: "Fixture commit",
        authorName: "fixture",
        authorDate: "2026-01-01T00:00:00Z",
        refs: [{ name: "main", kind: "local", current: true }],
        relation: "head",
      }],
      truncated: false,
      headOid: UPSTREAM_COMMIT,
      upstream: "origin/main",
      mergeBaseOid: UPSTREAM_COMMIT,
      ahead: 0,
      behind: 0,
    },
  },
  "git.commit.changes": {
    ok: true,
    queryName: "git.commit.changes",
    result: { workspaceId: WORKSPACE_ID, oid: UPSTREAM_COMMIT, subject: "Fixture commit", files: [{ path: "src/index.ts", status: "modified" }] },
  },
  "git.commit.diff": {
    ok: true,
    queryName: "git.commit.diff",
    result: { workspaceId: WORKSPACE_ID, oid: UPSTREAM_COMMIT, path: "src/index.ts", patch: "", binary: false, truncated: false },
  },
  "github.repositories.list": { ok: true, queryName: "github.repositories.list", result: { workspaceId: WORKSPACE_ID, repositories: [] } },
  "gitlab.repositories.list": { ok: true, queryName: "gitlab.repositories.list", result: { workspaceId: WORKSPACE_ID, repositories: [{ remote: "gitlab", host: "gitlab.example.com", ownerRepo: "group/subgroup/project", url: "https://gitlab.example.com/group/subgroup/project" }] } },
  "gitlab.auth.get": { ok: true, queryName: "gitlab.auth.get", result: { host: "gitlab.example.com", available: true, authenticated: true } },
  "gitlab.items.list": { ok: true, queryName: "gitlab.items.list", result: { repository: { remote: "gitlab", host: "gitlab.example.com", ownerRepo: "group/subgroup/project", url: "https://gitlab.example.com/group/subgroup/project" }, items: [], totalCount: 0 } },
  "gitlab.items.get": { ok: true, queryName: "gitlab.items.get", result: { repository: { remote: "gitlab", host: "gitlab.example.com", ownerRepo: "group/subgroup/project", url: "https://gitlab.example.com/group/subgroup/project" }, item: { kind: "pr", number: 1, title: "Fixture MR", body: "", url: "https://gitlab.example.com/group/subgroup/project/-/merge_requests/1", state: "open", author: "fixture", updatedAt: "2026-11-01T00:00:00Z", labels: [], commentCount: 0 }, checks: [] } },
  "gitlab.discussion.list": { ok: true, queryName: "gitlab.discussion.list", result: { comments: [] } },
  "gitlab.mr.files": { ok: true, queryName: "gitlab.mr.files", result: { files: [], headOid: "abc" } },
  "gitlab.mr.diff": { ok: true, queryName: "gitlab.mr.diff", result: { path: "src/index.ts", patch: "", headOid: "abc" } },
  "gitlab.pipelines.list": { ok: true, queryName: "gitlab.pipelines.list", result: { pipelines: [] } },
  "gitlab.pipeline.get": { ok: true, queryName: "gitlab.pipeline.get", result: { pipeline: { id: 1, ref: "main", status: "success", sha: "abc", updatedAt: "2026-11-01T00:00:00Z", url: "https://gitlab.example.com/group/subgroup/project/-/pipelines/1" }, checks: [] } },
  "github.items.list": { ok: true, queryName: "github.items.list", result: { repository: { remote: "origin", host: "github.com", ownerRepo: "acme/repo", url: "https://github.com/acme/repo" }, items: [], totalCount: 0 } },
  "github.items.get": { ok: true, queryName: "github.items.get", result: { repository: { remote: "origin", host: "github.com", ownerRepo: "acme/repo", url: "https://github.com/acme/repo" }, item: { kind: "issue", number: 1, title: "Example", body: "", url: "https://github.com/acme/repo/issues/1", state: "open", author: "fixture", updatedAt: "2026-11-01T00:00:00Z", labels: [], commentCount: 0 }, checks: [] } },
  "github.discussion.list": { ok: true, queryName: "github.discussion.list", result: { comments: [] } },
  "github.pr.files": { ok: true, queryName: "github.pr.files", result: { files: [], headOid: "abc" } },
  "github.pr.diff": { ok: true, queryName: "github.pr.diff", result: { path: "src/index.ts", patch: "", headOid: "abc" } },
  "github.auth.get": {
    ok: true,
    queryName: "github.auth.get",
    result: { available: true, authenticated: true, host: "github.com", account: "fixture", gitProtocol: "https" },
  },
  "github.pr.list": {
    ok: true,
    queryName: "github.pr.list",
    result: { workspaceId: WORKSPACE_ID, pullRequests: [] },
  },
  "github.pr.get": {
    ok: true,
    queryName: "github.pr.get",
    result: { workspaceId: WORKSPACE_ID, pullRequest: { number: 1, title: "Fixture PR", state: "open", draft: false, headBranch: "feature", baseBranch: "main", headOid: UPSTREAM_COMMIT, url: "https://github.com/example/fixture/pull/1" }, checks: [] },
  },
  "github.pr.checks": {
    ok: true,
    queryName: "github.pr.checks",
    result: { workspaceId: WORKSPACE_ID, pullRequestNumber: 1, checks: [], overall: "neutral" },
  },
  "secrets.detectPaste": { ok: false, queryName: "secrets.detectPaste", error: { code: "CAPABILITY_UNAVAILABLE", message: "No Runtime for this contract fixture" } },
  "secrets.register": { ok: false, queryName: "secrets.register", error: { code: "CAPABILITY_UNAVAILABLE", message: "No Runtime for this contract fixture" } },
  "secrets.listMeta": { ok: false, queryName: "secrets.listMeta", error: { code: "CAPABILITY_UNAVAILABLE", message: "No Runtime for this contract fixture" } },
  "secrets.remove": { ok: false, queryName: "secrets.remove", error: { code: "CAPABILITY_UNAVAILABLE", message: "No Runtime for this contract fixture" } },
  "secrets.activate": { ok: false, queryName: "secrets.activate", error: { code: "CAPABILITY_UNAVAILABLE", message: "No Runtime for this contract fixture" } },
  "history.directoryIndex": {
    ok: true,
    queryName: "history.directoryIndex",
    result: {
      workspaceId: WORKSPACE_ID,
      authorityId: AUTHORITY_ID,
      authorityEpoch: AUTHORITY_EPOCH,
      workspaceRevision: 1,
      detailsRevision: 1,
      entries: [
        {
          historyId: HISTORY_ID,
          threadId: THREAD_ID,
          sessionId: SESSION_ID,
          title: "Fixture conversation",
          status: "active",
          pinned: false,
          startedAt: T0,
          lastActiveAt: T_ACCEPTED,
          localBranchCount: 0,
        },
      ],
      extraEntries: [],
      totalSessions: 1,
    },
  },
  "history.directoryDetails": {
    ok: true,
    queryName: "history.directoryDetails",
    result: {
      workspaceId: WORKSPACE_ID,
      detailsRevision: 1,
      rows: [{ sessionId: SESSION_ID, branches: [] }],
    },
  },
} satisfies { readonly [K in QueryName]: ClientQueryResponse<K> };

const COMMAND_RUNTIME_INSTALL: ClientCommandRequest<"runtime.install"> = {
  commandName: "runtime.install",
  input: { channel: "stable" },
  idempotencyKey: IDEM_KEY_1,
  requestId: COMMAND_REQUEST_ID,
};

const COMMAND_SESSION_RESUME: ClientCommandRequest<"session.resume"> = {
  commandName: "session.resume",
  input: { threadId: THREAD_ID },
  idempotencyKey: IDEM_KEY_2,
  requestId: COMMAND_REQUEST_ID_2,
};

const COMMAND_REQUESTS: ReadonlyArray<ClientCommandRequest> = [
  COMMAND_RUNTIME_INSTALL,
  COMMAND_SESSION_RESUME,
  {
    commandName: "workspace.move",
    requestId: "cmd-workspace-move" as CommandRequestId,
    idempotencyKey: "idem-workspace-move" as IdempotencyKey,
    input: { workspaceId: WORKSPACE_ID, destination: "/workspace/renamed" },
  },
  {
    commandName: "agent.command.invoke",
    requestId: "cmd-agent-invoke" as CommandRequestId,
    idempotencyKey: "idem-agent-invoke" as IdempotencyKey,
    input: { agentId: AGENT_ID, expectedGeneration: 1, command: "session", args: "info" },
  },
  {
    commandName: "agent.view.focus",
    requestId: "cmd-agent-focus" as CommandRequestId,
    idempotencyKey: "idem-agent-focus" as IdempotencyKey,
    input: { agentId: AGENT_ID },
  },
];

/**
 * Accepted acknowledgements the fixture returns. The host echoes the
 * client-generated requestId back unchanged, so each accepted envelope
 * carries exactly the requestId its request carried — the adapter must
 * never rewrite or re-derive it.
 */
const COMMAND_ACCEPTED: ReadonlyArray<ClientCommandAccepted> = COMMAND_REQUESTS.map(request => ({
  commandName: request.commandName,
  requestId: request.requestId,
  status: "accepted",
  acceptedAt: T_ACCEPTED,
}));

const SNAPSHOT_EVENT: ClientEvent = {
  authorityEpoch: AUTHORITY_EPOCH,
  runtimeEpoch: RUNTIME_EPOCH,
  stateVersion: 42 as StateVersion,
  cursor: "c-42" as EventCursor,
  occurredAt: "2026-08-12T00:00:01.000Z",
  kind: "snapshot",
  snapshot: { ...SNAPSHOT, stateVersion: 42 as StateVersion },
};

const ACCEPTED_EVENT: ClientEvent = {
  authorityEpoch: AUTHORITY_EPOCH,
  runtimeEpoch: RUNTIME_EPOCH,
  stateVersion: 42 as StateVersion,
  cursor: "c-43" as EventCursor,
  occurredAt: "2026-08-12T00:00:02.000Z",
  kind: "command.accepted",
  accepted: {
    commandName: "runtime.install",
    requestId: COMMAND_REQUEST_ID,
    status: "accepted",
    acceptedAt: "2026-08-12T00:00:02.000Z",
  },
};

const RECEIPT_EVENT: ClientEvent = {
  authorityEpoch: AUTHORITY_EPOCH,
  runtimeEpoch: RUNTIME_EPOCH,
  stateVersion: 43 as StateVersion,
  cursor: "c-44" as EventCursor,
  occurredAt: "2026-08-12T00:00:03.000Z",
  kind: "command.receipt",
  receipt: {
    requestId: COMMAND_REQUEST_ID,
    commandName: "runtime.install",
    status: "completed",
    result: INSTALLER,
    observedAt: "2026-08-12T00:00:04.000Z",
  },
};

/** Authority-level event, deliberately not tied to any runtime. */
const DIAGNOSTICS_EVENT: ClientEvent = {
  authorityEpoch: AUTHORITY_EPOCH,
  stateVersion: 43 as StateVersion,
  cursor: "c-45" as EventCursor,
  occurredAt: "2026-08-12T00:00:05.000Z",
  kind: "diagnostics.changed",
};

const RESIDENTS_EVENT: ClientEvent = {
  authorityEpoch: AUTHORITY_EPOCH,
  stateVersion: 43 as StateVersion,
  cursor: "c-46" as EventCursor,
  occurredAt: "2026-08-12T00:00:06.000Z",
  kind: "residents.changed",
  residents: RESIDENTS,
};

const CONVERSATION_EVENT: ClientEvent = conversationChangedEvent(conversationLiveSequence[0]!, 12);

const EVENTS: ReadonlyArray<ClientEvent> = [
  SNAPSHOT_EVENT,
  ACCEPTED_EVENT,
  RECEIPT_EVENT,
  DIAGNOSTICS_EVENT,
  RESIDENTS_EVENT,
  CONVERSATION_EVENT,
];

/** Immutable base fixture data; every fixture instance deep-clones it. */
export interface ContractFixtureData {
  readonly bootstrap: ClientBootstrap;
  readonly queryInputs: { readonly [K in QueryName]: QueryInput<K> };
  readonly queryResponses: { readonly [K in QueryName]: ClientQueryResponse<K> };
  readonly commandRequests: ReadonlyArray<ClientCommandRequest>;
  readonly commandAccepted: ReadonlyArray<ClientCommandAccepted>;
  /** Timestamp the fake host stamps on every accepted acknowledgement. */
  readonly commandAcceptedAt: string;
  readonly events: ReadonlyArray<ClientEvent>;
  readonly threadId: ThreadId;
  readonly commandRequestId: CommandRequestId;
  readonly idempotencyKey: IdempotencyKey;
}

export const contractFixtures: ContractFixtureData = {
  bootstrap: BOOTSTRAP,
  queryInputs: QUERY_INPUTS,
  queryResponses: QUERY_RESPONSES,
  commandRequests: COMMAND_REQUESTS,
  commandAccepted: COMMAND_ACCEPTED,
  commandAcceptedAt: T_ACCEPTED,
  events: EVENTS,
  threadId: THREAD_ID,
  commandRequestId: COMMAND_REQUEST_ID,
  idempotencyKey: IDEM_KEY_1,
};

/**
 * Fake host implementing every adapter-facing method plus the test hooks.
 *
 * Fail-closed rules (owned by the host, observed through the adapter):
 * - unknown/malformed queryName -> `ok: false` INVALID_ARGUMENT envelope;
 * - unknown/malformed commandName -> rejection with code INVALID_ARGUMENT;
 * - every operation after close -> rejection with code UNAVAILABLE;
 * - subscribe after close -> synchronous throw with code UNAVAILABLE.
 */

/**
 * One-shot malformed-response injection (see the override hooks). The
 * `active: true` variant carries the raw override value, which may
 * legitimately be `null`; consuming a hook resets the pair to the
 * inactive sentinel so the override applies exactly once.
 */
type OneShotOverride =
  | { readonly active: false }
  | { readonly active: true; readonly value: unknown };

class ContractFixture implements ContractFixtureApi {
  readonly calls: FixtureCalls = {
    bootstrapCalls: 0,
    queryCalls: 0,
    commandCalls: 0,
    subscribeCalls: 0,
    closeCalls: 0,
    lastQueryRequest: undefined,
    lastCommandRequest: undefined,
    subscriptions: [],
  };

  private readonly data: ContractFixtureData;
  private readonly commandNames: Readonly<Record<string, boolean>>;
  private closed = false;
  /** One-shot malformed-response injections (see the override hooks). */
  private bootstrapOverride: OneShotOverride = { active: false };
  private queryOverride: OneShotOverride = { active: false };
  private commandOverride: OneShotOverride = { active: false };

  constructor(base: ContractFixtureData) {
    this.data = structuredClone(base);
    this.commandNames = this.data.commandRequests.reduce<Record<string, boolean>>(
      (names, request) => {
        names[request.commandName] = true;
        return names;
      },
      {},
    );
  }

  async bootstrap(): Promise<ClientBootstrap> {
    this.throwIfClosed();
    this.calls.bootstrapCalls += 1;
    const override = this.bootstrapOverride;
    this.bootstrapOverride = { active: false };
    if (override.active) {
      return override.value as ClientBootstrap;
    }
    return this.data.bootstrap;
  }

  async query<TName extends QueryName>(
    request: ClientQueryRequest<TName>,
  ): Promise<ClientQueryResponse<TName>> {
    this.throwIfClosed();
    this.calls.queryCalls += 1;
    this.calls.lastQueryRequest = request;
    const override = this.queryOverride;
    this.queryOverride = { active: false };
    if (override.active) {
      return override.value as ClientQueryResponse<TName>;
    }
    // The compile-time type guarantees `queryName`, but callers may still
    // hand us malformed values at runtime; validate before use.
    const rawName: unknown = request.queryName;
    if (typeof rawName !== "string") {
      return {
        ok: false,
        queryName: rawName as TName,
        error: {
          code: "INVALID_ARGUMENT",
          message: `Unknown queryName: ${String(rawName)}`,
        },
      };
    }
    const name: string = rawName;
    if (!Object.hasOwn(this.data.queryResponses, name)) {
      return {
        ok: false,
        queryName: name as TName,
        error: {
          code: "INVALID_ARGUMENT",
          message: `Unknown queryName: ${String(rawName)}`,
        },
      };
    }
    return this.data.queryResponses[name as TName];
  }

  async command<TName extends CommandName>(
    request: ClientCommandRequest<TName>,
  ): Promise<ClientCommandAccepted<TName>> {
    this.throwIfClosed();
    this.calls.commandCalls += 1;
    this.calls.lastCommandRequest = request;
    const override = this.commandOverride;
    this.commandOverride = { active: false };
    if (override.active) {
      return override.value as ClientCommandAccepted<TName>;
    }
    // The compile-time type guarantees `commandName`, but callers may still
    // hand us malformed values at runtime; validate before use.
    const rawName: unknown = request.commandName;
    if (typeof rawName !== "string") {
      throw Object.assign(new Error(`Unknown commandName: ${String(rawName)}`), {
        code: "INVALID_ARGUMENT",
      });
    }
    const name: string = rawName;
    if (this.commandNames[name] !== true) {
      throw Object.assign(new Error(`Unknown commandName: ${String(rawName)}`), {
        code: "INVALID_ARGUMENT",
      });
    }
    // The host echoes the client-generated requestId unchanged; it never
    // derives or rewrites it. Only reachable for known command names
    // (validated above), so malformed envelopes still fail closed.
    return {
      commandName: name as TName,
      requestId: request.requestId,
      status: "accepted",
      acceptedAt: this.data.commandAcceptedAt,
    };
  }

  subscribe(scope: SubscriptionScope, listener: (event: ClientEvent) => void): Unsubscribe {
    this.throwIfClosed();
    this.calls.subscribeCalls += 1;
    const subscription: FixtureSubscription = {
      scope,
      listener,
      unsubscribed: false,
    };
    this.calls.subscriptions.push(subscription);
    return () => {
      subscription.unsubscribed = true;
    };
  }

  async close(): Promise<void> {
    this.calls.closeCalls += 1;
    this.closed = true;
    for (const subscription of this.calls.subscriptions) {
      subscription.unsubscribed = true;
    }
  }

  emit(event: ClientEvent): void {
    for (const subscription of this.calls.subscriptions) {
      if (!subscription.unsubscribed && eventMatchesScope(event, subscription.scope)) {
        subscription.listener(event);
      }
    }
  }

  overrideBootstrap(result: unknown): void {
    this.bootstrapOverride = { active: true, value: result };
  }

  overrideQueryResponse(response: unknown): void {
    this.queryOverride = { active: true, value: response };
  }

  overrideCommandResponse(response: unknown): void {
    this.commandOverride = { active: true, value: response };
  }

  private throwIfClosed(): void {
    if (this.closed) {
      throw Object.assign(new Error("transport is closed"), { code: "UNAVAILABLE" });
    }
  }
}

/** Creates a fresh fake host with its own copy of the fixture data. */
export function createContractFixtureApi(): ContractFixtureApi {
  return new ContractFixture(contractFixtures);
}
