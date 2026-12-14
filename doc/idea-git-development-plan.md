# IdeaGit 开发计划

状态：`architecture.md` 和 `adrs/` 已于 2026-12-10 确认。进度：M0 到 M7 已完成。

依据：`constraints.md`（约束和已做的裁决）、`architecture.md`（边界）、`adrs/`（决策）。本文件和这三份都是 fork 自有文件。

## 目标

在 omp-studio 里新增停靠面板 IdeaGit，复刻 IntelliJ IDEA Git 工具窗口的核心功能：

- 左栏：本地分支、远程分支、标签的树，高亮当前检出的分支。
- 中栏：所有分支的提交日志，带 DAG 提交图；顶部是四类过滤器（分支、用户、日期、关键字）。
- 右栏：选中提交的说明、变更文件树、Diff；另有「更改」页做暂存和提交。
- 写操作十组，另有 blame / annotate。

点标签栏的「+」，在「工作区与版本」里选 IdeaGit，它就加到当前标签栏，主要是底部面板。

## 布局

底部面板高度有限。IdeaGit 声明最小高度，并这样排：

- 最上面一行是过滤器，行尾是「刷新」；没有头一行，也没有标题行。
- 三栏并排，栏之间有可以拖动的手柄；拖过的大小记在本机。宽度不足时三栏改成上下排，手柄改成调高度；右栏一直在，没有选中提交时是未提交的更改。
- 标签组可以全屏，也可以拖到右栏或浮窗。这两项是上游停靠已有的能力。

## 新建文件

### 桌面端 `apps/desktop/src/`

| 文件 | 职责 |
|---|---|
| `idea-git-shared.ts` | 桥契约：通道名、`IdeaGitApi`、请求与响应类型。只有常量和类型 |
| `idea-git-process.ts` | 唯一执行 git 的地方：固定参数、只读子命令白名单、超时、编码、浅克隆识别 |
| `idea-git-ipc.ts` | Main 侧私有 IPC：输入校验、首次请求时启动 worker、转发。不依赖 Electron，由 `main.ts` 的引导通道动态加载 |
| `idea-git-worker.ts` | worker 入口：接收请求，分发给引擎模块 |
| `idea-git-refs.ts` | HEAD、分支、标签、远程、工作树 |
| `idea-git-log.ts` | 分页读取提交：编号、父提交、说明、作者、时间、引用装饰 |
| `idea-git-graph.ts` | 把提交排成泳道。纯函数 |
| `idea-git-details.ts` | 提交说明、变更文件、Diff |
| `idea-git-blame.ts` | 逐行归属 |
| `idea-git-filter.ts` | 四类过滤器的求值 |
| `idea-git-index.ts` | 磁盘索引：位置 `stateRoot/idea-git/`，读写和失效 |
| `apps/desktop/test/idea-git-*.test.ts` | 上面每个模块的测试 |

### 渲染层 `apps/renderer/src/`

| 文件 | 职责 |
|---|---|
| `ideaGit/IdeaGitMount.tsx` | 注册面板内容，内容懒加载 |
| `ideaGit/IdeaGitPanel.tsx` | 面板外壳：过滤栏和行尾的「刷新」、三栏、空状态、预览与真实的切换 |
| `ideaGit/useIdeaGitRepository.ts` | 仓库读取：预览读演示数据，真实读私有桥；另读上游的工作区读模型（未提交的更改、版本号、进行中的操作）；订阅上游的仓库变化通知 |
| `ideaGit/branches/*` | 分支树 |
| `ideaGit/log/*` | 提交列表（虚拟滚动）、提交图绘制、分页缓存 |
| `ideaGit/details/*` | 提交说明、变更文件树、Diff 视图 |
| `ideaGit/changes/*` | 暂存、未暂存、提交说明和提交 |
| `ideaGit/filters/*` | 过滤栏和过滤状态 |
| `ideaGit/actions/*` | 操作对话框。`gitExecute.ts` 是唯一调用 `git.execute` 的文件 |
| `ideaGit/blame/BlameView.tsx` | blame 视图 |
| `ideaGit/ideaGit.css` | 样式，只用现有 token |
| `ideaGit/**/*.test.ts(x)` | 界面测试 |
| `preview/ideaGitPreview.ts` | 预览演示数据 |

## 接缝

共十六个上游文件，全部带 `[fork-seam]` 标记，并登记到 `doc/fork-seams.md`。后三行是 M9 加的（`repositoryPath`，adrs/008）。

| 文件 | 改动 | 近 400 次提交改动次数 |
|---|---|---|
| `apps/renderer/src/i18n/locales/zh.ts`、`en.ts` | `forkExt.ideaGit` 段 | 各 104 |
| `apps/renderer/src/workbench/WorkbenchCanvas.tsx` | import 和 `<IdeaGitMount>` 各一行 | 72 |
| `apps/desktop/src/main.ts` | 引导通道一处注册，处理函数里才动态加载模块 | 68 |
| `apps/renderer/src/vite-env.d.ts` | `ompStudioIdeaGit` 的类型声明 | 41 |
| `apps/desktop/src/preload.ts` | import 桥契约，暴露冻结对象 | 21 |
| `apps/renderer/src/dock/model.ts` | 默认布局的 `hidden` 里加一项。改已有行 | 16 |
| `apps/renderer/src/dock/types.ts` | `PANEL_IDS` 加 `"idea-git"`。改已有行 | 15 |
| `apps/renderer/src/panels/registry.ts` | `WORKBENCH_PANELS` 加一行：标题、图标、最小高度 | 9 |
| `scripts/check.mjs` | `arch` 步骤之后挂 `ci/arch-check.mjs` | 9 |
| `apps/renderer/src/dock/toolGroups.ts` | `workspace` 分组里加 `"idea-git"`。改已有行 | 6 |
| `apps/renderer/src/dock/windowTint.ts` | `PANEL_TINTS` 加一行 | 5 |
| `apps/desktop/src/git-service.ts` | M9：`#assertRepositoryPath`、`#repositoryIdentity`，写操作和仓库读模型带 `repositoryPath`。只插入 | 11 |
| `packages/client-contract/src/git.ts`、`operations.ts` | M9：`GitExecuteInput.repositoryPath`、`git.repository.get` 输入的 `repositoryPath`。只插入，注释不写 IdeaGit 字样 | 9、66 |
| `packages/host-client-api/src/facade/workspace.ts` | M9：`repositoryPath` 原样交给 Host。只插入 | 5 |

不改的文件：`apps/renderer/src/git/**`。M9 之前 `packages/**` 也不改；多仓库的 `repositoryPath` 是上游写入口的接缝，只落在上表最后两行的三个文件里。

三处改已有行都是单行字面量，没有只插入的办法：`PANEL_IDS`、默认布局的 `hidden`、`workspace` 分组的面板数组。

## 里程碑

顺序是 M0 到 M8。M4 可以和 M3 调换，M7 可以提前到 M5 之后。

### M0 门禁和登记

- 新建 `ci/arch-check.mjs`，实现 `architecture.md` 的 8 条禁止项。在 `scripts/check.mjs` 的 `arch` 步骤之后挂一行。
- `doc/fork-seams.md` 加「IdeaGit」一节：接缝表、自有文件、依赖的上游符号、约定。更新「同步上游后」的测试命令。
- 验收：`npm run check -- --only arch` 通过。临时放一个违规（例如在 `ideaGit/` 里 import `../git/` 下的文件）时检查失败，撤掉后恢复通过。

### M1 面板骨架

- 渲染层的八处接缝：`dock/types.ts`、`dock/model.ts`、`dock/toolGroups.ts`、`dock/windowTint.ts`、`panels/registry.ts`、`workbench/WorkbenchCanvas.tsx`、`zh.ts`、`en.ts`。
- `IdeaGitMount.tsx`、`IdeaGitPanel.tsx`、`ideaGit.css`、`preview/ideaGitPreview.ts`。面板先只有空状态和预览数据。
- 验收：点「+」在「工作区与版本」里看到 IdeaGit，选中后底部出现标签。关掉后能从「视图」菜单重开，回到底部。拖到右栏正常。预览模式不报错。

### M2 桥和分支树

- `idea-git-shared.ts`、`idea-git-ipc.ts`、`idea-git-worker.ts`、`idea-git-process.ts`、`idea-git-refs.ts`。
- 三处接缝：`vite-env.d.ts`、`preload.ts`、`main.ts`。`scripts/check.mjs` 的接缝在 M0。
- `useIdeaGitRepository.ts`、`branches/*`。
- 验收：打开面板显示分支、远程分支、标签，当前分支高亮。切换工作区后跟着变。面板没打开时没有 worker 线程。在上游 Git 面板里切分支后，分支树自动更新。

### M3 提交日志和提交图

- 第一步：用 REA 重新导出 IDEA 的 `LinearBekGraphBuilder` 和它的输入类型的伪码，作为移植依据。之前那次分析的状态已经清空。
- `idea-git-log.ts`、`idea-git-graph.ts`。HEAD 和引用的摘要没有单独成文件，在 `idea-git-refs.ts` 读出的 `fingerprint` 里。
- 读取照 IDEA 的 `GitLogProvider` 分两步：`readAllHashes` 先读全部提交的提交号、时间、父提交，图一次排完，往前翻页只是往后加行；`readMetadata` 只读显示出来的那些行的说明，引擎线程按提交号留着。只按已加载的提交排图不行：往前翻页时上面几行的连线和颜色会变，639 个提交的仓库里从 400 行翻到 600 行时有 107 行变了。
- 颜色照 `GraphColorGetterByHead`、`GraphColorManagerImpl`、`DefaultColorGenerator`：泳道的头提交上有引用，就是引用名字的 Java 哈希；没有引用是 0，用默认色；不是头提交所在的泳道是泳道号。
- `log/*`：虚拟列表、提交图绘制、分页。指纹变了就按已取到的数量重读；对上游 `git.repository.changed` 的订阅在 `useIdeaGitRepository.ts`。
- 验收：滚动到底自动加载更早的提交。在含合并、孤立分支、标签的测试仓库上，每行的连线和父提交关系一致。提交、切分支、外部工具提交之后，列表自动更新。

### M4 提交详情和 Diff

- `idea-git-details.ts`、`details/*`。
- 验收：选中提交显示完整说明、作者、时间。变更文件按目录成树。点文件显示 Diff。上千个文件的提交滚动不卡。

### M5 过滤器和索引

- `idea-git-filter.ts`、`idea-git-index.ts`、`filters/*`。
- 验收：五类过滤器可以组合。输入关键字时旧请求被取消，不堆积 git 进程。第二次打开同一仓库更快。提交被改写后索引失效并重建。浅克隆有提示。

### M6 写操作

- `actions/*`：十组操作，全部经 `gitExecute.ts` 调上游 `git.execute`。破坏性操作二次确认，带预期版本。
- `changes/*`：暂存、取消暂存、丢弃、提交（可 amend）。
- 验收：每组操作在本机仓库上执行成功，上游 Git 面板和 IdeaGit 同时更新。操作失败时显示上游返回的错误。进行中的 merge 或 rebase 能继续、能中止。

### M7 blame / annotate

- `idea-git-blame.ts`、`blame/BlameView.tsx`。
- 验收：文件显示逐行的作者、时间、提交。点一行跳到对应提交。

### M8 收尾

- 用一个大仓库验证首屏、滚动、过滤的响应。
- 在 `doc/fork-seams.md` 写明缓存目录的位置和清理方法。
- 演练一次同步上游：合并、处理接缝冲突、跑检查和 fork 测试，把步骤固化进 `doc/fork-seams.md`。

实测（2026-12-11，git/git 的克隆，86,610 个提交，Windows，走真实的私有 IPC 和引擎线程）：

| 场景 | 耗时 |
|---|---|
| 首屏：分支和标签、前 50 个提交 | 0.37 秒 + 0.91 秒 |
| 往后翻到 500 个 / 5000 个 | 0.10 秒 / 0.59 秒 |
| 第一次按关键字过滤（要把全部说明读齐） | 1.1 秒；之后再改关键字 0.09 到 0.15 秒 |
| 按作者、日期、分支过滤 | 0.08 到 0.17 秒 |
| 按路径过滤 | 第一次 0.78 秒（问 git）；同一个路径再过滤 0.07 秒 |
| 再次打开后第一次按关键字过滤（读磁盘索引） | 0.33 秒 |
| 选中提交的详情、差异、7853 行文件的逐行归属 | 0.52 秒、0.06 秒、0.92 秒 |

查出来并修掉的：

- 过滤后的连线照 IDEA 的规则（所有路径都走）时，git/git 按 `fix` 过滤后一个提交平均连出 396 条线，画前 200 行要 8 秒多。改成有界的连法（`adrs/006`）后是 0.02 秒。
- 磁盘索引原来在首屏读，大仓库上首屏反而慢 0.36 秒。改成第一次用过滤器时才读。
- 面板被放进右侧栏、或从侧栏图标弹出来时（很窄、高度不固定）：提交日志一栏宽度是 0，而且一次画出全部的行。改成窄的时候上下排、仍然占满高度。
- 过滤后泳道太多，会把提交号和说明挤出面板。提交图现在最多画到文字放得下为止。
- 换了工作区以后，上一个仓库里选中的提交还留在右栏，详情报 `bad object`。现在换仓库就清掉。

还没解决的：往后翻到一万行以上，每翻一页都把已经取到的行重新传一遍（两万行时引擎 2.1 秒、数据 132 MB）。记在 `adrs/006` 的「需要重新审视」里。

### M9 多仓库日志聚合与分组

决策见 `adrs/007`、`adrs/008`，边界见 `architecture.md` 的第 9 到 11 条。分四步，每步单独验收。M8 留下的「一万行以上每翻一页整页重传」在这里改成只传窗口。

**M9-1 上游接缝：`repositoryPath`**

- `packages/client-contract/src/git.ts`：`GitExecuteInput` 加可选的 `repositoryPath`（只插入）。`packages/client-contract/src/operations.ts`：`git.repository.get` 的输入加同一个字段（改已有行）。`packages/host-client-api/src/facade/workspace.ts`：类型断言带上它（改已有行）。`services.ts` 不动。
- `apps/desktop/src/git-service.ts`：新增 `#repositoryIdentity(workspaceId, repositoryPath)` 和 `#assertRepositoryPath`。路径只有两种合法：在工作区根目录之内；或者是「公共目录在根目录内的仓库」登记的链接 worktree，读 `<公共目录>/worktrees/*/gitdir` 核对。不进 `#identity` 的缓存，不挂上游的磁盘监视。`execute()` 取身份的一行、`#executeQueued` 里 11 处 `#readRepository` / `#assertRevision`、`repository()` 和三个私有方法的签名改成按作用域取（改已有行）。
- fork 测试 `apps/desktop/test/idea-git-repository-path.test.ts`：根目录内的嵌套仓库读写成功；根目录外的链接 worktree 读写成功；根目录外的陌生目录、相对路径、带 `..` 的路径、不是仓库的目录都被拒绝；带 `repositoryPath` 的破坏性操作用该仓库自己的版本号。
- 渲染层 `actions/gitExecute.ts` 每次都显式带 `repositoryPath`，根仓库带工作区根目录。

**M9-2 发现与日志单元**

- 新增 `apps/desktop/src/idea-git-repositories.ts`：从工作区根目录找 `.git`（目录，或 `gitdir:` 文件）。跳过 `node_modules`、`vendor`、点开头的目录和 `dist`、`build`、`out`、`target`；深度上限 12、条目上限 5 万，到上界时结果带 `truncated`。每个发现出来的仓库再读它的 `.gitmodules`，里面列出的路径不受跳过规则影响。候选逐个容错：跑不出 `rev-parse` 的跳过并计数。
- 公共目录用 `rev-parse --path-format=absolute --git-common-dir` 取，再做 realpath 和 Windows 小写归一，当单元的键。读 `<公共目录>/worktrees/*/gitdir` 把链接 worktree 并进来，根目录外的也算。操作目标：根目录本身是它的 worktree 就用根目录，否则用主工作树。
- 桥契约：新增 `repositories` 请求；`log` 请求带上单元集合、每个单元的指纹、视图（合并或分段）和窗口。
- 缓存：`IdeaGitLogCache` 改成最多留 4 个单元的 LRU，合并视图排好的图只留当前这一份。单元的磁盘索引只用公共目录做键。

**M9-3 合并时间线与分组视图**

- 新增 `apps/desktop/src/idea-git-log-view.ts`。合并视图：各单元的历史按仓库拼接（每个单元内部保持 `git log --date-order`），交给 `prepareGraph` 排一次。分段视图：每个单元各排各的。
- 过滤：分支按名字在每个单元里各求值，没有这个分支的单元不出段；路径过滤对包含这个路径的每个单元都查（最里层的和上层的）；新增「仓库」多选。
- 翻页只传窗口：请求带 `offset` 和 `count`，应答只含这一段的行。读到一半某个单元的指纹变了，应答的 `stale` 里列出它，面板重读那一个。
- 渲染层：`LogPane` 改成扁平化的树，标题行和提交行同高，折叠是纯界面状态；合并视图加仓库列；每个单元的标题行可以切换操作目标的 worktree。`branchTree.ts` 支持按仓库、目录分组；不分组时同名分支合成一个节点并带仓库列表，叶子和文件夹重名的那一层退回按仓库分组。写操作的对话框先选目标仓库，可以多选，逐个执行、逐个汇报。
- 未提交更改面板：嵌套仓库的读模型用 `client.query("git.repository.get", { workspaceId, repositoryPath })`。

**M9-4 变更通知与收尾**

- 新增 `apps/desktop/src/idea-git-watch.ts`：每个单元一套监视，盯解析出来的 git 目录（submodule 的 `.git` 是文件）和公共目录的 `packed-refs`、`refs`；400 毫秒防抖；一个单元的监视失败不影响别的。发现重做之后按 git 目录去重，多出来的关掉，句柄一律 `unref()`。
- 新增通道 `changed`：`idea-git-ipc.ts` 把它转给发过请求的窗口；`preload.ts` 的接缝里加 `onChanged`。
- 重做发现的时机：面板变得可见、手动刷新、上游的 `git.repository.changed`。面板自己的写操作做完时上游也会发这条通知，所以面板不在写操作之后自己再扫一遍（adrs/007）。`changed` 通道合并之后另外通知面板，未提交的更改跟着重读。
- 预览 fixture 换成三个仓库的演示数据；新文案中英文；`doc/fork-seams.md` 登记；`doc/feature-index.md` 加新文件。

验收：

- 打开本仓库：能看到根仓库和 `omp-patch/vendor/oh-my-pi` 两个日志单元，扫描不进 `node_modules`。
- 两个仓库都有 `main`：合并视图里两组提交图交错在一起；按仓库分组后是两段；分支面板不分组时 `main` 是一个节点，点删除先选仓库。
- 在 submodule 的提交上新建分支：分支建在 submodule 里，根仓库不动。
- 连续暂存 20 次后，进程里的监视句柄数不增加。
- 十几个仓库、合计几十万提交的工作区：翻到第 20 万行时，一次翻页在引擎里不超过 300 毫秒、传输不超过 1 MB；超过就给连线加可续算的游标。

结果（2026-12-11）：

- 打开本仓库：发现约 1.9 秒，两个日志单元（根仓库在 `main`，`omp-patch/vendor/oh-my-pi` 在分离的 HEAD 上），没有扫进 `node_modules`。合并时间线约三万行；翻到第一万行时一页 79 毫秒、869 KiB。行里横穿的线多的时候引擎少给几行（一页按 JSON 估不超过约 900 KiB），剩下的下一页接着取。
- 51.5 万个提交的合成历史：排图约 0.7 秒；翻到第 20 万行取 200 行，第一次 106 毫秒（含建线表），之后中位数 50 毫秒。没有触发「可续算的游标」。
- 同一份监视名单重发 20 次：目录不重复盯，没有留下会拦着进程收尾的句柄。Windows 上盯不住的目录每次都会再试一下，试失败的句柄过一小会儿自己收掉。
- 预览（三个演示仓库）在浏览器里看过：合并时间线带仓库列、按仓库分段、按目录分组（目录折叠后还能展开）、仓库过滤、`?marks=off` 和英文。
- 没有在真实应用里走界面：改代码的时候已安装的应用正在运行（单实例锁），没有动它。引擎是直接在本仓库上跑的，上游写路径由 `idea-git-repository-path.test.ts` 在临时仓库上验证。
- 窗口窄的时候（日志一栏 600 像素上下）合并视图的说明列只剩几十个像素：提交号、仓库列、作者、日期都是固定宽度。窗口宽的时候没有这个问题，窄窗口的排布留待在真实应用里看过再定。

### M10 面板整理（2026-12-11，负责人裁决）

- 提交日志去掉分组视图，只留合并时间线（`adrs/007` 的修订）。桥契约：`log` 请求的 `view`、`windows` 换成单个 `window`，应答的 `sections` 换成 `page`；`idea-git-log-view.ts` 的分段视图、`useIdeaGitLog.ts` 的多窗口、`logRows.ts` 的标题行一并删除。分支面板的分组方式不变。
- 面板不再有标题行：操作菜单、「详情」「刷新」共用头一行；过滤栏改成紧凑的一档（高 24px、12px 字）。
- 「路径」过滤器去掉（同一天的第二项裁决）：过滤栏只剩分支、用户、日期、关键字四类。桥契约的 `filters.path`、引擎里把工作区路径换成单元路径的那一段、磁盘索引里的路径结果一并删除；只按分支过滤时不读磁盘索引。
- 每两栏之间加拖动手柄（`SplitHandle.tsx`）：拖动直接写大小，松手才提交；方向键一次 16px（Shift 48px），Enter 或双击回默认。拖过的大小记在 `localStorage` 的 `omp.ideaGit.layout`（`layout.ts`）。面板变窄改成上下排时，同一根手柄改的是高度。右栏里变更文件列表和文件视图之间也有一根。
- 左栏：右键一行打开操作菜单，贴着光标（键盘用菜单键、Shift+F10 或回车，菜单贴着这一行）；左键单击不再打开。双击一行（键盘按空格）让提交日志只看这个引用能到达的提交，过滤栏的「分支」同步，这一行标出来。
- 本地分支的菜单多一项「推送」：对话框预填它的上游所在的远程和分支；没有上游时预填 `origin`（没有就是第一个远程）并勾上「设为上游」。
- 操作目标的切换挪了地方：日志的仓库标题行没有了，改在写操作的对话框里（能写的不止一个 worktree 的候选仓库旁边）和右栏「未提交的更改」顶上选。对话框打开时把这些 worktree 的读模型一起读出来。
- 头一行去掉（2026-12-11 的第三项裁决）：左上角「分支、标签、远程、贮藏」四个菜单和右上角的「详情」都不要了。「刷新」挪到过滤栏的行尾，没有仓库可列时它自己占一行，发现失败了还能重试；演示标记也挪到那里。右栏一直显示，不再收起。原来四个菜单里的操作挪到左栏的右键菜单（下一条）；新建分支、新建标签也还能从分支行和提交的「操作」菜单里进。
- 八项操作挪到左栏的右键菜单（2026-12-12 的裁决）：右键分组的标题——「本地分支」是新建分支、贮藏更改、应用最近一条贮藏、丢弃最近一条贮藏；「远程分支」是抓取、拉取、添加远程；「标签」是新建标签。右键某个远程那一行（`origin`）是抓取它、修改远程地址、删除远程。标题上的操作候选是所有参与的单元，默认勾当前仓库；远程那一行的只列有这个远程的单元。一个远程都没有时「远程分支」这一组也留着（写「还没有远程」），「添加远程」从那里进。键盘用菜单键、Shift+F10 或回车打开，远程那一行是菜单键和 Shift+F10（回车留给折叠）。
- 仓库过滤加「全选」和单选（2026-12-12 的裁决）：弹层最上面是一个「全选」复选框，跟着各个仓库的复选框走——都勾了是勾上，一个没勾是空，勾了一部分是不定；勾上它即全选，取消它即全不选。按住 Ctrl（macOS 上是 Cmd）勾选一个仓库即只选它，其余全部取消，它原来勾没勾都一样。`FilterBar` 的 `onExclude(key, excluded)` 换成 `onParticipating(keys)`：每个复选框都报换完之后勾中的那一份。一个都不勾是允许的：日志不读，左栏不画三个分组，三栏都写「没有勾选仓库」；「清除过滤器」能回到全部。

结果（2026-12-11；之后的改动在 2026-12-12 重跑）：

- `node --test apps/desktop/dist/test/idea-git-*.test.js` 54 个全过；`npx vitest run src/ideaGit` 连同 `i18n` 149 个全过（头一行去掉、八项操作挪到右键菜单、仓库过滤加「全选」之后重跑）；渲染层 `tsc -b`、`ci/arch-check.mjs`、选择器和动效检查通过。
- 交互只在浏览器的临时验收页里用假的桌面桥走过：右键菜单、双击筛选、推送对话框（换到另一个 worktree 上推送）、三根手柄的拖动、方向键、双击回默认、刷新后大小还在、面板变窄时的上下排和横向手柄、深色主题，以及同一页面上 `zh → en → zh`。头一行去掉之后又看过：过滤栏行尾的「刷新」（宽的一行、窄的上下排、中英文）、发现失败时只剩「刷新」的一行、演示标记排在「刷新」前面。八项操作挪到右键菜单之后看过：右键「本地分支」「远程分支」「标签」三个标题和 `origin` 那一行的菜单（中英文）、从「贮藏更改」和「修改远程地址」打开的对话框、没有远程的仓库（「远程分支」这一组还在，写着「还没有远程」）、预览模式下标题只是标题。仓库过滤加「全选」之后看过：全选是勾上、取消它全不选（三栏都写「没有勾选仓库」）、勾了一部分时全选是一道横线、按住 Ctrl 单击只留一个（中英文）。
- 重启开发预览（启动器里的 `npm run build` 通过）之后，在真实应用里看过「运力预估账单重构」工作区的面板：没有标题行，过滤栏紧凑、没有「路径」，分支树和合并时间线带提交图都读得出来（200+ 个提交），Host 日志里没有 IdeaGit 报错。之后的头一行去掉、八项操作挪到右键菜单、仓库过滤加「全选」都是渲染层改动，开发服务器重载或热更新了真实应用，IdeaGit 标签页开着，渲染层没有报错；窗口当时不在最前面，没有截图。右键、双击、推送、拖动手柄、中英文切换和仓库过滤没有在真实窗口里操作。

### M11 差异改到对话框里看（2026-12-13，负责人裁决）

- 右栏去掉「差异」「归属」页签和下面的文件视图：点变更文件树里的文件，弹出对话框看它的差异（`details/DiffDialog.tsx`）。Esc、点对话框外面或「关闭」关掉；换了提交，对话框也关掉。
- 右栏里提交说明和变更文件之间加一根拖动手柄：拖它改提交说明的高，说明比给的高短时只占内容那么高。大小记在 `omp.ideaGit.layout` 的 `message` 里，原来的 `changes` 不再读。
- 选中提交的文件不再有逐行归属的入口；未提交的更改每一行的「归属」不变。M10 里「变更文件列表和文件视图之间也有一根」从此作废。

结果（2026-12-13）：

- `npx vitest run src/ideaGit src/i18n` 149 个全过；`npm run check -- --only renderer`、`npm run check -- --only arch` 通过。
- 在浏览器的 `preview-app-harness.html?preview=1` 里用演示数据看过：右栏没有页签和文件视图；说明和变更文件之间的手柄拖动改说明的高（一行的说明只占一行，多行的说明拖到底全部露出），大小记到本机；点文件弹出差异对话框，Tab 在「关闭」和差异之间循环，Esc、点外面、「关闭」都关掉，全屏的标签组不跟着退出；英文是 `Resize the commit message`、`Changed files`、`Diff`；拖进右侧栏后的上下排里是同样的结构。
- 没有验证：同一页面上 `zh → en → zh`（演示夹具里设置页选了 English 之后界面文案没有切换），以及真实应用里的操作。

### M12 差异对话框照 IDEA 的 Repository Diff（2026-12-13，负责人裁决）

先用 REA 清点 `lib/app-client.jar`（IC-252.28539.33，SHA-256 `2f9bfcc7…383c4b`），取出 `com/intellij/diff/**` 里导航相关的 370 个类，拿 IDEA 自带的 Fernflower 反编译后照着做。从反编译结果确认的行为：

- **文件里走差异**（`PrevNextDifferenceIterableBase`、`SimpleDiffViewer`、`UnifiedDiffViewer`）：按插入点所在的行找上一处、下一处，头尾不绕回去。并排视图把这一处滚到离顶约三分之一视野的地方（上下各留两行，放不下时只留两行），统一视图把它的第一行放在中间。
- **换文件**（`DiffRequestProcessor`、`CacheDiffRequestChainProcessor`）：`hasNextChange` 是 `index < size - 1`，不绕回；只有一个文件时不发布 `PREV_NEXT_FILE_ITERABLE`，两个按钮不出现。换过去的文件滚到第一处差异。
- **差异走到文件头尾**（`DiffDifferenceNavigationAction`、`DiffNavigator`，开关 `GO_TO_NEXT_FILE_ON_NEXT_DIFFERENCE` 默认开）：第一次只提示「再按一次转到下一个文件」，再按一次才换；按「下一个差异」过去的看第一处，按「上一个差异」过去的看最后一处（`ScrollToPolicy`）。
- **键位**（`keymaps/$default.xml`）：`F7`、`shift F7`、`alt shift LEFT/RIGHT`；macOS 换文件是 `control shift LEFT/RIGHT`。文案取自 `ActionsBundle`、`DiffBundle` 和本机装的中文语言包。
- **查看器**（`DiffSettingsHolder.defaultPlaceSettings`）：Git 日志这一处默认 `SimpleDiffTool`（并排），`UnifiedDiffTool` 可选。

做出来的：

- 对话框工具栏：↑ 上一个差异、↓ 下一个差异、← 比较上一个文件、→ 比较下一个文件、查看器下拉（并排、统一），右边写「N 个差异」。提示按一下鼠标就没，「再按一次」留着。
- 并排视图：没改动的行左右对齐，改动的行按位置配对，多出来的那一边空着；两栏一起上下滚、各自左右滚，行号贴在左边；中间的分隔带用线把两边的改动连起来（纯删除、纯新增是三角），点线、点行都是选中那一处。选中的一处画框。
- 两种视图都按词高亮：配对的两行按词做最长公共子序列，汉字一字一词，行太长时整段算改动。
- 在对话框里换了文件，树里选中的跟着换；关掉对话框后树里还选着最后看的那个文件（IDEA 也是这样）。
- 查看器记在 `omp.ideaGit.layout` 的 `viewer` 里。演示差异改成三处（改了几行、只加、只删）。

结果（2026-12-13）：

- `npx vitest run src/ideaGit src/i18n` 160 个全过；`npm run check -- --only renderer`、`npm run check -- --only arch` 通过。
- 在浏览器的 `preview-app-harness.html?preview=1` 里看过（浅色中文、深色英文）：并排、统一两种视图和按词高亮；三处差异之间走，走到头尾先提示、再按一次换文件；F7、Shift+F7、Alt+Shift+←/→；换查看器后记在本机；长差异打开时第一处落在约三分之一处，两栏一起滚，往右滚后行号不动、短行的底色铺到右边缘。
- 没有验证：真实应用里的操作。行怎么对齐来自 git 的统一差异，没有照 IDEA 的差异算法重算。

### M13 差异改用原生浮窗与 Changes 版面（2026-12-14，负责人裁决）

- 文件差异不再自己画 `.modal-backdrop`：新增内部面板 `idea-git-diff`，走停靠层的聚焦浮窗（居中、原生标题栏、拖动、缩放、Esc 关闭、焦点循环、模态遮罩），只在 IdeaGit 面板里由变更文件树打开；不出现在工具菜单和启动器里。
- 差异版面改用 Changes 面板的同一套结构与组件：`.ch-toolbar`、`.ch-detail-head`、`DiffLine`（`.dl` / `.ln` / `.dm` / `.lc`、左右对照的 `.half`）、分段式查看器。之前的 IDEA 风格自绘行、行号列、连线视图和绿色/红色软底不再保留。
- 行为不变：F7 / Shift+F7 换差异，Alt+Shift+←/→ 换文件，头尾先提示再换文件，并排与统一两种视图，查看器记在本机。
- 工具栏始终有「比较上一个文件」「比较下一个文件」；只有一个文件或到头上时按不了，但不消失。
- 变更文件树按 IDEA 的紧凑目录树合并单链目录（`main/java/com/...`）；顶层源码根单独一行。
- 提交日志加了表头，每列右边可拖宽，宽度记在 `omp.ideaGit.layout` 的 `columns`；双击手柄回到自适应。左右滚动时表头跟着行一起滚，纵向滚动时留在顶上。
- 左栏分支树顶部加关键词筛选，按完整引用名匹配，保留通向匹配项的文件夹。
- 「克隆到此处」也从自绘 modal 改成停靠层的聚焦浮窗 `clone-into`；内容占满浮窗的宽，仓库选择下拉和两栏面板跟着变宽；高度按内容收放，批量进度出现时再长高。

## 每个里程碑结束前的检查

- 动了桌面端：`npm run check -- --only desktop`，然后 `node --test apps/desktop/dist/test/idea-git-*.test.js`。
- 动了渲染层：`npm run check -- --only renderer`，然后在 `apps/renderer` 下 `npx vitest run src/ideaGit`。
- 每次都跑：`npm run check -- --only arch`，里面包含 `ci/arch-check.mjs`。
- 改了 `preload.ts`：先跑 `node --test scripts/preload-bundle.test.mjs`，它会重新生成 `apps/desktop/dist/preload.cjs`；不加这一步，开发预览用的还是旧的 preload。发布前加跑 `npm run test:tooling` 和 `npm run check -- --production`。
- 界面：启动应用，点「+」打开 IdeaGit 走一遍。预览模式也走一遍。

## 风险与应对

| 风险 | 应对 |
|---|---|
| `WorkbenchCanvas.tsx` 的接缝冲突 | 只插两行。冲突时保留双方内容 |
| 三处改已有行冲突：`PANEL_IDS`、默认布局的 `hidden`、`workspace` 分组 | 同一次合并里上游也加了面板时，两边都留 |
| 上游改名 IdeaGit 依赖的符号 | 同步后跑桌面端和渲染层的检查。类型错误会指出位置 |
| 上游删除 `git.repository.changed` | 退回手动刷新，或在私有桥里加 `.git` 监视 |
| 底部面板太矮 | 最小高度加全屏按钮。可以拖成浮窗 |
| 大仓库首次建索引慢 | 在 worker 里做，显示进度，可以取消 |
| `git-service.ts` 里身份来源的接缝冲突 | 只动身份来源的行和新增的两个私有方法。合并后跑 `node --test apps/desktop/dist/test/idea-git-repository-path.test.js` |
| 十几个仓库时首屏慢 | 各单元的 git 进程并行起，解析在 worker 里串行；合并时间线要等最慢的单元 |
| 监视句柄泄漏 | 发现重做后按 git 目录去重，句柄一律 `unref()`；验收里有「连续暂存 20 次句柄数不增加」 |

## 不在本计划里

- 交互式 rebase 相关操作、从提交还原指定文件、cherry-pick 不提交、推送全部标签：上游 `git.execute` 不支持。
- 初始化仓库、克隆：走上游已有的入口。
- SSH 远程工作区、独立 Web Host、秒级实时、与 Composer 联动、替代上游 Git 面板。
- submodule 的提交并进父仓库的日志、Issue / PR / MR 集成：暂不排除，不做。submodule 自己作为独立的日志单元显示（M9）。
- 写入既不在工作区根目录内、也不是根目录内仓库的链接 worktree 的仓库。
