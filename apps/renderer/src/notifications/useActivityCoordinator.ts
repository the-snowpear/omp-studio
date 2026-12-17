/**
 * Coordinates resident session transitions, Plan reviews, long-running task
 * reminders, and live `activityHub` publication for one execution target.
 *
 * Extracted from `AppShell.tsx` to keep shell rendering lean and make the
 * notification / attention lifecycle independently readable and maintainable.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type {
  ResidentAttention,
  ResidentSessionRow,
  ResidentsReadModel,
  SessionId,
  WorkspaceId,
  WorkspaceListReadModel,
} from "@omp-studio/client-contract";
import type { OperatorStateSnapshot } from "@omp-studio/studio-protocol";
import { isPlaceholderSessionTitle } from "../sidebar/sessionTitle";
import type { ConversationDirectoryHub } from "../sidebar/directory/directoryHub";
import {
  notifyLongRunningTask,
  notifyWaiting,
  notifyTaskCompleted,
  notifyTurnError,
  type NoticeSessionContext,
} from "../settings/desktopNotice";
import { useSurfaceDocument } from "../dock/SurfaceContext";
import { activityHub, type ActivitySessionEntry } from "./activityStore";

/** Only a mounted, visible transcript can acknowledge a reminder. */
export function useViewedConversation(targetId: string | null, sessionId: string | undefined): void {
  const surface = useSurfaceDocument();
  useLayoutEffect(() => {
    if (!sessionId) return;
    const win = surface.defaultView;
    const sync = () => {
      if (surface.hidden || !surface.hasFocus()) return;
      activityHub.setFocusedSession(sessionId, targetId, surface);
      if (activityHub.isViewed(targetId, sessionId)) activityHub.markSessionRead(sessionId, targetId);
    };
    let frame: number | undefined;
    const focus = () => {
      if (frame !== undefined) win?.cancelAnimationFrame(frame);
      frame = win?.requestAnimationFrame(sync);
    };
    sync();
    win?.addEventListener("focus", focus);
    surface.addEventListener("visibilitychange", focus);
    return () => {
      if (frame !== undefined) win?.cancelAnimationFrame(frame);
      win?.removeEventListener("focus", focus);
      surface.removeEventListener("visibilitychange", focus);
      const hub = activityHub.getSnapshot();
      if (hub.focusedSessionId === sessionId && hub.focusedTargetId === targetId) activityHub.setFocusedSession(undefined);
    };
  }, [surface, sessionId, targetId]);
}

type Wait = NonNullable<ResidentAttention["wait"]>;
interface PriorResident {
  readonly phase: string;
  readonly terminalId?: string | undefined;
  readonly wait?: Wait | undefined;
}

/** Older hosts have no event identity. Keep a stable id until the wait ends. */
function legacyWait(row: ResidentSessionRow, snapshot: OperatorStateSnapshot | undefined, prior?: Wait): Wait | undefined {
  const interaction = snapshot?.pendingInteraction;
  if (interaction?.owner === "gui") {
    const { request, leaseGeneration } = interaction;
    return {
      kind: request.kind === "approval" || request.kind === "confirm" ? "approval" : "ask",
      id: JSON.stringify(["interaction", request.interactionId, leaseGeneration]),
      itemKey: request.interactionId,
    };
  }
  const pty = snapshot?.ptyInputWaits?.find(w => w.waiting && w.notify && w.sessionId === row.sessionId);
  const kind = snapshot?.plan?.status === "review" ? "plan" : row.waitKind ?? (pty ? "pty" : undefined);
  if (!kind) return;
  const itemKey = kind === "pty" ? pty?.toolCallId : kind === "plan" ? snapshot?.plan?.planReference : undefined;
  if (prior?.kind === kind && prior.itemKey === itemKey) return prior;
  return { kind, id: JSON.stringify([kind, itemKey, row.lastActivityAt]), ...(itemKey && { itemKey }) };
}

export interface ActivityCoordinatorInput {
  /** True when this document is the designated publisher for its `targetId` (stays true while unfocused so background SSH/local targets remain visible). */
  readonly isTargetOwner: boolean;
  /** Stable document/shell identifier used to guard scope handoff on unmount. */
  readonly ownerId: string;
  readonly preview: boolean;
  readonly zh: boolean;
  readonly targetId: string | null;
  readonly runtimeStatus: string | undefined;
  readonly snapshot: OperatorStateSnapshot | undefined;
  readonly residentModel: ResidentsReadModel | null | undefined;
  readonly residentRows: readonly ResidentSessionRow[];
  readonly workspaces: WorkspaceListReadModel | undefined;
  readonly selectedWorkspaceId: string | undefined;
  readonly directory?: Pick<ConversationDirectoryHub, "getProject"> | undefined;
  readonly notifyLongTasks: boolean;
  readonly notifyLongTaskMinutes: number;
}

export function useActivityCoordinator(input: ActivityCoordinatorInput): void {
  const {
    isTargetOwner,
    ownerId,
    preview,
    zh,
    targetId,
    runtimeStatus,
    snapshot,
    residentModel,
    residentRows,
    workspaces,
    selectedWorkspaceId,
    directory,
    notifyLongTasks,
    notifyLongTaskMinutes,
  } = input;

  const zhRef = useRef(zh);
  zhRef.current = zh;
  const residentStartedAtRef = useRef<Map<string, number>>(new Map());
  const residentLongNotifiedRef = useRef<Set<string>>(new Set());
  const previousResidentsRef = useRef<Map<string, PriorResident>>(new Map());
  const workspaceNameOf = useCallback(
    (workspaceId: string | undefined): string | undefined =>
      workspaceId ? workspaces?.workspaces.find((ws) => String(ws.workspaceId) === workspaceId)?.name : undefined,
    [workspaces],
  );

  const sessionTitleOf = useCallback(
    (sessionId: string | undefined, workspaceId: string | undefined, fallback?: string): string | undefined => {
      if (fallback && !isPlaceholderSessionTitle(fallback)) return fallback;
      if (sessionId && workspaceId) {
        const hit = directory?.getProject(targetId, workspaceId as WorkspaceId)?.getEntry(sessionId as SessionId);
        if (hit?.title && !isPlaceholderSessionTitle(hit.title)) return hit.title;
      }
      if (sessionId && snapshot?.sessionId === sessionId && snapshot.sessionTitle && !isPlaceholderSessionTitle(snapshot.sessionTitle)) {
        return snapshot.sessionTitle;
      }
      return fallback;
    },
    [directory, targetId, snapshot?.sessionId, snapshot?.sessionTitle],
  );

  const disconnected = runtimeStatus === "disconnected" || runtimeStatus === "unavailable";
  const ws = selectedWorkspaceId ?? workspaces?.activeWorkspaceId;
  const rows = useMemo<readonly ResidentSessionRow[]>(() => {
    if (residentModel) return residentRows;
    if (!snapshot?.sessionId || !ws || disconnected) return [];
    return [{
      sessionId: snapshot.sessionId as ResidentSessionRow["sessionId"],
      workspaceId: ws as ResidentSessionRow["workspaceId"],
      phase: snapshot.isCompacting ? "compacting" : snapshot.isStreaming ? "running" : "idle",
      pendingMessages: snapshot.pendingMessages,
      lastActivityAt: String(snapshot.stateVersion),
      ...(snapshot.sessionTitle && { title: snapshot.sessionTitle }),
      ...(snapshot.lastTurnError && { lastTurnError: true }),
    }];
  }, [residentModel, residentRows, snapshot, ws, disconnected]);

  useEffect(() => {
    // Focus belongs to the mounted transcript (useViewedConversation).
    // The target owner can stay mounted while a different window is active.
    if (!isTargetOwner || preview) return;
    const scope = `target:${targetId ?? "local"}`;
    return () => {
      activityHub.clearSessionScope(scope, ownerId);
      previousResidentsRef.current.clear();
      residentStartedAtRef.current.clear();
      residentLongNotifiedRef.current.clear();
    };
  }, [targetId, isTargetOwner, ownerId, preview]);

  useEffect(() => {
    if (!isTargetOwner || preview) return;
    const previous = previousResidentsRef.current;
    const current = new Map<string, PriorResident>();
    const sessions: ActivitySessionEntry[] = [];
    let ptyCount = 0;
    const now = Date.now();
    for (const row of rows) {
      const id = String(row.sessionId);
      const workspaceId = String(row.workspaceId);
      const workspaceName = workspaceNameOf(workspaceId);
      const title = sessionTitleOf(id, workspaceId, row.title) ?? (zh ? "未命名会话" : "Untitled session");
      const base = { sessionId: id, workspaceId, targetId, title, ...(workspaceName && { workspaceName }) };
      const prior = previous.get(id);
      const live = snapshot?.sessionId === id ? snapshot : undefined;
      const wait = row.attention ? row.attention.wait : legacyWait(row, live, prior?.wait);
      const pty = row.attention ? row.attention.ptyWaiting : live?.ptyInputWaits?.some(w => w.waiting && w.sessionId === id);
      if (pty) ptyCount++;
      const waitKind = wait?.kind ?? row.waitKind ?? (pty ? "pty" : undefined);
      const active = row.phase === "running" || row.phase === "compacting";
      if (active && !residentStartedAtRef.current.has(id)) residentStartedAtRef.current.set(id, now);
      const startedAt = residentStartedAtRef.current.get(id);
      if (!active) {
        residentStartedAtRef.current.delete(id);
        residentLongNotifiedRef.current.delete(id);
      }
      const entry = { ...base, key: JSON.stringify([targetId, id]), startedAt };
      if (waitKind) sessions.push({ ...entry, phase: "waiting", waitKind });
      else if (active) sessions.push({ ...entry, phase: row.phase === "running" ? "running" : "compacting" });
      else if (row.lastTurnError) sessions.push({ ...entry, phase: "error" });

      const terminal = row.attention?.terminal;
      current.set(id, { phase: waitKind ? "waiting" : row.phase, terminalId: terminal?.id, wait });
      const ctx: NoticeSessionContext = { zh, targetId, workspaceId, workspaceName, sessionId: id, sessionTitle: title };
      if (disconnected) continue;
      if (wait) {
        if (activityHub.remind({ ...base, phase: "waiting", eventId: wait.id, waitKind: wait.kind })) notifyWaiting(ctx, wait);
        continue;
      }
      activityHub.resolveWait(targetId, id);
      // Establish a baseline on hydration and owner handoff. An idle row alone
      // cannot distinguish failure, abort, retry, or a maintenance operation.
      if (!prior || waitKind) continue;
      let ending = terminal && terminal.id !== prior.terminalId ? terminal : undefined;
      if (!row.attention && prior.phase === "running" && row.phase === "idle" && !row.pendingMessages
        && !live?.retry && !live?.awaitingAsyncWork && !live?.isCompacting && !live?.isStreaming && !live?.pendingInteraction) {
        const outcome = row.lastTurnOutcome ?? live?.lastTurnOutcome;
        const kind = row.lastTurnError || live?.lastTurnError ? "error" : outcome === "completed" ? "completed" : undefined;
        if (kind) ending = { kind, id: `legacy:${row.lastActivityAt}` };
      }
      if (!ending) continue;
      activityHub.remind({ ...base, phase: ending.kind, eventId: ending.id });
      const notice = { ...ctx, eventId: ending.id };
      if (ending.kind === "error") notifyTurnError(notice);
      else notifyTaskCompleted(notice, startedAt === undefined ? undefined : now - startedAt);
    }
    for (const id of previous.keys()) {
      if (current.has(id)) continue;
      residentStartedAtRef.current.delete(id);
      residentLongNotifiedRef.current.delete(id);
    }
    if (residentModel && !disconnected) activityHub.reconcileWaits(targetId, current);
    previousResidentsRef.current = disconnected ? new Map() : current;
    activityHub.setSessionScope(`target:${targetId ?? "local"}`, sessions, ptyCount, ownerId);
  }, [isTargetOwner, ownerId, preview, targetId, rows, residentModel, disconnected, snapshot, workspaceNameOf, sessionTitleOf, zh]);

  // Configurable long-running task reminder timer.
  useEffect(() => {
    if (preview || !isTargetOwner || !notifyLongTasks || disconnected) return;
    const thresholdMs = notifyLongTaskMinutes * 60_000;
    const active = rows.filter((r) => r.phase === "running" || r.phase === "compacting");
    if (active.length === 0) return;
    const now = Date.now();
    const fireFor = (resident: ResidentSessionRow) => {
      const id = String(resident.sessionId);
      const wsId = String(resident.workspaceId);
      const wsName = workspaceNameOf(wsId);
      const title = sessionTitleOf(id, wsId, resident.title);
      residentLongNotifiedRef.current.add(id);
      notifyLongRunningTask({
        zh: zhRef.current,
        targetId,
        workspaceId: wsId,
        ...(wsName ? { workspaceName: wsName } : {}),
        sessionId: id,
        ...(title ? { sessionTitle: title } : {}),
      }, notifyLongTaskMinutes);
    };

    const pending = active.filter((r) => !residentLongNotifiedRef.current.has(String(r.sessionId)));
    const due = pending.filter((r) => now - (residentStartedAtRef.current.get(String(r.sessionId)) ?? now) >= thresholdMs);
    if (due.length > 0) {
      for (const resident of due) fireFor(resident);
      return;
    }
    if (pending.length === 0) return;

    const remaining = Math.min(...pending.map((r) => Math.max(0, thresholdMs - (now - (residentStartedAtRef.current.get(String(r.sessionId)) ?? now)))));
    const timer = window.setTimeout(() => {
      const firedAt = Date.now();
      for (const resident of pending) {
        const id = String(resident.sessionId);
        const startedAt = residentStartedAtRef.current.get(id);
        if (startedAt !== undefined && firedAt - startedAt >= thresholdMs && !residentLongNotifiedRef.current.has(id)) {
          fireFor(resident);
        }
      }
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [isTargetOwner, preview, notifyLongTasks, notifyLongTaskMinutes, rows, disconnected, targetId, workspaceNameOf, sessionTitleOf]);
}
