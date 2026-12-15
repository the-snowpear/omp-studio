/**
 * Composer send/queue policy. App.tsx is the live wiring; this module is the
 * contract the UI must keep aligned with OMP:
 *
 * - Enter submits to the Host outbox, which waits for this session to become idle.
 * - Ctrl+Enter → `core.followUp` with images (OMP Ctrl+Enter / Ctrl+Q).
 * - Queue-bar “插入纠偏” → `core.steer`.
 * - `/queue` → Runtime `queue.enqueue` / `core.followUp`.
 * - Ask/approval cards block a fresh prompt, same as the TUI interaction surface.
 */

export function composerPromptEnabled(input: {
  readonly textReady: boolean;
  readonly running: boolean;
  readonly pendingInteraction: boolean;
  readonly promptChannelReady: boolean;
  readonly sending?: boolean;
  readonly sessionCreating?: boolean | undefined;
  /** Welcome page with no live session: allow send, then surface Host errors. */
  readonly newConversation?: boolean | undefined;
}): boolean {
  if (!input.textReady || input.running || input.pendingInteraction || input.sending) return false;
  return input.promptChannelReady || input.sessionCreating === true || input.newConversation === true;
}

export function composerQueueEnabled(input: {
  readonly textReady: boolean;
  readonly running: boolean;
  readonly promptChannelReady?: boolean;
}): boolean {
  return input.textReady && input.running;
}

/**
 * Ctrl+Enter follow-up. Allowed while streaming (OMP). Blocked when idle
 * with an ask/approval card so a new turn cannot race the interaction.
 */
export function composerFollowUpEnabled(input: {
  readonly textReady: boolean;
  readonly running: boolean;
  readonly pendingInteraction: boolean;
  readonly followUpChannelReady: boolean;
}): boolean {
  if (!input.textReady || !input.followUpChannelReady) return false;
  if (!input.running && input.pendingInteraction) return false;
  return true;
}

/**
 * Empty-composer continue. The button only exists while the last turn stopped
 * without a final report and nothing else owns the composer: a queued-message
 * edit takes the slot (its draft is empty, so `textReady` cannot catch it), an
 * ask/approval card must not be raced, and a running turn has nothing to
 * resume. Channel readiness is the same gate `turn.retry` uses.
 */
export function composerContinueEnabled(input: {
  readonly textReady: boolean;
  readonly running: boolean;
  readonly pendingInteraction: boolean;
  readonly queueEdit: boolean;
  readonly channelReady: boolean;
  readonly interrupted: boolean;
}): boolean {
  if (!input.interrupted || input.textReady || input.running) return false;
  if (input.pendingInteraction || input.queueEdit) return false;
  return input.channelReady;
}

/**
 * Flush only the live session's own queue. A queue built while session A was
 * streaming must not ride `core.prompt` into session B after a sidebar switch.
 */
export function canFlushQueuedMessage(input: {
  readonly running: boolean;
  readonly pendingInteraction: boolean;
  readonly promptChannelReady: boolean;
  readonly selectedSessionId?: string;
  readonly liveSessionId?: string;
  readonly entrySessionId?: string;
  /** Head row id. Paired with `pausedEntryId` so editing the head holds flush. */
  readonly entryId?: number;
  readonly pausedEntryId?: number;
}): boolean {
  if (input.running || input.pendingInteraction || !input.promptChannelReady) return false;
  if (input.pausedEntryId !== undefined && input.entryId === input.pausedEntryId) return false;
  const { selectedSessionId, liveSessionId, entrySessionId } = input;
  if (selectedSessionId === undefined || liveSessionId === undefined) {
    return false;
  }
  const effectiveEntrySessionId = entrySessionId ?? selectedSessionId;
  return effectiveEntrySessionId === selectedSessionId && selectedSessionId === liveSessionId;
}

export function visibleQueuedMessages<T extends { readonly sessionId?: string }>(
  messages: readonly T[],
  selectedSessionId: string | undefined,
): T[] {
  if (selectedSessionId === undefined) return [];
  return messages.filter((entry) => entry.sessionId === selectedSessionId || entry.sessionId === undefined);
}

/**
 * Who the composer and its local queue belong to.
 *
 * `selectedSessionId` undefined is the fresh-draft surface (new conversation).
 * It owns the live Runtime snapshot ONLY once its own `session.create` has
 * landed: while that create is in flight the snapshot still describes the
 * session the operator just left, so falling back to `liveSessionId` here
 * stamps the new conversation's first prompt onto that old session.
 */
export type ComposerTarget = {
  readonly selectedSessionId?: string | undefined;
  readonly sessionCreating?: boolean | undefined;
  readonly liveSessionId?: string | undefined;
};

/**
 * Session the on-screen composer belongs to. `undefined` means this surface has
 * no session of its own yet — callers must NOT fall back to `liveSessionId`.
 */
export function composerOwnerSessionId(target: ComposerTarget): string | undefined {
  if (target.selectedSessionId !== undefined) return target.selectedSessionId;
  return target.sessionCreating === true ? undefined : target.liveSessionId;
}

/** The live Runtime snapshot on screen is the composer's own conversation. */
export function composerOwnsLiveSnapshot(target: ComposerTarget): boolean {
  const owner = composerOwnerSessionId(target);
  return owner !== undefined && owner === target.liveSessionId;
}

/** A draft must never inherit a running indicator from the previously viewed session. */
export function composerRunningForTarget(target: ComposerTarget & { readonly running: boolean }): boolean {
  return target.running && composerOwnsLiveSnapshot(target);
}

type PromptTarget = {
  readonly selectedSessionId?: string | undefined;
  readonly selectedThreadId?: string | undefined;
};

/**
 * A send in flight is cancelled when the operator moved to another
 * conversation. A fresh draft that adopted the session its own
 * `session.create` produced has not moved: it is the same conversation
 * gaining its id, and the surface may rebind before the send rechecks.
 */
export function promptTargetChanged(input: {
  readonly sent: PromptTarget;
  readonly current: PromptTarget;
  readonly createdSessionId?: string | undefined;
}): boolean {
  const { sent, current, createdSessionId } = input;
  if (current.selectedSessionId === sent.selectedSessionId && current.selectedThreadId === sent.selectedThreadId) return false;
  const freshDraft = sent.selectedSessionId === undefined && sent.selectedThreadId === undefined;
  return !(freshDraft && createdSessionId !== undefined && current.selectedSessionId === createdSessionId);
}
