/** @vitest-environment jsdom */

import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import type { ResidentSessionRow, SessionId, WorkspaceId } from "@omp-studio/client-contract";
import { AppSidebar } from "../App";
import { DockProvider } from "../dock/DockContext";
import { WORKBENCH_PANELS } from "../panels/registry";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";

vi.mock("../TerminalPane", () => ({ TerminalPane: () => null }));

afterEach(() => {
  cleanup();
  window.localStorage.removeItem(PREVIEW_MODE_STORAGE_KEY);
});

const workspaceId = "workspace-a" as WorkspaceId;

const entryOf = (sessionId: string, title: string, lastTurnError = false) => ({
  historyId: `history-${sessionId}`,
  threadId: `thread-${sessionId}`,
  environmentId: "environment-a",
  sessionId: sessionId as SessionId,
  title,
  startedAt: "2026-12-04T04:00:00.000Z",
  lastActiveAt: "2026-12-04T05:00:00.000Z",
  messageCount: 3,
  status: "active" as const,
  ...(lastTurnError ? { lastTurnError: true } : {}),
});

const residentOf = (
  sessionId: string,
  phase: ResidentSessionRow["phase"],
  lastTurnError?: boolean,
): ResidentSessionRow => ({
  sessionId: sessionId as SessionId,
  workspaceId,
  phase,
  pendingMessages: 0,
  lastActivityAt: "2026-12-04T05:00:00.000Z",
  ...(lastTurnError === undefined ? {} : { lastTurnError }),
});

function renderSidebar(options: {
  preview?: boolean;
  language?: "zh" | "en";
  entries?: ReturnType<typeof entryOf>[];
  residents?: ResidentSessionRow[];
  projectThreadLimits?: Record<string, number>;
}) {
  window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, options.preview ? "1" : "0");
  const client = {
    query: vi.fn(),
    command: vi.fn(),
    subscribe: vi.fn(() => () => undefined),
    bootstrap: vi.fn(),
    close: vi.fn(),
  } as unknown as ComponentProps<typeof AppSidebar>["client"];

  const build = (current: typeof options) => {
    const entries = current.entries ?? [];
    const state = {
      loading: false,
      route: "workbench",
      events: [],
      model: {
        workspaces: {
          workspaces: [{ workspaceId, name: "omp-studio", lastOpenedAt: "2026-12-04T00:00:00.000Z", active: true }],
          activeWorkspaceId: workspaceId,
        },
      },
      clientState: {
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
        entities: {
          snapshot: null,
          telemetry: null,
          btw: null,
          residents: {
            residents: current.residents ?? [],
            generatedAt: "2026-12-04T05:00:00.000Z",
          },
        },
        interaction: { pending: null },
        commands: {},
        ui: {},
      },
    } as unknown as ComponentProps<typeof AppSidebar>["state"];

    const chrome = {
      collapsed: false,
      skillsOpen: false,
      explorerOpen: false,
      projectListExpanded: true,
      expandedProjects: new Set([`local:${workspaceId}`]),
      projectHistories: {
        [String(workspaceId)]: {
          status: "ready",
          requestedLimit: 6,
          model: { entries, total: entries.length },
        },
      },
      provisionalThreads: [],
      activeProvisionalSessionId: undefined,
      theme: "light",
      sidebarWidth: 272,
      splitRatio: 0.46,
      selectedHistoryId: null,
      selectedProject: null,
      skillsEnabledCount: 0,
      previewProjectId: "p1",
      previewThreadId: "t0",
      projectThreadLimits: current.projectThreadLimits ?? {},
      hiddenPreviewThreads: new Set<string>(),
      onSelectProvisionalThread: () => undefined,
      onArchiveProvisionalThread: () => undefined,
      onLoadMoreThreads: () => undefined,
    } as unknown as ComponentProps<typeof AppSidebar>["chrome"];

    return (
      <I18nProvider forcedLanguage={current.language ?? "zh"}>
        <PreviewModeProvider switchEnabled>
          <DockProvider definitions={WORKBENCH_PANELS}>
            <AppSidebar
              state={state}
              chrome={chrome}
              client={client}
              onRoute={() => undefined}
              onOpenAppUpdateDialog={() => undefined}
            />
          </DockProvider>
        </PreviewModeProvider>
      </I18nProvider>
    );
  };

  const rendered = render(build(options));
  return {
    container: rendered.container,
    rerender: (next: typeof options) => rendered.rerender(build(next)),
  };
}

describe("AppSidebar API-error icon indicator", () => {
  it("shows the error icon instead of the completed chip when a running session stops with an API error, and clears on retry/success", () => {
    const entries = [entryOf("s1", "API 会话"), entryOf("s2", "正常会话")];
    const view = renderSidebar({
      entries,
      residents: [residentOf("s1", "running", false), residentOf("s2", "idle", false)],
    });

    expect(view.container.querySelectorAll(".t-spin")).toHaveLength(1);
    expect(view.container.querySelectorAll(".t-err")).toHaveLength(0);

    // Running → idle with API error: shows red error icon, does NOT show "本轮已结束".
    view.rerender({
      entries,
      residents: [residentOf("s1", "idle", true), residentOf("s2", "idle", false)],
    });
    const errorIcons = view.container.querySelectorAll(".t-err");
    expect(errorIcons).toHaveLength(1);
    expect(errorIcons[0]?.getAttribute("aria-label")).toBe("API 报错停止");
    expect(errorIcons[0]?.getAttribute("data-tip")).toBe("API 报错停止");
    expect(view.container.querySelector(".t-wait")).toBeNull();

    // Retry starts: spinner replaces error icon.
    view.rerender({
      entries,
      residents: [residentOf("s1", "running", false), residentOf("s2", "idle", false)],
    });
    expect(view.container.querySelectorAll(".t-spin")).toHaveLength(1);
    expect(view.container.querySelectorAll(".t-err")).toHaveLength(0);

    // Retry succeeds: error stays cleared even if catalog still has stale lastTurnError.
    view.rerender({
      entries: [entryOf("s1", "API 会话", true), entryOf("s2", "正常会话")],
      residents: [residentOf("s1", "idle", false), residentOf("s2", "idle", false)],
    });
    expect(view.container.querySelectorAll(".t-err")).toHaveLength(0);
    expect(view.container.querySelector(".t-wait")?.textContent).toBe("本轮已结束");
  });

  it("shows the error icon for persisted errored sessions and updates tooltip text across zh -> en -> zh", () => {
    const entries = [entryOf("s-err", "离线报错会话", true)];
    const view = renderSidebar({ entries, residents: [], language: "zh" });

    expect(view.container.querySelector(".t-err")?.getAttribute("aria-label")).toBe("API 报错停止");
    expect(view.container.querySelector(".t-err")?.getAttribute("data-tip")).toBe("API 报错停止");

    view.rerender({ entries, residents: [], language: "en" });
    expect(view.container.querySelector(".t-err")?.getAttribute("aria-label")).toBe("Stopped due to API error");
    expect(view.container.querySelector(".t-err")?.getAttribute("data-tip")).toBe("Stopped due to API error");

    view.rerender({ entries, residents: [], language: "zh" });
    expect(view.container.querySelector(".t-err")?.getAttribute("aria-label")).toBe("API 报错停止");
  });

  it("shows the error icon in preview mode when expanded", () => {
    const view = renderSidebar({
      preview: true,
      language: "zh",
      projectThreadLimits: { p1: 12 },
    });
    const icon = view.container.querySelector(".t-err");
    expect(icon).not.toBeNull();
    expect(icon?.getAttribute("data-tip")).toBe("API 报错停止");
    expect(icon?.closest(".thread-row")?.classList.contains("has-error")).toBe(true);
    // Hover action buttons remain accessible on errored rows.
    const row = icon?.closest(".thread-row");
    expect(row?.querySelector(".t-actions")).not.toBeNull();
    fireEvent.mouseEnter(row!);
    expect(row?.querySelector(".t-err")).not.toBeNull();
  });
});
