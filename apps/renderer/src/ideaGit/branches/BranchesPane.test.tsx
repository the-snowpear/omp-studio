/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { IdeaGitRepositoryUnit } from "../../../../desktop/src/idea-git-shared";

import { I18nProvider } from "../../i18n";
import { ActionsProvider, type ActionsApi } from "../actions/ActionsContext";
import { unitOf } from "../testing/ideaGitUnits";
import { BranchesPane } from "./BranchesPane";

const unit = unitOf({ key: "app", root: "C:/repos/app", head: "main", local: ["main", "feat/zoom"], remote: ["origin/main", "origin/feat/zoom"], tags: ["v1"] });
const grouping = { grouping: "none" as const, onGrouping: () => undefined };
/** 每一行上的提示：双击看提交，右键看操作。 */
const HINT = "双击：提交日志里只看这个引用能到达的提交；右键：针对它的操作";
/** 分组标题上的提示：右键是不针对某个具体分支的操作。 */
const TITLE_HINT = "右键：不针对某个具体分支的操作";

const zh = (pane: ReactNode) => <I18nProvider forcedLanguage="zh">{pane}</I18nProvider>;
const item = (name: string) => screen.getByRole("menuitem", { name }) as HTMLButtonElement;
const menu = () => (screen.getAllByRole("menuitem") as HTMLButtonElement[]).map(entry => `${entry.textContent}${entry.disabled ? "（不可用）" : ""}`).join("|");
/** 某一组里的一个分支、远程分支或标签：从它的名字找到它所在的行。 */
const row = (section: HTMLElement, name: string) => within(section).getByText(name).closest<HTMLElement>(".idea-git-row")!;
const sections = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>(".idea-git-section")] as [HTMLElement, HTMLElement, HTMLElement];
/** 某一组的标题。 */
const title = (section: HTMLElement) => section.querySelector<HTMLElement>(".idea-git-section-title")!;

/** 画出左栏；给了 `api` 就能做写操作（右键有菜单）。`show` 换一个「日志正按谁在筛」。 */
function view(units: readonly IdeaGitRepositoryUnit[], api?: ActionsApi, shown = "") {
  const onShow = vi.fn();
  const page = (current: string) => {
    const pane = <BranchesPane units={units} {...grouping} shown={current} onShow={onShow} />;
    return zh(api === undefined ? pane : <ActionsProvider api={api}>{pane}</ActionsProvider>);
  };
  const rendered = render(page(shown));
  return { ...rendered, onShow, show: (current: string) => rendered.rerender(page(current)) };
}

const writable = (open: ActionsApi["open"]): ActionsApi => ({ open, enabled: true });

afterEach(cleanup);

it("opens the actions for the row that was right-clicked, and turns off the ones that make no sense on the current branch", () => {
  const open = vi.fn();
  const { container } = view([unit], writable(open));
  const [local, remote, tags] = sections(container);

  // 右键代替了原来的左键：原生菜单不让它出来。
  expect(fireEvent.contextMenu(row(local, "main"))).toBe(false);
  expect(menu()).toBe("切换到这个分支（不可用）|新建分支|合并到当前分支（不可用）|把当前分支变基到这里（不可用）|推送|重命名分支|删除分支（不可用）");
  expect(item("删除分支").getAttribute("data-tip")).toBe("这是当前所在的分支");
  // 不可用的点了没有反应，菜单也还开着。
  fireEvent.click(item("删除分支"));
  expect(open).not.toHaveBeenCalled();
  expect(screen.getByRole("menu")).toBeDefined();
  // 操作带着它可能落在的仓库：这里就是这一个单元，以及它在不在当前分支上。
  fireEvent.click(item("重命名分支"));
  expect(open).toHaveBeenLastCalledWith("branchRename", "main", [{ unit: "app", current: true }]);
  expect(screen.queryByRole("menu")).toBeNull();

  // 折叠进文件夹的分支，操作针对的是完整的名字；从它点出来的新分支以它为起点。
  fireEvent.contextMenu(row(local, "zoom"));
  fireEvent.click(item("新建分支"));
  expect(open).toHaveBeenLastCalledWith("branchCreate", "feat/zoom", [{ unit: "app", current: false }]);

  // 远程分支没有推送：要推的是它对应的本地分支。
  fireEvent.contextMenu(row(remote, "zoom"));
  expect(menu()).toBe("检出为本地分支|合并到当前分支|把当前分支变基到这里");
  fireEvent.click(item("检出为本地分支"));
  expect(open).toHaveBeenLastCalledWith("branchCheckoutRemote", "origin/feat/zoom", [{ unit: "app", current: false }]);

  // 在标签上新建标签，落在它指向的提交上；删除针对的是标签名，只说落在哪个仓库，不带提交号。
  fireEvent.contextMenu(row(tags, "v1"));
  expect(menu()).toBe("新建标签|删除标签");
  fireEvent.click(item("新建标签"));
  expect(open).toHaveBeenLastCalledWith("tagCreate", "app:v1", [{ unit: "app", oid: "app:v1" }]);
  fireEvent.contextMenu(row(tags, "v1"));
  fireEvent.click(item("删除标签"));
  expect(open).toHaveBeenLastCalledWith("tagDelete", "v1", [{ unit: "app" }]);
  expect(open).toHaveBeenCalledTimes(5);
});

it("pushes the branch that was right-clicked, filling in its upstream's remote, or the first remote when it has none", () => {
  const open = vi.fn();
  const tracked = unitOf({
    key: "app", root: "C:/repos/app", head: "main", local: ["main", "feat/zoom", "release"], remote: ["origin/main", "origin/feat/zoom"],
    upstreams: { main: "upstream/main", "feat/zoom": "origin/feat/zoom" },
  });
  const first = view([tracked], writable(open));
  const [local] = sections(first.container);
  // 有上游：推到上游所在的远程，不用再设上游。
  fireEvent.contextMenu(row(local, "zoom"));
  fireEvent.click(item("推送"));
  expect(open).toHaveBeenLastCalledWith("push", "feat/zoom", [{ unit: "app", current: false }], { remote: "origin", branch: "feat/zoom", setUpstream: false });
  // 上游在别的远程上：推到那个远程。
  fireEvent.contextMenu(row(local, "main"));
  fireEvent.click(item("推送"));
  expect(open).toHaveBeenLastCalledWith("push", "main", [{ unit: "app", current: true }], { remote: "upstream", branch: "main", setUpstream: false });
  // 没有上游：推给 origin（没有 origin 就是第一个远程），并把它设为上游。
  fireEvent.contextMenu(row(local, "release"));
  fireEvent.click(item("推送"));
  expect(open).toHaveBeenLastCalledWith("push", "release", [{ unit: "app", current: false }], { remote: "origin", branch: "release", setUpstream: true });
  first.unmount();

  // 一个远程都没有：远程留给对话框里的人去填。
  const bare = unitOf({ key: "bare", root: "C:/repos/bare", local: ["main"] });
  const second = view([bare], writable(open));
  fireEvent.contextMenu(row(sections(second.container)[0], "main"));
  fireEvent.click(item("推送"));
  expect(open).toHaveBeenLastCalledWith("push", "main", [{ unit: "bare", current: true }], { remote: "", branch: "main", setUpstream: true });
});

it("shows the log of the ref that was double-clicked and marks its row, while a single click does nothing", () => {
  const open = vi.fn();
  const { container, onShow, show } = view([unit], writable(open));
  const [local, remote, tags] = sections(container);
  expect(row(local, "main").title).toBe(HINT);
  // 左键点一下：既不开菜单，也不换日志。
  fireEvent.click(row(local, "zoom"));
  expect(onShow).not.toHaveBeenCalled();
  expect(screen.queryByRole("menu")).toBeNull();

  // 双击分支名：中间的提交日志换成它能到达的提交。远程分支、标签也一样。
  fireEvent.doubleClick(row(local, "zoom"));
  expect(onShow).toHaveBeenLastCalledWith("feat/zoom");
  fireEvent.doubleClick(row(remote, "zoom"));
  expect(onShow).toHaveBeenLastCalledWith("origin/feat/zoom");
  fireEvent.doubleClick(row(tags, "v1"));
  expect(onShow).toHaveBeenLastCalledWith("v1");
  // 正在按它筛的那一行标出来；别的行不标。
  show("feat/zoom");
  expect([...container.querySelectorAll("[data-selected]")]).toEqual([row(local, "zoom")]);
  show("");
  expect(container.querySelector("[data-selected]")).toBeNull();
});

it("opens the menu from the keyboard, gives the focus back, and shows the log with Space", () => {
  const open = vi.fn();
  const { container, onShow } = view([unit], writable(open));
  const zoom = row(sections(container)[0], "zoom");
  expect(zoom.tabIndex).toBe(0);
  zoom.focus();
  fireEvent.keyDown(zoom, { key: "ContextMenu" });
  expect(screen.getByRole("menu")).toBeDefined();
  // 菜单贴着这一行：关掉之后焦点回到它。
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(zoom);
  fireEvent.keyDown(zoom, { key: "Enter" });
  expect(screen.getByRole("menu")).toBeDefined();
  fireEvent.click(item("新建分支"));
  expect(open).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("menu")).toBeNull();
  // 空格和双击一样：提交日志里看它。
  fireEvent.keyDown(zoom, { key: " " });
  expect(onShow).toHaveBeenCalledWith("feat/zoom");
});

it("offers the actions that are not tied to one ref on the group titles, and the ones for one remote on its row", () => {
  const open = vi.fn();
  const { container } = view([unit], writable(open));
  const [local, remote, tags] = sections(container);
  expect(title(local).title).toBe(TITLE_HINT);
  expect(title(local).tabIndex).toBe(0);
  // 键盘：菜单键打开，菜单贴着标题；关掉之后焦点回到它。
  title(local).focus();
  fireEvent.keyDown(title(local), { key: "ContextMenu" });
  expect(screen.getByRole("menu")).toBeDefined();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(title(local));

  // 本地分支：新建分支，和贮藏的三项。候选是参与的单元，当前仓库标出来。
  expect(fireEvent.contextMenu(title(local))).toBe(false);
  expect(menu()).toBe("新建分支|贮藏更改|应用最近一条贮藏|丢弃最近一条贮藏");
  fireEvent.click(item("贮藏更改"));
  expect(open).toHaveBeenLastCalledWith("stashPush", "", [{ unit: "app", current: true }]);
  // 远程分支：抓取、拉取、添加远程。
  fireEvent.contextMenu(title(remote));
  expect(menu()).toBe("抓取|拉取|添加远程");
  fireEvent.click(item("拉取"));
  expect(open).toHaveBeenLastCalledWith("pull", "", [{ unit: "app", current: true }]);
  // 标签：新建标签。
  fireEvent.contextMenu(title(tags));
  expect(menu()).toBe("新建标签");
  fireEvent.click(item("新建标签"));
  expect(open).toHaveBeenLastCalledWith("tagCreate", "", [{ unit: "app", current: true }]);
  // 某个远程那一行：抓取它（对话框里远程已经填好）、改它的地址、删掉它。
  fireEvent.contextMenu(row(remote, "origin"));
  expect(menu()).toBe("抓取 origin|修改远程地址|删除远程");
  fireEvent.click(item("抓取 origin"));
  expect(open).toHaveBeenLastCalledWith("fetch", "origin", [{ unit: "app", current: true }], { remote: "origin" });
  fireEvent.contextMenu(row(remote, "origin"));
  fireEvent.click(item("删除远程"));
  expect(open).toHaveBeenLastCalledWith("remoteRemove", "origin", [{ unit: "app", current: true }]);
  expect(open).toHaveBeenCalledTimes(5);
});

it("lists every participating repository for the actions on a title, and only the ones that have the remote on its row", () => {
  const open = vi.fn();
  const a = unitOf({ key: "a", root: "C:/ws/a", local: ["main"], remote: ["origin/main"] });
  const b = unitOf({ key: "b", root: "C:/ws/b", local: ["main"], remote: ["upstream/main"] });
  const first = view([a, b], writable(open));
  const [, remote] = sections(first.container);
  fireEvent.contextMenu(title(first.container.querySelector<HTMLElement>(".idea-git-section")!));
  fireEvent.click(item("贮藏更改"));
  // 标题上的操作落在所有参与的仓库上，当前仓库默认勾上。
  expect(open).toHaveBeenLastCalledWith("stashPush", "", [{ unit: "a", current: true }, { unit: "b", current: false }]);
  // 远程那一行上的操作只列有这个远程的仓库。
  fireEvent.contextMenu(row(remote, "upstream"));
  fireEvent.click(item("抓取 upstream"));
  expect(open).toHaveBeenLastCalledWith("fetch", "upstream", [{ unit: "b", current: false }], { remote: "upstream" });
  first.unmount();

  // 一个远程都没有的仓库：「远程分支」这一组还在，从它的标题上加远程。
  const bare = unitOf({ key: "bare", root: "C:/repos/bare", local: ["main"] });
  const second = view([bare], writable(open));
  const [, bareRemote] = sections(second.container);
  expect(within(bareRemote).getByText("还没有远程")).toBeDefined();
  fireEvent.contextMenu(title(bareRemote));
  expect(menu()).toBe("抓取|拉取|添加远程");
  fireEvent.click(item("添加远程"));
  expect(open).toHaveBeenLastCalledWith("remoteAdd", "", [{ unit: "bare", current: true }]);
});

it("hands a branch that exists in several repositories to the action with all of them, and offers the grouping only then", () => {
  const open = vi.fn();
  const a = unitOf({ key: "a", root: "C:/ws/a", local: ["main"] });
  const b = unitOf({ key: "b", root: "C:/ws/b", local: ["main", "dev"] });
  const onGrouping = vi.fn();
  render(zh(<ActionsProvider api={writable(open)}><BranchesPane units={[a, b]} grouping="none" onGrouping={onGrouping} shown="" onShow={vi.fn()} /></ActionsProvider>));
  // 不分组时同名的 main 是一个节点。
  expect(screen.getAllByText("main")).toHaveLength(1);
  fireEvent.contextMenu(screen.getByText("main").closest<HTMLElement>(".idea-git-row")!);
  fireEvent.click(item("重命名分支"));
  // 两个仓库里它都是当前分支：对话框先让用户选落在哪个仓库。
  expect(open).toHaveBeenLastCalledWith("branchRename", "main", [{ unit: "a", current: true }, { unit: "b", current: true }]);
  fireEvent.click(screen.getByRole("combobox", { name: "分支分组方式" }));
  fireEvent.click(screen.getByRole("option", { name: "按仓库" }));
  expect(onGrouping).toHaveBeenCalledWith("repository");
});

it("keeps branches and tags as plain rows when actions are not available, and still shows their log on a double-click", () => {
  for (const api of [undefined, { open: vi.fn(), enabled: false }] as const) {
    const { container, onShow, unmount } = view([unit], api);
    const [local] = sections(container);
    // 只有折叠文件夹的按钮，没有针对分支的按钮；行也不能聚焦。只有一个仓库时没有分组的选择。
    expect([...container.querySelectorAll("button")].every(button => button.hasAttribute("aria-expanded"))).toBe(true);
    expect([...container.querySelectorAll<HTMLElement>(".idea-git-row:not(button)")].every(leaf => leaf.tabIndex === -1)).toBe(true);
    // 分组的标题也只是标题：不能聚焦，右键没有菜单。
    expect([...container.querySelectorAll<HTMLElement>(".idea-git-section-title")].every(heading => heading.tabIndex === -1)).toBe(true);
    fireEvent.contextMenu(title(local));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    fireEvent.contextMenu(row(local, "main"));
    fireEvent.click(row(local, "main"));
    expect(screen.queryByRole("menu")).toBeNull();
    // 双击照样看它的提交。
    fireEvent.doubleClick(row(local, "zoom"));
    expect(onShow).toHaveBeenCalledWith("feat/zoom");
    unmount();
  }
});

it("filters the branch tree by keyword and keeps the folders that lead to a match", () => {
  const { container } = view([unit]);
  const [local, remote, tags] = sections(container);
  const filter = screen.getByRole("searchbox", { name: "筛选分支" });
  fireEvent.change(filter, { target: { value: "zoom" } });
  expect(within(local).queryByText("main")).toBeNull();
  expect(within(local).getByText("feat")).toBeDefined();
  expect(within(local).getByText("zoom")).toBeDefined();
  expect(within(remote).getByText("feat")).toBeDefined();
  expect(within(tags).getByText("没有匹配的分支")).toBeDefined();
  fireEvent.change(filter, { target: { value: "v1" } });
  expect(within(local).getByText("没有匹配的分支")).toBeDefined();
  expect(within(tags).getByText("v1")).toBeDefined();
});
