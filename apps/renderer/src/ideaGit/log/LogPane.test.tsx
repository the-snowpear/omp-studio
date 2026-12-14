/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { IdeaGitGraphRow, IdeaGitLogPage, IdeaGitRepositoryUnit, IdeaGitUnitRef } from "../../../../desktop/src/idea-git-shared";
import { getPreviewIdeaGitLog, getPreviewIdeaGitRefs, getPreviewIdeaGitRepositories } from "../../preview/ideaGitPreview";
import { LogPane, type LogPaneProps } from "./LogPane";

const [root, vendor, devkit] = getPreviewIdeaGitRepositories().units as readonly [IdeaGitRepositoryUnit, IdeaGitRepositoryUnit, IdeaGitRepositoryUnit];
const ref = (unit: IdeaGitRepositoryUnit): IdeaGitUnitRef => ({ key: unit.key, root: unit.root, commonDir: unit.commonDir });
const firstPage = { offset: 0, count: 200 } as const;
const refs = getPreviewIdeaGitRefs();
// 显示顺序：fix/mermaid-theme、main（HEAD）、release/2026.1、origin/main……
const oidNamed = (name: string) => refs.local.concat(refs.remote).find(branch => branch.name === name)?.oid;
const fix = oidNamed("fix/mermaid-theme");
const main = oidNamed("main");
const release = oidNamed("release/2026.1");
const originMain = oidNamed("origin/main");
const pick = (unit: IdeaGitRepositoryUnit, oid: string | undefined) => ({ unit: unit.key, oid: oid ?? "" });

/**
 * jsdom 里元素没有尺寸。虚拟列表从 offsetWidth / offsetHeight 读滚动区的大小，再靠 ResizeObserver 跟着变；
 * 这里给它一个 1200×400 的可视区并补上 ResizeObserver，行才会排出来。
 */
function sizedViewport() {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(400);
}

/** 只看根仓库的时间线。 */
function renderPane(overrides: Partial<LogPaneProps> = {}) {
  const onSelect = vi.fn();
  const props: LogPaneProps = {
    units: [root],
    page: getPreviewIdeaGitLog([ref(root)], firstPage).page,
    loadingMore: false,
    stalled: false,
    loadMore: () => undefined,
    selected: undefined,
    onSelect,
    ...overrides,
  };
  const view = render(<LogPane {...props} />);
  const rows = async () => (await screen.findAllByRole("treeitem")) as HTMLElement[];
  return { ...view, rows, onSelect };
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("lists the commits in display order with their refs and author", async () => {
  sizedViewport();
  const { rows } = renderPane();
  const [first, second, , onOriginMain] = await rows();
  expect(await rows()).toHaveLength(11);
  expect(first?.getAttribute("role")).toBe("treeitem");
  expect(first?.textContent).toContain("mermaid: 统一主题色");
  expect(first?.textContent).toContain("fix/mermaid-theme");
  expect(first?.textContent).toContain("Lei Zhuang");
  // 日期的短写法跟着今天变，由 commitDate.test.ts 检查；这里只看悬停提示里的完整时间。
  expect(first?.querySelector(".idea-git-date")?.getAttribute("title")).toContain("2026");
  expect(second?.textContent).toContain("跟踪上游 pi-web 更新到 omp-web");
  expect(onOriginMain?.textContent).toContain("origin/main");
  expect(onOriginMain?.textContent).toContain("v0.9.0");
  // HEAD -> main 只写出 main，按当前分支标出来。
  expect(second?.querySelector(".idea-git-ref")?.getAttribute("data-kind")).toBe("head");
  expect(second?.textContent).not.toContain("HEAD");
  expect(onOriginMain?.querySelector('.idea-git-ref[data-kind="tag"]')?.textContent).toBe("v0.9.0");
  // 只有一个单元参加：没有仓库列，也没有任何标题行。
  expect(first?.querySelector(".idea-git-repository")).toBeNull();
  expect(document.querySelector(".idea-git-group")).toBeNull();
});

it("names the repository on every row of a timeline that mixes several of them", async () => {
  sizedViewport();
  const { rows } = renderPane({ units: [root, vendor, devkit], page: getPreviewIdeaGitLog([root, vendor, devkit].map(ref), firstPage).page });
  const listed = await rows();
  expect(listed).toHaveLength(19);
  expect(listed.every(row => row.querySelector(".idea-git-repository") !== null)).toBe(true);
  // 第一个提交是根仓库的，写 omp-studio；三个仓库的提交都在，各标各的。
  expect(listed[0]?.querySelector(".idea-git-repository")?.textContent).toBe("omp-studio");
  expect(new Set(listed.map(row => row.querySelector(".idea-git-repository")?.textContent))).toEqual(new Set(["omp-studio", "oh-my-pi", "devkit"]));
});

it("draws the current commit hollow and marks the selected row", async () => {
  sizedViewport();
  const { rows } = renderPane({ selected: pick(root, release) });
  const [, current, selected] = await rows();
  expect(current?.querySelector(".idea-git-node-current")).not.toBeNull();
  expect(selected?.querySelector(".idea-git-node-current")).toBeNull();
  expect(selected?.getAttribute("aria-selected")).toBe("true");
  expect(current?.getAttribute("aria-selected")).toBe("false");
  expect(screen.getByRole("tree").getAttribute("aria-activedescendant")).toBe(selected?.id);
});

it("selects a row on click and moves the selection with the arrow keys", async () => {
  sizedViewport();
  const { rows, onSelect } = renderPane({ selected: pick(root, main) });
  fireEvent.click((await rows())[3]!);
  expect(onSelect).toHaveBeenLastCalledWith(pick(root, originMain));

  const list = screen.getByRole("tree");
  fireEvent.keyDown(list, { key: "ArrowDown" });
  expect(onSelect).toHaveBeenLastCalledWith(pick(root, release));
  fireEvent.keyDown(list, { key: "ArrowUp" });
  expect(onSelect).toHaveBeenLastCalledWith(pick(root, fix));
  // 到顶之后不再往上走。
  fireEvent.keyDown(list, { key: "ArrowUp" });
  expect(onSelect).toHaveBeenLastCalledWith(pick(root, fix));
});

it("shows an empty message without commits, a retry after a failed batch, and a note while one is loading", async () => {
  const empty = renderPane({ page: { offset: 0, commits: [], rows: [], width: 0, hasMore: false } });
  expect(screen.getByRole("status").textContent).toBe("还没有提交");
  empty.unmount();

  sizedViewport();
  const loadMore = vi.fn();
  const failed = renderPane({ stalled: true, loadMore });
  await screen.findAllByRole("treeitem");
  expect(screen.getByRole("status").textContent).toBe("更早的提交没有加载出来。重试");
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(loadMore).toHaveBeenCalledTimes(1);
  expect(loadMore).toHaveBeenCalledWith();
  failed.unmount();

  renderPane({ loadingMore: true });
  await screen.findAllByRole("treeitem");
  expect(within(screen.getByRole("status")).getByText("正在加载更早的提交…")).toBeTruthy();
  expect(within(screen.getByRole("status")).queryByRole("button")).toBeNull();
});

it("asks for earlier commits once the last rows come into view, and not before", async () => {
  const paged = (count: number): IdeaGitLogPage => {
    const commits = Array.from({ length: count }, (_, index) => ({ repository: 0, oid: `c${index}`, parents: [], subject: `commit ${index}`, author: "", authoredAt: "", decorations: "" }));
    return { offset: 0, commits, rows: commits.map(() => ({ lane: 0, color: 0, above: [], through: [], below: [] })), width: 1, hasMore: true };
  };
  sizedViewport();
  // 400px 的可视区加上预取只排到第 25 行前后，300 行的日志离底部还远。
  const farFromEnd = vi.fn();
  const long = renderPane({ page: paged(300), loadMore: farFromEnd });
  await screen.findAllByRole("treeitem");
  expect(farFromEnd).not.toHaveBeenCalled();
  long.unmount();
  // 只剩 30 行时，排出来的行已经到底部附近。
  const nearEnd = vi.fn();
  renderPane({ page: paged(30), loadMore: nearEnd });
  await screen.findAllByRole("treeitem");
  expect(nearEnd).toHaveBeenCalledTimes(1);
  // 已经是最后一批：到底了也不再要。
  nearEnd.mockClear();
  const last = renderPane({ page: { ...paged(30), hasMore: false }, loadMore: nearEnd });
  await screen.findAllByRole("treeitem");
  expect(nearEnd).not.toHaveBeenCalled();
  last.unmount();
});

it("keeps the text in view when a row has more lanes than the pane can show, and still draws its node", async () => {
  sizedViewport();
  const page = getPreviewIdeaGitLog([ref(root)], firstPage).page;
  // 第一行连着 150 条泳道：大仓库按关键字过滤以后，一个提交连出上百条线就是这个样子。
  const wide: IdeaGitGraphRow = { lane: 150, color: 0, above: [], through: Array.from({ length: 150 }, (_, at) => ({ edge: at, from: at, at, to: at, color: 0 })), below: [] };
  const { container } = renderPane({ page: { ...page, commits: [page.commits[0]!, ...page.commits], rows: [wide, ...page.rows], width: 151, hasMore: false } });
  const [first] = (await screen.findAllByRole("treeitem")) as HTMLElement[];
  // 日志一栏宽 1200（上面补的可视区）：右边四栏留够以后是 43 条泳道，提交号、说明、作者、日期都还在面板里。
  expect((container.querySelector(".idea-git-log") as HTMLElement).style.getPropertyValue("--idea-git-lanes")).toBe("43");
  const graph = first!.querySelector("svg")!;
  expect(graph.getAttribute("width")).toBe(String(43 * 20));
  // 泳道画不下的那个提交，节点落在最右边一条泳道上，不会整个看不见。
  expect(graph.querySelector("circle")!.getAttribute("cx")).toBe(String(42 * 20 + 10));
});

it("resizes the log columns from the header handles and reports the widths", async () => {
  sizedViewport();
  const onColumns = vi.fn();
  const columns = { graph: 80, hash: 62, repository: 88, summary: 240, author: 96, date: 64 };
  const { container } = renderPane({ columns, onColumns });
  await screen.findAllByRole("treeitem");
  const summary = container.querySelector<HTMLElement>('[role="separator"][aria-label="调整列宽 说明"]')!;
  fireEvent.keyDown(summary, { key: "ArrowRight" });
  expect(onColumns).toHaveBeenLastCalledWith({ ...columns, summary: 256 });
  fireEvent.keyDown(summary, { key: "ArrowLeft" });
  expect(onColumns).toHaveBeenLastCalledWith({ ...columns, summary: 240 });
  // 双击回到自适应：列宽交回给样式，不再记在本机。
  fireEvent.doubleClick(summary);
  expect(onColumns).toHaveBeenLastCalledWith(undefined);
});
