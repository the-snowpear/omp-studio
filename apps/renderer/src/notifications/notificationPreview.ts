/**
 * Preview fixtures for the Global Activity & Notification Center.
 *
 * Strictly display-only demo data: clicking demo entries updates local preview
 * state without invoking Host or mutating real user settings.
 */

import type { ActivityHubSnapshot } from "./activityStore";

export function createPreviewActivitySnapshot(zh: boolean): ActivityHubSnapshot {
  const now = Date.now();
  const iso = (minutesAgo: number): string => new Date(now - minutesAgo * 60_000).toISOString();

  return {
    sessions: [
      {
        key: "preview:s-wait",
        sessionId: "preview-s-wait",
        workspaceId: "preview-ws-web",
        title: zh ? "重构系统通知与任务栏状态" : "Refactor taskbar & system notifications",
        workspaceName: "omp-studio",
        phase: "waiting",
        waitKind: "approval",
        startedAt: now - 3 * 60_000,
      },
      {
        key: "preview:s-plan",
        sessionId: "preview-s-plan",
        workspaceId: "preview-ws-api",
        title: zh ? "数据库迁移方案评审" : "Database migration plan review",
        workspaceName: "billing-service",
        phase: "waiting",
        waitKind: "plan",
        startedAt: now - 6 * 60_000,
      },
      {
        key: "preview:s-run",
        sessionId: "preview-s-run",
        workspaceId: "preview-ws-web",
        title: zh ? "补充回归测试与性能采样" : "Add regression tests & perf sampling",
        workspaceName: "omp-studio",
        phase: "running",
        startedAt: now - 95_000,
      },
    ],
    backgroundTasks: [
      {
        scopeKey: "preview",
        key: "service:dev:vite",
        sessionId: "preview-s-run",
        workspaceId: "preview-ws-web",
        label: "vite dev",
        kind: "service",
        state: "ready",
        active: true,
        failed: false,
        previewUrl: "http://127.0.0.1:5173",
        startedAt: now - 14 * 60_000,
      },
      {
        scopeKey: "preview",
        key: "job:build-check",
        sessionId: "preview-s-wait",
        workspaceId: "preview-ws-web",
        label: "npm run check -- --fast",
        kind: "job",
        state: "running",
        active: true,
        failed: false,
        startedAt: now - 42_000,
      },
      {
        scopeKey: "preview",
        key: "service:worker:one",
        sessionId: "preview-s-plan",
        workspaceId: "preview-ws-api",
        label: "worker-queue",
        kind: "service",
        state: "exited",
        active: false,
        failed: true,
        startedAt: now - 18 * 60_000 - 35_000,
        endedAt: now - 18 * 60_000,
      },
    ],
    inbox: [
      {
        id: "preview-n-1",
        kind: "confirm",
        title: zh ? "等待审批 · omp-studio" : "Approval required · omp-studio",
        body: zh ? "「重构系统通知与任务栏状态」正在等待确认：运行 npm test" : "“Refactor taskbar & system notifications” is waiting for approval: npm test",
        workspaceName: "omp-studio",
        sessionTitle: zh ? "重构系统通知与任务栏状态" : "Refactor taskbar & system notifications",
        occurredAt: iso(1),
        read: false,
      },
      {
        id: "preview-n-2",
        kind: "taskDone",
        title: zh ? "任务已完成 · billing-service" : "Task completed · billing-service",
        body: zh ? "「修复 Webhook 重试幂等」已完成当前回合" : "“Fix webhook retry idempotency” finished its turn",
        workspaceName: "billing-service",
        sessionTitle: zh ? "修复 Webhook 重试幂等" : "Fix webhook retry idempotency",
        occurredAt: iso(5),
        read: false,
      },
      {
        id: "preview-n-3",
        kind: "pty",
        title: zh ? "终端等待输入 · omp-studio" : "Terminal waiting for input · omp-studio",
        body: "git push origin feat/notifications",
        workspaceName: "omp-studio",
        occurredAt: iso(12),
        read: true,
      },
      {
        id: "preview-n-4",
        kind: "backgroundTask",
        title: zh ? "后台服务异常 · billing-service" : "Background service failed · billing-service",
        body: zh ? "服务 worker-queue 异常退出（退出码 1）" : "Service worker-queue exited with code 1",
        workspaceName: "billing-service",
        occurredAt: iso(18),
        read: true,
      },
    ],
    unreadCount: 2,
    unreadSessions: 2,
    runningCount: 1,
    waitingCount: 2,
    errorCount: 1,
    backgroundJobCount: 2,
    ptyWaitCount: 0,
    updateProgress: null,
    focusedSessionId: undefined,
    focusedTargetId: undefined,
  };
}
