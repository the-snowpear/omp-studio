/**
 * Coordinates resident session transitions, Plan reviews, long-running task
 * reminders, and live `activityHub` publication for one execution target.
 *
 * Extracted from `AppShell.tsx` to keep shell rendering lean and make the
 * notification / attention lifecycle independently readable and maintainable.
 */

import { useCallback, useEffect, useRef } from "react";
import type {
  ResidentSessionRow,
  ResidentsReadModel,
  SessionId,
  WorkspaceId,
  WorkspaceListReadModel,
} from "@omp-studio/client-contract";
import type { OperatorStateSnapshot } from "@omp-studio/studio-protocol";
import type { ProjectHistoryCache } from "../sidebar/useProjectHistories";
import { isPlaceholderSessionTitle } from "../sidebar/sessionTitle";
import type { ConversationDirectoryHub } from "../sidebar/directory/directoryHub";
import {
  desktopNotice,
  notifyAskConfirmation,
  notifyLongRunningTask,
  notifyPlanReview,
  notifyTaskCompleted,
  notifyTurnError,
  type NoticeSessionContext,
} from "../settings/desktopNotice";
import { activityHub, type ActivitySessionEntry } from "./activityStore";

interface PriorResident {
  readonly phase: string;
  readonly waitKind?: string;
  readonly workspaceId: string;
  readonly title?: string;
}

export interface ActivityCoordinatorInput {
  /** True when this document is the currently focused conversation window. */
  readonly isFocusedWindow: boolean;
  /** True when this document is the designated publisher for its `targetId` (stays true while unfocused so background SSH/local targets remain visible). */
  readonly isTargetOwner: boolean;
  /** Stable document/shell identifier used to guard scope handoff on unmount. */
  readonly ownerId: string;
  readonly route: string;
  readonly preview: boolean;
  readonly zh: boolean;
  readonly targetId: string | null;
  readonly runtimeStatus: string | undefined;
  readonly snapshot: OperatorStateSnapshot | undefined;
  readonly residentModel: ResidentsReadModel | null | undefined;
  readonly residentRows: readonly ResidentSessionRow[];
  readonly workspaces: WorkspaceListReadModel | undefined;
  readonly selectedWorkspaceId: string | undefined;
  readonly focusedSessionId: string | undefined;
  readonly directory?: ConversationDirectoryHub | undefined;
  readonly projectHistories?: ProjectHistoryCache;
  readonly notifyLongTasks: boolean;
  readonly notifyLongTaskMinutes: number;
}

export function useActivityCoordinator(input: ActivityCoordinatorInput): void {
  const {
    isFocusedWindow,
    isTargetOwner,
    ownerId,
    route,
    preview,
    zh,
    targetId,
    runtimeStatus,
    snapshot,
    residentModel,
    residentRows,
    workspaces,
    selectedWorkspaceId,
    focusedSessionId,
    directory,
    projectHistories,
    notifyLongTasks,
    notifyLongTaskMinutes,
  } = input;

  const isConversationFocused = isFocusedWindow && route === "workbench";
  const zhRef = useRef(zh);
  zhRef.current = zh;
  const streamingSinceRef = useRef<{ on: boolean; since: number }>({ on: false, since: 0 });
  const residentStartedAtRef = useRef<Map<string, number>>(new Map());
  const residentLongNotifiedRef = useRef<Set<string>>(new Set());
  const previousResidentsRef = useRef<Map<string, PriorResident>>(new Map());
  const previousPlanReviewRef = useRef<string | null>(null);

  const isSessionActivelyViewed = useCallback(
    (sessionId: string | undefined): boolean => {
      if (!sessionId) return false;
      if (isFocusedWindow) return isConversationFocused && sessionId === focusedSessionId;
      const hub = activityHub.getSnapshot();
      return hub.focusedTargetId === targetId && hub.focusedSessionId === sessionId;
    },
    [isFocusedWindow, isConversationFocused, focusedSessionId, targetId],
  );

  const workspaceNameOf = useCallback(
    (workspaceId: string | undefined): string | undefined =>
      workspaceId ? workspaces?.workspaces.find((ws) => String(ws.workspaceId) === workspaceId)?.name : undefined,
    [workspaces],
  );

  const sessionTitleOf = useCallback(
    (sessionId: string | undefined, workspaceId: string | undefined, fallback?: string): string | undefined => {
      if (fallback && !isPlaceholderSessionTitle(fallback)) return fallback;
      if (sessionId && workspaceId) {
        const hit = directory?.getProject(targetId, workspaceId as WorkspaceId)?.getEntry(sessionId as SessionId)
          ?? projectHistories?.[workspaceId]?.model?.entries.find((e) => String(e.sessionId) === sessionId);
        if (hit?.title && !isPlaceholderSessionTitle(hit.title)) return hit.title;
      }
      if (sessionId && snapshot?.sessionId === sessionId && snapshot.sessionTitle && !isPlaceholderSessionTitle(snapshot.sessionTitle)) {
        return snapshot.sessionTitle;
      }
      return fallback;
    },
    [directory, targetId, projectHistories, snapshot?.sessionId, snapshot?.sessionTitle],
  );

  // Sync focused session identity (only while on the workbench conversation view)
  // and auto-mark the viewed session's inbox rows read when focused.
  useEffect(() => {
    if (!isFocusedWindow) return;
    const effectiveFocusedId = preview || !isConversationFocused ? undefined : focusedSessionId;
    activityHub.setFocusedSession(effectiveFocusedId, targetId);
    if (!effectiveFocusedId) return;
    const markFocusedRead = () => {
      if (typeof document !== "undefined" && document.hasFocus()) {
        activityHub.markSessionRead(effectiveFocusedId);
        if (selectedWorkspaceId) directory?.markViewed({ targetId, workspaceId: selectedWorkspaceId as WorkspaceId, sessionId: effectiveFocusedId as SessionId });
      }
    };
    markFocusedRead();
    window.addEventListener("focus", markFocusedRead);
    return () => window.removeEventListener("focus", markFocusedRead);
  }, [isFocusedWindow, isConversationFocused, preview, focusedSessionId, targetId, directory, selectedWorkspaceId]);

  // Single-session Plan review notification (also covers older Hosts without residents roster).
  useEffect(() => {
    if (preview) return;
    const reviewing = snapshot?.plan?.status === "review"
      ? `${snapshot.sessionId}:${snapshot.plan.planReference ?? snapshot.plan.title ?? "plan"}`
      : null;
    if (reviewing && reviewing !== previousPlanReviewRef.current) {
      previousPlanReviewRef.current = reviewing;
      const wsId = selectedWorkspaceId ?? (workspaces?.activeWorkspaceId ? String(workspaces.activeWorkspaceId) : undefined);
      notifyPlanReview({
        zh: zhRef.current,
        targetId,
        workspaceId: wsId,
        workspaceName: workspaceNameOf(wsId),
        sessionId: snapshot?.sessionId ? String(snapshot.sessionId) : undefined,
        sessionTitle: snapshot?.sessionTitle ?? snapshot?.plan?.title,
        activeSession: isConversationFocused,
      }, reviewing);
    } else if (!reviewing) {
      previousPlanReviewRef.current = null;
    }
  }, [preview, isConversationFocused, targetId, snapshot?.plan?.status, snapshot?.plan?.planReference, snapshot?.plan?.title, snapshot?.sessionId, snapshot?.sessionTitle, selectedWorkspaceId, workspaces?.activeWorkspaceId, workspaceNameOf]);

  // Resident / snapshot transitions -> notifications + live activityHub state.
  useEffect(() => {
    if (!isTargetOwner) return;
    const scopeKey = `target:${targetId ?? "local"}`;
    if (preview) {
      activityHub.clearSessionScope(scopeKey, ownerId);
      return;
    }

    const runtimeDisconnected = runtimeStatus === "disconnected" || runtimeStatus === "unavailable";
    const activePtyWaits = (snapshot?.ptyInputWaits ?? []).filter((row) => row.waiting);
    const ptyWaitCount = activePtyWaits.length;
    const untitled = zhRef.current ? "未命名会话" : "Untitled session";

    if (residentModel === undefined || residentModel === null) {
      const nowRunning = snapshot?.isStreaming === true && !runtimeDisconnected;
      const prev = streamingSinceRef.current;
      const wsId = selectedWorkspaceId ?? (workspaces?.activeWorkspaceId ? String(workspaces.activeWorkspaceId) : undefined);
      const wsName = workspaceNameOf(wsId);
      const sid = snapshot?.sessionId ? String(snapshot.sessionId) : undefined;
      const ctx: NoticeSessionContext = {
        zh: zhRef.current,
        targetId,
        ...(wsId ? { workspaceId: wsId, ...(wsName ? { workspaceName: wsName } : {}) } : {}),
        ...(sid ? { sessionId: sid } : {}),
        ...(snapshot?.sessionTitle ? { sessionTitle: snapshot.sessionTitle } : {}),
        activeSession: isSessionActivelyViewed(sid),
      };
      if (nowRunning && !prev.on) streamingSinceRef.current = { on: true, since: Date.now() };
      if (!nowRunning && prev.on) {
        const elapsed = Date.now() - prev.since;
        streamingSinceRef.current = { on: false, since: 0 };
        if (snapshot?.lastTurnError === true) notifyTurnError(ctx);
        else notifyTaskCompleted(ctx, elapsed);
      }

      const fallbackSessions: ActivitySessionEntry[] = [];
      if (sid && wsId) {
        const title = sessionTitleOf(sid, wsId, snapshot?.sessionTitle) ?? untitled;
        const waitKind = snapshot?.pendingInteraction?.owner === "gui"
          ? (snapshot.pendingInteraction.request.kind === "approval" || snapshot.pendingInteraction.request.kind === "confirm" ? "approval" : "ask")
          : snapshot?.plan?.status === "review"
            ? "plan"
            : ptyWaitCount > 0 ? "pty" : undefined;
        const base = { key: `${scopeKey}:${sid}`, sessionId: sid, workspaceId: wsId, targetId, title, ...(wsName ? { workspaceName: wsName } : {}) };
        if (waitKind) fallbackSessions.push({ ...base, phase: "waiting", waitKind });
        else if (nowRunning || snapshot?.isCompacting) fallbackSessions.push({ ...base, phase: snapshot?.isCompacting ? "compacting" : "running", ...(streamingSinceRef.current.since ? { startedAt: streamingSinceRef.current.since } : {}) });
        else if (snapshot?.lastTurnError === true) fallbackSessions.push({ ...base, phase: "error" });
      }
      activityHub.setSessionScope(scopeKey, fallbackSessions, ptyWaitCount, ownerId);
      return;
    }

    const current = new Map<string, PriorResident>();
    const previous = previousResidentsRef.current;
    const hubSessions: ActivitySessionEntry[] = [];
    const ptyWaitSessionIds = new Set(activePtyWaits.map((row) => String(row.sessionId)));

    for (const resident of residentRows) {
      const id = String(resident.sessionId);
      const wsId = String(resident.workspaceId);
      const wsName = workspaceNameOf(wsId);
      const title = sessionTitleOf(id, wsId, resident.title);
      current.set(id, { phase: resident.phase, ...(resident.waitKind ? { waitKind: resident.waitKind } : {}), workspaceId: wsId, ...(title ? { title } : {}) });

      const prior = previous.get(id);
      const active = resident.phase === "running" || resident.phase === "compacting";
      const wasActive = prior?.phase === "running" || prior?.phase === "compacting";
      const isFocusedSession = isSessionActivelyViewed(id);
      const ctx: NoticeSessionContext = {
        zh: zhRef.current,
        targetId,
        workspaceId: wsId,
        ...(wsName ? { workspaceName: wsName } : {}),
        sessionId: id,
        ...(title ? { sessionTitle: title } : {}),
        activeSession: isFocusedSession,
      };

      if (active && !wasActive) {
        residentStartedAtRef.current.set(id, Date.now());
        residentLongNotifiedRef.current.delete(id);
      }
      const startedAt = residentStartedAtRef.current.get(id);
      const elapsed = startedAt !== undefined ? Date.now() - startedAt : undefined;
      if (!active) {
        residentStartedAtRef.current.delete(id);
        residentLongNotifiedRef.current.delete(id);
      }

      if (wasActive && resident.phase === "idle") {
        if (resident.lastTurnError === true) notifyTurnError(ctx);
        else notifyTaskCompleted(ctx, elapsed);
      }

      if (resident.phase === "waiting" && (prior?.phase !== "waiting" || prior?.waitKind !== resident.waitKind)) {
        if (resident.waitKind === "plan") {
          notifyPlanReview(ctx, `${id}:${resident.lastActivityAt}`);
        } else if (!isFocusedSession && (resident.waitKind === "approval" || resident.waitKind === "ask")) {
          notifyAskConfirmation(
            `resident:${id}:${resident.waitKind}`,
            0,
            resident.waitKind === "approval"
              ? (zhRef.current ? "工具调用等待审批" : "Tool approval required")
              : (zhRef.current ? "等待回答问题" : "Waiting for your answer"),
            ctx,
          );
        }
      }

      const base = {
        key: `${scopeKey}:${id}`,
        sessionId: id,
        workspaceId: wsId,
        targetId,
        title: title ?? untitled,
        ...(wsName ? { workspaceName: wsName } : {}),
      };
      if (resident.phase === "waiting" || ptyWaitSessionIds.has(id)) {
        hubSessions.push({ ...base, phase: "waiting", waitKind: resident.phase === "waiting" ? (resident.waitKind ?? "approval") : "pty", ...(startedAt ? { startedAt } : {}) });
      } else if (active) {
        hubSessions.push({ ...base, phase: resident.phase === "compacting" ? "compacting" : "running", ...(startedAt ? { startedAt } : {}) });
      } else if (resident.lastTurnError === true) {
        hubSessions.push({ ...base, phase: "error" });
      }
    }

    for (const [id, prior] of previous) {
      if ((prior.phase !== "running" && prior.phase !== "compacting") || current.has(id)) continue;
      residentStartedAtRef.current.delete(id);
      residentLongNotifiedRef.current.delete(id);
      const wsName = workspaceNameOf(prior.workspaceId);
      const head = wsName
        ? `${zhRef.current ? "任务已停止" : "Task stopped"} · ${wsName}`
        : (zhRef.current ? "任务已停止" : "Task stopped");
      const body = prior.title
        ? (zhRef.current ? `「${prior.title}」已停止或断开` : `“${prior.title}” stopped or disconnected`)
        : (zhRef.current ? "会话已停止或断开" : "Session stopped or disconnected");
      desktopNotice("task", head, body, {
        ...(wsName ? { workspaceName: wsName } : {}),
        ...(prior.title ? { sessionTitle: prior.title } : {}),
        target: { targetId, workspaceId: prior.workspaceId, sessionId: id, route: "workbench" },
      });
    }

    previousResidentsRef.current = current;
    activityHub.setSessionScope(scopeKey, hubSessions, ptyWaitCount, ownerId);
  }, [isTargetOwner, ownerId, preview, targetId, residentModel, residentRows, runtimeStatus, snapshot?.isStreaming, snapshot?.isCompacting, snapshot?.sessionId, snapshot?.sessionTitle, snapshot?.lastTurnError, snapshot?.pendingInteraction, snapshot?.plan?.status, snapshot?.ptyInputWaits, selectedWorkspaceId, workspaces?.activeWorkspaceId, workspaceNameOf, sessionTitleOf, isSessionActivelyViewed]);

  useEffect(() => {
    if (!isTargetOwner) return;
    const scopeKey = `target:${targetId ?? "local"}`;
    return () => {
      activityHub.clearSessionScope(scopeKey, ownerId);
    };
  }, [targetId, isTargetOwner, ownerId]);

  // Configurable long-running task reminder timer.
  useEffect(() => {
    if (preview || !isTargetOwner || !notifyLongTasks) return;
    const thresholdMs = notifyLongTaskMinutes * 60_000;
    const runtimeDisconnected = runtimeStatus === "disconnected" || runtimeStatus === "unavailable";

    if (residentModel === undefined || residentModel === null) {
      if (snapshot?.isStreaming !== true || runtimeDisconnected) return;
      const startedAt = streamingSinceRef.current.since || Date.now();
      const remaining = Math.max(0, thresholdMs - (Date.now() - startedAt));
      const wsId = selectedWorkspaceId ?? (workspaces?.activeWorkspaceId ? String(workspaces.activeWorkspaceId) : undefined);
      const sid = snapshot?.sessionId ? String(snapshot.sessionId) : undefined;
      const timer = window.setTimeout(() => {
        notifyLongRunningTask({
          zh: zhRef.current,
          targetId,
          ...(wsId ? { workspaceId: wsId, workspaceName: workspaceNameOf(wsId) } : {}),
          ...(sid ? { sessionId: sid } : {}),
          ...(snapshot?.sessionTitle ? { sessionTitle: snapshot.sessionTitle } : {}),
          activeSession: isSessionActivelyViewed(sid),
        }, notifyLongTaskMinutes);
      }, remaining);
      return () => window.clearTimeout(timer);
    }

    const active = residentRows.filter((r) => r.phase === "running" || r.phase === "compacting");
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
        activeSession: isSessionActivelyViewed(id),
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
  }, [isTargetOwner, preview, notifyLongTasks, notifyLongTaskMinutes, residentModel, residentRows, runtimeStatus, snapshot?.isStreaming, snapshot?.sessionId, snapshot?.sessionTitle, selectedWorkspaceId, workspaces?.activeWorkspaceId, targetId, workspaceNameOf, sessionTitleOf, isSessionActivelyViewed]);
}
