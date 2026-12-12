/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import type { EnvironmentId, HistoryEntryId, SessionHistoryEntry, SessionId, ThreadId, WorkspaceId } from "@omp-studio/client-contract";
import { AppSidebar } from "../App";
import { DockProvider } from "../dock/DockContext";
import { WORKBENCH_PANELS } from "../panels/registry";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { __resetForkTreeForTests } from "./forkTree";

vi.mock("../TerminalPane", () => ({ TerminalPane: () => null }));

afterEach(() => {
  cleanup();
  window.localStorage.removeItem(PREVIEW_MODE_STORAGE_KEY);
  __resetForkTreeForTests();
});

type Props = ComponentProps<typeof AppSidebar>;
const workspaceId = "workspace-a" as WorkspaceId;

function entry(id: string, title: string, forkedFrom?: string): SessionHistoryEntry {
  return {
    historyId: `history-${id}` as HistoryEntryId,
    threadId: `thread-${id}` as ThreadId,
    environmentId: "env-1" as EnvironmentId,
    sessionId: `session-${id}` as SessionId,
    title,
    startedAt: "2026-12-01T00:00:00.000Z",
    lastActiveAt: "2026-12-01T00:00:00.000Z",
    messageCount: 4,
    status: "active",
    ...(forkedFrom ? { forkedFromSessionId: `session-${forkedFrom}` as SessionId } : {}),
  };
}

// Newest first, the way the catalog lists them: forks are younger than their source.
const entries = [entry("b", "分叉乙", "source"), entry("a", "分叉甲", "source"), entry("source", "源会话")];

const state = {
  loading: false,
  route: "workbench",
  events: [],
  model: { workspaces: { workspaces: [{ workspaceId, name: "omp-studio", lastOpenedAt: "2026-12-01T00:00:00.000Z", active: true }], activeWorkspaceId: workspaceId } },
} as unknown as Props["state"];

function chrome(overrides: Record<string, unknown> = {}): Props["chrome"] {
  return {
    collapsed: false,
    skillsOpen: false,
    explorerOpen: false,
    expandedProjects: new Set([String(workspaceId), "p1"]),
    provisionalThreads: [],
    activeProvisionalSessionId: undefined,
    sidebarWidth: 272,
    splitRatio: 0.46,
    selectedHistoryId: null,
    selectedProject: null,
    skillsEnabledCount: 0,
    previewProjectId: "p1",
    previewThreadId: "t0",
    projectThreadLimits: {},
    hiddenPreviewThreads: new Set<string>(),
    projectHistories: { [String(workspaceId)]: { status: "ready", requestedLimit: 6, model: { entries, total: 5 } } },
    ...overrides,
  } as unknown as Props["chrome"];
}

const client = { query: vi.fn(), command: vi.fn(), subscribe: vi.fn(() => () => undefined), bootstrap: vi.fn(), close: vi.fn() } as unknown as Props["client"];

function sidebar(props: Props["chrome"]) {
  return <I18nProvider forcedLanguage="zh">
    <PreviewModeProvider switchEnabled><DockProvider definitions={WORKBENCH_PANELS}>
      <AppSidebar state={state} chrome={props} client={client} onRoute={() => undefined} onOpenAppUpdateDialog={() => undefined} />
    </DockProvider></PreviewModeProvider>
  </I18nProvider>;
}

function renderSidebar(props: Props["chrome"], preview = false) {
  window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, preview ? "1" : "0");
  return render(sidebar(props));
}

const row = (name: RegExp) => screen.getByRole("button", { name }).closest(".thread-row") as HTMLElement;
const nestedUnder = (name: RegExp) => row(name).closest(".fork-kids")?.parentElement?.querySelector(":scope > .thread-row .t-scroll")?.textContent;
const titles = () => [...document.querySelectorAll(".thread .t-scroll")].map(title => title.textContent);
const openMenu = (name: RegExp) => { fireEvent.contextMenu(row(name), { clientX: 40, clientY: 60 }); return screen.getByRole("menu"); };

describe("AppSidebar fork tree", () => {
  it("nests forks under their source and folds them into it", () => {
    renderSidebar(chrome());

    expect(titles()).toEqual(["源会话", "分叉乙", "分叉甲"]);
    expect(nestedUnder(/分叉甲/)).toBe("源会话");
    expect(screen.getByRole("button", { name: /分叉甲/ }).getAttribute("aria-description")).toBe("分叉自「源会话」");
    expect(screen.getByText("+2")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "收起分叉" }));
    expect(titles()).toEqual(["源会话"]);
    expect(screen.getByRole("img", { name: "已收起 2 个分叉" })).toBeTruthy();
    // Folded rows are there to open, not to load: the count of unloaded rows stays put.
    expect(screen.getByText("+2")).toBeTruthy();

    fireEvent.click(within(openMenu(/源会话/)).getByRole("menuitem", { name: "展开分叉（2）" }));
    expect(titles()).toEqual(["源会话", "分叉乙", "分叉甲"]);
  });

  it("moves a fork out of its family and back in from the row menu", () => {
    // Six rows fit before "load more"; an open family takes one of them, so
    // all five others stay in view. 分叉甲 sorts last: once moved out it must
    // stay beside its family rather than sink past the load-more row.
    const others = [1, 2, 3, 4, 5].map(n => entry(`other-${n}`, `其他会话${n}`));
    const page = [entries[0]!, ...others, entries[2]!, entries[1]!];
    renderSidebar(chrome({ projectHistories: { [String(workspaceId)]: { status: "ready", requestedLimit: 8, model: { entries: page, total: 8 } } } }));
    expect(titles()).toEqual(["源会话", "分叉乙", "分叉甲", ...others.map(other => other.title)]);

    fireEvent.click(within(openMenu(/分叉甲/)).getByRole("menuitem", { name: "移出「源会话」" }));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(nestedUnder(/分叉甲/)).toBeUndefined();
    expect(row(/分叉甲/).hasAttribute("data-fork-arrive")).toBe(true);
    expect(nestedUnder(/分叉乙/)).toBe("源会话");
    expect(titles().slice(0, 4)).toEqual(["源会话", "分叉乙", "分叉甲", "其他会话1"]);

    fireEvent.click(within(openMenu(/分叉甲/)).getByRole("menuitem", { name: "移回「源会话」" }));
    expect(nestedUnder(/分叉甲/)).toBe("源会话");
  });

  it("opens a fold when the operator goes to a fork inside it, and leaves their own fold alone", () => {
    const view = renderSidebar(chrome());
    fireEvent.click(screen.getByRole("button", { name: "收起分叉" }));
    expect(screen.queryByRole("button", { name: /分叉甲/ })).toBeNull();

    view.rerender(sidebar(chrome({ selectedHistoryId: "history-a" })));
    expect(row(/分叉甲/).querySelector(".thread.active")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "收起分叉" }));
    expect(screen.queryByRole("button", { name: /分叉甲/ })).toBeNull();
  });

  it("shows the demo fork family in preview", () => {
    renderSidebar(chrome(), true);

    expect(nestedUnder(/上游同步：只改文档/)).toBe("跟踪上游 pi-web 更新到 omp-web");
    expect(nestedUnder(/上游同步：补回退步骤/)).toBe("上游同步：只改文档");
  });
});
