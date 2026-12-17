import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientEvent } from "@omp-studio/client-contract";
import type { ComponentUpdateState, UnifiedUpdateSnapshot } from "@omp-studio/runtime-installer";
import { __resetAppUpdateForTests, receiveUnifiedUpdate } from "../settings/appUpdate";
import { closeAppUpdateDialog, isAppUpdateDialogOpen, openAppUpdateDialog } from "../settings/updateDialogState";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider, usePreviewMode } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { DEFAULT_APP_SETTINGS, __resetAppSettingsForTests, getAppSettings, updateAppSettings } from "../settings/appSettings";
import { LocalSettings } from "../settings/LocalSettings";
import type { SettingsCtl } from "../settings/tabs";
import {
  __resetAskConfirmationNoticeForTests,
  notifyWaiting,
  notifyBackgroundTaskEvent,
  notifyTaskCompleted,
  notifyTurnError,
} from "../settings/desktopNotice";
import { notifyFromEvent } from "../workbench/shellState";
import { GlobalToastStack, ToastHost, pushGlobalToast } from "../ToastHost";
import { AppUpdateDialogHost } from "../AppUpdateDialogHost";
import { getPreviewUpdate } from "../preview/updatePreview";
import { ActivityCenter } from "./ActivityCenter";
import { DesktopShellBridge } from "./DesktopShellBridge";
import { activityHub, type DesktopAttentionSnapshot, type DesktopShellAction } from "./activityStore";
import { SERVICE_DISMISSAL_PREFIX } from "./serviceDismissals";
import { useActivityCoordinator, useViewedConversation, type ActivityCoordinatorInput } from "./useActivityCoordinator";

beforeEach(() => {
  activityHub.resetForTests();
  __resetAskConfirmationNoticeForTests();
  __resetAppSettingsForTests(null);
  localStorage.removeItem(PREVIEW_MODE_STORAGE_KEY);
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  cleanup();
  for (const key of Object.keys(localStorage)) if (key.startsWith(SERVICE_DISMISSAL_PREFIX)) localStorage.removeItem(key);
  activityHub.resetForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const attention = () => activityHub.toDesktopAttentionSnapshot();

function Viewer({ targetId }: { targetId: string | null }) {
  useViewedConversation(targetId, "s");
  return null;
}

function Harness({ row, targetId = null, preview = false, zh = true, runtimeStatus = "connected", snapshot, directory }: {
  row: unknown; targetId?: string | null; preview?: boolean; zh?: boolean; runtimeStatus?: string;
  snapshot?: ActivityCoordinatorInput["snapshot"];
  directory?: ActivityCoordinatorInput["directory"];
}) {
  const residentRows = row ? [row as ActivityCoordinatorInput["residentRows"][number]] : [];
  useActivityCoordinator({
    isTargetOwner: true, ownerId: "doc", preview, zh, targetId, runtimeStatus, snapshot,
    residentModel: row === undefined ? undefined : { residents: residentRows, generatedAt: "t" }, residentRows,
    workspaces: undefined, selectedWorkspaceId: "ws", directory, notifyLongTasks: false, notifyLongTaskMinutes: 5,
  });
  return null;
}

describe("ActivityCenter & unified notification hub", () => {
  it("shows live background sessions and inbox items, navigates on click, toggles DND, and hot-switches zh -> en -> zh", () => {
    const navigated: unknown[] = [];
    const unregister = activityHub.registerNavigator({
      navigate: (target) => navigated.push(target),
    });
    const notifyMock = vi.fn(async () => true);
    const setShellPrefsMock = vi.fn(async (p) => p);
    const prevChrome = globalThis.ompStudioChrome;
    globalThis.ompStudioChrome = {
      ...(prevChrome ?? {}),
      notify: notifyMock,
      syncAttention: vi.fn(async () => undefined),
      setShellPrefs: setShellPrefsMock,
    } as typeof globalThis.ompStudioChrome;

    try {
      activityHub.setSessionScope("target:local", [
        {
          key: "local:s-wait",
          sessionId: "s-wait",
          workspaceId: "ws-1",
          title: "Fix auth flow",
          workspaceName: "omp-studio",
          phase: "waiting",
          waitKind: "approval",
        },
        {
          key: "local:s-run",
          sessionId: "s-run",
          workspaceId: "ws-1",
          title: "Run tests",
          workspaceName: "omp-studio",
          phase: "running",
          startedAt: Date.now() - 12_000,
        },
      ]);
      // Concurrent multi-session asks must not clobber each other's dedupe keys.
      for (const id of ["s-wait", "s-other", "s-wait"]) {
        notifyWaiting({ zh: true, sessionId: id, workspaceId: "ws-1", workspaceName: "omp-studio" },
          { kind: "approval", id: "approval:1", itemKey: "int-1" });
      }
      notifyWaiting({ zh: true, sessionId: "s-plan", workspaceId: "ws-1", workspaceName: "omp-studio", sessionTitle: "Migration plan" }, { kind: "plan", id: "p-1" });
      notifyTurnError({ zh: true, sessionId: "s-err", workspaceId: "ws-1", workspaceName: "omp-studio", sessionTitle: "Broken run" }, "Network error");

      expect(notifyMock).toHaveBeenCalledTimes(4);
      expect(activityHub.getSnapshot().inbox.length).toBe(4);

      const ui = (lang: "zh" | "en") => (
        <PreviewModeProvider switchEnabled>
          <I18nProvider forcedLanguage={lang}>
            <ActivityCenter />
          </I18nProvider>
        </PreviewModeProvider>
      );

      const view = render(ui("zh"));
      const trigger = screen.getByRole("button", { name: /后台活动与通知/ });
      fireEvent.click(trigger);

      expect(screen.getByRole("dialog", { name: "后台活动与通知中心" })).toBeTruthy();
      expect(screen.getByText("Fix auth flow")).toBeTruthy();
      expect(screen.getByText("待审批")).toBeTruthy();

      // Hot-switch language while popover stays mounted.
      view.rerender(ui("en"));
      expect(screen.getByRole("dialog", { name: "Background activity and notifications" })).toBeTruthy();
      expect(screen.getByText("Needs approval")).toBeTruthy();

      view.rerender(ui("zh"));
      expect(screen.getByText("待审批")).toBeTruthy();

      // Toggle DND from popover header.
      fireEvent.click(screen.getByRole("button", { name: "开启免打扰" }));
      expect(getAppSettings().notifyDoNotDisturb).toBe(true);
      expect(setShellPrefsMock).toHaveBeenCalled();

      // Switch to Inbox tab and click the first notification -> deep-link navigation + marks read.
      fireEvent.click(screen.getByRole("tab", { name: /通知记录/ }));
      fireEvent.click(screen.getByText(/执行出错 · omp-studio/));
      expect(navigated.length).toBe(1);
      expect(navigated[0]).toMatchObject({ workspaceId: "ws-1", sessionId: "s-err", route: "workbench" });
    } finally {
      unregister();
      globalThis.ompStudioChrome = prevChrome;
    }
  });

  it("supports preview fixtures, hides demo badge with marks=off, and isolates local preview toggles", () => {
    localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
    window.history.replaceState(null, "", "/?marks=off");

    render(
      <PreviewModeProvider switchEnabled>
        <I18nProvider forcedLanguage="zh">
          <ActivityCenter />
        </I18nProvider>
      </PreviewModeProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /后台活动与通知/ }));
    expect(screen.queryByText("演示")).toBeNull();
    expect(screen.getByText("重构系统通知与任务栏状态")).toBeTruthy();

    // Toggling DND in preview must never mutate real appSettings.
    fireEvent.click(screen.getByRole("button", { name: "开启免打扰" }));
    expect(getAppSettings().notifyDoNotDisturb).toBe(false);
    // Background task states are localized in zh (not raw English "ready" / "running").
    expect(screen.getByText("就绪")).toBeTruthy();
    expect(screen.queryByText("ready")).toBeNull();
  });

  it("keeps a preview dismissal local across live language changes", () => {
    localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
    const ui = (lang: "zh" | "en") => <PreviewModeProvider switchEnabled>
      <I18nProvider forcedLanguage={lang}><ActivityCenter /></I18nProvider>
    </PreviewModeProvider>;
    const view = render(ui("zh"));
    fireEvent.click(screen.getByRole("button", { name: /后台活动与通知/ }));
    expect(screen.getByRole("button", { name: "忽略「worker-queue」的本次失败" })).toBeTruthy();
    view.rerender(ui("en"));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss failure for worker-queue" }));
    view.rerender(ui("zh"));
    expect(screen.queryByText("worker-queue")).toBeNull();
    expect(screen.getByText("vite dev")).toBeTruthy();
    expect(Object.keys(localStorage).some(key => key.startsWith(SERVICE_DISMISSAL_PREFIX))).toBe(false);
  });

  it("acknowledges the matching failure only and suppresses delayed notices from the same launch", () => {
    const failed = {
      scopeKey: "local:ws", workspaceId: "ws", targetId: null, key: "service:web%3A1:dev",
      kind: "service", label: "dev", state: "failed", active: false, failed: true,
    } as const;
    const remote = { ...failed, scopeKey: "ssh:ws", targetId: "ssh" };
    const other = { ...failed, scopeKey: "local:other", workspaceId: "other" };
    const job = { ...failed, kind: "job", key: "job:dev:1" } as const;
    activityHub.setBackgroundTaskScope(failed.scopeKey, [failed, job]);
    activityHub.setBackgroundTaskScope(remote.scopeKey, [remote]);
    activityHub.setBackgroundTaskScope(other.scopeKey, [other]);
    for (const task of [failed, remote, other, job]) {
      activityHub.pushNotification({ kind: "backgroundTask", title: "Failed",
        target: { targetId: task.targetId, workspaceId: task.workspaceId, focusKind: "background-task", itemKey: task.key } });
    }
    activityHub.dismissFailedService(failed);
    notifyBackgroundTaskEvent({ zh: true, workspaceId: "ws" }, failed);
    const snapshot = activityHub.getSnapshot();
    expect(snapshot.backgroundTasks).toEqual([job, remote, other]);
    expect(snapshot.errorCount).toBe(3);
    expect(snapshot.inbox.map(item => item.read)).toEqual([false, false, false, true]);
    expect(snapshot.unreadCount).toBe(3);
  });

  it("leaves browser directory failures in the owning pane even when each request has a different id", () => {
    const notify = vi.fn();
    vi.stubGlobal("ompStudioChrome", { notify });
    for (let index = 0; index < 16; index++) {
      notifyFromEvent({ kind: "command.receipt", receipt: {
        requestId: `tabs-${index}`, commandName: "browser.tabs.get", status: "failed",
        error: { code: "INVALID_ARGUMENT", message: "The active session changed; reload browser targets" },
      } } as ClientEvent, key => key, { targetId: null, sessionId: "B" });
    }
    expect(notify).not.toHaveBeenCalled();
    expect(activityHub.getSnapshot().inbox).toHaveLength(0);
    expect(attention()).toMatchObject({ unreadSessions: 0, reminderSeq: 0 });
  });

  it("dedupes duplicate command.receipt failures across MDI windows and enforces sliding cooldown on turn completion", () => {
    const notifyMock = vi.fn(async () => true);
    const prevChrome = globalThis.ompStudioChrome;
    globalThis.ompStudioChrome = {
      ...(prevChrome ?? {}),
      notify: notifyMock,
      syncAttention: vi.fn(async () => undefined),
    } as typeof globalThis.ompStudioChrome;

    try {
      const receiptEvent = {
        kind: "command.receipt",
        receipt: {
          requestId: "req-42",
          commandName: "prompt.send",
          status: "failed",
          error: { code: "INTERNAL", message: "boom" },
          observedAt: new Date().toISOString(),
        },
      } as unknown as ClientEvent;
      notifyFromEvent(receiptEvent, (k) => k, { zh: true, targetId: null, workspaceId: "ws-1", sessionId: "s-1" });
      notifyFromEvent(receiptEvent, (k) => k, { zh: true, targetId: null, workspaceId: "ws-1", sessionId: "s-1" });
      expect(activityHub.getSnapshot().inbox.length).toBe(1);
      expect(notifyMock).not.toHaveBeenCalled();
      expect(activityHub.toDesktopAttentionSnapshot().unreadSessions).toBe(0);

      // Sliding 3s cooldown across an epoch boundary (2995ms -> 3005ms) still dedupes, then allows after 3s.
      const nowSpy = vi.spyOn(Date, "now");
      nowSpy.mockReturnValue(2_995);
      notifyTaskCompleted({ zh: true, sessionId: "s-1", workspaceId: "ws-1" });
      nowSpy.mockReturnValue(3_005);
      notifyTaskCompleted({ zh: true, sessionId: "s-1", workspaceId: "ws-1" });
      expect(activityHub.getSnapshot().inbox.length).toBe(2);
      nowSpy.mockReturnValue(6_500);
      notifyTaskCompleted({ zh: true, sessionId: "s-1", workspaceId: "ws-1" });
      expect(activityHub.getSnapshot().inbox.length).toBe(3);
    } finally {
      globalThis.ompStudioChrome = prevChrome;
    }
  });

  it("keeps background target scopes intact across owner handoff", () => {
    activityHub.setSessionScope("target:local", [
      { key: "target:local:s-1", sessionId: "s-1", workspaceId: "ws-1", targetId: null, title: "Local", phase: "running" },
    ], 0, "doc-local-1");
    activityHub.setSessionScope("target:ssh-1", [
      { key: "target:ssh-1:s-2", sessionId: "s-2", workspaceId: "ws-r", targetId: "ssh-1", title: "Remote SSH", phase: "waiting", waitKind: "approval" },
    ], 0, "doc-ssh-1");

    // Handoff on target:local: new owner takes over, old owner's unmount cleanup must not wipe it.
    activityHub.setSessionScope("target:local", [
      { key: "target:local:s-1", sessionId: "s-1", workspaceId: "ws-1", targetId: null, title: "Local", phase: "running" },
    ], 0, "doc-local-2");
    activityHub.clearSessionScope("target:local", "doc-local-1");

    const snap = activityHub.getSnapshot();
    expect(snap.sessions.map((s) => s.sessionId)).toEqual(["s-2", "s-1"]);
    expect(snap.waitingCount).toBe(1);
    expect(snap.runningCount).toBe(1);
  });

  it("counts only fresh, verified endings, isolated by target, and reads only a visible conversation", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const notify = vi.fn();
    vi.stubGlobal("ompStudioChrome", { notify, syncAttention: vi.fn() });
    const idle = { phase: "idle" as const, sessionId: "s", workspaceId: "ws", pendingMessages: 0, lastActivityAt: "t" };
    const run = { ...idle, phase: "running", attention: {} };
    const done = { ...idle, attention: { terminal: { id: "1", kind: "completed" } } };
    const error = { ...idle, lastTurnError: true, attention: { terminal: { id: "2", kind: "error" } } };
    const renderRows = (row: unknown, viewed?: string | null, preview = false) => <>
      <Harness row={row} targetId={null} preview={preview} />
      <Harness row={row} targetId="ssh" preview={preview} />
      {viewed !== undefined && <Viewer targetId={viewed} />}
    </>;
    const view = render(renderRows(run));
    view.rerender(renderRows({ ...idle, lastTurnError: true, attention: {} }));
    expect(notify).not.toHaveBeenCalled();
    view.rerender(renderRows(done));
    expect(attention()).toMatchObject({ unreadSessions: 2, unreadCompleted: 2, reminderSeq: 2 });
    expect(notify).toHaveBeenCalledTimes(2);
    activityHub.navigate({ sessionId: "s", targetId: "ssh" });
    expect(attention().unreadSessions).toBe(2);
    view.rerender(renderRows(done, null));
    expect(attention().unreadSessions).toBe(1);
    expect(attention().sessions[0]).toMatchObject({ targetId: "ssh", phase: "completed" });
    view.rerender(renderRows(error, null));
    expect(attention()).toMatchObject({ unreadSessions: 1, unreadErrors: 1, reminderSeq: 3 });
    view.rerender(renderRows(error, "ssh"));
    expect(attention().unreadSessions).toBe(0);
    view.rerender(renderRows(done, undefined, true));
    view.rerender(renderRows(done));
    expect(attention().reminderSeq).toBe(3);
  });

  it("keeps the selected conversation unread while minimized even if the document reports focus", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const notify = vi.fn();
    vi.stubGlobal("ompStudioChrome", { notify, syncAttention: vi.fn() });
    const ui = (terminal?: string) => <>
      <Viewer targetId={null} />
      <Harness row={{ sessionId: "s", workspaceId: "ws", phase: terminal ? "idle" : "running",
        attention: terminal ? { terminal: { id: terminal, kind: "completed" } } : {} }} />
    </>;
    const view = render(ui());
    activityHub.handleDesktopAction({ kind: "window-visibility", visible: false });
    view.rerender(ui("one"));
    expect(attention().unreadCompleted).toBe(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ activeSession: false }));
    activityHub.handleDesktopAction({ kind: "window-visibility", visible: true });
    await waitFor(() => expect(attention().unreadSessions).toBe(0));
    view.rerender(ui("two"));
    expect(attention().unreadSessions).toBe(0);
  });

  it("never replays terminal history after disconnect or removal and ignores ambiguous legacy idle", () => {
    const notify = vi.fn();
    vi.stubGlobal("ompStudioChrome", { notify, syncAttention: vi.fn() });
    const done = { sessionId: "s", workspaceId: "ws", phase: "idle", attention: { terminal: { id: "t", kind: "completed" } } };
    const view = render(<Harness row={done} />);
    view.rerender(<Harness row={{ ...done, phase: "running" }} />);
    view.rerender(<Harness row={null} runtimeStatus="disconnected" />);
    view.rerender(<Harness row={done} />);
    view.rerender(<Harness row={{ ...done, phase: "running" }} />);
    view.rerender(<Harness row={null} />);
    const legacy = (data: object) => <Harness row={undefined}
      snapshot={{ sessionId: "old", stateVersion: 7, ...data } as ActivityCoordinatorInput["snapshot"]} />;
    view.rerender(legacy({ isStreaming: true }));
    view.rerender(legacy({ isStreaming: false }));
    view.rerender(legacy({ isStreaming: true }));
    view.rerender(legacy({ lastTurnOutcome: "interrupted", lastTurnError: false }));
    expect(notify).not.toHaveBeenCalled();
    expect(attention().unreadSessions).toBe(0);
    view.rerender(legacy({ isStreaming: true }));
    view.rerender(legacy({ lastTurnOutcome: "completed" }));
    expect(attention().unreadCompleted).toBe(1);
  });

  it("keeps read waits acknowledged across handoff, language changes and inbox eviction", () => {
    const notify = vi.fn();
    vi.stubGlobal("ompStudioChrome", { notify, syncAttention: vi.fn() });
    const pending = (id: string, kind = "approval") => ({
      sessionId: "s", workspaceId: "ws", phase: "waiting", waitKind: kind,
      attention: { wait: { id, kind } },
    });
    const view = render(<Harness row={pending("one")} />);
    for (let i = 0; i < 51; i++) activityHub.pushNotification({ kind: "download", title: String(i) });
    expect(attention()).toMatchObject({ unreadSessions: 1, unreadWaiting: 1 });
    activityHub.markSessionRead("s", null);
    view.rerender(<Harness key="new-owner" row={pending("one")} zh={false} />);
    expect(attention()).toMatchObject({ unreadSessions: 0, waitingCount: 1 });
    expect(notify).toHaveBeenCalledTimes(1);
    view.rerender(<Harness key="new-owner" row={pending("two")} />);
    expect(notify).toHaveBeenCalledTimes(2);
    activityHub.markAllRead();
    view.rerender(<Harness key="new-owner" row={pending("two")} />);
    expect(attention().unreadSessions).toBe(0);
    view.rerender(<Harness key="new-owner" row={pending("plan1", "plan")} />);
    expect(attention().unreadSessions).toBe(1);
    view.rerender(<Harness key="new-owner" row={{ sessionId: "s", workspaceId: "ws", phase: "running", attention: {} }} />);
    expect(attention().unreadSessions).toBe(0);
    view.rerender(<Harness key="new-owner" row={pending("plan2", "plan")} />);
    expect(attention().reminderSeq).toBe(4);
  });

  it("uses only the owning directory for a remote reminder and waits for its visible transcript to read it", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const notify = vi.fn();
    vi.stubGlobal("ompStudioChrome", { notify, syncAttention: vi.fn() });
    const getEntry = vi.fn().mockReturnValue({ title: "Remote build" });
    const getProject = vi.fn().mockReturnValue({ getEntry });
    const directory = { getProject };
    const row = { sessionId: "s", workspaceId: "ws-ssh", title: "Untitled session",
      phase: "waiting", attention: { wait: { kind: "plan", id: "review" } } };
    const ui = (viewed: string | null, zh: boolean) => <>
      <Harness row={row} directory={directory} targetId="ssh" zh={zh} />
      <Viewer targetId={viewed} />
    </>;
    const view = render(ui(null, true));
    expect(getProject).toHaveBeenCalledWith("ssh", "ws-ssh");
    expect(getEntry).toHaveBeenCalledWith("s");
    expect(attention().sessions[0]).toMatchObject({ targetId: "ssh", phase: "waiting", title: "Remote build" });
    view.rerender(ui(null, false));
    expect(attention().unreadWaiting).toBe(1);
    view.rerender(ui("ssh", true));
    expect(attention().unreadWaiting).toBe(0);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("counts PTY once, honors mute independently and leaves failed jobs in the inbox", () => {
    const notify = vi.fn();
    vi.stubGlobal("ompStudioChrome", { notify, syncAttention: vi.fn() });
    const wait = (id: string) => ({ sessionId: "s", workspaceId: "ws", phase: "running",
      attention: { ptyWaiting: true, wait: { id, kind: "pty", itemKey: "cmd" } } });
    updateAppSettings({ notifyPtyWait: false });
    const view = render(<Harness row={wait("1")} />);
    expect(attention()).toMatchObject({ unreadSessions: 1, waitingCount: 1, ptyWaitCount: 1 });
    activityHub.clearInbox();
    updateAppSettings({ notifyPtyWait: true, notifyDoNotDisturb: true });
    view.rerender(<Harness row={wait("2")} />);
    notifyBackgroundTaskEvent({ zh: true, sessionId: "s" }, { key: "build", label: "build", kind: "job", failed: true });
    expect(attention()).toMatchObject({ unreadSessions: 1, unreadWaiting: 1, reminderSeq: 2 });
    expect(notify).not.toHaveBeenCalled();
    updateAppSettings({ notifyDoNotDisturb: false });
    notifyBackgroundTaskEvent({ zh: true, sessionId: "s" }, { key: "service", label: "service", kind: "service", failed: true });
    view.rerender(<Harness row={wait("3")} />);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ kind: "pty", target: expect.objectContaining({ panel: "terminal", itemKey: "cmd" }) }));
  });

  it("defers cross-target navigation until the target navigator mounts and cancels cleanly on failure", () => {
    const localNav = vi.fn();
    const sshNav = vi.fn();
    const unregisterLocal = activityHub.registerNavigator({ targetId: null, navigate: localNav });

    const remoteTarget = { targetId: "ssh-1", workspaceId: "ws-r", sessionId: "s-r", route: "workbench", panel: "terminal" };
    const cancel = activityHub.deferNavigate(remoteTarget, "ssh-1");

    // Re-registering an outgoing local navigator before ssh-1 mounts must NOT replay or loop.
    unregisterLocal();
    const unregisterLocalAgain = activityHub.registerNavigator({ targetId: null, navigate: localNav });
    expect(localNav).not.toHaveBeenCalled();

    // Mounting the ssh-1 navigator drains the deferred target exactly once.
    unregisterLocalAgain();
    const unregisterSsh = activityHub.registerNavigator({ targetId: "ssh-1", navigate: sshNav });
    expect(sshNav).toHaveBeenCalledTimes(1);
    expect(sshNav).toHaveBeenCalledWith(remoteTarget);

    // Cancelling after a failed select() drops the pending navigation so a later mount won't fire it.
    const failedTarget = { targetId: "ssh-2", sessionId: "s-2", route: "workbench" };
    const cancelFailed = activityHub.deferNavigate(failedTarget, "ssh-2");
    cancelFailed();
    unregisterSsh();
    const ssh2Nav = vi.fn();
    const unregisterSsh2 = activityHub.registerNavigator({ targetId: "ssh-2", navigate: ssh2Nav });
    expect(ssh2Nav).not.toHaveBeenCalled();

    // Deferred panel focus request (for newly opened MDI document) is stored and consumed by id.
    activityHub.requestFocus({ kind: "panel", panel: "terminal", documentId: "doc-new", targetId: "ssh-1", sessionId: "s-r" });
    const req = activityHub.getFocusRequest();
    expect(req).toMatchObject({ kind: "panel", panel: "terminal", documentId: "doc-new" });
    activityHub.consumeFocusRequest(req!.id);
    expect(activityHub.getFocusRequest()).toBeNull();

    cancel();
    unregisterSsh2();
  });

  it("forwards targetId when clicking remote or local background tasks in ActivityCenter", () => {
    const navigated: unknown[] = [];
    const unregister = activityHub.registerNavigator({ navigate: (target) => navigated.push(target) });
    try {
      activityHub.setBackgroundTaskScope("ssh-1:ws-r:s-r", [{
        scopeKey: "ssh-1:ws-r:s-r",
        key: "job:remote-build:1",
        targetId: "ssh-1",
        sessionId: "s-r",
        workspaceId: "ws-r",
        label: "remote-build",
        kind: "job",
        state: "running",
        active: true,
        failed: false,
      }]);
      activityHub.setBackgroundTaskScope("local:ws-1:s-1", [{
        scopeKey: "local:ws-1:s-1",
        key: "service:local-dev",
        targetId: null,
        sessionId: "s-1",
        workspaceId: "ws-1",
        label: "local-dev",
        kind: "service",
        state: "ready",
        active: true,
        failed: false,
      }]);

      render(
        <PreviewModeProvider switchEnabled>
          <I18nProvider forcedLanguage="zh">
            <ActivityCenter />
          </I18nProvider>
        </PreviewModeProvider>,
      );

      const trigger = screen.getByRole("button", { name: "后台活动与通知" });
      expect(trigger.querySelector(".ac-trigger-badges")).toBeNull();
      fireEvent.click(trigger);
      expect(screen.getByText("后台任务与服务")).toBeTruthy();
      act(() => activityHub.setSessionScope("target:local", [
        { key: "target:local:s-1", sessionId: "s-1", workspaceId: "ws-1", targetId: null, title: "Local", phase: "running" },
      ]));
      expect(trigger.getAttribute("aria-label")).toContain("1 项运行中");
      expect(trigger.querySelector(".ac-trigger-badges")?.textContent).toBe("1");
      fireEvent.click(screen.getByText("remote-build"));
      expect(navigated[0]).toMatchObject({ targetId: "ssh-1", workspaceId: "ws-r", sessionId: "s-r", panel: "jobs", focusKind: "background-task", itemKey: "job:remote-build:1" });

      fireEvent.click(screen.getByRole("button", { name: /后台活动与通知/ }));
      fireEvent.click(screen.getByText("local-dev"));
      expect(navigated[1]).toMatchObject({ targetId: null, workspaceId: "ws-1", sessionId: "s-1", panel: "jobs", focusKind: "background-task", itemKey: "service:local-dev" });
    } finally {
      unregister();
    }
  });
});

describe("real update activity and ready reminders", () => {
  const ready = { phase: "ready" } as const;
  const transfer = { phase: "downloading", method: "full", receivedBytes: 40, totalBytes: 100 } as const;
  const runtime = { version: "18.0.0-studio.2" };

  function pushUpdate(app: Partial<ComponentUpdateState>, rt: Partial<ComponentUpdateState> = {},
    rollback: Pick<UnifiedUpdateSnapshot, "rollbackAppPending" | "rollbackAppVersion"> = {}) {
    act(() => receiveUnifiedUpdate({ schema: 2, checking: false, ...rollback,
      app: { component: "app", currentVersion: "1.0.0", version: "2.0.0", phase: "idle", ...app },
      runtime: { component: "runtime", phase: "idle", ...rt },
    }));
  }

  function mountUpdates(focused = true) {
    vi.spyOn(document, "hasFocus").mockReturnValue(focused);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const notify = vi.fn(async () => true), cancelUpdate = vi.fn(async () => {});
    const syncAttention = vi.fn(async (_snapshot: DesktopAttentionSnapshot) => {});
    const onShellAction = vi.fn((_listener: (action: DesktopShellAction) => void) => () => {});
    vi.stubGlobal("ompStudioChrome", { notify, cancelUpdate, syncAttention, onShellAction });
    const ui = (language: "zh" | "en") => (
      <PreviewModeProvider switchEnabled={false}>
        <I18nProvider forcedLanguage={language}><DesktopShellBridge /><ActivityCenter /><GlobalToastStack /></I18nProvider>
      </PreviewModeProvider>
    );
    const view = render(ui("zh"));
    const expectQuiet = () => {
      expect(document.querySelector(".toast")).toBeNull();
      expect(activityHub.getSnapshot().inbox).toHaveLength(0);
      expect(notify).not.toHaveBeenCalled();
    };
    return { notify, cancelUpdate, syncAttention, onShellAction, expectQuiet,
      language: (lang: "zh" | "en") => view.rerender(ui(lang)) };
  }

  const openCenter = () => fireEvent.click(screen.getByRole("button", { name: /后台活动与通知|Activity & notifications/i }));
  function cardButton(selector = ".ac-update-card-main") {
    const button = screen.getByRole("dialog").querySelector<HTMLButtonElement>(selector);
    expect(button, selector).toBeInstanceOf(HTMLButtonElement);
    return button!;
  }

  beforeEach(() => { __resetAppUpdateForTests(); closeAppUpdateDialog(); vi.useFakeTimers(); });
  afterEach(() => {
    cleanup(); // Unmount consumers before draining any transient Toast timers.
    vi.runAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals();
    closeAppUpdateDialog(); __resetAppUpdateForTests();
  });

  it("shows a cold ready transaction without announcing it and never lists a rollback as a new update", () => {
    const { expectQuiet } = mountUpdates();
    pushUpdate(ready); // First Main snapshot arrives after the bridge has mounted.
    openCenter();
    expect(activityHub.getSnapshot().updateProgress?.phase).toBe("ready");
    expect(cardButton().textContent).toMatch(/就绪/);
    expect(document.querySelector(".ac-update-cancel")).toBeNull();
    expectQuiet();
    fireEvent.click(cardButton());
    expect(isAppUpdateDialogOpen()).toBe(true);
    act(closeAppUpdateDialog);

    pushUpdate({ phase: "idle", version: undefined });
    pushUpdate({ ...ready, version: "0.9.0" }, {}, { rollbackAppPending: true, rollbackAppVersion: "0.9.0" });
    openCenter();
    expect(activityHub.getSnapshot().updateProgress).toBeNull();
    expect(document.querySelector(".ac-update-card-main")).toBeNull();
    expectQuiet();
  });

  it("translates both components on the mounted card and separates cancel from opening update details", () => {
    const { cancelUpdate, language, expectQuiet } = mountUpdates();
    pushUpdate(ready, { ...runtime, ...transfer });
    const trigger = screen.getByRole("button", { name: /后台活动与通知/ });
    expect(trigger.getAttribute("aria-label")).toMatch(/更新|下载/);
    fireEvent.click(trigger);
    const chinese = cardButton().textContent;
    expect(chinese).toMatch(/桌面应用.*就绪/u);
    expect(chinese).toMatch(/Runtime.*下载/u);
    language("en");
    expect(cardButton().textContent).toMatch(/Desktop app.*Ready/i);
    expect(cardButton().textContent).toMatch(/Runtime.*Downloading/i);
    language("zh");
    expect(cardButton().textContent).toBe(chinese);
    expect(activityHub.toDesktopAttentionSnapshot().progressRatio).toBeGreaterThan(0);

    fireEvent.click(cardButton(".ac-update-cancel"));
    expect(cancelUpdate).toHaveBeenCalledOnce();
    expect(isAppUpdateDialogOpen()).toBe(false);
    expect(screen.getByRole("dialog", { name: "后台活动与通知中心" })).toBeTruthy();
    pushUpdate(ready, { ...runtime, phase: "cancelled" });
    expect(activityHub.getSnapshot().updateProgress?.phase).not.toBe("ready");
    expect(activityHub.toDesktopAttentionSnapshot().progressRatio).toBeUndefined();
    expectQuiet();

    pushUpdate(ready, { ...runtime, ...transfer });
    fireEvent.click(cardButton());
    expect(isAppUpdateDialogOpen()).toBe(true);
    expect(screen.queryByRole("dialog", { name: "后台活动与通知中心" })).toBeNull();
    expect(cancelUpdate).toHaveBeenCalledOnce();
  });

  it("retains a partial failure for review, clears taskbar progress, and keeps an open dialog quiet on retry", () => {
    const { syncAttention, expectQuiet } = mountUpdates(false);
    pushUpdate(ready, { ...runtime, ...transfer });
    expect(syncAttention.mock.lastCall?.[0].progressRatio).toBeGreaterThan(0);
    pushUpdate(ready, { ...runtime, phase: "failed", errorStage: "prepare", message: "runtime.zip checksum mismatch" });
    expect(activityHub.getSnapshot().updateProgress?.phase).toBe("failed");
    expect(syncAttention.mock.lastCall?.[0].progressRatio).toBeUndefined();
    openCenter();
    expect(cardButton().textContent).toContain("runtime.zip checksum mismatch");
    expect(document.querySelector(".ac-update-cancel")).toBeNull();
    expectQuiet();
    fireEvent.click(cardButton());
    expect(isAppUpdateDialogOpen()).toBe(true);

    pushUpdate(ready, { ...runtime, ...transfer });
    expect(syncAttention.mock.lastCall?.[0].progressRatio).toBeGreaterThan(0);
    pushUpdate(ready, { ...runtime, ...ready });
    expect(activityHub.getSnapshot().updateProgress?.phase).toBe("ready");
    expect(syncAttention.mock.lastCall?.[0].progressRatio).toBeUndefined();
    act(closeAppUpdateDialog);
    expectQuiet();
  });

  it("does not replay a foreground ready reminder after the already-open update dialog closes", () => {
    const { expectQuiet } = mountUpdates();
    pushUpdate(transfer);
    act(openAppUpdateDialog);
    pushUpdate(ready);
    expect(activityHub.getSnapshot().updateProgress?.phase).toBe("ready");
    expectQuiet();
    act(closeAppUpdateDialog);
    pushUpdate(ready);
    expectQuiet();
  });

  it("routes a foreground ready transition to an actionable Toast and Inbox just once per version pair", () => {
    const { notify } = mountUpdates();
    pushUpdate(ready, { ...runtime, ...transfer });
    pushUpdate(ready, { ...runtime, ...ready });
    const { inbox } = activityHub.getSnapshot();
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ kind: "update", target: { focusKind: "app-update", itemKey: expect.stringContaining(runtime.version) } });
    fireEvent.click(screen.getByRole("button", { name: "查看更新" }));
    expect(isAppUpdateDialogOpen()).toBe(true);
    act(closeAppUpdateDialog);
    openCenter();
    fireEvent.click(screen.getByRole("tab", { name: /通知记录/ }));
    fireEvent.click(screen.getByText(inbox[0]!.title));
    expect(activityHub.getSnapshot().inbox[0]?.read).toBe(true);
    expect(isAppUpdateDialogOpen()).toBe(true);
    act(closeAppUpdateDialog);

    act(() => { vi.advanceTimersByTime(4 * 60 * 60 * 1000); });
    pushUpdate(ready, { ...runtime, ...transfer });
    pushUpdate(ready, { ...runtime, ...ready });
    expect(activityHub.getSnapshot().inbox).toHaveLength(1);
    expect(document.querySelector(".toast")).toBeNull();
    const newer = { version: "18.0.0-studio.3" };
    pushUpdate(ready, { ...newer, ...transfer });
    pushUpdate(ready, { ...newer, ...ready });
    expect(activityHub.getSnapshot().inbox).toHaveLength(2);
    expect(activityHub.getSnapshot().inbox[0]?.target?.itemKey).toContain(newer.version);
    expect(screen.getByRole("button", { name: "查看更新" })).toBeTruthy();
    expect(notify).not.toHaveBeenCalled();
  });

  it.each([false, true])("records a background update but only sends its OS deep link outside DND (DND=%s)", dnd => {
    const { notify, onShellAction } = mountUpdates(false);
    act(() => updateAppSettings({ notifyDoNotDisturb: dnd, notifyTaskDone: false }));
    pushUpdate(transfer);
    pushUpdate(ready);
    const target = { focusKind: "app-update", itemKey: "app:2.0.0" } as const;
    expect(activityHub.getSnapshot().inbox).toMatchObject([{ kind: "update", target }]);
    expect(document.querySelector(".toast")).toBeNull();
    if (dnd) {
      expect(notify).not.toHaveBeenCalled();
    } else {
      expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: "update", target }));
      expect(isAppUpdateDialogOpen()).toBe(false);
      act(() => onShellAction.mock.calls[0]![0]({ kind: "navigate", target }));
      expect(isAppUpdateDialogOpen()).toBe(true); // No MDI document navigator is mounted.
    }
  });

  it("never projects a retained ready or failed card's last ratio onto the taskbar", () => {
    for (const phase of ["downloading", "verifying", "applying", "ready", "failed"] as const) {
      activityHub.setUpdateProgress({ phase, label: "Update", ratio: 0.4 });
      expect(activityHub.toDesktopAttentionSnapshot().progressRatio).toBe(phase === "ready" || phase === "failed" ? undefined : 0.4);
    }
  });
});

describe("shared preview update", () => {
  function ExitPreview() {
    const mode = usePreviewMode();
    return <button onClick={() => mode.setPreview(false)}>Exit fixture</button>;
  }
  const ui = (lang: "zh" | "en") => <PreviewModeProvider switchEnabled><I18nProvider forcedLanguage={lang}>
    <AppUpdateDialogHost /><ActivityCenter /><DesktopShellBridge /><GlobalToastStack /><ExitPreview />
  </I18nProvider></PreviewModeProvider>;
  beforeEach(() => { vi.useFakeTimers(); closeAppUpdateDialog(); localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1"); });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("continues after dismissal, cancels from the card, then reopens from the ready Toast and Inbox without IPC", async () => {
    window.history.replaceState({}, "", "/?preview=1&marks=off");
    const prepareUpdates = vi.fn(), cancelUpdate = vi.fn(), notify = vi.fn();
    vi.stubGlobal("ompStudioChrome", { prepareUpdates, cancelUpdate, notify });
    const view = render(ui("zh"));
    const downloadInBackground = async () => {
      act(openAppUpdateDialog);
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "下载更新" })));
      fireEvent.click(screen.getByRole("button", { name: "后台下载" }));
      expect(isAppUpdateDialogOpen()).toBe(false);
    };
    await downloadInBackground();
    fireEvent.click(screen.getByRole("button", { name: /后台活动与通知/ }));
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(getPreviewUpdate().state.primaryPhase).toBe("available");
    expect(isAppUpdateDialogOpen()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /后台活动与通知/ }));
    await downloadInBackground();
    act(() => vi.advanceTimersByTime(600));
    view.rerender(ui("en"));
    expect(screen.getByRole("button", { name: /Activity & notifications/i }).getAttribute("aria-label")).toMatch(/Downloading.*%/i);
    view.rerender(ui("zh"));
    act(() => vi.advanceTimersByTime(1000));
    expect(getPreviewUpdate().inboxItems).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "查看更新" }));
    expect(screen.getByRole("button", { name: "重启更新" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "稍后提醒" }));
    fireEvent.click(screen.getByRole("button", { name: /后台活动与通知/ }));
    fireEvent.click(screen.getByRole("tab", { name: /通知记录/ }));
    fireEvent.click(screen.getByText("新版本更新已就绪"));
    expect(isAppUpdateDialogOpen()).toBe(true);
    expect(getPreviewUpdate().inboxItems[0]?.read).toBe(true);
    expect(document.body.textContent).not.toMatch(/演示|\bDemo\b/);
    expect(activityHub.getSnapshot().inbox).toHaveLength(0);
    for (const api of [prepareUpdates, cancelUpdate, notify]) expect(api).not.toHaveBeenCalled();
  });

  it("drops outstanding timers when leaving preview, not when closing its dialog", async () => {
    render(ui("en"));
    act(openAppUpdateDialog);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Download update" })));
    fireEvent.click(screen.getByRole("button", { name: "Download in background" }));
    expect(getPreviewUpdate().state.downloading).toBe(true);
    fireEvent.click(screen.getByText("Exit fixture"));
    act(() => vi.advanceTimersByTime(3000));
    expect(getPreviewUpdate()).toMatchObject({ state: { primaryPhase: "available" }, toast: null, inboxItems: [] });
  });
});

describe("DesktopShellBridge preference sync", () => {
  it("hydrates from Main getShellPrefs on startup and avoids loopback setShellPrefs on tray toggle-dnd", async () => {
    let shellActionHandler: ((action: { kind: "toggle-dnd"; enabled: boolean }) => void) | undefined;
    const setShellPrefsMock = vi.fn(async (p) => p);
    const getShellPrefsMock = vi.fn(async () => ({
      closeWindowBehavior: "quit" as const,
      taskbarBadges: true,
      taskbarProgress: true,
      taskbarFlash: true,
      trayShowSessions: true,
      notifyDoNotDisturb: true,
      notifyPolicy: "unfocused" as const,
      notifySound: false,
      notifyPtyWait: true,
      notifyDownloads: true,
    }));
    const prevChrome = globalThis.ompStudioChrome;
    globalThis.ompStudioChrome = {
      ...(prevChrome ?? {}),
      getShellPrefs: getShellPrefsMock,
      setShellPrefs: setShellPrefsMock,
      onShellAction: (cb: (action: unknown) => void) => {
        shellActionHandler = cb as typeof shellActionHandler;
        return () => { shellActionHandler = undefined; };
      },
    } as typeof globalThis.ompStudioChrome;

    try {
      render(
        <I18nProvider forcedLanguage="zh">
          <DesktopShellBridge />
        </I18nProvider>,
      );

      await waitFor(() => expect(getAppSettings().notifyDoNotDisturb).toBe(true));
      expect(getAppSettings().closeWindowBehavior).toBe("quit");
      expect(getAppSettings().taskbarProgress).toBe(true);
      expect(setShellPrefsMock).not.toHaveBeenCalled();

      act(() => {
        shellActionHandler?.({ kind: "toggle-dnd", enabled: false });
      });
      expect(getAppSettings().notifyDoNotDisturb).toBe(false);
      expect(setShellPrefsMock).not.toHaveBeenCalled();
    } finally {
      globalThis.ompStudioChrome = prevChrome;
    }
  });
});

describe("GlobalToastStack", () => {
  it("stacks multiple concurrent ToastHosts, dedupes [A, B, A, B] without index drift, and invokes host onDismiss on action click", () => {
    const clicked = vi.fn();
    const dismissed = vi.fn();

    function HostWrapper() {
      const [msg, setMsg] = useState<string | null>("Second notice");
      const [tick, setTick] = useState(0);
      return (
        <>
          <button type="button" onClick={() => setTick((t) => t + 1)}>rerender-{tick}</button>
          <ToastHost message="First notice" onDismiss={() => {}} />
          <ToastHost
            message={msg}
            action={{ label: "View", onClick: clicked }}
            onDismiss={() => {
              dismissed();
              setMsg(null);
            }}
          />
        </>
      );
    }

    render(
      <>
        <GlobalToastStack />
        <HostWrapper />
      </>,
    );

    expect(screen.getByText("First notice")).toBeTruthy();
    expect(screen.getByText("Second notice")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "View" }));
    expect(clicked).toHaveBeenCalledOnce();
    expect(dismissed).toHaveBeenCalledOnce();
    expect(screen.queryByText("Second notice")).toBeNull();

    // Host state was cleared, so re-rendering must not resurrect the dismissed toast.
    fireEvent.click(screen.getByRole("button", { name: "rerender-0" }));
    expect(screen.queryByText("Second notice")).toBeNull();

    // Alternating duplicate messages [A, B, A, B] must keep both A and B once each in newest order.
    act(() => {
      pushGlobalToast({ message: "Toast A", icon: "bell" });
      pushGlobalToast({ message: "Toast B", icon: "bell" });
      pushGlobalToast({ message: "Toast A", icon: "bell" });
      pushGlobalToast({ message: "Toast B", icon: "bell" });
    });
    expect(screen.getAllByText("Toast A")).toHaveLength(1);
    expect(screen.getAllByText("Toast B")).toHaveLength(1);
  });
});

describe("LocalSettings taskbar & notification controls", () => {
  it("renders taskbar & notification preferences, switches zh -> en -> zh, and sends test notification", async () => {
    const notifyMock = vi.fn(async () => true);
    const setShellPrefsMock = vi.fn(async (p) => p);
    const prevChrome = globalThis.ompStudioChrome;
    globalThis.ompStudioChrome = {
      ...(prevChrome ?? {}),
      notify: notifyMock,
      setShellPrefs: setShellPrefsMock,
    } as typeof globalThis.ompStudioChrome;

    try {
      const makeCtl = (): SettingsCtl => ({
        preview: false,
        app: getAppSettings(),
        updateApp: (patch) => { updateAppSettings(patch); },
        resetApp: (keys) => {
          const patch: Record<string, unknown> = {};
          for (const key of keys) patch[key] = DEFAULT_APP_SETTINGS[key];
          updateAppSettings(patch);
        },
        approvalMode: undefined,
        setApprovalMode: () => {},
      });

      const ui = (lang: "zh" | "en") => (
        <PreviewModeProvider switchEnabled>
          <I18nProvider forcedLanguage={lang}>
            <GlobalToastStack />
            <LocalSettings ctl={makeCtl()} section="general" />
          </I18nProvider>
        </PreviewModeProvider>
      );

      const view = render(ui("zh"));
      expect(screen.getByText("任务栏与系统托盘")).toBeTruthy();
      expect(screen.getByText("系统通知")).toBeTruthy();
      expect(screen.getByRole("switch", { name: "未读对话角标" })).toBeTruthy();

      fireEvent.click(screen.getByRole("switch", { name: "免打扰模式" }));
      expect(getAppSettings().notifyDoNotDisturb).toBe(true);
      expect(setShellPrefsMock).toHaveBeenCalled();

      view.rerender(ui("en"));
      expect(screen.getByText("Taskbar & System Tray")).toBeTruthy();
      expect(screen.getByRole("switch", { name: "Unread conversation badges" })).toBeTruthy();
      expect(screen.getByRole("switch", { name: "Do Not Disturb" }).getAttribute("aria-checked")).toBe("true");

      fireEvent.click(screen.getByRole("button", { name: "Send Test Notification" }));
      await waitFor(() => expect(notifyMock).toHaveBeenCalledWith(expect.objectContaining({ kind: "system", force: true })));

      view.rerender(ui("zh"));
      expect(screen.getByRole("switch", { name: "免打扰模式" }).getAttribute("aria-checked")).toBe("true");
    } finally {
      globalThis.ompStudioChrome = prevChrome;
    }
  });
});
