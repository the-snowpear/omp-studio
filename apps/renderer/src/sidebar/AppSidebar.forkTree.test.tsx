/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import type { EnvironmentId, HistoryEntryId, SessionHistoryEntry, SessionId, ThreadId, WorkspaceId } from "@omp-studio/client-contract";
import { AppSidebar } from "../App";
import { DockProvider } from "../dock/DockContext";
import { WORKBENCH_PANELS } from "../panels/registry";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { __resetComposerDraftBooksForTests, sessionComposerDraftBook } from "../composer/draftStore";
import { snapshotFromText } from "../composer/serialize";
import { __resetForkTreeForTests, forkTreeMemory, layoutForks } from "./forkTree";

vi.mock("../TerminalPane", () => ({ TerminalPane: () => null }));

afterEach(() => {
  cleanup();
  window.localStorage.removeItem(PREVIEW_MODE_STORAGE_KEY);
  __resetForkTreeForTests();
  __resetComposerDraftBooksForTests();
  vi.mocked(client.query).mockReset();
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
    ...(forkedFrom ? { parentSessionId: `session-${forkedFrom}` as SessionId } : {}),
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
    expandedProjects: new Set([`local:${workspaceId}`, "p1"]),
    provisionalThreads: [],
    activeProvisionalSessionId: undefined,
    sidebarWidth: 272,
    splitRatio: 0.46,
    selectedHistoryId: null,
    selectedProject: null,
    skillsEnabledCount: 0,
    previewProjectId: "p1", projectListExpanded: true,
    previewThreadId: "t0",
    projectThreadLimits: {},
    hiddenPreviewThreads: new Set<string>(),
    projectHistories: { [String(workspaceId)]: { status: "ready", requestedLimit: 6, model: { entries, total: 5 } } },
    ...overrides,
  } as unknown as Props["chrome"];
}

const client = { query: vi.fn(), command: vi.fn(), subscribe: vi.fn(() => () => undefined), bootstrap: vi.fn(), close: vi.fn() } as unknown as Props["client"];

function sidebar(props: Props["chrome"], language: "zh" | "en" = "zh") {
  return <I18nProvider forcedLanguage={language}>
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
const titles = () => [...document.querySelectorAll(".thread-row .t-scroll")].map(title => title.textContent);
const openMenu = (name: RegExp) => { fireEvent.contextMenu(row(name), { clientX: 40, clientY: 60 }); return screen.getByRole("menu"); };
const history = (page: SessionHistoryEntry[], total = page.length) => ({
  [workspaceId]: { status: "ready", requestedLimit: 6, model: { entries: page, total } },
});

describe("AppSidebar fork tree", () => {
  it("nests forks under their source and folds them into it", () => {
    renderSidebar(chrome());

    expect(titles()).toEqual(["源会话", "分叉乙", "分叉甲"]);
    expect(nestedUnder(/分叉甲/)).toBe("源会话");
    expect(screen.getByRole("button", { name: /分叉甲/ }).getAttribute("aria-description")).toBe("分叉自「源会话」");
    expect(screen.getByText("+2")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "收起分叉" }));
    expect(titles()).toEqual(["源会话"]);
    expect(screen.getByRole("button", { name: "已收起 2 个分叉" })).toBeTruthy();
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

    view.rerender(sidebar(chrome({ activeDraftId: "blank" })));
    view.rerender(sidebar(chrome({ selectedHistoryId: "history-a" })));
    expect(row(/分叉甲/).querySelector(".thread.active")).not.toBeNull();
  });

  it("reveals the whole path when a detached grandchild moves back into a folded tree", () => {
    const page = [entry("leaf", "孙会话", "a"), entries[1]!, entries[2]!];
    renderSidebar(chrome({ projectHistories: history(page), selectedHistoryId: "history-leaf" }));
    fireEvent.click(within(openMenu(/孙会话/)).getByRole("menuitem", { name: /移出/ }));
    fireEvent.click(within(row(/源会话/)).getByRole("button", { name: "收起分叉" }));
    expect(nestedUnder(/孙会话/)).toBeUndefined();
    fireEvent.click(within(openMenu(/孙会话/)).getByRole("menuitem", { name: /移回/ }));
    expect(nestedUnder(/孙会话/)).toBe("分叉甲");
    expect(row(/孙会话/).querySelector(".thread.active")).not.toBeNull();
  });

  it("keeps a fork nested after it pushes its source off the first page", async () => {
    const others = Array.from({ length: 5 }, (_, n) => entry(String(n), `Other ${n}`));
    const source = entries[2]!;
    forkTreeMemory(false).recordFork(null, workspaceId, "session-a", source.sessionId!);
    const view = renderSidebar(chrome({
      projectHistories: history([...others, source]),
      provisionalThreads: [{ workspaceId, sessionId: "session-a", title: "分叉甲", submitted: true }],
    }));
    expect(nestedUnder(/分叉甲/)).toBe("源会话");
    vi.mocked(client.query).mockResolvedValueOnce({ entries: [source], total: 1 });
    view.rerender(sidebar(chrome({ projectHistories: history([entries[1]!, ...others], 7) })));
    await waitFor(() => expect(nestedUnder(/分叉甲/)).toBe("源会话"));
    expect(client.query).toHaveBeenCalledWith("history.list", { workspaceId, sessionId: source.sessionId, status: "active", limit: 1 });
    expect(titles()).toHaveLength(7);
    expect(document.querySelector(".load-more")).toBeNull();
  });

  it("restores the source of an edited, never-sent fork after restart", async () => {
    const book = sessionComposerDraftBook(null, false);
    await book.hydrateMetadata();
    book.set("draft-x", snapshotFromText("First"), { kind: "new-chat", workspaceId, forkedFromSessionId: "session-source" });
    book.bindSession("draft-x", "session-empty");
    book.set("session-empty", snapshotFromText("Edited"));
    await book.flush();
    __resetComposerDraftBooksForTests({ preservePersistence: true });
    await sessionComposerDraftBook(null, false).hydrateMetadata();
    renderSidebar(chrome());
    expect(nestedUnder(/Edited/)).toBe("源会话");
  });

  it("keeps a manual fold when an off-page ancestor is resolved again on refresh", async () => {
    const page = history([entries[1]!], 2);
    const current = chrome({ projectHistories: page, selectedHistoryId: "history-a" });
    vi.mocked(client.query).mockResolvedValue({ entries: [entries[2]!], total: 1 });
    const view = renderSidebar(current);
    fireEvent.click(await screen.findByRole("button", { name: "收起分叉" }));
    view.rerender(sidebar(chrome({
      selectedHistoryId: "history-a", projectHistories: { [workspaceId]: { ...page[workspaceId], status: "loading" } },
    })));
    expect(titles()).toEqual(["源会话"]);
    vi.mocked(client.query).mockResolvedValue({ entries: [entry("source", "新标题")], total: 1 });
    view.rerender(sidebar(current));
    await waitFor(() => expect(titles()).toEqual(["新标题"]));
    expect(screen.getByRole("button", { name: "展开分叉（1）" })).toBeTruthy();
  });

  it("isolates folded, detached and provisional rows by project and execution target", () => {
    const memory = forkTreeMemory(false);
    const items = [...entries, entry("new", "新分叉")];
    const rows = (target: string | null, project: string) => layoutForks(items, {
      sessionIdOf: item => item.sessionId, listedSourceOf: item => item.parentSessionId,
      isActive: () => false, rankOf: () => 3,
    }, memory.snapshot(), 6, target, project).rows;
    memory.recordFork(null, workspaceId, "session-new", "session-source");
    const root = rows(null, workspaceId)[0]!;
    expect(root.children).toHaveLength(3);
    memory.detach(root.children[1]!.key!);
    memory.toggleFolded(root.key!);
    expect(rows(null, workspaceId)[0]!.children).toHaveLength(0);
    for (const other of [rows("ssh-a", workspaceId), rows(null, "workspace-b")]) {
      expect(other[0]!.children.map(row => row.item.title)).toEqual(["分叉乙", "分叉甲"]);
      expect(other[1]!.item.title).toBe("新分叉");
    }
  });

  it.each([false, true])("keeps a fold across live language changes (preview=%s)", preview => {
    const view = renderSidebar(chrome(), preview);
    const fold = screen.getAllByRole("button", { name: "收起分叉" })[0]!;
    fireEvent.click(fold);
    view.rerender(sidebar(chrome(), "en"));
    expect(screen.getByRole("button", { name: /Show forks/, expanded: false })).toBe(fold);
    view.rerender(sidebar(chrome()));
    expect(screen.getByRole("button", { name: /展开分叉/, expanded: false })).toBe(fold);
  });

  it("opens only the selected local path and keeps all children through fold, detach and restore", () => {
    const onSelectThread = vi.fn();
    const source = entries[2]!;
    const path = (leafId: string, firstPrompt: string, isActive = false) => ({
      leafId, branchId: leafId, sessionId: source.sessionId!, depth: 1,
      lastActiveAt: source.lastActiveAt, firstPrompt, isActive,
    });
    const left = path("left", "Left path", true), right = path("right", "Right path");
    const owner = { ...source, branches: [left, right, { ...left, sessionId: entries[0]!.sessionId!, firstPrompt: "Duplicate" }] };
    const page = [{ ...entries[0]!, originLeafId: "right" }, entries[1]!, owner];
    const props = chrome({ projectHistories: history(page), onSelectThread });
    const view = renderSidebar(props);
    expect(nestedUnder(/分叉乙/)).toBe("Right path");
    expect(nestedUnder(/分叉甲/)).toBe("源会话");
    expect(titles()).toEqual(["源会话", "Left path", "Right path", "分叉乙", "分叉甲"]);
    fireEvent.click(screen.getByRole("button", { name: /预览历史路径.*Right path/ }));
    expect(onSelectThread).not.toHaveBeenCalled();
    view.rerender(sidebar(props, "en"));
    fireEvent.click(screen.getByRole("button", { name: "Switch to this path" }));
    expect(onSelectThread).toHaveBeenCalledWith(owner, workspaceId, right, "switch");
    view.rerender(sidebar(props));
    fireEvent.click(within(openMenu(/分叉乙/)).getByRole("menuitem", { name: /移出/ }));
    expect(nestedUnder(/分叉乙/)).toBeUndefined();
    fireEvent.click(within(row(/源会话/)).getByRole("button", { name: "收起分叉" }));
    fireEvent.click(within(openMenu(/分叉乙/)).getByRole("menuitem", { name: /移回/ }));
    expect(nestedUnder(/分叉乙/)).toBe("Right path");
    fireEvent.click(within(row(/预览历史路径.*Right path/)).getByRole("button", { name: "收起分叉" }));
    expect(screen.queryByRole("button", { name: /分叉乙/ })).toBeNull();
    view.rerender(sidebar({ ...props, selectedHistoryId: entries[0]!.historyId }));
    expect(nestedUnder(/分叉乙/)).toBe("Right path");
    expect(document.querySelector(".load-more")).toBeNull();
    fireEvent.click(within(openMenu(/预览历史路径.*Right path/)).getByRole("menuitem", { name: "从此路径分叉" }));
    expect(onSelectThread).toHaveBeenLastCalledWith(owner, workspaceId, right, "fork");
  });

  it("keeps history-only rows compact and localizes untitled paths before double click", () => {
    const source = entries[2]!;
    const owner = { ...source, branches: ["active", "alternative"].map((id, i) => ({
      leafId: id, branchId: id, depth: 1, lastActiveAt: source.lastActiveAt, firstPrompt: i ? " " : "Active", isActive: !i,
    })) };
    const props = chrome({ projectHistories: history([owner]), onSelectThread: vi.fn() });
    const view = renderSidebar(props);
    expect(titles()).toEqual(["源会话"]);
    fireEvent.click(screen.getByRole("button", { name: "已收起 2 个分叉" }));
    expect(props.onSelectThread).not.toHaveBeenCalled();
    expect(titles()).toEqual(["源会话", "Active", "分支 2"]);
    view.rerender(sidebar({ ...props, selectedHistoryId: source.historyId }, "en"));
    fireEvent.doubleClick(screen.getByRole("button", { name: /Preview path.*Branch 2/ }));
    expect(props.onSelectThread).toHaveBeenCalledWith(owner, workspaceId, owner.branches[1], "switch");
  });

  it("shows the demo fork family in preview", () => {
    renderSidebar(chrome(), true);

    expect(nestedUnder(/上游同步：只改文档/)).toBe("先跑一遍测试再合并 v0.8.1");
    expect(nestedUnder(/上游同步：补回退步骤/)).toBe("上游同步：只改文档");
  });
});
