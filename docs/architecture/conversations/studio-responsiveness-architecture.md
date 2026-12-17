# OMP Studio 桌面卡死与首发体验架构设计

> **阅读提示**　桌面 Host 隔离、流控、投递与重连已落地，见[响应验收记录](studio-responsiveness-results.md)和[现行数据流](README.md#submission)。

**联合评审稿 v1.2.1（架构评审通过 · 实施基线）· 2026-12-15 · Windows 优先，兼顾 macOS、Linux、Web、SSH 和 WSL**

基于原稿《OMP Studio 卡死根因与架构升级》、本轮产品讨论、v1.1/v1.2 联合复审意见及源码核验。实验基线为 OMP Studio 0.2.18 提交 `7e89a908`，设计接口对齐当前仓库基线 `c2a499b7`。v1.2.1 作为架构方向通过后的正式实施基线，补充了“已发往 Host 待受理回执”中间态、失败消息原样重试与修改重发的提交 ID 规则，以及重连核对仅按受影响会话/队列限流的边界。与对话内容解析架构（[`conversation-content-architecture.md`](conversation-content-architecture.md)）在独立 Worktree 并行施工时的跨线接口与合流顺序见 [`architecture-integration-plan.md`](architecture-integration-plan.md)。本文描述拟议设计，实验结果单列，未改变发布行为。

## 1. 建议决策

**建议重构桌面端的进程边界、受管启动执行层与消息交付链路。保留现有工作台、协议框架、Runtime 业务逻辑与大部分 Host 服务。** 严格按依赖顺序推进：先隔离窗口与读路径，再建不阻塞的 Host 控制面与启动执行层，最后在此基础上交付可取消、幂等且可恢复的首发体验。

| 阶段 | 推荐方案 | 理由 |
| --- | --- | --- |
| 阶段 A（立即做） | 将桌面 Host 迁出 Electron Main（桌面独占优先试验 `utilityProcess` + 现有命名管道/UDS，默认不监听 8560，并存 Web 共享守护进程）；建立 Main 零业务进程创建纪律；首页移除无效 `home.get`，用量读取彻底解耦 `omp stats --summary`，评测浏览不启动运行环境且准备改走独立受信任上下文 | 先以最小改动隔离秒级原生 `spawn` 停顿并消除浏览期隐式冷启；进程载体选择与 MessagePort 直连解耦。 |
| 阶段 B（依赖 A） | 将耗时进程创建移出 Host 控制循环与 `RuntimePoolCoordinator` 排他锁（对照试验 `worker_threads` 串行启动器与独立启动进程）；隔离控制面与大流量通道；补齐准备期可协商取消、进程回收与 Windows 原生 Job Object / 全平台看门狗样机验证 | 取消裁决、审批和停止必须先有不被阻塞的 Host 控制通道，否则首发期的“可取消”在启动挂起时无法兑现。 |
| 阶段 C（依赖 B） | 新建草稿立即可编辑、首发立即显示正常用户气泡；经分层能力协商落地 `turn.submit` v3 `clientSubmissionId` 落盘关联、去重与双故障窗恢复；`ComposerDraftBook` 按提交 ID 保护未决消息与图片；实现逻辑会话级崩溃重连与状态重建 | 交付可靠性建立在可响应的控制面之上，覆盖建会话后与写消息后的两类崩溃窗口，杜绝丢稿、错发与重复执行。 |
| 阶段 D（按证据选做） | MessagePort 直连、目录扫描 Worker 化 / SQLite 持久索引、分发形态与代码签名调优、热备、热图与动效优化 | 每项以实测基准决定是否立项，允许与其他架构提案独立组合。 |

**产品验收的核心问题**是用户发送后能否马上打下一条、点首页、打开别的会话、切走再回来，以及准备慢、主动取消或断线崩溃时能否不丢内容、不错发、不重复执行。后台任务可以持续数秒，界面要一直能操作。

## 2. 已确认的产品行为

| 场景 | 用户应看到的结果 | 后台约束 |
| --- | --- | --- |
| 从任意对话点新建 | 保留工作台和输入框，立即聚焦。可以打字、粘贴图片、切换页面。模型与用量随后补齐。 | 新草稿有独立身份，打开空白页不启动会话 Runtime。旧会话继续运行，迟到结果不能改写新草稿。 |
| 首次发送 | 点击后立即显示与普通用户消息一致的气泡，清空这次发送的输入，保留焦点。准备较慢时在气泡旁显示轻量进度与取消入口。 | 冻结发送时的项目、草稿、模型选择、附件、权限与工作树意图。未决消息与图片先受草稿库保护再投递。 |
| 准备期点击取消 | ≤100 ms 内进入“正在取消”态并禁止重复提交，同时可输入下一条；待 Host 确认未派发后才退回草稿或提供可恢复项。 | 仅尚未向 Host 发出传输的纯本地项可直接撤销；**已发往 Host 但未收回执的在途项**不得仅凭本地标志撤销，须进入取消与 Host 队列互斥裁决，已派发转走停止生成。 |
| 首发前明确失败 | 就地说明失败原因。输入框为空时把完整消息退回，移除对应待发气泡。已有新草稿时保留新草稿，在上方提供可恢复的失败消息。 | 保留富文本、图片、引用和发送预设。恢复与重试互斥，不能既退回又在后台续发。 |
| 发送后切到首页或另一会话 | 原项目继续发送。失败只在原对话提示，返回后可以恢复，不跳页、不抢焦点。 | 任务由 Host 持有。切页卸载视图只解除视图订阅，不得暂停队列。 |
| 打开首页 | 导航和常用操作立即可点，最近项目和活动先显示已有数据。用量卡可以稍后更新。 | 无快照时显示诚实空态。不得因统计、模型、历史某一项超时而阻塞整页，桌面首页不发起无效 `home.get`。 |
| 打开评测页 | 立刻可浏览历史和编辑表单。点击“生成计划”后才核验并准备运行环境。失败保留表单。 | 核验只影响当前操作。生成计划和开始付费执行分开，浏览和重进均不启动评测 Worker，准备评测不得附带拉起普通对话进程。 |
| 新建或首发时切走再切回 | 恢复原页面、已输入内容、焦点和滚动位置。用户已主动选中其他控件时尊重最新选择。 | 不依赖后台定时器、过渡动画结束或一轮全量刷新才能恢复交互。 |

**失败、恢复与安全边界**：
- **送达状态三分**：发送前明确失败（或取消获 Host 确认）才退回草稿；消息已写入会话而模型回复失败，则保留用户消息并提供重试回复；断线、回执不明或旧端无法精确关联时进入“正在核对发送结果”，保留恢复副本并严禁自动重发，无法核对时提供明确人工处置入口。
- **附件与秘密保护**：待发、核对中与待恢复消息的记录及图片在 `ComposerDraftBook` 中受显式保护，仅在权威确认、成功交回草稿或用户明确丢弃后才解除保护；容量不足或附件写盘失败时保留内存原稿并诚实提示，不得静默删图、仅发文字或承诺可跨刷新恢复。临时秘密仍不落盘，但持久化不含秘密值的缺失提示，防止跨刷新恢复时漏掉必填秘密。

## 3. 证据与根因修订

### 3.1 本轮新增的关键证据

Windows 11，Electron 43.8.8（Chromium 150.0.7871.250），Node 24.22.1，受管 Runtime 19.5.0-studio.23（本机实测 `omp.exe` 为 346,416,640 字节，约 330.37 MiB）。使用独立配置、生产 Renderer、开发桌面壳、合成归档和本机模拟模型服务。主组为 238 个热会话文件、74 个冷归档，另有 6 会话小样本。未使用真实对话或付费模型。以下是单次事件观测，不作为总体 P95 或固定启动耗时。

| 观测 | 结果 | 对设计的影响 |
| --- | --- | --- |
| 小样本启动，Main CPU 剖析 | 进程探测、会话启动、统计同步分别在原生 `spawn` 调用区间停留约 5.58、6.81、7.00 秒 | 即使历史很少也会发生。优先隔离进程创建。 |
| 进程内 Host，首发 | 按 Enter 后约 220 ms 出现待发气泡 DOM，随后会话进程的原生 `spawn` 调用持续 11.32 秒，Main 定时器出现约 11.33 秒间隔 | 已经存在乐观气泡。气泡出现后窗口仍可能失去响应。 |
| 进程内 Host，再次新建 | 输入框约 28 ms 获焦，约 241 ms 后发起 `usage.get`，统计子进程原生 `spawn` 调用持续 10.82 秒，Main 同期出现约 10.82 秒间隔 | 能先看到草稿再卡住。只优化首帧或解除局部 inert 无法覆盖这条路径。 |
| 独立 Host，首发 | 原生 `spawn` 调用仍花了 5.61 秒。期间向测试主窗口发出 74 次无操作消息探测，零超时，最长约 1.97 ms。同期一条历史查询仍等了约 5.29 秒。 | 隔离窗口有明确价值，同时必须先解决 Host 控制循环阻塞。 |
| 独立 Host，统计刷新期间 | 用量读取约 7.40 秒，随后仍可依次导航至首页、评测和工作台。该轮工作台操作区间共 731 次外部窗口探测，零超时。 | 慢数据与可交互界面可以并存。 |

程序使用异步 `spawn`、`execFile`，但从发起调用到拿到子进程句柄之间，Node 仍会在调用线程进入原生创建流程：[Node JS 入口](https://github.com/nodejs/node/blob/v24.22.1/lib/internal/child_process.js#L412) → [Node 进程绑定](https://github.com/nodejs/node/blob/v24.22.1/src/process_wrap.cc#L303) → [libuv Windows 实现](https://github.com/nodejs/node/blob/v24.22.1/deps/uv/src/win/process.c#L1002)。子进程后续执行与 Bridge 握手是另外两段时间。把调用放进 Promise、计时器或不等待结果都无法保证这一段让出 Main。

**窗口外部对照。** 同一台机器在用量刷新间隔到期后，从归档对话进入新草稿。进程内与独立 Host 两次原生 `spawn` 分别持续 7.401 秒和 7.398 秒。在各自创建区间内，前者 39 次探测全部超时（39/39），后者 98 次全部返回（0/98），最慢约 1.8 ms（每次返回后约隔 75 ms 再探测，因此次数不同）。进程内这一轮的 Runtime 初始探测失败，独立 Host 为预启动 `standalone`（尚未实测 `utilityProcess`），不能据此推算普遍提速倍数。两轮均未观察到页面可见性改变。不同运行中另有首页快照不可用、布局观察器和关窗期间警告，未作为完整发布验收。

**证据边界与待核验假设。** 实验证实的是原生 `spawn` 调用区间停顿，未单独拆出 `CreateProcessW` 内核耗时。外部探测使用 [WM_NULL](https://learn.microsoft.com/en-us/windows/win32/winmsg/wm-null) 与 100 ms 超时，反映窗口消息泵处理能力，不等同于真实鼠标到像素延迟；也尚未用安装实例重放真实 Alt+Tab。约 330.37 MiB 单文件可执行体触发 Windows Defender 实时防护或 SmartScreen 校验仅列为**待核验候选原因**，后续需借助 [Microsoft Defender 性能分析器](https://learn.microsoft.com/en-us/defender-endpoint/tune-performance-defender-antivirus) 与系统追踪确认。另实测本轮首发中 11 次 `icacls` 同步创建区间最长约 19 ms，尚未证明其主导秒级停顿。

### 3.2 对原稿的修正与源码核验补齐

- 原 `coldReadyMed` 包含动画和定位（见 `docs/session-switch-performance.md` 与 `scripts/native-session-perf.mjs`），不能将约 529 ms 全算作后端阻塞，冷切与暖切口径应分开。
- Windows 上普通失焦不保证触发 `visibilitychange`，存在多个监听器不能证明同一次回切发起 12 个请求。先验证焦点与消息泵，再处理可见性刷新。[Electron 可见性规则](https://www.electronjs.org/docs/latest/api/browser-window#page-visibility)
- **首页与评测**：`HomePage.tsx` 未直接读取 `home` prop，但 `shellModelLoader.ts` 的 `load()` 在无快照时报错并可能重试一次（`page()` 路径仅告警），清理桌面 `home.get` 时需同步覆盖 `workbench/shellState.ts` 的 `model.home?.snapshot` 兜底路径。评测页挂载即查 `evaluations.context`，当前经 `evaluation-workspace.ts` 调用 `ensureRuntime()` 进入 `RuntimePoolCoordinator.runExclusive()`（可能先拉起普通对话进程），再由 `openEvaluation()` 拉起评测进程；但 `openEvaluation()` 依赖已初始化的 `launchContext`，须补独立的“只准备受信任启动上下文”路径而不能仅删 `ensure`。
- **现有独立 Host 与连接模型缺口**：`web/client.ts` 在 Windows 通过异步 `execFile("powershell.exe", ...)` + WMI 拉起 `ELECTRON_RUN_AS_NODE=1`（创建阶段仍可同步占用 Main 且易触安全审查），且优先连接已有 Host；`web/daemon.ts` 无条件监听 `127.0.0.1:8560`；`deferred-transport.ts` 为一次性 `bind()`，且 `ipc.ts` 的 Context 表、订阅、`web/daemon.ts` 上传槽与 `HostControl` 版本均绑定具体连接，断连后不能仅靠重绑根 transport 恢复；更新路径虽已有 `shutdown` 等待断管及忙碌拒绝，但需确保退出与文件释放可验证，并在共享任务忙碌时延后更新。
- **通道、草稿预算与缓存事实**：单条本地 `RemotePeer`（`remote/wire.ts`）有 64 在途请求与 32 MiB 写缓冲上限，超限会拒绝或断管；`ComposerDraftBook` 默认预算为 200 条记录 / 128 MiB 图片，写入对图片用 `Promise.allSettled`，且 `evictOverBudget` 实测会淘汰未加保护键的带图 `pending-prompt`；`session-catalog.ts` 缓存上限为 8,192，当前 312 个样本文件未证明其主导卡死，统一归入阶段 D 按实测评估。

## 4. 推荐架构

```mermaid
flowchart TB
  UI["Renderer · 常驻工作台、受保护草稿本、待发气泡、局部快照"]
  M["Electron Main · 窗口、原生壳、可信 IPC、逻辑会话重连监督（零业务 spawn）"]
  H["独立 Host（桌面独占 utilityProcess / Web 共享守护进程）· 授权、控制权、发件箱与调度"]
  R["只读服务 · 共享快照、增量刷新"]
  L["受管进程执行层 · 串行 Worker 或独立启动进程 + 进程树约束"]
  W["会话与评测 Runtime"]
  S["低优先级统计同步 / 环境探测"]
  D["原生 JSONL、归档与 stats.db"]
  X["Web / SSH / WSL · 保留原接入边界"]
  UI <-->|类型化 IPC| M
  M <-->|控制面与数据面隔离的本地管道 / UDS| H
  X <-->|既有协议| H
  H <--> R
  H <--> L
  L --> W
  L --> S
  H <-->|认证后的 Studio Bridge| W
  R --> D
  W --> D
  S --> D
```

### 4.1 桌面与 Host 的生命周期（阶段 A 核心）

1. **分离桌面独占与 Web 共享形态，审慎评估 `utilityProcess`。** 桌面独占默认**不监听 `127.0.0.1:8560`**，优先试验 [Electron `utilityProcess.fork()`](https://www.electronjs.org/docs/latest/api/utility-process) 并沿用现有命名管道或 Unix socket，把「进程载体」与「MessagePort 直连」解耦。需实测校验其边界：Chromium `ChildProcessLauncherHelper` 确在后台任务中启动子进程，但 Main 仍有启动前后同步开销（不可宣称零阻塞）；且 Electron 43.8.8 的 `NodeService` 使用 `kNoSandbox`，Chromium Windows 委托不会自动保证普通 `NodeService` 及所有后代受 Job Object 进程树回收，进程退出与后代清理仍须显式实现与验证。仅在启用 Web/LAN 时使用脱离桌面保活的共享守护进程；补充运行中首次开启 Web/LAN（含活跃任务在跑时）的所有权切换、已有配对和 CLI 接入规则，以及应对 `web/client.ts`「优先复用已有 Host」的平滑迁移策略。
2. **明确所有权、有序退出与更新交接。** 桌面独占 Host 随最后一个窗口/托盘退出有序停机，补齐 `confirmClose` 与 `inputPreferences` 转发；共享实例在有活跃任务或终端时应延后更新，不得强行切换或中断。正常退出、更新排空和主动切换期间，监督器**禁止自动拉起**新 Host。三端更新路径（Windows NSIS `custom.nsh`、macOS 原子交换、Linux deb/AppImage）须在替换前验证旧独占 Host 与子进程已退出、安装器可替换且失败可回滚（不对所有第三方安全软件造成的文件锁作绝对零锁承诺）。
3. **逻辑会话级崩溃恢复流程（阶段 C 闭环，阶段 A 预留可重绑边界）。** 明确区分**断管**与**进程死亡**，恢复按五步顺序执行：
   1. 断管即停止新写入、保留草稿与未决态；核验原 Host 身份、版本及存活状态，**仅当旧实例确认退出且重新取得排他 `AuthorityLock`** 时才创建新写入者。
   2. 新连接先完成认证与能力协商，再恢复 `desktop.attach`（含当前 `HEAD` 的初始启动进度与 `startup.changed` 订阅）、控制权状态（**禁止自动抢占 Web 控制权**）、语言及凭据。
   3. 按窗口归属、目标、工作区、会话等**逻辑身份**重新打开视图并重建子 Context，映射新 Context ID（作废旧 Context 与旧上传槽），重订阅并拉取基线；以代次与事件序号丢弃旧订阅迟到事件。Host 重建或 `authorityEpoch` 变更时同步通知前端释放旧不透明内容引用（如对话大块全文展开走 `relocate` 重定位续读，不跨源复用令牌）。**仅对存在未决投递的受影响会话或队列暂停写入直至核对完成，不阻塞其他正常会话读写**，避免单个旧会话长期无法确认拖住整个应用。
   4. 控制面与大流量面若拆双物理通道，须共享已授权的逻辑身份与代次；若保留单管道，除保留控制请求槽外，还须保留**字节预算、单帧/分块上限与写前限流**，将大体积内容读取（如 `session.transcript.readPage` 与内容线新增的 `session.transcript.readBlock`）归入大流量限流面，避免已写入管道的大帧阻塞后续取消或审批。
   5. 明确区分 **离开视图（切页继续后台任务）**、**连接中断（保留 `disconnect()` 在 Web 最后一个根连接断开等路径的暂停语义，不直接删掉）**、**写控制权丢失** 与 **用户主动取消**；重连恢复时须复核当前授权，冻结的旧发送偏好不得覆盖后来收紧的审批策略。
4. **Main 进程零业务子进程创建纪律。** Main 保留窗口、焦点、托盘、对话框、系统授权、凭据加解密与协议流代理，不再直接发起业务子进程创建（将 `utilityProcess` 自身受控启动列为显式例外，逐步纳入 `architecture.test.mjs` 白名单守护）：`windows-process-memory.ts`（PowerShell CIM）改由独立原生内存采样或下沉 Host；`terminal-pty` 向 Host `SharedTerminals` / 独立 PTY 宿主收敛；`office-process`、`remote/deploy`、`tmux`、`local-vault` 移出 Main 同步路径。若未来计划关闭 [Electron `RunAsNode` Fuse](https://www.electronjs.org/docs/latest/tutorial/fuses#runasnode)，须先一并迁移 `web/client.ts`、`mac-app-installer.ts`、`linux-deb-installer.ts`、`platform/login-env.ts` 与 `platform/windows-volumes.ts` 对 `ELECTRON_RUN_AS_NODE` 的依赖。

### 4.2 Host 内部的进程管理与控制循环隔离（阶段 B 核心）

将会话 Worker、评测 Worker、Runtime 探测与后台统计同步统一收口到受管执行层。禁止把任意命令行或可执行路径暴露给 Renderer，执行侧沿用受信任 Runtime 解析、签名摘要校验、工作区校验和进程树约束。

- **解开 `RuntimePoolCoordinator` 长持有排他锁**：`rebind`、`switchSession`、`ensure` 与租约恢复不得抱着全局 `runExclusive()` 等待 `launchWorker()`（防止写优先饿死其他会话的 `openContextSession`）。改为两段短锁：短时预留容量、记录启动代次和取消令牌 → **离开共享锁**执行创建、握手与初始化 → 提交注册前再短持锁复核代次、会话身份、租约与当前审批模式；过期或已取消实例只回收不接管前台。
- **执行单元载体（样机对照试验）**：
  - **方案 1（Host 内 `node:worker_threads` 启动器）**：需明确**谁持有并持续消费子进程 `stdout`、`stderr` 与 `exit` 事件**——若唯一启动线程阻塞在下一次 `spawn` 中，会连带拖延前一个子进程的输出与回收（例如只负责创建/移交或与 I/O 消费分离）；若存在独立统计 Worker 也执行子进程创建，两个 Worker 并不天然全局串行，须显式定义串行域、并发预算与取消优先级（**进程创建串行可与多会话并行握手共存**）；禁止 `stdio: 'inherit'` 并传入独立克隆 `env`。
  - **方案 2（独立启动进程 `L`）**：故障隔离更彻底，但须正视 Windows 底层约束——Node 24.22.1 随附的 libuv（`win/process.c`）会尝试将非 detached 子进程加入进程级 `KILL_ON_JOB_CLOSE` Job，即使 Host 另持自建 Job 句柄也无法消除底层 Job 的连带影响。必须在样机中实测验证启动器异常退出、Host 退出、启动中断与嵌套 [Job Object](https://learn.microsoft.com/en-us/windows/win32/api/jobapi2/nf-jobapi2-createjobobjectw) 行为。
- **不可中断期间的取消裁决**：原生 `spawn` 调用区间可能无法立即打断。Host 控制循环因已脱离 `spawn` 阻塞，可在收到取消命令后立刻在同一队列内与实际派发互斥裁决：确认未派发即落“已取消”并允许重连查询，迟到进程创建成功后即刻回收，绝不派发。停止、审批与取消拥有优先于新启动的独立容量。
- **Windows 原生进程树约束与看门狗**：参照仓库现有 `apps/desktop/native/win32-snap-layout/` 构建体系补齐轻量 Win32 N-API，实现 `WindowsJobObjectContainment`（进程树回收，替代 `taskkill.exe`），进程内存采样作为单独原生实现（不与 Job Object 混为一谈）；将 `parent-watchdog` 扩展到 Windows（基于父进程句柄等待防 PID 复用）和 Linux。
- **冗余创建与真实耗时治理**：结合追踪确认秒级停顿真因；排查 `runtime-resolver.ts` 接受缓存命中率；统计同步长期评估由活跃 Runtime Bridge RPC 或共享 Worker 增量 rollup 替代冷启 330 MiB `omp stats --summary`；若优化 `bridge-auth.ts` 目录 ACL 缓存，必须处理目录被替换或外部权限变更（当前实测 `icacls` 最长约 19 ms，属次要优化）。

### 4.3 草稿和消息的交付契约（阶段 C 核心）

沿用 `conversation.submit`、`conversation.outbox.get`、`conversation.outbox.changed`、`conversation.outbox.control` 和 `ConversationCoordinator`。本阶段以阶段 B 的非阻塞控制通道为前提，补齐取消三段语义、双故障窗幂等与未决附件保护。

```mermaid
stateDiagram-v2
  [*] --> 立即显示气泡
  立即显示气泡 --> 排队准备
  排队准备 --> 有序提交
  排队准备 --> 正在取消: 用户点取消并锁定提交
  正在取消 --> 已取消: Host 确认未派发
  正在取消 --> 有序提交: 派发先胜出，转停止生成
  正在取消 --> 核对中: 断线或裁决结果不明
  排队准备 --> 明确未送达: 准备失败
  有序提交 --> 已送达: 按 clientSubmissionId 确认落盘
  有序提交 --> 明确未送达: 已证明未写入
  有序提交 --> 核对中: 断线、回执不明或旧端无标识
  核对中 --> 已送达: 查到同 clientSubmissionId 记录
  核对中 --> 明确未送达: 确认未写入且无在途派发
  明确未送达 --> 草稿恢复
  已取消 --> 草稿恢复
  已送达 --> [*]
```

1. **点击前与点击时（未决草稿保护）。** 草稿按目标、原项目和 `draftId` 隔离，首发不等待全量 bootstrap。点击时分配稳定 `submissionId`（`ConversationSubmission.id`），在同一次 UI 提交中插入待发气泡、清空原输入、保持焦点，不等待正文退场或全局路由切换；**待发气泡正文直接复用既有 `UserMessageBody` / 内容线 `UserContentView`（仅在外围挂轻量进度与取消槽，不另建平行的纯文本用户气泡渲染器）**，保证与落盘后气泡零闪跳且 `[图N]` 身份一致。**先在 `ComposerDraftBook` 按提交 ID 加入保护集合**，确保未决、核对中及待恢复的记录和图片 blob 不被 200 条 / 128 MiB 预算淘汰，并显式确认每张图片落盘成功（不把 `Promise.allSettled` 当作全部成功）；失败则保留内存原稿并诚实提示，不静默删图。仅在权威送达确认、成功交回草稿或用户明确丢弃后解除保护。
2. **Host 受理与持久化顺序（覆盖双故障窗）。**
   - **受理即落最小凭证**：Host 接受首条消息时持久化稳定目标、原项目、草稿身份、`clientSubmissionId`、受控内容摘要、投递代次与当前阶段（不新建明文消息库）。相同身份且相同请求返回原结果，**相同身份但内容不同须拒绝**；连接 epoch 仅隔离旧事件，不能使重连把同一提交变成新消息。
   - **故障窗 1（已建会话但绑定未保存时崩溃）**：建会话前先预留可找回的目标会话身份（或提供依草稿与提交 ID 找回原会话的机制）；明确工作树创建和切换工作树后的持久化恢复点。崩溃恢复先查映射与可找回记录，无法确认则进「核对中」，绝不另建第二会话。
   - **故障窗 2（消息已落盘但回执返回前崩溃）**：由同一会话写入者在串行边界内完成去重判断与带 `clientSubmissionId` 的权威写入，重启后可从持久记录重建去重状态。用户行确认仅代表消息已写，模型执行结果未明时不得自动重开一轮；明确跨分叉（fork）、回退（rewind）与压缩（compaction）时去重记录的保留边界。
3. **分层能力协商与全路径透传（`turn.submit` v3）。** 分别协商 **Renderer→Host**（投递、取消、核对能力）与 **Host→Runtime**（`turn.submit` v3 能力），旧 Host、旧 Runtime 与旧远端分别降级；新版 Runtime 允许旧调用方省略 `clientSubmissionId`（但该次调用不承诺精确关联）。明确覆盖 `turn.submit` 内部转出的 `core.prompt`、`richText.submit` 以及发件箱的 `core.steer` 分支（透传标识或明确降级策略）。确认结果须返回该提交对应的稳定 `itemId`，Host 与 Renderer `conversationStore.ts` 废弃按顺序匹配，绝不因同会话其他窗口写入的用户消息而提前完成（改造 `conversationStore.ts` 时保留内容线的单消息 `contentCursor` 原地合并与共享展开缓存边界）。
4. **准备期取消三段契约。**

| 时刻 | 界面表现 | 必须成立的事实 |
| --- | --- | --- |
| 点击取消后 ≤100 ms | 显示“正在取消”，当前消息禁止再提交；用户可输入下一条。 | 仅证明本地接收取消意图；须区分“尚未发起传输的纯本地项”（可直接本地撤销）与“**已发往 Host、尚未收到受理回执的在途项**”（不得单凭 `outbox.ts` 的 `local: true` 直接撤销，须向 Host 发起取消/核对裁决）。 |
| Host 确认取消 | 退回原草稿或显示可恢复消息，移除待发气泡。 | 同提交 ID 取消与派发仅一方可先成功；取消结果可跨重连查询；迟到启动通知禁止派发。 |
| 已派发或断线 | 已派发转走停止生成；结果不明保留气泡并核对。 | 不把未确认当作未送达；无法核对时提供明确人工处置入口。 |

5. **队列顺序保护、修改重发 ID 规则与重连核对。** 同一草稿连续发送共用一条有序队列，首条失败暂停后续队列并由用户显式恢复。失败消息的提交 ID 遵循三条硬规则：**原内容重试**沿用原 `clientSubmissionId` 且派发前先核对送达状态；**修改内容后重新发送**必须分配新的 `clientSubmissionId`（避免触发同 ID 异内容拒绝）；**原提交结果未知**时严禁自动重新投递。重连时先订阅再读发件箱，以修订号或代次丢弃旧结果，跨重启缺乏可验证收据时禁止自动重放。

### 4.4 读服务与刷新策略

| 领域 | 首屏来源 | 更新、失效与代码修正 |
| --- | --- | --- |
| 工作台与草稿 | 复用连接级目录、已验证能力和项目元数据，仅持轻量草稿身份。 | 听写、秘密输入、工作树和首发按需准备。不得拿其他会话的权限或实时态冒充新草稿状态。 |
| 首页 | 直接使用现有 `unifiedProjects`、`history` 和连接状态。 | 核实 Web/Mobile 消费者及 `workbench/shellState.ts` 的 `model.home?.snapshot` 兜底路径后，停止桌面首页发起无效 `home.get`（消除 `load()` 报错重试与 `page()` 告警）。若引入独立摘要，走新能力协商而不破坏原有必填字段。 |
| 用量 | 内存快照或 `stats.db` 只读聚合；无数据时仅用量卡显示尚未同步。 | `usage.get` 冷/热路径均不再直接拉起或等待 `omp stats --summary`；拆分数值快照与本地化错误状态（或按语言轻量重验），禁止语言切换触发重复昂贵聚合；`usage-db.ts` 复用常驻轻量 Worker。回合结束、显式刷新或低频空闲统一触发后台合并同步并失败退避，保留最后成功时间。 |
| 评测 | 历史列表、本地配置及标为未验证的模型候选。 | 浏览不调用 `#planningWorker`。点击「生成计划」才校验与启动，并补独立的**「只准备受信任启动上下文」**路径（覆盖首次安装、无活跃会话、升级及校验失败），不再调用会误启普通对话进程的 `port.ensure()`。按钮不因未验证而永久禁用。 |
| 历史 | 复用文件头缓存（现上限 8,192）、项目快照及同源在途扫描合并。 | 对新增、归档、删除、标题修改定向失效。目录扫描 Worker 化、LRU 替换或 SQLite 持久索引统一放在**阶段 D 按实测决定**；若引入外部缓存键，须保留文件身份、`ctime` 与同时间戳标题改写防退化逻辑，并保留文件权威与外部修改对账。 |

读请求按连接、目标、authority epoch、工作区、会话、语言和参数隔离。页面切换淘汰过期读取，共享读取仅在最后一个消费者退出时取消。窗口隐藏时立即停止敏感采集，恢复时按可见面板合并非关键刷新。禁止全局遮罩等待所有请求完成。

## 5. 分阶段落地与撤回

| 阶段 | 交付与判定 | 回退边界 |
| --- | --- | --- |
| A · 独立 Host 与去隐式冷启 | 同数据同初态对照验证进程内、预启动 standalone 与实际 `utilityProcess`；落地桌面独占独立 Host（默认不绑 8560，明确 Web/LAN 切换与既有 Host 接管，补齐 `confirmClose`/`inputPreferences` 与更新退场验证）与 Main 零业务 spawn 纪律；拆开 `usage.get` 与 CLI 同步、清理桌面 `home.get`、评测改显式准备并补受信任上下文路径。 | 启动时切换 Host 模式，切换前排空或接管旧实例；保留同一原生目录与单写入者。 |
| B · 启动执行层、控制通道与取消 | 释放 `RuntimePoolCoordinator` 排他锁下的 `launchWorker()`；对照样机落地受管启动执行层（`worker_threads` 启动器或独立启动进程）与控制面隔离（含单管道字节预算/分块限流）；落地 Windows 原生 Job Object 与全平台看门狗；打通准备期可协商取消裁决与进程回收。 | 启动执行层可独立开关回退，Host 仍保持独立于 Main。 |
| C · 首发体验、v3 幂等与崩溃恢复 | 立即编辑、立即出气泡、草稿库按提交 ID 保护未决记录与图片；分层能力协商落地 `turn.submit` v3 `clientSubmissionId` 落盘去重及双故障窗恢复（覆盖 `core.prompt`/`richText.submit`/`core.steer`）；落地逻辑会话级五步崩溃重连恢复（含 `startup.changed`、不抢 Web 控制权、Context 重建）。 | 保留 `turn.submit < v3` 及旧 Host 兼容路径；切换前完成或显式暂停原队列，不重发不明结果。 |
| D · 按证据选做优化 | 按基准数据选择目录扫描 Worker/SQLite 索引、MessagePort 直连、分发形态与签名分析、热备、热图与动效调优。 | 每项独立开关与前后对照；禁止以永久关动效或禁用多窗口换取通过。 |

## 6. 验收口径和代码落点

**以下均为拟议目标，需在基准机校准。** 每个场景覆盖冷、暖、启动挂起和明确失败；每组建议至少 30 次，报告样本数、P50、P95、最大值和失败次数；功能正确性与性能分别验收；将**窗口消息响应、Renderer 绘制、Host 控制可用性**分列报告。

- **交互首帧与端到端准备**：点新建至编辑器接受首个字符、按 Enter 至待发气泡首次可见，P95 各 ≤100 ms（含 IME 组合、附件、第二条草稿与焦点保持，不以动画结束计时）。单独记录 Enter → 权威用户消息确认 / 发起模型请求前耗时（排除模型 TTFT），防止乐观气泡掩盖启动退化。
- **读页面零隐式冷启**：首页与评测页 P95 ≤200 ms 提供可操作主体且随时可离开；单纯浏览评测新增专用评测进程 = 0，点击生成计划不附带拉起对话进程；`usage.get` 不触发统计子进程创建；桌面首页无效 `home.get` = 0。
- **抗挂起与取消回收**：模拟原生创建卡住 10 秒，主窗口仍可点击、拖动、最小化、切回和继续输入，外部 `WM_NULL` 探测不出现连续两次 100 ms 超时。分别测真实 Alt+Tab、最小化、托盘与浮窗，记录 OS 激活到首个有效输入回显。在连接健康且控制面不阻塞的样机验收中，分别报告点取消至 UI 进“正在取消”（≤100 ms）与 Host 确认取消退回草稿的耗时；验收**本次取消新增且无其他使用者的孤儿进程 = 0**（不按全机 `omp.exe` 总数判定）。
- **双故障窗、草稿保护与崩溃/更新恢复**：自动化故障注入覆盖**建会话后未存绑定、派发前、用户行落盘后未回执、强杀 Host、断数据管、切换 Web 控制权、忙碌更新**七个节点；验证消息条数、目标会话、下一条草稿、未决图片（201+ 条压力下零误淘汰）、停止与重试均正确，未知送达零自动重发，旧代次零回写；三端更新验收旧进程退出、安装器可替换与失败可回滚。
- **可观测性**：Main 记录进程创建入口至返回、事件循环延迟与窗口焦点；Host 使用 `perf_hooks.monitorEventLoopDelay({ resolution: 10 })` 拆分排队、创建、握手、首快照和审批耗时（不用 20 ms 粗采样套用 <10 ms P99 阈值）；Renderer 优先采集 Chromium 原生 `long-animation-frame`（LoAF）及输入到绘制耗时。仅采集数值、操作类别与短期关联号。
- **多形态与国际化回归**：预览与真实路径分开，同页面验收 `zh → en → zh`（无重启、不丢草稿、不触发重复昂贵用量聚合）；覆盖多窗口、Web 控制权、旧 SSH、WSL、崩溃恢复与三端升级退出；跨平台结论须有各平台实测。

| 责任域 | 优先阅读及修改位置 |
| --- | --- |
| 窗口、监督与 Host 所有权 | `apps/desktop/src/{main,composition,deferred-transport,ipc}.ts`、`web/{client,daemon,host-mode,local-channel,server,control}.ts`、`remote/wire.ts`、`packages/transport-web/src/server.ts`、`packaging/nsis/custom.nsh` |
| Main 零业务 spawn 与原生约束 | `apps/desktop/src/platform/{windows-process-memory,process-tree,login-env,windows-volumes}.ts`、`terminal-pty.ts`、`office-process.ts`、`{mac-app,linux-deb}-installer.ts`、`apps/desktop/native/win32-snap-layout/`、`packages/studio-host/src/{bridge-auth,windows-job-object}.ts`、`scripts/architecture.test.mjs` |
| 启动执行层与运行池 | `apps/desktop/src/{runtime-session,single-runtime-worker,host-composition}.ts`、`packages/studio-host/src/{runtime-resolver,runtime-process-port}.ts`、`omp-patch/overlay/.../parent-watchdog.ts` |
| 首发、取消、未决保护与 v3 协议 | `apps/renderer/src/workbench/WorkbenchCanvas.tsx`、`composer/{outbox.ts,OutboxTray.tsx,draftSanitize.ts,draftStore.ts}`、`conversation/conversationStore.ts`、`conversationWorkspace/client.ts`、`apps/desktop/src/conversation-coordinator.ts`、`packages/client-contract/src/operations.ts`、`packages/studio-protocol/src/contracts/commands.ts`、`omp-patch/overlay/.../{bridge-dispatcher.ts,bridge-server.ts,services/session-control-service.ts}` |
| 首页、用量与历史 | `apps/renderer/src/conversationWorkspace/{client,projectReads}.ts`、`conversation/ConversationEmpty.tsx`、`HomePage.tsx`、`shellModelLoader.ts`、`workbench/shellState.ts`、`packages/host-client-api/src/{facade/history,omp-usage-adapter,usage-db}.ts`、`packages/studio-host/src/session-catalog.ts` |
| 评测 | `apps/renderer/src/evaluation/{EvaluationWorkspace,EvaluationActivity}.tsx`、`apps/desktop/src/evaluation-workspace.ts`、`packages/studio-host/src/evaluation-coordinator.ts` |
| 回归 | `scripts/native-session-perf.mjs`、`runtime-multi-session.test.ts`、`conversation-coordinator.test.ts`、`PersistentWorkbenchShell.test.tsx`、`omp-usage-adapter.test.ts`、`evaluation-coordinator.test.ts`。按仓库 `scripts/check.mjs` 选择切片。 |

## 7. 与其他方案合并时的取舍

**保留的约束**为窗口响应独立于子进程创建，Main 不直接发起业务子进程创建，控制面先于取消与首发契约实现非阻塞，首发有稳定身份、未决受保护、可取消、可恢复且不重复，读页面不隐式准备重型服务，原生文件与 Runtime 仍掌握权威状态，已有控制权、审批、隔离和回滚语义完整保留。

**可替换的实现**包括独立 Host 进程载体（`utilityProcess` / 守护进程）、管道或 MessagePort、启动执行层的线程或进程模型、目录缓存或 SQLite、分发形态与并发参数。要求任何候选方案明确回答四个问题：

1. 当原生进程创建卡住 10 秒，窗口、Host 控制命令（审批/停止/取消）、其他会话分别由谁继续处理？
2. 用户已发出消息，切页后又输入新草稿，此时遇到**建会话后未存绑定崩溃、消息落盘后未回执崩溃、准备期取消或草稿超预算**，哪一层保证内容与图片不丢、不错发、不重复执行，且兼容旧端？
3. 新旧版本如何分层协商、接管和回退，如何确认同一工作区与会话只有一个权威写入者？
4. 当独立 Host（或启动执行单元）断管、崩溃，或触发三端更新与运行中开启 Web/LAN 时，如何区分断管与死亡、在不抢占 Web 控制权的前提下重建逻辑会话与 Context，并验证旧进程与子进程树在更新替换前退出且可回滚？

不沿用原稿 16–22 人日的固定工期。建议按「阶段 A 样机验证 → 阶段 B 控制面与取消样机 → 阶段 C 故障注入验收」逐段推进，待 A、B 实测定型后再排期 C、D。**与对话内容架构分工作树并行时**：阶段 A、B 可直接与内容线纯前端阶段（Phase 0/1/3/4）零冲突并行；阶段 C 因涉及 Runtime Overlay 能力表（`bridge-capabilities.ts`、`studio.N`）与 `conversationStore.ts`，须在内容线 Phase 2 合入 `main` 并完成补丁同步后 rebase 合入（详见 [`architecture-integration-plan.md`](architecture-integration-plan.md)）。
