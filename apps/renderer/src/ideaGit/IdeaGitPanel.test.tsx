/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { ClientEvent, GitFileChange, GitOperation, GitRepositoryReadModel, WorkspaceId } from "@omp-studio/client-contract";
import type { IdeaGitApi, IdeaGitBlame, IdeaGitRequest, IdeaGitRepositoryUnit } from "../../../desktop/src/idea-git-shared";

import { DockProvider } from "../dock/DockContext";
import { DockFloatingLayer } from "../dock/DockRegions";
import { I18nProvider } from "../i18n";
import { WORKBENCH_PANELS } from "../panels/registry";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { getPreviewIdeaGitBlame, getPreviewIdeaGitDiff, getPreviewIdeaGitDetails, getPreviewIdeaGitLog, getPreviewIdeaGitRefs, getPreviewIdeaGitRepositories } from "../preview/ideaGitPreview";
import type { ClientStateSource } from "../workbench/types";
import { gitClientFixture } from "./testing/gitClientFixture";
import { IdeaGitPanel } from "./IdeaGitPanel";

const workspaceId = "workspace" as WorkspaceId;
const root = "C:/repos/app";
/** 这些用例的工作区里只有根仓库一个单元。 */
const [unit] = getPreviewIdeaGitRepositories().units as readonly [IdeaGitRepositoryUnit];
const refs = getPreviewIdeaGitRefs();
const oidOf = (name: string): string => [...refs.local, ...refs.remote].find(branch => branch.name === name)?.oid ?? "";
const modified: GitFileChange = { path: "package.json", index: "unmodified", worktree: "modified", conflicted: false };
const untracked: GitFileChange = { path: "notes.md", index: "unmodified", worktree: "untracked", conflicted: false };
const ok = (operation: GitOperation) => Promise.resolve({ operation: operation.kind, message: `${operation.kind} completed` });

/** jsdom 里元素没有尺寸。虚拟列表从 offsetWidth / offsetHeight 读滚动区的大小，再靠 ResizeObserver 跟着变；这里补上，行才会排出来。 */
let frame = new Map<number, FrameRequestCallback>(), nextFrame = 0;
function flush() { act(() => { const batch = frame; frame = new Map(); batch.forEach(fn => fn(0)); }); }
function sizedViewport() {
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => { const id = ++nextFrame; frame.set(id, fn); return id; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => { frame.delete(id); });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("adaptive-workbench") ? new DOMRect(0, 0, 1200, 800) : new DOMRect(0, 0, 600, 400);
  });
}

/** 桥直接拿演示数据回答，走的是真实的请求路径：发现只报根仓库，日志按窗口返回。 */
function stubBridge(blame: (path: string, oid: string | undefined) => IdeaGitBlame = (path, oid) => getPreviewIdeaGitBlame(path, oid)) {
  const request = vi.fn((request: IdeaGitRequest) => {
    if (request.kind === "repositories") return Promise.resolve({ units: [unit], truncated: false, skipped: 0 });
    if (request.kind === "refs") return Promise.resolve(refs);
    if (request.kind === "log") return Promise.resolve(getPreviewIdeaGitLog(request.units, request.window, request.filters));
    if (request.kind === "details") return Promise.resolve(getPreviewIdeaGitDetails(request.oid));
    if (request.kind === "diff") return Promise.resolve(getPreviewIdeaGitDiff(request.oid, request.path));
    if (request.kind === "blame") return Promise.resolve(blame(request.path, request.oid));
    return Promise.resolve(undefined);
  });
  // 模拟的桥只按请求种类分流，对不上 request 的泛型签名，断言一次。
  const bridge = { request, cancel: async () => undefined, onProgress: () => () => undefined, onChanged: () => () => undefined } as unknown as IdeaGitApi;
  vi.stubGlobal("ompStudioIdeaGit", bridge);
  return request;
}

function workTree(changes: readonly GitFileChange[], operation?: GitRepositoryReadModel["operation"]): GitRepositoryReadModel {
  return { workspaceId, isRepository: true, branch: "main", headOid: oidOf("main"), detached: false, unborn: false, ahead: 0, behind: 0, stashCount: 0, changes, revision: "rev1", ...(operation ? { operation } : {}) };
}

/** jsdom 不排版。手柄的形状决定它是竖是横：按 `width`×`height` 给它，别的元素都当作 600×400。 */
const handleShape = (width: number, height: number) => vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
  return this.classList.contains("idea-git-split") ? new DOMRect(0, 0, width, height) : new DOMRect(0, 0, 600, 400);
});

const zh = (pane: ReactNode) => <I18nProvider forcedLanguage="zh">{pane}</I18nProvider>;
const panel = (client: ClientStateSource) => <DockProvider definitions={WORKBENCH_PANELS}><div className="adaptive-workbench" /><IdeaGitPanel client={client} workspaceId={workspaceId} repositoryRoot={root} visible /><DockFloatingLayer /></DockProvider>;
const previewPanel = (client: ClientStateSource) => zh(<PreviewModeProvider switchEnabled>{panel(client)}</PreviewModeProvider>);
const menuItems = () => (screen.getAllByRole("menuitem") as HTMLElement[]).map(item => item.textContent);
const groups = () => screen.getAllByRole("group").map(group => group.getAttribute("aria-label"));
const logRows = () => within(screen.getByRole("tree", { name: "提交日志" })).getAllByRole("treeitem");
const confirmIn = (dialog: HTMLElement, name: string) => within(dialog).getByRole("button", { name }) as HTMLButtonElement;
const discoveries = (request: ReturnType<typeof stubBridge>) => request.mock.calls.filter(call => call[0].kind === "repositories").length;
/** 左栏里名字叫 `name` 的那一行（文件夹下面的叶子只显示自己这一段名字）。 */
const branchRow = (name: string) => screen.getByText(name, { selector: ".idea-git-label" }).closest<HTMLElement>(".idea-git-row")!;

afterEach(() => { cleanup(); flush(); frame.clear(); localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("runs an operation from a branch row's menu end to end, then redoes the discovery and rereads the working tree", async () => {
  sizedViewport();
  const request = stubBridge();
  const read = vi.fn(async (_name: string, _input: { readonly repositoryPath?: string | undefined }) => workTree([modified, untracked]));
  const setup = gitClientFixture(ok, read);
  render(zh(panel(setup.client)));

  // 没有选中提交时，右栏是未提交的更改，内容来自上游的仓库读模型，读的是当前仓库的操作目标。
  await waitFor(() => expect(groups()).toEqual(["未暂存", "未跟踪"]));
  expect(read).toHaveBeenCalledTimes(1);
  expect(read.mock.calls[0]?.[0]).toBe("git.repository.get");
  expect(read.mock.calls[0]?.[1]).toEqual({ workspaceId, repositoryPath: unit.root });
  // 发现之后让引擎盯住这个单元。
  expect(request.mock.calls.some(call => call[0].kind === "watch")).toBe(true);

  fireEvent.contextMenu(await screen.findByText("mermaid-theme", { selector: ".idea-git-label" }).then(element => element.closest<HTMLElement>(".idea-git-row")!));
  fireEvent.click(screen.getByRole("menuitem", { name: "删除分支" }));
  const dialog = await screen.findByRole("dialog");
  // 对话框打开后：这个单元里能写的另一个 worktree 也读出来，对话框里可以换操作目标（adrs/008）。
  await waitFor(() => expect(read.mock.calls.map(call => call[1])).toEqual([
    { workspaceId, repositoryPath: unit.root }, { workspaceId, repositoryPath: "/preview/omp-studio-ui" },
  ]));
  fireEvent.click(within(dialog).getByRole("combobox", { name: "操作目标" }));
  fireEvent.click(screen.getByRole("option", { name: "omp-studio-ui" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "我知道这个操作会丢东西，继续" }));
  fireEvent.click(confirmIn(dialog, "删除分支"));
  await waitFor(() => expect(setup.commands).toEqual([{ workspaceId, repositoryPath: "/preview/omp-studio-ui", operation: { kind: "branch.delete", name: "fix/mermaid-theme", force: false, expectedRevision: "rev1" } }]));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByText("完成：删除分支")).toBeDefined();
  // 成功之后重做一次发现；对话框关了，工作区只重读当前仓库的操作目标。
  await waitFor(() => expect(discoveries(request)).toBe(2));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
  expect(read.mock.calls.at(-1)?.[1]).toEqual({ workspaceId, repositoryPath: unit.root });
}, 10_000);

it("stashes from the Local branches title, then redoes the discovery and rereads the working tree", async () => {
  sizedViewport();
  const request = stubBridge();
  const read = vi.fn(async (_name: string, _input: { readonly repositoryPath?: string | undefined }) => workTree([modified, untracked]));
  const setup = gitClientFixture(ok, read);
  render(zh(panel(setup.client)));
  await waitFor(() => expect(groups()).toEqual(["未暂存", "未跟踪"]));
  fireEvent.contextMenu(document.querySelector<HTMLElement>(".idea-git-section-title")!);
  expect(menuItems()).toEqual(["新建分支", "贮藏更改", "应用最近一条贮藏", "丢弃最近一条贮藏"]);
  fireEvent.click(screen.getByRole("menuitem", { name: "贮藏更改" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("贮藏更改");
  // 对话框打开后：这个单元里能写的另一个 worktree 也读出来，对话框里可以换操作目标（adrs/008）。
  await waitFor(() => expect(read.mock.calls.map(call => call[1])).toEqual([
    { workspaceId, repositoryPath: unit.root }, { workspaceId, repositoryPath: "/preview/omp-studio-ui" },
  ]));
  fireEvent.click(screen.getByRole("checkbox", { name: "带上未跟踪的文件" }));
  fireEvent.click(confirmIn(dialog, "贮藏更改"));
  await waitFor(() => expect(setup.commands).toEqual([{ workspaceId, repositoryPath: unit.root, operation: { kind: "stash.push", includeUntracked: true } }]));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByText("完成：贮藏更改")).toBeDefined();
  // 成功之后重做一次发现；对话框关了，工作区只重读当前仓库的操作目标。
  await waitFor(() => expect(discoveries(request)).toBe(2));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
  expect(read.mock.calls.at(-1)?.[1]).toEqual({ workspaceId, repositoryPath: unit.root });
}, 10_000);

it("has no head row: Refresh sits at the end of the filter row, and the details pane cannot be closed", async () => {
  sizedViewport();
  const request = stubBridge();
  render(zh(panel(gitClientFixture(ok, async () => workTree([modified])).client)));
  await waitFor(() => expect(logRows().length).toBeGreaterThan(0));
  expect(document.querySelector(".idea-git-head")).toBeNull();
  expect(screen.queryByText("IdeaGit")).toBeNull();
  // 针对分支、标签、远程、贮藏的四个菜单和「详情」开关都没有了。
  expect(screen.queryByRole("toolbar", { name: "Git 操作" })).toBeNull();
  expect(screen.queryByRole("button", { name: "详情" })).toBeNull();
  // 「刷新」在过滤栏的行尾。
  const refreshButton = screen.getByRole("button", { name: "刷新" });
  expect(refreshButton.closest(".idea-git-filter-tools")).not.toBeNull();
  expect(refreshButton.closest(".idea-git-filters")).not.toBeNull();
  // 右栏一直在：没有选中提交时是未提交的更改，两根手柄都在。
  expect(document.querySelector(".idea-git-details")).not.toBeNull();
  expect([...document.querySelectorAll(".idea-git-split")]).toHaveLength(2);

  // 「刷新」重做发现、重读提交日志。
  const logs = request.mock.calls.filter(call => call[0].kind === "log").length;
  fireEvent.click(refreshButton);
  await waitFor(() => expect(discoveries(request)).toBe(2));
  await waitFor(() => expect(request.mock.calls.filter(call => call[0].kind === "log").length).toBeGreaterThan(logs));
}, 10_000);

it("keeps Refresh on its own row when the discovery failed, so it can be retried", async () => {
  sizedViewport();
  const request = stubBridge();
  request.mockImplementationOnce(() => Promise.reject<never>(new Error("git not found")));
  render(zh(panel(gitClientFixture(ok).client)));
  await screen.findByText(/git not found/u);
  // 没有仓库可列：过滤栏里只有行尾的「刷新」，发现失败了还能重试。
  const refreshButton = screen.getByRole("button", { name: "刷新" });
  expect((refreshButton as HTMLButtonElement).disabled).toBe(false);
  expect(refreshButton.closest(".idea-git-filters")).not.toBeNull();
  expect(discoveries(request)).toBe(1);
  fireEvent.click(refreshButton);
  await waitFor(() => expect(discoveries(request)).toBe(2));
  await waitFor(() => expect(screen.queryByText(/git not found/u)).toBeNull());
}, 10_000);

it("pushes the branch that was right-clicked to its remote, on the worktree chosen in the dialog", async () => {
  sizedViewport();
  stubBridge();
  const read = vi.fn(async (_name: string, _input: { readonly repositoryPath?: string | undefined }) => workTree([modified]));
  const setup = gitClientFixture(ok, read);
  render(zh(panel(setup.client)));
  // 左键点一下什么也不发生，右键才出菜单。
  fireEvent.click(await screen.findByText("mermaid-theme", { selector: ".idea-git-label" }));
  expect(screen.queryByRole("menu")).toBeNull();
  fireEvent.contextMenu(branchRow("mermaid-theme"));
  expect(menuItems()).toEqual(["切换到这个分支", "新建分支", "合并到当前分支", "把当前分支变基到这里", "推送", "重命名分支", "删除分支"]);
  fireEvent.click(screen.getByRole("menuitem", { name: "推送" }));

  // 这个分支没有上游：远程填的是 origin，并且会把它设为上游；分支就是右键的那一个。
  const dialog = await screen.findByRole("dialog");
  expect((within(dialog).getByRole("textbox", { name: "远程" }) as HTMLInputElement).value).toBe("origin");
  expect((within(dialog).getByRole("textbox", { name: "分支" }) as HTMLInputElement).value).toBe("fix/mermaid-theme");
  expect((within(dialog).getByRole("checkbox", { name: "设为上游" }) as HTMLInputElement).checked).toBe(true);
  // 根仓库里有两个能写的 worktree（adrs/008）：操作落在哪一个，在对话框里选。
  fireEvent.click(within(dialog).getByRole("combobox", { name: "操作目标" }));
  fireEvent.click(screen.getByRole("option", { name: "omp-studio-ui" }));
  fireEvent.click(confirmIn(dialog, "推送"));
  await waitFor(() => expect(setup.commands).toEqual([{
    workspaceId, repositoryPath: "/preview/omp-studio-ui", operation: { kind: "push", remote: "origin", branch: "fix/mermaid-theme", setUpstream: true },
  }]));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByText("完成：推送")).toBeDefined();
}, 10_000);

it("acts on the selected commit, and makes a destructive one confirm first", async () => {
  sizedViewport();
  stubBridge();
  const setup = gitClientFixture(ok, async () => workTree([modified]));
  render(zh(panel(setup.client)));

  const [, current] = await waitFor(() => logRows());
  fireEvent.click(current!);
  await waitFor(() => expect(screen.getByRole("button", { name: "操作" })).toBeDefined());
  fireEvent.click(screen.getByRole("button", { name: "操作" }));
  expect(menuItems()).toEqual(["新建分支", "新建标签", "检出这个提交（分离 HEAD）", "把当前分支重置到这里", "拣选这个提交", "还原这个提交", "把当前分支变基到这里"]);

  fireEvent.click(screen.getByRole("menuitem", { name: "把当前分支重置到这里" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain(oidOf("main").slice(0, 10));
  expect(confirmIn(dialog, "把当前分支重置到这里").disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: "我知道这个操作会丢东西，继续" }));
  fireEvent.click(confirmIn(dialog, "把当前分支重置到这里"));
  // 提交上的操作落在它所属的那个单元的操作目标上。
  await waitFor(() => expect(setup.commands).toEqual([{ workspaceId, repositoryPath: unit.root, operation: { kind: "reset", mode: "mixed", ref: oidOf("main"), expectedRevision: "rev1" } }]));
}, 10_000);

it("deletes a tag by its name, not by the commit it points to", async () => {
  sizedViewport();
  stubBridge();
  const setup = gitClientFixture(ok, async () => workTree([]));
  render(zh(panel(setup.client)));
  fireEvent.contextMenu(await screen.findByText("v0.8.1", { selector: ".idea-git-label" }).then(element => element.closest<HTMLElement>(".idea-git-row")!));
  fireEvent.click(screen.getByRole("menuitem", { name: "删除标签" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(screen.getByRole("checkbox", { name: "我知道这个操作会丢东西，继续" }));
  fireEvent.click(confirmIn(dialog, "删除标签"));
  await waitFor(() => expect(setup.commands).toEqual([{ workspaceId, repositoryPath: unit.root, operation: { kind: "tag.delete", name: "v0.8.1" } }]));
}, 10_000);

it("follows upstream's repository-changed event and offers to continue or abort an operation that is in progress", async () => {
  sizedViewport();
  const request = stubBridge();
  let rebasing = false;
  const read = vi.fn(async () => workTree([], rebasing ? "rebase" : undefined));
  const setup = gitClientFixture(ok, read);
  render(zh(panel(setup.client)));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  expect(screen.queryByText("有一个变基还没有做完")).toBeNull();

  rebasing = true;
  await act(async () => { setup.emit({ kind: "git.repository.changed", repository: { workspaceId, reason: "external" } } as ClientEvent); });
  await waitFor(() => expect(screen.getByText("有一个变基还没有做完")).toBeDefined());
  // 上游说仓库变了：重做发现，工作区重读。
  expect(discoveries(request)).toBe(2);
  expect(read).toHaveBeenCalledTimes(2);

  // 「中止」针对的就是上下文里那个进行中的操作，落在右栏选中的仓库上。
  fireEvent.click(screen.getByRole("button", { name: "中止" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("丢掉进行中的操作留下的改动，回到开始之前。");
  fireEvent.click(screen.getByRole("checkbox", { name: "我知道这个操作会丢东西，继续" }));
  fireEvent.click(confirmIn(dialog, "中止"));
  await waitFor(() => expect(setup.commands.map(entry => [entry.repositoryPath, entry.operation])).toEqual([[unit.root, { kind: "abort", operation: "rebase" }]]));
}, 10_000);

it("goes from a blamed line of the uncommitted changes to its commit, filtering the log to it when it is not loaded", async () => {
  sizedViewport();
  const outside = "f".repeat(40);
  const request = stubBridge(path => ({ binary: false, truncated: false, lines: [{ number: 1, text: "old line", oid: outside, author: "Ann", authoredAt: "2026-01-01T00:00:00+08:00", summary: "ancient", path }] }));
  render(zh(panel(gitClientFixture(ok, async () => workTree([modified])).client)));
  fireEvent.click(await screen.findByRole("button", { name: "归属" }));
  fireEvent.click(await screen.findByRole("button", { name: "old line" }));

  // 右栏换成了那个提交，读的是它的详情。
  await waitFor(() => expect(request.mock.calls.some(call => call[0].kind === "details" && call[0].oid === outside)).toBe(true));
  // 它不在已经取到的日志里：清掉别的过滤器，按提交号把它筛出来。
  await waitFor(() => expect(request.mock.calls.some(call => call[0].kind === "log" && call[0].filters?.text === outside.slice(0, 12))).toBe(true));
}, 10_000);

it("resizes the panes from the handles between them, and remembers the sizes", async () => {
  sizedViewport();
  stubBridge();
  // 上次拖成的大小记在本机，这次打开还是这样。
  localStorage.setItem("omp.ideaGit.layout", JSON.stringify({ branches: 300, details: 500, stackedBranches: 120, stackedDetails: 260, message: 160 }));
  render(zh(panel(gitClientFixture(ok, async () => workTree([modified])).client)));
  await waitFor(() => expect(logRows()).toHaveLength(11));
  const body = document.querySelector<HTMLElement>(".idea-git-body")!;
  expect(body.style.getPropertyValue("--idea-git-branches")).toBe("300px");
  expect(body.style.getPropertyValue("--idea-git-details")).toBe("500px");
  // 没有选中提交时右栏是未提交的更改：只有两根手柄。
  const [branches, details] = [screen.getByRole("separator", { name: "调整分支栏的大小" }), screen.getByRole("separator", { name: "调整详情栏的大小" })];
  // 手柄夹在分支栏和提交日志之间、提交日志和详情之间。
  expect(branches.previousElementSibling?.classList.contains("idea-git-branches")).toBe(true);
  expect(branches.nextElementSibling?.classList.contains("idea-git-log")).toBe(true);
  expect(details.previousElementSibling?.classList.contains("idea-git-log")).toBe(true);
  expect(details.nextElementSibling?.classList.contains("idea-git-details")).toBe(true);
  // 面板够宽时手柄是竖着的：回到默认大小改的是宽。
  handleShape(6, 400);
  fireEvent.keyDown(branches, { key: "Enter" });
  fireEvent.keyDown(details, { key: "Enter" });
  expect(body.style.getPropertyValue("--idea-git-branches")).toBe("220px");
  expect(body.style.getPropertyValue("--idea-git-details")).toBe("420px");
  expect(JSON.parse(localStorage.getItem("omp.ideaGit.layout") ?? "{}")).toMatchObject({ branches: 220, details: 420, stackedBranches: 120, message: 160 });
  // 面板变窄、上下排时手柄是横着的：同一个手柄改的是高。
  handleShape(400, 6);
  fireEvent.keyDown(branches, { key: "Enter" });
  expect(body.style.getPropertyValue("--idea-git-stacked-branches")).toBe("160px");
  expect(body.style.getPropertyValue("--idea-git-branches")).toBe("220px");

  // 选中一个提交：右栏里提交说明和变更文件之间还有一根。
  const [, current] = await waitFor(() => logRows());
  fireEvent.click(current!);
  const message = await screen.findByRole("separator", { name: "调整提交说明的高度" });
  expect(message.previousElementSibling?.classList.contains("idea-git-details-message")).toBe(true);
  expect(message.nextElementSibling?.classList.contains("idea-git-changes")).toBe(true);
  expect(document.querySelector<HTMLElement>(".idea-git-details")!.style.getPropertyValue("--idea-git-message")).toBe("160px");
  fireEvent.keyDown(message, { key: "Enter" });
  expect(JSON.parse(localStorage.getItem("omp.ideaGit.layout") ?? "{}")).toMatchObject({ message: 93 });

  // 差异对话框默认并排；在里面换成统一查看器，也记在这里，下次打开还是统一。
  fireEvent.click(screen.getAllByRole("treeitem").find(element => element.textContent?.includes("package.json"))!);
  const diff = await screen.findByRole("dialog", { name: "差异" });
  flush(); flush();
  await waitFor(() => expect(document.querySelector(".idea-git-diff-scroll.diff-split")).not.toBeNull());
  fireEvent.click(screen.getByRole("radio", { name: "上下对照" }));
  await waitFor(() => expect(document.querySelector(".idea-git-diff-scroll.diff-split")).toBeNull());
  expect(JSON.parse(localStorage.getItem("omp.ideaGit.layout") ?? "{}")).toMatchObject({ viewer: "unified" });
}, 10_000);

it("marks the filter row as a demo and draws the buttons disabled in preview, with all three demo repositories", async () => {
  sizedViewport();
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  render(previewPanel(gitClientFixture(ok).client));
  await screen.findByText("演示");
  expect(screen.getByText("演示").closest(".idea-git-filters")).not.toBeNull();
  // 右栏默认是当前仓库（根仓库）的未提交更改。
  await waitFor(() => expect(groups()).toEqual(["已暂存", "未暂存", "未跟踪"]));
  await waitFor(() => expect(logRows()).toHaveLength(19));
  // 合并时间线上每一行都写着它属于哪个仓库；日志不分段，没有仓库、目录的标题行。
  expect(new Set(logRows().map(row => row.querySelector(".idea-git-repository")?.textContent))).toEqual(new Set(["omp-studio", "oh-my-pi", "devkit"]));
  expect(document.querySelector(".idea-git-group, .idea-git-twisty")).toBeNull();
  const writeButtons = (screen.getAllByRole("button") as HTMLButtonElement[]).filter(button => /暂存|丢弃|提交/u.test(button.textContent ?? ""));
  expect(writeButtons.length).toBeGreaterThan(0);
  for (const button of writeButtons) expect(button.disabled).toBe(true);
});

it("shows nothing while no repository is ticked, and everything again once Select all is ticked", async () => {
  sizedViewport();
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  render(previewPanel(gitClientFixture(ok).client));
  await waitFor(() => expect(logRows()).toHaveLength(19));
  fireEvent.click(screen.getByRole("button", { name: "全部仓库" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "全选" }));
  // 一个仓库都不参与：按钮写着 0 个，三栏都说没有勾选仓库。
  await waitFor(() => expect(screen.getByRole("button", { name: "0 个仓库" })).toBeDefined());
  expect(screen.queryByRole("tree", { name: "提交日志" })).toBeNull();
  expect(document.querySelector(".idea-git-section")).toBeNull();
  expect(screen.getAllByText("没有勾选仓库")).toHaveLength(3);
  fireEvent.click(screen.getByRole("checkbox", { name: "全选" }));
  await waitFor(() => expect(logRows()).toHaveLength(19));
  expect(screen.getByRole("button", { name: "全部仓库" })).toBeDefined();
}, 10_000);

it("shows the log of the branch that was double-clicked, and marks the row", async () => {
  sizedViewport();
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  render(previewPanel(gitClientFixture(ok).client));
  await waitFor(() => expect(logRows()).toHaveLength(19));
  const row = await screen.findByText("mermaid-theme", { selector: ".idea-git-label" }).then(element => element.closest<HTMLElement>(".idea-git-row")!);
  // 演示模式没有桌面桥：右键没有菜单，双击照样看它的提交。
  fireEvent.contextMenu(row);
  expect(screen.queryByRole("menu")).toBeNull();
  fireEvent.doubleClick(row);
  // 中间只剩这个分支能到达的 4 个提交；过滤栏的「分支」写着它，左栏把它标出来。
  await waitFor(() => expect(logRows()).toHaveLength(4));
  expect(logRows().map(line => line.textContent)).toEqual([
    expect.stringContaining("mermaid: 统一主题色"), expect.stringContaining("添加会话导出"), expect.stringContaining("添加对话列表"), expect.stringContaining("初始化项目骨架"),
  ]);
  expect(screen.getByRole("combobox", { name: "分支" }).textContent).toContain("fix/mermaid-theme");
  expect(row.hasAttribute("data-selected")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "清除过滤器" }));
  await waitFor(() => expect(logRows()).toHaveLength(19));
  expect(row.hasAttribute("data-selected")).toBe(false);
});

it("says so when this build has no desktop bridge", async () => {
  render(zh(panel(gitClientFixture(ok).client)));
  expect(await screen.findByText("当前环境没有桌面桥，IdeaGit 无法读取仓库。")).toBeDefined();
});

it("returns to the uncommitted changes from a selected commit", async () => {
  sizedViewport();
  stubBridge();
  render(zh(panel(gitClientFixture(ok, async () => workTree([modified])).client)));
  const [, current] = await waitFor(() => logRows());
  fireEvent.click(current!);
  fireEvent.click(await screen.findByRole("button", { name: "未提交的更改" }));
  await waitFor(() => expect(groups()).toEqual(["未暂存"]));
});

it("forgets the selected commit when the workspace changes to another repository", async () => {
  sizedViewport();
  stubBridge();
  const setup = gitClientFixture(ok, async () => workTree([modified]));
  const pane = (repositoryRoot: string) => zh(<DockProvider definitions={WORKBENCH_PANELS}><div className="adaptive-workbench" /><IdeaGitPanel client={setup.client} workspaceId={workspaceId} repositoryRoot={repositoryRoot} visible /><DockFloatingLayer /></DockProvider>);
  const view = render(pane(root));
  const [, current] = await waitFor(() => logRows());
  fireEvent.click(current!);
  await waitFor(() => expect(screen.getByRole("button", { name: "操作" })).toBeDefined());

  // 换了工作区就是换了仓库：旧仓库里选中的提交不带过去，右栏回到未提交的更改。
  view.rerender(pane("C:/repos/other"));
  await waitFor(() => expect(groups()).toEqual(["未暂存"]));
  expect(screen.queryByRole("button", { name: "操作" })).toBeNull();
}, 10_000);
