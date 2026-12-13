# 约束清单（constraints.md）

适用范围：IdeaGit 组件的架构决策。IdeaGit 是新增的停靠面板，复刻 IntelliJ IDEA Git 工具窗口的核心功能。
标记：【人】= 用户在 2026-12-10 的约束表单中提供；【仓】= 从本仓库查证，出处见括号。

## 一、用户提供的约束

| 项 | 约束 | 来源 |
|---|---|---|
| 使用者与规模 | 只有本人使用（个人 fork） | 【人】 |
| 维护者 | 只有本人；fork 自有提交全部来自一人 | 【人】+【仓】`git log --format=%an` |
| 生命周期 | 长期存在，需要长期跟踪上游 | 【人】 |
| 变更频率与方向 | 功能基本定型，主要精力放在跟上游；不预设持续扩张 | 【人】 |
| 第一版范围 | 所有分支的提交日志与分支、标签面板；DAG 提交图；提交详情、变更文件树与 Diff；分支、用户、日期、关键字、路径五类过滤器（2026-12-11 修订：路径那一类去掉，剩四类）；写操作十组：分支（切换、新建、重命名、删除）、同步（fetch、pull、push）、标签（创建、删除）、历史操作（merge、rebase、cherry-pick、revert、reset）、检出到提交、贮藏、进行中操作（继续、中止）、远程管理、工作树管理、暂存与提交（暂存、取消暂存、丢弃、提交）；blame / annotate | 【人】 |
| 部署形态 | 只需本机仓库（桌面版） | 【人】 |
| 一致性要求 | 最终一致：手动刷新，加仓库变化后自动刷新 | 【人】 |
| 性能代价 | 允许在用户目录建缓存索引，换取大仓库下的速度 | 【人】 |
| 故障容忍 | IdeaGit 坏了只能影响它自己：不能拖慢应用启动，不能影响对话和其他面板 | 【人】 |
| 与上游 Git 面板的关系 | 并存：独立的新面板，不改上游 Git 面板的代码 | 【人】 |
| 明确不做 | SSH 远程工作区；独立 Web Host；秒级实时；与 Composer 联动；替代上游 Git 面板 | 【人】 |
| 暂不排除 | Issue / PR / MR 集成；submodule 与多工作树合并显示 | 【人】 |
| 面板分类 | 工具面板分类落在「工作区与版本」，为此改上游 `dock/toolGroups.ts` 的一行。取代先前「落其他」的裁决 | 【人】 |
| 面板形态 | IdeaGit 是停靠面板：点标签栏的「+」可以把它加进来，主要是加到底部面板；可以拖到其他区域 | 【人】 |

## 二、仓库查证的约束

| 项 | 事实 | 出处 |
|---|---|---|
| 技术栈 | Electron + React + TypeScript + Vite；npm workspaces（`packages/*`、`apps/*`）；Node 22 以上 | `package.json` |
| fork 同步方式 | `origin` 是 fork；上游 `the-snowpear/omp-studio` 通过 Sync fork 以合并提交并入（如 `d9ae0207`） | `git remote -v`、`git log` |
| 上游速度 | 2026-08 至 2026-12-10 每月提交数：42、89、94、323、91 | `git log --date=format:%Y-%m` |
| fork 接缝约定 | 自有代码放新文件；上游文件只插入、不改已有行，并带 `[fork-seam]` 标记；在 `doc/fork-seams.md` 登记；文案放词典 `forkExt` 段；fork 测试不进核心名单；上游实现同类能力时删除 fork 文件 | `doc/fork-seams.md` |
| 架构门禁 | 依赖方向、electron / react 边界、校验只留一处等规则在 `scripts/architecture.test.mjs`；唯一检查入口 `scripts/check.mjs` | `AGENTS.md`「验证」 |
| 预览模式 | 新面板必须同时接预览 fixture 与真实数据；演示数据不得进 Host、client-contract、transport | `AGENTS.md`「预览模式与 Mock 数据」 |
| 国际化与界面规则 | 新文案同时提供中英文；动效数值取自 `styles/motion.css` 与 `motion.ts`；单选用 `AppSelect` | `AGENTS.md` |
| 面板注册 | 工具元数据在 `panels/registry.ts`；id 在 `dock/types.ts` 的 `PANEL_IDS`；内容由 `<PanelRegistration panels={{…}}>` 挂载；分类在 `dock/toolGroups.ts`，未登记的落「其他」 | `doc/dock-panel-guidelines.md`「当前实现」、`apps/renderer/src/git/GitWorkbenchPanels.tsx` |
| 上游已有 Git 能力 | `git.log.list` 只读 HEAD 的线性历史（`--topo-order`，带 incoming / outgoing 标记）；提交图是泳道图，不是多分支 DAG；已有 diff、分支、提交变更的读模型和写操作 | `apps/desktop/src/git-service.ts:866`、`apps/renderer/src/git/gitGraphLayout.ts` |
| 进程执行 | 上游不依赖 git 库，通过 `HostProcessRunner` 执行 git 命令行 | `apps/desktop/src/git-process.ts` |
| 可复用的前端依赖 | `@tanstack/react-virtual`、`@xyflow/react` 已在渲染层依赖里 | `apps/renderer/package.json` |
| 私有桥先例 | 仓库池用 Main 私有桥：`preload.ts` 暴露冻结对象，`main.ts` 注册，`repo-pool-ipc.ts` 不依赖 Electron，数据不进 client-contract | `doc/fork-seams.md`「仓库池与批量克隆」 |
| 热点文件 | 近 400 次提交的改动次数：`i18n/locales/zh.ts` 与 `en.ts` 各 104、`host-client-api/src/facade.ts` 75、`workbench/WorkbenchCanvas.tsx` 72、`desktop/src/main.ts` 68、`client-contract/src/operations.ts` 65、`package.json` 63、`package-lock.json` 55、`renderer/src/vite-env.d.ts` 41、`scripts/core-suites.mjs` 36、`preview/fixtures.ts` 28、`desktop/src/preload.ts` 21、`dock/types.ts` 15 | `git log -400 --name-only` |
| 低频文件 | 同上口径：`desktop/src/git-log.ts` 1、`git/GitWorkbenchPanels.tsx` 2、`dock/windowTint.ts` 5、`host-client-api/src/facade/workspace.ts` 5、`dock/toolGroups.ts` 6、`panels/registry.ts` 9、`client-contract/src/git.ts` 9、`scripts/check.mjs` 9、`desktop/src/git-service.ts` 11 | 同上 |
| 停靠面板的接缝 | 新增面板要动六个上游文件。`dock/types.ts` 的 `PANEL_IDS`、`dock/model.ts` 默认布局的 `hidden`、`dock/toolGroups.ts` 的 `workspace` 分组都是单行字面量，只能改已有行；`dock/windowTint.ts` 的 `PANEL_TINTS`、`panels/registry.ts`、`workbench/WorkbenchCanvas.tsx` 是插入。两条上游测试约束它：`toolGroups.test.ts:15-19` 要求每个面板 id 都登记在分组表里；`model.test.ts:5-10`（核心名单）要求每个面板 id 都出现在默认布局里 | `dock/types.ts:4`、`dock/model.ts:33`、`dock/toolGroups.ts:29`、`dock/windowTint.ts:7`、`scripts/core-suites.mjs:94` |
| 写操作清单 | 上游 `git.execute` 支持 36 种操作；不支持交互式 rebase、从提交还原指定文件、cherry-pick 不提交、一次推送全部标签；每个 Host 只有一个 `GitWriteQueue` | `packages/client-contract/src/git.ts:197-234`、`apps/desktop/src/host-factory.ts:566` |
| 当前仓库路径 | 面板拿到的 `WorkspaceRecord` 自带 `root`；上游界面发写操作用 `client.command("git.execute", { workspaceId, operation })` | `packages/client-contract/src/read-models.ts:306`、`apps/renderer/src/git/useWorkbenchBranches.ts:117` |
| 仓库变化通知 | 上游有 `git.repository.changed` 事件，来源分 command、external、collaboration、workspace；Host 用 `fs.watch` 监视 `.git` 的 HEAD 与 refs，400 毫秒防抖；对这个工作区做过一次读或写之后才开始监视 | `lifecycle.ts:246`、`git.ts:319`、`git-service.ts:448-503、532-543` |
| 唯一检查入口 | 只有 `scripts/check.mjs` 一个入口；架构规则在 `scripts/architecture.test.mjs`，是 `arch` 组里的一步 | `AGENTS.md`「验证」、`scripts/check.mjs:300-303` |

## 三、由上表推出的硬性要求

1. 上游文件只做带 `[fork-seam]` 标记的插入，并在 `doc/fork-seams.md` 登记；确需改已有行的（如往单行数组加一个元素）在登记里注明「改已有行」。本方案有三处：`dock/types.ts` 的 `PANEL_IDS`、`dock/model.ts` 默认布局的 `hidden`、`dock/toolGroups.ts` 的 `workspace` 分组。
2. 接缝优先落在低频文件上；落在热点文件里的每个接缝，方案中都要点名。
3. IdeaGit 的初始化不进应用启动路径；耗时的读取和建索引不在 Electron 主进程里跑。
4. 不改 `apps/renderer/src/git/**` 里上游 Git 面板的代码。
5. 缓存索引是 IdeaGit 私有数据，不进 `client-contract`，不进 `ClientState`。
6. 预览 fixture、文案、动效、选择器遵守 `AGENTS.md` 的现有规则。
7. 写操作只经上游 `git.execute`；IdeaGit 自己的引擎只执行只读的 git 子命令，子命令白名单只有一处。
8. 面板分类落「工作区与版本」；IdeaGit 只登记在 `dock/toolGroups.ts` 的这一个分组里。
9. IdeaGit 默认是关闭的，在默认布局里记为底部面板的隐藏面板，从「视图」菜单重开时回到底部。

## 四、已做的裁决

| 日期 | 裁决 | 来源 |
|---|---|---|
| 2026-12-10 | 选方案 A：私有桥，全部自有。Host 侧新建 `apps/desktop/src/idea-git-*.ts`，渲染层代码放 `apps/renderer/src/ideaGit/`，通过 Main 私有桥通信，不进 `client-contract` 和 facade | 【人】 |
| 2026-12-10 | blame / annotate 纳入范围 | 【人】 |
| 2026-12-10 | 对抗审查的 15 组意见全部判定命中，全部进入修正 | 【人】 |
| 2026-12-10 | 面板挂载点选 `workbench/WorkbenchCanvas.tsx`，接受它是热点文件；`apps/renderer/src/git/**` 完全不动 | 【人】 |
| 2026-12-10 | 写操作调用上游已有的 `git.execute`，不自建写路径；读操作走私有桥 | 【人】 |
| 2026-12-10 | IdeaGit 作为停靠面板出现在「+」菜单里，主要加到底部面板；接受 `dock/types.ts` 的一处改已有行 | 【人】 |
| 2026-12-10 | 写操作范围选全部十组，含远程管理、工作树管理、暂存与提交 | 【人】 |
| 2026-12-10 | 面板分类改为「工作区与版本」，接受 `dock/toolGroups.ts` 的一处改已有行。取代先前「落其他」的裁决 | 【人】 |
| 2026-12-10 | 更正：新增停靠面板要动的上游文件是六个，不是四个。两条上游测试要求面板登记在分组表和默认布局里 | 【仓】 |
| 2026-12-11 | 多仓库日志聚合与分组视图选方案 A：扩展上游 `git.execute`（加可选的仓库目录），写路径仍只有一条；IdeaGit 引擎保持只读；嵌套仓库的变更通知由 worker 自己监视。`adrs/002` 待对抗审查后改写 | 【人】 |
| 2026-12-11 | 多仓库方案的对抗审查在独立会话里做，审查者只拿到方案和本文件。18 组意见全部判定命中，全部进入修正 | 【人】 |
| 2026-12-11 | 嵌套仓库的版本号和未提交更改：连上游读模型一起扩展，`git.repository.get` 也带仓库目录。方案 A 起草时写的「两个上游文件」因此作废 | 【人】 |
| 2026-12-11 | 根目录外的链接 worktree：公共目录在根目录内的仓库，它登记的链接 worktree 即使建在旁边也纳入，可读可写；Host 自己读 git 元数据核对，不接受任意路径 | 【人】 |
| 2026-12-11 | 合成分支节点上的写操作：先选目标仓库，可以多选；逐个执行、逐个汇报 | 【人】 |
| 2026-12-11 | 一个日志单元的操作目标：根目录本身是它的 worktree 就用根目录，否则用主工作树；标题行上可以切换 | 【人】 |
| 2026-12-11 | 多仓库部分的边界冻结确认：`architecture.md` 的禁止项 9 到 12、`adrs/007`、`adrs/008`，四条旧 ADR 的修订。上游接缝定为四个文件（`services.ts` 不用动） | 【人】 |
| 2026-12-11 | 提交日志去掉分组视图，只留合并时间线；分支、标签面板的分组方式不变。第五节「分组视图形态」里日志列表的那一半、硬性要求 13 的前半句作废 | 【人】 |
| 2026-12-11 | 操作目标的切换挪到写操作的对话框里和右栏「未提交的更改」顶上（日志的仓库标题行没有了）；规则不变，只列能写的 | 【人】 |
| 2026-12-11 | 分支行：右键打开操作菜单，双击让提交日志只看它能到达的提交；本地分支的菜单加「推送」。面板去掉标题行，过滤栏改紧凑，栏之间可以拖动并记住大小 | 【人】 |
| 2026-12-11 | 去掉「路径」过滤器：过滤栏只剩分支、用户、日期、关键字四类；引擎里把工作区路径换成单元路径的那一段、磁盘索引里的路径结果一并删除。第一节「第一版范围」里的「路径」作废 | 【人】 |
| 2026-12-11 | 面板去掉头一行：「分支、标签、远程、贮藏」四个菜单和「详情」开关都不要了，「刷新」挪到过滤栏行尾，右栏一直显示。同步（fetch、pull）、远程管理、贮藏三项在面板里没有入口，放哪里另行裁决 | 【人】 |
| 2026-12-12 | 不针对具体引用的操作挪到左栏的右键菜单：分组标题（本地分支：新建分支、贮藏三项；远程分支：抓取、拉取、添加远程；标签：新建标签）和某个远程那一行（抓取它、改地址、删除）。一个远程都没有时「远程分支」这一组也留着 | 【人】 |
| 2026-12-12 | 仓库过滤加「全选」（本身也是复选框，跟着各个仓库的复选框走：勾上即全选，取消即全不选）和单选（按住 Ctrl 勾选一个仓库即只选它，其余全部取消） | 【人】 |
| 2026-12-13 | 右栏去掉「差异」「归属」页签和下面的文件视图：点变更文件树里的文件，弹出对话框看它的差异。提交说明和变更文件之间加一根拖动手柄，拖它改提交说明的高 | 【人】 |
| 2026-12-13 | 差异对话框照 IntelliJ IDEA 的 Repository Diff：加上一个差异、下一个差异、比较上一个文件、比较下一个文件；差异有并排、统一两种看法，默认并排。先拆解 IDEA 2025.2.6.1 的实现，再照着复刻 | 【人】 |

## 五、多仓库日志聚合与分组视图（2026-12-11 追加）

标记同上：【人】= 用户在 2026-12-11 的约束表单中提供；【仓】= 从本仓库查证，出处见括号。前四节继续有效，本节只补充这一项功能新引入的约束。

### 用户提供的约束

| 项 | 约束 | 来源 |
|---|---|---|
| 仓库来源范围 | 工作区根目录下嵌套的仓库（含 submodule 已检出的目录），加同一仓库的其他 worktree（按公共目录合并成一份日志）。所有仓库都要能读能写；上游 `git.execute` 做不到就重写或扩展 | 【人】 |
| 分组视图形态 | 两处都要：日志列表里按仓库或仓库所在目录分组，不分组时是一条合并时间线；左侧分支、标签面板也按仓库、目录分组。2026-12-11 修订：日志列表不再分组，只有合并时间线；分支、标签面板的分组不变 | 【人】 |
| 规模 | 十几个仓库，合计几十万提交 | 【人】 |
| 同名分支的过滤语义 | 按名字：所有仓库里同名的分支都算（IDEA 的做法） | 【人】 |

### 由上表推出的硬性要求

10. 提交的身份从提交号变成「仓库 + 提交号」，贯穿桥契约、引擎、列表、选中状态和预览 fixture。
11. 发现的仓库都要能读能写。写路径怎么走由方案裁决；裁决后复审 `adrs/002`。
12. 同一公共目录的 worktree 只算一个日志单元，同一批提交不出现两遍。
13. 分组视图落在分支、标签面板；提交日志只有一条合并时间线（2026-12-11 修订，原先日志列表也分组）。
14. 分支过滤器按名字匹配，对每个仓库各自求值。
15. 改已有行的上游文件，在第三节第 1 条的三处之外再加两处：`packages/client-contract/src/operations.ts`、`packages/host-client-api/src/facade/workspace.ts`，以及 `apps/desktop/src/git-service.ts` 里身份来源的那些行。登记见 `doc/fork-seams.md`。
16. 上游的 `#identity(workspaceId)` 不改。带仓库目录的操作走另一个身份解析：不进 16 项缓存，不挂上游的磁盘监视。
17. 发现有上界，不在每次写操作之后重扫；每个发现出来的仓库再读它的 `.gitmodules`，submodule 不受跳过规则影响。
18. 变更通知走专用通道并防抖；监视按 git 目录去重，句柄一律 `unref()`。
19. 内存缓存有上限；翻页只传窗口，不再整页重传。
20. `git.execute` 的输入每次都显式带 `repositoryPath`，根仓库带工作区根目录。

### 仓库查证的约束

| 项 | 事实 | 出处 |
|---|---|---|
| 面板的仓库输入 | 挂载点只拿到 `activeWorkspace`（工作区号和根目录），`repositoryRoot` 就是工作区根目录 | `apps/renderer/src/ideaGit/IdeaGitMount.tsx`、`packages/client-contract/src/read-models.ts:306` |
| 提交的身份是提交号 | 图引擎用 `Map<提交号, 下标>` 建索引；`IdeaGitCommit` 没有仓库字段；选中的提交是 `{ 仓库根, 提交号 }` | `apps/desktop/src/idea-git-graph.ts`（`prepareGraph`）、`idea-git-shared.ts`、`apps/renderer/src/ideaGit/IdeaGitPanel.tsx` |
| 列表以提交号认行 | `LogPane` 用提交号做行的 key 和 `aria-activedescendant`，滚动位置也按提交号还原 | `apps/renderer/src/ideaGit/log/LogPane.tsx`、`log/graphGeometry.ts:89` |
| 内存缓存只留一个仓库 | `IdeaGitLogCache` 只记最近一个仓库；磁盘索引一仓库一份 JSON，键是公共目录加工作树 | `apps/desktop/src/idea-git-log.ts`、`idea-git-index.ts:26` |
| 上游写操作只认工作区根目录 | `git.execute` 只带 `workspaceId`，Host 用工作区的规范路径当 cwd；工作区里别的仓库发不了写操作 | `packages/client-contract/src/git.ts:236`、`apps/desktop/src/git-service.ts:533、556` |
| 上游只监视工作区根目录那一个仓库 | 磁盘监视只挂在根目录仓库的 `.git`（HEAD、packed-refs、refs），事件只带 `workspaceId` | `apps/desktop/src/git-service.ts:455-503`、`apps/renderer/src/ideaGit/useIdeaGitRepository.ts` |
| 仓库里没有发现嵌套仓库的代码 | 上游 Git 只解析工作区根目录的 `rev-parse --show-toplevel / --git-common-dir / --git-dir` 和 `worktree list --porcelain`；后者不在 IdeaGit 的只读子命令里 | `apps/desktop/src/git-service.ts:558-560、805`、`architecture.md`「只读子命令」 |
| 分支树已有分组节点 | `BranchTreeNode` 是 `leaf` 或 `folder(label, children)`，`buildBranchTree` 按 `/` 折叠，是纯函数 | `apps/renderer/src/ideaGit/branches/branchTree.ts` |
| 日志一次读全、整页重传 | 每个仓库一次读全部提交号并排好全量顺序；翻页把已取到的行整份重传（两万行时引擎 2.1 秒、数据 132 MB） | `apps/desktop/src/idea-git-log.ts`、`adrs/006-index-and-filters.md` |
| 路径过滤器是仓库相对路径（2026-12-11 修订：路径过滤器已去掉，这一行只留作记录） | 过滤栏的 `path` 直接交给 `git log -- <路径>` | `apps/desktop/src/idea-git-log.ts`（`readLog`）、`apps/renderer/src/ideaGit/filters/FilterBar.tsx` |
| 读与展示不需要新的接缝，写路径需要 | 发现、聚合、分组、监视都落在 `apps/desktop/src/idea-git-*.ts` 和 `apps/renderer/src/ideaGit/**`。写嵌套仓库、读它的仓库读模型，要在四个上游文件里加一个可选的仓库目录，见 `adrs/008-upstream-repository-path.md` | `architecture.md`、`adrs/008` |
| 上游写队列按公共目录串行 | `execute()` 把操作放进 `this.#queue.run(identity.commonDir, …)`；同一仓库的各个 worktree 共用一把锁。仓库路径全部来自 `#identity(workspaceId)`，它以工作区的规范路径为 cwd，身份缓存最多 16 项，超出就淘汰并释放磁盘监视 | `apps/desktop/src/git-service.ts:46、532-548、976` |
| 给 `git.execute` 加一个可选字段要动的文件（起草方案 A 时的口径，已被「上游接缝共四个文件」那一行取代） | facade 把整个 `request.input` 原样交给 `service.execute`，不用改。`execute()` 里已有一处 fork 接缝（`cloneInto`） | `packages/host-client-api/src/facade/workspace.ts:446` |
| 自建写路径要重写的量 | 上游 `#executeQueued` 一个函数承载全部写操作的参数拼装与预期版本校验，外面包着取消检查和写队列 | `apps/desktop/src/git-service.ts:962-1111` |
| 上游接缝共四个文件 | `packages/client-contract/src/git.ts`（`GitExecuteInput`，只插入，近 400 次提交改 9 次）；`packages/client-contract/src/operations.ts`（`git.repository.get` 的输入，改已有行，66 次）；`packages/host-client-api/src/facade/workspace.ts`（类型断言，改已有行，5 次）；`apps/desktop/src/git-service.ts`（改已有行，11 次）。`host-client-api/src/services.ts`（58 次）不用动：它的参数只声明 `workspaceId`，多出来的字段照样传得过去 | `git log -400 --oneline -- <文件>`、`packages/host-client-api/src/services.ts:650` |
| `git-service.ts` 里要改的已有行 | 身份全部来自 `#identity(workspaceId)`：`execute()` 取身份一行；`#executeQueued` 里 7 处 `#readRepository({ workspaceId })`、4 处 `#assertRevision(workspaceId, …)`；`repository()`、`#status`、`#readRepository`、`#assertRevision` 的签名 | `apps/desktop/src/git-service.ts:581、611、622、952、976、1005-1112` |
| 版本号只能由上游算 | 破坏性操作要的 `expectedRevision` 是上游对 `git status` 输出、进行中操作、每个改动文件的 stat、索引文件 stat 的哈希；`#assertRevision` 重读仓库读模型来比对 | `apps/desktop/src/git-service.ts:730-760、952-955` |
| 引擎线程在主进程里 | `idea-git-ipc.ts` 由 `main.ts` 的接缝加载，`new Worker` 起在 Electron 主进程；worker 的内存算在主进程头上 | `apps/desktop/src/idea-git-ipc.ts`（`engine()`） |
| progress 通道只服务在飞的请求 | `idea-git-ipc.ts` 按请求号登记；worker 发来的消息查不到请求号就丢弃 | `apps/desktop/src/idea-git-ipc.ts`（`started.on("message")`） |
| 本仓库的 submodule 在被跳过的目录下 | submodule 路径是 `omp-patch/vendor/oh-my-pi`，其中一级目录名是 `vendor` | `.gitmodules` |
| 单仓库的实测 | git/git 的克隆 86,610 个提交：首屏 1.28 秒，翻到 5000 行 0.59 秒；一万行以上每翻一页整页重传（两万行 2.1 秒、132 MB） | `doc/idea-git-development-plan.md` M8 |
