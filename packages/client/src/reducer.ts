/**
 * Pure client state and reducer (FRONTEND_INTEGRATION.md §8.3, §11).
 *
 * State is split into four top-level areas:
 *   - connection: authority/runtime identity, epochs, state version, event
 *     cursor, resync flag (rebuilt from bootstrap and events);
 *   - entities: the authoritative operator snapshot (rebuilt from bootstrap
 *     and snapshot events);
 *   - commands: the local_pending -> accepted -> interaction_required ->
 *     terminal lifecycle, keyed by requestId;
 *   - ui: Renderer-owned; the reducer never reads or writes it.
 *
 * §8.3 invariants implemented here:
 *   1. bootstrap establishes authority/runtime epoch, stateVersion, cursor
 *      and the initial snapshot; an unavailable bootstrap (Runtime without
 *      a snapshot) still establishes authority, surface and manifests but
 *      keeps stateVersion/cursor null and entities.snapshot null until a
 *      snapshot event arrives;
 *   2. duplicate cursors are idempotent (the reducer returns the same state
 *      reference when nothing changed);
 *   3. stale authority/runtime epochs are ignored;
 *   4. cursor gaps force `resync_required`; the gapped event's payload is
 *      dropped and the cursor does not advance;
 *   5. while resync is required, sensitive mutations
 *      (runtime.install / session.drop / interaction.respond) reduce to a
 *      failed entry with RESYNC_REQUIRED;
 *   6. snapshot events clear resync only on matching authority; version
 *      monotonicity is scoped to one Runtime identity and epoch (either may
 *      restart from a smaller version);

 *   7. command accepted/interaction/terminal transitions never regress or
 *      duplicate; terminal states are final;
 *   8. runtime epoch changes (or runtime loss) mark in-flight commands
 *      outcome_unknown, which is terminal and never retried automatically.
 */

import type {
  AuthorityEpoch,
  AuthorityId,
  BtwSnapshot,
  ClientBootstrap,
  ClientCommandAccepted,
  ClientError,
  ClientEvent,
  ClientEventBase,
  ClientInteraction,
  ClientSelection,
  CommandName,
  CommandRequestId,
  CommandState,
  EventCursor,
  IdempotencyKey,
  InteractionId,
  RuntimeConnection,
  RuntimeEpoch,
  ResidentsReadModel,
  StateVersion,
  SurfaceCapabilities,
} from "@omp-studio/client-contract";
import type { CapabilityManifest, OperatorStateSnapshot, TanSessionView } from "@omp-studio/studio-protocol";

/** Renderer-owned area; the client reducer never reads or writes it. */
export type ClientUiState = Readonly<Record<string, unknown>>;

export interface ClientConnectionState {
  readonly phase: "initial" | "bootstrapped" | "closed";
  readonly authorityId: AuthorityId | null;
  readonly authorityEpoch: AuthorityEpoch | null;
  readonly runtime: RuntimeConnection | null;
  /** Runtime epoch tracked independently of the display connection. */
  readonly runtimeEpoch: RuntimeEpoch | null;
  readonly stateVersion: StateVersion | null;
  readonly cursor: EventCursor | null;
  readonly resyncRequired: boolean;
  readonly resyncReason: string | null;
  readonly surface: SurfaceCapabilities | null;
  readonly capabilityManifest: CapabilityManifest | null;
  readonly commandManifestHash: string | null;
  readonly selected: ClientSelection | null;
  readonly contractVersion: number | null;
}

export interface ClientEntitiesState {
  readonly snapshot: OperatorStateSnapshot | null;
  readonly telemetry: OperatorStateSnapshot["telemetry"] | null;
  /** Authority-level broker overview; survives Runtime epoch changes. */
  readonly residents: ResidentsReadModel | null;
  /**
   * Latest BTW side-channel snapshot. Sits beside `telemetry` rather than
   * inside `conversation` because a BTW turn is ephemeral: it never enters the
   * transcript and has no conversation item to attach to. Cleared whenever the
   * Runtime identity or the snapshot baseline is invalidated.
   */
  readonly btw: BtwSnapshot | null;
  readonly tans: Readonly<Record<string, TanSessionView>>;
}

/**
 * Session-level interaction area. At most one pending interaction exists
 * (`interaction.required` always writes it; `interaction.resolved` clears
 * only the matching interactionId + leaseGeneration). A later snapshot that
 * still carries the same GUI prompt must keep this card — clearing it would
 * unmount the Renderer between every `state.changed`. Renderer reads the
 * pending card from here — never by scanning commands.
 */
export interface ExternalApprovalResolutionNotice {
  readonly by: "extension";
  readonly toolCallId: string;
  readonly parentToolCallId?: string;
  readonly toolName?: string;
  readonly approved?: boolean;
  readonly interactionId?: InteractionId;
  readonly leaseGeneration?: number;
}

export interface ClientInteractionState {
  readonly pending: ClientInteraction | null;
  readonly externalResolution?: ExternalApprovalResolutionNotice | null;
}

export interface ClientState {
  readonly connection: ClientConnectionState;
  readonly entities: ClientEntitiesState;
  readonly interaction: ClientInteractionState;
  readonly commands: Readonly<Record<CommandRequestId, CommandState>>;
  readonly ui: ClientUiState;
}

export type ClientAction =
  | {
      readonly type: "bootstrap.set";
      readonly bootstrap: ClientBootstrap;
      /** Client-side observation time for outcome_unknown re-bootstrap marks. */
      readonly occurredAt: string;
    }
  | { readonly type: "event"; readonly event: ClientEvent }
  | {
      readonly type: "command.issue";
      readonly requestId: CommandRequestId;
      readonly commandName: CommandName;
      readonly idempotencyKey: IdempotencyKey;
      readonly issuedAt: string;
    }
  | {
      readonly type: "command.transportFailed";
      readonly requestId: CommandRequestId;
      readonly error: ClientError;
      readonly occurredAt: string;
    }
  | { readonly type: "transport.lost"; readonly reason: string; readonly occurredAt: string }
  | { readonly type: "close" };

const EMPTY_UI: ClientUiState = Object.freeze({});

export function createInitialClientState(ui: ClientUiState = EMPTY_UI): ClientState {
  return {
    connection: {
      phase: "initial",
      authorityId: null,
      authorityEpoch: null,
      runtime: null,
      runtimeEpoch: null,
      stateVersion: null,
      cursor: null,
      resyncRequired: false,
      resyncReason: null,
      surface: null,
      capabilityManifest: null,
      commandManifestHash: null,
      selected: null,
      contractVersion: null,
    },
    entities: { snapshot: null, telemetry: null, btw: null, tans: {}, residents: null },
    interaction: { pending: null },
    commands: {},
    ui,
  };
}

/**
 * Mutations with external side effects; blocked while resync is required.
 *
 * The map is exhaustive over `CommandName` so a new command cannot silently
 * default to "safe"; the few commands that must stay usable during resync are
 * listed explicitly as `false`.
 */
const SENSITIVE_COMMANDS: Readonly<Record<CommandName, boolean>> = {
  "richText.submit": true,
  "session.schedule.list": false,
  "session.schedule.add": true,
  "session.schedule.cancel": true,
  "session.schedule.cancelAll": true,
  "session.sampling.get": false,
  "session.sampling.set": true,
  "session.accounts.oauth.list": false,
  "session.accounts.pin": true,
  "session.accounts.unpin": true,
  "skills.managed.list": false,
  "skills.managed.provenance": false,
  "skills.managed.delete": true,
  "agent.command.invoke": true,
  "agent.view.focus": false,
  "mcp.runtime.list": false,
  "mcp.runtime.describe": false,
  "mcp.runtime.mount": true,
  "mcp.runtime.unmount": true,
  "mcp.runtime.restart": true,
  "settings.registry.read": false,
  "settings.value.set": true,
  "settings.override.clear": true,
  "commit.draft.select": true,
  "commit.draft.execute": true,
  "history.prompts.delete": true,
  "benchmarks.accounts.read": false,
  "models.available.refresh": true,
  "models.auth.unpause": true,
  "canvas.project.create": true,
  "canvas.project.rename": true,
  "canvas.project.save": false,
  "canvas.project.ensureSession": true,
  "canvas.project.start": true,
  "canvas.project.releaseRun": true,
  "canvas.project.delete": true,
 "timeTravel.settings.set": true, "timeTravel.restore": true, "timeTravel.cleanup": true,
 "extensions.links.activate": true, "browser.webmcp.invoke": true,
 "browser.native.open": true, "browser.native.close": true,
 "models.systemTemplates.binding.set": true, "models.systemTemplates.file.write": true,
 "models.auth.login": true, "models.auth.cancel": false,
 "models.auth.key.set": true, "models.auth.key.remove": true,
 "models.provider.roster.refresh": false, "models.accounts.resetPolicy.set": true,
 "session.compaction.enqueue": true, "session.compaction.cancel": false, "session.compaction.status": false,
 "session.history.rename": true, "session.history.pin": true, "session.lease.inspect": false,
 "btw.inject": true, "agent.spawn.options": false,
 "evaluations.openWorkspace": false,
 "evaluations.prepare": false, "evaluations.start": true, "evaluations.control": true, "evaluations.export": false, "evaluations.respond": true,
 "evaluation.runtime.plan": false, "evaluation.runtime.start": true, "evaluation.runtime.read": false, "evaluation.runtime.rows": false, "evaluation.runtime.control": true, "evaluation.runtime.report": false, "evaluation.runtime.patch": false,
 "mode.plan.review.details": false,
 "mode.plan.review.resolve": true,
  "mode.plan.review.save": true,
 "browser.relayHost.install": true,
 "browser.relayHost.sync": true,
 "browser.relayHost.update": true,
 "browser.relayHost.repair": true,
 "browser.relayHost.uninstall": true,
 "mcp.auth.status": false,
 "mcp.auth.stepUp": true,
 "todo.backends.get": false,
 "todo.backend.set": true,
 "todo.backend.sync": true,
 "worktrees.session.hookStatus": false,
 "services.leftovers.list": false,
 "services.leftovers.adopt": true,
 "services.leftovers.terminate": true,
 "agent.model.set": true,
 "agent.effort.set": true,
 "worktrees.session.list": false,
 "worktrees.session.resume.list": false,
 "worktrees.session.resume.prepare": false,
 "worktrees.session.startPolicy": false,
 "worktrees.session.create": true,
 "worktrees.session.create.status": false,
 "worktrees.session.create.cancel": false,
 "worktrees.session.continueHere": true,
 "worktrees.session.open": true,
 "worktrees.session.remove.prepare": false,
 "worktrees.session.remove.apply": true,
 "maintenance.compression.scan": false,
 "maintenance.compression.apply": true,
 "maintenance.compression.status": false,
 "session.portability.pack": true,
 "session.portability.anonymize": true,
 "session.portability.prepare": true,
 "session.portability.import": true,
 "session.portability.cancel": false,
 "session.portability.moved": true,
 "session.portability.status": false,
 "preferences.features.get": false,
 "preferences.features.set": true,
 "preferences.features.clearOverride": true,
 "accounts.pool.options": false,
 "accounts.pool.get": false,
 "accounts.pool.set": true,
 "models.compaction.preview": false,
 "models.compaction.set": true,
 "session.compaction.get": false,
 "session.compaction.set": true,
 "session.titles.inspect":false,
 "agent.model.inspect":false,
"prediction.status": false,
"prediction.configure": true,
"prediction.clearOverride": true,
"prediction.download.cancel": false,
"prediction.prepare": true,
"prediction.release": false,
"maintenance.gc.preview": false,
"maintenance.gc.apply": true,
"maintenance.gc.status": false,
"maintenance.session.export": true,
"maintenance.export.status": false,
"maintenance.connection.check": false,
"archive.sessions.list": false,
"archive.recaps.list": false,
"archive.prompts.search": false,
"archive.session.inspect": false,
 "diagnostics.debug.status": false,
 "diagnostics.debug.capture": true,
 "accounts.status.details":false,
 "runtime.models.describe":false,
 "session.restore.inspect":false,
 "session.queue.get":false,
 "session.queue.entry.remove":true,
 "session.queue.promote":true,
 "session.queue.edit":true,
 "session.queue.restore":true,
 "preferences.native.get":false,
 "preferences.native.set":true,
 "preferences.native.clearOverride":true,
  "ratchet.list": false,
  "ratchet.read": false,
  "ratchet.create": true,
  "ratchet.approve": true,
  "ratchet.start": true,
  "ratchet.stop": false,
  "prediction.control":true,
  "session.queue.list": false,
  "agent.btw.read": false,
  "disassembler.status": false,
  "disassembler.metadata.read": false,
  "resource.read": false,
  "disassembler.query": false,
  "disassembler.edit.prepare": false,
  "disassembler.edit.apply": true,
  "disassembler.cancel": true,
  "agent.btw.ask": true,
  "agent.btw.abort": true,
  "session.queue.ack": true,
  "session.queue.remove": true,
  "session.queue.steer": true,
  "session.queue.takeback": true,
  "session.tier.get": false,
  "session.tier.set": true,
  "session.skills.list": false,
  "skillshare.status": false,
  "skillshare.home": false,
  "skillshare.search": false,
  "skillshare.package": false,
  "skillshare.installed": false,
  "skillshare.tokens": false,
  "skillshare.prepare": true,
  "skillshare.execute": true,
  "skillshare.action": false,
  "skillshare.discard": true,
  "live.audio.prepare": true,
  "live.audio.start": true,
  "live.audio.status": false,
  "live.audio.mute": true,
  "live.audio.release": true,
  "media.models": false,
  "media.list": false,
  "media.read": false,
  "media.start": true,
  "media.startOnce": true,
  "media.cancel": true,
  "media.resume": true,
  "media.close": true,
  "benchmarks.list": false,
  "computer.observe.open": false,
  "computer.observe.close": false,
  "computer.frame.capture": false,
  "computer.control.stop": false,
  "computer.control.continue": true,
  "computer.status": false,
  "computer.configure": true,
  "computer.capture": false,
  "computer.stop": true,
  "computer.observe.release": false,
  "browser.tabs.get": false,
  "browser.observe.prepare": false,
  "browser.managed.prepare": false,
  "disassembler.configure": true,
  "disassembler.open": true,
  "disassembler.save": true,
  "disassembler.close": true,
  "disassembler.run": true,
  "maintenance.compression.auto.status": false,
  "advisors.config.get": false,
  "advisors.config.save": true,
  "resource.local.list": false,
  "resource.local.open": false,
  "resource.local.save": true,
  "resource.local.ensureDir": true,
  "dictation.inspect": false,
  "dictation.open": false,
  "dictation.status": false,
  "dictation.prepare": false,
  "dictation.start": false,
  "dictation.stop": false,
  "dictation.cancel": false,
  "session.budget.get": false,
  "session.budget.set": true,
  "session.budget.clearOverride": true,
  "session.speed.get": false,
  "session.speed.set": true,
  "session.warming.get": false,
  "session.warming.set": true,
  "models.presets.list": false,
  "models.presets.save": true,
  "models.presets.apply": true,
  "models.presets.delete": true,
  "benchmarks.read": false,
  "benchmarks.start": true,
  "benchmarks.cancel": true,
  "benchmarks.close": true,
  "templates.list": false,
  "templates.get": false,
  "templates.prepare": false,
  "mcp.runtime.status": false,
  "judgments.list": false,
  "judgments.create": true,
  "judgments.read": false,
  "judgments.cancel": true,
  "judgments.close": true,
  "judgments.retry": true,
  "approvals.forget": true,
  "jobs.inspect": false,
  "jobs.input": true,
  "mcp.auth.reauth": true,
  "mcp.auth.unauth": true,
  "mcp.auth.reconnect": true,
  "artifacts.delete": true,
  "artifacts.saveText": true,
  "conversation.submit": true,
  "conversation.outbox.control": true,
  "turn.submit": true,
  "core.prompt": true,
  "core.steer": true,
  "core.followUp": true,
  "core.abort": true,
  "queue.enqueue": true,
  "runtime.pause": true,
  "runtime.resume": true,
  "runtime.settings.get": false,
  "runtime.settings.set": true,
  "turn.retry": true,
  "core.continue": true,
  "session.execute": true,
  "runtime.install": true,
  "runtime.ensure": true,
  "session.create": true,
  "session.resume": true,
  "session.drop": true,
  "session.archive": true,
  "session.unarchive": true,
  "session.delete": true,
  "session.deleteArchived": true,
  "interaction.respond": true,
  "permissions.mode.set": true,
  "models.provider.upsert": true,
  "models.provider.delete": true,
  "models.provider.setEnabled": true,
  "models.roles.set": true,
  "models.roles.write": true,
  "models.roles.create": true,
  "models.roles.delete": true,
  "models.roleStorage.set": true,
  "models.fallback.set": true,
  "models.providerOrder.set": true,
  "models.yml.write": true,
  "models.login.start": true,
  "models.login.logout": true,
  "models.provider.test": true,
  "models.provider.probe": true,
  "models.discovery.refresh": true,
  "models.catalog.refresh": true,
  "models.cycleOrder.set": true,
  "models.webSearch.set": true,
  "models.webSearch.credential.set": true,
  "models.webSearch.credential.remove": true,
  "plugins.setEnabled": true,
  "skills.setEnabled": true,
  "skills.reveal": true,
  "skills.revealRoot": true,
  "mcp.setEnabled": true,
  "mcp.setInstructions": true,
  "mcp.refresh": true,
  "mcp.test": true,
  "agents.definition.upsert": true,
  "agents.definition.delete": true,
  "agents.definition.configure": true,
  "workspace.open": true,
  "workspace.openPath": true,
  "fs.file.writeText": true,
  "fs.directory.create": true,
  "fs.rename": true,
  "fs.trash": true,
  "workspace.pick": true,
  "workspace.forgetUnavailable": true,
  "workspace.remove": true,
  "workspace.move": true,
  "workspace.file.create": true,
  "workspace.file.writeText": true,
  "workspace.directory.create": true,
  "usage.openDashboard": true,
  "git.execute": true,
  "github.execute": true,
  "mode.plan.enter": true,
  "mode.plan.exit": true,
  "mode.plan.review.open": true,
  "mode.plan.review.respond": true,
  "mode.plan.review.saveAndQuit": true,
  "mode.vibe.enter": true,
  "mode.vibe.exit": true,
  "goal.create": true,
  "goal.replace": true,
  "goal.show": true,
  "goal.setBudget": true,
  "goal.pause": true,
  "goal.resume": true,
  "goal.drop": true,
  "goal.guided.start": true,
  "loop.enable": true,
  "loop.pause": true,
  "loop.disable": true,
  "session.fast.set": true,
  "session.prewalk.arm": true,
  "session.prewalk.disarm": true,
  "session.prewalk.restart": true,
  "session.clearContext": true,
  "session.fork": true,
  "session.rewind.execute": true,
  "session.rewind.undo": true,
  "session.handoff": true,
  "session.model.set": true,
  "session.thinking.set": true,
  "session.taskModel.set": true,
  "session.tree.get": true,
  "session.tree.navigate": true,
  "session.tree.branch": true,
  "operator.invoke": true,
  "btw.ask": true,
  "btw.history.list": false,
  "btw.images.resolve": false,
  "btw.history.read": false,
  "btw.followUp": true,
  "session.models.mentions": false,
  "session.import.list": false,
  "session.import.preview": false,
  "session.import.execute": true,
  "accounts.status": false,
  "accounts.logout": true,
  "annotations.capture": false,
  "annotations.prepare": false,
  "services.list": false,
  "services.start": true,
  "services.stop": true,
  "services.restart": true,
  "services.mode.set": true,
  "services.send": true,
  "services.logs": false,
  "tokens.count": false,
  "runtime.models.list": false,
  "search.credentials.list": false,
  "search.credentials.set": true,
  "search.credentials.remove": true,
  "runtime.auth.get": false,
  "runtime.auth.set": true,
  "runtime.auth.remove": true,
  // Cancelling an in-flight side question is a safety valve, not a mutation
  // that can drift from a stale snapshot: it must work during resync too.
  "btw.abort": false,
  "btw.branch": true,
  "tan.start": true,
  "tan.followUp": true,
  "tan.abort": true,
  "extensions.layers.set": true,
  "secrets.session.remove": true,
  "session.move": true,
  "session.handoff.local.commit": true,
  "diagnostics.request.abortAndRetry": true,
  "diagnostics.perf.export": true,
  "omfg.generate": true,
  "agent.spawn": true,
  "agent.send": true,
  "agent.kill": true,
  "agent.revive": true,
  "agent.release": true,
  "job.cancel": true,
  "browser.evaluate": true,
  "computer.evaluate": true,
  "image.read": true,
  "terminal.image": true,
  "video.metadata": false,
  "video.frame": true,
  "eval.agent.start": true,
  "eval.agent.status": false,
  "eval.agent.wait": false,
  "eval.agent.cancel": true,
  "eval.completion.start": true,
  "eval.completion.status": false,
  "eval.completion.wait": false,
  "eval.completion.cancel": true,
  "eval.workpool.status": false,
};

export function isSensitiveCommand(name: CommandName): boolean {
  return SENSITIVE_COMMANDS[name] === true;
}

export const RESYNC_REQUIRED_ERROR: ClientError = Object.freeze({
  code: "RESYNC_REQUIRED",
  message: "resync required; sensitive mutations are blocked until a fresh snapshot is received",
});

const TERMINAL_STATUSES: Readonly<Partial<Record<CommandState["status"], true>>> = {
  completed: true,
  failed: true,
  rejected: true,
  outcome_unknown: true,
};

function isTerminal(status: CommandState["status"]): boolean {
  return TERMINAL_STATUSES[status] === true;
}

/**
 * Bound retained receipts. In-flight commands are never dropped; oldest
 * terminal rows go first. A long Studio session otherwise keeps every
 * prompt/steer/follow-up receipt for the process lifetime.
 */
export const COMMAND_STATE_TERMINAL_CAP = 100;

function capTerminalCommands(
  commands: Readonly<Record<CommandRequestId, CommandState>>,
): Readonly<Record<CommandRequestId, CommandState>> {
  const keys = Object.keys(commands) as CommandRequestId[];
  let terminalCount = 0;
  for (const key of keys) {
    const command = commands[key];
    if (command !== undefined && isTerminal(command.status)) terminalCount += 1;
  }
  const extra = terminalCount - COMMAND_STATE_TERMINAL_CAP;
  if (extra <= 0) return commands;
  const next: Record<string, CommandState> = { ...commands };
  let dropped = 0;
  for (const key of keys) {
    if (dropped >= extra) break;
    const command = next[key];
    if (command === undefined || !isTerminal(command.status)) continue;
    delete next[key];
    dropped += 1;
  }
  return next;
}

/**
 * Cursor semantics are deterministic:
 * - canonical decimal cursors ("0", "1", "42", no leading zeros) compare as
 *   expected successor (last + 1);
 * - opaque cursors only support equality; any different cursor is
 *   unverifiable and counts as a gap.
 */
const CANONICAL_DECIMAL_RE = /^(0|[1-9][0-9]*)$/;

function parseNumericCursor(cursor: EventCursor): bigint | null {
  return CANONICAL_DECIMAL_RE.test(cursor) ? BigInt(cursor) : null;
}

type CursorRelation = "duplicate" | "next" | "gap" | "behind";

function cursorRelation(last: EventCursor, current: EventCursor): CursorRelation {
  if (current === last) {
    return "duplicate";
  }
  const lastNum = parseNumericCursor(last);
  const currentNum = parseNumericCursor(current);
  if (lastNum === null || currentNum === null) {
    return "gap";
  }
  if (currentNum === lastNum + 1n) {
    return "next";
  }
  if (currentNum > lastNum + 1n) {
    return "gap";
  }
  return "behind";
}

/** Advance cursor and state version (monotonic, never regresses) for a stream-valid event. */
function advanceConnection(
  connection: ClientConnectionState,
  event: Pick<ClientEventBase, "cursor" | "stateVersion">,
): ClientConnectionState {
  const current = connection.stateVersion;
  return {
    ...connection,
    cursor: event.cursor,
    stateVersion: current === null || event.stateVersion > current ? event.stateVersion : current,
  };
}

/**
 * Mark every non-terminal command outcome_unknown (runtime epoch change,
 * runtime loss, re-bootstrap). Terminal states are never regressed. Returns
 * the same map reference when nothing changed.
 */
function markPendingOutcomeUnknown(
  commands: Readonly<Record<CommandRequestId, CommandState>>,
  reason: string,
  observedAt: string,
  preserve?: (command: CommandState) => boolean,
): Readonly<Record<CommandRequestId, CommandState>> {
  let changed = false;
  const next: Record<CommandRequestId, CommandState> = {};
  for (const key of Object.keys(commands)) {
    const requestId = key as CommandRequestId;
    const command = commands[requestId];
    if (command === undefined) {
      continue;
    }
    if (isTerminal(command.status) || preserve?.(command) === true) {
      next[requestId] = command;
    } else {
      next[requestId] = {
        requestId: command.requestId,
        commandName: command.commandName,
        status: "outcome_unknown",
        reason,
        observedAt,
      };
      changed = true;
    }
  }
  return changed ? next : commands;
}

/** These commands complete in Host-owned services rather than in the Runtime.
 * Some of them intentionally stop or replace a Runtime while still in flight,
 * so a Runtime identity change cannot make their outcome ambiguous. */
function preserveHostOwnedCommand(command: CommandState): boolean {
  return command.commandName === "conversation.submit"
    || command.commandName === "conversation.outbox.control"
    || command.commandName.startsWith("canvas.project.")
    || command.commandName === "timeTravel.restore"
    || command.commandName === "timeTravel.settings.set"
    || command.commandName === "timeTravel.cleanup"
    || command.commandName === "runtime.ensure"
    || command.commandName === "workspace.open"
    || command.commandName === "workspace.openPath"
    || command.commandName.startsWith("fs.")
    || command.commandName === "workspace.pick"
    || command.commandName === "workspace.forgetUnavailable"
    || command.commandName === "workspace.remove"
    || command.commandName === "workspace.move"
    || command.commandName === "session.archive"
    || command.commandName === "session.unarchive"
    || command.commandName === "session.delete"
    || command.commandName === "session.deleteArchived";
}

export function reduceClientState(state: ClientState, action: ClientAction): ClientState {
  const next = reduceClientStateCore(state, action);
  if (next.commands === state.commands) return next;
  const commands = capTerminalCommands(next.commands);
  return commands === next.commands ? next : { ...next, commands };
}

function reduceClientStateCore(state: ClientState, action: ClientAction): ClientState {
  switch (action.type) {
    case "bootstrap.set":
      return reduceBootstrap(state, action.bootstrap, action.occurredAt);
    case "event":
      return reduceEvent(state, action.event);
    case "command.issue":
      return reduceCommandIssue(state, action);
    case "command.transportFailed":
      return reduceTransportFailed(state, action);
    case "transport.lost":
      return { ...state, entities: { ...state.entities, tans: {} }, connection: { ...state.connection, resyncRequired: true, resyncReason: action.reason }, commands: markPendingOutcomeUnknown(state.commands, action.reason, action.occurredAt) };
    case "close":
      return state.connection.phase === "closed"
        ? state
        : { ...state, connection: { ...state.connection, phase: "closed" } };
    default: {
      const _exhaustive: never = action;
      return state;
    }
  }
}

function reduceBootstrap(state: ClientState, bootstrap: ClientBootstrap, occurredAt: string): ClientState {
  const connection: ClientConnectionState = {
    phase: "bootstrapped",
    authorityId: bootstrap.authority.authorityId,
    authorityEpoch: bootstrap.authority.authorityEpoch,
    runtime: bootstrap.runtime,
    runtimeEpoch: bootstrap.runtime.runtimeEpoch ?? null,
    // Snapshot, stateVersion and cursor are all-or-none: an unavailable
    // bootstrap (Runtime without a snapshot) leaves both null until a
    // snapshot event establishes Runtime state.
    stateVersion: bootstrap.stateVersion ?? null,
    cursor: bootstrap.cursor ?? null,
    resyncRequired: false,
    resyncReason: null,
    surface: bootstrap.surface,
    capabilityManifest: bootstrap.capabilityManifest,
    commandManifestHash: bootstrap.commandManifestHash,
    selected: bootstrap.selected,
    contractVersion: bootstrap.contractVersion,
  };
  // In-flight commands from a previous bootstrap cannot be reconciled
  // against the fresh snapshot; they become outcome_unknown, never retried.
  const commands = markPendingOutcomeUnknown(state.commands, "client re-bootstrapped; outcome unknown", occurredAt);
  // Bootstrap restores the pending interaction from the Runtime snapshot
  // (rule 1.4.5); when the Runtime has no pending, the old Client pending is
  // cleared (rule 1.4.6).
  const interaction = { pending: bootstrap.pendingInteraction ?? null };
  return {
    ...state,
    connection,
    entities: {
      snapshot: bootstrap.snapshot ?? null,
      telemetry: bootstrap.snapshot?.telemetry ?? null,
      btw: null, tans: {},
      residents: bootstrap.residents ?? null,
    },
    interaction,
    commands,
  };
}

function reduceEvent(state: ClientState, event: ClientEvent): ClientState {
  // Computer progress cannot establish or switch the active Runtime identity.
  if (event.kind === "computer.changed" && (
    event.authorityEpoch !== state.connection.authorityEpoch ||
    event.runtimeEpoch !== state.connection.runtimeEpoch
  )) return state;
  // 1) Authority epoch: stale events are ignored; a newer epoch invalidates
  //    all prior state (authority epochs are monotonic generations).
  const authorityEpoch = state.connection.authorityEpoch;
  if (authorityEpoch !== null) {
    if (event.authorityEpoch < authorityEpoch) {
      return state;
    }
    if (event.authorityEpoch > authorityEpoch) {
      state = resetForNewAuthority(state, event);
    }
  } else {
    state = { ...state, connection: { ...state.connection, authorityEpoch: event.authorityEpoch } };
  }

  // 2) Runtime epoch filtering for events whose epoch comes from the
  //    envelope or a snapshot. `runtime.changed` carries its own connection
  //    and is handled entirely in reduceRuntimeChanged.
  const eventRuntimeEpoch = event.kind === "runtime.changed" ? undefined : runtimeEpochOf(event);
  if (eventRuntimeEpoch !== undefined) {
    const runtimeEpoch = state.connection.runtimeEpoch;
    if (runtimeEpoch !== null) {
      if (eventRuntimeEpoch < runtimeEpoch) {
        return state;
      }
      if (eventRuntimeEpoch > runtimeEpoch) {
        state = {
          ...state,
          connection: { ...state.connection, runtimeEpoch: eventRuntimeEpoch, stateVersion: null },
          entities: { ...state.entities, snapshot: null, telemetry: null, btw: null, tans: {} },
          interaction: { pending: null },
          commands: markPendingOutcomeUnknown(
            state.commands,
            "runtime epoch changed; outcome unknown",
            event.occurredAt,
            (command) => preserveHostOwnedCommand(command)
              || command.commandName === "session.resume"
              || command.commandName === "session.create",
          ),
        };
      }
    } else {
      state = { ...state, connection: { ...state.connection, runtimeEpoch: eventRuntimeEpoch } };
    }
  }

  // 3) Cursor continuity. Duplicates and behind-cursors are idempotent. A
  //    gap forces resync_required; the gapped event's payload is dropped and
  //    the cursor stays put. Snapshot events bypass the gap rule because a
  //    snapshot IS the resync mechanism (it carries its own baseline), but
  //    they still dedupe on their own cursor.
  const cursor = state.connection.cursor;
  if (cursor !== null) {
    const relation = cursorRelation(cursor, event.cursor);
    if (relation === "duplicate" || relation === "behind") {
      return state;
    }
    if (relation === "gap" && event.kind !== "snapshot") {
      if (state.connection.resyncRequired) {
        return state;
      }
      return {
        ...state,
        connection: {
          ...state.connection,
          resyncRequired: true,
          resyncReason: `cursor gap at ${event.cursor}`,
        },
        entities: { ...state.entities, tans: {} },
      };
    }
  }

  switch (event.kind) {
    case "snapshot":
      return reduceSnapshot(state, event);
    case "state.changed":
    case "diagnostics.changed":
    case "conversation.outbox.changed":
    case "evaluations.changed":
    case "operation.progress":
    case "git.repository.changed":
      return { ...state, connection: advanceConnection(state.connection, event) };
    case "residents.changed":
      return {
        ...state,
        connection: advanceConnection(state.connection, event),
        entities: { ...state.entities, residents: event.residents },
      };
    case "telemetry.changed": {
      if (state.entities.snapshot?.sessionId !== event.sessionId) {
        // The Host cursor is global to the event stream. Ignore a delayed
        // telemetry payload for another session, but still consume its
        // cursor so the next valid event does not look like a gap.
        return { ...state, connection: advanceConnection(state.connection, event) };
      }
      const snapshot = state.entities.snapshot;
      return {
        ...state,
        connection: advanceConnection(state.connection, event),
        entities: {
          ...state.entities,
          snapshot: snapshot === null ? null : { ...snapshot, telemetry: event.telemetry },
          telemetry: event.telemetry,
        },
      };
    }
    case "command.accepted":
      return reduceCommandAccepted(state, event);
    case "interaction.required":
      return reduceInteractionRequired(state, event);
    case "interaction.resolved":
      return reduceInteractionResolved(state, event);
    case "command.receipt":
      return reduceCommandReceipt(state, event);
    case "runtime.changed":
      return reduceRuntimeChanged(state, event);
    case "resync.required":
      return {
        ...state,
        connection: {
          ...advanceConnection(state.connection, event),
          resyncRequired: true,
          resyncReason: event.reason,
        },
        entities: { ...state.entities, telemetry: null, btw: null, tans: {} },
      };
    case "computer.changed":
    case "conversation.changed":
      // Conversation and computer payloads are consumed by bounded,
      // target-scoped renderer stores. The global client reducer advances
      // transport identity only without waking shell listeners.
      return { ...state, connection: advanceConnection(state.connection, event) };
    case "history.changed":
      // Authority-level catalog notifications carry no Runtime stateVersion;
      // advance only the cursor so read-only (stateVersion === null) sessions
      // stay at null and streamProgressOnly suppresses shell wakeups.
      return { ...state, connection: { ...state.connection, cursor: event.cursor } };
    case "tan.changed": {
      const connection = advanceConnection(state.connection, event);
      if (state.connection.resyncRequired || state.entities.snapshot?.sessionId !== event.sessionId) {
        return { ...state, connection };
      }
      return {
        ...state,
        connection,
        entities: { ...state.entities, tans: { ...state.entities.tans, [event.tan.tanId]: event.tan } },
      };
    }
    case "btw.changed": {
      if (state.entities.snapshot?.sessionId !== event.sessionId) {
        // Same global-cursor caveat as telemetry: consume the cursor so the
        // next valid event does not look like a gap, but do not attribute a
        // late side-channel delta to whichever session is current now.
        return { ...state, connection: advanceConnection(state.connection, event) };
      }
      return {
        ...state,
        connection: advanceConnection(state.connection, event),
        entities: { ...state.entities, btw: event.snapshot },
      };
    }
    default: {
      const _exhaustive: never = event;
      void _exhaustive;
      // Forward compatibility: consume the monotonic cursor of an unrecognized
      // future event kind so the next known event does not trigger a cursor gap.
      const unknownEvent = event as unknown as Partial<ClientEventBase>;
      if (typeof unknownEvent.cursor === "string") {
        return {
          ...state,
          connection: advanceConnection(state.connection, {
            cursor: unknownEvent.cursor as EventCursor,
            stateVersion: (typeof unknownEvent.stateVersion === "number" ? unknownEvent.stateVersion : 0) as StateVersion,
          }),
        };
      }
      return state;
    }
  }
}

function resetForNewAuthority(state: ClientState, event: ClientEvent): ClientState {
  // A new authority generation invalidates all prior state; the event
  // establishes the new baseline. Snapshot payloads still apply below.
  const fresh = createInitialClientState(state.ui);
  return {
    ...fresh,
    connection: {
      ...fresh.connection,
      phase: state.connection.phase === "closed" ? "closed" : "bootstrapped",
      authorityEpoch: event.authorityEpoch,
    },
  };
}

function runtimeEpochOf(event: ClientEvent): RuntimeEpoch | undefined {
  if (event.kind === "snapshot") {
    return event.snapshot.runtimeEpoch;
  }
  // Residents are an authority-level broker view and terminal receipts can
  // arrive from a background resident. Their envelope runtimeEpoch is not a
  // freshness fence; cursor order remains authoritative for both events.
  if (event.kind === "command.receipt" || event.kind === "residents.changed") {
    return undefined;
  }
  return event.runtimeEpoch;
}

/**
 * Snapshots are operator state, not a second copy of the mapped Client card.
 * Keep the live pending card when the snapshot still names the same GUI
 * prompt; drop it when the Runtime no longer has a GUI-owned interaction
 * (or the session identity changed). A reconnect that has snapshot pending
 * but no Client card stays empty here — the facade follows with
 * `interaction.required` carrying the mapped ClientInteraction.
 */
function pendingAfterSnapshot(
  current: ClientInteraction | null,
  snapshot: OperatorStateSnapshot,
  sessionChanged: boolean,
): ClientInteraction | null {
  if (sessionChanged) {
    return null;
  }
  const pending = snapshot.pendingInteraction;
  if (pending === undefined || pending.owner !== "gui") {
    return null;
  }
  if (
    current !== null &&
    current.interactionId === pending.request.interactionId &&
    current.leaseGeneration === pending.leaseGeneration
  ) {
    return current;
  }
  return null;
}

function reduceSnapshot(state: ClientState, event: Extract<ClientEvent, { readonly kind: "snapshot" }>): ClientState {
  const snapshot = event.snapshot;
  // Version is monotonic only inside one Runtime identity and epoch. A
  // different resident Worker may use the same epoch with a smaller version.
  const currentVersion = state.connection.stateVersion;
  const currentSnapshot = state.entities.snapshot;
  if (
    currentVersion !== null &&
    snapshot.stateVersion < currentVersion &&
    snapshot.runtimeId === currentSnapshot?.runtimeId &&
    snapshot.runtimeEpoch === currentSnapshot.runtimeEpoch
  ) {
    return state;
  }
  // Duplicate or behind-cursor snapshots are idempotent.
  const cursor = state.connection.cursor;
  if (cursor !== null) {
    const relation = cursorRelation(cursor, event.cursor);
    if (relation === "duplicate" || relation === "behind") {
      return state;
    }
  }
  const sessionChanged =
    state.entities.snapshot !== null && state.entities.snapshot.sessionId !== snapshot.sessionId;
  return {
    ...state,
    connection: {
      ...state.connection,
      runtimeEpoch: snapshot.runtimeEpoch,
      stateVersion: snapshot.stateVersion,
      cursor: event.cursor,
      resyncRequired: false,
      resyncReason: null,
    },
    entities: {
      snapshot,
      telemetry: snapshot.telemetry ?? null,
      // A snapshot for a different session invalidates the side-channel; the
      // Runtime has no replay entry for an in-flight BTW, so the panel starts
      // empty rather than showing the previous session's answer.
      btw: sessionChanged ? null : state.entities.btw,
      tans: sessionChanged || currentSnapshot?.runtimeId !== snapshot.runtimeId ? {} : state.entities.tans,
      residents: state.entities.residents,
    },
    interaction: {
      pending: pendingAfterSnapshot(state.interaction.pending, snapshot, sessionChanged),
      ...(!sessionChanged && state.interaction.externalResolution !== undefined
        ? { externalResolution: state.interaction.externalResolution }
        : {}),
    },
  };
}

function reduceCommandAccepted(state: ClientState, event: Extract<ClientEvent, { readonly kind: "command.accepted" }>): ClientState {
  const accepted: ClientCommandAccepted = event.accepted;
  const requestId = accepted.requestId;
  const connection = advanceConnection(state.connection, event);
  const existing = state.commands[requestId];
  if (existing === undefined) {
    // Unknown to this client (e.g. after a reload): record the host-side
    // fact so later receipts can land.
    return {
      ...state,
      connection,
      commands: {
        ...state.commands,
        [requestId]: {
          requestId,
          commandName: accepted.commandName,
          status: "accepted",
          acceptedAt: accepted.acceptedAt,
        },
      },
    };
  }
  if (existing.status === "local_pending") {
    return {
      ...state,
      connection,
      commands: {
        ...state.commands,
        [requestId]: {
          requestId: existing.requestId,
          commandName: existing.commandName,
          status: "accepted",
          acceptedAt: accepted.acceptedAt,
        },
      },
    };
  }
  // Accepted after accepted (duplicate ack), after interaction_required, or
  // after a terminal state (regression): the cursor advances, the payload is
  // a no-op.
  return { ...state, connection };
}

function reduceInteractionRequired(
  state: ClientState,
  event: Extract<ClientEvent, { readonly kind: "interaction.required" }>,
): ClientState {
  const interaction = event.interaction;
  const connection = advanceConnection(state.connection, event);
  // Always write state.interaction.pending (rule 1.3): a same-id +
  // same-generation prompt is idempotent; anything else replaces the card.
  const pending = state.interaction.pending;
  const interactionState =
    pending !== null && pending.interactionId === interaction.interactionId
      ? pending.leaseGeneration === interaction.leaseGeneration
        ? state.interaction
        : { pending: interaction }
      : { pending: interaction };
  // Optional command correlation: with a requestId and a still-accepted
  // command, attach the interaction to the original command state.
  let commands = state.commands;
  if (interaction.requestId !== undefined) {
    const existing = commands[interaction.requestId];
    if (existing !== undefined && (existing.status === "local_pending" || existing.status === "accepted")) {
      commands = {
        ...commands,
        [interaction.requestId]: {
          requestId: existing.requestId,
          commandName: existing.commandName,
          status: "interaction_required",
          interaction,
        },
      };
    } else if (existing !== undefined && existing.status === "interaction_required") {
      if (existing.interaction.interactionId !== interaction.interactionId) {
        commands = {
          ...commands,
          [interaction.requestId]: {
            requestId: existing.requestId,
            commandName: existing.commandName,
            status: "interaction_required",
            interaction,
          },
        };
      }
    }
  }
  return { ...state, connection, interaction: interactionState, commands };
}

function reduceInteractionResolved(
  state: ClientState,
  event: Extract<ClientEvent, { readonly kind: "interaction.resolved" }>,
): ClientState {
  const connection = advanceConnection(state.connection, event);
  const externalResolution: ExternalApprovalResolutionNotice | undefined =
    event.resolutionSource === "extension" && event.toolCallId !== undefined
      ? {
          by: "extension",
          toolCallId: event.toolCallId,
          ...(event.parentToolCallId === undefined ? {} : { parentToolCallId: event.parentToolCallId }),
          ...(event.toolName === undefined ? {} : { toolName: event.toolName }),
          ...(event.approved === undefined ? {} : { approved: event.approved }),
          interactionId: event.interactionId,
          leaseGeneration: event.leaseGeneration,
        }
      : undefined;
  // Only the matching interactionId + leaseGeneration clears the pending
  // card; late generations and duplicates are idempotent no-ops. The
  // original command's terminal receipt stays the only completion evidence.
  const pending = state.interaction.pending;
  const matchesPending =
    pending !== null &&
    pending.interactionId === event.interactionId &&
    pending.leaseGeneration === event.leaseGeneration;
  if (!matchesPending && externalResolution === undefined) {
    return { ...state, connection };
  }
  return {
    ...state,
    connection,
    interaction: {
      pending: matchesPending ? null : pending,
      ...(externalResolution === undefined
        ? (state.interaction.externalResolution === undefined ? {} : { externalResolution: state.interaction.externalResolution })
        : { externalResolution }),
    },
  };
}

function reduceCommandReceipt(state: ClientState, event: Extract<ClientEvent, { readonly kind: "command.receipt" }>): ClientState {
  const receipt = event.receipt;
  const requestId = receipt.requestId;
  const connection = advanceConnection(state.connection, event);
  const existing = state.commands[requestId];
  if (existing !== undefined && isTerminal(existing.status)) {
    // Terminal is final: no regression (e.g. completed after outcome_unknown)
    // and no duplicate receipt mutation.
    return { ...state, connection };
  }
  return {
    ...state,
    connection,
    commands: { ...state.commands, [requestId]: receipt },
  };
}

function reduceRuntimeChanged(state: ClientState, event: Extract<ClientEvent, { readonly kind: "runtime.changed" }>): ClientState {
  const cursor = state.connection.cursor;
  if (cursor !== null) {
    const relation = cursorRelation(cursor, event.cursor);
    if (relation === "duplicate" || relation === "behind") {
      return state;
    }
    if (relation === "gap") {
      if (state.connection.resyncRequired) {
        return state;
      }
      return {
        ...state,
        connection: {
          ...state.connection,
          resyncRequired: true,
          resyncReason: `cursor gap at ${event.cursor}`,
        },
      };
    }
  }
  const connection = event.connection;
  const nextRuntimeEpoch = connection.runtimeEpoch ?? null;
  const prevRuntimeEpoch = state.connection.runtimeEpoch;
  const runtimeIdChanged = connection.runtimeId !== state.connection.runtime?.runtimeId;
  const wasDisconnected = state.connection.runtime?.status === "disconnected";
  const lost = connection.status === "disconnected" && !wasDisconnected;
  const epochChanged = nextRuntimeEpoch !== prevRuntimeEpoch;
  const identityChanged = runtimeIdChanged || epochChanged;
  let commands = state.commands;
  if (identityChanged || lost) {
    commands = markPendingOutcomeUnknown(
      commands,
      "runtime changed; outcome unknown",
      event.occurredAt,
      (command) => preserveHostOwnedCommand(command)
        // A fresh checkout starts a new worker. Its connecting event can
        // temporarily clear the prior worker's identity before the receipt.
        || (connection.status === "connecting" && command.commandName === "session.create")
        || (identityChanged && !lost && connection.status === "connected"
          && (command.commandName === "session.resume" || command.commandName === "session.create")),
    );
  }
  const interaction = identityChanged || lost ? { pending: null } : state.interaction;
  const advanced = advanceConnection(state.connection, event);
  return {
    ...state,
    connection: {
      ...advanced,
      runtime: connection,
      runtimeEpoch: nextRuntimeEpoch,
      ...(identityChanged || lost ? { stateVersion: null } : {}),
    },
    ...(identityChanged || lost
      ? { entities: { ...state.entities, snapshot: null, telemetry: null, btw: null, tans: {} } }
      : {}),
    interaction,
    commands,
  };
}

export function selectSessionTelemetry(state: ClientState): OperatorStateSnapshot["telemetry"] | null {
  return state.entities.telemetry;
}

export function selectBtwSnapshot(state: ClientState): BtwSnapshot | null {
  return state.entities.btw;
}

interface CommandIssueAction {
  readonly type: "command.issue";
  readonly requestId: CommandRequestId;
  readonly commandName: CommandName;
  readonly idempotencyKey: IdempotencyKey;
  readonly issuedAt: string;
}

function reduceCommandIssue(state: ClientState, action: CommandIssueAction): ClientState {
  const blocked = state.connection.resyncRequired && isSensitiveCommand(action.commandName);
  const entry: CommandState = blocked
    ? {
        requestId: action.requestId,
        commandName: action.commandName,
        status: "failed",
        error: RESYNC_REQUIRED_ERROR,
        observedAt: action.issuedAt,
      }
    : {
        requestId: action.requestId,
        commandName: action.commandName,
        status: "local_pending",
        idempotencyKey: action.idempotencyKey,
        issuedAt: action.issuedAt,
      };
  return { ...state, commands: { ...state.commands, [action.requestId]: entry } };
}

interface TransportFailedAction {
  readonly type: "command.transportFailed";
  readonly requestId: CommandRequestId;
  readonly error: ClientError;
  readonly occurredAt: string;
}

function reduceTransportFailed(state: ClientState, action: TransportFailedAction): ClientState {
  const existing = state.commands[action.requestId];
  if (existing === undefined || isTerminal(existing.status)) {
    return state;
  }
  return {
    ...state,
    commands: {
      ...state.commands,
      [action.requestId]: action.error.code === "OUTCOME_UNKNOWN" ? {
        requestId: existing.requestId,
        commandName: existing.commandName,
        status: "outcome_unknown",
        reason: action.error.message,
        observedAt: action.occurredAt,
      } : {
        requestId: existing.requestId,
        commandName: existing.commandName,
        status: "failed",
        error: action.error,
        observedAt: action.occurredAt,
      },
    },
  };
}
