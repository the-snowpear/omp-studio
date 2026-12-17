# OMP Studio 项目协作说明

## 项目目标

OMP Studio 是 OMP Runtime / AgentSession 的桌面控制台（Windows、macOS Apple Silicon 与 Linux x64）与配套 Web UI。它通过类型化的 Studio Bridge 暴露运行时能力；不要以 slash 文本、ANSI 输出解析或按键宏模拟控制。

主要结构：

- `apps/desktop/`：Electron 主进程与 Windows / macOS / Linux 桌面壳；平台差异集中在 `apps/desktop/src/platform/`。
- `apps/renderer/`：Vite + React 渲染进程 UI。
- `packages/`：协议、host、客户端、transport、平台和测试工具包。
- `omp-patch/overlay/`：Studio 自有的 Runtime 源码（`packages/coding-agent/src/studio/**` 与 `studio-*` 测试），上游没有这些路径，按普通源码维护。
- `omp-patch/patches/`：接缝补丁，只包含对上游已有文件的改动，按上游子系统分组。
- `omp-patch/vendor/oh-my-pi/`：上游 OMP submodule，overlay 与接缝补丁施加于其工作区。
- `backup/`：历史备份；不应作为实现或测试输入。

Host 诊断日志：`%APPDATA%\omp-studio\logs\host-YYYY-MM-DD.log`；macOS：`~/Library/Application Support/omp-studio/logs/host-YYYY-MM-DD.log`

面向使用者和外部贡献者的入口是 [`README.md`](README.md)、[`docs/`](docs/README.md)、[`CHANGELOG.md`](CHANGELOG.md)、[`CONTRIBUTING.md`](CONTRIBUTING.md)。本文件是协作者的工作约定，不是产品说明书。

## 功能代码索引

改某块产品功能前，打开 [`doc/feature-index.md`](doc/feature-index.md) 按表跳到文件，不要全库盲搜。那是功能 → 文件的地图，不是架构愿景；路径变更只改索引，不要把表格复制进本文件。

| 任务 | 索引章节 |
|---|---|
| 工作台壳 / 预览 / 首页 | 工作台壳 |
| 对话、Composer、审批、Plan | 对话与 Composer |
| 会话创建 / 归档 / telemetry | 会话、归档、Telemetry |
| Agent Hub、Skills、MCP、模型 | Agent Hub、Skills、MCP、模型 |
| Git / 文件树 / 工作区 | Git / GitHub / 工作区文件 |
| 终端、设置、诊断 | 终端、窗口铬、设置、诊断 |
| macOS / Windows / Linux 平台差异 | 平台层 |
| Host 协议 / Runtime 进程 | Host 内核 |
| overlay / 接缝补丁 | Runtime overlay |
| 检查门禁 / 架构约束 | 检查门禁与架构约束 |
| 发布准备 / 发布审查 / 打包 | 检查门禁与架构约束（先读 `docs/release-review.md`） |
| 某条 query/command 落哪 | 命令落点速查 |


## 工作方式

1. 先按上面的表打开 `doc/feature-index.md` 对应节，再读相关 package 的 `package.json`、类型和测试；只改与任务直接相关的文件。
2. 版本历史以 Git 为准：直接改，按任务提交；需要回退用 `git revert` / `git restore`。不再要求任务前复制到 `backup/`。
3. 不提交依赖目录、构建产物、日志、临时截图或 `.bak` 文件。
4. 保留用户已有的未提交改动。不要执行 `git reset --hard`、批量删除或无关重构。

## 防御性代码与测试的尺度

目标是快速、可靠地交付，不是层层设防。

- 输入校验只做一处，就在真正执行操作的那一层：
  - 转发给 Runtime 的操作（workbench、settings、plan、upgrade 等）只在 overlay 的 `*-protocol.ts` / `bridge-protocol.ts` 校验。facade、桌面端、Renderer 不做预检，表单错误等 Runtime 返回后再显示。facade 只拦客户端伪造的私有字段（`rejectPrivateOperationFields`）。
  - Host 自己执行的服务（artifact、annotation 导入、services 定义、GUI 设置、git、workspace-files、system-files）由该服务自己检查。
  - 全机文件浏览器的 `fs.*` 是用户所选绝对文件路径跨 Host 边界的显式入口；`system-files.ts` 校验路径，工作区文件操作仍保留包含性限制。`workspace.openPath` 由工作区服务登记并打开真实目录；本机 `systemFile*` Shell 动作在 Main 端复用系统文件路径解析。
  - 文件越界、路径穿越、NUL、git 参数注入这类安全检查放在执行服务里，不能省。
- 不写结果 / 事件校验器：哪一层都不复查另一层的输出（Runtime 不自查返回值，Host、桌面端、preload 不复查 Runtime 发来的结果和事件），类型用 `as` 断言即可。IPC / transport 只检查信封形状，不深拷贝。
- 不写"拒绝多余字段"的白名单，除非操作会被原样展开交给原生接口或付费接口（judgments、media、benchmarks、`services.start`），或者是 bridge / conversation 的信封。
- `packages/studio-protocol/src/contracts/` 只放类型、kind 列表和纯函数，不放与 overlay 重复的校验器；留下的几个是 Host 侧执行服务唯一的那一处检查，列在 `architecture.test.mjs` 里。
- 新增 query / command 只需改契约类型、facade 分发和实现（Runtime 操作再加一处 overlay 输入校验），不要为它另写边界校验器。
- 测试只测用户能感知的行为和真实出过的 bug；不要为校验器、内部结构、"拒绝畸形输入"写成套测试，也不要为了测试改夹具绕圈。
- 唯一的例外是 `scripts/architecture.test.mjs`：它只锚定已经写进本文的分层决策（依赖方向、electron / react 边界、预览开关唯一、校验只留一处），不限制内部重构。改决策就同一次提交里改表和代码，diff 就是记录。
- 发布前的检查只拦真正会发坏包的问题（签名、架构、产物缺失）。不在发布流程里重跑源码测试或 GUI 验收。

## 国际化与界面语言

新增或修改用户可见文案时，按 [`docs/localization.md`](docs/localization.md) 实现和审查；文件落点仍查 `doc/feature-index.md` 的「界面语言与跨进程同步」。

- Studio 自有界面文案必须同一次变更提供中文和英文，包括菜单、空态、错误与禁用原因、placeholder、tooltip、ARIA、桌面对话框和通知。预览 fixture 与真实路径都要覆盖；缺键回退到另一语言不算翻译完成。
- Renderer 组件从 `useI18n()` 读取当前语言，调用 helper 时显式传入 `resolvedLanguage` 或对应 `zh` 值，不用模块加载时的 `isZh()` / `pickLocale()` 固定文案。
- 派生菜单、搜索目录、memo / effect 和已翻译的缓存必须随语言更新；缓存按语言区分或在切换时失效，旧请求不能重新填回当前语言的缓存。订阅随所属实例释放。
- 只本地化显示文案。用户输入、模型正文、终端与第三方原始输出、路径、ID、命令名、配置键和持久化格式保持原值；图片显示标签可以是 `图N` / `ImgN`，现有复制与序列化标记仍为 `[图N]`，读取兼容两种标记。
- Main 改环境变量不会更新已运行的 Runtime。复用现有语言同步链路，覆盖初次连接、运行中切换和重连；Runtime / SSH 必须在认证与能力协商后同步，旧端未声明能力时不发送新消息。
- 审查受影响界面时，在预览与真实模式下检查中英文，并在同一已挂载页面执行 `zh → en → zh`；切换不应要求重启，也不应清空草稿、改变图片身份或重置用户操作状态。字典键 / 占位符检查与英语初始渲染不能替代切换验收。
- 字典变更运行现有 `i18n.test.ts`；缓存、跨进程同步或状态保持的修复运行对应行为测试。只补真实回归，不为每条文案新建测试，不对用户数据做全局汉字禁令；在 PR 记录验证范围与未验证的平台 / 连接。

## 预览模式与 Mock 数据

Renderer 有全局 **预览模式**（顶栏右上角「预览」开关，三个窗口按钮左侧）。这是显示层开关，不是 Host capability，不进 `client-contract`，不改 Studio Bridge。

写新页面、新面板、新列表，或给现有壳补内容时，**必须同时接好预览 / 真实两套数据**，不要只做其中一边。

### 行为

| 状态 | 读表面（列表、树、telemetry、对话流、目录） | 写表面 |
|---|---|---|
| 预览开 | 用演示 fixture，覆盖真实 snapshot | composer、终端、pause/resume、interaction 仍走真实 API |
| 预览关 | 只用 Host / 桌面真值；没有 read model 则诚实空壳 | 同上 |

互斥：预览开时不要「空了再回退 mock」；预览关时不要偷偷填假数。现有「agents 为空就 `buildPreviewHub()`」这类逻辑已经废止。

### 接入步骤（新页面 / 改页面时照做）

1. 用 `usePreviewMode()`（`apps/renderer/src/preview/PreviewContext.tsx`）读 `preview`；需要按真实页面呈现时再读 `marks`。
2. 演示数据放 `apps/renderer/src/preview/fixtures.ts`，或已有的 `hubPreview.ts` / `skillsPreview.ts` / `capabilitiesPreview.ts`。优先复用当前预览模块里的 fixture，保持场景一致，不依赖已移出仓库的旧原型。
3. 可复用的壳组件放 `apps/renderer/src/preview/surfaces.tsx`；页面里 `preview ? <FixtureUI /> : <真实或诚实空态 />`。
4. 预览面带「演示」标记；`marks === false` 时（`?marks=off` 的「启动预览版」）所有演示标记、演示专用提示和 toast 都不显示，页面按真实产品呈现。fixture HTML 只来自本模块静态字符串，不要 `dangerouslySetInnerHTML` Host / 用户输入。
5. 演示按钮只改本地 UI，不调 Host、不写 reducer、不伪造 `SurfaceCapabilities`。
6. 没有对应 read model 时：预览关 = 禁用壳 + 原因；预览开 = 演示数据。不要把 `capabilities.get` 等现有 query 伪装成另一类库存。

### 不要做

- 不要把 mock 写进 Host / client-contract / transport / reducer。
- 不要在预览关时留下永远显示的演示目录（Skills、能力中心、Token 热图曾经犯过）。
- 不要把底部真实终端换成假 PTY 行；Terminal 两种模式都用本机 Shell。
- 不要嵌伪造 Preview URL / iframe；侧栏 Preview 只画状态/URL/日志壳。
- 不要把演示 PID、绝对路径、token 数字当成 Host 真相。

### 发布隐藏

`apps/renderer/src/preview/mode.ts` 的 `PREVIEW_MODE_SWITCH_ENABLED`。改为 `false` 后开关消失并强制真实数据。不要另造第二套开关。

### 启动入口

| 脚本 | 形态 | 数据 |
|---|---|---|
| `启动预览.cmd` | 开发预览（Vite dev server，HMR） | 真实 Host 数据 |
| `启动生产版.cmd` | 生产预览（改名 exe，复现已安装路径） | 真实 Host 数据 |
| `启动预览版.cmd` | 开发预览 + `OMP_PREVIEW_DATA=1`（`?preview=1&marks=off`） | 演示 fixture，按真实页面呈现 |

## 备份规则

Git 提交就是版本历史和恢复点，日常改动不再做 `backup/` 快照。

`backup/`（gitignored）只保留已有的历史归档，不要编辑其中内容；删除或外迁前须获项目负责人确认。仅在操作无法用 Git 恢复时（例如改写远程 Release 元数据、动用户本机数据）才另存快照。

## 验证

只有一个检查入口：`scripts/check.mjs`。按改动范围选切片，不要每次都跑全量。

本机若存在 `.tools/build-cache/run.cjs`，构建、测试和依赖安装优先经它执行（如 `node .tools/build-cache/run.cjs npm run check -- --fast`），将缓存与临时文件放到项目盘的 `tmp/build-cache/`，避免写入 C 盘。该配置仅限当前 checkout、不入库；其他 checkout 未配置时沿用原命令。

```bash
npm run check                          # 架构约束 + 选择器规则 + 动效规则 + 编译 + 核心包/渲染测试
npm run check -- --fast                # 只做架构约束、选择器规则、动效规则和编译
npm run check -- --only studio-host    # 只编译该包依赖闭包，再跑它的核心测试
npm run check -- --only renderer       # 编译渲染层依赖，再跑核心渲染测试
npm run check -- --all                 # 跑每个包的全部测试文件，不只核心名单
npm run check -- --production          # 追加 Vite 生产包与远端 Host 产物（发布前、CI）
node scripts/check.mjs --list          # 看有哪些组和包
```

组：`arch`、`selects`、`motion`、`types`、`packages`、`renderer`、`production`；`--only` 也接受包名。失败只打末尾 40 行，CI 里会写成错误注解。

编译是增量的（`tsconfig.base.json` 的 `incremental`，缓存落在各包 `dist/.tsbuildinfo`），全量编译按依赖分层并行。改一个包时用 `--only <包>`，别重编 12 个包。

核心回归名单在 `scripts/core-suites.mjs`，`check.mjs`、`test-core.mjs` 和 CI 共用这一份。不要把页面细节、演示 fixture 或性能基准加入默认门禁；新测试应验证实际行为。

### 架构约束（`scripts/architecture.test.mjs`）

检查第一步就跑，改坏了秒级报错，不靠 review 记：

- workspace 包之间的值依赖无环
- 包只能依赖 `ALLOWED_INTERNAL_DEPS` 里声明的方向（例如 `client` 不能反向依赖 `studio-host`）
- 只有 `apps/desktop` 可以依赖、导入 `electron`
- Electron Main 不直接创建业务子进程。桌面独占 Host 由启动线程创建，系统工具使用 `platform/shell-process.ts`，本机 PTY 属于 Host，远程 PTY 由专用 `utilityProcess` 托管。
- 只有 `apps/renderer` 可以依赖 `react` / `react-dom` / `@testing-library/*`
- `apps/renderer` 源码不能直接 import Node 内置模块或 `electron`，必须走 preload
- Renderer 源码不能相对导入 vendor TypeScript。图表和 SVG 通过 Vite 别名加载，类型检查使用独立声明。
- Renderer 设置与 `packages/*/src` 的新增生产文件按功能命名，不按 Runtime 版本命名
- 接缝补丁中，上游生产源码对 `studio/` 的反向导入冻结到文件与模块配对。删除导入时同提交删表。
- `packages/*/src` 不能 import `@omp-studio/testkit`（演示数据留在渲染层 preview）
- `PREVIEW_MODE_SWITCH_ENABLED` 只有 `preview/mode.ts` 一处定义，只有 `preview/` 读它
- `studio-protocol/src/contracts/` 里只有白名单列出的文件可以 `throw`（防止重复校验器长回来）
- 源码里不定义 `validate*Result` / `validate*Event` 这类输出校验器（包括 overlay）

改分层是决策不是失误：同一次提交里改表和代码，diff 就是记录。

### 动效规则（`scripts/check-renderer-motion.mjs`）

Renderer 的动效只有一套：数值在 `styles/tokens.css` 的 Motion 段，模式（配方、页面/标签切换、循环、减弱动效）在 `styles/motion.css`，计时器和 WAAPI 用 `src/motion.ts` 里的同一组数。写新动效先读 `styles/motion.css` 头注，按「什么在动」选模式和 token，不要另写时长、曲线、入场关键帧。检查拦的是：

- 组件 CSS 里的字面时长、裸 `ease*` / `cubic-bezier()`、有时长没曲线、`transition: all`
- 重复、未使用或没有定义的 `@keyframes`
- `styles/motion.css` 之外的 `prefers-reduced-motion`；TS 里绕过 `motionReduced()` 直接查系统偏好
- `motion.ts` 的数值表与 `tokens.css` 不一致

减弱动效只有一处（`motion.css` 末段，`data-perf-tier~="L1"`）：过渡是 `0s`，所以不要只靠 `transitionend` 收尾，先问 `motionReduced()`。

其余命令：

- `npm run build`（完整构建，含生产包）
- `npm test`（按需运行完整工作区测试）
- `npm run test:tooling`（打包、签名、更新脚本改动时运行）
- `npm run preview`（Windows：构建后启动 Electron 预览）

普通 PR / main CI 在 Windows 与 Linux x64 跑 `npm run check -- --production`：架构规则、类型、核心测试和生产包各一次；纯文档改动跳过。完整 Windows / macOS / Linux 与 Runtime 检查通过 CI 的 `full` 手动运行，性能 workflow 也只手动触发。Linux 的 `linux-package` 手动切片负责 AppImage / deb 与 X11 / Wayland 安装验收。发布负责打包和产物校验，不重复跑源码测试或 GUI 验收。

运行时/补丁专项命令见根目录 `package.json`，包括 `runtime:verify-source` 和 `omp:verify:patches`，只在相关改动或升级上游时按需运行。

## 发布准备与发布审查

准备发版、做发布前审查（如编写 `docs/reviews/*-release-review.md`），或改动 `.github/workflows/{release,runtime,remote}*`、`packaging/`、`scripts/{release,pack,audit,build-update,verify-update,runtime-}*` 时，**必须先读取 [`docs/release-review.md`](docs/release-review.md) 与 [`docs/releasing.md`](docs/releasing.md)**，逐项核对历史失败防线后再给结论或推 Tag：

- 升版统一用脚本更新根与全部 workspace 的 `package.json` 及 `@omp-studio/*` 内部依赖后执行 `npm install --package-lock-only`，严禁手改或全文替换 `package-lock.json`；保持 `PREVIEW_MODE_SWITCH_ENABLED = false`。
- 触碰 `omp-patch/` 必须走 `omp:patches:regen`、递增 `studio.N` 并确认 vendor 子模块干净；触碰协议能力或签名/打包脚本必须跑 `npm run test:tooling`，确保能力列表哈希与签名参数在源码阶段对齐。
- 发布前必跑 `npm run check -- --production`（覆盖沙箱 preload 与远端 Host 产物）；跨 Job 下载可执行文件必须保留/恢复 `0755` 权限，不在 `release*.yml` 加回源码单测或 GUI E2E。
- 合入 `main` 触发 `Warm release caches` 时，先等预热完成再推 `v<version>` Tag，避免双倍冷跑抢爆 `macos-15` 槽位；遇到托管 Runner 排队超时或瞬态抖动只在原 Run 执行 `Re-run failed jobs`，不删改已推 Tag。

## 改 OMP Runtime 源码

Runtime 侧分两层，详见 `omp-patch/README.md`：

- **overlay**（`omp-patch/overlay/`）：Studio 自有文件，上游不存在。普通编辑、普通 diff，升级上游时不会冲突。
- **接缝补丁**（`omp-patch/patches/*.patch`）：仅对上游已有文件的改动，按上游子系统分成 4 组。

工作流固定为：

```powershell
npm run omp:overlay:apply    # 把 overlay 铺进 vendor 并套用接缝补丁（幂等）
# 在 omp-patch/vendor/oh-my-pi 里改代码
npm run omp:patches:regen    # 回收 overlay、重写接缝补丁、更新 series.json
```

不要手写或手改 `.patch`，一律用 regen 生成。新接触一个上游文件时，先把它加进 `scripts/omp-seam.mjs` 的分组，否则 regen 会报错而不是悄悄丢掉改动。
