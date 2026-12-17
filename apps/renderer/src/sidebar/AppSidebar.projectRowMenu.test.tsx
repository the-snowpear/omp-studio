import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { zh } from "../i18n/locales/zh";
import { PLATFORM } from "../platform";
import { getPreviewAppUpdate } from "../preview/fixtures";
import { A as workspaceId, B as otherWorkspaceId } from "./directory/__tests__/fixture";
import { mountSidebar, type SidebarProps } from "./directory/__tests__/sidebarFixture";

function baseState(workspaces = [{ workspaceId, name: "omp-studio", active: true, lastOpenedAt: "2026-08-25T00:00:00.000Z" }]) {
  return { workspaces, activeWorkspaceId: workspaceId };
}

function baseChrome(extra: Record<string, unknown> = {}) {
  return {
    collapsed: false, skillsOpen: false, explorerOpen: false, theme: "light", sidebarWidth: 272, splitRatio: 0.46,
    selectedProject: null, skillsEnabledCount: 0, projectShellAction: null,
    onOpenProjectInEditor: vi.fn(), onOpenProjectDirectory: vi.fn(), onRemoveProject: vi.fn(),
    onSelectProject: vi.fn(), onOpenTerminalPanel: vi.fn(), onOpenProjectTerminal: vi.fn(), ...extra,
  } as unknown as SidebarProps["chrome"];
}

async function renderSidebar({ preview, chrome, state, ...props }: {
  preview: boolean; chrome: SidebarProps["chrome"]; state: ReturnType<typeof baseState>;
} & Partial<Pick<SidebarProps, "onOpenAppUpdateDialog" | "updateBadge" | "railCollapsed">>) {
  const view = await mountSidebar({ preview, marks: !window.location.search.includes("marks=off"), chrome, workspaces: state, props });
  return view.setLanguage;
}

/** 按项目名找到项目行容器（项目头按钮所在行），用于限定 ⋯ 查询作用域——
    项目头与会话行各有同名「更多操作」⋯ 按钮。 */
function projectRow(name: string): HTMLElement {
  const row = screen.getByRole("button", { name }).closest(".project-head-row");
  expect(row).not.toBeNull();
  return row as HTMLElement;
}

// 目录项标签随平台变（fileManagerName），用同一套 i18n 字典推导期望值，跨平台稳定。
const fileManager = PLATFORM === "darwin" ? zh.shell.fileManagerMac : PLATFORM === "linux" ? zh.shell.fileManagerLinux : zh.shell.fileManagerWindows;
const explorerLabel = zh.shell.openInExplorer.replace("{fileManager}", fileManager);
const PROJECT_MENU_ITEMS = ["在外部编辑器中打开项目", "在终端中打开", explorerLabel];

describe("AppSidebar environment menu", () => {
  it.each(["real", "preview", "preview-unmarked"] as const)("keeps the collapsed footer and open menu in sync (%s)", async (mode) => {
    const preview = mode !== "real";
    const url = window.location.href;
    try {
      if (mode === "preview-unmarked") window.history.replaceState(null, "", "?preview=1&marks=off");
      const version = getPreviewAppUpdate(true).version;
      const openUpdate = vi.fn();
      const chrome = baseChrome({ ompMenuOpen: true, onToggleOmpMenu: vi.fn() });
      const setLanguage = await renderSidebar({
        preview, chrome, state: baseState(), railCollapsed: true, onOpenAppUpdateDialog: openUpdate,
        updateBadge: preview ? { version } : { state: "downloading", progressPct: 45 },
      });
      const zhLabel = preview ? `发现新版本 v${version}${mode === "preview" ? " （演示）" : ""}` : "正在后台下载更新 45%";
      const enLabel = preview ? `New version available v${version}${mode === "preview" ? " (Demo)" : ""}` : "Downloading update in background 45%";
      const checkEntry = (label: string) => {
        const footer = screen.getByRole("button", { name: name => name.includes(label) });
        expect(footer.textContent).toContain(label);
        expect(footer.dataset.tip).toBe(footer.getAttribute("aria-label"));
        const entry = screen.getByRole("menuitem", { name: label });
        expect(entry.textContent).toBe(label);
        expect(entry.dataset.tip).toBe(label);
        return entry;
      };
      const entry = checkEntry(zhLabel);
      setLanguage("en");
      expect(checkEntry(enLabel)).toBe(entry);
      setLanguage("zh");
      fireEvent.click(checkEntry(zhLabel));
      expect(chrome.onToggleOmpMenu).toHaveBeenCalledOnce();
      expect(openUpdate).toHaveBeenCalledOnce();
    } finally {
      window.history.replaceState(null, "", url);
    }
  });
});

describe("AppSidebar project row more menu", () => {
  it("opens the move action for the chosen project through its project menu", async () => {
    const onMoveProject = vi.fn();
    await renderSidebar({ preview: false, chrome: baseChrome({ onMoveProject }), state: baseState() });
    fireEvent.click(within(projectRow("omp-studio")).getByRole("button", { name: "更多操作" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "移动项目文件夹…" }));
    expect(onMoveProject).toHaveBeenCalledWith(workspaceId);
  });
  it("opens the top-bar style project menu on the ⋯ button and routes the pick to that row's workspace", async () => {
    const chrome = baseChrome();
    await renderSidebar({ preview: false, chrome, state: baseState() });

    const more = within(projectRow("omp-studio")).getByRole("button", { name: "更多操作" });
    expect(more.hasAttribute("disabled")).toBe(false);
    fireEvent.click(more);

    // 顶栏项目菜单同款 shell 动作（弹层 portal 到 body）。
    const menu = screen.getByRole("menu");
    for (const label of PROJECT_MENU_ITEMS) {
      expect(within(menu).getByRole("menuitem", { name: label })).toBeTruthy();
    }
    // 合并上游 0.2.9 的项目行菜单后还带「新建会话」与「展开/折叠」。
    expect(within(menu).getByRole("menuitem", { name: "在此项目下新建会话" })).toBeTruthy();

    // 分隔线后的「移除项目」：破坏性动作 danger 样式，走 bridge 命令。
    const removeItem = within(menu).getByRole("menuitem", { name: "移除项目" }) as HTMLButtonElement;
    expect(removeItem.disabled).toBe(false);
    expect(removeItem.className).toContain("danger");
    fireEvent.click(removeItem);
    expect(chrome.onRemoveProject).toHaveBeenCalledWith(workspaceId);
    // 选择动作后弹层收起。
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("targets the clicked row's project, not the active one", async () => {
    const chrome = baseChrome();
    const state = baseState([
      { workspaceId, name: "omp-studio", lastOpenedAt: "2026-08-25T00:00:00.000Z", active: true },
      { workspaceId: otherWorkspaceId, name: "other-project", lastOpenedAt: "2026-08-24T00:00:00.000Z", active: false },
    ]);
    await renderSidebar({ preview: false, chrome, state });

    fireEvent.click(within(projectRow("other-project")).getByRole("button", { name: "更多操作" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "在外部编辑器中打开项目" }));
    // 非活动行的项目菜单仍指向该行的项目（激活由 AppShell 按回执处理）。
    expect(chrome.onOpenProjectInEditor).toHaveBeenCalledWith({ id: otherWorkspaceId, name: "other-project" });
    expect(chrome.onOpenProjectInEditor).not.toHaveBeenCalledWith({ id: workspaceId, name: "omp-studio" });
    expect(screen.queryByRole("menu")).toBeNull();

    // 活动行的菜单指向活动行自己。
    fireEvent.click(within(projectRow("omp-studio")).getByRole("button", { name: "更多操作" }));
    fireEvent.click(screen.getByRole("menuitem", { name: explorerLabel }));
    expect(chrome.onOpenProjectDirectory).toHaveBeenCalledWith({ id: workspaceId, name: "omp-studio" });
  });

  it("disables editor / directory when the desktop shell functions are missing, keeps terminal usable", async () => {
    const chrome = baseChrome({ projectShellFunctionsUnavailable: "仅桌面端可用" });
    await renderSidebar({ preview: false, chrome, state: baseState() });

    fireEvent.click(within(projectRow("omp-studio")).getByRole("button", { name: "更多操作" }));
    const menu = screen.getByRole("menu");
    for (const label of ["在外部编辑器中打开项目", explorerLabel]) {
      const item = within(menu).getByRole("menuitem", { name: label }) as HTMLButtonElement;
      expect(item.disabled).toBe(true);
      expect(item.getAttribute("data-tip")).toBe("仅桌面端可用");
    }
    const terminal = within(menu).getByRole("menuitem", { name: "在终端中打开" }) as HTMLButtonElement;
    expect(terminal.disabled).toBe(false);

    // 移除项目走 bridge 命令（workspace.remove），不依赖桌面 shell 函数，保持可用。
    const remove = within(menu).getByRole("menuitem", { name: "移除项目" }) as HTMLButtonElement;
    expect(remove.disabled).toBe(false);

    // 终端项 = 先切到该项目再开终端页签（终端面板跟随当前项目）。
    fireEvent.click(terminal);
    expect(chrome.onOpenProjectTerminal).toHaveBeenCalledWith({ id: workspaceId, name: "omp-studio" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("keeps preview demo rows honest: all three project actions disabled", async () => {
    const chrome = baseChrome();
    await renderSidebar({ preview: true, chrome, state: baseState() });

    // 演示项目头按钮的可访问名会带上 git 脏文件数（如 "omp-web3"），用 p-name 文本节点定位；
    // ⋯ 再限定到项目头行内（展开的演示会话行也有同名 ⋯）。
    const headRow = screen.getByText("omp-web").closest(".project-head-row");
    expect(headRow).not.toBeNull();
    fireEvent.click(within(headRow as HTMLElement).getByRole("button", { name: "更多操作" }));
    const menu = screen.getByRole("menu");
    for (const label of [...PROJECT_MENU_ITEMS, "移除项目"]) {
      const item = within(menu).getByRole("menuitem", { name: label }) as HTMLButtonElement;
      expect(item.disabled).toBe(true);
      expect(item.getAttribute("data-tip")).toBe("预览模式下不可用");
    }
    // 演示行点击不触达真实 shell 动作。
    expect(chrome.onOpenProjectInEditor).not.toHaveBeenCalled();
    expect(chrome.onOpenProjectDirectory).not.toHaveBeenCalled();
    expect(chrome.onOpenProjectTerminal).not.toHaveBeenCalled();
    expect(chrome.onRemoveProject).not.toHaveBeenCalled();
  });

  it("opens the same menu at the cursor on project head right-click", async () => {
    const chrome = baseChrome();
    await renderSidebar({ preview: false, chrome, state: baseState() });

    const head = screen.getByRole("button", { name: "omp-studio" }).closest(".project-head-row");
    expect(head).not.toBeNull();
    fireEvent.contextMenu(head as HTMLElement, { clientX: 40, clientY: 60 });
    const menu = screen.getByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: explorerLabel })).toBeTruthy();
    expect(menu.style.left).toBe("40px");
    expect(menu.style.top).toBe("60px");

    // 点目录项仍作用于该行的项目。
    fireEvent.click(within(menu).getByRole("menuitem", { name: explorerLabel }));
    expect(chrome.onOpenProjectDirectory).toHaveBeenCalledWith({ id: workspaceId, name: "omp-studio" });
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
