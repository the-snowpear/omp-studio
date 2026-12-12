/** @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import type { ResidentSessionPhase, SessionId, WorkspaceId } from "@omp-studio/client-contract";
import { AppSidebar } from "./AppSidebar";
import { __resetComposerDraftBooksForTests, sessionComposerDraftBook } from "../composer/draftStore";
import { snapshotFromText } from "../composer/serialize";
import { emptySnapshot } from "../composer/types";
import { DockProvider } from "../dock/DockContext";
import { I18nProvider } from "../i18n";
import { WORKBENCH_PANELS } from "../panels/registry";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { getPreviewProjects } from "../preview/fixtures";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";

vi.mock("../TerminalPane", () => ({ TerminalPane: () => null }));

afterEach(() => {
  cleanup();
  __resetComposerDraftBooksForTests();
  localStorage.clear();
  vi.restoreAllMocks();
});

const workspaceId = "workspace-a" as WorkspaceId;
const entry = (id: string, title: string) => ({
  historyId: `history-${id}`, threadId: `thread-${id}`, environmentId: "environment-a",
  sessionId: id as SessionId, title, startedAt: "2026-12-01T00:00:00.000Z",
  lastActiveAt: "2026-12-01T00:00:00.000Z", messageCount: 1, status: "active" as const,
});
type SidebarOptions = {
  entries?: ReturnType<typeof entry>[];
  phases?: Record<string, ResidentSessionPhase>;
  total?: number;
  limit?: number;
  activeDraftId?: string;
  activeSessionId?: SessionId;
  preview?: boolean;
  language?: "zh" | "en";
};

function renderSidebar(initial: SidebarOptions = {}) {
  const preview = initial.preview ?? false;
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, preview ? "1" : "0");
  const onSelectDraft = vi.fn(), onDiscardDraft = vi.fn(), onLoadMoreThreads = vi.fn();
  const client = {
    query: vi.fn(async () => ({ entries: [], total: 0 })), command: vi.fn(),
    subscribe: vi.fn(() => () => undefined), bootstrap: vi.fn(), close: vi.fn(),
  } as unknown as ComponentProps<typeof AppSidebar>["client"];
  let options = initial;
  const element = () => {
    const entries = options.entries ?? [entry("session-a", "Saved conversation")];
    const state = {
      loading: false, route: "workbench", events: [],
      model: { workspaces: { workspaces: [{ workspaceId, name: "Draft project", active: true, lastOpenedAt: "2026-12-01T00:00:00.000Z" }], activeWorkspaceId: workspaceId } },
      clientState: {
        connection: {}, interaction: { pending: null }, commands: {}, ui: {},
        entities: { snapshot: null, residents: { generatedAt: "2026-12-01T00:00:00.000Z", residents: Object.entries(options.phases ?? {}).map(([sessionId, phase]) => ({
          sessionId, workspaceId, phase, pendingMessages: 0, lastActivityAt: "2026-12-01T00:00:00.000Z",
          ...(phase === "waiting" ? { waitKind: "approval" } : {}),
        })) } },
      },
    } as unknown as ComponentProps<typeof AppSidebar>["state"];
    const chrome = {
      collapsed: false, skillsOpen: false, explorerOpen: false,
      expandedProjects: new Set([options.preview ? getPreviewProjects(true)[0]!.id : `local:${workspaceId}`]),
      projectHistories: { [workspaceId]: { status: "ready", requestedLimit: 6, model: { entries, total: options.total ?? entries.length } } },
      provisionalThreads: [], activeProvisionalSessionId: options.activeSessionId,
      activeDraftId: options.activeDraftId, theme: "light", sidebarWidth: 272, splitRatio: 0.46,
      selectedHistoryId: `history-${options.activeSessionId ?? "session-a"}`, selectedProject: null,
      skillsEnabledCount: 0, previewProjectId: getPreviewProjects(true)[0]!.id, previewThreadId: "t0",
      projectThreadLimits: { [`local:${workspaceId}`]: options.limit ?? 6, [getPreviewProjects(true)[0]!.id]: 30 }, hiddenPreviewThreads: new Set<string>(),
      projectShellAction: null, onSelectDraft, onDiscardDraft, onLoadMoreThreads,
    } as unknown as ComponentProps<typeof AppSidebar>["chrome"];
    return <I18nProvider forcedLanguage={options.language ?? "zh"}>
      <PreviewModeProvider switchEnabled><DockProvider definitions={WORKBENCH_PANELS}>
        <AppSidebar state={state} chrome={chrome} client={client} onRoute={() => undefined} onOpenAppUpdateDialog={() => undefined} />
      </DockProvider></PreviewModeProvider>
    </I18nProvider>;
  };
  const rendered = render(element());
  return {
    ...rendered, onSelectDraft, onDiscardDraft, onLoadMoreThreads,
    update(patch: Partial<SidebarOptions>) { options = { ...options, ...patch }; rendered.rerender(element()); },
    rows: () => [...rendered.container.querySelectorAll<HTMLElement>(".thread-row")],
  };
}

describe("AppSidebar draft trailing states", () => {
  it("immediately replaces the active history row time with an accessible draft icon, then restores the time when cleared", () => {
    const view = renderSidebar();
    const book = sessionComposerDraftBook(null, false);
    const row = view.rows()[0]!;
    expect(row.querySelector(".thread.active")).not.toBeNull();
    expect(row.querySelector(".t-meta:not(.is-draft)")).not.toBeNull();
    act(() => book.set("session-a", snapshotFromText("a"), { workspaceId }));
    const icon = within(row).getByRole("img", { name: "有未发送草稿" });
    expect(icon.className).toBe("t-meta is-draft");
    expect(icon.hasAttribute("data-tip")).toBe(false);
    expect(row.dataset.trailingHover).toBe("reveal");
    act(() => book.set("session-a", emptySnapshot()));
    expect(within(row).queryByRole("img", { name: "有未发送草稿" })).toBeNull();
    expect(row.querySelector(".t-meta:not(.is-draft)")).not.toBeNull();
  });

  it("keeps a waiting chip on hover and gives running and completed states priority over the draft icon", () => {
    const book = sessionComposerDraftBook(null, false);
    book.set("session-a", snapshotFromText("pending"), { workspaceId });
    const view = renderSidebar({ phases: { "session-a": "idle" } });
    view.update({ phases: { "session-a": "waiting" } });
    let row = view.rows()[0]!;
    expect(within(row).getByRole("status", { name: "待确认" })).toBeTruthy();
    expect(row.dataset.trailingHover).toBe("keep");
    fireEvent.mouseEnter(row);
    expect(within(row).getByRole("status", { name: "待确认" })).toBeTruthy();
    expect(row.querySelector(".t-meta.is-draft")).toBeNull();
    view.update({ phases: { "session-a": "running" } });
    row = view.rows()[0]!;
    expect(row.dataset.trailingHover).toBe("reveal");
    expect(row.querySelector(".t-wait, .t-meta")).toBeNull();
    expect(within(row).getByRole("img", { name: "运行中" })).toBeTruthy();
    view.update({ phases: { "session-a": "idle" } });
    expect(within(view.rows()[0]!).getByRole("status", { name: "本轮已结束" })).toBeTruthy();
    expect(view.rows()[0]!.querySelector(".t-meta.is-draft")).toBeNull();
  });

  it("opens a bound new draft with its original identity and only offers discard", () => {
    const book = sessionComposerDraftBook(null, false);
    book.set("new-draft", snapshotFromText("Unsent conversation"), { kind: "new-chat", workspaceId, noContextFiles: true });
    book.bindSession("new-draft", "empty-session");
    const draft = book.getNewChatsSnapshot()[0]!;
    const view = renderSidebar({ entries: [], activeSessionId: "empty-session" as SessionId });
    const row = view.rows()[0]!;
    const button = within(row).getByRole("button", { name: "Unsent conversation" });
    expect(button.classList.contains("active")).toBe(true);
    expect(button.getAttribute("aria-current")).toBe("page");
    expect(within(row).getByRole("status", { name: "草稿" })).toBeTruthy();
    fireEvent.click(button);
    expect(view.onSelectDraft).toHaveBeenCalledWith(draft);
    fireEvent.contextMenu(row, { clientX: 200, clientY: 120 });
    const menu = screen.getByRole("menu");
    expect(within(menu).getAllByRole("menuitem")).toHaveLength(1);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "丢弃草稿" }));
    expect(view.onDiscardDraft).toHaveBeenCalledWith(draft);
  });

  it("sorts new drafts by latest edit and includes them in the shared pagination count", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(10);
    const book = sessionComposerDraftBook(null, false);
    for (const [index, key] of ["old", "middle", "latest"].entries()) {
      now.mockReturnValue(10 + index);
      book.set(key, snapshotFromText(key), { kind: "new-chat", workspaceId });
    }
    const view = renderSidebar({ entries: [entry("a", "History A"), entry("b", "History B")], total: 5, limit: 2 });
    expect(view.rows().map(row => row.querySelector(".t-scroll")?.textContent)).toEqual(["latest", "middle"]);
    const more = view.container.querySelector<HTMLButtonElement>(".load-more")!;
    expect(more.querySelector(".lm-count")?.textContent).toBe("+6");
    fireEvent.click(more);
    expect(view.onLoadMoreThreads).toHaveBeenCalledWith(workspaceId);
    view.update({ limit: 6 });
    expect(view.rows().map(row => row.querySelector(".t-scroll")?.textContent)).toEqual(["latest", "middle", "old", "History A", "History B"]);
  });

  it("updates the icon label and an open discard menu through zh → en → zh without remounting", () => {
    const book = sessionComposerDraftBook(null, false);
    book.set("session-a", snapshotFromText("next"), { workspaceId });
    book.set("new", snapshotFromText("new draft"), { kind: "new-chat", workspaceId });
    const view = renderSidebar();
    fireEvent.contextMenu(view.rows()[0]!);
    const icon = screen.getByRole("img", { name: "有未发送草稿" });
    expect(screen.getByRole("menuitem", { name: "丢弃草稿" })).toBeTruthy();
    view.update({ language: "en" });
    expect(screen.getByRole("img", { name: "Unsent draft" })).toBe(icon);
    expect(screen.getByRole("menuitem", { name: "Discard draft" })).toBeTruthy();
    view.update({ language: "zh" });
    expect(screen.getByRole("img", { name: "有未发送草稿" })).toBe(icon);
    expect(screen.getByRole("menuitem", { name: "丢弃草稿" })).toBeTruthy();
    expect(book.get("new")?.text).toBe("new draft");
  });

  it("uses the isolated preview book for fixture history icons and hot language switching", () => {
    sessionComposerDraftBook(null, false).set("t0", snapshotFromText("real data"));
    const view = renderSidebar({ preview: true });
    const title = getPreviewProjects(true)[0]!.threads.find(thread => thread.id === "t0")!.title;
    const row = view.rows().find(row => row.querySelector(".t-scroll")?.textContent === title)!;
    expect(row).toBeDefined();
    expect(row.querySelector(".t-meta.is-draft")).toBeNull();
    const book = sessionComposerDraftBook(null, true);
    act(() => book.set("t0", snapshotFromText("preview draft")));
    const icon = within(row).getByRole("img", { name: "有未发送草稿" });
    view.update({ language: "en" });
    expect(within(row).getByRole("img", { name: "Unsent draft" })).toBe(icon);
    view.update({ language: "zh" });
    expect(within(row).getByRole("img", { name: "有未发送草稿" })).toBe(icon);
    act(() => book.set("t0", emptySnapshot()));
    expect(row.querySelector(".t-meta.is-draft")).toBeNull();
    expect(sessionComposerDraftBook(null, false).get("t0")?.text).toBe("real data");
  });
});
