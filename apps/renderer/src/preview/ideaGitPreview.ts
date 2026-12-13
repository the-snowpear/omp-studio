import type { GitFileChange, GitRepositoryReadModel } from "@omp-studio/client-contract";
import type {
  IdeaGitBlame, IdeaGitBlameLine, IdeaGitChange, IdeaGitChangeStatus, IdeaGitCommit, IdeaGitCommitDetails, IdeaGitDiff, IdeaGitFilters, IdeaGitGraphRow,
  IdeaGitLogPage, IdeaGitLogResult, IdeaGitLogWindow, IdeaGitRefs, IdeaGitRepositories, IdeaGitRepositoryUnit, IdeaGitUnitRef, IdeaGitWorktree,
} from "../../../desktop/src/idea-git-shared";

/** 演示用的工作区号；WorkspaceId 是带标记的字符串，所以断言一次。 */
const PREVIEW_WORKSPACE = "preview-workspace" as GitRepositoryReadModel["workspaceId"];

/** 把演示提交的编号做成 40 位的十六进制提交号：同一个编号总是得到同一个号，看起来像真的哈希。 */
const oid = (value: number): string => {
  let state = (Math.imul(value + 1, 2654435761) + 0x9e3779b9) >>> 0;
  let hex = "";
  while (hex.length < 40) {
    state = (Math.imul(state ^ (state >>> 15), 2246822519) + 3266489917) >>> 0;
    hex += state.toString(16).padStart(8, "0");
  }
  return hex.slice(0, 40);
};

interface DemoCommit {
  readonly parents: readonly number[];
  readonly subject: string;
  readonly author: string;
  readonly authoredAt: string;
  readonly decorations: string;
  /** 说明的正文，没有就是只有标题。 */
  readonly body?: string;
  readonly changes: readonly IdeaGitChange[];
}

const ME = "Lei Zhuang";
const BOT = "Upstream Bot";
const file = (path: string, status: IdeaGitChangeStatus, additions?: number, deletions?: number, oldPath?: string): IdeaGitChange => ({ path, status, additions, deletions, ...(oldPath === undefined ? {} : { oldPath }) });

/**
 * 演示提交，键是编号。编号和下面分支、标签指向的提交一致。
 * 一百以内是根仓库 omp-studio，一百多是 submodule omp-patch/vendor/oh-my-pi，两百多是嵌套仓库 tools/devkit；
 * 变更文件的路径都相对各自的仓库根，和 `git diff-tree` 给的一样。
 */
const DEMO: Record<number, DemoCommit> = {
  10: { parents: [3], subject: "mermaid: 统一主题色", author: ME, authoredAt: "2026-12-10T10:00:00+08:00", decorations: "fix/mermaid-theme", changes: [
    file("apps/renderer/src/styles/tokens.css", "modified", 6, 4),
    file("apps/renderer/src/diagram/DiagramView.tsx", "modified", 18, 9),
  ] },
  12: { parents: [6], subject: "跟踪上游 pi-web 更新到 omp-web", author: ME, authoredAt: "2026-12-10T09:00:00+08:00", decorations: "HEAD -> main", body: "同步上游 pi-web 最近两周的提交，带上了会话导出的新参数。\n\n冲突两处：tokens.css、DiagramView.tsx，都保留了 fork 自己的样式。", changes: [
    file("package.json", "modified", 2, 2),
    file("packages/platform/package.json", "modified", 1, 1),
  ] },
  9: { parents: [5], subject: "release: 准备 2026.1 发布", author: BOT, authoredAt: "2026-12-10T08:00:00+08:00", decorations: "release/2026.1", changes: [
    file("CHANGELOG.md", "modified", 24),
    file("apps/desktop/package.json", "modified", 1, 1),
    file("package.json", "modified", 1, 1),
  ] },
  6: { parents: [5], subject: "深色模式下对比度修正", author: ME, authoredAt: "2026-12-10T06:00:00+08:00", decorations: "tag: v0.9.0, origin/main", changes: [
    file("apps/renderer/src/sidebar/Sidebar.css", "modified", 3, 3),
    file("apps/renderer/src/styles/tokens.css", "modified", 12, 8),
    file("assets/logo-dark.png", "added"),
  ] },
  5: { parents: [4], subject: "修复导出时丢失图片", author: ME, authoredAt: "2026-12-10T05:00:00+08:00", decorations: "", body: "导出 Markdown 时图片引用丢了，改成先写临时目录再打包。", changes: [
    file("apps/renderer/src/conversation/ExportDialog.tsx", "modified", 9, 2),
  ] },
  4: { parents: [3, 11], subject: "Merge branch 'feat/mermaid-zoom'", author: ME, authoredAt: "2026-12-10T04:00:00+08:00", decorations: "", changes: [
    file("apps/renderer/src/diagram/DiagramView.tsx", "modified", 41, 6),
    file("apps/renderer/src/diagram/mermaidRender.ts", "added", 110),
    file("packages/mermaid-zoom/package.json", "added", 18),
  ] },
  11: { parents: [2], subject: "mermaid: 修复缩放后模糊", author: BOT, authoredAt: "2026-12-10T03:00:00+08:00", decorations: "feat/mermaid-zoom, origin/feat/mermaid-zoom", changes: [
    file("apps/renderer/src/diagram/mermaidRender.ts", "modified", 14, 3),
    file("packages/mermaid-zoom/src/index.ts", "renamed", 6, 6, "packages/diagram-zoom/src/index.ts"),
  ] },
  2: { parents: [8], subject: "mermaid: 支持点击放大", author: BOT, authoredAt: "2026-12-10T02:00:00+08:00", decorations: "", changes: [
    file("apps/renderer/src/diagram/DiagramView.tsx", "modified", 41, 6),
    file("apps/renderer/src/diagram/mermaidRender.ts", "added", 96),
    file("packages/mermaid-zoom/package.json", "added", 18),
  ] },
  3: { parents: [8], subject: "添加会话导出", author: ME, authoredAt: "2026-12-10T01:00:00+08:00", decorations: "", changes: [
    file("apps/desktop/src/exportService.ts", "added", 143),
    file("apps/renderer/src/conversation/ExportDialog.tsx", "added", 210),
    file("packages/client-contract/src/index.ts", "modified", 12),
  ] },
  8: { parents: [1], subject: "添加对话列表", author: ME, authoredAt: "2026-12-10T00:00:00+08:00", decorations: "tag: v0.8.1", changes: [
    file("apps/renderer/src/conversation/ConversationList.tsx", "added", 260),
    file("packages/client-contract/src/conversation.ts", "added", 88),
  ] },
  1: { parents: [], subject: "初始化项目骨架", author: ME, authoredAt: "2026-12-09T23:00:00+08:00", decorations: "", changes: [
    file("README.md", "added", 12),
    file("apps/desktop/src/main.ts", "added", 120),
    file("apps/renderer/src/main.tsx", "added", 84),
    file("package.json", "added", 32),
  ] },
  105: { parents: [104, 103], subject: "Merge branch 'feat/mcp-resources'", author: BOT, authoredAt: "2026-12-10T09:50:00+08:00", decorations: "HEAD -> main, origin/main, tag: v0.52.1", changes: [
    file("packages/coding-agent/src/tools/mcp.ts", "modified", 52, 9),
  ] },
  104: { parents: [102], subject: "修复窄终端下的换行", author: BOT, authoredAt: "2026-12-10T07:30:00+08:00", decorations: "", changes: [
    file("packages/tui/src/line.ts", "modified", 11, 14),
  ] },
  103: { parents: [102], subject: "tools: 订阅 MCP 资源变更", author: ME, authoredAt: "2026-12-10T09:30:00+08:00", decorations: "feat/mcp-resources", changes: [
    file("packages/coding-agent/src/tools/mcp.ts", "modified", 52, 9),
  ] },
  102: { parents: [101], subject: "会话导出带上工具调用", author: BOT, authoredAt: "2026-12-10T07:20:00+08:00", decorations: "", changes: [
    file("packages/coding-agent/src/session/export.ts", "modified", 38, 4),
  ] },
  101: { parents: [], subject: "导入上游 pi-web 基线", author: BOT, authoredAt: "2026-11-20T10:00:00+08:00", decorations: "", changes: [
    file("README.md", "added", 64),
    file("packages/coding-agent/src/index.ts", "added", 210),
  ] },
  203: { parents: [202], subject: "devkit: 生成补丁清单", author: ME, authoredAt: "2026-12-10T09:20:00+08:00", decorations: "HEAD -> main", changes: [
    file("src/patches.ts", "added", 120),
    file("README.md", "modified", 12, 0),
  ] },
  202: { parents: [201], subject: "devkit: 校验接缝白名单", author: ME, authoredAt: "2026-12-10T09:10:00+08:00", decorations: "", changes: [
    file("src/check.ts", "added", 96),
  ] },
  201: { parents: [], subject: "添加 devkit", author: ME, authoredAt: "2026-12-06T10:00:00+08:00", decorations: "", changes: [
    file("README.md", "added", 18),
  ] },
};

/**
 * 根仓库自己的提交图，按显示顺序排好，和它下面的 `commits` 一一对应（引擎给出的顺序正好就是日期顺序）。
 * 由引擎的 buildGraph 对根仓库的提交算出来，previewGraph.test.ts 会核对；改了演示提交就用引擎重算一遍。
 */
export const previewLogGraph = {
  width: 3,
  rows: [
    { lane: 0, color: -307809013, above: [], through: [], below: [{ position: 1, color: -307809013, edge: 0 }] },
    { lane: 0, color: 3343801, above: [], through: [{ from: 0, at: 1, to: 1, color: -307809013, edge: 0 }], below: [{ position: 0, color: 3343801, edge: 1 }] },
    { lane: 2, color: -530762419, above: [], through: [{ from: 0, at: 0, to: 0, color: 3343801, edge: 1 }, { from: 1, at: 1, to: 1, color: -307809013, edge: 0 }], below: [{ position: 2, color: -530762419, edge: 2 }] },
    { lane: 0, color: 1685401346, above: [{ position: 0, color: 3343801, edge: 1 }], through: [{ from: 1, at: 1, to: 1, color: -307809013, edge: 0 }, { from: 2, at: 2, to: 0, color: -530762419, edge: 2 }], below: [{ position: 0, color: 1685401346, edge: 3 }] },
    { lane: 0, color: 1685401346, above: [{ position: 2, color: -530762419, edge: 2 }, { position: 0, color: 1685401346, edge: 3 }], through: [{ from: 1, at: 1, to: 1, color: -307809013, edge: 0 }], below: [{ position: 0, color: 1685401346, edge: 4 }] },
    { lane: 0, color: 1685401346, above: [{ position: 0, color: 1685401346, edge: 4 }], through: [{ from: 1, at: 1, to: 2, color: -307809013, edge: 0 }], below: [{ position: 0, color: 1685401346, edge: 5 }, { position: 1, color: -71724460, edge: 6 }] },
    { lane: 1, color: -71724460, above: [{ position: 0, color: -71724460, edge: 6 }], through: [{ from: 0, at: 0, to: 0, color: 1685401346, edge: 5 }, { from: 1, at: 2, to: 2, color: -307809013, edge: 0 }], below: [{ position: 1, color: -71724460, edge: 7 }] },
    { lane: 1, color: -71724460, above: [{ position: 1, color: -71724460, edge: 7 }], through: [{ from: 0, at: 0, to: 0, color: 1685401346, edge: 5 }, { from: 2, at: 2, to: 0, color: -307809013, edge: 0 }], below: [{ position: 1, color: -71724460, edge: 8 }] },
    { lane: 0, color: 1685401346, above: [{ position: 2, color: -307809013, edge: 0 }, { position: 0, color: 1685401346, edge: 5 }], through: [{ from: 1, at: 1, to: 0, color: -71724460, edge: 8 }], below: [{ position: 0, color: 1685401346, edge: 9 }] },
    { lane: 0, color: 1685401346, above: [{ position: 1, color: -71724460, edge: 8 }, { position: 0, color: 1685401346, edge: 9 }], through: [], below: [{ position: 0, color: 1685401346, edge: 10 }] },
    { lane: 0, color: 1685401346, above: [{ position: 0, color: 1685401346, edge: 10 }], through: [], below: [] },
  ] satisfies readonly IdeaGitGraphRow[],
};

const EMPTY_ROW: IdeaGitGraphRow = { lane: 0, color: 0, above: [], through: [], below: [] };

/**
 * 三个单元的提交交错成一条时间线之后的图，行按显示顺序（作者时间从新到旧，同秒保持单元顺序）。
 * 演示提交的时间是特意排的：引擎按时间块交错，这样排出来的顺序正好就是按时间的顺序。
 */
export const previewMergedGraph = {
  width: 6,
  rows: [
    { lane: 0, color: -307809013, above: [], through: [], below: [{ position: 1, color: -307809013, edge: 0 }] },
    { lane: 0, color: 3343801, above: [], through: [{ from: 0, at: 1, to: 2, color: -307809013, edge: 0 }], below: [{ position: 0, color: 3343801, edge: 11 }, { position: 1, color: -221349995, edge: 12 }] },
    { lane: 1, color: -221349995, above: [{ position: 0, color: -221349995, edge: 12 }], through: [{ from: 0, at: 0, to: 0, color: 3343801, edge: 11 }, { from: 1, at: 2, to: 3, color: -307809013, edge: 0 }], below: [{ position: 1, color: -221349995, edge: 13 }] },
    { lane: 2, color: 3343801, above: [], through: [{ from: 0, at: 0, to: 0, color: 3343801, edge: 11 }, { from: 1, at: 1, to: 1, color: -221349995, edge: 13 }, { from: 2, at: 3, to: 3, color: -307809013, edge: 0 }], below: [{ position: 2, color: 3343801, edge: 16 }] },
    { lane: 2, color: 3343801, above: [{ position: 2, color: 3343801, edge: 16 }], through: [{ from: 0, at: 0, to: 1, color: 3343801, edge: 11 }, { from: 1, at: 1, to: 2, color: -221349995, edge: 13 }, { from: 3, at: 3, to: 4, color: -307809013, edge: 0 }], below: [{ position: 3, color: 3343801, edge: 17 }] },
    { lane: 0, color: 3343801, above: [], through: [{ from: 0, at: 1, to: 1, color: 3343801, edge: 11 }, { from: 1, at: 2, to: 2, color: -221349995, edge: 13 }, { from: 2, at: 3, to: 3, color: 3343801, edge: 17 }, { from: 3, at: 4, to: 4, color: -307809013, edge: 0 }], below: [{ position: 0, color: 3343801, edge: 1 }] },
    { lane: 5, color: -530762419, above: [], through: [{ from: 0, at: 0, to: 0, color: 3343801, edge: 1 }, { from: 1, at: 1, to: 1, color: 3343801, edge: 11 }, { from: 2, at: 2, to: 2, color: -221349995, edge: 13 }, { from: 3, at: 3, to: 3, color: 3343801, edge: 17 }, { from: 4, at: 4, to: 4, color: -307809013, edge: 0 }], below: [{ position: 5, color: -530762419, edge: 2 }] },
    { lane: 1, color: 3343801, above: [{ position: 1, color: 3343801, edge: 11 }], through: [{ from: 0, at: 0, to: 0, color: 3343801, edge: 1 }, { from: 2, at: 2, to: 1, color: -221349995, edge: 13 }, { from: 3, at: 3, to: 2, color: 3343801, edge: 17 }, { from: 4, at: 4, to: 3, color: -307809013, edge: 0 }, { from: 5, at: 5, to: 4, color: -530762419, edge: 2 }], below: [{ position: 1, color: 3343801, edge: 14 }] },
    { lane: 1, color: 3343801, above: [{ position: 2, color: -221349995, edge: 13 }, { position: 1, color: 3343801, edge: 14 }], through: [{ from: 0, at: 0, to: 0, color: 3343801, edge: 1 }, { from: 3, at: 2, to: 2, color: 3343801, edge: 17 }, { from: 4, at: 3, to: 3, color: -307809013, edge: 0 }, { from: 5, at: 4, to: 4, color: -530762419, edge: 2 }], below: [{ position: 1, color: 3343801, edge: 15 }] },
    { lane: 0, color: 1685401346, above: [{ position: 0, color: 3343801, edge: 1 }], through: [{ from: 1, at: 1, to: 1, color: 3343801, edge: 15 }, { from: 2, at: 2, to: 2, color: 3343801, edge: 17 }, { from: 3, at: 3, to: 3, color: -307809013, edge: 0 }, { from: 4, at: 4, to: 0, color: -530762419, edge: 2 }], below: [{ position: 0, color: 1685401346, edge: 3 }] },
    { lane: 0, color: 1685401346, above: [{ position: 4, color: -530762419, edge: 2 }, { position: 0, color: 1685401346, edge: 3 }], through: [{ from: 1, at: 1, to: 1, color: 3343801, edge: 15 }, { from: 2, at: 2, to: 2, color: 3343801, edge: 17 }, { from: 3, at: 3, to: 3, color: -307809013, edge: 0 }], below: [{ position: 0, color: 1685401346, edge: 4 }] },
    { lane: 0, color: 1685401346, above: [{ position: 0, color: 1685401346, edge: 4 }], through: [{ from: 1, at: 1, to: 2, color: 3343801, edge: 15 }, { from: 2, at: 2, to: 3, color: 3343801, edge: 17 }, { from: 3, at: 3, to: 4, color: -307809013, edge: 0 }], below: [{ position: 0, color: 1685401346, edge: 5 }, { position: 1, color: -71724460, edge: 6 }] },
    { lane: 1, color: -71724460, above: [{ position: 0, color: -71724460, edge: 6 }], through: [{ from: 0, at: 0, to: 0, color: 1685401346, edge: 5 }, { from: 1, at: 2, to: 2, color: 3343801, edge: 15 }, { from: 2, at: 3, to: 3, color: 3343801, edge: 17 }, { from: 3, at: 4, to: 4, color: -307809013, edge: 0 }], below: [{ position: 1, color: -71724460, edge: 7 }] },
    { lane: 1, color: -71724460, above: [{ position: 1, color: -71724460, edge: 7 }], through: [{ from: 0, at: 0, to: 0, color: 1685401346, edge: 5 }, { from: 2, at: 2, to: 2, color: 3343801, edge: 15 }, { from: 3, at: 3, to: 3, color: 3343801, edge: 17 }, { from: 4, at: 4, to: 0, color: -307809013, edge: 0 }], below: [{ position: 1, color: -71724460, edge: 8 }] },
    { lane: 0, color: 1685401346, above: [{ position: 4, color: -307809013, edge: 0 }, { position: 0, color: 1685401346, edge: 5 }], through: [{ from: 1, at: 1, to: 0, color: -71724460, edge: 8 }, { from: 2, at: 2, to: 1, color: 3343801, edge: 15 }, { from: 3, at: 3, to: 2, color: 3343801, edge: 17 }], below: [{ position: 0, color: 1685401346, edge: 9 }] },
    { lane: 0, color: 1685401346, above: [{ position: 1, color: -71724460, edge: 8 }, { position: 0, color: 1685401346, edge: 9 }], through: [{ from: 2, at: 1, to: 1, color: 3343801, edge: 15 }, { from: 3, at: 2, to: 2, color: 3343801, edge: 17 }], below: [{ position: 0, color: 1685401346, edge: 10 }] },
    { lane: 0, color: 1685401346, above: [{ position: 0, color: 1685401346, edge: 10 }], through: [{ from: 1, at: 1, to: 0, color: 3343801, edge: 15 }, { from: 2, at: 2, to: 1, color: 3343801, edge: 17 }], below: [] },
    { lane: 1, color: 3343801, above: [{ position: 2, color: 3343801, edge: 17 }], through: [{ from: 1, at: 0, to: 0, color: 3343801, edge: 15 }], below: [] },
    { lane: 0, color: 3343801, above: [{ position: 0, color: 3343801, edge: 15 }], through: [], below: [] },
  ] satisfies readonly IdeaGitGraphRow[],
};

/** 一个演示单元：工作区里的一个日志单元（adrs/007），地址都是虚构的。 */
interface DemoUnit {
  /** 单元的键：引擎对公共目录做 sha256（idea-git-repositories.ts 的 unitKey），这里是按同样的算法算出来的。 */
  readonly key: string;
  readonly label: string;
  /** 相对工作区根目录（/preview/omp-studio）的路径。 */
  readonly path: string;
  readonly commonDir: string;
  readonly worktrees: readonly IdeaGitWorktree[];
  readonly refs: IdeaGitRefs;
  /** 演示提交，日期从新到旧，和 `git log --date-order` 一个顺序。 */
  readonly commits: readonly number[];
  /** 演示的未提交更改。 */
  readonly uncommitted: readonly GitFileChange[];
}

const DEMO_UNITS: readonly DemoUnit[] = [
  {
    key: "925ccac32e7b67f0d23c96009aa89327e2ba73ac9007bc51941f0126e47bfef5",
    label: "omp-studio",
    path: ".",
    commonDir: "/preview/omp-studio/.git",
    // 根仓库多出来一个链接工作树，建在工作区外面。
    worktrees: [
      { root: "/preview/omp-studio", gitDir: "/preview/omp-studio/.git", main: true, workspaceRoot: true, writable: true },
      { root: "/preview/omp-studio-ui", gitDir: "/preview/omp-studio/.git/worktrees/ui", main: false, workspaceRoot: false, writable: true },
    ],
    refs: {
      commonDir: "/preview/omp-studio/.git",
      head: { oid: oid(12), branch: "main" },
      local: [
        { name: "main", oid: oid(12), current: true, upstream: "origin/main", track: "ahead 1" },
        // 这个分支检出在工作区外的那个工作树里。
        { name: "feat/mermaid-zoom", oid: oid(11), current: false, upstream: "origin/feat/mermaid-zoom", worktreePath: "/preview/omp-studio-ui" },
        { name: "fix/mermaid-theme", oid: oid(10), current: false },
        { name: "release/2026.1", oid: oid(9), current: false },
      ],
      remote: [
        { name: "origin/main", oid: oid(6), current: false },
        { name: "origin/feat/mermaid-zoom", oid: oid(11), current: false },
      ],
      tags: [{ name: "v0.8.1", oid: oid(8), annotated: false }, { name: "v0.9.0", oid: oid(11), annotated: true }],
      remotes: ["origin"],
      shallow: false,
      fingerprint: "preview",
    },
    commits: [10, 12, 9, 6, 5, 4, 11, 2, 3, 8, 1],
    // 一个已经暂存、一个改了没暂存、一个还没跟踪。
    uncommitted: [
      { path: "apps/renderer/src/diagram/DiagramView.tsx", index: "modified", worktree: "unmodified", conflicted: false },
      { path: "package.json", index: "unmodified", worktree: "modified", conflicted: false },
      { path: "notes/zoom.md", index: "unmodified", worktree: "untracked", conflicted: false },
    ],
  },
  {
    key: "56678c1e1b1fd0bad18dce75ba914e1d3df27544983d0cebe808d82cffa20bdd",
    label: "oh-my-pi",
    path: "omp-patch/vendor/oh-my-pi",
    // submodule 的公共目录在父仓库的 .git/modules 里。
    commonDir: "/preview/omp-studio/.git/modules/omp-patch/vendor/oh-my-pi",
    worktrees: [{ root: "/preview/omp-studio/omp-patch/vendor/oh-my-pi", gitDir: "/preview/omp-studio/omp-patch/vendor/oh-my-pi/.git", main: true, workspaceRoot: false, writable: true }],
    refs: {
      commonDir: "/preview/omp-studio/.git/modules/omp-patch/vendor/oh-my-pi",
      head: { oid: oid(105), branch: "main" },
      local: [{ name: "main", oid: oid(105), current: true, upstream: "origin/main" }, { name: "feat/mcp-resources", oid: oid(103), current: false }],
      remote: [{ name: "origin/main", oid: oid(105), current: false }],
      tags: [{ name: "v0.52.1", oid: oid(105), annotated: true }],
      remotes: ["origin"],
      shallow: false,
      fingerprint: "preview-vendor",
    },
    commits: [105, 103, 104, 102, 101],
    uncommitted: [{ path: "packages/coding-agent/src/tools/mcp.ts", index: "modified", worktree: "unmodified", conflicted: false }],
  },
  {
    key: "ae65d7789b1f6c7460d311db0f87576eaa4445e49139ecc1a218ecad074bce32",
    label: "devkit",
    path: "tools/devkit",
    commonDir: "/preview/omp-studio/tools/devkit/.git",
    worktrees: [{ root: "/preview/omp-studio/tools/devkit", gitDir: "/preview/omp-studio/tools/devkit/.git", main: true, workspaceRoot: false, writable: true }],
    refs: {
      commonDir: "/preview/omp-studio/tools/devkit/.git",
      head: { oid: oid(203), branch: "main" },
      local: [{ name: "main", oid: oid(203), current: true }],
      remote: [],
      tags: [],
      remotes: [],
      shallow: false,
      fingerprint: "preview-devkit",
    },
    commits: [203, 202, 201],
    uncommitted: [
      { path: "src/check.ts", index: "unmodified", worktree: "modified", conflicted: false },
      { path: "notes/seams.md", index: "unmodified", worktree: "untracked", conflicted: false },
    ],
  },
];

const unitByKey = (key: string | undefined): DemoUnit | undefined => DEMO_UNITS.find(unit => unit.key === key);
const demoOfNumber = (number: number): DemoUnit => (number < 100 ? DEMO_UNITS[0]! : number < 200 ? DEMO_UNITS[1]! : DEMO_UNITS[2]!);
const numberIn = (commitOid: string): number | undefined => DEMO_UNITS.flatMap(unit => unit.commits).find(number => oid(number) === commitOid);
const commitOf = (number: number, repository: number): IdeaGitCommit => {
  const demo = DEMO[number];
  return demo
    ? { repository, oid: oid(number), parents: demo.parents.map(oid), subject: demo.subject, author: demo.author, authoredAt: demo.authoredAt, decorations: demo.decorations }
    : { repository, oid: oid(number), parents: [], subject: "", author: "", authoredAt: "", decorations: "" };
};

/** 根仓库的演示提交，日期从新到旧；`repository` 是 0，因为只看根仓库时它在请求里排第一。 */
export const previewLogCommits: readonly IdeaGitCommit[] = DEMO_UNITS[0]!.commits.map(number => commitOf(number, 0));

/** 根仓库的引用。 */
export function getPreviewIdeaGitRefs(): IdeaGitRefs {
  return DEMO_UNITS[0]!.refs;
}

/** 某个单元的提交，按显示顺序（也就是日期从新到旧）；`repository` 一律是 0，由调用方按请求里的单元顺序重标。 */
export function previewHistoryOf(key: string): readonly IdeaGitCommit[] {
  return (unitByKey(key)?.commits ?? []).map(number => commitOf(number, 0));
}

/** [fork] 预览模式下工作区里的三个日志单元（adrs/007）：根仓库、submodule 和一个嵌套仓库；三个都有叫 main 的分支。 */
export function getPreviewIdeaGitRepositories(): IdeaGitRepositories {
  return {
    units: DEMO_UNITS.map(demo => {
      // 操作目标：根目录本身是它的 worktree 就用根目录，否则用主工作树。
      const target = demo.worktrees.find(worktree => worktree.workspaceRoot) ?? demo.worktrees[0]!;
      return {
        key: demo.key, commonDir: demo.commonDir, root: target.root, gitDir: target.gitDir, worktrees: demo.worktrees, path: demo.path, label: demo.label, insideWorkspace: true, refs: demo.refs,
      } satisfies IdeaGitRepositoryUnit;
    }),
    truncated: false,
    skipped: 0,
  };
}

const words = (value: string | undefined): string => (value ?? "").trim().toLowerCase();
const straight = (count: number): IdeaGitGraphRow[] => Array.from({ length: count }, () => EMPTY_ROW);
const widest = (rows: readonly IdeaGitGraphRow[]): number => rows.reduce((width, row) => Math.max(width, row.through.length + 1), 0);

/** 这个单元里，这个引用能到达的提交。分支按名字在每个单元里各自求值。 */
function reachableIn(demo: DemoUnit, branch: string): ReadonlySet<string> {
  const tip = [...demo.refs.local, ...demo.refs.remote].find(ref => ref.name === branch)?.oid ?? demo.refs.tags.find(tag => tag.name === branch)?.oid;
  const within = new Set<string>();
  const stack = tip === undefined ? [] : [tip];
  while (stack.length > 0) {
    const next = stack.pop();
    if (next === undefined || within.has(next)) continue;
    within.add(next);
    const number = numberIn(next);
    if (number !== undefined) stack.push(...(DEMO[number]?.parents ?? []).map(oid));
  }
  return within;
}

/** 四类过滤器取交集，和引擎一样。 */
function keeps(commit: IdeaGitCommit, filters: IdeaGitFilters, within: ReadonlySet<string>): boolean {
  const date = commit.authoredAt.slice(0, 10);
  return (words(filters.branch) === "" || within.has(commit.oid))
    && (words(filters.user) === "" || commit.author.toLowerCase().includes(words(filters.user)))
    && (words(filters.text) === "" || commit.subject.toLowerCase().includes(words(filters.text)))
    && (words(filters.from) === "" || date >= (filters.from ?? "").trim())
    && (words(filters.to) === "" || date <= (filters.to ?? "").trim());
}

/** 提交属于哪个演示单元，是其中的第几个。 */
function demoOf(commit: IdeaGitCommit): { readonly number: number; readonly unit: DemoUnit } {
  const number = numberIn(commit.oid) ?? 0;
  return { number, unit: demoOfNumber(number) };
}

/** 取窗口里的那一页：`commits[k]` 是时间线的第 `offset + k` 行，连线在 `rows[k]`。 */
function pageOf(all: readonly IdeaGitCommit[], window: IdeaGitLogWindow, rows: readonly IdeaGitGraphRow[]): IdeaGitLogPage {
  const first = Math.min(all.length, Math.max(0, window.offset));
  const count = Math.max(0, window.count);
  const commits = all.slice(first, first + count);
  const shown = rows.slice(first, first + count);
  return { offset: first, commits, rows: shown, width: widest(shown), hasMore: all.length > first + commits.length };
}

/** 按作者时间从新到旧。sort 是稳定的：同一秒的保持原来的顺序，也就是单元顺序。 */
const newestFirst = (commits: readonly IdeaGitCommit[]): IdeaGitCommit[] => [...commits].sort((left, right) => Date.parse(right.authoredAt) - Date.parse(left.authoredAt));
/** 四类过滤器里有没有带内容的。 */
const filtering = (filters: IdeaGitFilters | undefined): filters is IdeaGitFilters => filters !== undefined && Object.values(filters).some(value => (value ?? "").trim() !== "");

/**
 * [fork] 预览模式下的提交日志，按窗口返回，形状和引擎的应答一样（翻页只传窗口，见 adrs/007）。
 * 各单元的提交按作者时间从新到旧交错成一条时间线，图是一份写死的行（previewMergedGraph）；
 * 只参加一部分单元或者带过滤器时没有引擎来排，画成一条直线。
 */
export function getPreviewIdeaGitLog(units: readonly IdeaGitUnitRef[], window: IdeaGitLogWindow, filters?: IdeaGitFilters | undefined): IdeaGitLogResult {
  const members = units.flatMap(ref => unitByKey(ref.key) ?? []);
  // 三个单元都参加、又没有过滤器，才是写好的那份合并图。
  const whole = members.length === DEMO_UNITS.length && !filtering(filters);
  const shown = newestFirst(members.flatMap((demo, index) => demo.commits.map(number => commitOf(number, index))));
  const kept = filtering(filters)
    // 分支按名字在每个单元里各自求值：先给每个单元算出这个引用能到达的提交。
    ? shown.filter(commit => keeps(commit, filters, reachableIn(demoOf(commit).unit, filters.branch ?? "")))
    : shown;
  return {
    repositories: members.map(demo => ({ key: demo.key, label: demo.label, path: demo.path })),
    page: pageOf(kept, window, whole ? previewMergedGraph.rows : straight(kept.length)),
    stale: [],
  };
}

const detailsCache = new Map<string, IdeaGitCommitDetails>();

/** 选中提交的详情，按提交号在三个演示仓库里找（演示数据的提交号在三个仓库里不重复）。预览里每次选中都算一遍太浪费，算过的按提交号留着。 */
export function getPreviewIdeaGitDetails(commitOid: string): IdeaGitCommitDetails | undefined {
  const cached = detailsCache.get(commitOid);
  if (cached) return cached;
  const number = numberIn(commitOid);
  const demo = number === undefined ? undefined : DEMO[number];
  if (number === undefined || demo === undefined) return undefined;
  const details: IdeaGitCommitDetails = {
    oid: commitOid,
    parents: demo.parents.map(oid),
    message: demo.body === undefined ? demo.subject : `${demo.subject}\n\n${demo.body}`,
    author: demo.author,
    authorEmail: `${demo.author.toLowerCase().replace(" ", ".")}@example.invalid`,
    authoredAt: demo.authoredAt,
    committer: demo.author,
    committedAt: demo.authoredAt,
    changes: demo.changes,
  };
  detailsCache.set(commitOid, details);
  return details;
}

/** 演示的未提交更改，形状是上游 `git.repository.get` 的读模型。`repositoryPath` 是单元当前的操作目标；没给就是根仓库。 */
export function getPreviewIdeaGitWorkTree(repositoryPath?: string): GitRepositoryReadModel {
  const demo = DEMO_UNITS.find(unit => repositoryPath !== undefined && unit.worktrees.some(worktree => worktree.root === repositoryPath)) ?? DEMO_UNITS[0]!;
  return {
    workspaceId: PREVIEW_WORKSPACE,
    isRepository: true,
    ...(demo.refs.head.branch === undefined ? {} : { branch: demo.refs.head.branch }),
    ...(demo.refs.head.oid === undefined ? {} : { headOid: demo.refs.head.oid }),
    detached: false,
    unborn: false,
    ahead: demo === DEMO_UNITS[0] ? 1 : 0,
    behind: 0,
    stashCount: 0,
    changes: demo.uncommitted,
    revision: `preview-${demo.label}`,
  };
}

/** 演示的逐行归属：最早加入这个文件的提交写头尾几行，最后改过它的提交写中间几行；不带提交号（工作区里的文件）时有一行还没提交。 */
export function getPreviewIdeaGitBlame(path: string, commitOid?: string): IdeaGitBlame {
  const history = DEMO_UNITS.flatMap(unit => unit.commits.flatMap(number => (DEMO[number]?.changes.some(change => change.path === path) ? [{ oid: oid(number), demo: DEMO[number]! }] : [])))
    .sort((left, right) => left.demo.authoredAt < right.demo.authoredAt ? 1 : left.demo.authoredAt > right.demo.authoredAt ? -1 : 0);
  const first = history.at(-1) ?? { oid: oid(1), demo: DEMO[1]! };
  const latest = history[0] ?? { oid: oid(12), demo: DEMO[12]! };
  const line = (number: number, text: string, from: { readonly oid: string; readonly demo: DemoCommit } = first): IdeaGitBlameLine =>
    ({ number, text, oid: from.oid, author: from.demo.author, authoredAt: from.demo.authoredAt, summary: from.demo.subject, path });
  const uncommitted = { oid: "0".repeat(40), demo: { ...latest.demo, author: "Not Committed Yet", subject: `Version of ${path}` } };
  return {
    binary: false,
    truncated: false,
    lines: [
      line(1, `// ${path.slice(path.lastIndexOf("/") + 1)}`),
      line(2, 'import { readCache } from "./cache";'),
      line(3, ""),
      line(4, "export function render(source: string) {"),
      line(5, "  const cache = readCache();"),
      line(6, "  const entry = cache.get(source);", latest),
      line(7, "  if (entry === undefined) return fallback(source);", latest),
      line(8, "  return entry;", commitOid === undefined ? uncommitted : latest),
      line(9, "}"),
    ],
  };
}

/** 三处差异：改了几行、只加了几行、只删了几行，差异对话框里上一个、下一个差异和三种连线都演示得到。 */
const MODIFIED_DIFF = [
  "@@ -12,7 +12,9 @@ export function render(source: string) {",
  "   const cache = readCache();",
  "-  return cache.get(source);",
  "+  const entry = cache.get(source);",
  "+  if (entry === undefined) return fallback(source);",
  "+  return entry;",
  " }",
  "@@ -31,4 +33,6 @@ export function clear(source: string) {",
  "   const key = normalize(source);",
  "+  if (key === undefined) return;",
  "+  cache.set(key, undefined);",
  "   return cache.delete(key);",
  "@@ -48,3 +52,2 @@ export function stats() {",
  "   const size = cache.size;",
  "-  const hits = readCounter();",
  "-  const misses = readCounter();",
  "   return { size };",
].join("\n");
const ADDED_DIFF = [
  "@@ -0,0 +1,4 @@",
  "+export interface ZoomOptions {",
  "+  readonly min: number;",
  "+  readonly max: number;",
  "+}",
].join("\n");
const DELETED_DIFF = [
  "@@ -1,3 +0,0 @@",
  "-export const ZOOM_STEP = 0.2;",
  "-export const ZOOM_MIN = 0.5;",
  "-export const ZOOM_MAX = 4;",
].join("\n");

/** 演示的差异，按提交号在三个演示仓库里找：按文件的状态给一段像样的统一差异。纯改名没有内容变化；图片是二进制。 */
export function getPreviewIdeaGitDiff(commitOid: string, path: string): IdeaGitDiff | undefined {
  const number = numberIn(commitOid);
  const change = number === undefined ? undefined : DEMO[number]?.changes.find(entry => entry.path === path);
  if (change === undefined) return undefined;
  if (/\.(?:png|jpe?g|gif|ico|webp|woff2?)$/u.test(path)) return { binary: true, text: "", truncated: false };
  if (change.status === "renamed" || change.status === "copied") return { binary: false, text: "", truncated: false };
  return { binary: false, text: change.status === "added" ? ADDED_DIFF : change.status === "deleted" ? DELETED_DIFF : MODIFIED_DIFF, truncated: false };
}
