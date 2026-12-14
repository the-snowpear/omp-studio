# 应用内更新后台下载体验与架构收口方案（决策与规划稿）

- **状态**：产品决策已确认，[技术方案](./background-update-download-tech-design.md)已起草，待评审
- **日期**：2026-12-11
- **适用范围**：OMP Studio 桌面客户端（Electron Main + Preload + Renderer）

---

## 1. 背景与现状调研

当前用户体感上“应用内更新似乎只能在弹窗前台下载、缺少后台下载能力”。对照代码库核查后确认：**Main 进程底层已经具备完整的后台下载与差分续传引擎，真正导致“假前台阻塞”的是前后端交互锁定、IPC 阻塞契约与 Renderer 状态模型耦合。**

### 1.1 已有底座（无需推倒重来）
- **后台定时检查与自动准备**：`apps/desktop/src/main.ts` 在打包环境启动后调用 `updateCoordinator.startBackground()`（启动 15 秒后首次检查，此后每 4 小时轮询）；`apps/desktop/src/update-prefs-store.ts` 默认 `autoCheck: true`、`autoDownload: true`，满足条件即在 Main 进程执行 `prepare()`。
- **差分下载、断点续传与事务安全**：`update-coordinator.ts`、`differential-artifact.ts`、`artifact-download.ts` 与 `electron-update-adapter.ts` 已完整实现 Ed25519 签名验证、HTTP Range 差分下载、全量回退与断点续传、协议兼容性校验、持久化事务与回滚。
- **任务栏与活动中心通道已初具雏形**：`apps/renderer/src/notifications/DesktopShellBridge.tsx` 已将下载/应用进度同步至 `activityHub.setUpdateProgress(...)`，并联动 OS 任务栏进度条与顶栏 `ActivityCenter`。

### 1.2 现有断口与痛点（本次改造的直接动因）
1. **弹窗在下载态强行锁死界面**：`apps/renderer/src/AppUpdateDialog.tsx` 将 `downloading` 与 `applying` 合并为同一 `busy` 标志（`const busy = downloading || applying`）。一旦进入下载态，右上角关闭按钮隐藏、遮罩点击失效、`Esc` 被拦截、底部「稍后提醒」被禁用——用户无法关闭弹窗退回后台，只能干等或取消。
2. **后台态可见性与重入链路未闭环**：
   - `apps/renderer/src/notifications/ActivityCenter.tsx` 中的更新进度行仅为静态 `<div>`，不能点击回到更新弹窗、不能取消下载；下载完成后进度消失，不保留「已就绪」状态入口。
   - `apps/renderer/src/NavRail.tsx`（及收起时承接的 `apps/renderer/src/SidebarFooter.tsx`）仅展示静态「发现新版本」，未区分待下载、下载中、已就绪与失败态。
   - `apps/desktop/src/chrome-notify-shared.ts` 尚未提供点击通知/收件箱直达更新弹窗的深链目标。
3. **IPC 契约与 Renderer 状态模型耦合**：
   - `apps/desktop/src/unified-updates-ipc.ts` 的 `prepare` 处理器 `await coordinator.prepare(value)` 直到整个下载完成才返回，使前端把一次后台任务当作长挂起 RPC 处理，并在 `AppUpdateDialog.tsx` 中额外叠加了局部 `operation` 状态。
   - `apps/renderer/src/settings/appUpdate.ts` 将 `UnifiedUpdateSnapshot` 中原本独立的 `app` 与 `runtime` 两路状态压平成单个 `updateInfo` 与字节总和，双组件联合更新时容易出现进度跳变、复用状态不可见与报错归因不清。
4. **手动取消与定时自动下载冲突**：在开启 `autoDownload` 时，用户手动取消下载后，下一次 4 小时定时器到来仍会自动重新拉起同一版本。
5. **未打包开发环境难验收**：`main.ts` 仅在 `app.isPackaged` 启用 `UpdateCoordinator`，Preview 演示模式目前仅在 `AppUpdateDialog` 内部模拟局部进度条，无法验证「退回后台 → 全局感知 → 就绪提醒 → 点回弹窗」完整交互。

---

## 2. 目标与非目标

### 目标
1. 彻底解除下载期间的界面阻塞，支持「前台发起 → 随时退回后台」与「纯后台静默准备 → 温和就绪提醒 → 自主决定重启」的完整体验闭环。
2. 将更新准备与状态同步架构收口为「非阻塞受理 + `UnifiedUpdateSnapshot` 事件流单一事实源」，解除 Renderer 端双组件状态压平与重复本地状态。
3. 复用现有 `NavRail` / `SidebarFooter`、`ActivityCenter`、`ToastHost` 与通知基础设施，不增加冗余常驻浮层。
4. 在 Preview 演示模式下打通同一套交互闭环，确保开发期可直接验证。

### 非目标
- 不重写底层差分算法、断点续传、Ed25519 签名验证、平台安装器（Windows NSIS / macOS swap / Linux AppImage & deb）或回滚事务机制。
- 不新增独立的「暂停 / 继续」按钮（沿用「取消 + 断点续传缓存」机制）。
- 不新增带宽限速或忙碌时自动降速调度。
- 不在工作台角落新增常驻悬浮迷你进度胶囊。
- 不在顶栏 `ActivityCenter` 浮层中内联「一键重启更新」按钮。

---

## 3. 已确认的设计决策清单

| # | 决策主题 | 确认结论 | 关键取舍与说明 |
|---|---|---|---|
| 1 | 改造目标层级 | **前后台交互闭环 + 轻量架构收口** | 改非阻塞 `prepare`、解耦 Renderer 状态模型、打通活动中心与通知闭环；暂不做暂停/限速等重调度。 |
| 2 | 后台全局承接位 | **复用现有两处锚点（NavRail + 顶栏 ActivityCenter）** | NavRail 左下角多态图标（收起时由 `SidebarFooter` 同步承接）+ 顶栏 `ActivityCenter` 可点击卡片 + OS 任务栏进度；不加工作台悬浮胶囊。 |
| 3 | 就绪与失败提醒策略 | **就绪温和提醒（同版本去重），后台失败静默** | 后台自动下载失败不弹 Toast/系统通知打扰工作，在更新弹窗与活动中心展示错误和重试入口。 |
| 4 | 弹窗手动点击下载后的流转 | **留在弹窗内看实时进度，同时允许随时退回后台** | 下载态解锁 `X`、遮罩点击与 `Esc`，底部「稍后提醒」切换为「后台下载」；仅 `applying`（重启/关停/授权）阶段锁定关闭。 |
| 5 | 就绪轻提示通道组合 | **前台 Toast + 收件箱；后台切 OS 系统通知** | 窗口在前台且更新弹窗未打开时弹短时 Toast（带「查看更新」动作）并入收件箱；窗口不在前台时按既有焦点/免打扰策略发 OS 系统通知，点击唤窗直达更新弹窗；弹窗已打开时不重复提醒。 |
| 6 | `app` 与 `runtime` 双组件粒度 | **状态层完整拆分；UI 统一操作，双组件同更时分项展示** | 仍由统一「下载更新 / 重启更新」触发以守住协议兼容校验；单组件更新保持简洁；双组件同更时在弹窗与活动中心分项显示各自阶段/方式（差分/全量/复用）并准确归因错误。 |
| 7 | `ActivityCenter` 卡片操作边界 | **下载中提供「取消」，就绪/失败态点击直达更新弹窗** | 重启涉及未保存文件检查、定时提示词暂停确认、Linux deb 授权说明与更新日志确认，统一回更新弹窗执行，避免浮层误触重启。 |
| 8 | 手动取消与 4 小时自动重拉关系 | **本会话内存内抑制同一版本组合自动重拉** | 仅内存记录、不落盘；上游发布更新版本、用户手动再次点击「下载更新」或重启应用后自动恢复。 |
| 9 | 后台下载中主动退出应用 | **直接静默中断并退出，不弹挽留框** | 最小化到托盘时下载自然继续；真正退出时直接中止，下次启动依托已有缓存断点续传（差分 `.diff` 临时文件会被清理，全量下载支持字节级续传）。 |
| 10 | Preview 演示模式覆盖 | **同步打通 Preview 完整后台下载闭环** | 演示模式下可完整点击验证「弹窗下载 → 后台下载关闭弹窗 → NavRail / ActivityCenter 联动与取消 → 模拟就绪 Toast/入箱 → 点回弹窗」。 |

---

## 4. 端到端交互流转设计

### 4.1 弹窗交互（`AppUpdateDialog`）
- **锁定边界分离**：将现有 `busy = downloading || applying` 拆分为 `downloading` 与 `applying` 两类边界：
  - `downloading`（下载/校验中）：**允许关闭弹窗**（显示右上角 `X`、允许点击遮罩与按 `Esc`），底部「稍后提醒」按钮文案切换为「后台下载」（`zh` / `en` 同步支持）；保留「取消」按钮用于中止下载；主按钮仍禁用并显示当前下载态。
  - `applying`（点击「重启更新」后进入关停 / 授权阶段）：**继续锁定关闭**，防止重启/授权中断或产生状态误导。
- **双组件分项呈现**：
  - 单组件更新（仅 `app` 或仅 `runtime`）保持当前简洁视觉结构。
  - 双组件联合更新时，在弹窗进度区清晰列出 `app` 与 `runtime` 各自的当前阶段、下载方式（差分 / 全量 / 复用内置工件）与独立错误原因；正在下载的组件展示实时字节与百分比，已完成的组件展示「已就绪」。

### 4.2 全局承接锚点（`NavRail`、`SidebarFooter` 与 `ActivityCenter`）
- **NavRail 左下角更新图标（及收起时 `SidebarFooter` 同步态）**：
  - 区分 4 种状态：`available`（发现新版本）、`downloading`（后台下载中，带克制进度反馈与 tooltip 实时百分比/阶段）、`ready`（已就绪待重启，高亮提示）、`error`（准备失败，错误提示）。
  - 视觉风格需与当前图标系统收敛方向保持一致：图标本体保持中性墨色克制感，通过精细提示点 / 轻量进度环表达状态，避免整只图标高饱和染色或彩色发光投影。
- **顶栏 `ActivityCenter` 更新卡片**：
  - 覆盖范围扩展至：`downloading`、`verifying`、`applying`、`ready`（待重启）以及 `failed`（准备失败），下载完成后不再直接消失。
  - 卡片整体可点击：关闭活动中心浮层并直接打开 `AppUpdateDialog`。
  - 操作边界：仅在 `downloading` / `verifying` 态于卡片内提供「取消」动作（需阻止事件冒泡以免同时打开弹窗）；`ready` 与 `failed` 态点击卡片直达更新弹窗执行重启或重试。
  - 双组件同更时，卡片副文案清楚标明当前活跃组件或汇总状态（如 `桌面应用已就绪 · Runtime 下载中 45%`）。

### 4.3 后台就绪提醒与深链唤窗
- **触发时机**：当更新从非 `ready` 态流转到整体可应用（`readyToApply === true`）时触发，按目标版本组合（`app.version` + `runtime.version`）去重，同一版本组合只提醒一次。
- **弹窗已打开时**：直接在弹窗内更新为就绪态，不重复弹 Toast 或系统通知。
- **应用在前台且弹窗未打开时**：
  - 弹出一条短时自动消失的轻 Toast（复用 `ToastHost` 的 `action` 能力，按钮文案「查看更新」，点击直接打开更新弹窗）。
  - 同步写入 `activityHub` 通知收件箱（`kind: "system"` 或复用/细化更新通知类别），点击收件箱条目同样直达更新弹窗。
- **应用不在前台时**：
  - 走现有 `desktopNotice` → Main `DesktopNotificationService` 链路（自动尊重免打扰与焦点策略），写入收件箱并发送一条 OS 系统通知；点击系统通知唤起窗口并直达更新弹窗。
- **后台下载失败时**：不弹 Toast、不发 OS 系统通知，仅在 `NavRail` / `ActivityCenter` 与 `AppUpdateDialog` 中呈现错误与重试入口。

---

## 5. 分层架构收口方向（供细化技术方案）

### 5.1 Main 进程与 IPC 契约
- **`apps/desktop/src/update-coordinator.ts`**：
  - 区分「启动准备（同步前置校验 + 立即进入异步下载）」与「等待完成」两层语义：前置同步拒绝（如 `journalInvalid`、`rollbackRequested`、已有任务进行中）可立即抛错/返回拒绝；进入异步网络与落盘阶段后完全靠 `snapshotChanged` 推送进度、完成、失败与取消状态。
  - 增加内存态本会话自动下载抑制键（例如 `suppressedAutoDownloadKey?: string`，基于当前待下载的 `app` + `runtime` 版本组合生成）：
    - 用户调用 `cancel()` 时记录当前正在下载/发现的版本组合；
    - `startBackground()` 的定时轮询在 `check()` 完成后，若发现的新版本组合等于抑制键，则跳过自动 `prepare()`；
    - 用户手动触发 `prepare()`、或发现更新的版本组合（键变化）、或应用重启后，清除抑制键。
  - 退出行为保持简洁：`dispose()` 中调用 `cancel()` 直接中止进行中的下载，无退出确认弹窗；`artifact-download.ts` 既有的断点缓存机制保证下次可续传。
- **`apps/desktop/src/unified-updates-ipc.ts` & `apps/desktop/src/chrome-api.ts`**：
  - `CHROME_UPDATES_CHANNELS.prepare` 改为非阻塞受理：启动后台准备后立即返回最新 `UnifiedUpdateSnapshot`（或受理状态），不再把 IPC Promise 挂起至整包下载结束。
  - 需核查并同步更新 `apps/desktop/test/update-v2.test.ts`、`apps/desktop/test/preload.test.ts` 等已有测试对 `prepare` 返回时机的假设。
- **`apps/desktop/src/chrome-notify-shared.ts` & `apps/desktop/src/notification-service.ts`**：
  - 为“打开更新弹窗”补齐深链导航目标（建议在 `DesktopNotificationFocusKind` 扩展如 `"app-update"`，或新增对应 `DesktopShellAction`），使点击 OS 系统通知、收件箱条目与 `ActivityCenter` 卡片共用同一条导航收口链路，避免多处硬编码回调。

### 5.2 Renderer 状态层解耦（`apps/renderer/src/settings/appUpdate.ts`）
- **以 `UnifiedUpdateSnapshot` 为单一事实源**：
  - 在 `AppUpdateState` 中保留结构化的 `components: { app: ComponentUpdateState; runtime: ComponentUpdateState }`（含各组件 `phase`、`currentVersion`、`version`、`method`、`receivedBytes`、`totalBytes`、`blockedReason`、`manualInstallUrl`、`message`、`errorStage`），避免把两路状态粗暴压平。
  - 对外继续导出清晰的派生字段（`downloading`、`applying`、`readyToApply`、`hasAvailableUpdate`、`hasDualComponents`、`activeProgress` 等），让 `NavRail`、`SidebarFooter`、`DesktopShellBridge` 与 `AppUpdateDialog` 按需消费，消除重复计算。
  - 移除 `AppUpdateDialog.tsx` 中用本地 `useState<"download" | "apply" | null>` 强行覆盖下载态的耦合逻辑（仅在需要防止双击的瞬时提交窗口内做轻量防抖，真正状态交由 store 快照驱动）。
  - `downloadAndInstallAppUpdate()` 调用非阻塞 `prepareUpdates("all")` 后即返回受理结果，不再在 `finally` 中过早把 `downloading` 置 `false`；后续进度、失败、取消、就绪全部由 `subscribeUpdates` 推送更新。
  - 兼容未打包开发环境/旧单测路径（legacy `updates.ts` 回退分支），不破坏现有 `appUpdate.test.ts` 中必要的契约测试。

### 5.3 弹窗与全局承接 UI
- **`apps/renderer/src/AppUpdateDialog.tsx` & `apps/renderer/src/styles/app-update.css`**：
  - 将 `busy` 拆分为 `downloading` 与 `applying`；下载中允许 `X` / 遮罩 / `Esc` 关闭，底部「稍后提醒」改为「后台下载」。
  - 双组件同时存在版本更新时，增加轻量分项进度与状态列表（各自阶段、差分/全量/复用标记、独立错误）；单组件场景不额外增加视觉噪音。
- **`apps/renderer/src/NavRail.tsx`、`apps/renderer/src/SidebarFooter.tsx` & `apps/renderer/src/App.css`**：
  - 扩展 `update` prop 结构，传入状态（`available | downloading | ready | error`）、版本号与可选进度百分比，驱动多态视觉与 `data-tip` / `aria-label` 动态文案。
  - NavRail 折叠时，左下角 `SidebarFooter` 同步呈现下载中/已就绪状态与文案。
- **`apps/renderer/src/notifications/activityStore.ts` & `apps/renderer/src/notifications/ActivityCenter.tsx`**：
  - 扩展 `ActivityUpdateProgress`（或升级为 `ActivityUpdateEntry`）：包含 `phase`（`downloading | verifying | ready | applying | failed`）、`label`、`detail`（如双组件子项摘要或错误简述）、`ratio`、`cancellable` 等字段。
  - 升级 `ActivityCenter.tsx` 更新区域为可点击卡片：点击触发统一打开更新弹窗的导航；`cancellable` 时在右侧提供独立的「取消」按钮（阻止冒泡）；`liveTotal` 计数同步覆盖下载中与已就绪/失败态，且注意不要错误驱动 OS 任务栏进度条（`ready` / `failed` 时任务栏进度条应清零，仅 `downloading` / `verifying` / `applying` 映射至 `progressRatio`）。

### 5.4 通知闭环与多窗口（MDI）协同
- **`apps/renderer/src/notifications/DesktopShellBridge.tsx` & `apps/renderer/src/workbench/AppShell.tsx`**：
  - `DesktopShellBridge` 作为全局单实例（挂载于 `App.tsx` 根层）统一监听 `appUpdate.state`，负责：
    1. 将真实更新状态投影到 `activityHub`（驱动 `ActivityCenter` 与 OS 任务栏）；
    2. 监听非 `ready` → `ready` 的状态跃迁，按版本组合去重，根据“弹窗是否已打开”和“应用窗口是否处于前台”分流触发：
       - 弹窗已打开：跳过提醒；
       - 前台未开弹窗：写入 `activityHub` 收件箱 + 通过全局 `ToastHost` 发出带「查看更新」动作的短时 Toast；
       - 后台未开弹窗：调用 `desktopNotice`（写收件箱 + 按现有策略发 OS 系统通知，携带打开更新弹窗的深链 target）。
  - 在多窗口（MDI）模式下，需统一维护“更新弹窗是否打开”的单一可见性状态及“打开更新弹窗”的集中调度（由当前活跃壳 / `ShellNavigator` 响应），避免多文档重复弹 Toast、重复入箱或点击通知后错窗打开。
  - 需明确处理「跨重启已就绪」边界：应用冷启动读取到 `transaction-v2.json` 中上次已准备完成的 `ready` 工件时，初始快照即处于 `ready` 态，建议仅在 `NavRail` 与 `ActivityCenter` 保留可见入口，不于每次启动时重复弹 Toast / 系统通知（或在细化方案中明确一次温和提示策略）。

### 5.5 Preview 演示模式闭环
- 在渲染层预览状态层抽出一份轻量可交互的 Preview Update Store（或复用 `appUpdate.ts` 的受控预览驱动），替换掉目前散落在 `AppUpdateDialog.tsx` 局部 `useState` 里的模拟定时器与 `notificationPreview.ts` 里的静态 `updateProgress`：
  - 点击「下载更新」后启动跨组件共享的模拟进度，支持点击「后台下载」关闭弹窗后在 `NavRail` 与 `ActivityCenter` 实时看到进度推进；
  - 支持在弹窗或 `ActivityCenter` 中点击「取消」中止模拟下载；
  - 模拟进度走完后，触发与真实链路一致的就绪态切换、收件箱写入及前台 Toast（带「查看更新」回到弹窗），并支持中英文热切换（`zh ↔ en`）。

---

## 6. 关键约束、边界与待细化核查项

### 6.1 安全、兼容与工程约束
- **更新安全边界不可退化**：严守 `docs/updates.md` 中的 Ed25519 签名验证、桌面与 Runtime 联合协议校验、普通退出不自动安装、重启阻塞（未保存文件 / 运行中任务 / 待确认交互 / 定时提示词暂停确认 / Linux deb 授权）等全部约束。
- **CSS 动效与本地化规范**：所有新增/修改的过渡与动画严格使用 `apps/renderer/src/styles/tokens.css` 的 `--dur-*` / `--ease*` token，符合 `scripts/check-renderer-motion.mjs` 门禁；所有新增文案完整写入 `apps/renderer/src/i18n/locales/{zh,en}.ts` 并支持已挂载界面 `zh ↔ en` 实时热切换。
- **视觉收敛协同**：NavRail 更新图标多态与 `ActivityCenter` 卡片样式遵循中性克制基调，避免引入高饱和彩色发光阴影；在浅色与暗色双主题下均满足对比度要求。
- **代码风格要求**：保持简洁清爽、高可读性；仅在必要边界做错误处理，避免过度防御性编程；避免针对单一需求硬编码，注重模块化与适度抽象。

### 6.2 细化技术方案前需重点核查的 4 个问题
1. **非阻塞 `prepare` 的错误与竞态契约**：
   - 明确哪些前置校验在 IPC 返回前同步拒绝（如 `journalInvalid`、`rollbackRequested`、已有任务在运行），哪些在后台异步阶段通过 `snapshotChanged` 报出，避免出现“点了下载后按钮没反应或吞掉错误”。
   - 核查现有单测（`apps/desktop/test/update-v2.test.ts`、`apps/renderer/src/settings/appUpdate.test.ts`）对 `prepare` 的 await 语义，必要时在 `UpdateCoordinator` 保留内部/测试用 `prepare()` 等待方法，同时提供面向 IPC 的非阻塞启动入口 `startPrepare()`。
2. **后台任务栏进度条与 `ActivityCenter` 计数解耦**：
   - `ready` 与 `failed` 态需要在 `ActivityCenter` 保留可见卡片，但 OS 任务栏进度条（`DesktopAttentionSnapshot.progressRatio`）仅在 `downloading` / `verifying` / `applying` 阶段生效，避免下载完成后任务栏一直卡在进度条态。
3. **跨重启与多窗口（MDI）去重**：
   - 确认冷启动加载到已有 `ready` 事务时的提醒策略（不重复弹 Toast / OS 通知）。
   - 确认 MDI 模式下点击 Toast、收件箱、OS 通知或 `ActivityCenter` 卡片打开更新弹窗时，由当前活跃文档唯一打开且不会出现多窗重复弹窗。
4. **回滚准备（`prepareDesktopRollback`）的兼容影响**：
   - 检查 `apps/renderer/src/settings/DesktopUpdateRecovery.tsx` 与 `appUpdate.ts` 中 `prepareDesktopRollback()` 是否受本次 `AppUpdateState` 结构重构影响，确保回滚下载与重启恢复路径保持零回归。

---

## 7. 验证与验收矩阵（供实施阶段使用）

### 7.1 自动化测试覆盖
- **Desktop 定向单测**：
  - `apps/desktop/test/update-v2.test.ts`：覆盖非阻塞 `startPrepare`（同步前置拒绝 + 异步快照流推进 + 失败/取消状态）、手动 `cancel()` 后同版本组合在本会话内抑制 4 小时自动重拉、新版本或手动重启下载后解除抑制。
  - `apps/desktop/test/taskbar-notifications.test.ts` / `apps/desktop/test/preload.test.ts`：覆盖新增更新深链目标透传及任务栏进度在 `ready` / `failed` 时正确清空。
- **Renderer 定向单测**：
  - `apps/renderer/src/settings/appUpdate.test.ts`：覆盖非阻塞 `prepareUpdates` 状态流转、双组件并行/串行快照拆分与错误归因、legacy 兼容路径。
  - `apps/renderer/src/AppUpdateDialog.test.tsx`：覆盖 `downloading` 时可关闭（`X` / 遮罩 / `Esc` / 「后台下载」）、`applying` 时锁定关闭、双组件分项展示。
  - `apps/renderer/src/NavRail.test.tsx` & `apps/renderer/src/notifications/ActivityCenter.test.tsx`：覆盖 NavRail 多态提示、活动中心卡片点击回弹窗与下载中取消、就绪提醒按版本去重、弹窗已开不重复提醒、前后台通道分流以及 `zh ↔ en` 热切换。
- **门禁检查**：
  - `npm run check -- --fast`（覆盖 protocol-mirror / arch / selects / motion 与全工作区编译）
  - 运行 [技术方案中的 Renderer 与 Desktop 定向测试](./background-update-download-tech-design.md#632-门禁与验收命令)

### 7.2 交互与真机验收边界
- **开发预览验收（可在本机直接完成）**：通过打通后的 Preview 演示链路，在浅色与暗色双主题下完整走通「打开弹窗 → 点下载 → 点后台下载关闭弹窗 → 观察 NavRail 多态与 ActivityCenter 进度 → 测试活动中心取消与重下 → 观察就绪 Toast / 收件箱 → 点击回到弹窗」。
- **打包态真机验证（区分于单测与 Preview）**：涉及真实 `UpdateCoordinator` 4 小时定时轮询抑制、真实网络差分下载与退出中断断点续传、以及窗口在后台时的 OS 系统通知点击唤窗，需在打包构建中按需实测，交付报告须如实区分单测通过与真机实测。
