# Fork 接缝清单

本仓库是 [the-snowpear/omp-studio](https://github.com/the-snowpear/omp-studio) 的 fork，需要长期同步上游。约定：

- fork 自有代码一律放在新文件里，按功能命名，与所属功能放在同一目录。
- 上游文件只做插入，不改已有行。每处插入带 `[fork-seam]` 标记，`git grep "fork-seam"` 可以列出全部接缝。
- 新增 fork 功能时，在本文件登记它的接缝和依赖的上游符号。

## 同步上游后

1. 合并上游。冲突只应出现在下列接缝处，保留双方内容即可。
2. 跑受影响范围的检查。类型错误会指出被上游改名的依赖：
   - `node scripts/check.mjs --only desktop`
   - `node scripts/check.mjs --only renderer`
   - `node scripts/check.mjs --only arch`（含 IdeaGit 边界检查 `ci/arch-check.mjs`）
3. 跑 fork 自己的测试。它们不在 `scripts/core-suites.mjs` 的核心名单里：
   - desktop 构建完成后：`node --test apps/desktop/dist/test/git-clone-into.test.js apps/desktop/dist/test/repo-pool-store.test.js apps/desktop/dist/test/repo-pool-ipc.test.js`
   - 在 `apps/renderer` 下：`npx vitest run src/sidebar/cloneIntoProject.test.ts src/sidebar/CloneIntoDialog.test.tsx src/sidebar/ExplorerCloneInto.test.tsx src/sidebar/RepoPicker.test.tsx src/settings/RepoPoolSettingsPane.test.tsx`
   - IdeaGit：desktop 构建完成后 `node --test apps/desktop/dist/test/idea-git-*.test.js`；在 `apps/renderer` 下 `npx vitest run src/ideaGit`
4. 上游实现了同类能力时，删除对应的 fork 文件和接缝，改用上游实现。

### 演练记录（2026-12-11）

在临时克隆里做的，不动工作区。上游比 fork 多 27 个提交（261 个文件）时，按下面的顺序走了一遍：

1. 把 fork 的工作提交到克隆里的一个分支上。fork 自己的新文件直接拷过去就行；改过的上游文件（上表的 12 个）必须走合并，不能拿工作区的版本去盖，否则上游对它们的修改就被冲掉了。
2. `git fetch https://github.com/the-snowpear/omp-studio.git main:upstream-main`，然后 `git merge upstream-main`：**0 个冲突**。接缝文件（`main.ts`、`preload.ts`、`WorkbenchCanvas.tsx`、`dock/*`、词典等）都是自动合并的，`WorkbenchCanvas.tsx` 上游改了很多，接缝那两行原样保留。
3. 合并后先核对便宜的几样：`git grep -c "fork-seam"` 的总数和合并前一样（76）；接缝的锚点还在（`GitWorkbenchPanels`、`registerRepoPoolIpc`、`ompStudioRepoPool`）；上面「依赖的上游符号」里的名字都还在。
4. 装依赖再跑检查。克隆里有两样工作区里现成、克隆里没有的东西：
   - `npm ci`（上游改了依赖时必须重装）。
   - 子模块 `omp-patch/vendor/oh-my-pi`：渲染层的类型检查直接引用它的源码，不在就报 `Cannot find module '@oh-my-pi/pi-tui/html-form/…'`。子模块指针没变时，可以拿目录联接指向工作区的那一份，省一次克隆（它有 842 MB）；指针变了就 `git submodule update --init`，再按 `omp-patch/README.md` 套 overlay。
5. 结果：`node scripts/check.mjs --only arch`、`--only desktop`、`--only renderer` 都通过；`node --test apps/desktop/dist/test/idea-git-*.test.js` 31 个全过；`npx vitest run src/ideaGit` 94 个全过。

### 同步记录（2026-12-14，0.2.17 / 上游 `ba738bf0`）

本次有 9 个文本冲突，全部是上游重构后 fork 接缝需要重新落位：`main.ts`、`SettingsPage.tsx`、`dock/{model,types,windowTint}.ts`、`pageIntents.ts`、`panels/registry.ts`、`AppSidebar.tsx`、`doc/feature-index.md`。处理原则是采用上游结构，再把 fork 的 IdeaGit、仓库池和「克隆到此处」接缝加回去：

- dock 面板：同时保留上游新增的 `request-debug` 和 fork 的 `idea-git`。
- 设置页：上游把面板改为 `lazyPanel`，`RepoPoolSettingsPane` 也改为懒加载。
- `pageIntents.ts`：采用上游的 `CAP_TABS`（含 `extensions`），`SETTINGS_GROUPS` 末尾保留 `"repoPool"`。
- `AppSidebar.tsx`：采用上游签名（新增 `historyTargets`、`updateBadge`），保留仓库池事件监听。
- `doc/feature-index.md`：采用上游重排后的表，补 IdeaGit 与 `cloneInto` / 仓库池两行。
- vendor 子模块指针随上游更新；合并后必须重新执行 `npm run omp:overlay:apply` 与 `npm run omp:verify:patches`。

## Explorer「克隆到此处」

把远程仓库克隆到当前项目选中的目录下（没选中目录 = 项目根），不注册成新项目。

可选 From / To 分支：From 是检出的分支（留空 = 仓库默认分支），对应 `clone --branch`；To 非空时先过 `git check-ref-format --branch`，克隆后 `branch --show-current` 不等于 To 就 `switch -c To`，To 与当前分支同名（含 To === From）时不新建也不切换。设计与取舍见 `dev-docs/clone-into-from-to-branches.md`。

### 接缝

| 文件 | 锚点 | 内容 |
|---|---|---|
| `packages/client-contract/src/git.ts` | `GitOperation` 里 `clone` 成员之后 | `cloneInto` 成员 |
| `packages/client-contract/src/git.ts` | `GitOperationResult` 的 `url` 之后 | `path?: string` |
| `apps/desktop/src/git-service.ts` | `./git-log.js` 的 import 之后 | import `cloneIntoDirectory` |
| `apps/desktop/src/git-service.ts` | `execute()` 里 `workspaceId` 检查之后、`init` 分支之前 | 分发到 `cloneIntoDirectory` 并注入依赖 |
| `apps/renderer/src/i18n/locales/zh.ts` | `github` 段之后、`modelAdaptation` 段之前 | `forkExt` 段 |
| `apps/renderer/src/i18n/locales/en.ts` | 同上 | `forkExt` 段 |
| `apps/renderer/src/sidebar/AppSidebar.tsx` | `./WorkspaceTree` 的 import 之后 | import `ExplorerCloneInto` |
| `apps/renderer/src/sidebar/AppSidebar.tsx` | 工具栏「新建文件夹」和「搜索」之间 | `<ExplorerCloneInto … />` |

### fork 自有文件

| 文件 | 职责 |
|---|---|
| `apps/desktop/src/git-clone-into.ts` | Host 实现：校验、解析目标目录、执行 `git clone` 与 From / To 分支步骤 |
| `apps/desktop/test/git-clone-into.test.ts` | Host 测试 |
| `apps/renderer/src/sidebar/ExplorerCloneInto.tsx` | 工具栏按钮与流程状态 |
| `apps/renderer/src/sidebar/CloneIntoDialog.tsx` | 「克隆到此处」窗口内容（停靠层聚焦浮窗 `clone-into` 的内容，原生标题栏、Esc、焦点循环由停靠层给） |
| `apps/renderer/src/sidebar/cloneInto.css` | 窗口内部样式；内容占满浮窗，仓库多选下拉跟着变宽 |
| `apps/renderer/src/sidebar/cloneIntoProject.ts` | 发命令、等回执、取消 |
| `apps/renderer/src/test/gitClientDouble.ts` | 测试用的 Git 命令客户端替身 |
| `apps/renderer/src/sidebar/{cloneIntoProject,CloneIntoDialog,ExplorerCloneInto}.test.*` | 界面测试 |

### 依赖的上游符号

接缝之外还依赖下面这些。除样式类和词典键外，改名都会被类型检查发现。

- **Host**：`git-service.ts` 通过接缝注入的 `#git`、`assertRemoteUrl`、`assertRef`、`sanitizeDirectoryName`、`normalizeRelativePath`、`registry`；`@omp-studio/studio-host` 的 `relativeWorkspacePath`；`git-process.ts` 的进程选项名。
- **界面**：`AppSidebar.tsx` 里的 `client`、`chrome.selectedProject`、`selectedDirectoryPath`、`newEntryBusy`、`setFileRefreshToken`、`setPreviewFileMessage`；`fileBrowser/fileBrowserLinks.ts` 的 `revealWorkspaceFile`；`hostError.ts` 的 `waitReceipt`、`hostErrorMessage`；`dock/SurfaceContext.tsx` 的 `useSurfaceDocument`；`preview/PreviewContext.tsx` 的 `usePreviewMode`；`workspaces/ExecutionTargets.tsx` 的 `useExecutionTarget`。
- **样式（不会报错，只会掉样式）**：`styles/workbench.css` 里的 `create-project-*`、`create-branch-sub`、`create-branch-hint`。
- **词典**：`forkExt.cloneInto.*`，以及上游已有的 `common.cancel`、`common.close`、`common.demo`。

### 约定

- fork 的文案都放词典的 `forkExt` 段，不要散进上游各段。
- 全局的「克隆 Git 仓库」（应用菜单、首页）仍用上游的 `clone` 操作，语义是选父目录并注册成新项目，与本功能无关。

## 克隆时弹出登录框

上游对所有 git 命令都设 `GCM_INTERACTIVE=never`，远程要认证而本机没有缓存凭据时只能报错。桌面应用启动的 Host 里，`git clone` 改为 `GCM_INTERACTIVE=auto`：凭据管理器可以直接弹登录框。终端提示仍然关闭（`GIT_TERMINAL_PROMPT=0`）。

- 覆盖上游的「克隆 Git 仓库」和 Explorer「克隆到此处」两条克隆路径，其他 git 命令保持非交互。
- 远程 Host、独立 Web Host 没有这个开关，行为不变。
- 用户取消登录框时，仍是上游的「Git authentication is required」提示。
- 上游「克隆 Git 仓库」的总超时是 2 分钟（`NETWORK_TIMEOUT`），登录耗时也算在内；「克隆到此处」是 10 分钟。
- GitLab 用明文 `http://` 时，凭据管理器默认直接拒绝（`Unencrypted HTTP is not recommended for GitLab`），走不到弹窗。要在那台机器上放开该 host：`git config --global credential.http://<host>.allowUnsafeRemotes true`。

### 接缝

| 文件 | 锚点 | 内容 |
|---|---|---|
| `apps/desktop/src/main.ts` | `createSharedDesktopHostFactory` 的启动参数里 `packaged` 之后 | `cloneCredentialPrompt: true` |
| `apps/desktop/src/web/client.ts` | `SharedHostLaunch` 的 `packaged` 之后 | `cloneCredentialPrompt?: boolean` |
| `apps/desktop/src/host-factory.ts` | `ProductionHostOptions` 的 `revealDirectory` 之后 | `cloneCredentialPrompt?: boolean` |
| `apps/desktop/src/host-factory.ts` | `gitProcessRunner` 创建之后 | 打开 runner 的同名开关 |
| `apps/desktop/src/git-process.ts` | `HostProcessRunner` 的 `#listeners` 之后 | `cloneCredentialPrompt = false` 开关 |
| `apps/desktop/src/git-process.ts` | `run()` 的环境变量里 `GCM_INTERACTIVE: "never"` 之后 | `git clone` 时换成 `auto` |

### 依赖的上游符号

- `web/daemon.ts` 的 `startSharedHost` 把启动参数原样展开进 `createProductionHostFactory`。
- `HostProcessRunner.run` 的 `options.command` / `options.args`，以及 `createProductionHostFactory` 里的 `gitProcessRunner`。

## 预览启动器显示主窗口

`scripts/preview.mjs` 原来用 `windowsHide: true` 启动 Electron。Node 的这个选项会让 Windows 把该进程第一次 `ShowWindow` 当成 `SW_HIDE`：应用记录了 `window-show`，窗口却是隐藏的（Electron 43.8.8 和 45.6.2 都复现）。只对桌面进程关掉它，Vite dev server 和构建命令保持原样。

### 接缝

| 文件 | 锚点 | 内容 |
|---|---|---|
| `scripts/preview.mjs` | 启动桌面进程的 `start(electronExecutable, …)` 里 `env` 之前 | `windowsHide: false` |

## 仓库池与批量克隆

「克隆到此处」可以从仓库池多选仓库，最多 3 个并发克隆；仓库池条目先用 `git ls-remote` 探测 SSH，不通回退 HTTP。仓库池文件是 `stateRoot/repos.yaml`，格式即导入 / 导出格式，在设置「仓库池」里管理。设计见 `dev-docs/repo-pool-and-batch-clone.md`。

### 接缝

| 文件 | 锚点 | 内容 |
|---|---|---|
| `apps/desktop/src/preload.ts` | `createPerfProfileApi` 的 import 之后 | import `REPO_POOL_CHANNELS`、`RepoPoolApi` |
| `apps/desktop/src/preload.ts` | `exposeInMainWorld("ompStudioRemote", …)` 之后 | 冻结对象 `ompStudioRepoPool`（固定通道，不暴露通用 invoke） |
| `apps/desktop/src/main.ts` | `registerRemoteIpc` 的 import 之后 | import `RepoPoolStore`、`registerRepoPoolIpc` |
| `apps/desktop/src/main.ts` | `registerRemoteIpc({ … })` 之后 | 注册仓库池 IPC：文件在 `stateRoot/repos.yaml`，注入打开 / 另存为对话框与文件读写 |
| `apps/desktop/src/main.ts` | `remoteIpc.dispose()` 之后 | `repoPoolIpc.dispose()` |
| `apps/renderer/src/vite-env.d.ts` | `ompStudioRemote` 声明之后 | `ompStudioRepoPool` 的类型声明 |
| `packages/client-contract/src/git.ts` | `GitOperationResult` 的 `path` 之后 | `via?: "ssh" \| "http"` |
| `apps/renderer/src/pageIntents.ts` | `SettingsGroupId`、`SETTINGS_GROUPS` | 追加 `"repoPool"`（改已有行） |
| `apps/renderer/src/settings/catalog.ts` | 「工具与终端」之后 | `["repoPool", "branch", "仓库池", "Repository pool"]` |
| `apps/renderer/src/SettingsPage.tsx` | 其他 `lazyPanel` 声明附近（上游已改为懒加载，不再有 `MemoryCredentialPane` 静态 import） | `const RepoPoolSettingsPane = lazyPanel(...)` |
| `apps/renderer/src/SettingsPage.tsx` | `legacyGroupContent`、`groupContent` 两个 switch 末尾 | `case "repoPool"` |
| `apps/renderer/src/SettingsPage.tsx` | 「运行设置保存到」那一行 | 仓库池组不显示该选择器（改已有行） |
| `apps/renderer/src/sidebar/AppSidebar.tsx` | `ExplorerCloneInto` 的 import 之后 | import `REPO_POOL_SETTINGS_EVENT` |
| `apps/renderer/src/sidebar/AppSidebar.tsx` | `AppSidebar` 签名之后 | 监听该窗口事件并 `onRoute("settings")`：文件面板里拿不到导航回调 |
| `apps/renderer/src/i18n/locales/{zh,en}.ts` | `forkExt.cloneInto` 之后 | `forkExt.repoPool` 段；`cloneInto` 段追加选择器与批量文案 |

`cloneInto` 的 `url?`、`repository?`、`skipSsh?` 落在它自己那行 fork 成员上，不新增接缝。依赖：`apps/desktop/package.json` 显式声明 `yaml`，锁文件由 `npm install --package-lock-only` 生成。

### fork 自有文件

| 文件 | 职责 |
|---|---|
| `apps/desktop/src/repo-pool-shared.ts` | 私有桥契约：通道、条目类型、`RepoPoolApi` |
| `apps/desktop/src/repo-pool-store.ts` | 存储：`repos.yaml` 读写、唯一一处校验、按 id 合并导入；文件损坏时先备份 `.bak`，再由导入恢复 |
| `apps/desktop/src/repo-pool-ipc.ts` | IPC 注册；对话框与文件读写由 `main.ts` 注入，模块不依赖 Electron |
| `apps/desktop/test/repo-pool-{store,ipc}.test.ts` | Host 测试 |
| `apps/renderer/src/repoPool/useRepoPoolEntries.ts` | 只读入口：预览读 fixture，真实读桥并在变更后重读 |
| `apps/renderer/src/repoPool/settingsIntent.ts` | 「管理仓库池…」：写设置意图并发窗口事件，由侧栏接缝导航 |
| `apps/renderer/src/preview/repoPoolPreview.ts` | 预览演示数据 |
| `apps/renderer/src/settings/RepoPoolSettingsPane.tsx`、`repoPool.css` | 设置页「仓库池」 |
| `apps/renderer/src/sidebar/RepoPicker.tsx` | 克隆弹窗的仓库选择器（左栏列表、右栏已选） |
| `apps/renderer/src/sidebar/{RepoPicker,CloneIntoDialog,ExplorerCloneInto,cloneIntoProject}.test.*`、`settings/RepoPoolSettingsPane.test.tsx` | 界面测试 |

### 依赖的上游符号

- **Host**：`main.ts` 里的 `desktopPaths().stateRoot`、`isTrustedSender`、`dialog`、`BrowserWindow`；`preload.ts` 的 `subscribeChannel`、`contextBridge`。
- **界面**：`pageIntents.ts` 的 `SettingsGroupId`；`settings/catalog.ts` 的 `SETTINGS_GROUPS`；`SettingsPage.tsx` 的两个内容 switch；`AppSidebar.tsx` 的 `onRoute`；`hostError.ts` 的 `hostErrorMessage`；`preview/PreviewContext.tsx` 的 `usePreviewMode`。
- **样式**：`SettingRow.tsx` 的 `SettingSection`、`workspaces/StatusBits.tsx` 的 `Callout`。
- **词典**：`forkExt.repoPool.*`、`forkExt.cloneInto.*`。

### 约定

- 仓库池数据只走 Main 私有桥，不进 client-contract；克隆时把仓库的名称和地址放进 `cloneInto` 操作。
- 校验只在 `repo-pool-store.ts`，设置页不预检。
- 批量克隆由渲染层调度，每个仓库一个命令、一个 requestId；并发上限是 `ExplorerCloneInto.tsx` 里的常量。
- 改了 preload：发布前跑 `npm run test:tooling` 与 `npm run check -- --production`。

## IdeaGit

复刻 IntelliJ IDEA Git 工具窗口核心功能的停靠面板，面板 id 是 `idea-git`。点标签栏的「+」，在「工作区与版本」里选 IdeaGit，它加到底部面板。边界见 `architecture.md`，决策见 `adrs/`，计划与进度见 `doc/idea-git-development-plan.md`。

读数据走 Main 私有桥：渲染层 → preload → `main.ts` 的引导通道 → `idea-git-ipc.ts` → worker 线程里的引擎。写操作不走这里，用上游的 `git.execute`。多仓库（`adrs/007`、`adrs/008`）之后，写工作区里的其他仓库、读它的仓库读模型时，给 `git.execute` 和 `git.repository.get` 带上 `repositoryPath`。

### 接缝

| 文件 | 锚点 | 内容 |
|---|---|---|
| `apps/renderer/src/dock/types.ts` | `PANEL_IDS` 末尾（改已有行） | `"idea-git"` |
| `apps/renderer/src/dock/model.ts` | `createDefaultLayout` 的 `hidden` 末尾（改已有行） | `"idea-git"` 记为 `bottom-main` 的隐藏面板，默认关闭 |
| `apps/renderer/src/dock/toolGroups.ts` | `workspace` 分组的 `panels`（改已有行） | `"idea-git"`，排在 `git` 之后 |
| `apps/renderer/src/dock/windowTint.ts` | `PANEL_TINTS` 末尾 | `"idea-git": "rose"` |
| `apps/renderer/src/panels/registry.ts` | `WORKBENCH_PANELS` 末尾 | 面板定义：标题、图标、最小高度 |
| `apps/renderer/src/workbench/WorkbenchCanvas.tsx` | `GitWorkbenchPanels` 的 import 之后、挂载之后 | import 和 `<IdeaGitMount>` |
| `apps/renderer/src/i18n/locales/zh.ts`、`en.ts` | `forkExt` 开头 | `forkExt.ideaGit` 段 |
| `apps/renderer/src/vite-env.d.ts` | `ompStudioRepoPool` 声明之后 | `ompStudioIdeaGit` 的类型声明 |
| `apps/desktop/src/preload.ts` | 仓库池的 import 之后、`ompStudioRepoPool` 暴露之后 | import 桥契约；冻结对象 `ompStudioIdeaGit`（固定通道，不暴露通用 invoke）。多仓库后多一个 `onChanged`，只监听桥契约里的 `changed` 通道 |
| `apps/desktop/src/main.ts` | `registerRepoPoolIpc` 调用之后 | 引导通道 `omp-studio:idea-git:request`：信任检查后动态加载 `idea-git-ipc.js` |
| `scripts/check.mjs` | `arch` 静态检查之后 | `idea-git-arch` 一步：运行 `ci/arch-check.mjs` |
| `packages/client-contract/src/git.ts` | `GitExecuteInput` 的 `workspaceId` 之后 | 可选的 `repositoryPath`（只插入）。注释不写 IdeaGit 字样 |
| `packages/client-contract/src/operations.ts` | `git.repository.get` 的输入（改已有行） | 同一个可选字段 |
| `packages/host-client-api/src/facade/workspace.ts` | `case "git.repository.get"` 的类型断言（改已有行） | 断言里带上这个字段。`services.ts` 的签名不用动 |
| `apps/desktop/src/git-service.ts` | `execute()` 取身份处、`#executeQueued` 的 11 处读写、`repository()` / `#status` / `#readRepository` / `#assertRevision`（改已有行）；新增 `#repositoryIdentity`、`#assertRepositoryPath`（插入） | 带仓库目录的操作走另一个身份解析：不进 `#identity` 的缓存，不挂上游的磁盘监视。路径必须在工作区根目录内，或者是「公共目录在根目录内的仓库」登记的链接 worktree |

`main.ts` 接缝里的通道名字面量必须和 `idea-git-shared.ts` 的 `IDEA_GIT_CHANNELS.request` 一致。

### fork 自有文件

| 文件 | 职责 |
|---|---|
| `apps/desktop/src/idea-git-shared.ts` | 桥契约：通道名、请求与响应类型。preload 只 import 这个文件 |
| `apps/desktop/src/idea-git-process.ts` | 唯一执行 git 的地方：只读子命令白名单、固定参数 |
| `apps/desktop/src/idea-git-refs.ts` | 引擎：HEAD、分支、标签、远程 |
| `apps/desktop/src/idea-git-log.ts`、`idea-git-graph.ts`、`idea-git-filter.ts` | 引擎：提交日志、四类过滤器的求值、提交图的排版 |
| `apps/desktop/src/idea-git-index.ts` | 引擎：磁盘索引，位置 `stateRoot/idea-git/` |
| `apps/desktop/src/idea-git-details.ts` | 引擎：提交详情和 Diff。差异从仓库顶层跑，路径相对顶层 |
| `apps/desktop/src/idea-git-blame.ts` | 引擎：逐行归属。从仓库顶层跑，路径相对顶层 |
| `apps/desktop/src/idea-git-toplevel.ts` | 引擎：一个目录所在仓库的顶层目录，按目录记住最近问过的几个。工作区根目录是仓库的子目录时，取差异、取归属靠它找对地方 |
| `apps/desktop/src/idea-git-repositories.ts` | 引擎：发现工作区里的仓库和 worktree（根目录自己不是仓库的根、却在某个仓库里面时让 git 往上找），按公共目录合并成日志单元，标出哪些 worktree 能写。IdeaGit 里唯一读目录的文件 |
| `apps/desktop/src/idea-git-watch.ts` | 引擎：每个日志单元一套磁盘监视，防抖后通知。IdeaGit 里唯一做磁盘监视的文件，句柄一律 `unref()` |
| `apps/desktop/src/idea-git-log-view.ts` | 引擎：合并时间线（各单元的历史拼起来排一次），按窗口出行。日志只有这一种看法，不分段 |
| `apps/desktop/test/idea-git-repository-path.test.ts` | 上游接缝的测试：哪些仓库目录能写、不能写；带仓库目录的破坏性操作用该仓库的版本号 |
| `apps/desktop/src/idea-git-worker.ts` | worker 入口 |
| `apps/desktop/src/idea-git-ipc.ts` | Main 侧私有 IPC：输入校验、启动 worker、转发。不依赖 Electron |
| `apps/desktop/test/idea-git-*.test.ts` | Host 测试 |
| `apps/renderer/src/ideaGit/IdeaGitMount.tsx` | 面板内容注册，内容懒加载 |
| `apps/renderer/src/ideaGit/IdeaGitPanel.tsx`、`ideaGit.css` | 面板外壳：过滤栏（行尾是「刷新」，演示标记也在那里）、进行中的提示、三栏和它们之间的拖动手柄。没有头一行，也没有标题行；右栏一直显示，不提供收起 |
| `apps/renderer/src/ideaGit/SplitHandle.tsx`、`layout.ts` | 两栏之间的拖动手柄：拖动、方向键、Enter 或双击回默认；上下排时同一根手柄改的是高度。各栏拖过之后的大小、差异对话框用并排还是统一查看器都记在本机（`omp.ideaGit.layout`） |
| `apps/renderer/src/ideaGit/useIdeaGitRepositories.ts`、`units.ts` | 发现：预览读演示数据，真实经桥找出日志单元；上游的仓库变化通知、手动刷新、面板可见时重做发现（面板自己的写操作做完时上游也会通知，面板不再自己重扫一遍），`changed` 通道只重读变了的单元的引用、并通知面板重读未提交的更改；发现之后让引擎盯住这些单元。`units.ts` 给当前仓库和显示用的名字 |
| `apps/renderer/src/ideaGit/useIdeaGitWorkTrees.ts` | 各个仓库的上游读模型（`git.repository.get` 带 `repositoryPath`），给未提交的更改和写操作的对话框用 |
| `apps/renderer/src/ideaGit/branches/{BranchesPane.tsx,branchTree.ts}` | 分支树；顶上按关键词筛选（匹配完整引用名，保留通向匹配项的目录）；右键一行给出针对它的操作（本地分支可以推送到它的上游所在的远程），双击一行让提交日志只看它能到达的提交，并把这一行标出来。右键分组的标题给出不针对某个具体引用的操作（本地分支：新建分支、贮藏三项；远程分支：抓取、拉取、添加远程；标签：新建标签），右键某个远程那一行给出只对它的抓取、改地址、删除；一个远程都没有时「远程分支」这一组也留着 |
| `apps/renderer/src/ideaGit/log/*` | 提交日志：按窗口累加（`useIdeaGitLog.ts`，合并时间线一个窗口），摊成提交行（`logRows.ts`），虚拟列表和提交图 |
| `apps/renderer/src/ideaGit/details/*` | 提交说明、变更文件树；点文件在停靠层的聚焦浮窗（`idea-git-diff` 面板）里看 Diff，提交说明和变更文件之间能拖动；没有选中提交时放未提交的更改，一个单元里能写的不止一个 worktree 时在上面换操作目标。`DiffDialog.tsx` 的工具栏照 IDEA 的 Repository Diff：上一个、下一个差异，比较上一个、下一个文件，并排、统一两种查看器；窗口本身用原生标题栏、拖动、缩放、Esc 和焦点循环。版面沿用 Changes 面板的 `.ch-toolbar`、`.ch-detail-head`、`.dl` 行和词级 `mark`；`DiffView.tsx` 画两种视图，`diffModel.ts` 把统一差异整理成一处处的差异和并排的行，`wordDiff.ts` 按词比出改动过的字。变更文件树按 IDEA 的紧凑目录树合并单链目录；日志表头每列可拖宽，宽度记在 `omp.ideaGit.layout` 的 `columns` 里 |
| `apps/renderer/src/ideaGit/blame/BlameView.tsx` | 逐行归属视图。入口：未提交的更改每一行的「归属」 |
| `apps/renderer/src/ideaGit/filters/*` | 过滤栏和过滤状态。仓库过滤的弹层最上面是「全选」，跟着各个仓库的复选框走（全勾、全不勾、勾了一部分是不定）；按住 Ctrl 单击一个仓库只留它一个。一个都不勾时三栏都写「没有勾选仓库」 |
| `apps/renderer/src/ideaGit/actions/*` | 写操作：操作定义（`operations.ts`）、对话框（可能落在几个仓库上时先选仓库；一个单元里能写的不止一个 worktree 时选操作目标）、流程（`useGitAction.ts`，逐个仓库执行、逐个汇报）。`gitExecute.ts` 是唯一调用上游写入口的文件。入口在具体的分支、标签、提交上，也在左栏分组的标题和某个远程那一行的右键菜单里 |
| `apps/renderer/src/ideaGit/changes/*` | 未提交的更改：暂存、取消暂存、丢弃、提交（可 amend） |
| `apps/renderer/src/ideaGit/testing/{gitClientFixture,ideaGitBridge,ideaGitUnits}.ts` | 测试用的上游客户端替身、桥替身和日志单元，只有测试在用 |
| `apps/renderer/src/ideaGit/**/*.test.ts(x)` | 界面测试 |
| `apps/renderer/src/preview/ideaGitPreview.ts` | 预览演示数据 |
| `architecture.md`、`constraints.md`、`adrs/`、`doc/idea-git-development-plan.md` | 冻结的边界、约束、决策和计划 |

### 依赖的上游符号

除样式类和词典键外，改名都会被类型检查发现。

- **Host**：`git-process.ts` 的 `HostProcessRunner`、`HostProcessError`，只在 `idea-git-process.ts` 里用。
- **界面**：`dock/PanelRegistration.tsx` 的 `PanelRegistration`；`dock/DockContext.tsx` 的 `useDockEngine`；`DeferredPanel.tsx` 的 `lazyPanel`；`preview/PreviewContext.tsx` 的 `usePreviewMode`；`hostError.ts` 的 `hostErrorMessage`、`waitReceipt`；`workbench/types.ts` 的 `ClientStateSource`；`fileBrowser/FileBrowserChrome.tsx` 的 `Popover`、`MenuEntries`、`MenuEntry`；`AppSelect.tsx` 的 `AppSelect`；`dock/SurfaceContext.tsx` 的 `useSurfaceDocument`；`conversation/ChangesPanel.tsx` 的 `FileStat`、`ChangeDelta`、`DiffDisplayMode`；`conversation/toolMeta.ts` 的 `splitDisplayPath`；`explorer-types.ts` 的 `fileTypeOf`、`iconNameFor`、`isSensitive`；`WorkbenchCanvas.tsx` 里的 `client`、`activeWorkspace`；`client-contract` 的 `WorkspaceRecord.root`、`GitOperation`、`GitOperationResult`、`GitRepositoryReadModel`、`git.repository.get` 查询、`git.repository.changed` 事件、`client.subscribe`。
- **上游接缝（多仓库）**：`GitExecuteInput.repositoryPath`、`git.repository.get` 输入的 `repositoryPath`；`git-service.ts` 里 `#executeQueued` 对 `#readRepository` / `#assertRevision` 的调用方式。上游改这几处时接缝会冲突，合并后跑 `node --test apps/desktop/dist/test/idea-git-repository-path.test.js`。
- **样式（不会报错，只会掉样式）**：`styles/` 里的 `btn`、`input`、`select`、`modal-backdrop`、`create-project-*`、`create-branch-*`、`icon-btn`、`spinner`；`dock/dock.css` 的 `.dock-panel-content` 和它的 `data-panel`、`data-dock-region`、`data-dock-auto-height` 属性（IdeaGit 靠它们在侧栏里占满高度，见 `ideaGit.css`）；词典键 `common.cancel`、`common.close`、`common.demo`。
- **检查**：`scripts/check.mjs` 的 `staticChecks`、`plan.arch`。

### 约定

- 改了 `ci/arch-check.mjs` 或 `architecture.md` 里的名单后，跑 `node ci/arch-check.mjs --self-test`。要放开某条规则，先改 `architecture.md` 和 `adrs/`，再改检查。
- 带仓库目录的写操作：界面每次都显式带 `repositoryPath`（`ci/arch-check.mjs` 第 10 条）；嵌套仓库的读模型不走上游的共享缓存。
- 引擎只在面板第一次请求时启动，不要改成启动期注册。
- 改了 `preload.ts`：跑 `node --test scripts/preload-bundle.test.mjs` 会重新生成 `apps/desktop/dist/preload.cjs`；发布前跑 `npm run test:tooling` 与 `npm run check -- --production`。

### 磁盘索引（缓存）

IdeaGit 给每个用过的仓库建一份索引（`apps/desktop/src/idea-git-index.ts`），用来快速回答过滤器和分页。一个日志单元一个 JSON 文件，文件名是仓库公共目录的哈希（同一个仓库的几个 worktree 共用一份）；里面是每个提交的说明、作者、时间。不含源码，也不含凭据。多仓库之前按「公共目录 + 工作树」取名，那些旧文件不会再被读到；早先的版本还给路径过滤器存过一份结果，读到时忽略，下一次写入就没有了。

| 系统 | 位置 |
|---|---|
| Windows | `%APPDATA%\omp-studio\idea-git\` |
| macOS | `~/Library/Application Support/omp-studio/idea-git/` |
| Linux | `$XDG_CONFIG_HOME/omp-studio/idea-git/`，没设这个变量时是 `~/.config/omp-studio/idea-git/` |

- 读取：首屏不读它（大仓库的索引有十几 MB，读一遍比问 git 要几十行说明还慢）。第一次按说明、作者、时间过滤时才读，之后留在内存里。
- 失效：HEAD 或引用变了，就删掉已经不在历史里的提交。文件读不出来或写坏了当空的，下一次写入覆盖它。删掉仓库不会自动删它的索引。
- 清理：关掉 OMP Studio，删掉整个 `idea-git` 目录。下次打开面板自动重建，提交多的仓库第一次会慢一些。
- 位置来自 `platform/desktop-paths.ts` 的 `desktopPaths().stateRoot`，由 `main.ts` 的接缝交给 `idea-git-ipc.ts`。
