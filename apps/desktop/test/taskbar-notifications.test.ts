/**
 * Headless behavior tests for the unified Desktop notification service,
 * cross-platform OS taskbar controller, upgraded dynamic tray, and shell prefs.
 */

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { describe, test } from "node:test";

import {
  DEFAULT_DESKTOP_SHELL_PREFS,
  EMPTY_ATTENTION_SNAPSHOT,
  type DesktopAttentionSnapshot,
  type DesktopShellAction,
} from "../src/chrome-notify-shared.js";
import {
  DesktopNotificationService,
  type NotificationCreateOptions,
  type NotificationLike,
} from "../src/notification-service.js";
import { handleMainWindowClose } from "../src/platform/app-lifecycle.js";
import {
  computeTaskbarVisualState,
  createTaskbarController,
  type ProgressBarMode,
  type TaskbarElectronSurface,
} from "../src/platform/taskbar.js";
import { renderTaskbarOverlayPng, stampBgraStatusDot } from "../src/platform/taskbar-icons.js";
import { readDesktopShellPrefsSync, writeDesktopShellPrefs } from "../src/shell-prefs-store.js";
import {
  createAppTray,
  formatTrayTooltip,
  trayHintShown,
  type MenuItemTemplate,
  type NativeImageLike,
  type TrayElectronSurface,
  type TrayLike,
} from "../src/tray.js";

class FakeNotification implements NotificationLike {
  readonly listeners = new Map<string, Array<() => void>>();
  shown = false;
  closed = false;
  constructor(readonly options: NotificationCreateOptions) {}
  once(event: "click" | "close", listener: () => void): void {
    const list = this.listeners.get(event) ?? [];
    list.push(listener);
    this.listeners.set(event, list);
  }
  show(): void { this.shown = true; }
  close(): void { this.closed = true; }
  trigger(event: "click" | "close"): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) listener();
  }
}

describe("DesktopNotificationService", () => {
  test("smart policy suppresses active-session popups, alerts on background urgent items, and routes clicks", () => {
    let focused = true;
    let now = 10_000;
    const created: FakeNotification[] = [];
    const actions: DesktopShellAction[] = [];
    let activated = 0;

    const service = new DesktopNotificationService({
      isSupported: () => true,
      createNotification: (opts) => {
        const n = new FakeNotification(opts);
        created.push(n);
        return n;
      },
      isAppFocused: () => focused,
      onActivateWindow: () => { activated += 1; },
      onShellAction: (action) => actions.push(action),
      now: () => now,
    });

    // Focused + staring at the same session -> no OS popup.
    assert.equal(service.notify({
      kind: "taskDone",
      title: "Done",
      activeSession: true,
      target: { workspaceId: "ws-1", sessionId: "s-1" },
    }), false);
    assert.equal(created.length, 0);

    // Focused on another session + urgent confirm -> fires OS popup.
    assert.equal(service.notify({
      kind: "confirm",
      title: "Approval needed",
      body: "npm test",
      dedupeKey: "ask:s-2:i-1:1",
      activeSession: false,
      target: { workspaceId: "ws-1", sessionId: "s-2", focusKind: "interaction" },
    }), true);
    assert.equal(created.length, 1);

    // Clicking the notification activates main window and sends navigate deep-link.
    created[0]!.trigger("click");
    assert.equal(activated, 1);
    assert.deepEqual(actions, [{
      kind: "navigate",
      target: { workspaceId: "ws-1", sessionId: "s-2", focusKind: "interaction" },
    }]);

    // Multi-session concurrent dedupe: s-3 is not blocked by s-2, while repeating s-2 IS blocked.
    assert.equal(service.notify({
      kind: "confirm",
      title: "Approval needed",
      dedupeKey: "ask:s-2:i-1:1",
      activeSession: false,
      target: { sessionId: "s-2" },
    }), false);
    assert.equal(service.notify({
      kind: "confirm",
      title: "Approval needed (other)",
      dedupeKey: "ask:s-3:i-2:1",
      activeSession: false,
      target: { sessionId: "s-3" },
    }), true);
    assert.equal(created.length, 2);

    // Unfocused -> taskDone fires normally; DND pauses non-system popups; force overrides DND.
    focused = false;
    now += 5_000;
    assert.equal(service.notify({ kind: "taskDone", title: "Finished", target: { sessionId: "s-1" } }), true);
    assert.equal(service.notify({ kind: "backgroundTask", title: "Job failed" }), false);
    assert.equal(service.notify({ kind: "longTask", title: "Still running" }), false);
    service.setPrefs({ ...DEFAULT_DESKTOP_SHELL_PREFS, notifyDoNotDisturb: true });
    now += 5_000;
    assert.equal(service.notify({ kind: "taskDone", title: "Muted", target: { sessionId: "s-1" } }), false);
    assert.equal(service.notify({ kind: "system", title: "Test", force: true }), true);
  });

  test("update notices respect DND and focus policy, and clicking opens the staged update", () => {
    let focused = true, now = 10_000;
    const popups: FakeNotification[] = [];
    const clicks: Array<"activate" | DesktopShellAction> = [];
    const service = new DesktopNotificationService({
      isSupported: () => true,
      isAppFocused: () => focused,
      now: () => now,
      createNotification: opts => { const popup = new FakeNotification(opts); popups.push(popup); return popup; },
      onActivateWindow: () => clicks.push("activate"),
      onShellAction: action => clicks.push(action),
    });
    const target = { focusKind: "app-update", itemKey: "app:2.0.0|runtime:18.0.0-studio.2" } as const;
    const notify = () => service.notify({ kind: "update", title: "Update ready", activeSession: false, target });

    assert.equal(notify(), false, "smart policy leaves foreground updates to the app");
    focused = false;
    service.setPrefs({ ...DEFAULT_DESKTOP_SHELL_PREFS, notifyDoNotDisturb: true });
    assert.equal(notify(), false, "even an unfocused update respects DND");
    assert.equal(popups.length, 0);

    service.setPrefs(DEFAULT_DESKTOP_SHELL_PREFS);
    assert.equal(notify(), true);
    assert.equal(popups[0]?.shown, true);
    assert.deepEqual(clicks, []);
    popups[0]!.trigger("click");
    assert.deepEqual(clicks, ["activate", { kind: "navigate", target }]);

    now += 60_000; // A later notice, outside the service's storm cooldown.
    focused = true;
    service.setPrefs({ ...DEFAULT_DESKTOP_SHELL_PREFS, notifyPolicy: "always" });
    assert.equal(notify(), true);
    assert.equal(popups[1]?.shown, true);
  });

  test("only Main-originated downloads are mirrored into the inbox", () => {
    const created: FakeNotification[] = [];
    const actions: DesktopShellAction[] = [];
    const service = new DesktopNotificationService({
      isSupported: () => true,
      createNotification: (opts) => { const n = new FakeNotification(opts); created.push(n); return n; },
      isAppFocused: () => false,
      onActivateWindow: () => {},
      onShellAction: (action) => actions.push(action),
    });

    assert.equal(service.notify({ kind: "pty", title: "Input", target: { sessionId: "s-pty" } }), true);
    assert.equal(service.notifyDownloadComplete({ id: "dl-1", name: "report.pdf", sessionId: "s-1" }), true);
    assert.equal(created.length, 2);
    assert.equal(actions.filter((a) => a.kind === "notification-record").length, 1);

    // Turning off notifyDownloads suppresses OS popup while still mirroring to inbox.
    service.setPrefs({ ...DEFAULT_DESKTOP_SHELL_PREFS, notifyDownloads: false });
    assert.equal(service.notifyDownloadComplete({ id: "dl-2", name: "archive.zip" }), false);
    assert.equal(created.length, 2);
    assert.equal(actions.filter((a) => a.kind === "notification-record").length, 2);
  });

  test("PTY waits honor focus and settings and route distinct cycles to the terminal", () => {
    const created: FakeNotification[] = [];
    const actions: DesktopShellAction[] = [];
    const service = new DesktopNotificationService({
      isSupported: () => true,
      createNotification: opts => { const n = new FakeNotification(opts); created.push(n); return n; },
      isAppFocused: () => true,
      onActivateWindow: () => {},
      onShellAction: action => actions.push(action),
    });
    const target = { targetId: "ssh", sessionId: "s-bg", route: "workbench", panel: "terminal", focusKind: "pty", itemKey: "tc-bg" } as const;
    const input = { kind: "pty", title: "Input", target } as const;
    assert.equal(service.notify({ ...input, activeSession: true }), false);
    assert.equal(service.notify({ ...input, dedupeKey: "wait:1" }), true);
    assert.equal(service.notify({ ...input, dedupeKey: "wait:1" }), false);
    assert.equal(service.notify({ ...input, dedupeKey: "wait:2" }), true);
    created[0]!.trigger("click");
    assert.deepEqual(actions, [{ kind: "navigate", target }]);
    service.setPrefs({ ...DEFAULT_DESKTOP_SHELL_PREFS, notifyPtyWait: false });
    assert.equal(service.notify(input), false);
  });
});

describe("TaskbarController & PNG icons", () => {
  function fakeSurface(): { surface: TaskbarElectronSurface; log: string[] } {
    const log: string[] = [];
    return {
      log,
      surface: {
        setOverlayIcon(png, desc) { log.push(png ? `overlay:${desc}` : "overlay:clear"); },
        setProgressBar(value, mode: ProgressBarMode) { log.push(`progress:${mode}:${value}`); },
        flashFrame(flag) { log.push(`flash:${flag}`); },
        setBadgeCount(count) { log.push(`badgeCount:${count}`); },
        setDockBadge(text) { log.push(`dockBadge:${text}`); },
        bounceDock(type) { log.push(`bounce:${type}`); },
      },
    };
  }

  test("background jobs alone do not activate the running overlay or progress bar", () => {
    const state = (runningCount: number) => computeTaskbarVisualState({
      attention: { ...EMPTY_ATTENTION_SNAPSHOT, runningCount, backgroundJobCount: 3 },
      prefs: { ...DEFAULT_DESKTOP_SHELL_PREFS, taskbarProgress: true },
      focused: false,
      locale: "en",
    });
    assert.equal(state(0).overlay, null);
    assert.equal(state(0).progressMode, "none");
    assert.equal(state(2).overlay, null);
    assert.equal(state(2).progressMode, "indeterminate");
  });

  test("only unread conversations drive the overlay, with waiting taking priority", () => {
    const running: DesktopAttentionSnapshot = { ...EMPTY_ATTENTION_SNAPSHOT, runningCount: 2 };
    const focusedRunning = computeTaskbarVisualState({
      attention: running,
      prefs: DEFAULT_DESKTOP_SHELL_PREFS,
      focused: true,
      locale: "zh",
    });
    assert.equal(focusedRunning.overlay, null);
    assert.equal(focusedRunning.progressMode, "none");

    const unfocusedRunning = computeTaskbarVisualState({
      attention: running,
      prefs: DEFAULT_DESKTOP_SHELL_PREFS,
      focused: false,
      locale: "zh",
    });
    assert.equal(unfocusedRunning.overlay, null);
    assert.equal(unfocusedRunning.progressMode, "none");

    // Waiting takes priority over running and error.
    const waiting = computeTaskbarVisualState({
      attention: { ...EMPTY_ATTENTION_SNAPSHOT, runningCount: 2, waitingCount: 1, errorCount: 1, unreadSessions: 3, unreadWaiting: 1, unreadErrors: 1, unreadCompleted: 1 },
      prefs: DEFAULT_DESKTOP_SHELL_PREFS,
      focused: false,
      locale: "en",
    });
    assert.equal(waiting.overlay?.tone, "waiting");
    assert.equal(waiting.progressMode, "paused");
    assert.equal(waiting.badgeLabel, "3");

    // Disabling badges while enabling taskbarProgress preserves running/determinate progress even alongside waiting/error.
    const progressOnlyRunning = computeTaskbarVisualState({
      attention: { ...EMPTY_ATTENTION_SNAPSHOT, runningCount: 2, waitingCount: 1 },
      prefs: { ...DEFAULT_DESKTOP_SHELL_PREFS, taskbarBadges: false, taskbarProgress: true },
      focused: true,
      locale: "en",
    });
    assert.equal(progressOnlyRunning.overlay, null);
    assert.equal(progressOnlyRunning.badgeCount, 0);
    assert.equal(progressOnlyRunning.progressMode, "indeterminate");
    assert.equal(progressOnlyRunning.progressValue, 2);

    const progressOnlyDownload = computeTaskbarVisualState({
      attention: { ...EMPTY_ATTENTION_SNAPSHOT, errorCount: 1, progressRatio: 0.45 },
      prefs: { ...DEFAULT_DESKTOP_SHELL_PREFS, taskbarBadges: false, taskbarProgress: true },
      focused: true,
      locale: "en",
    });
    assert.equal(progressOnlyDownload.overlay, null);
    assert.equal(progressOnlyDownload.progressMode, "normal");
    assert.equal(progressOnlyDownload.progressValue, 0.45);
  });

  test("removing update progress clears an already visible taskbar bar", () => {
    const { surface, log } = fakeSurface();
    const controller = createTaskbarController({ platform: "win32", surface, locale: "en" });
    controller.setAttention({ ...EMPTY_ATTENTION_SNAPSHOT, progressRatio: 0.45 });
    controller.setAttention({ ...EMPTY_ATTENTION_SNAPSHOT, unreadCount: 1 });
    assert.deepEqual(log.filter(entry => entry.startsWith("progress:")), ["progress:normal:0.45", "progress:none:-1"]);
  });

  test("Windows controller flashes once on unfocused interrupt and clears flash on focus", () => {
    const { surface, log } = fakeSurface();
    const ctl = createTaskbarController({ platform: "win32", surface, locale: "en" });
    ctl.setFocused(false);
    log.length = 0;

    const pending = { ...EMPTY_ATTENTION_SNAPSHOT, waitingCount: 1, ptyWaitCount: 1, unreadSessions: 1, unreadWaiting: 1, reminderSeq: 1 };
    ctl.setAttention(pending);
    ctl.setAttention({ ...pending, errorCount: 5 });
    assert.equal(log.filter(entry => entry === "flash:true").length, 1);
    assert.ok(log.some((entry) => entry.startsWith("overlay:1 unread conversation")));
    assert.ok(log.includes("progress:paused:1"));
    assert.ok(log.includes("flash:true"));

    log.length = 0;
    ctl.setFocused(true);
    assert.ok(log.includes("flash:false"));
  });

  test("Linux counts silently during DND and clears read reminders despite live failures", () => {
    const { surface, log } = fakeSurface();
    const ctl = createTaskbarController({ platform: "linux", surface, locale: "en",
      initialPrefs: { ...DEFAULT_DESKTOP_SHELL_PREFS, notifyDoNotDisturb: true } });
    ctl.setFocused(false);
    const active = { ...EMPTY_ATTENTION_SNAPSHOT, waitingCount: 1, errorCount: 3, reminderSeq: 1 };
    ctl.setAttention({ ...active, unreadSessions: 1, unreadCompleted: 1 });
    assert.ok(log.includes("badgeCount:1"));
    assert.ok(!log.includes("flash:true"));
    ctl.setAttention(active);
    assert.equal(log.filter(entry => entry.startsWith("badgeCount")).at(-1), "badgeCount:0");
  });

  test("macOS controller uses Dock badge and informational bounce", () => {
    const { surface, log } = fakeSurface();
    const ctl = createTaskbarController({ platform: "darwin", surface, locale: "en" });
    ctl.setFocused(false);
    log.length = 0;

    ctl.setAttention({ ...EMPTY_ATTENTION_SNAPSHOT, unreadSessions: 2, unreadErrors: 2, reminderSeq: 1 });
    assert.ok(log.includes("dockBadge:2"));
    assert.ok(log.includes("bounce:informational"));
  });

  test("taskbar overlay PNG encoder emits valid 32x32 PNG signature and BGRA dot stamper modifies corner pixels", () => {
    const png = renderTaskbarOverlayPng("waiting", 3);
    assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    // IHDR width and height at bytes 16..23
    assert.equal(png.readUInt32BE(16), 32);
    assert.equal(png.readUInt32BE(20), 32);
    const completedDot = renderTaskbarOverlayPng("completed", 0);
    assert.equal(completedDot.readUInt32BE(16), 32);
    assert.equal(completedDot.readUInt32BE(20), 32);
    const blank = new Uint8Array(16 * 16 * 4);
    const stamped = stampBgraStatusDot(blank, 16, 16, "error");
    assert.equal(stamped.length, blank.length);
    assert.ok(stamped.some((b) => b > 0));
  });
});

describe("Enhanced Tray, closeWindowBehavior, and shell-prefs persistence", () => {
  test("dynamic tray updates tooltip, lists waiting sessions first, toggles DND, and uses modern first-hide notify", async () => {
    const persistRoot = await mkdtemp(path.join(tmpdir(), "omp-tray-modern-"));
    try {
      const openedSessions: string[] = [];
      const dndChanges: boolean[] = [];
      const firstHideNotices: string[] = [];
      let menuItems: readonly MenuItemTemplate[] = [];
      let toolTip = "";
      let macTitle = "";

      const image: NativeImageLike = { isEmpty: () => false };
      const fakeTray: TrayLike = {
        setToolTip(t) { toolTip = t; },
        setContextMenu(m) { menuItems = (m as { template: readonly MenuItemTemplate[] }).template; },
        setTitle(t) { macTitle = t; },
        on() {},
        displayBalloon() { throw new Error("should not call legacy displayBalloon when onFirstHideNotify is provided"); },
        isDestroyed: () => false,
        destroy() {},
      };
      const electron: TrayElectronSurface = {
        createImageFromPath: () => image,
        buildMenu: (template) => ({ template }),
        createTrayFromImage: () => fakeTray,
      };

      const tray = createAppTray({
        electron,
        iconPath: "icon.ico",
        persistRoot,
        locale: "zh",
        platform: "win32",
        onOpen: () => {},
        onQuit: () => {},
        onNewChat: () => {},
        onOpenSession: (session) => openedSessions.push(session.sessionId),
        onToggleDnd: (enabled) => dndChanges.push(enabled),
        onFirstHideNotify: (copy) => firstHideNotices.push(copy.title),
      });
      assert.ok(tray);

      tray.setAttention?.({
        ...EMPTY_ATTENTION_SNAPSHOT,
        runningCount: 1,
        waitingCount: 1,
        sessions: [
          { sessionId: "s-run", workspaceId: "ws-1", title: "Running job", workspaceName: "app", phase: "running" },
          { sessionId: "s-wait", workspaceId: "ws-2", title: "Needs approval", workspaceName: "api", phase: "waiting", waitKind: "approval" },
        ],
      });

      assert.equal(toolTip, formatTrayTooltip("zh", { ...EMPTY_ATTENTION_SNAPSHOT, runningCount: 1, waitingCount: 1 }));
      assert.match(toolTip, /1 项待处理.*1 项运行中/u);
      // Waiting session appears right after summary row (index 1), ahead of running session (index 2).
      assert.match(menuItems[1]?.label ?? "", /待审批.*Needs approval/u);
      menuItems[1]?.click?.();
      assert.deepEqual(openedSessions, ["s-wait"]);

      tray.setAttention?.({
        ...EMPTY_ATTENTION_SNAPSHOT,
        unreadSessions: 1, unreadCompleted: 1, reminderSeq: 1,
        sessions: [{ sessionId: "s-done", targetId: "remote", workspaceId: "ws", title: "Result", phase: "completed" }],
      });
      assert.match(toolTip, /1 个对话有新提醒/u);
      assert.match(menuItems[1]?.label ?? "", /已完成.*Result/u);
      menuItems[1]?.click?.();
      assert.deepEqual(openedSessions, ["s-wait", "s-done"]);

      const dndItem = menuItems.find((item) => item.type === "checkbox");
      assert.ok(dndItem);
      assert.equal(dndItem.checked, false);
      dndItem.click?.();
      assert.deepEqual(dndChanges, [true]);

      tray.notifyHiddenToTray?.();
      tray.notifyHiddenToTray?.();
      assert.equal(firstHideNotices.length, 1);
      for (let i = 0; i < 50 && !trayHintShown(persistRoot); i += 1) {
        await new Promise((r) => setImmediate(r));
      }
      assert.equal(trayHintShown(persistRoot), true);
      void macTitle;
    } finally {
      await rm(persistRoot, { recursive: true, force: true });
    }
  });

  test("dynamic tray refreshes menu when session beyond index 5 changes priority or label after sorting", async () => {
    const persistRoot = await mkdtemp(path.join(tmpdir(), "omp-tray-sort-"));
    try {
      let menuBuilds = 0;
      let menuItems: readonly MenuItemTemplate[] = [];
      const image: NativeImageLike = { isEmpty: () => false };
      const fakeTray: TrayLike = {
        setToolTip() {},
        setContextMenu(m) {
          menuBuilds += 1;
          menuItems = (m as { template: readonly MenuItemTemplate[] }).template;
        },
        on() {},
        displayBalloon() {},
        isDestroyed: () => false,
        destroy() {},
      };
      const electron: TrayElectronSurface = {
        createImageFromPath: () => image,
        buildMenu: (template) => ({ template }),
        createTrayFromImage: () => fakeTray,
      };
      const tray = createAppTray({
        electron,
        iconPath: "icon.ico",
        persistRoot,
        locale: "en",
        platform: "win32",
        onOpen: () => {},
        onQuit: () => {},
        onOpenSession: () => {},
      });
      assert.ok(tray);

      const fiveRunning = Array.from({ length: 5 }, (_, i) => ({
        sessionId: `s-run-${i}`,
        workspaceId: "ws-1",
        title: `Run ${i}`,
        phase: "running" as const,
      }));
      tray.setAttention?.({
        ...EMPTY_ATTENTION_SNAPSHOT,
        runningCount: 5,
        waitingCount: 1,
        sessions: [
          ...fiveRunning,
          { sessionId: "s-6", workspaceId: "ws-2", title: "Sixth initial", phase: "waiting", waitKind: "approval" },
        ],
      });
      assert.match(menuItems[1]?.label ?? "", /Sixth initial/);
      const buildsBeforeUpdate = menuBuilds;

      // Keep counts and indices 0..4 identical while updating the 6th (waiting) session's title.
      tray.setAttention?.({
        ...EMPTY_ATTENTION_SNAPSHOT,
        runningCount: 5,
        waitingCount: 1,
        sessions: [
          ...fiveRunning,
          { sessionId: "s-6", workspaceId: "ws-2", title: "Sixth updated", phase: "waiting", waitKind: "plan" },
        ],
      });
      assert.equal(menuBuilds, buildsBeforeUpdate + 1);
      assert.match(menuItems[1]?.label ?? "", /\[Plan\] Sixth updated/);
    } finally {
      await rm(persistRoot, { recursive: true, force: true });
    }
  });

  test("handleMainWindowClose honors closeWindowBehavior='quit' on Windows", () => {
    const events: string[] = [];
    handleMainWindowClose(
      { preventDefault() { events.push("prevent"); } },
      {
        platform: "win32",
        quitting: false,
        closeToTray: true,
        closeWindowBehavior: "quit",
        hasFloatingWindows: false,
        hide() { events.push("hide"); },
        requestQuit() { events.push("quit"); },
      },
    );
    assert.deepEqual(events, ["prevent", "quit"]);
  });

  test("shell prefs store round-trips persisted settings", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "omp-shell-prefs-"));
    try {
      assert.deepEqual(readDesktopShellPrefsSync(dir), DEFAULT_DESKTOP_SHELL_PREFS);
      const next = { ...DEFAULT_DESKTOP_SHELL_PREFS, closeWindowBehavior: "quit" as const, notifyDoNotDisturb: true, taskbarProgress: true };
      await writeDesktopShellPrefs(dir, next);
      assert.deepEqual(readDesktopShellPrefsSync(dir), next);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
