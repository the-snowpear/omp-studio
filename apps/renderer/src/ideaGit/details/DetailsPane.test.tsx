/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { GitOperation, WorkspaceId } from "@omp-studio/client-contract";
import type { IdeaGitApi, IdeaGitRequest } from "../../../../desktop/src/idea-git-shared";

import { I18nProvider } from "../../i18n";
import { getPreviewIdeaGitBlame, getPreviewIdeaGitDiff, getPreviewIdeaGitDetails, getPreviewIdeaGitRefs, getPreviewIdeaGitRepositories, getPreviewIdeaGitWorkTree, previewHistoryOf } from "../../preview/ideaGitPreview";
import { gitClientFixture } from "../testing/gitClientFixture";
import type { IdeaGitWorkTrees } from "../useIdeaGitWorkTrees";
import { DetailsPane, type DetailsPaneProps } from "./DetailsPane";

const refs = getPreviewIdeaGitRefs();
const unit = getPreviewIdeaGitRepositories().units[0]!;
const oidOf = (name: string): string => [...refs.local, ...refs.remote].find(branch => branch.name === name)?.oid ?? "";
const pick = (oid: string | undefined) => ({ unit: unit.key, oid: oid ?? "" });
const ok = (operation: GitOperation) => Promise.resolve({ operation: operation.kind, message: "ok" });
/** 根仓库的上游读模型到了。 */
const workTrees: IdeaGitWorkTrees = { get: () => ({ state: "ready", repository: getPreviewIdeaGitWorkTree(), error: undefined }), invalidate: () => undefined };

/** 演示差异的三处：改了几行、只加、只删。统一视图里每一处包含的行。 */
const FIRST = ["delete", "add", "add", "add"];
const SECOND = ["add", "add"];
const THIRD = ["delete", "delete"];

/** jsdom 里元素没有尺寸。虚拟列表从 offsetWidth / offsetHeight 读滚动区的大小，再靠 ResizeObserver 跟着变；这里补上，行才会排出来。 */
function sizedViewport() {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(400);
}

/** 桥直接拿演示数据回答，走的是真实的请求路径。 */
function stubBridge() {
  const request = vi.fn((request: IdeaGitRequest) => {
    if (request.kind === "details") return Promise.resolve(getPreviewIdeaGitDetails(request.oid));
    if (request.kind === "diff") return Promise.resolve(getPreviewIdeaGitDiff(request.oid, request.path));
    if (request.kind === "blame") return Promise.resolve(getPreviewIdeaGitBlame(request.path, request.oid));
    return Promise.resolve(undefined);
  });
  // 模拟的桥只按请求种类分流，对不上 request 的泛型签名，断言一次。
  const bridge = { request, cancel: async () => undefined, onProgress: () => () => undefined, onChanged: () => () => undefined } as unknown as IdeaGitApi;
  vi.stubGlobal("ompStudioIdeaGit", bridge);
  return request;
}

const props = (overrides: Partial<Omit<DetailsPaneProps, "onSelectCommit">> = {}): DetailsPaneProps => ({
  client: gitClientFixture(ok).client,
  workspaceId: "workspace" as WorkspaceId,
  units: [unit],
  selection: pick(oidOf("main")),
  changesUnit: undefined,
  onChangesUnit: vi.fn(),
  target: undefined,
  onTarget: vi.fn(),
  messageHeight: 93,
  onMessageHeight: vi.fn(),
  viewer: "unified",
  onViewer: vi.fn(),
  visible: true,
  workTrees,
  actionsEnabled: false,
  onChanged: vi.fn(),
  onSelectCommit: vi.fn(),
  onShowChanges: vi.fn(),
  ...overrides,
});
const pane = (value: DetailsPaneProps) => <I18nProvider forcedLanguage="zh"><DetailsPane {...value} /></I18nProvider>;

const names = () => screen.getAllByRole("treeitem").map(row => row.textContent).join("|");
const rowNamed = (name: string) => screen.getAllByRole("treeitem").find(row => row.querySelector(".idea-git-label")?.textContent === name);
/** 树里选中的文件：所在的层数和它的名字（根目录下的 package.json 和 packages/platform/ 下同名的那一个层数不一样）。 */
const selectedFiles = () => [...document.querySelectorAll(".idea-git-tree-row[aria-selected]")].map(row => `${row.getAttribute("aria-level")}:${row.querySelector(".idea-git-label")?.textContent}`);
/** 差异在对话框里，画在 body 下：按整个文档找。 */
const dialog = () => screen.getByRole("dialog", { name: "差异" });
const button = (name: string) => within(dialog()).getByRole("button", { name }) as HTMLButtonElement;
const diffLines = () => [...document.querySelectorAll(".idea-git-diff-line")].map(line => `${line.getAttribute("data-kind")}:${line.textContent}`).join("\n");
const diffText = () => document.querySelector(".idea-git-diff")?.textContent ?? "";
/** 现在看的那一处差异包含哪些行。 */
const current = () => [...document.querySelectorAll(".idea-git-diff-line[data-current]")].map(line => line.getAttribute("data-kind"));
const status = () => dialog().querySelector(".idea-git-diff-status")?.textContent;
const fileShown = () => dialog().querySelector(".create-branch-sub")?.textContent;
const blameMeta = () => screen.getAllByRole("listitem").map(row => row.querySelector(".idea-git-blame-meta")?.textContent);
/** 未提交的更改里某一行的某个按钮。 */
function changeButton(path: string, name: string): HTMLElement {
  const row = [...document.querySelectorAll<HTMLElement>(".idea-git-change-row")].find(element => element.querySelector(".idea-git-label")?.textContent === path);
  const button = row === undefined ? undefined : [...row.querySelectorAll("button")].find(element => element.textContent === name);
  if (button === undefined) throw new Error(`no button "${name}" in the row of ${path}`);
  return button;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("shows the commit's message, author and changed files, and opens a file's diff in a dialog when it is clicked", async () => {
  sizedViewport();
  const request = stubBridge();
  const { container } = render(pane(props()));
  // 子目录在前、文件在后，都按名字排。
  await waitFor(() => expect(names(), names()).toBe("packages1|platform1|package.json+1−1|package.json+2−2"));
  expect(container.querySelector(".idea-git-details-meta")?.textContent).toContain("Lei Zhuang");
  expect(container.querySelector(".idea-git-details-message")?.textContent).toContain("冲突两处");
  // 详情、差异都从选中提交所属的那个单元读。
  expect(request.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ kind: "details", repositoryRoot: unit.root, oid: oidOf("main") }));
  // 右栏里没有「差异」「归属」页签，也没有文件视图：还没有选文件时目录不能因为「都没有路径」被当成选中，也不为差异发请求。
  expect(screen.queryAllByRole("tab")).toEqual([]);
  expect(document.querySelector(".idea-git-diff")).toBeNull();
  expect(screen.queryAllByRole("treeitem", { selected: true })).toEqual([]);
  expect(request).toHaveBeenCalledTimes(1);

  fireEvent.click(rowNamed("package.json")!);
  await dialog();
  // 对话框写明是哪个文件，右边写有几处差异。
  expect(fileShown()).toBe("packages/platform/package.json");
  await waitFor(() => expect(diffLines(), diffLines()).toBe([
    "hunk:@@ -12,7 +12,9 @@ export function render(source: string) {",
    "context:1212  const cache = readCache();",
    "delete:13−  return cache.get(source);",
    "add:13+  const entry = cache.get(source);",
    "add:14+  if (entry === undefined) return fallback(source);",
    "add:15+  return entry;",
    "context:1416}",
    "hunk:@@ -31,4 +33,6 @@ export function clear(source: string) {",
    "context:3133  const key = normalize(source);",
    "add:34+  if (key === undefined) return;",
    "add:35+  cache.set(key, undefined);",
    "context:3236  return cache.delete(key);",
    "hunk:@@ -48,3 +52,2 @@ export function stats() {",
    "context:4852  const size = cache.size;",
    "delete:49−  const hits = readCounter();",
    "delete:50−  const misses = readCounter();",
    "context:5153  return { size };",
  ].join("\n")));
  expect(status()).toBe("3 个差异");
  expect(selectedFiles()).toEqual(["3:package.json"]);
  expect(request.mock.calls.at(-1)?.[0], JSON.stringify(request.mock.calls.map(call => call[0]))).toEqual(expect.objectContaining({ kind: "diff", oid: oidOf("main"), path: "packages/platform/package.json" }));
});

it("closes the diff dialog with Escape, the close button or a click outside, and keeps it for a click inside", async () => {
  sizedViewport();
  stubBridge();
  render(pane(props()));
  await waitFor(() => expect(names(), names()).toContain("packages1"));
  fireEvent.click(rowNamed("package.json")!);
  await dialog();
  // 打开后焦点落在「关闭」上。
  const close = button("关闭");
  expect(document.activeElement).toBe(close);
  // 在对话框里面按下不关。
  fireEvent.mouseDown(close);
  expect(screen.getByRole("dialog")).toBe(dialog());
  fireEvent.keyDown(dialog(), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  fireEvent.click(rowNamed("package.json")!);
  await dialog();
  fireEvent.mouseDown(document.querySelector(".modal-backdrop")!);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  fireEvent.click(rowNamed("package.json")!);
  fireEvent.click(button("关闭"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  // 关掉之后不再有差异；树里还选着最后看的那个文件（IDEA 也是这样）。
  expect(selectedFiles()).toEqual(["3:package.json"]);
  expect(document.querySelector(".idea-git-diff")).toBeNull();
});

it("moves between differences and files the way IDEA does: no wrap inside a file, press again to cross into the next file", async () => {
  sizedViewport();
  stubBridge();
  render(pane(props()));
  await waitFor(() => expect(names(), names()).toContain("packages1"));
  // 树的顺序：先是 packages/platform/package.json，再是 package.json。
  fireEvent.click(rowNamed("package.json")!);
  await dialog();
  await waitFor(() => expect(current()).toEqual(FIRST));
  expect(fileShown()).toBe("packages/platform/package.json");
  // 打开后看的是第一处差异：它前面没有差异，也没有上一个文件可比。
  expect(button("上一个差异").disabled).toBe(true);
  expect(button("下一个差异").disabled).toBe(false);
  expect(button("比较上一个文件").disabled).toBe(true);
  expect(button("比较下一个文件").disabled).toBe(false);

  fireEvent.click(button("下一个差异"));
  expect(current()).toEqual(SECOND);
  fireEvent.click(button("下一个差异"));
  expect(current()).toEqual(THIRD);
  // 到了这个文件的最后一处：有下一个文件，先只提示，再按一次才换过去。
  fireEvent.click(button("下一个差异"));
  expect(fileShown()).toBe("packages/platform/package.json");
  expect(within(dialog()).getByText("再按一次转到下一个文件")).toBeDefined();
  // 提示按一下鼠标就没有了；「再按一次」还留着，下次按直接换文件。
  fireEvent.pointerDown(document.body);
  expect(dialog().querySelector(".idea-git-diff-hint")).toBeNull();
  fireEvent.click(button("下一个差异"));
  await waitFor(() => expect(fileShown()).toBe("package.json"));
  // 换过来的文件从第一处差异看起，树里选中的跟着换，提示没有了。
  await waitFor(() => expect(current()).toEqual(FIRST));
  expect(selectedFiles()).toEqual(["1:package.json"]);
  expect(dialog().querySelector(".idea-git-diff-hint")).toBeNull();

  // 最后一个文件：没有下一个文件可比；最后一处差异之后再按也不动。
  expect(button("比较下一个文件").disabled).toBe(true);
  fireEvent.click(button("下一个差异"));
  fireEvent.click(button("下一个差异"));
  expect(current()).toEqual(THIRD);
  expect(button("下一个差异").disabled).toBe(true);
  fireEvent.click(button("上一个差异"));
  expect(current()).toEqual(SECOND);
  fireEvent.click(button("上一个差异"));
  fireEvent.click(button("上一个差异"));
  expect(within(dialog()).getByText("再按一次转到上一个文件")).toBeDefined();
  expect(fileShown()).toBe("package.json");
  fireEvent.click(button("上一个差异"));
  await waitFor(() => expect(fileShown()).toBe("packages/platform/package.json"));
  // 按差异从下一个文件回来：看的是这个文件的最后一处（IDEA 的 ScrollToPolicy）。
  await waitFor(() => expect(current()).toEqual(THIRD));

  // 快捷键和 IDEA 一样：F7 / Shift+F7 换差异，Alt+Shift+←/→ 换文件。
  fireEvent.keyDown(dialog(), { key: "F7" });
  expect(within(dialog()).getByText("再按一次转到下一个文件")).toBeDefined();
  fireEvent.keyDown(dialog(), { key: "F7" });
  await waitFor(() => expect(fileShown()).toBe("package.json"));
  await waitFor(() => expect(current()).toEqual(FIRST));
  fireEvent.keyDown(dialog(), { key: "F7" });
  expect(current()).toEqual(SECOND);
  fireEvent.keyDown(dialog(), { key: "F7", shiftKey: true });
  expect(current()).toEqual(FIRST);
  // 比较上一个文件不是按差异走的：过来的文件从第一处看起。
  fireEvent.keyDown(dialog(), { key: "ArrowLeft", altKey: true, shiftKey: true });
  await waitFor(() => expect(fileShown()).toBe("packages/platform/package.json"));
  await waitFor(() => expect(current()).toEqual(FIRST));
  fireEvent.keyDown(dialog(), { key: "ArrowRight", altKey: true, shiftKey: true });
  await waitFor(() => expect(fileShown()).toBe("package.json"));
  expect(selectedFiles()).toEqual(["1:package.json"]);
}, 10_000);

it("shows the diff side by side with word highlights and linked changes, scrolls both sides together, and switches viewer on request", async () => {
  sizedViewport();
  stubBridge();
  const onViewer = vi.fn();
  render(pane(props({ viewer: "side", onViewer })));
  await waitFor(() => expect(names(), names()).toContain("packages1"));
  fireEvent.click(rowNamed("package.json")!);
  await dialog();
  await waitFor(() => expect(document.querySelectorAll(".idea-git-side-link")).toHaveLength(3));
  const [left, right] = [...document.querySelectorAll<HTMLElement>(".idea-git-side-pane")];
  const lines = (side: HTMLElement) => [...side.querySelectorAll(".idea-git-diff-line")].map(line => `${line.getAttribute("data-kind") ?? "blank"}:${line.textContent}`);
  // 没改动的行左右对齐；改动的行按位置配对，多出来的那一边空着；两段之间隔一道线。
  expect(lines(left!)).toEqual([
    "context:12  const cache = readCache();", "delete:13  return cache.get(source);", "blank:", "blank:", "context:14}", "blank:",
    "context:31  const key = normalize(source);", "blank:", "blank:", "context:32  return cache.delete(key);", "blank:",
    "context:48  const size = cache.size;", "delete:49  const hits = readCounter();", "delete:50  const misses = readCounter();", "context:51  return { size };",
  ]);
  expect(lines(right!)).toEqual([
    "context:12  const cache = readCache();", "add:13  const entry = cache.get(source);", "add:14  if (entry === undefined) return fallback(source);", "add:15  return entry;", "context:16}", "blank:",
    "context:33  const key = normalize(source);", "add:34  if (key === undefined) return;", "add:35  cache.set(key, undefined);", "context:36  return cache.delete(key);", "blank:",
    "context:52  const size = cache.size;", "blank:", "blank:", "context:53  return { size };",
  ]);
  // 配对的两行里，改动过的词单独标出来。
  expect(left!.querySelector(".idea-git-diff-word")?.textContent).toBe("return");
  expect(right!.querySelector(".idea-git-diff-word")?.textContent).toBe("const");
  // 三处差异三种连线，选中的是第一处。
  const links = [...document.querySelectorAll(".idea-git-side-link")];
  expect(links.map(link => link.getAttribute("data-kind"))).toEqual(["changed", "inserted", "deleted"]);
  expect(links.map(link => link.hasAttribute("data-current"))).toEqual([true, false, false]);
  expect(status()).toBe("3 个差异");
  // 点最后一处的连线：选中它，框画在它的行上，不滚动。
  fireEvent.click(links[2]!);
  expect(links.map(link => link.hasAttribute("data-current"))).toEqual([false, false, true]);
  expect([...left!.querySelectorAll(".idea-git-diff-line[data-current]")].map(line => line.textContent)).toEqual(["49  const hits = readCounter();", "50  const misses = readCounter();"]);
  // 两栏一起上下滚：滚哪一栏，另一栏跟着。
  left!.scrollTop = 80;
  fireEvent.scroll(left!);
  expect(right!.scrollTop).toBe(80);
  right!.scrollTop = 120;
  fireEvent.scroll(right!);
  expect(left!.scrollTop).toBe(120);
  // 换查看器交给上面记着。
  fireEvent.click(screen.getByRole("combobox", { name: "查看器" }));
  expect(screen.getAllByRole("option").map(option => option.textContent)).toEqual(["并排查看器", "统一查看器"]);
  fireEvent.click(screen.getByRole("option", { name: "统一查看器" }));
  expect(onViewer).toHaveBeenCalledWith("unified");
});

it("scrolls so the difference it opens on is in view: centred in the unified viewer, a third of the way down side by side", async () => {
  sizedViewport();
  // 视口 300px 高、内容 2480px（124 行）；jsdom 不会真的滚，把滚动请求记下来。
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(2480);
  const scrolls: unknown[] = [];
  const scrollTo = HTMLElement.prototype.scrollTo;
  HTMLElement.prototype.scrollTo = options => { scrolls.push(options); };
  // 很长的差异，第一处在第 41 行（并排视图里是第 40 行）。
  const text = ["@@ -1,120 +1,123 @@", ...Array.from({ length: 40 }, (_, index) => ` line ${index + 1}`), "-old", "+new", "+extra", ...Array.from({ length: 80 }, (_, index) => ` tail ${index}`)].join("\n");
  const request = stubBridge();
  const answer = request.getMockImplementation()!;
  request.mockImplementation((request: IdeaGitRequest) => (request.kind === "diff" ? Promise.resolve({ binary: false, text, truncated: false }) : answer(request)));

  // 统一视图：差异的第一行放在中间（IDEA 的 ScrollType.CENTER）。
  const unified = render(pane(props()));
  await waitFor(() => expect(names(), names()).toContain("packages1"));
  fireEvent.click(rowNamed("package.json")!);
  await waitFor(() => expect(scrolls.at(-1)).toEqual({ top: 680, behavior: "auto" }));
  unified.unmount();

  // 并排视图（IDEA 的做法）：这一段上面留出大约三分之一的视野，上下各留两行。
  render(pane(props({ viewer: "side" })));
  await waitFor(() => expect(names(), names()).toContain("packages1"));
  fireEvent.click(rowNamed("package.json")!);
  await waitFor(() => expect(scrolls.at(-1)).toEqual({ top: 700, behavior: "auto" }));
  HTMLElement.prototype.scrollTo = scrollTo;
});

it("offers no previous or next file when the commit changed a single file", async () => {
  sizedViewport();
  stubBridge();
  const single = previewHistoryOf(unit.key).find(commit => getPreviewIdeaGitDetails(commit.oid)?.changes.length === 1)!;
  const details = getPreviewIdeaGitDetails(single.oid)!;
  const file = details.changes[0]!.path;
  render(pane(props({ selection: pick(details.oid) })));
  await waitFor(() => expect(names(), names()).toContain(file.slice(file.lastIndexOf("/") + 1)));
  fireEvent.click(screen.getAllByRole("treeitem").find(row => row.querySelector(".idea-git-label")?.textContent === file.slice(file.lastIndexOf("/") + 1))!);
  await dialog();
  // 只有一个文件：这两个按钮不出现（IDEA 也是这样）。
  expect(within(dialog()).queryByRole("button", { name: "比较上一个文件" })).toBeNull();
  expect(within(dialog()).queryByRole("button", { name: "比较下一个文件" })).toBeNull();
  await waitFor(() => expect(current()).toEqual(FIRST));
  // 演示差异只有三处，前后都没有别的文件：走到底两头都不能按。
  fireEvent.click(button("下一个差异"));
  fireEvent.click(button("下一个差异"));
  expect(button("下一个差异").disabled).toBe(true);
});

it("collapses a folder, and explains diffs that have no text", async () => {
  sizedViewport();
  const request = stubBridge();
  const first = render(pane(props({ selection: pick(oidOf("fix/mermaid-theme")) })));
  await waitFor(() => expect(names(), names()).toBe("apps2|renderer2|src2|diagram1|DiagramView.tsx+18−9|styles1|tokens.css+6−4"));
  // 折叠 apps，它下面的目录和文件都不画了。
  fireEvent.click(rowNamed("apps")!);
  expect(names()).toBe("apps2");
  first.unmount();

  const zoom = props({ selection: pick(oidOf("feat/mermaid-zoom")), workspaceId: undefined });
  const second = render(pane(zoom));
  const renamedTree = "apps1|renderer1|src1|diagram1|mermaidRender.ts+14−3|packages1|mermaid-zoom1|src1|index.ts← packages/diagram-zoom/src/index.ts+6−6";
  await waitFor(() => expect(names(), names()).toBe(renamedTree));
  // 纯改名：内容没有变化。共有的目录 packages 不重复写；对话框里写明改名前后的路径。
  fireEvent.click(rowNamed("index.ts")!);
  await dialog();
  expect(fileShown()).toBe("packages/diagram-zoom/src/index.ts → packages/mermaid-zoom/src/index.ts");
  await waitFor(() => expect(diffText()).toBe("内容没有变化，只是改名或改了权限"));
  expect(request.mock.calls.at(-1)?.[0]).toEqual(expect.objectContaining({ kind: "diff", path: "packages/mermaid-zoom/src/index.ts", oldPath: "packages/diagram-zoom/src/index.ts" }));
  // 没有差异的文件：「差异」按钮只剩换文件这一条路。它是树里最后一个文件，所以「下一个」不能按。
  expect(status()).toBe("没有差异");
  expect(button("下一个差异").disabled).toBe(true);
  fireEvent.click(button("上一个差异"));
  expect(within(dialog()).getByText("再按一次转到上一个文件")).toBeDefined();
  fireEvent.click(button("上一个差异"));
  await waitFor(() => expect(fileShown()).toBe("apps/renderer/src/diagram/mermaidRender.ts"));
  await waitFor(() => expect(current()).toEqual(THIRD));

  // 换了提交：对话框关掉，原来选的文件不再选中。
  second.rerender(pane({ ...zoom, selection: pick(oidOf("origin/main")) }));
  await waitFor(() => expect(names(), names()).toContain("assets1|logo-dark.png二进制"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryAllByRole("treeitem", { selected: true })).toEqual([]);
  fireEvent.click(rowNamed("logo-dark.png")!);
  await dialog();
  await waitFor(() => expect(diffText()).toBe("二进制文件，没有文本差异"));
});

it("blames a file of the uncommitted changes in the working tree, and cannot jump from an uncommitted line", async () => {
  sizedViewport();
  const request = stubBridge();
  const onSelectCommit = vi.fn();
  render(pane({ ...props({ selection: undefined }), onSelectCommit }));
  await waitFor(() => expect(screen.getAllByRole("button", { name: "归属" })).toHaveLength(3));
  expect(request).not.toHaveBeenCalled();

  fireEvent.click(changeButton("package.json", "归属"));
  await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(9));
  // 不带提交号：读的是工作区里的文件。
  expect(request.mock.calls.at(-1)?.[0]).toEqual({ kind: "blame", requestId: expect.any(String), repositoryRoot: unit.root, path: "package.json" });
  expect(blameMeta()[7]).toBe("还没提交");
  expect(screen.getByText(/return entry;/u).tagName).toBe("SPAN");

  fireEvent.click(screen.getByRole("button", { name: /const entry = cache.get/u }));
  expect(onSelectCommit).toHaveBeenCalledWith(pick(oidOf("main")));
  fireEvent.click(screen.getByRole("button", { name: "关闭归属" }));
  expect(screen.queryByRole("list")).toBeNull();
});

it("goes back to the uncommitted changes when asked", async () => {
  stubBridge();
  const onShowChanges = vi.fn();
  render(pane({ ...props(), onShowChanges }));
  fireEvent.click(await screen.findByRole("button", { name: "未提交的更改" }));
  expect(onShowChanges).toHaveBeenCalledTimes(1);
});

it("resizes the commit message from the handle between it and the changed files", async () => {
  sizedViewport();
  stubBridge();
  const onMessageHeight = vi.fn();
  const { container } = render(pane(props({ onMessageHeight })));
  await waitFor(() => expect(names(), names()).toContain("packages1"));
  const handle = screen.getByRole("separator", { name: "调整提交说明的高度" });
  // 手柄夹在提交说明和变更文件中间：拖它改的是说明的高。
  expect(handle.previousElementSibling).toBe(container.querySelector(".idea-git-details-message"));
  expect(handle.nextElementSibling).toBe(container.querySelector(".idea-git-changes"));
  // 说明的高和它的最小值写在右栏的样式上，变更文件的最小高度写在自己的样式上，手柄从样式里读。
  const details = container.querySelector<HTMLElement>(".idea-git-details")!;
  expect(details.style.getPropertyValue("--idea-git-message")).toBe("93px");
  expect(details.style.getPropertyValue("--idea-git-message-min")).toBe("24px");
  expect(container.querySelector<HTMLElement>(".idea-git-changes")?.style.minHeight).toBe("72px");
  // Enter 回到默认高度。
  fireEvent.keyDown(handle, { key: "Enter" });
  expect(onMessageHeight).toHaveBeenCalledWith(93, "y");
});

it("lets the uncommitted changes move to another worktree of the repository that can be written", async () => {
  sizedViewport();
  const request = stubBridge();
  // 读模型按仓库目录给：两个 worktree 各有各的。
  const models: IdeaGitWorkTrees = { get: repositoryPath => ({ state: "ready", repository: getPreviewIdeaGitWorkTree(repositoryPath), error: undefined }), invalidate: () => undefined };
  const onTarget = vi.fn();
  const view = render(pane({ ...props({ selection: undefined, workTrees: models }), onTarget }));
  await waitFor(() => expect(screen.getAllByRole("button", { name: "归属" })).toHaveLength(3));

  // 只列能写的 worktree（adrs/008）；没选过就是单元自己的那一个。
  const target = screen.getByRole("combobox", { name: "操作目标" });
  expect(target.textContent).toContain("omp-studio");
  fireEvent.click(target);
  expect(screen.getAllByRole("option").map(option => option.textContent)).toEqual(["omp-studio", "omp-studio-ui"]);
  fireEvent.click(screen.getByRole("option", { name: "omp-studio-ui" }));
  expect(onTarget).toHaveBeenCalledWith("/preview/omp-studio-ui");
  // 换了操作目标：读模型、归属都落在选中的那个 worktree 上。
  view.rerender(pane({ ...props({ selection: undefined, workTrees: models, target: "/preview/omp-studio-ui" }), onTarget }));
  fireEvent.click(changeButton("package.json", "归属"));
  await waitFor(() => expect(request.mock.calls.at(-1)?.[0]).toEqual({ kind: "blame", requestId: expect.any(String), repositoryRoot: "/preview/omp-studio-ui", path: "package.json" }));
});

it("offers no worktree to pick when the repository has only one that can be written", async () => {
  stubBridge();
  const only = unit.worktrees[0]!;
  render(pane({ ...props({ selection: undefined }), units: [{ ...unit, worktrees: [only] }] }));
  await waitFor(() => expect(screen.getAllByRole("button", { name: "归属" })).toHaveLength(3));
  expect(screen.queryByRole("combobox")).toBeNull();
});
