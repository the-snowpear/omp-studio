import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { EnvironmentId, HistoryEntryId, SessionHistoryEntry, SessionId, ThreadId } from "@omp-studio/client-contract";
import { zh } from "../i18n/locales/zh";
import { PLATFORM } from "../platform";
import { A as workspaceId, resident as residentRow } from "./directory/__tests__/fixture";
import { mountSidebar, type SidebarProps } from "./directory/__tests__/sidebarFixture";

// 目录项标签随平台变（fileManagerName），用 i18n 字典推导精确值——
// 项目行菜单还带「在终端中打开」，正则 /中打开$/ 不再唯一。
const explorerLabel = zh.shell.openInExplorer.replace("{fileManager}",
  PLATFORM === "darwin" ? zh.shell.fileManagerMac : PLATFORM === "linux" ? zh.shell.fileManagerLinux : zh.shell.fileManagerWindows);

const historyEntry: SessionHistoryEntry = {
  historyId: "history-1" as HistoryEntryId,
  threadId: "thread-1" as ThreadId,
  environmentId: "env-1" as EnvironmentId,
  sessionId: "session-1" as SessionId,
  title: "已有会话",
  startedAt: "2026-08-25T00:00:00.000Z",
  lastActiveAt: "2026-08-25T00:00:00.000Z",
  messageCount: 2,
  status: "active",
};

function baseChrome() {
  return { collapsed: false, skillsOpen: false, explorerOpen: false, sidebarWidth: 272, splitRatio: 0.46,
    skillsEnabledCount: 0, theme: "light" } as SidebarProps["chrome"];
}

describe("AppSidebar thread row more menu", () => {
  it("resolves a full history entry via history.locate only when opening an indexed session", async () => {
    const onSelectThread = vi.fn();
    const view = await mountSidebar({ chrome: { onSelectThread },
      entries: [{ ...historyEntry, sessionId: historyEntry.sessionId!, pinned: false, localBranchCount: 0 }],
    });
    const read = view.server.reads["history.locate"];
    read.mockReturnValue([{ workspaceId, workspaceName: "omp-studio", entry: historyEntry }]);
    expect(read).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("已有会话"));
    await waitFor(() => expect(onSelectThread).toHaveBeenCalledWith(historyEntry, workspaceId));
    expect(read).toHaveBeenCalledExactlyOnceWith({ workspaceId, sessionId: historyEntry.sessionId });
  });

  it("opens project actions from the project row more button", async () => {
    const project = { id: workspaceId, name: "omp-studio" };
    const onStartChatInProject = vi.fn();
    const onOpenProjectInEditor = vi.fn();
    const onOpenProjectDirectory = vi.fn();
    const onToggleProject = vi.fn();
    const chrome = {
      ...baseChrome(),
      projectShellUnavailable: undefined,
      projectShellAction: null,
      onStartChatInProject,
      onOpenProjectInEditor,
      onOpenProjectDirectory,
      onToggleProject,
    } as unknown as SidebarProps["chrome"];
    await mountSidebar({ chrome });

    const row = screen.getByRole("button", { name: project.name }).closest(".project-head-row");
    expect(row).not.toBeNull();
    fireEvent.click(within(row as HTMLElement).getByRole("button", { name: "更多操作" }));
    const menu = screen.getByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: "在外部编辑器中打开项目" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: explorerLabel })).toBeTruthy();

    fireEvent.click(within(menu).getByRole("menuitem", { name: "在外部编辑器中打开项目" }));
    expect(onOpenProjectInEditor).toHaveBeenCalledWith(project);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("opens the top-bar thread actions on a history row and routes the pick to onThreadRowAction", async () => {
    const onThreadRowAction = vi.fn();
    const chrome = {
      ...baseChrome(),
      onThreadRowAction,
    } as unknown as SidebarProps["chrome"];
    await mountSidebar({ chrome, legacy: [historyEntry] });

    // 行按钮可访问名 = 标题 + 相对时间，用正则匹配标题；项目头也有同名 ⋯，必须先锁定行。
    const row = screen.getByRole("button", { name: new RegExp(historyEntry.title as string) }).closest(".thread-row");
    expect(row).not.toBeNull();
    fireEvent.click(within(row as HTMLElement).getByRole("button", { name: "更多操作" }));

    // 顶栏「对话选项」同款七项，弹层 portal 到 body。
    const menu = screen.getByRole("menu");
    for (const label of ["重命名对话", "Fork 当前对话", "生成交接摘要", "Compact 当前上下文", "导出对话", "会话历史", "归档会话"]) {
      expect(within(menu).getByRole("menuitem", { name: label })).toBeTruthy();
    }

    fireEvent.click(within(menu).getByRole("menuitem", { name: "Fork 当前对话" }));
    expect(onThreadRowAction).toHaveBeenCalledWith(historyEntry, workspaceId, "fork");
    // 选择动作后弹层收起。
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("keeps preview demo rows honest: session actions disabled, archive stays local", async () => {
    const onArchivePreviewThread = vi.fn();
    const base = baseChrome();
    const chrome = {
      ...base,
      onArchivePreviewThread,
    } as unknown as SidebarProps["chrome"];
    await mountSidebar({ preview: true, chrome });

    const row = screen.getByRole("button", { name: /Audit and fix OSS/ }).closest(".thread-row");
    expect(row).not.toBeNull();
    fireEvent.click(within(row as HTMLElement).getByRole("button", { name: "更多操作" }));

    const menu = screen.getByRole("menu");
    const fork = within(menu).getByRole("menuitem", { name: "Fork 当前对话" }) as HTMLButtonElement;
    expect(fork.disabled).toBe(true);
    expect(fork.getAttribute("data-tip")).toBe("预览模式下不可用");

    fireEvent.click(within(menu).getByRole("menuitem", { name: "归档会话" }));
    expect(onArchivePreviewThread).toHaveBeenCalledWith("t2");
  });

  it("opens the same menu at the cursor on row right-click", async () => {
    const onThreadRowAction = vi.fn();
    const onDeleteThread = vi.fn();
    const chrome = {
      ...baseChrome(),
      onThreadRowAction,
      onDeleteThread,
    } as unknown as SidebarProps["chrome"];
    await mountSidebar({ chrome, legacy: [historyEntry] });

    const row = screen.getByRole("button", { name: new RegExp(historyEntry.title as string) }).closest(".thread-row");
    expect(row).not.toBeNull();
    // ⋯ 未打开时右键行：菜单贴光标弹出，原生菜单被抑制（preventDefault）。
    fireEvent.contextMenu(row as HTMLElement, { clientX: 40, clientY: 60 });
    const menu = screen.getByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: "重命名对话" })).toBeTruthy();
    expect(menu.style.left).toBe("40px");
    expect(menu.style.top).toBe("60px");

    // 右键另一行（唯一行则以同 id 重开）：先关旧层再开新层，不残留双弹层。
    fireEvent.contextMenu(row as HTMLElement, { clientX: 44, clientY: 88 });
    expect(screen.getAllByRole("menu")).toHaveLength(1);
    expect(screen.getByRole("menu").style.top).toBe("88px");

    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "删除会话" }));
    expect(onDeleteThread).toHaveBeenCalledWith(historyEntry, workspaceId);
    expect(onThreadRowAction).not.toHaveBeenCalled();
  });

  it.each([
    { name: "current streaming session", resident: false, phase: "running", blocked: false },
    { name: "background streaming resident", resident: true, phase: "running", blocked: false },
    { name: "background compacting resident", resident: true, phase: "compacting", blocked: true },
  ])("keeps the right Fork gate for a saved $name", async ({ resident, phase, blocked }) => {
    const onThreadRowAction = vi.fn();
    const chrome = { ...baseChrome(), compactPending: false, onThreadRowAction,
    } as unknown as SidebarProps["chrome"];
    await mountSidebar({ chrome, legacy: [historyEntry],
      residents: [residentRow("session-1", phase as "running" | "compacting")],
      ...(!resident && { active: historyEntry.sessionId! }) });
    const row = screen.getByRole("button", { name: new RegExp(historyEntry.title as string) }).closest(".thread-row")!;
    fireEvent.click(within(row as HTMLElement).getByRole("button", { name: "更多操作" }));
    const fork = screen.getByRole("menuitem", { name: "Fork 当前对话" }) as HTMLButtonElement;
    expect(fork.disabled).toBe(blocked);
    expect((screen.getByRole("menuitem", { name: "生成交接摘要" }) as HTMLButtonElement).disabled).toBe(blocked);
    if (!blocked) { fireEvent.click(fork); expect(onThreadRowAction).toHaveBeenCalledWith(historyEntry, workspaceId, "fork"); }
  });
});
